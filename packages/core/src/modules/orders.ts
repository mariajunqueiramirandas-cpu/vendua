import { createHmac, timingSafeEqual } from 'node:crypto';
import { emitAdminTx } from '../admin/live.ts';
import type { Sql } from '../platform/db.ts';
import { HttpError, verifySessionToken } from '../platform/http.ts';
import { mintLoyaltyRewards } from './customer.ts';
import { enqueueOrderMessageTx, isOrderEvent } from '../store-whatsapp/messages.ts';
import { enqueueOrderPrintTx } from './printing/jobs.ts';
import { recordStaffEventTx, type OrderStep } from './staff-events.ts';
import { restoreInsumos } from './insumos.ts';
import { restoreStock } from './stock.ts';
import { dueCharge, sinalOf } from './sinal.ts';

export const ORDER_STATES = [
  'placed',
  'confirmed',
  'preparing',
  'ready',
  'out_for_delivery',
  'delivered',
  'cancelled',
  'refunded',
] as const;
export type OrderState = (typeof ORDER_STATES)[number];

const TRANSITIONS: Record<OrderState, OrderState[]> = {
  placed: ['confirmed', 'cancelled'],
  confirmed: ['preparing', 'cancelled'],
  preparing: ['ready', 'cancelled'],
  ready: ['out_for_delivery', 'delivered', 'cancelled'],
  out_for_delivery: ['delivered', 'cancelled'],
  delivered: ['refunded'],
  cancelled: [],
  refunded: [],
};

export const TERMINAL_STATES: ReadonlySet<string> = new Set(['delivered', 'cancelled', 'refunded']);

/** LISTEN channel for order changes — payload is the order id (see order-live.ts). */
export const ORDER_CHANNEL = 'vendua_order';

/** dine_in: taken at the PDV, eaten at the store (ADR 0035) */
export type DeliveryMode = 'pickup' | 'delivery' | 'dine_in';

/** only a delivery goes out: pickup and dine-in orders are handed over at the store */
function modeAllows(to: OrderState, mode: DeliveryMode): boolean {
  return to !== 'out_for_delivery' || mode === 'delivery';
}

export function canTransition(from: OrderState, to: OrderState, mode: DeliveryMode): boolean {
  return TRANSITIONS[from].includes(to) && modeAllows(to, mode);
}

export interface OrderRow {
  id: string;
  number: number;
  state: OrderState;
  customer: { name: string; phone: string };
  delivery: {
    mode: DeliveryMode;
    neighborhood?: string;
    address?: string;
    addressParts?: Record<string, string | null>;
    zoneName?: string | null;
    distanceKm?: number | null;
    /** distance pricing: road route, or the straight line × detour factor */
    distanceSource?: 'route' | 'estimate';
    feeCents?: number;
    quoteStatus?: 'pending' | 'quoted';
    etaMin?: number;
    etaMax?: number;
    /** distance pricing: the drive alone, minutes (Freio, 0125); absent on older orders */
    driveMinutes?: number | null;
    promisedFrom?: string | null;
    promisedTo?: string | null;
    /** minutes the store pushed the promise back after accepting ("atrasou"), summed */
    delayMinutes?: number;
    trackingUrl?: string;
    /** dine_in: the table's label (null at the counter) and its comanda */
    table?: string | null;
    tabId?: string | null;
  };
  payment: {
    /** 'sandbox' (offline methods — no provider) | 'mercadopago' | 'fake'; branch on `online` */
    provider: string;
    method: string;
    /** a store's own method (0160): the name it had when the order was placed */
    label?: string;
    status: string;
    /** charged through the provider (webhook-confirmed); false = the store confirms by hand */
    online?: boolean;
    instructions?: string;
    paidAt?: string | null;
    confirmedBy?: string | null;
    refundedCents?: number;
    pix?: {
      key?: string;
      keyType?: string;
      beneficiary?: string;
      copyPaste: string;
      expiresAt?: string | null;
    } | null;
    redirectUrl?: string | null;
    /** cash: the note the shopper pays with; null = exact money or not cash */
    changeForCents?: number | null;
  };
  subtotal_cents: number;
  delivery_fee_cents: number;
  discount_cents: number;
  payment_adjustment_cents: number;
  total_cents: number;
  coupon_code: string | null;
  notes: string | null;
  scheduled_for: string | null;
  delivery_vehicle?: 'moto' | 'car' | null;
  placed_at: string;
  updated_at: string;
  /** bumps on payment changes (migration 0054) */
  rev: number;
}

