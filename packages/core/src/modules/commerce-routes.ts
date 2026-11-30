import type { Context, Hono } from 'hono';
import { requireFeature } from './billing/plans.ts';
import { streamSSE } from 'hono/streaming';
import { emitAdminTx } from '../admin/live.ts';
import { withTenant, type Sql } from '../platform/db.ts';
import {
  HttpError,
  UUID_RE,
  bodyJson,
  boundedText,
  clientIp,
  parseJsonObject,
  rateLimit,
  sessionCartId,
  str,
  uuidParam,
  verifySessionToken,
  windowCounter,
} from '../platform/http.ts';
import { log } from '../platform/log.ts';
import type { Tenant } from '../platform/tenancy.ts';
import { assertCartOpen, loadCartView, loadZoneRows } from './cart.ts';
import { applyCouponTx, clearCouponTx } from './cart-ops.ts';
import {
  createShare,
  importLines,
  orderLines,
  parseImportLines,
  readShare,
  type ImportLine,
} from './cart-share.ts';
import { getProductById } from './catalog.ts';
import { claimControl } from './control.ts';
import {
  COUPON_CODE_RE,
  couponLabel,
  couponUsage,
  evaluateCoupon,
  loadCoupon,
  normalizeCode,
  parseCode,
} from './coupons.ts';
import {
  loyaltyCard,
  mintCustomerToken,
  ordersByPhone,
  readLoyalty,
  recordSessionFailure,
  requireCustomer,
  resolveCustomer,
  sessionFailuresExceeded,
  validPhone,
  verifyByOrder,
  verifyCustomerToken,
} from './customer.ts';
import { normalizeCep, parsePolygon, resolveZone, type CepLookup, type LatLng } from './geo.ts';
import {
  PLACE_QUERY_MAX,
  PLACE_QUERY_MIN,
  storeNearby,
  type Geocoder,
  type PlaceSearch,
} from './geocode.ts';
import type { OrderHub } from './order-live.ts';
import type { LiveSlots } from './storefront-live.ts';
import {
  ORDER_STATES,
  TERMINAL_STATES,
  canTransition,
  loadOrderStatusView,
  loadOrderView,
  loadOrderViews,
  readStorefrontOrder,
  storefrontOrderAccess,
  trackedPaymentCartTx,
  transitionOrder,
  type DeliveryMode,
  type OrderState,
  type OrderStatusView,
  type OrderView,
} from './orders.ts';
import { normalizePixKey, type PixKeyType } from './pix.ts';
import { saveKitStepsTx } from './combos.ts';
import { setStock } from './stock.ts';
import { subscribeNotifyTx } from './storefront-platform.ts';
import type { StoreSettingsRow } from './store.ts';
import { isPaymentMethod } from './payment-adjustments.ts';
import type { PaymentProvider } from './payments/provider.ts';
import { refundLeftovers, refundOrderPayments } from '../admin/routes-orders.ts';
import {
  cancelOpenAttempts,
  deviceIdOr,
  parseCardInput,
  payWithCard,
  preparePayment,
  type PayCtx,
} from './payments/store-payments.ts';

type TenantApp = Hono<{ Variables: { tenant: Tenant } }>;

const commerceLog = log.child({ mod: 'commerce' });

interface Deps {
  app: TenantApp;
  storefront: TenantApp;
  checkout: TenantApp;
  sql: Sql;
  sessionSecret: string;
  controlGate: (c: Context) => void;
  requireIdemKey: (c: Context) => string;
  idempotency: (
    sql: Sql,
    run: (c: Context, tx: Sql) => Promise<{ status: number; body: unknown }>,
  ) => (c: Context) => Promise<Response>;
  trustProxy: boolean;
  /** trusted proxies after the client's own XFF entry (VENDUA_PROXY_HOPS) */
  proxyHops?: number;
  cepLookup: CepLookup;
  /** address → approximate point for the checkout's pin map (ADR 0024) */
  geocode: Geocoder;
  /** street suggestions while the address is typed (Photon) */
  places: PlaceSearch;
  orderHub: OrderHub;
  /** open order streams and long-polls — each re-reads the order on every wake */
  orderWatch: LiveSlots;
  provider: PaymentProvider;
  /** `https://<admin host>` — Mercado Pago's notification_url base */
  publicOrigin: (c: Context) => string;
  /** fallback `<slug>.<storeDomain>` for storeOrigin (card back_url); default VENDUA_STORE_DOMAIN */
  storeDomain?: string;
}

const CUSTOMER_HEADER = 'x-vendua-customer';
// proxy idle timeouts sit at 30–60s; 20s keeps the stream warm
const STREAM_HEARTBEAT_MS = 20_000;
const STREAM_RECHECK_MS = 15_000;
const STREAM_MAX_MS = 10 * 60_000;
/** a shopper's tabs and devices; more is a flood re-reading one order on every wake */
export const MAX_WATCHERS_PER_ORDER = 5;
export const CEP_PER_IP_PER_MIN = 20;