export interface OrderItemView {
  productId: string | null;
  slug: string;
  name: string;
  qty: number;
  unitPriceCents: number;
  modifiers: { name: string; groupName?: string; priceDeltaCents: number; qty: number }[];
  combo: { slotName: string; name: string; qty: number }[];
  lineTotalCents: number;
  /** the shopper's note for this line ("sem cebola"); null = none */
  note?: string | null;
}

export interface OrderView {
  id: string;
  number: number;
  state: OrderState;
  customer: OrderRow['customer'];
  delivery: OrderRow['delivery'];
  payment: OrderRow['payment'];
  items: OrderItemView[];
  notes: string | null;
  scheduledFor: string | null;
  /** 0159: the vehicle the delivery needs (its items'); null = the usual one */
  deliveryVehicle?: 'moto' | 'car' | null;
  subtotalCents: number;
  deliveryFeeCents: number;
  discountCents: number;
  /** the payment method's discount (<0) or surcharge (>0), migration 0067 */
  paymentAdjustmentCents: number;
  coupon: { code: string } | null;
  totalCents: number;
  placedAt: string;
  /** Present only for stand-alone manual sales. Null uses placedAt. */
  saleAt?: string | null;
  updatedAt: string;
  /** order_events + orders.rev: bumps on every transition and payment change — the live cursor */
  version: number;
  timeline: {
    at: string;
    from: string | null;
    to: string;
    actor: string;
    meta: Record<string, unknown>;
  }[];
}

export async function orderVersion(tx: Sql, tenantId: string, orderId: string): Promise<number> {
  return (
    (
      await tx<{ n: number }[]>`
      select (select count(*) from order_events e where e.tenant_id = ${tenantId} and e.order_id = o.id)::int
             + o.rev as n
      from orders o where o.tenant_id = ${tenantId} and o.id = ${orderId}
    `
    )[0]?.n ?? 0
  );
}

type OrderViewRow = OrderRow & {
  source: string;
  tab_id: string | null;
  sale_at: Date | null;
  events: {
    at: string;
    from_state: string | null;
    to_state: string;
    actor: string;
    meta: Record<string, unknown>;
  }[];
  items: {
    product_id: string | null;
    slug: string;
    name: string;
    qty: number;
    unit_price_cents: number;
    modifiers: { name: string; groupName?: string; priceDeltaCents: number; qty?: number }[];
    combo: { slotName: string; name: string; qty: number }[];
    line_total_cents: number;
    note: string | null;
  }[];
};

/** Orders with their items and timeline, one statement for any number of them; `where` filters
 *  `orders o` (the tenant is already applied). */
function orderViewRows(tx: Sql, tenantId: string, where: ReturnType<Sql>) {
  // events and items only count once the order (and its session) checks out
  return tx<OrderViewRow[]>`
    select o.id, o.number, o.state, o.customer, o.delivery, o.payment, o.subtotal_cents,
           o.delivery_fee_cents, o.discount_cents, o.payment_adjustment_cents, o.total_cents,
           o.coupon_code, o.notes, o.scheduled_for::text as scheduled_for, o.delivery_vehicle,
           o.placed_at, o.sale_at, o.source, o.tab_id, o.updated_at, o.rev,
           (select coalesce(json_agg(e order by e.at, e.id), '[]')
            from (select id, at, from_state, to_state, actor, meta from order_events
                  where tenant_id = o.tenant_id and order_id = o.id) e) as events,
           (select coalesce(json_agg(i order by i.sort), '[]')
            from (select sort, product_id, slug, name, qty, unit_price_cents, modifiers, combo,
                         line_total_cents, note
                  from order_items where tenant_id = o.tenant_id and order_id = o.id) i) as items
    from orders o where o.tenant_id = ${tenantId} ${where}
  `;
}

export async function loadOrderView(
  tx: Sql,
  tenantId: string,
  orderId: string,
  /** Session-scope: only the cart that produced the order may read it. */
  cartId?: string,
): Promise<OrderView> {
  const rows = await orderViewRows(
    tx,
    tenantId,
    tx`and o.id = ${orderId} ${cartId ? tx`and o.cart_id = ${cartId}` : tx``}`,
  );
  const order = rows[0];
  if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', 'order not found');
  return orderViewOf(order);
}

/** Several orders' views in one statement, in the order of `ids`; an id with no order is left out. */
export async function loadOrderViews(
  tx: Sql,
  tenantId: string,
  ids: readonly string[],
): Promise<OrderView[]> {
  if (ids.length === 0) return [];
  const rows = await orderViewRows(tx, tenantId, tx`and o.id = any(${ids as string[]}::uuid[])`);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [orderViewOf(row)] : [];
  });
}

function orderViewOf(order: OrderViewRow): OrderView {
  const { events, items } = order;
  return {
    id: order.id,
    number: order.number,
    state: order.state,
    customer: order.customer,
    delivery: order.delivery,
    payment: { ...order.payment, changeForCents: order.payment.changeForCents ?? null },
    items: items.map((i) => ({
      productId: i.product_id,
      slug: i.slug,
      name: i.name,
      qty: i.qty,
      unitPriceCents: i.unit_price_cents,
      modifiers: i.modifiers.map((m) => ({
        name: m.name,
        ...(m.groupName ? { groupName: m.groupName } : {}),
        priceDeltaCents: m.priceDeltaCents,
        qty: m.qty ?? 1,
      })),
      combo: i.combo.map((c) => ({ slotName: c.slotName, name: c.name, qty: c.qty })),
      lineTotalCents: i.line_total_cents,
      note: i.note ?? null,
    })),
    notes: order.notes,
    scheduledFor: order.scheduled_for,
    deliveryVehicle: order.delivery_vehicle ?? null,
    subtotalCents: order.subtotal_cents,
    deliveryFeeCents: order.delivery_fee_cents,
    discountCents: order.discount_cents,
    paymentAdjustmentCents: order.payment_adjustment_cents,
    coupon: order.coupon_code ? { code: order.coupon_code } : null,
    totalCents: order.total_cents,
    placedAt: order.placed_at,
    ...(order.source === 'pdv' && order.tab_id === null
      ? { saleAt: order.sale_at?.toISOString() ?? null }
      : {}),
    updatedAt: order.updated_at,
    version: events.length + order.rev,
    timeline: events.map((e) => ({
      // the format a timestamptz column serialized as before (json_agg writes its own offset)
      at: new Date(e.at).toISOString(),
      from: e.from_state,
      to: e.to_state,
      actor: e.actor,
      meta: e.meta,
    })),
  };
}

// A WhatsApp tracking link grants access to one order's limited view and supported payment.

const TRACK_PREFIX = 'vot';
const TRACK_TTL_S = 30 * 24 * 3600;

const trackSig = (secret: string, tenantId: string, orderId: string, exp: number) =>
  createHmac('sha256', `${secret}:order-track`)
    .update(`${TRACK_PREFIX}|${tenantId}|${orderId}|${exp}`)
    .digest('base64url');

/** A tracking link credential for one order, valid for 30 days from issuance. */
export function orderTrackToken(
  secret: string,
  tenantId: string,
  orderId: string,
  issuedAt: Date | string,
): string {
  const exp = Math.floor(new Date(issuedAt).getTime() / 1000) + TRACK_TTL_S;
  return `${TRACK_PREFIX}.${orderId}.${exp}.${trackSig(secret, tenantId, orderId, exp)}`;
}