/** Phase 2 commerce surfaces (roadmap 2a–2c): public reads, checkout mutations, staff admin. */
export function mountCommerce(d: Deps) {
  const { app, storefront, checkout, sql, sessionSecret, controlGate, requireIdemKey } = d;
  const limiter = (max: number) =>
    rateLimit(
      { windowMs: 60_000, max },
      { trustForwardedFor: d.trustProxy, proxyHops: d.proxyHops ?? 0 },
    );

  const ipOf = (c: Context) =>
    clientIp(c, { trustForwardedFor: d.trustProxy, proxyHops: d.proxyHops ?? 0 });

  // ── storefront (public reads) ──────────────────────────────────────────────

  // ViaCEP is shared by every store: one client (across stores) gets a share of it (the
  // process-wide budget is viaCep's, spent on cache misses only)
  const cepByIp = windowCounter({ windowMs: 60_000, max: CEP_PER_IP_PER_MIN });
  storefront.use('/cep/*', limiter(30));
  storefront.get('/cep/:cep', async (c) => {
    const tenant = c.get('tenant');
    const cep = normalizeCep(c.req.param('cep'));
    if (!cep) throw new HttpError(400, 'INVALID_CEP', 'cep must have 8 digits');
    if (!cepByIp(ipOf(c)))
      throw new HttpError(429, 'RATE_LIMITED', 'too many requests — retry later');
    let found;
    try {
      found = await d.cepLookup(cep);
    } catch (err) {
      commerceLog.warn({ err, cep }, 'cep lookup failed');
      throw new HttpError(503, 'CEP_UNAVAILABLE', 'cep lookup is unavailable — type the address');
    }
    if (!found) throw new HttpError(404, 'CEP_NOT_FOUND', 'unknown cep');
    // the zone answer rides along so the form can show the fee as soon as the CEP lands
    const zone = await withTenant(sql, tenant.id, async (tx) => {
      const zones = await loadZoneRows(tx, tenant.id);
      return resolveZone(zones, { neighborhood: found.neighborhood }, null);
    });
    c.header('cache-control', 'public, max-age=86400');
    return c.json({
      address: found,
      zone: zone
        ? {
            eligible: true,
            zoneId: zone.zone.id,
            zoneName: zone.zone.name,
            feeCents: zone.feeCents,
            etaMin: zone.zone.eta_min_minutes,
            etaMax: zone.zone.eta_max_minutes,
          }
        : { eligible: false, reason: 'OUT_OF_ZONE' },
    });
  });

  // where the checkout's pin map opens; the pin the shopper confirms is what gets priced
  storefront.use('/geocode', limiter(20));
  storefront.get('/geocode', async (c) => {
    const q = (k: string, max: number) => {
      const v = c.req.query(k)?.trim();
      if (v && v.length > max) throw new HttpError(400, 'BAD_REQUEST', `${k} is too long`);
      return v || null;
    };
    const point = await d.geocode(
      {
        cep: q('cep', 12),
        street: q('street', 120),
        number: q('number', 10),
        city: q('city', 80),
        state: q('state', 40),
      },
      ipOf(c),
    );
    if (point) c.header('cache-control', 'public, max-age=86400');
    return c.json({ point });
  });

  // street suggestions while the shopper types the address, the store's area first
  const nearStore = storeNearby(sql, d.geocode);
  storefront.use('/places', limiter(60));
  storefront.get('/places', async (c) => {
    const tenant = c.get('tenant') as Tenant;
    const text = c.req.query('q')?.trim() ?? '';
    if (text.length > PLACE_QUERY_MAX) throw new HttpError(400, 'BAD_REQUEST', 'q is too long');
    if (text.length < PLACE_QUERY_MIN) return c.json({ places: [] });
    const places = await d.places({ text, near: await nearStore(tenant.id) }, ipOf(c));
    if (places.length) c.header('cache-control', 'public, max-age=3600');
    return c.json({ places });
  });

  // waitlist (roadmap 2c) — same subscriptions as notify-me; answers how many wait
  storefront.use('/waitlist', limiter(30));
  storefront.post(
    '/waitlist',
    d.idempotency(sql, async (c, tx) => {
      const tenant = c.get('tenant') as Tenant;
      const body = await bodyJson(c);
      await subscribeNotifyTx(tx, tenant.id, { ...body, subject: 'product' });
      const waiting = (
        await tx<{ n: number }[]>`
          select count(*)::int as n from notify_requests
          where tenant_id = ${tenant.id} and subject = 'product' and product_id = ${body.productId as string}
            and notified_at is null
        `
      )[0]!.n;
      return { status: 201, body: { subscribed: true, waiting } };
    }),
  );

  // ── checkout: coupons ──────────────────────────────────────────────────────

  const optionalCart = async (c: Context) => {
    const tenant = c.get('tenant') as Tenant;
    const header = c.req.header('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    return token ? verifySessionToken(token, tenant.id, sessionSecret) : null;
  };
  const customerOf = (c: Context, tx: Sql) => {
    const tenant = c.get('tenant') as Tenant;
    const t = c.req.header(CUSTOMER_HEADER);
    return resolveCustomer(
      tx,
      tenant.id,
      t ? verifyCustomerToken(sessionSecret, tenant.id, t) : null,
    );
  };

  checkout.post(
    '/coupons/validate',
    d.idempotency(sql, async (c, tx) => {
      const tenant = c.get('tenant') as Tenant;
      const code = parseCode((await bodyJson(c)).code);
      const cartId = await optionalCart(c);
      const customer = await customerOf(c, tx);
      const phone = customer?.phone ?? null;
      const row = await loadCoupon(tx, tenant.id, code);
      if (!row) return { status: 200, body: { valid: false, code, reason: 'COUPON_NOT_FOUND' } };
      const cart = cartId ? await loadCartView(tx, tenant.id, cartId) : null;
      const out = evaluateCoupon(row, {
        subtotalCents: cart?.totals.subtotalCents ?? 0,
        deliveryFeeCents: cart?.totals.deliveryFeeCents ?? 0,
        phone,
        provenPhone: customer?.proven ? phone : null,
        usage: await couponUsage(tx, tenant.id, row.id, phone),
        now: new Date(),
      });
      return {
        status: 200,
        body: {
          valid: out.ok,
          code: row.code,
          label: couponLabel(row),
          kind: row.kind,
          discountCents: out.discountCents,
          ...(out.reason ? { reason: out.reason } : {}),
          ...(out.details ? { details: out.details } : {}),
        },
      };
    }),
  );

  checkout.post(
    '/cart/coupon',
    d.idempotency(sql, async (c, tx) => {
      const tenant = c.get('tenant') as Tenant;
      const cartId = await sessionCartId(c, sessionSecret);
      const code = parseCode((await bodyJson(c)).code);
      const customer = await customerOf(c, tx);
      const phone = customer?.phone ?? null;
      const cart = await applyCouponTx(
        tx,
        tenant.id,
        cartId,
        code,
        phone,
        customer?.proven ? phone : null,
      );
      return { status: 200, body: { cart } };
    }),
  );

  checkout.delete(
    '/cart/coupon',
    d.idempotency(sql, async (c, tx) => {
      const tenant = c.get('tenant') as Tenant;
      const cartId = await sessionCartId(c, sessionSecret);
      return { status: 200, body: { cart: await clearCouponTx(tx, tenant.id, cartId) } };
    }),
  );

  // ── checkout: import / share / reorder ─────────────────────────────────────

  checkout.post(
    '/cart/import',
    d.idempotency(sql, async (c, tx) => {
      const tenant = c.get('tenant') as Tenant;
      const cartId = await sessionCartId(c, sessionSecret);
      const body = await bodyJson(c, 64 * 1024);
      await assertCartOpen(tx, tenant.id, cartId);
      let lines: ImportLine[];
      if (body.shareCode !== undefined) {
        lines = await readShare(tx, tenant.id, str(body.shareCode, 'shareCode', 16), cartId);
      } else {
        lines = parseImportLines(body.items);
      }
      const report = await importLines(tx, tenant.id, cartId, lines);
      return { status: 200, body: { cart: await loadCartView(tx, tenant.id, cartId), report } };
    }),
  );

  checkout.post(
    '/cart/share',
    d.idempotency(sql, async (c, tx) => {
      const tenant = c.get('tenant') as Tenant;
      const cartId = await sessionCartId(c, sessionSecret);
      return { status: 201, body: await createShare(tx, tenant.id, cartId) };
    }),
  );

  // "pedir de novo" — the order must be provably the caller's: its own session token, or a
  // customer token for the order's phone (a not-yet-proven one reaches only its anchor order)
  checkout.post(
    '/cart/reorder',
    d.idempotency(sql, async (c, tx) => {
      const tenant = c.get('tenant') as Tenant;
      const cartId = await sessionCartId(c, sessionSecret);
      const body = await bodyJson(c);
      const orderId = str(body.orderId, 'orderId', 64);
      if (!UUID_RE.test(orderId)) throw new HttpError(400, 'BAD_REQUEST', 'orderId must be a uuid');
      const order = (
        await tx<{ cart_id: string; customer_phone: string | null }[]>`
          select cart_id, customer_phone from orders where tenant_id = ${tenant.id} and id = ${orderId}
        `
      )[0];
      const viaToken =
        typeof body.orderToken === 'string' && body.orderToken.length < 200
          ? await verifySessionToken(body.orderToken, tenant.id, sessionSecret)
          : null;
      const customer = await customerOf(c, tx);
      const owns =
        order &&
        ((viaToken !== null && viaToken === order.cart_id) ||
          (customer !== null &&
            customer.phone === order.customer_phone &&
            (customer.proven || customer.anchorOrderId === orderId)));
      if (!owns) throw new HttpError(404, 'ORDER_NOT_FOUND', 'order not found');
      await assertCartOpen(tx, tenant.id, cartId);
      const report = await importLines(
        tx,
        tenant.id,
        cartId,
        await orderLines(tx, tenant.id, orderId),
      );
      return { status: 200, body: { cart: await loadCartView(tx, tenant.id, cartId), report } };
    }),
  );

  // ── live order: SSE ────────────────────────────────────────────────────────

  // One `order` event per new version (id = version): the current order on
  // connect, then each change as pg_notify lands. Closes at a terminal state or
  // after STREAM_MAX_MS (the Kernel reconnects). A 15s re-read covers a NOTIFY
  // lost while LISTEN reconnects; `Last-Event-ID` skips a version already seen.
  checkout.get('/orders/:id/events', async (c) => {
    const tenant = c.get('tenant');
    // a tracking link (vot.…) streams the status-only view
    const access = await storefrontOrderAccess(
      c.req.header('authorization'),
      tenant.id,
      c.req.param('id'),
      sessionSecret,
    );
    const orderId = uuidParam(c, 'id');
    const read = () =>
      withTenant(sql, tenant.id, (tx) => readStorefrontOrder(tx, tenant.id, orderId, access));
    // 404 before the stream opens — a stream is only for an order this session owns
    const first = await read();
    const release = d.orderWatch.take(ipOf(c), orderId);
    const lastId = Number(c.req.header('last-event-id'));
    const res = streamSSE(c, async (stream) => {
      let sent = Number.isInteger(lastId) && lastId > 0 ? lastId : 0;
      let finish!: () => void;
      let closed = false;
      const done = new Promise<void>((resolve) => {
        finish = () => {
          if (closed) return;
          closed = true;
          resolve();
        };
      });
      stream.onAbort(finish);
      const push = async (o: OrderView | OrderStatusView) => {
        if (o.version > sent) {
          sent = o.version;
          await stream.writeSSE({ event: 'order', id: String(o.version), data: JSON.stringify(o) });
        }
        if (TERMINAL_STATES.has(o.state)) finish();
      };
      // serialized: two wake-ups never race a stale read past a fresh one
      let chain = Promise.resolve();
      const refresh = () => {
        chain = chain.then(async () => {
          if (closed) return;
          try {
            await push(await read());
          } catch (err) {
            commerceLog.warn({ err, orderId }, 'order stream read failed');
            finish();
          }
        });
      };
      let unsubscribe = () => {};
      const beat = setInterval(() => void stream.write(':ka\n\n'), STREAM_HEARTBEAT_MS);
      const recheck = setInterval(refresh, STREAM_RECHECK_MS);
      const lifetime = setTimeout(finish, STREAM_MAX_MS);
      try {
        unsubscribe = await d.orderHub.subscribe(orderId, refresh);
        // re-read after subscribing: a change between `first` and now isn't lost
        await push(first);
        refresh();
        await done;
      } finally {
        release();
        unsubscribe();
        clearInterval(beat);
        clearInterval(recheck);
        clearTimeout(lifetime);
      }
    });
    c.header('cache-control', 'no-cache, no-transform');
    c.header('x-accel-buffering', 'no');
    return c.newResponse(res.body);
  });

  // ── online payment (Mercado Pago) ──────────────────────────────────────────

  const payCtx = (c: Context, cardForm: boolean, challengeDone = false): PayCtx => ({
    publicOrigin: d.publicOrigin(c),
    storeDomain: d.storeDomain ?? process.env.VENDUA_STORE_DOMAIN ?? 'vendua.com.br',
    cardForm,
    challengeDone,
    ...(d.provider.name === 'mercadopago' && process.env.MP_PUBLIC_KEY
      ? { publicKey: process.env.MP_PUBLIC_KEY }
      : {}),
  });
  const answered = async (tenantId: string, key: string) =>
    (
      await withTenant(
        sql,
        tenantId,
        (tx) => tx`
          select 1 from idempotency_keys
          where tenant_id = ${tenantId} and key = ${key} and response is not null
        `,
      )
    ).length > 0;

  // The order page asks how to pay: the live Pix QR, the card form (Kernel 1.19+ sends
  // `{"card":"form"}` when it wants the in-page form), a hosted checkout, or nothing left to do. Also the
  // card's sync point (a hosted return, a finished 3DS challenge) — it asks MP before the webhook.
  // per IP: shoppers behind one NAT (a shared wifi) pay at the same time
  checkout.use('/orders/:id/pay', limiter(60));
  // Mercado Pago runs before the recorded tx (never inside one): preparePayment is safe to
  // repeat (it reuses the live attempt or retries its reserved one), and a key that already has
  // an answer skips straight to the replay.
  checkout.post('/orders/:id/pay', async (c) => {
    const tenant = c.get('tenant') as Tenant;
    const orderId = uuidParam(c, 'id');
    // A signed WhatsApp link can pay its Pix order or the card payment for its delivery quote.
    const access = (c.req.header('authorization') ?? '').startsWith('Bearer vot.')
      ? await storefrontOrderAccess(
          c.req.header('authorization'),
          tenant.id,
          orderId,
          sessionSecret,
        )
      : null;
    const cartId = access
      ? await withTenant(sql, tenant.id, (tx) => trackedPaymentCartTx(tx, tenant.id, orderId))
      : await sessionCartId(c, sessionSecret);
    const key = requireIdemKey(c);
    const raw = await boundedText(c, 1_000);
    const body = raw.trim() !== '' ? parseJsonObject(raw) : {};
    const cardForm = body.card === 'form';
    const next = (await answered(tenant.id, key))
      ? null
      : await preparePayment(
          { sql, provider: d.provider, sessionSecret },
          tenant,
          orderId,
          cartId,
          {
            ...payCtx(c, cardForm, cardForm && body.challenge === 'complete'),
            cardInstallments: cardForm && body.cardInstallments === true,
            deviceId: deviceIdOr(body.deviceId),
          },
        );
    return d.idempotency(sql, async (_c, tx) => ({
      status: 200,
      body: {
        order: access
          ? await loadOrderStatusView(tx, tenant.id, orderId)
          : await loadOrderView(tx, tenant.id, orderId, cartId),
        next: next ?? { kind: 'none' },
      },
    }))(c);
  });

  // The card the shopper typed into Mercado Pago's fields on the order page, as MP's single-use
  // token — the card itself never reaches us. Same order as /pay: MP before the recorded tx.
  checkout.use('/orders/:id/card', limiter(30));
  checkout.post('/orders/:id/card', async (c) => {
    const tenant = c.get('tenant') as Tenant;
    const orderId = uuidParam(c, 'id');
    const access = (c.req.header('authorization') ?? '').startsWith('Bearer vot.')
      ? await storefrontOrderAccess(
          c.req.header('authorization'),
          tenant.id,
          orderId,
          sessionSecret,
        )
      : null;
    const cartId = access
      ? await withTenant(sql, tenant.id, (tx) => trackedPaymentCartTx(tx, tenant.id, orderId, true))
      : await sessionCartId(c, sessionSecret);
    const key = requireIdemKey(c);
    const next = (await answered(tenant.id, key))
      ? null
      : await payWithCard(
          { sql, provider: d.provider, sessionSecret },
          tenant,
          orderId,
          cartId,
          parseCardInput(await bodyJson(c, 4_000)),
          payCtx(c, true),
        );
    return d.idempotency(sql, async (_c, tx) => ({
      status: 200,
      body: {
        order: access
          ? await loadOrderStatusView(tx, tenant.id, orderId)
          : await loadOrderView(tx, tenant.id, orderId, cartId),
        next: next ?? { kind: 'none' },
      },
    }))(c);
  });

  // ── customer (sem senha, sem cadastro) ─────────────────────────────────────

  checkout.use('/customer/session', limiter(10));
  checkout.post(
    '/customer/session',
    d.idempotency(sql, async (c, tx) => {
      const tenant = c.get('tenant') as Tenant;
      const body = await bodyJson(c);
      const phone = validPhone(body.phone);
      const number = Number(body.orderNumber);
      if (!phone)
        throw new HttpError(422, 'INVALID_CUSTOMER', 'phone must have DDD + number', {
          field: 'phone',
        });
      if (!Number.isInteger(number) || number < 1 || number > 99_999_999)
        throw new HttpError(422, 'INVALID_CUSTOMER', 'orderNumber must be a positive integer', {
          field: 'orderNumber',
        });
      // order numbers are sequential: a phone gets a few guesses a day, then 429
      if (await sessionFailuresExceeded(tx, tenant.id, phone))
        throw new HttpError(429, 'RATE_LIMITED', 'too many requests — retry later');
      const anchor = await verifyByOrder(tx, tenant.id, phone, number);
      // one answer for "no such order" and "not this phone" — no enumeration signal
      if (!anchor) {
        // answered, not thrown: the failure row commits with the claim. A second tx here would
        // hold two pool connections per guess and starve the pool under parallel wrong guesses.
        await recordSessionFailure(tx, tenant.id, phone);
        return {
          status: 404,
          body: {
            error: {
              code: 'CUSTOMER_NOT_VERIFIED',
              message: 'no order with that number for this phone',
            },
          },
        };
      }
      const t = mintCustomerToken(sessionSecret, tenant.id, phone, anchor);
      return { status: 201, body: { customerToken: t.token, expiresAt: t.expiresAt, phone } };
    }),
  );

  checkout.get('/customer/orders', async (c) => {
    const tenant = c.get('tenant');
    const { phone, orders } = await withTenant(sql, tenant.id, async (tx) => {
      const who = await requireCustomer(
        tx,
        sessionSecret,
        tenant.id,
        c.req.header(CUSTOMER_HEADER),
        c.req.query('phone'),
      );
      return {
        phone: who.phone,
        orders: await ordersByPhone(
          tx,
          tenant.id,
          who.phone,
          30,
          who.proven ? undefined : who.anchorOrderId,
        ),
      };
    });
    c.header('cache-control', 'no-store');
    return c.json({ phone, orders });
  });

  checkout.get('/customer/loyalty', async (c) => {
    const tenant = c.get('tenant');
    const { phone, card } = await withTenant(sql, tenant.id, async (tx) => {
      const who = await requireCustomer(
        tx,
        sessionSecret,
        tenant.id,
        c.req.header(CUSTOMER_HEADER),
        c.req.query('phone'),
      );
      const settings = (
        await tx<StoreSettingsRow[]>`select * from store_settings where tenant_id = ${tenant.id}`
      )[0];
      return {
        phone: who.phone,
        // reward codes are redeemable coupons: only once the phone is proven
        card: await loyaltyCard(tx, tenant.id, who.phone, settings ?? null, new Date(), {
          withRewards: who.proven,
        }),
      };
    });
    c.header('cache-control', 'no-store');
    return c.json({ phone, loyalty: card });
  });

  // ── staff: commerce admin (the data Phase 3's merchant admin will edit) ─────

  const tenantBySlug = async (slug: string) => {
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(slug))
      throw new HttpError(404, 'TENANT_NOT_FOUND', 'no such storefront');
    const row = (
      await sql<{ id: string; slug: string }[]>`select id, slug from tenants where slug = ${slug}`
    )[0];
    if (!row) throw new HttpError(404, 'TENANT_NOT_FOUND', 'no such storefront');
    return row;
  };
  const claimTenant = <T>(
    c: Context,
    tenantId: string,
    work: (tx: Sql) => Promise<{ status: number; body: T }>,
  ) =>
    claimControl(sql, requireIdemKey(c), async (tx) => {
      await tx`select set_config('vendua.tenant_id', ${tenantId}, true)`;
      return work(tx);
    });
  const reply = <T>(c: Context, r: { status: number; body: T; replayed: boolean }) => {
    if (r.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(r.body as object, r.status as 200);
  };
  const base = '/control/v1/storefronts/:slug/commerce';

  const int = (v: unknown, name: string, min: number, max: number): number => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max)
      throw new HttpError(400, 'BAD_REQUEST', `${name} must be an integer ${min}–${max}`);
    return v;
  };
  const optInt = (v: unknown, name: string, min: number, max: number) =>
    v === undefined ? undefined : v === null ? null : int(v, name, min, max);
  const productIdOf = async (tx: Sql, tenantId: string, ref: unknown): Promise<string> => {
    const r = str(ref, 'product', 200);
    const row = (
      await tx<{ id: string }[]>`
        select id from products where tenant_id = ${tenantId}
          and (${UUID_RE.test(r) ? tx`id = ${r}` : tx`slug = ${r}`})
      `
    )[0];
    if (!row) throw new HttpError(404, 'PRODUCT_NOT_FOUND', `no product ${r}`);
    return row.id;
  };

  app.patch(`${base}/products/:product`, async (c) => {
    controlGate(c);
    const t = await tenantBySlug(c.req.param('slug'));
    const body = await bodyJson(c);
    const stockQuantity = optInt(body.stockQuantity, 'stockQuantity', 0, 1_000_000);
    const lowStockThreshold = optInt(body.lowStockThreshold, 'lowStockThreshold', 0, 1_000_000);
    const leadDays = optInt(body.preorderLeadDays, 'preorderLeadDays', 0, 60);
    const status = body.status;
    if (status !== undefined && !['active', 'sold_out', 'archived'].includes(status as string))
      throw new HttpError(400, 'BAD_REQUEST', 'status must be active, sold_out or archived');
    if (body.requiresPreorder !== undefined && typeof body.requiresPreorder !== 'boolean')
      throw new HttpError(400, 'BAD_REQUEST', 'requiresPreorder must be a boolean');
    const res = await claimTenant(c, t.id, async (tx) => {
      const id = await productIdOf(tx, t.id, c.req.param('product'));
      const stock = await setStock(tx, t.id, id, {
        ...(stockQuantity !== undefined ? { stockQuantity } : {}),
        ...(lowStockThreshold !== undefined ? { lowStockThreshold } : {}),
        ...(status !== undefined ? { status: status as string } : {}),
      });
      if (body.requiresPreorder !== undefined || leadDays !== undefined)
        await tx`
          update products set
            requires_preorder = ${body.requiresPreorder === undefined ? tx`requires_preorder` : (body.requiresPreorder as boolean)},
            preorder_lead_days = ${leadDays == null ? tx`preorder_lead_days` : leadDays}
          where tenant_id = ${t.id} and id = ${id}
        `;
      await emitAdminTx(tx, t.id, 'catalog', id);
      return {
        status: 200,
        body: {
          product: await getProductByIdAny(tx, t.id, id),
          restocked: stock.restocked,
          waitlistWoken: stock.waiting,
        },
      };
    });
    return reply(c, res);
  });

  app.put(`${base}/products/:product/media`, async (c) => {
    controlGate(c);
    const t = await tenantBySlug(c.req.param('slug'));
    const body = await bodyJson(c);
    if (!Array.isArray(body.media) || body.media.length > 12)
      throw new HttpError(400, 'BAD_REQUEST', 'media must be an array of at most 12');
    const media = (body.media as Record<string, unknown>[]).map((m, i) => {
      const url = str(m?.url, `media[${i}].url`, 1000);
      if (!/^(https:\/\/|\/)/.test(url))
        throw new HttpError(400, 'BAD_REQUEST', 'media urls must be https:// or root-relative');
      return {
        url,
        alt: m.alt === undefined || m.alt === null ? null : str(m.alt, 'alt', 200),
        width: optInt(m.width, 'width', 1, 10_000) ?? null,
        height: optInt(m.height, 'height', 1, 10_000) ?? null,
      };
    });
    const res = await claimTenant(c, t.id, async (tx) => {
      const id = await productIdOf(tx, t.id, c.req.param('product'));
      await tx`delete from product_media where tenant_id = ${t.id} and product_id = ${id}`;
      for (const [sort, m] of media.entries())
        await tx`
          insert into product_media (tenant_id, product_id, url, alt, width, height, sort)
          values (${t.id}, ${id}, ${m.url}, ${m.alt}, ${m.width}, ${m.height}, ${sort})
        `;
      await emitAdminTx(tx, t.id, 'catalog', id);
      return { status: 200, body: { product: await getProductByIdAny(tx, t.id, id) } };
    });
    return reply(c, res);
  });

  app.put(`${base}/products/:product/combo`, async (c) => {
    controlGate(c);
    const t = await tenantBySlug(c.req.param('slug'));
    const body = await bodyJson(c);
    if (!Array.isArray(body.slots) || body.slots.length > 8)
      throw new HttpError(400, 'BAD_REQUEST', 'slots must be an array of at most 8');
    const slots = (body.slots as Record<string, unknown>[]).map((s, i) => {
      const minSelect = int(s?.minSelect ?? 1, `slots[${i}].minSelect`, 0, 99);
      const maxSelect = int(s?.maxSelect ?? minSelect, `slots[${i}].maxSelect`, 1, 99);
      if (minSelect > maxSelect)
        throw new HttpError(400, 'BAD_REQUEST', `slots[${i}]: minSelect > maxSelect`);
      if (!Array.isArray(s.items) || s.items.length === 0 || s.items.length > 40)
        throw new HttpError(400, 'BAD_REQUEST', `slots[${i}].items must have 1–40 entries`);
      return {
        id: typeof s.id === 'string' && UUID_RE.test(s.id) ? s.id : null,
        name: str(s.name, `slots[${i}].name`, 80),
        minSelect,
        maxSelect,
        qtyPerItem: int(s.qtyPerItem ?? 1, `slots[${i}].qtyPerItem`, 1, 99),
        items: (s.items as Record<string, unknown>[]).map((it) => ({
          ref: it?.productId ?? it?.slug,
          priceDeltaCents: int(it?.priceDeltaCents ?? 0, 'priceDeltaCents', -100_000, 100_000),
        })),
      };
    });
    const res = await claimTenant(c, t.id, async (tx) => {
      const id = await productIdOf(tx, t.id, c.req.param('product'));
      const steps = [];
      for (const [i, s] of slots.entries()) {
        const items = [];
        for (const it of s.items) {
          const productId = await productIdOf(tx, t.id, it.ref);
          if (productId === id)
            throw new HttpError(400, 'BAD_REQUEST', 'a kit cannot contain itself');
          items.push({ productId, priceDeltaCents: it.priceDeltaCents });
        }
        if (s.minSelect > new Set(items.map((x) => x.productId)).size * s.qtyPerItem)
          throw new HttpError(
            400,
            'BAD_REQUEST',
            `slots[${i}]: minSelect is more than its items offer`,
          );
        steps.push({ ...s, items });
      }
      await saveKitStepsTx(tx, t.id, id, steps);
      await tx`update products set kind = ${slots.length ? 'combo' : 'simple'} where tenant_id = ${t.id} and id = ${id}`;
      await emitAdminTx(tx, t.id, 'catalog', id);
      return { status: 200, body: { product: await getProductByIdAny(tx, t.id, id) } };
    });
    return reply(c, res);
  });

  app.get(`${base}/coupons`, async (c) => {
    controlGate(c);
    const t = await tenantBySlug(c.req.param('slug'));
    const coupons = await withTenant(
      sql,
      t.id,
      (tx) => tx`
        select c.*, (select count(*)::int from coupon_redemptions r join orders o on o.id = r.order_id
                      where r.coupon_id = c.id and o.state not in ('cancelled', 'refunded')) as redemptions
        from coupons c where c.tenant_id = ${t.id} order by c.created_at desc limit 200
      `,
    );
    return c.json({ coupons });
  });

  const date = (v: unknown, name: string) => {
    if (v === undefined || v === null) return null;
    const d = new Date(str(v, name, 40));
    if (Number.isNaN(d.getTime()))
      throw new HttpError(400, 'BAD_REQUEST', `${name} must be a date`);
    return d;
  };

  app.post(`${base}/coupons`, async (c) => {
    controlGate(c);
    const t = await tenantBySlug(c.req.param('slug'));
    const body = await bodyJson(c);
    const code = normalizeCode(str(body.code, 'code', 32));
    if (!COUPON_CODE_RE.test(code))
      throw new HttpError(400, 'BAD_REQUEST', 'code must be 3–32 of A–Z, 0–9, _ or -');
    const kind = body.kind;
    if (kind !== 'percent' && kind !== 'fixed' && kind !== 'free_delivery')
      throw new HttpError(400, 'BAD_REQUEST', 'kind must be percent, fixed or free_delivery');
    const value =
      kind === 'free_delivery'
        ? 0
        : int(body.value, 'value', 1, kind === 'percent' ? 100 : 10_000_000);
    const startsAt = date(body.startsAt, 'startsAt');
    const endsAt = date(body.endsAt, 'endsAt');
    if (startsAt && endsAt && endsAt <= startsAt)
      throw new HttpError(400, 'BAD_REQUEST', 'endsAt must be after startsAt');
    const phone = body.phone === undefined || body.phone === null ? null : validPhone(body.phone);
    if (body.phone && !phone)
      throw new HttpError(400, 'BAD_REQUEST', 'phone must have DDD + number');
    const res = await claimTenant(c, t.id, async (tx) => {
      try {
        const row = (
          await tx`
            insert into coupons (tenant_id, code, kind, value, label, min_subtotal_cents, max_discount_cents,
                                 starts_at, ends_at, max_redemptions, per_phone_limit, first_order_only, phone, source)
            values (${t.id}, ${code}, ${kind}, ${value},
                    ${body.label === undefined || body.label === null ? null : str(body.label, 'label', 120)},
                    ${optInt(body.minSubtotalCents, 'minSubtotalCents', 0, 10_000_000) ?? 0},
                    ${optInt(body.maxDiscountCents, 'maxDiscountCents', 1, 10_000_000) ?? null},
                    ${startsAt}, ${endsAt},
                    ${optInt(body.maxRedemptions, 'maxRedemptions', 1, 1_000_000) ?? null},
                    ${optInt(body.perPhoneLimit, 'perPhoneLimit', 1, 1000) ?? null},
                    ${body.firstOrderOnly === true}, ${phone}, 'staff')
            returning *
          `
        )[0];
        await emitAdminTx(tx, t.id, 'marketing');
        return { status: 201, body: { coupon: row } };
      } catch (err) {
        if ((err as { code?: string }).code === '23505')
          throw new HttpError(409, 'COUPON_EXISTS', `coupon ${code} already exists`);
        throw err;
      }
    });
    return reply(c, res);
  });

  app.patch(`${base}/coupons/:code`, async (c) => {
    controlGate(c);
    const t = await tenantBySlug(c.req.param('slug'));
    const code = normalizeCode(c.req.param('code'));
    const body = await bodyJson(c);
    if (body.active !== undefined && typeof body.active !== 'boolean')
      throw new HttpError(400, 'BAD_REQUEST', 'active must be a boolean');
    const endsAt = date(body.endsAt, 'endsAt');
    const res = await claimTenant(c, t.id, async (tx) => {
      const row = (
        await tx<{ starts_at: Date | null; ends_at: Date | null }[]>`
          update coupons set active = ${body.active === undefined ? tx`active` : (body.active as boolean)},
            ends_at = ${body.endsAt === undefined ? tx`ends_at` : endsAt}
          where tenant_id = ${t.id} and code = ${code} returning *
        `
      )[0];
      if (!row) throw new HttpError(404, 'COUPON_NOT_FOUND', 'coupon not found');
      // thrown after the update: it rolls back with the tx
      if (row.starts_at && row.ends_at && row.ends_at <= row.starts_at)
        throw new HttpError(400, 'BAD_REQUEST', 'endsAt must be after startsAt');
      await emitAdminTx(tx, t.id, 'marketing');
      return { status: 200, body: { coupon: row } };
    });
    return reply(c, res);
  });

  app.patch(`${base}/settings`, async (c) => {
    controlGate(c);
    const t = await tenantBySlug(c.req.param('slug'));
    const body = await bodyJson(c);
    const res = await claimTenant(c, t.id, async (tx) => {
      if (body.pix !== undefined) {
        if (body.pix === null) {
          await tx`update store_settings set pix_key = null, pix_key_type = null, pix_beneficiary = null, pix_city = null where tenant_id = ${t.id}`;
        } else {
          const p = body.pix as Record<string, unknown>;
          const type = p.keyType as PixKeyType;
          if (!['cpf', 'cnpj', 'email', 'phone', 'random'].includes(type))
            throw new HttpError(
              400,
              'INVALID_PIX',
              'keyType must be cpf, cnpj, email, phone or random',
            );
          const key = normalizePixKey(str(p.key, 'pix.key', 100), type);
          if (!key) throw new HttpError(400, 'INVALID_PIX', `pix.key is not a valid ${type} key`);
          const beneficiary = str(p.beneficiary, 'pix.beneficiary', 25).trim();
          if (beneficiary.length < 2)
            throw new HttpError(400, 'INVALID_PIX', 'pix.beneficiary is required');
          const city = str(p.city ?? '', 'pix.city', 15).trim() || null;
          await tx`
            update store_settings set pix_key = ${key}, pix_key_type = ${type},
              pix_beneficiary = ${beneficiary}, pix_city = ${city}
            where tenant_id = ${t.id}
          `;
        }
      }
      if (body.loyalty !== undefined) {
        const program = body.loyalty === null ? null : readLoyalty(body.loyalty);
        if (body.loyalty !== null && !program)
          throw new HttpError(400, 'BAD_REQUEST', 'loyalty needs stampsRequired 2–50 and a reward');
        if (program) await requireFeature(tx, t.id, 'loyalty');
        await tx`update store_settings set loyalty = ${program ? tx.json(program as never) : null} where tenant_id = ${t.id}`;
      }
      if (body.location !== undefined) {
        const l = body.location as { latitude?: unknown; longitude?: unknown } | null;
        const lat = l === null ? null : Number(l.latitude);
        const lng = l === null ? null : Number(l.longitude);
        if (
          l !== null &&
          (!Number.isFinite(lat) ||
            !Number.isFinite(lng) ||
            Math.abs(lat!) > 90 ||
            Math.abs(lng!) > 180)
        )
          throw new HttpError(400, 'BAD_REQUEST', 'location needs latitude/longitude');
        await tx`update store_settings set latitude = ${lat}, longitude = ${lng} where tenant_id = ${t.id}`;
      }
      if (body.preorder !== undefined) {
        const p = body.preorder as { paymentMethods?: unknown; maxDays?: unknown };
        const methods = p.paymentMethods ?? ['pix'];
        if (
          !Array.isArray(methods) ||
          methods.length === 0 ||
          !methods.every((m) => isPaymentMethod(m))
        )
          throw new HttpError(
            400,
            'BAD_REQUEST',
            'preorder.paymentMethods must list payment methods',
          );
        await tx`
          update store_settings set preorder_payment_methods = ${tx.json(methods as string[])},
            preorder_max_days = ${int(p.maxDays ?? 30, 'preorder.maxDays', 1, 120)}
          where tenant_id = ${t.id}
        `;
      }
      const s = (
        await tx`
          select pix_key, pix_key_type, pix_beneficiary, pix_city, loyalty, latitude, longitude,
                 preorder_payment_methods, preorder_max_days
          from store_settings where tenant_id = ${t.id}
        `
      )[0];
      await emitAdminTx(tx, t.id, 'store');
      return { status: 200, body: { settings: s } };
    });
    return reply(c, res);
  });

  const zoneFields = (b: Record<string, unknown>, partial: boolean) => {
    const out: Record<string, unknown> = {};
    const want = (k: string) => !partial || b[k] !== undefined;
    if (want('name')) out.name = str(b.name, 'name', 80);
    if (b.kind !== undefined) {
      if (b.kind !== 'neighborhood' && b.kind !== 'radius' && b.kind !== 'polygon')
        throw new HttpError(400, 'BAD_REQUEST', 'kind must be neighborhood, radius or polygon');
      out.kind = b.kind;
    }
    // a new zone without a kind is a neighborhood zone (the column default)
    const kind = out.kind ?? (partial ? undefined : 'neighborhood');
    if (b.polygon !== undefined && b.polygon !== null) {
      const r = parsePolygon(b.polygon);
      if ('error' in r) throw new HttpError(400, 'BAD_REQUEST', r.error);
      if (kind !== undefined && kind !== 'polygon')
        throw new HttpError(400, 'BAD_REQUEST', 'only polygon zones take a polygon');
      out.polygon = r.polygon;
    } else if (kind !== undefined && kind !== 'polygon') out.polygon = null;
    if (b.neighborhoods !== undefined) {
      if (!Array.isArray(b.neighborhoods) || b.neighborhoods.length > 200)
        throw new HttpError(400, 'BAD_REQUEST', 'neighborhoods must be an array');
      out.neighborhoods = b.neighborhoods.map((n) => str(n, 'neighborhood', 120).trim());
    }
    if (b.maxDistanceKm !== undefined) {
      const km = b.maxDistanceKm === null ? null : Number(b.maxDistanceKm);
      if (km !== null && !(km > 0 && km <= 500))
        throw new HttpError(400, 'BAD_REQUEST', 'maxDistanceKm must be 0–500');
      out.max_distance_km = km;
    }
    const ints: [string, string, number, number][] = [
      ['feeCents', 'fee_cents', 0, 1_000_000],
      ['feePerKmCents', 'fee_per_km_cents', 0, 100_000],
      ['minOrderCents', 'min_order_cents', 0, 10_000_000],
      ['etaMin', 'eta_min_minutes', 0, 1440],
      ['etaMax', 'eta_max_minutes', 0, 1440],
    ];
    for (const [k, col, min, max] of ints)
      if (b[k] !== undefined) out[col] = int(b[k], k, min, max);
    if (b.freeDeliveryOverCents !== undefined)
      out.free_delivery_over_cents = optInt(
        b.freeDeliveryOverCents,
        'freeDeliveryOverCents',
        1,
        10_000_000,
      );
    if (b.active !== undefined) {
      if (typeof b.active !== 'boolean')
        throw new HttpError(400, 'BAD_REQUEST', 'active must be a boolean');
      out.active = b.active;
    }
    if (out.kind === 'radius' && !partial && out.max_distance_km == null)
      throw new HttpError(400, 'BAD_REQUEST', 'radius zones need maxDistanceKm');
    if (out.kind === 'polygon' && !partial && !out.polygon)
      throw new HttpError(400, 'BAD_REQUEST', 'polygon zones need a polygon');
    return out;
  };
  const zoneColumns = (tx: Sql, f: Record<string, unknown>) => ({
    ...f,
    ...(f.neighborhoods ? { neighborhoods: tx.json(f.neighborhoods as string[]) } : {}),
    ...(f.polygon ? { polygon: tx.json(f.polygon as LatLng[]) } : {}),
  });

  app.post(`${base}/zones`, async (c) => {
    controlGate(c);
    const t = await tenantBySlug(c.req.param('slug'));
    const fields = zoneFields(await bodyJson(c), false);
    const res = await claimTenant(c, t.id, async (tx) => {
      const row = (
        await tx`
          insert into delivery_zones ${tx(zoneColumns(tx, { tenant_id: t.id, ...fields }) as never)}
          returning *
        `
      )[0];
      await emitAdminTx(tx, t.id, 'store');
      return { status: 201, body: { zone: row } };
    });
    return reply(c, res);
  });

  app.patch(`${base}/zones/:zoneId`, async (c) => {
    controlGate(c);
    const t = await tenantBySlug(c.req.param('slug'));
    const zoneId = uuidParam(c, 'zoneId');
    const fields = zoneFields(await bodyJson(c), true);
    if (Object.keys(fields).length === 0)
      throw new HttpError(400, 'BAD_REQUEST', 'nothing to update');
    const res = await claimTenant(c, t.id, async (tx) => {
      const row = (
        await tx`
          update delivery_zones set ${tx(zoneColumns(tx, fields) as never)} where tenant_id = ${t.id} and id = ${zoneId} returning *
        `.catch((err: unknown) => {
          if (
            (err as { constraint_name?: string }).constraint_name === 'delivery_zones_polygon_check'
          )
            throw new HttpError(400, 'BAD_REQUEST', 'polygon zones need a polygon, and only they');
          throw err;
        })
      )[0];
      if (!row) throw new HttpError(404, 'ZONE_NOT_FOUND', 'zone not found');
      await emitAdminTx(tx, t.id, 'store');
      return { status: 200, body: { zone: row } };
    });
    return reply(c, res);
  });

  app.get(`${base}/orders`, async (c) => {
    controlGate(c);
    const t = await tenantBySlug(c.req.param('slug'));
    const state = c.req.query('state');
    if (state !== undefined && !(ORDER_STATES as readonly string[]).includes(state))
      throw new HttpError(400, 'BAD_REQUEST', 'unknown state');
    const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? 30) || 30));
    const orders = await withTenant(sql, t.id, async (tx) => {
      const ids = await tx<{ id: string }[]>`
        select id from orders where tenant_id = ${t.id} ${state ? tx`and state = ${state}` : tx``}
        order by placed_at desc limit ${limit}
      `;
      return loadOrderViews(
        tx,
        t.id,
        ids.map((r) => r.id),
      );
    });
    return c.json({ orders });
  });

  app.post(`${base}/orders/:orderId/transition`, async (c) => {
    controlGate(c);
    const t = await tenantBySlug(c.req.param('slug'));
    const orderId = uuidParam(c, 'orderId');
    const body = await bodyJson(c);
    const to = body.to as OrderState;
    if (!(ORDER_STATES as readonly string[]).includes(to))
      throw new HttpError(400, 'BAD_REQUEST', 'to must be an order state');
    const note = body.note === undefined ? undefined : str(body.note, 'note', 280);
    // like the admin: refund (or stop unpaid attempts) before the recorded tx, outside any tx
    const pre = await withTenant(
      sql,
      t.id,
      async (tx) =>
        (
          await tx<
            {
              state: OrderState;
              mode: DeliveryMode;
              online: boolean | null;
              status: string | null;
              deposit_cents: number | null;
              held: { id: string; charge: string | null }[];
            }[]
          >`
            select state, delivery ->> 'mode' as mode, (payment ->> 'online')::boolean as online,
                   payment ->> 'status' as status, deposit_cents,
                   coalesce((
                     select json_agg(json_build_object('id', p.id, 'charge', p.charge))
                     from payments p
                     where p.tenant_id = ${t.id} and p.order_id = ${orderId}
                       and p.status in ('approved', 'partially_refunded')
                       and p.review is distinct from 'amount_mismatch'
                   ), '[]'::json) as held
            from orders where tenant_id = ${t.id} and id = ${orderId}
          `
        )[0],
    );
    // like the admin, a cancel keeps a sinal that came in (0128): it goes back only by Estornar
    const keep =
      pre?.deposit_cents && to === 'cancelled'
        ? new Set(pre.held.filter((p) => p.charge !== 'balance').map((p) => p.id))
        : null;
    let refunded = 0;
    if (pre?.online && canTransition(pre.state, to, pre.mode)) {
      const pay = { sql, provider: d.provider, sessionSecret };
      const backNow = keep ? pre.held.filter((p) => !keep.has(p.id)).map((p) => p.id) : null;
      const captured =
        pre.status === 'paid' ||
        pre.status === 'partially_refunded' ||
        (!!pre.deposit_cents && pre.held.length > 0);
      if (backNow?.length || (!keep && (to === 'cancelled' || to === 'refunded') && captured))
        refunded = (
          await refundOrderPayments(pay, t.id, orderId, {
            amountCents: null,
            reason: note ?? `pedido ${to === 'cancelled' ? 'cancelado' : 'estornado'}`,
            requestedBy: null,
            key: `control:${requireIdemKey(c)}`,
            requireApproved: true,
            ...(backNow?.length ? { paymentIds: backNow } : {}),
          })
        ).refundedCents;
      if (to === 'cancelled' && (keep || !captured)) await cancelOpenAttempts(pay, t.id, orderId);
    }
    let res: Awaited<ReturnType<typeof claimTenant<{ order: OrderView }>>>;
    try {
      res = await claimTenant(c, t.id, async (tx) => {
        await transitionOrder(tx, t.id, orderId, to, 'staff', note ? { note } : {});
        return { status: 200, body: { order: await loadOrderView(tx, t.id, orderId) } };
      });
    } catch (err) {
      // as the admin's: the money already went back but the order moved on meanwhile (delivered,
      // say), so it ends refunded rather than an active order with nothing paid
      if (refunded && to === 'cancelled' && err instanceof HttpError && err.status === 409)
        await withTenant(sql, t.id, (tx) =>
          transitionOrder(tx, t.id, orderId, 'refunded', 'staff', {
            refundedCents: refunded,
            ...(note ? { note } : {}),
          }),
        ).catch((e) =>
          commerceLog.warn(
            { err: e, tenantId: t.id, orderId },
            'refunded cancel left the order as it was',
          ),
        );
      throw err;
    }
    if (res.status === 200 && (to === 'cancelled' || to === 'refunded'))
      await refundLeftovers({ sql, provider: d.provider, sessionSecret }, t.id, orderId);
    return reply(c, res);
  });

  app.get(`${base}/waitlist`, async (c) => {
    controlGate(c);
    const t = await tenantBySlug(c.req.param('slug'));
    const rows = await withTenant(
      sql,
      t.id,
      (tx) => tx`
        select p.id as "productId", p.slug, p.name, count(*)::int as waiting
        from notify_requests n join products p on p.id = n.product_id
        where n.tenant_id = ${t.id} and n.subject = 'product' and n.notified_at is null
        group by p.id order by waiting desc
      `,
    );
    return c.json({ waitlist: rows });
  });
}

/** Staff reads see archived products too. */
async function getProductByIdAny(tx: Sql, tenantId: string, id: string) {
  return (
    (await getProductById(tx, tenantId, id)) ??
    (
      await tx`select id, slug, name, status from products where tenant_id = ${tenantId} and id = ${id}`
    )[0]
  );
}