/** The order id a tracking token names, or null (malformed, another store's, expired). */
export function verifyOrderTrackToken(
  token: string,
  secret: string,
  tenantId: string,
  now = new Date(),
): string | null {
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== TRACK_PREFIX) return null;
  const [, orderId, expRaw, sig] = parts as [string, string, string, string];
  const exp = Number(expRaw);
  if (!/^[0-9a-f-]{36}$/.test(orderId) || !/^\d{1,12}$/.test(expRaw)) return null;
  // an order is never placed in the future: no token may outlive a fresh one
  if (exp * 1000 < now.getTime() || exp * 1000 > now.getTime() + TRACK_TTL_S * 1000) return null;
  const a = Buffer.from(sig);
  const b = Buffer.from(trackSig(secret, tenantId, orderId, exp));
  return a.length === b.length && timingSafeEqual(a, b) ? orderId : null;
}

/** A tracking link shows order progress, items, the delivery quote and eligible payment. */
export interface OrderStatusView {
  statusOnly: true;
  id: string;
  number: number;
  state: OrderState;
  storeName: string;
  delivery: {
    mode: DeliveryMode;
    quoteStatus?: 'pending' | 'quoted';
    /** Only shared on a quoted order's own signed link. */
    feeCents?: number;
    promisedFrom: string | null;
    promisedTo: string | null;
    etaMin: number | null;
    etaMax: number | null;
    trackingUrl?: string;
    /** dine_in: the table's label (ADR 0036) */
    table?: string | null;
  };
  scheduledFor: string | null;
  placedAt: string;
  updatedAt: string;
  totalCents?: number;
  version: number;
  timeline: { at: string; to: string }[];
  items: {
    name: string;
    qty: number;
    modifiers: { name: string; groupName?: string; qty: number }[];
    combo: { slotName: string; name: string; qty: number }[];
    note: string | null;
  }[];
  /** Pix or card payment for the signed link, according to the order and payment method. */
  payment?: TrackingPayment | null;
}

export interface TrackingPayment {
  method?: 'card_online';
  status: string;
  online: boolean;
  /** what is due now: the order, or the part of it a sinal leaves (0 once paid) */
  dueCents: number;
  pix: { copyPaste: string; expiresAt: string | null } | null;
  sinal: {
    depositCents: number;
    balanceCents: number;
    depositPaid: boolean;
    balancePaid: boolean;
  } | null;
}

function trackingPayment(o: OrderView): TrackingPayment | null {
  const p = o.payment as OrderView['payment'] & {
    pix?: { copyPaste?: string; expiresAt?: string | null } | null;
  };
  const quotedCard = o.delivery.quoteStatus === 'quoted' && p.method === 'card_online';
  if (
    (!quotedCard && p.method !== 'pix') ||
    o.delivery.quoteStatus === 'pending' ||
    o.state === 'cancelled' ||
    o.state === 'refunded'
  )
    return null;
  const sinal = sinalOf(p);
  const dueCents = sinal ? (dueCharge(sinal)?.cents ?? 0) : p.status === 'paid' ? 0 : o.totalCents;
  return {
    ...(quotedCard ? { method: 'card_online' as const } : {}),
    status: String(p.status),
    online: p.online === true,
    dueCents,
    pix:
      dueCents && p.pix?.copyPaste
        ? { copyPaste: p.pix.copyPaste, expiresAt: p.pix.expiresAt ?? null }
        : null,
    sinal: sinal
      ? {
          depositCents: sinal.depositCents,
          balanceCents: sinal.balanceCents,
          depositPaid: !!sinal.depositPaidAt,
          balancePaid: !!sinal.balancePaidAt,
        }
      : null,
  };
}

/** A signed WhatsApp link pays its own Pix order or card delivery quote. */
export async function trackedPaymentCartTx(
  tx: Sql,
  tenantId: string,
  orderId: string,
  cardOnly = false,
) {
  const [o] = await tx<{ cart_id: string; method: string | null; quote_status: string | null }[]>`
    select cart_id, payment ->> 'method' as method, delivery ->> 'quoteStatus' as quote_status from orders
    where tenant_id = ${tenantId} and id = ${orderId}`;
  if (!o) throw new HttpError(404, 'ORDER_NOT_FOUND', 'order not found');
  if (
    !(o.method === 'card_online' && o.quote_status === 'quoted') &&
    (cardOnly || o.method !== 'pix')
  )
    throw new HttpError(401, 'SESSION_REQUIRED', 'a valid session token is required');
  return o.cart_id;
}

/** Whitelists the fields a tracking link may read (never spread the full view into it). */
export function orderStatusOf(o: OrderView, storeName: string): OrderStatusView {
  const d = o.delivery;
  return {
    statusOnly: true,
    id: o.id,
    number: o.number,
    state: o.state,
    storeName,
    delivery: {
      mode: d.mode,
      ...(d.quoteStatus ? { quoteStatus: d.quoteStatus } : {}),
      ...(d.quoteStatus === 'quoted' ? { feeCents: o.deliveryFeeCents } : {}),
      promisedFrom: d.promisedFrom ?? null,
      promisedTo: d.promisedTo ?? null,
      etaMin: d.etaMin ?? null,
      etaMax: d.etaMax ?? null,
      ...(d.trackingUrl && (o.state === 'out_for_delivery' || o.state === 'delivered')
        ? { trackingUrl: d.trackingUrl }
        : {}),
      ...(d.mode === 'dine_in' ? { table: d.table ?? null } : {}),
    },
    scheduledFor: o.scheduledFor,
    ...(d.quoteStatus === 'quoted' ? { totalCents: o.totalCents } : {}),
    placedAt: new Date(o.placedAt).toISOString(),
    updatedAt: new Date(o.updatedAt).toISOString(),
    version: o.version,
    payment: trackingPayment(o),
    timeline: o.timeline.map((e) => ({ at: e.at, to: e.to })),
    items: o.items.map((i) => ({
      name: i.name,
      qty: i.qty,
      modifiers: i.modifiers.map((m) => ({
        name: m.name,
        ...(m.groupName ? { groupName: m.groupName } : {}),
        qty: m.qty,
      })),
      combo: i.combo.map((c) => ({ slotName: c.slotName, name: c.name, qty: c.qty })),
      note: i.note ?? null,
    })),
  };
}

export async function loadOrderStatusView(
  tx: Sql,
  tenantId: string,
  orderId: string,
): Promise<OrderStatusView> {
  const [view, store] = await Promise.all([
    loadOrderView(tx, tenantId, orderId),
    tx<{ name: string }[]>`select name from tenants where id = ${tenantId}`,
  ]);
  return orderStatusOf(view, store[0]?.name ?? '');
}

/** The checkout's order reads: the cart session that placed it reads it all; a tracking link,
 *  only that order's status. */
export type StorefrontOrderAccess = { cartId: string } | { statusOnly: true };

export async function storefrontOrderAccess(
  authorization: string | undefined,
  tenantId: string,
  orderId: string,
  secret: string,
): Promise<StorefrontOrderAccess> {
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (token.startsWith(`${TRACK_PREFIX}.`)) {
    // one answer for a bad, expired or other order's link
    if (verifyOrderTrackToken(token, secret, tenantId) !== orderId)
      throw new HttpError(404, 'ORDER_NOT_FOUND', 'order not found');
    return { statusOnly: true };
  }
  const cartId = token ? await verifySessionToken(token, tenantId, secret) : null;
  if (!cartId) throw new HttpError(401, 'SESSION_REQUIRED', 'a valid session token is required');
  return { cartId };
}

export function readStorefrontOrder(
  tx: Sql,
  tenantId: string,
  orderId: string,
  access: StorefrontOrderAccess,
): Promise<OrderView | OrderStatusView> {
  return 'cartId' in access
    ? loadOrderView(tx, tenantId, orderId, access.cartId)
    : loadOrderStatusView(tx, tenantId, orderId);
}

/** The order's staff card (ADR 0023) moves on — at most once per order and step. */
export async function recordOrderStep(
  tx: Sql,
  tenantId: string,
  order: { id: string; number: number },
  to: OrderStep,
  actor: string | null,
): Promise<void> {
  const store = (await tx<{ name: string }[]>`select name from tenants where id = ${tenantId}`)[0];
  await recordStaffEventTx(
    tx,
    'order.updated',
    { orderId: order.id, number: order.number, storeName: store?.name ?? '', to, actor },
    { tenantId, dedupeKey: `order:${order.id}:${to}` },
  );
}

/** the steps the staff card shows; the kitchen's intermediate ones would only be noise */
const STAFF_STEPS: ReadonlySet<OrderState> = new Set(['delivered', 'cancelled', 'refunded']);

/** Applies a transition inside the tenant tx — order update + event + outbox commit atomically. */
export async function transitionOrder(
  tx: Sql,
  tenantId: string,
  orderId: string,
  to: OrderState,
  actor: string,
  meta: Record<string, unknown> = {},
  trackingUrl?: string,
): Promise<void> {
  // the lock also reads whether the store has the WhatsApp sender or an auto printer: the hooks
  // below re-check everything in a savepoint of their own, the flags only skip a store with neither
  const rows = await tx<
    {
      state: OrderState;
      mode: DeliveryMode;
      quote_status: string | null;
      payment: OrderRow['payment'];
      customer_phone: string | null;
      number: number;
      online: boolean;
      total_cents: number;
      whatsapp: boolean;
      printers: boolean;
    }[]
  >`
    select state, delivery ->> 'mode' as mode, delivery ->> 'quoteStatus' as quote_status, payment, customer_phone, number,
      coalesce((payment ->> 'online')::boolean, false) as online, total_cents,
      exists (select 1 from store_whatsapp w where w.tenant_id = ${tenantId} and w.wanted) as whatsapp,
      exists (select 1 from printers p where p.tenant_id = ${tenantId} and p.auto and p.archived_at is null) as printers
    from orders where tenant_id = ${tenantId} and id = ${orderId} for update
  `;
  const order = rows[0];
  if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', 'order not found');
  if (trackingUrl && order.mode !== 'delivery')
    throw new HttpError(422, 'BAD_REQUEST', 'tracking URL is only for delivery orders', {
      field: 'trackingUrl',
    });
  if (to === 'confirmed') {
    if (order.quote_status === 'pending')
      throw new HttpError(409, 'DELIVERY_QUOTE_PENDING', 'the delivery fee has not been quoted');
    if (
      order.quote_status === 'quoted' &&
      !['paid', 'partially_refunded'].includes(order.payment.status) &&
      !sinalOf(order.payment)?.depositPaidAt
    )
      throw new HttpError(409, 'DELIVERY_QUOTE_UNPAID', 'the delivery quote has not been paid');
  }
  if (!canTransition(order.state, to, order.mode)) {
    const why = `cannot move ${order.state} → ${to}`;
    // 409: the order moved on (a stale screen); 422: this order can never take that step
    throw modeAllows(to, order.mode)
      ? new HttpError(409, 'INVALID_ORDER_TRANSITION', why)
      : new HttpError(422, 'INVALID_ORDER_TRANSITION', `${why} on a ${order.mode} order`);
  }
  // one batch, executed in this order; the notifies are delivered on commit — live waiters
  // (order-live.ts) and the admin wake then, never on a rolled-back change
  await Promise.all([
    tx`update orders set state = ${to}, updated_at = now()
       ${trackingUrl ? tx`, delivery = delivery || ${tx.json({ trackingUrl })}` : tx``}
       where tenant_id = ${tenantId} and id = ${orderId}`.execute(),
    tx`
      insert into order_events (tenant_id, order_id, from_state, to_state, actor, meta)
      values (${tenantId}, ${orderId}, ${order.state}, ${to}, ${actor}, ${tx.json(meta as never)})
    `.execute(),
    tx`
      insert into outbox (tenant_id, topic, payload)
      values (${tenantId}, ${'order.' + to}, ${tx.json({ orderId, from: order.state, to })})
    `.execute(),
    tx`select pg_notify(${ORDER_CHANNEL}, ${orderId})`.execute(),
    emitAdminTx(tx, tenantId, 'order.changed', orderId),
  ]);
  if (order.state === 'placed') await emitAdminTx(tx, tenantId, 'order.alert_seen', orderId);
  if (to === 'cancelled') {
    await restoreStock(tx, tenantId, orderId);
    await restoreInsumos(tx, tenantId, orderId);
  }
  if (to === 'cancelled' || to === 'refunded') {
    // a counter sale's money leaves the drawer with it, while its caixa is still open (held, so
    // it can't close in between and lose the void from what it counted)
    const [caixa] = await tx<{ id: string }[]>`
      select id from cash_sessions where tenant_id = ${tenantId} and closed_at is null for share
    `;
    const by = String(meta.by ?? actor).slice(0, 80);
    if (caixa)
      await tx`
        update pdv_payments set voided_at = now(), voided_by = ${by},
          void_reason = ${to === 'cancelled' ? 'pedido cancelado' : 'pedido estornado'}
        where tenant_id = ${tenantId} and order_id = ${orderId} and voided_at is null
          and session_id = ${caixa.id}
      `;
    const back: { cents: number; reason: string }[] = [];
    // cash taken in a caixa already closed is handed back from this one's drawer
    const [earlier] = await tx<{ cents: number }[]>`
      select coalesce(sum(p.amount_cents), 0)::int as cents
      from pdv_payments p join cash_sessions s on s.tenant_id = p.tenant_id and s.id = p.session_id
      where p.tenant_id = ${tenantId} and p.order_id = ${orderId} and p.voided_at is null
        and p.method = 'cash' and s.closed_at is not null
    `;
    if (earlier && earlier.cents > 0)
      back.push({
        cents: earlier.cents,
        reason: `${to === 'cancelled' ? 'cancelamento' : 'estorno'} do pedido #${order.number}`,
      });
    // a round of a closed comanda: the comanda's payments carry no order id, so the round's
    // share of the cash it was paid with leaves this drawer (split as Relatórios splits it)
    if (to === 'refunded') {
      const [round] = await tx<{ cents: number }[]>`
        select (o.total_cents::bigint
                * coalesce(sum(p.amount_cents) filter (where p.method = 'cash'), 0)
                / nullif(sum(p.amount_cents), 0))::int as cents
        from orders o
        join pdv_tabs t on t.tenant_id = o.tenant_id and t.id = o.tab_id and t.status = 'closed'
        join pdv_payments p on p.tenant_id = o.tenant_id and p.tab_id = o.tab_id
          and p.voided_at is null
        where o.tenant_id = ${tenantId} and o.id = ${orderId} and o.payment ->> 'provider' = 'pdv'
        group by o.total_cents
      `;
      if (round && round.cents > 0)
        back.push({ cents: round.cents, reason: `estorno do pedido #${order.number} (comanda)` });
    }
    // with no drawer open the hand-back has nowhere to be booked, and the next caixa would close
    // short with nothing explaining it (the PDV's void refuses the same way)
    if (back.length && !caixa)
      throw new HttpError(409, 'PAYMENT_LOCKED', 'open the caixa to give the money back');
    for (const b of back)
      await tx`
        insert into cash_movements (tenant_id, session_id, kind, amount_cents, reason, by_name)
        values (${tenantId}, ${caixa!.id}, 'sangria', ${b.cents}, ${b.reason}, ${by})
      `;
  }
  if (to === 'delivered') await mintLoyaltyRewards(tx, tenantId, order.customer_phone);
  if (STAFF_STEPS.has(to))
    await recordOrderStep(
      tx,
      tenantId,
      { id: orderId, number: order.number },
      to as OrderStep,
      actor,
    );
  // the shopper hears it from the store's own WhatsApp (ADR 0026), when the store turned it on.
  // Money refunded online is told when it lands (syncOrderPayment); a refund the store made
  // itself is the whole order, told here.
  if (to === 'refunded') {
    // `unpaid`: a served round of a cancelled comanda leaves the books, but no money went back
    if (order.whatsapp && !order.online && meta.unpaid !== true)
      await enqueueOrderMessageTx(tx, tenantId, orderId, 'refunded', {
        occurrence: String(order.total_cents),
        refund: { cents: order.total_cents, full: true, online: false },
      });
  } else if (isOrderEvent(to) && order.whatsapp)
    await enqueueOrderMessageTx(tx, tenantId, orderId, to);
  // the kitchen ticket, on the step the store prints at (ADR 0027)
  if (to === 'confirmed' && order.printers)
    await enqueueOrderPrintTx(tx, tenantId, orderId, 'confirmed');
}
