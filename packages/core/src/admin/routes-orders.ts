import { capacityOn, type EncomendaCapacity } from '../modules/encomenda-capacity.ts';
import { deliveryWindow, freioConfig, queueTx, readyInMinutes } from '../modules/freio.ts';
import { loadSettings } from './routes-store.ts';
import { enqueueOrderMessageTx, enqueueSinalPaidTx } from '../store-whatsapp/messages.ts';
import { sinalOf, sinalPaid, type OrderSinal } from '../modules/sinal.ts';
import { customMethod, isCustomMethodId } from '../modules/payment-adjustments.ts';
import { quoteOrderDeliveryTx } from '../modules/delivery-quotes.ts';
import { MAX_CHANGE_CENTS, MAX_ORDER_CENTS } from '../modules/place-order.ts';
import { openCaixaRow } from '../modules/pdv/ledger.ts';
import { isBuiltInPdvMethod, PDV_METHODS, type PdvMethod } from '../modules/pdv/pricing.ts';
import type { Context } from 'hono';
import { withTenant, type Sql } from '../platform/db.ts';
import { HttpError, UUID_RE, bodyJson, uuidParam } from '../platform/http.ts';
import {
  ORDER_CHANNEL,
  ORDER_STATES,
  canTransition,
  loadOrderView,
  loadOrderViews,
  recordOrderStep,
  transitionOrder,
  type DeliveryMode,
  type OrderState,
  type OrderView,
} from '../modules/orders.ts';
import { tokenFor, type StoreToken } from '../modules/payments/connections.ts';
import { ProviderError } from '../modules/payments/provider.ts';
import {
  applyProviderPayment,
  cancelOpenAttempts,
  forward,
  markConnectionLater,
  markReview,
  offlinePayment,
  offlineSinalPayment,
  orderPayments,
  processStorePayment,
  syncOrderPayment,
  type ApplyResult,
  type PayDeps,
  type PaymentRow,
} from '../modules/payments/store-payments.ts';
import { log } from '../platform/log.ts';
import { audit } from './audit.ts';
import {
  int,
  isDate,
  need,
  oneOf,
  optInt,
  optText,
  type AdminDeps,
  type Merchant,
} from './context.ts';
import { handlers } from './handlers.ts';
import { emitAdminTx } from './live.ts';
import { markOrderAlertsSeenTx, orderAlertStatusTx } from './order-alerts.ts';

const refundLog = log.child({ mod: 'refunds' });

const ACTIVE = ['placed', 'confirmed', 'preparing', 'ready', 'out_for_delivery'];
const DONE = ['delivered', 'cancelled', 'refunded'];
/** accepted and still on its way: the steps whose promise "atrasou" can move */
const DELAYABLE: readonly OrderState[] = ['confirmed', 'preparing', 'ready', 'out_for_delivery'];
const METHODS = [
  'pix',
  'card_online',
  'card_on_delivery',
  'cash',
  'meal_voucher',
  'credit',
  'debit',
  'voucher',
  'mixed',
] as const;
const MODES = ['delivery', 'pickup', 'scheduled'] as const;
const UNPAID = ['pending', 'failed', 'expired'];
const SETTLED_ONLINE = [
  'approved',
  'partially_refunded',
  'refunded',
  'charged_back',
  'in_mediation',
];
const CHANGEABLE_METHODS = [
  'pix',
  'card_on_delivery',
  'cash',
  'meal_voucher',
  'credit',
  'debit',
  'voucher',
] as const;
const PAYMENT_METHOD_LABEL: Record<string, string> = {
  pix: 'Pix',
  card_online: 'Cartão online',
  card_on_delivery: 'Cartão na entrega',
  cash: 'Dinheiro',
  meal_voucher: 'Vale-refeição',
  credit: 'Crédito',
  debit: 'Débito',
  voucher: 'Vale-refeição',
  mixed: 'Misto',
  tab: 'Comanda',
};

export const STATE_LABEL: Record<OrderState, string> = {
  placed: 'novo',
  confirmed: 'aceito',
  preparing: 'preparando',
  ready: 'pronto',
  out_for_delivery: 'saiu para entrega',
  delivered: 'entregue',
  cancelled: 'cancelado',
  refunded: 'estornado',
};

export async function storeTz(tx: Sql, tenantId: string): Promise<string> {
  const row = (
    await tx<{ tz: string | null }[]>`
      select hours ->> 'timezone' as tz from store_settings where tenant_id = ${tenantId}
    `
  )[0];
  return row?.tz || 'America/Sao_Paulo';
}

export interface OrderListRow {
  id: string;
  number: number;
  state: OrderState;
  name: string;
  phone: string | null;
  totalCents: number;
  placedAt: string;
  mode: DeliveryMode;
  neighborhood: string | null;
  paymentMethod: string;
  /** the store's own method (0160): its name when the order was placed */
  paymentLabel: string | null;
  paymentStatus: string;
  itemCount: number;
  scheduledFor: string | null;
  /** 0159: moto | car when the delivery needs one */
  deliveryVehicle: 'moto' | 'car' | null;
}

export function orderListColumns(tx: Sql, at = tx`o.placed_at`) {
  return tx`
    o.id, o.number, o.state, o.customer ->> 'name' as name, o.customer_phone as phone,
    o.total_cents as "totalCents", ${at} as "placedAt", o.delivery ->> 'mode' as mode,
    o.delivery ->> 'neighborhood' as neighborhood,
    o.payment ->> 'method' as "paymentMethod", o.payment ->> 'label' as "paymentLabel",
    o.payment ->> 'status' as "paymentStatus",
    (select coalesce(sum(qty), 0)::int from order_items i where i.order_id = o.id) as "itemCount",
    o.scheduled_for::text as "scheduledFor", o.delivery_vehicle as "deliveryVehicle"
  `;
}

const BOARD_ACTIVE_MAX = 300;
const BOARD_DONE_MAX = 100;

function views(tx: Sql, tenantId: string, ids: { id: string }[]): Promise<OrderView[]> {
  return loadOrderViews(
    tx,
    tenantId,
    ids.map((r) => r.id),
  );
}

/** An admin request (or an automatic one) to give money back; `key` makes it replayable. */
export interface RefundRequest {
  amountCents: number | null;
  reason: string | null;
  requestedBy: string | null;
  /** the request's Idempotency-Key (or `auto:<payment>`): one reservation per payment per key */
  key: string;
  /** only these attempts (auto-refund of one payment) */
  paymentIds?: string[];
  /** closing the order: every refund of this request must be approved, not just accepted */
  requireApproved?: boolean;
}

interface Reservation {
  id: string;
  payment_id: string;
  amount_cents: number;
  status: string;
  provider_refund_id: string | null;
  provider_payment_id: string;
}

const refundFailed = (reason: string) =>
  new HttpError(409, 'REFUND_FAILED', 'Mercado Pago refused the refund', { reason });

/**
 * Refunds captured money through the provider, newest attempt first. Three steps, and Mercado
 * Pago is never called inside a DB transaction:
 *   1. reserve: `payment_refunds` rows keyed by (payment, request key) commit before MP is called;
 *   2. MP refund with idempotency key `refund:<reservation id>` — a retry of the same request
 *      re-sends the same reservation, so MP answers with the refund it already made;
 *   3. record MP's refund id and the amount MP says it refunded. A refund id we already hold, or
 *      a different amount, is never counted twice: refunded_cents only follows approved rows.
 * Reservations another request left unsent are settled against MP's refunded total first.
 */
export async function refundOrderPayments(
  d: PayDeps,
  tenantId: string,
  orderId: string,
  o: RefundRequest,
): Promise<{ refundedCents: number; remainingCents: number }> {
  await releaseUnsent(d, tenantId, orderId, o.key);
  const plan = await withTenant(d.sql, tenantId, async (tx) => {
    await tx`select id from orders where tenant_id = ${tenantId} and id = ${orderId} for update`;
    const mine = (key: string) => tx<Reservation[]>`
      select r.id, r.payment_id, r.amount_cents, r.status, r.provider_refund_id, p.provider_payment_id
      from payment_refunds r join payments p on p.id = r.payment_id
      where p.tenant_id = ${tenantId} and p.order_id = ${orderId} and r.request_key = ${key}
      order by r.created_at, r.id
    `;
    let rows = await mine(o.key);
    const tok = await tokenFor(tx, tenantId, d.sessionSecret, { read: true });
    const usable = !!tok && tok.provider === d.provider.name;
    if (!rows.length) {
      const pays = await tx<(PaymentRow & { left: number })[]>`
        select p.*, (p.amount_cents - greatest(p.refunded_cents,
                coalesce((select sum(r.amount_cents) from payment_refunds r
                          where r.payment_id = p.id and r.status <> 'rejected'), 0)))::int as left
        from payments p
        where p.tenant_id = ${tenantId} and p.order_id = ${orderId} and p.review is distinct from 'amount_mismatch'
          and p.status in ('approved', 'partially_refunded') and p.provider_payment_id is not null
          ${o.paymentIds ? tx`and p.id = any(${o.paymentIds})` : tx``}
        order by p.attempt desc for update of p
      `;
      const total = pays.reduce((s, r) => s + Math.max(0, r.left), 0);
      if (total <= 0) throw new HttpError(409, 'NOTHING_TO_REFUND', 'nothing left to refund');
      const want = o.amountCents ?? total;
      if (want > total)
        throw new HttpError(422, 'REFUND_TOO_LARGE', 'the refund is larger than what was paid', {
          field: 'amountCents',
          maxCents: total,
        });
      if (!usable) throw new HttpError(409, 'MP_NOT_CONNECTED', 'reconnect Mercado Pago to refund');
      let rest = want;
      for (const r of pays) {
        const amt = Math.min(rest, Math.max(0, r.left));
        if (amt <= 0) continue;
        await tx`
          insert into payment_refunds (tenant_id, payment_id, amount_cents, status, reason, requested_by, request_key)
          values (${tenantId}, ${r.id}, ${amt}, 'pending', ${o.reason?.slice(0, 200) ?? null},
                  ${o.requestedBy}, ${o.key})
        `;
        rest -= amt;
        if (rest <= 0) break;
      }
      rows = await mine(o.key);
    }
    const send = rows.filter((r) => r.status === 'pending' && !r.provider_refund_id);
    if (send.length && !usable)
      throw new HttpError(409, 'MP_NOT_CONNECTED', 'reconnect Mercado Pago to refund');
    return { tok: tok!, send };
  });

  for (const r of plan.send) {
    let refund;
    try {
      refund = await d.provider.refund(
        plan.tok.token,
        r.provider_payment_id,
        r.amount_cents,
        `refund:${r.id}`,
      );
    } catch (err) {
      markConnectionLater(d, tenantId, err, plan.tok);
      const code = err instanceof ProviderError ? err.code : 'unavailable';
      // unavailable: MP may or may not have done it — the reservation stays for this key's retry
      if (code === 'unavailable')
        throw new HttpError(503, 'PAYMENT_UNAVAILABLE', 'Mercado Pago is unavailable — try again', {
          reason: code,
        });
      await withTenant(
        d.sql,
        tenantId,
        (tx) =>
          tx`update payment_refunds set status = 'rejected', updated_at = now() where id = ${r.id} and provider_refund_id is null`,
      );
      if (err instanceof ProviderError && /insufficient|saldo|balance/i.test(err.message))
        throw new HttpError(
          409,
          'INSUFFICIENT_FUNDS',
          'not enough balance in Mercado Pago to refund',
        );
      throw refundFailed(code);
    }
    const outcome = await withTenant(d.sql, tenantId, (tx) =>
      recordRefund(tx, tenantId, r, refund),
    );
    if (outcome === 'amount' || outcome === 'stale')
      await resyncPayment(d, tenantId, plan.tok, r.provider_payment_id);
    if (outcome === 'duplicate') throw refundFailed('duplicate');
    if (refund.status === 'rejected') throw refundFailed('rejected');
  }

  return withTenant(d.sql, tenantId, async (tx) => {
    // a retry of a refused request fails the same way: it never passes as "refunded 0"
    const statuses = await tx<{ status: string }[]>`
      select r.status from payment_refunds r join payments p on p.id = r.payment_id
      where p.tenant_id = ${tenantId} and p.order_id = ${orderId} and r.request_key = ${o.key}
    `;
    if (statuses.some((r) => r.status === 'rejected')) throw refundFailed('rejected');
    if (o.requireApproved && statuses.some((r) => r.status !== 'approved'))
      throw refundFailed('pending');
    const done = (
      await tx<{ n: number }[]>`
        select coalesce(sum(r.amount_cents), 0)::int as n
        from payment_refunds r join payments p on p.id = r.payment_id
        where p.tenant_id = ${tenantId} and p.order_id = ${orderId} and r.request_key = ${o.key}
          and r.status <> 'rejected'
      `
    )[0]!.n;
    const left = (
      await tx<{ n: number }[]>`
        select coalesce(sum(greatest(0, p.amount_cents - greatest(p.refunded_cents,
          coalesce((select sum(r.amount_cents) from payment_refunds r
                    where r.payment_id = p.id and r.status <> 'rejected'), 0)))), 0)::int as n
        from payments p
        where p.tenant_id = ${tenantId} and p.order_id = ${orderId} and p.review is distinct from 'amount_mismatch'
          and p.status in ('approved', 'partially_refunded')
      `
    )[0]!.n;
    return { refundedCents: done, remainingCents: left };
  });
}

/** Step 3: MP's answer onto the reservation; money is counted from approved rows only. */
async function recordRefund(
  tx: Sql,
  tenantId: string,
  r: Reservation,
  refund: { id: string; amountCents: number; status: 'pending' | 'approved' | 'rejected' },
): Promise<'ok' | 'duplicate' | 'amount' | 'stale'> {
  // the order before its payment, as applyProviderPayment locks them: the other way round a
  // webhook for this payment deadlocks with it
  await tx`
    select 1 from orders
    where tenant_id = ${tenantId}
      and id = (select order_id from payments where tenant_id = ${tenantId} and id = ${r.payment_id})
    for update
  `;
  const pay = (
    await tx<PaymentRow[]>`select * from payments where id = ${r.payment_id} for update`
  )[0]!;
  const refundId = refund.id ? refund.id.slice(0, 64) : null;
  if (refundId) {
    const dup = await tx`
      select 1 from payment_refunds where provider_refund_id = ${refundId} and id <> ${r.id}
    `;
    if (dup.length) {
      refundLog.error(
        { tenantId, refundId, reservation: r.id },
        'provider returned a refund we already hold',
      );
      await tx`update payment_refunds set status = 'rejected', updated_at = now() where id = ${r.id}`;
      await markReview(tx, tenantId, pay, 'refund_duplicate');
      return 'duplicate';
    }
  }
  const amount = refund.amountCents > 0 ? refund.amountCents : r.amount_cents;
  // a webhook's reconcile may already have approved this reservation (it sets no provider id):
  // MP's slower synchronous "pending" never takes that back
  await tx`
    update payment_refunds set provider_refund_id = ${refundId}, amount_cents = ${amount},
      status = case when status = 'approved' then status else ${refund.status} end,
      updated_at = now()
    where id = ${r.id} and provider_refund_id is null
  `;
  const approved = (
    await tx<{ n: number }[]>`
      select coalesce(sum(amount_cents), 0)::int as n from payment_refunds
      where payment_id = ${pay.id} and status = 'approved'
    `
  )[0]!.n;
  const refunded = Math.min(pay.amount_cents, Math.max(pay.refunded_cents, approved));
  if (refunded !== pay.refunded_cents) {
    const status = forward(
      pay.status,
      refunded >= pay.amount_cents ? 'refunded' : 'partially_refunded',
    );
    await tx`
      update payments set refunded_cents = ${refunded}, status = ${status}, updated_at = now()
      where id = ${pay.id}
    `;
  }
  await syncOrderPayment(tx, tenantId, pay.order_id);
  if (amount !== r.amount_cents) {
    refundLog.error(
      { tenantId, reservation: r.id, asked: r.amount_cents, got: amount },
      'refund amount differs',
    );
    await markReview(tx, tenantId, pay, 'refund_amount_mismatch');
    return 'amount';
  }
  // MP already held refunds made outside Venduá (its panel): this one adds to them, which only
  // MP's own total can tell
  const before = approved - (refund.status === 'approved' ? amount : 0);
  return pay.refunded_cents > before ? 'stale' : 'ok';
}

/** Provider truth for one payment, applied (outside any tx for the fetch). */
async function resyncPayment(
  d: PayDeps,
  tenantId: string,
  tok: StoreToken,
  providerPaymentId: string,
  release?: { exceptKey: string },
) {
  try {
    const p = await d.provider.getPayment(tok.token, providerPaymentId);
    await withTenant(d.sql, tenantId, (tx) =>
      applyProviderPayment(tx, tenantId, p, release ? { release } : {}),
    );
  } catch (err) {
    refundLog.warn({ err, tenantId, providerPaymentId }, 'refund resync failed');
  }
}

/** Reservations other requests never got to MP: MP's refunded total decides what they were. */
async function releaseUnsent(d: PayDeps, tenantId: string, orderId: string, key: string) {
  const { tok, ids } = await withTenant(d.sql, tenantId, async (tx) => ({
    tok: await tokenFor(tx, tenantId, d.sessionSecret, { read: true }),
    ids: await tx<{ id: string }[]>`
      select distinct p.provider_payment_id as id
      from payment_refunds r join payments p on p.id = r.payment_id
      where p.tenant_id = ${tenantId} and p.order_id = ${orderId} and r.status = 'pending'
        and r.provider_refund_id is null and r.request_key is distinct from ${key}
        and p.provider_payment_id is not null
        -- one whose MP call may still be in flight is left alone
        and r.created_at < now() - interval '5 minutes'
    `,
  }));
  if (!tok || tok.provider !== d.provider.name) return;
  for (const { id } of ids) await resyncPayment(d, tenantId, tok, id, { exceptKey: key });
}

/** Money that landed on a cancelled/refunded order goes straight back (or waits for a person). */
export async function autoRefundIfClosed(d: PayDeps, tenantId: string, r: ApplyResult) {
  if (!r.applied || !r.closed) return;
  const refundable = await withTenant(d.sql, tenantId, async (tx) =>
    (await keptSinalTx(tx, tenantId, r.orderId, r.paymentRowId))
      ? 0
      : ((await orderPayments(tx, tenantId, r.orderId)).find((p) => p.id === r.paymentRowId)
          ?.refundableCents ?? 0),
  );
  if (refundable <= 0) return;
  try {
    await refundOrderPayments(d, tenantId, r.orderId, {
      amountCents: null,
      reason: 'pagamento de um pedido já encerrado',
      requestedBy: null,
      key: `auto:${r.paymentRowId}`,
      paymentIds: [r.paymentRowId],
    });
  } catch (err) {
    refundLog.error({ err, tenantId, paymentId: r.paymentRowId }, 'auto-refund failed');
    await withTenant(d.sql, tenantId, async (tx) => {
      const row = (await tx<PaymentRow[]>`select * from payments where id = ${r.paymentRowId}`)[0];
      if (row) await markReview(tx, tenantId, row, 'refund_failed');
    });
  }
}

/** Webhook / dev / job entry: fetch + apply, then send back money a closed order can't keep. */
export async function settleProviderPayment(
  d: PayDeps,
  tenantId: string,
  providerPaymentId: string,
) {
  const r = await processStorePayment(d, tenantId, providerPaymentId);
  if (r.applied) await autoRefundIfClosed(d, tenantId, r);
  return r;
}

/**
 * After an order closes: anything still captured on it (a payment approved between our pre-read
 * and the transition) goes back too.
 */
/**
 * Festa calculada F2 (0128): a sinal (or a whole-order payment) of a sinal order that came in
 * before the order closed stays with the store — the policy is the store's, and a manager gives
 * it back with Estornar. Money that lands after the close still goes straight back.
 */
async function keptSinalTx(tx: Sql, tenantId: string, orderId: string, paymentId: string) {
  const [k] = await tx<{ kept: boolean }[]>`
    select coalesce(p.charge, 'whole') <> 'balance' and p.approved_at is not null
           and p.approved_at < coalesce((
             select min(e.at) from order_events e
             where e.tenant_id = ${tenantId} and e.order_id = o.id
               and e.to_state in ('cancelled', 'refunded')), 'infinity') as kept
    from orders o join payments p on p.tenant_id = o.tenant_id and p.order_id = o.id
    where o.tenant_id = ${tenantId} and o.id = ${orderId} and p.id = ${paymentId}
      and o.deposit_cents is not null`;
  return k?.kept === true;
}

export async function refundLeftovers(d: PayDeps, tenantId: string, orderId: string) {
  const rows = await withTenant(d.sql, tenantId, (tx) => orderPayments(tx, tenantId, orderId));
  for (const r of rows)
    if (r.refundableCents > 0)
      await autoRefundIfClosed(d, tenantId, {
        applied: true,
        orderId,
        changed: false,
        paymentRowId: r.id,
        closed: true,
      });
}

/**
 * A sinal order paid by the store's own Pix: a manager marks the part that landed (or undoes the
 * last one marked). The Pix shown and sent moves on to the part still due.
 */
async function markSinal(
  tx: Sql,
  tenantId: string,
  m: Merchant,
  id: string,
  number: number,
  sinal: OrderSinal,
  status: 'paid' | 'pending',
  charge: 'deposit' | 'all',
  offline = false,
) {
  const now = new Date().toISOString();
  const next: OrderSinal = { ...sinal };
  if (status === 'paid') {
    if (!next.depositPaidAt) Object.assign(next, { depositPaidAt: now, depositVia: 'manual' });
    if (charge === 'all' && !next.balancePaidAt)
      Object.assign(next, { balancePaidAt: now, balanceVia: 'manual' });
  } else if (next.balancePaidAt) Object.assign(next, { balancePaidAt: null, balanceVia: null });
  else Object.assign(next, { depositPaidAt: null, depositVia: null });
  const settings = await loadSettings(tx, tenantId);
  const full = sinalPaid(next);
  const off = offlineSinalPayment(settings, number, next);
  const patch = {
    ...(offline ? { online: false, provider: 'sandbox', redirectUrl: null } : {}),
    sinal: next,
    status: full ? 'paid' : 'pending',
    paidAt: full ? next.balancePaidAt : null,
    confirmedBy: next.depositPaidAt ? m.name : null,
    pix: off.pix,
    instructions: off.instructions,
  };
  await tx`
    update orders set payment = payment || ${tx.json(patch as never)}, rev = rev + 1, updated_at = now()
    where tenant_id = ${tenantId} and id = ${id}
  `;
  await tx`select pg_notify(${ORDER_CHANNEL}, ${id})`;
  if (full && !sinal.balancePaidAt) {
    await recordOrderStep(tx, tenantId, { id, number }, 'paid', 'merchant');
    await enqueueOrderMessageTx(tx, tenantId, id, 'paid');
  } else if (next.depositPaidAt && !sinal.depositPaidAt) await enqueueSinalPaidTx(tx, tenantId, id);
  const what = (s: OrderSinal) =>
    s.balancePaidAt ? 'pago' : s.depositPaidAt ? 'sinal recebido' : 'a pagar';
  await audit(tx, tenantId, m, {
    action: `order.payment.${status}`,
    entity: 'order',
    entityId: id,
    summary: `pedido #${number}: ${what(sinal)} → ${what(next)}`,
    before: { payment: sinal },
    after: { payment: next },
  });
  await emitAdminTx(tx, tenantId, 'order.changed', id);
  return { status: 200, body: { order: await loadOrderView(tx, tenantId, id) } };
}

const requestKey = (c: Context) => {
  const key = c.req.header('idempotency-key');
  if (!key)
    throw new HttpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
  if (key.length > 200) throw new HttpError(400, 'BAD_REQUEST', 'Idempotency-Key too long');
  return key;
};

const brl = (cents: number) =>
  (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const PAID_ONLINE = ['paid', 'partially_refunded'];

export function mountOrders(d: AdminDeps) {
  const { admin } = d;
  const { read, write, named } = handlers(d);
  const pay = { sql: d.sql, provider: d.provider, sessionSecret: d.sessionSecret };
  const lockPayment = async (tx: Sql, tenantId: string, id: string) =>
    (
      await tx<
        {
          number: number;
          state: OrderState;
          mode: DeliveryMode;
          total_cents: number;
          payment: { online?: boolean; status?: string } & Record<string, unknown>;
        }[]
      >`
        select number, state, delivery ->> 'mode' as mode, total_cents, payment from orders
        where tenant_id = ${tenantId} and id = ${id} for update
      `
    )[0];

  // The live board: everything still moving, plus what finished today, plus
  // encomendas due today. Future encomendas live in /orders/scheduled.
  admin.get(
    '/orders/board',
    read('attendant', async (tx, t) => {
      const settings = (
        await tx<{ tz: string | null; m: number }[]>`
          select hours ->> 'timezone' as tz, coalesce(accept_target_minutes, 5) as m
          from store_settings where tenant_id = ${t.id}
        `
      )[0];
      const tz = settings?.tz || 'America/Sao_Paulo';
      // the board's orders (with their views) and the upcoming count go out together
      const [orders, [upcoming]] = await Promise.all([
        // each part capped on its own, newest kept: a busy day's finished sales (a counter sale
        // is delivered at once) must never push a new order off the board
        tx<{ id: string }[]>`
          select id from (
            (select id, placed_at from orders
             where tenant_id = ${t.id} and state = any(${ACTIVE})
               and (scheduled_for is null or scheduled_for <= (now() at time zone ${tz})::date
                    or delivery ->> 'quoteStatus' = 'pending')
             order by placed_at desc limit ${BOARD_ACTIVE_MAX})
            union all
            (select id, placed_at from orders
             where tenant_id = ${t.id} and state = any(${DONE})
               and (updated_at at time zone ${tz})::date = (now() at time zone ${tz})::date
             order by placed_at desc limit ${BOARD_DONE_MAX})
          ) b
          order by placed_at
        `.then((ids) => views(tx, t.id, ids)),
        tx<{ n: number }[]>`
          select count(*)::int as n from orders
          where tenant_id = ${t.id} and state = any(${ACTIVE})
            and scheduled_for > (now() at time zone ${tz})::date
        `,
      ]);
      return {
        orders,
        scheduledUpcoming: upcoming!.n,
        acceptTargetMinutes: settings?.m ?? 5,
        now: new Date().toISOString(),
      };
    }),
  );

  // History with search + filters; the order number breaks ties on the sale timestamp.
  admin.get(
    '/orders',
    named('orders').read('attendant', async (tx, t, _m, c) => {
      const q = (c.req.query('q') ?? '').trim().slice(0, 80);
      const state = c.req.query('state');
      if (state && state !== 'active' && !(ORDER_STATES as readonly string[]).includes(state))
        throw new HttpError(400, 'BAD_REQUEST', 'unknown state');
      const from = c.req.query('from');
      const to = c.req.query('to');
      if ((from && !isDate(from)) || (to && !isDate(to)))
        throw new HttpError(400, 'BAD_REQUEST', 'from/to must be YYYY-MM-DD');
      const before = c.req.query('before');
      const [beforeAt, beforeNumber, extra] = before?.split('~') ?? [];
      const beforeMs = Date.parse(beforeAt ?? '');
      if (
        before &&
        (!(beforeMs >= Date.parse('0001-01-01') && beforeMs < Date.UTC(10000, 0, 1)) ||
          (beforeNumber !== undefined &&
            (extra !== undefined ||
              !/^[1-9]\d{0,9}$/.test(beforeNumber) ||
              Number(beforeNumber) > 2_147_483_647 ||
              !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{6}Z$/.test(beforeAt!) ||
              !isDate(beforeAt!.slice(0, 10)))))
      )
        throw new HttpError(400, 'BAD_REQUEST', 'before must be a timestamp');
      const filter = <T extends string>(name: string, allowed: readonly T[]): T | undefined => {
        const v = c.req.query(name);
        if (!v) return undefined;
        if (!(allowed as readonly string[]).includes(v))
          throw new HttpError(400, 'BAD_REQUEST', `unknown ${name}`);
        return v as T;
      };
      // a store's own method (0160) by its id, even one it deleted: its orders keep the id
      const method = isCustomMethodId(c.req.query('method'))
        ? c.req.query('method')
        : filter('method', METHODS);
      const mode = filter('mode', MODES);
      const unpaid = ['1', 'true'].includes(filter('unpaid', ['1', 'true', '0', 'false']) ?? '');
      const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? 40) || 40));
      const tz = await storeTz(tx, t.id);
      const at = tx`coalesce(o.sale_at, o.placed_at)`;
      const digits = q.replace(/\D/g, '');
      const like = `%${q.toLowerCase().replace(/[%_\\]/g, '')}%`;
      const rows = await tx<(OrderListRow & { cursorAt: string })[]>`
        select ${orderListColumns(tx, at)},
               to_char(${at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "cursorAt"
        from orders o
        where o.tenant_id = ${t.id}
          ${state === 'active' ? tx`and o.state = any(${ACTIVE})` : state ? tx`and o.state = ${state}` : tx``}
          ${from ? tx`and (${at} at time zone ${tz})::date >= ${from}::date` : tx``}
          ${to ? tx`and (${at} at time zone ${tz})::date <= ${to}::date` : tx``}
          ${beforeNumber ? tx`and (${at}, o.number) < (${beforeAt!}::timestamptz, ${Number(beforeNumber)})` : before ? tx`and ${at} < ${new Date(beforeMs)}` : tx``}
          ${method ? tx`and o.payment ->> 'method' = ${method}` : tx``}
          ${mode === 'scheduled' ? tx`and o.scheduled_for is not null` : mode ? tx`and o.delivery ->> 'mode' = ${mode}` : tx``}
          ${unpaid ? tx`and coalesce(o.payment ->> 'status', 'pending') = any(${UNPAID}) and o.state <> 'cancelled'` : tx``}
          ${
            q
              ? tx`and (${/^#?\d{1,8}$/.test(q) ? tx`o.number = ${Number(q.replace('#', ''))} or` : tx``}
                  lower(o.customer ->> 'name') like ${like}
                  ${digits.length >= 4 ? tx`or o.customer_phone like ${'%' + digits + '%'}` : tx``})`
              : tx``
          }
        order by ${at} desc, o.number desc
        limit ${limit + 1}
      `;
      const more = rows.length > limit;
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        orders: page.map(({ cursorAt: _, ...order }) => order),
        next: more && last ? `${last.cursorAt}~${last.number}` : null,
      };
    }),
  );

  // Encomendas calendar (scheduled_for is a local date).
  admin.get(
    '/orders/scheduled',
    named('orders.scheduled').read('attendant', async (tx, t, _m, c) => {
      const from = c.req.query('from');
      const to = c.req.query('to');
      if (!isDate(from) || !isDate(to))
        throw new HttpError(400, 'BAD_REQUEST', 'from and to are required (YYYY-MM-DD)');
      const span = (Date.parse(to) - Date.parse(from)) / 86_400_000;
      if (!(span >= 0 && span <= 62))
        throw new HttpError(400, 'BAD_REQUEST', 'the range must be 0–62 days');
      const rows = await tx<OrderListRow[]>`
        select ${orderListColumns(tx)} from orders o
        where o.tenant_id = ${t.id} and o.scheduled_for between ${from}::date and ${to}::date
          and o.state not in ('cancelled', 'refunded')
        order by o.scheduled_for, o.placed_at
        limit 500
      `;
      // over the whole range, not just the 500 rows listed
      const days = await tx<{ date: string; count: number; totalCents: number }[]>`
        select o.scheduled_for::text as date, count(*)::int as count,
               coalesce(sum(o.total_cents), 0)::int as "totalCents"
        from orders o
        where o.tenant_id = ${t.id} and o.scheduled_for between ${from}::date and ${to}::date
          and o.state not in ('cancelled', 'refunded')
        group by o.scheduled_for
        order by o.scheduled_for
      `;
      // Festa calculada (0126): each day's ceiling, where the store set one
      const [st] = await tx<{ cap: EncomendaCapacity | null }[]>`
        select encomenda_capacity as cap from store_settings where tenant_id = ${t.id}`;
      const caps: Record<string, number> = {};
      if (st?.cap)
        for (
          let d = Date.parse(`${from}T12:00:00Z`);
          d <= Date.parse(`${to}T12:00:00Z`);
          d += 86_400_000
        ) {
          const day = new Date(d).toISOString().slice(0, 10);
          const c = capacityOn(st.cap, day);
          if (c !== null) caps[day] = c;
        }
      // Festa calculada (0126): pieces per party group a day, from each order's frozen units
      const made = await tx<{ date: string; name: string; units: number }[]>`
        select o.scheduled_for::text as date, coalesce(pg.name, 'Outros') as name,
               sum((g ->> 'units')::int)::int as units
        from orders o
        cross join lateral jsonb_array_elements(o.party -> 'groups') g
        left join party_groups pg on pg.tenant_id = o.tenant_id and pg.id = (g ->> 'groupId')::uuid
        where o.tenant_id = ${t.id} and o.party is not null
          and o.scheduled_for between ${from}::date and ${to}::date
          and o.state not in ('cancelled', 'refunded')
        group by 1, 2
        order by 1, 3 desc`;
      const production: Record<string, { name: string; units: number }[]> = {};
      for (const m of made) (production[m.date] ??= []).push({ name: m.name, units: m.units });
      return {
        orders: rows,
        days,
        ...(st?.cap ? { caps } : {}),
        ...(made.length ? { production } : {}),
      };
    }),
  );

  admin.get(
    '/orders/:id',
    named('order').read('attendant', async (tx, t, _m, c) => {
      const id = uuidParam(c, 'id');
      // one batch: the view, the customer's totals (keyed by this order's phone), payments and PDV caixa hold
      const [order, [customer], payments, [pdvPay]] = await Promise.all([
        loadOrderView(tx, t.id, id),
        tx<{ phone: string | null; orders: number; firstAt: string; spentCents: number }[]>`
          select (select customer_phone from orders where tenant_id = ${t.id} and id = ${id}) as phone,
                 count(*)::int as orders, min(placed_at) as "firstAt",
                 coalesce(sum(total_cents) filter (where state not in ('cancelled', 'refunded')), 0)::int as "spentCents"
          from orders
          where tenant_id = ${t.id}
            and customer_phone = (select customer_phone from orders where tenant_id = ${t.id} and id = ${id})
        `,
        orderPayments(tx, t.id, id),
        tx<{ held: boolean; locked: boolean }[]>`
          select count(*) > 0 as held,
                 coalesce(bool_or(s.closed_at is not null), false) as locked
          from pdv_payments p
          join cash_sessions s on s.tenant_id = p.tenant_id and s.id = p.session_id
          where p.tenant_id = ${t.id} and p.order_id = ${id} and p.voided_at is null
        `,
      ]);
      return {
        order,
        customer: customer?.phone
          ? {
              phone: customer.phone,
              orders: customer.orders,
              firstAt: customer.firstAt,
              spentCents: customer.spentCents,
            }
          : null,
        payments,
        pdvPaymentHeld: pdvPay?.held ?? false,
        pdvPaymentLocked: pdvPay?.locked ?? false,
      };
    }),
  );

  admin.get(
    '/orders/:id/alert',
    read('attendant', (tx, t, _m, c) => orderAlertStatusTx(tx, t.id, uuidParam(c, 'id'))),
  );

  admin.post(
    '/orders/alerts/seen',
    write('attendant', async (tx, t, m, c) => {
      const { orderIds } = await bodyJson(c);
      if (
        !Array.isArray(orderIds) ||
        orderIds.length < 1 ||
        orderIds.length > 50 ||
        orderIds.some((id) => typeof id !== 'string' || !UUID_RE.test(id))
      )
        throw new HttpError(422, 'BAD_REQUEST', 'orderIds must contain 1–50 UUIDs');
      const seen = await markOrderAlertsSeenTx(tx, t.id, orderIds);
      for (const order of seen)
        await audit(tx, t.id, m, {
          action: 'order.alert_seen',
          entity: 'order',
          entityId: order.id,
          summary: `viu o aviso do pedido #${order.number}`,
        });
      return { status: 200, body: { ok: true } };
    }),
  );

  admin.post('/orders/:id/transition', async (c) => {
    const m0 = need(c, 'attendant');
    const t0 = c.get('tenant');
    const id = uuidParam(c, 'id');
    const body = await bodyJson(c);
    const to = oneOf(body.to, 'to', ORDER_STATES);
    if (to === 'refunded') need(c, 'manager');
    const reason = optText(body.reason, 'reason', 200) ?? null;
    if (to === 'cancelled' && !reason)
      throw new HttpError(422, 'REASON_REQUIRED', 'tell the customer why', { field: 'reason' });
    const trackingUrl = optText(body.trackingUrl, 'trackingUrl', 2048) ?? undefined;
    if (trackingUrl) {
      const url = URL.parse(trackingUrl);
      if (!/^https?:\/\//i.test(trackingUrl) || !url || url.username || url.password)
        throw new HttpError(422, 'BAD_REQUEST', 'invalid delivery tracking URL', {
          field: 'trackingUrl',
        });
      if (to !== 'out_for_delivery' && to !== 'delivered')
        throw new HttpError(422, 'BAD_REQUEST', 'tracking URL is only for delivery steps', {
          field: 'trackingUrl',
        });
    }
    const prep =
      body.prepMinutes === undefined || body.prepMinutes === null
        ? null
        : int(body.prepMinutes, 'prepMinutes', 1, 600);
    const key = requestKey(c);
    let refunded = 0;
    // Before the recorded tx, and outside any tx: money captured online goes back to the shopper
    // (if MP refuses, the order is untouched and the code says why), unpaid attempts stop.
    // A replay finds the order already moved (no refund) or its own reservation (no second one).
    // Only a cancel or a refund touches money; every other step goes straight to its tx.
    const pre =
      to === 'cancelled' || to === 'refunded'
        ? await withTenant(
            d.sql,
            t0.id,
            async (tx) =>
              (
                await tx<
                  {
                    state: OrderState;
                    mode: DeliveryMode;
                    payment: { online?: boolean; status?: string };
                    counter_paid: boolean;
                    deposit_cents: number | null;
                    held: { id: string; charge: string | null }[];
                  }[]
                >`
                  select state, delivery ->> 'mode' as mode, payment, deposit_cents,
                    coalesce((
                      select json_agg(json_build_object('id', p.id, 'charge', p.charge))
                      from payments p
                      where p.tenant_id = ${t0.id} and p.order_id = ${id}
                        and p.status in ('approved', 'partially_refunded')
                        and p.review is distinct from 'amount_mismatch'
                    ), '[]'::json) as held,
                    exists (
                      select 1 from pdv_payments p
                      where p.tenant_id = ${t0.id} and p.voided_at is null
                        and (p.order_id = ${id} or p.tab_id = orders.tab_id)
                    ) as counter_paid
                  from orders where tenant_id = ${t0.id} and id = ${id}
                `
              )[0] ?? null,
          )
        : undefined;
    if (pre === null) throw new HttpError(404, 'ORDER_NOT_FOUND', 'order not found');
    // Festa calculada F2 (0128): a sinal that came in stays with the store when the order is
    // cancelled (the manager gives it back with Estornar, by the store's own policy); a rest
    // paid online goes back as any payment does
    const sinal = pre?.deposit_cents ? sinalOf(pre.payment) : null;
    const keep =
      sinal && to === 'cancelled'
        ? new Set(pre!.held.filter((p) => p.charge !== 'balance').map((p) => p.id))
        : null;
    const backNow = keep ? pre!.held.filter((p) => !keep.has(p.id)).map((p) => p.id) : null;
    // cancelling money captured online refunds it, and cancelling a sale paid at the caixa takes
    // its money out of the drawer's expected count: the same role as an explicit refund
    if (
      pre &&
      to === 'cancelled' &&
      (pre.counter_paid ||
        (pre.payment.online && PAID_ONLINE.includes(String(pre.payment.status))) ||
        !!sinal?.depositPaidAt)
    )
      need(c, 'manager');
    if (pre && canTransition(pre.state, to, pre.mode) && pre.payment.online) {
      const captured =
        PAID_ONLINE.includes(String(pre.payment.status)) || (!!sinal && pre.held.length > 0);
      if (backNow?.length || (!keep && (to === 'cancelled' || to === 'refunded') && captured))
        refunded = (
          await refundOrderPayments(pay, t0.id, id, {
            amountCents: null,
            reason: reason ?? (to === 'cancelled' ? 'pedido cancelado' : 'pedido estornado'),
            requestedBy: m0.userId,
            key,
            requireApproved: true,
            ...(backNow?.length ? { paymentIds: backNow } : {}),
          })
        ).refundedCents;
      if (to === 'cancelled' && (keep || !captured)) await cancelOpenAttempts(pay, t0.id, id);
    }
    const step = write('attendant', async (tx, t, m) => {
      const meta: Record<string, unknown> = { by: m.name };
      if (reason) meta.reason = reason;
      if (prep) meta.prepMinutes = prep;
      if (refunded) meta.refundedCents = refunded;
      const before = await loadOrderView(tx, t.id, id);
      // the new promise lands before the step, so the shopper's "aceito" message carries it; an
      // invalid step still throws below and rolls this back with it
      if (
        to === 'confirmed' &&
        prep &&
        before.state === 'placed' &&
        before.delivery.quoteStatus !== 'quoted'
      ) {
        // accepting with a prep time re-promises the window the customer sees
        // Freio (0125): the merchant's prep for this order after the tickets placed before it,
        // plus the drive (a distance order) or no earlier than its zone's ETA. An older distance
        // order has no driveMinutes: its etaMin already holds the prep, so it reads as a zone
        // ETA and is never counted twice.
        const dl = before.delivery;
        const now = new Date();
        const at = (min: number) => new Date(now.getTime() + min * 60_000).toISOString();
        const s = await loadSettings(tx, t.id);
        const cfg = freioConfig(s);
        const queue = await queueTx(
          tx,
          t.id,
          now,
          cfg.prep,
          s.hours?.timezone || 'America/Sao_Paulo',
        );
        const self = queue.find((q) => q.id === id);
        const ready = readyInMinutes(
          { id, placedAt: self?.placedAt ?? now, prep, startedAt: null },
          queue,
          cfg.capacity,
          now,
        );
        const win =
          dl.mode === 'delivery'
            ? deliveryWindow(
                dl.driveMinutes != null
                  ? { kind: 'distance', driveMinutes: dl.driveMinutes }
                  : dl.etaMin != null
                    ? { kind: 'zone', etaMin: dl.etaMin, etaMax: dl.etaMax ?? dl.etaMin }
                    : null,
                ready,
                cfg.buffer,
              )
            : { from: ready, to: ready };
        const from = win.from;
        const until = win.to;
        if (!before.scheduledFor)
          await tx`
            update orders set delivery = delivery || ${tx.json({ promisedFrom: at(from), promisedTo: at(until) })}
            where tenant_id = ${t.id} and id = ${id}
          `;
      }
      await transitionOrder(tx, t.id, id, to, 'merchant', meta, trackingUrl);
      // the audit row and the answer's read go out together
      const [, order] = await Promise.all([
        audit(tx, t.id, m, {
          action: `order.${to}`,
          entity: 'order',
          entityId: id,
          summary: `pedido #${before.number}: ${STATE_LABEL[before.state]} → ${STATE_LABEL[to]}${reason ? ` (${reason})` : ''}${refunded ? ` · estornou ${brl(refunded)} no Mercado Pago` : ''}`,
          before: { state: before.state },
          after: { state: to, ...meta },
        }),
        loadOrderView(tx, t.id, id),
      ]);
      return { status: 200, body: { order } };
    });
    let res: Response;
    try {
      res = await step(c);
    } catch (err) {
      // the money already went back but the order moved on meanwhile (delivered, say): it ends
      // refunded rather than an active order with nothing paid
      if (refunded && to === 'cancelled' && err instanceof HttpError && err.status === 409)
        await withTenant(d.sql, t0.id, async (tx) => {
          const before = await loadOrderView(tx, t0.id, id);
          await transitionOrder(tx, t0.id, id, 'refunded', 'merchant', {
            by: m0.name,
            refundedCents: refunded,
            ...(reason ? { reason } : {}),
          });
          await audit(tx, t0.id, m0, {
            action: 'order.refunded',
            entity: 'order',
            entityId: id,
            summary: `pedido #${before.number}: ${STATE_LABEL[before.state]} → ${STATE_LABEL.refunded} · estornou ${brl(refunded)} no Mercado Pago ao cancelar`,
            before: { state: before.state },
            after: { state: 'refunded', refundedCents: refunded },
          });
        }).catch((e) =>
          refundLog.warn(
            { err: e, tenantId: t0.id, orderId: id },
            'refunded cancel left the order as it was',
          ),
        );
      throw err;
    }
    if (res.status === 200 && (to === 'cancelled' || to === 'refunded'))
      await refundLeftovers(pay, t0.id, id);
    return res;
  });

  admin.post(
    '/orders/:id/delivery-quote',
    write('attendant', async (tx, t, m, c) => {
      const id = uuidParam(c, 'id');
      const body = await bodyJson(c);
      const feeCents = int(body.feeCents, 'feeCents', 0, MAX_ORDER_CENTS);
      const { number, totalCents } = await quoteOrderDeliveryTx(tx, t.id, id, feeCents, d.provider);
      await audit(tx, t.id, m, {
        action: 'order.delivery_quote',
        entity: 'order',
        entityId: id,
        summary: `cotou a entrega do pedido #${number} em ${brl(feeCents)}`,
        after: { feeCents, totalCents },
      });
      return { status: 200, body: { order: await loadOrderView(tx, t.id, id) } };
    }),
  );

  // Confirm offline payment (including unpaid PDV pay-later and unpaid online orders switched off
  // Mercado Pago), or undo a manually confirmed offline payment.
  admin.post('/orders/:id/payment', async (c) => {
    need(c, 'attendant');
    const t0 = c.get('tenant');
    const id = uuidParam(c, 'id');
    const body = await bodyJson(c);
    const status = oneOf(body.status, 'status', ['paid', 'pending'] as const);
    // an order with a sinal (0128): 'deposit' = the sinal came in, 'all' = everything did
    const charge =
      body.charge === undefined ? null : oneOf(body.charge, 'charge', ['deposit', 'all'] as const);
    requestKey(c);
    if (status === 'paid') {
      const pre = await withTenant(
        d.sql,
        t0.id,
        async (tx) =>
          (
            await tx<
              {
                state: OrderState;
                tab_id: string | null;
                payment: Record<string, unknown>;
                deposit_cents: number | null;
                settled: number;
              }[]
            >`
              select state, tab_id, payment, deposit_cents,
                (select count(*)::int from payments p
                 where p.tenant_id = orders.tenant_id and p.order_id = orders.id
                   and p.status = any(${SETTLED_ONLINE})
                   and p.review is distinct from 'amount_mismatch') as settled
              from orders where tenant_id = ${t0.id} and id = ${id}
            `
          )[0] ?? null,
      );
      const preSinal = pre?.deposit_cents ? sinalOf(pre.payment) : null;
      if (
        pre &&
        pre.state !== 'cancelled' &&
        pre.state !== 'refunded' &&
        !pre.tab_id &&
        pre.payment.method !== 'tab' &&
        pre.payment.status !== 'awaiting_delivery_quote' &&
        pre.payment.online === true &&
        ((!preSinal && pre.settled === 0 && UNPAID.includes(String(pre.payment.status))) ||
          (!!preSinal &&
            ((!preSinal.depositPaidAt && pre.settled === 0) ||
              (!!preSinal.depositPaidAt &&
                !preSinal.balancePaidAt &&
                (charge === 'all' || charge === null)))))
      )
        await cancelOpenAttempts(pay, t0.id, id);
    }
    return write('attendant', async (tx, t, m) => {
      const cur = (
        await tx<
          {
            number: number;
            state: OrderState;
            tab_id: string | null;
            payment: Record<string, unknown>;
            deposit_cents: number | null;
            held: number;
            settled: number;
          }[]
        >`
          select number, state, tab_id, payment, deposit_cents,
            (select count(*)::int from pdv_payments p
             where p.tenant_id = orders.tenant_id and p.order_id = orders.id
               and p.voided_at is null) as held,
            (select count(*)::int from payments p
             where p.tenant_id = orders.tenant_id and p.order_id = orders.id
               and p.status = any(${SETTLED_ONLINE})
               and p.review is distinct from 'amount_mismatch') as settled
          from orders where tenant_id = ${t.id} and id = ${id} for update
        `
      )[0];
      if (!cur) throw new HttpError(404, 'ORDER_NOT_FOUND', 'order not found');
      if (cur.state === 'cancelled' || cur.state === 'refunded')
        throw new HttpError(409, 'ORDER_CLOSED', 'this order is already closed');
      if (cur.payment.status === 'awaiting_delivery_quote')
        throw new HttpError(409, 'DELIVERY_QUOTE_PENDING', 'the delivery fee has not been quoted');
      if (cur.tab_id || cur.payment.method === 'tab')
        throw new HttpError(409, 'ORDER_ON_TAB', 'this order is paid with its comanda');
      // the caixa holds it (ADR 0035): it changes there, by cancelling or voiding
      if (cur.held > 0)
        throw new HttpError(409, 'PAYMENT_PDV', 'this payment was taken at the PDV');
      const sinal = cur.deposit_cents ? sinalOf(cur.payment) : null;
      if (sinal && cur.payment.online) {
        if (
          sinal.depositPaidAt &&
          !sinal.balancePaidAt &&
          status === 'paid' &&
          (charge === 'all' || charge === null)
        ) {
          const now = new Date().toISOString();
          const next: OrderSinal = { ...sinal, balancePaidAt: now, balanceVia: 'manual' };
          const patch = {
            sinal: next,
            status: 'paid',
            paidAt: now,
            confirmedBy: m.name,
            pix: null,
          };
          await tx`
            update orders set payment = payment || ${tx.json(patch as never)}, rev = rev + 1, updated_at = now()
            where tenant_id = ${t.id} and id = ${id}
          `;
          await tx`select pg_notify(${ORDER_CHANNEL}, ${id})`;
          await recordOrderStep(tx, t.id, { id, number: cur.number }, 'paid', 'merchant');
          await enqueueOrderMessageTx(tx, t.id, id, 'paid');
          await audit(tx, t.id, m, {
            action: 'order.payment.paid',
            entity: 'order',
            entityId: id,
            summary: `pedido #${cur.number}: sinal recebido → pago`,
            before: { payment: sinal },
            after: { payment: next },
          });
          await emitAdminTx(tx, t.id, 'order.changed', id);
          return { status: 200, body: { order: await loadOrderView(tx, t.id, id) } };
        }
        if (sinal.balanceVia === 'manual' && status === 'pending') {
          const next: OrderSinal = { ...sinal, balancePaidAt: null, balanceVia: null };
          const patch = {
            sinal: next,
            status: 'pending',
            paidAt: null,
          };
          await tx`
            update orders set payment = payment || ${tx.json(patch as never)}, rev = rev + 1, updated_at = now()
            where tenant_id = ${t.id} and id = ${id}
          `;
          await tx`select pg_notify(${ORDER_CHANNEL}, ${id})`;
          await audit(tx, t.id, m, {
            action: 'order.payment.pending',
            entity: 'order',
            entityId: id,
            summary: `pedido #${cur.number}: pago → sinal recebido`,
            before: { payment: sinal },
            after: { payment: next },
          });
          await emitAdminTx(tx, t.id, 'order.changed', id);
          return { status: 200, body: { order: await loadOrderView(tx, t.id, id) } };
        }
        if (!sinal.depositPaidAt && cur.settled === 0 && status === 'paid')
          return markSinal(tx, t.id, m, id, cur.number, sinal, status, charge ?? 'deposit', true);
        throw new HttpError(409, 'PAYMENT_ONLINE', 'Mercado Pago confirms this payment');
      }
      // without a part named (an admin from before the sinal), the part due now
      if (sinal)
        return markSinal(
          tx,
          t.id,
          m,
          id,
          cur.number,
          sinal,
          status,
          charge ?? (sinal.depositPaidAt ? 'all' : 'deposit'),
        );
      let patch: Record<string, unknown>;
      if (cur.payment.online) {
        if (cur.settled > 0 || !UNPAID.includes(String(cur.payment.status)) || status !== 'paid')
          throw new HttpError(409, 'PAYMENT_ONLINE', 'Mercado Pago confirms this payment');
        patch = {
          provider: 'sandbox',
          online: false,
          method: cur.payment.method === 'card_online' ? 'card_on_delivery' : cur.payment.method,
          status: 'paid',
          paidAt: new Date().toISOString(),
          confirmedBy: m.name,
          pix: null,
          redirectUrl: null,
        };
      } else {
        patch =
          status === 'paid'
            ? {
                ...(cur.payment.provider === 'pdv' ? { provider: 'sandbox' } : {}),
                online: false,
                status,
                paidAt: new Date().toISOString(),
                confirmedBy: m.name,
                pix: null,
                redirectUrl: null,
              }
            : { status, paidAt: null, confirmedBy: null };
      }
      await tx`
        update orders set payment = payment || ${tx.json(patch as never)}, rev = rev + 1, updated_at = now()
        where tenant_id = ${t.id} and id = ${id}
      `;
      await tx`select pg_notify(${ORDER_CHANNEL}, ${id})`;
      if (status === 'paid' && cur.payment.status !== 'paid') {
        await recordOrderStep(tx, t.id, { id, number: cur.number }, 'paid', 'merchant');
        // the Pix the store confirmed by hand tells the shopper too (once per order: unique)
        await enqueueOrderMessageTx(tx, t.id, id, 'paid');
      }
      await audit(tx, t.id, m, {
        action: `order.payment.${status}`,
        entity: 'order',
        entityId: id,
        summary:
          status === 'paid'
            ? `marcou o pedido #${cur.number} como pago`
            : `desmarcou o pagamento do pedido #${cur.number}`,
        before: { payment: cur.payment.status },
        after: { payment: status },
      });
      await emitAdminTx(tx, t.id, 'order.changed', id);
      return { status: 200, body: { order: await loadOrderView(tx, t.id, id) } };
    })(c);
  });

  // Change an order's payment method after placement (unpaid offline/online, paid offline, or paid
  // inside the currently open PDV caixa).
  admin.patch('/orders/:id/payment', async (c) => {
    need(c, 'attendant');
    const t0 = c.get('tenant');
    const id = uuidParam(c, 'id');
    const body = await bodyJson(c, 4 * 1024);
    const rawMethod = body.method;
    if (
      typeof rawMethod !== 'string' ||
      (!(CHANGEABLE_METHODS as readonly string[]).includes(rawMethod) &&
        !isCustomMethodId(rawMethod))
    )
      throw new HttpError(422, 'INVALID_PAYMENT_METHOD', 'choose a valid payment method', {
        field: 'method',
      });
    const changeForCents =
      body.changeForCents === undefined || body.changeForCents === null
        ? null
        : int(body.changeForCents, 'changeForCents', 1, MAX_CHANGE_CENTS);
    if (changeForCents !== null && rawMethod !== 'cash')
      throw new HttpError(422, 'INVALID_CHANGE', 'change is only for cash payments', {
        field: 'changeForCents',
      });
    const markPaid =
      body.status === undefined ? null : oneOf(body.status, 'status', ['paid'] as const);
    requestKey(c);

    const pre = await withTenant(
      d.sql,
      t0.id,
      async (tx) =>
        (
          await tx<
            {
              state: OrderState;
              tab_id: string | null;
              payment: Record<string, unknown>;
              deposit_cents: number | null;
              settled: number;
            }[]
          >`
            select state, tab_id, payment, deposit_cents,
              (select count(*)::int from payments p
               where p.tenant_id = orders.tenant_id and p.order_id = orders.id
                 and p.status = any(${SETTLED_ONLINE})
                 and p.review is distinct from 'amount_mismatch') as settled
            from orders where tenant_id = ${t0.id} and id = ${id}
          `
        )[0] ?? null,
    );
    if (
      pre &&
      pre.state !== 'cancelled' &&
      pre.state !== 'refunded' &&
      !pre.tab_id &&
      pre.payment.method !== 'tab' &&
      pre.payment.status !== 'awaiting_delivery_quote' &&
      pre.payment.online === true &&
      pre.settled === 0 &&
      !sinalOf(pre.payment)?.depositPaidAt
    )
      await cancelOpenAttempts(pay, t0.id, id);

    return write('attendant', async (tx, t, m) => {
      // Lock order matches routes-pdv.ts: open caixa (for share) before locking orders row.
      const openCaixa = await openCaixaRow(tx, t.id, 'share');
      const cur = (
        await tx<
          {
            number: number;
            state: OrderState;
            mode: DeliveryMode;
            total_cents: number;
            payment: Record<string, unknown>;
            deposit_cents: number | null;
            tab_id: string | null;
            source: string;
            settled: number;
          }[]
        >`
          select number, state, delivery ->> 'mode' as mode, total_cents, payment, deposit_cents,
                 tab_id, source,
            (select count(*)::int from payments p
             where p.tenant_id = orders.tenant_id and p.order_id = orders.id
               and p.status = any(${SETTLED_ONLINE})
               and p.review is distinct from 'amount_mismatch') as settled
          from orders where tenant_id = ${t.id} and id = ${id} for update
        `
      )[0];
      if (!cur) throw new HttpError(404, 'ORDER_NOT_FOUND', 'order not found');
      if (cur.state === 'cancelled' || cur.state === 'refunded')
        throw new HttpError(409, 'ORDER_CLOSED', 'this order is already closed');
      if (cur.payment.status === 'awaiting_delivery_quote')
        throw new HttpError(409, 'DELIVERY_QUOTE_PENDING', 'the delivery fee has not been quoted');
      if (cur.tab_id || cur.payment.method === 'tab')
        throw new HttpError(409, 'ORDER_ON_TAB', 'this order is paid with its comanda');
      const sinal = cur.deposit_cents ? sinalOf(cur.payment) : null;
      if (
        sinal?.depositVia === 'online' ||
        (cur.payment.online && (cur.settled > 0 || !UNPAID.includes(String(cur.payment.status))))
      )
        throw new HttpError(409, 'PAYMENT_ONLINE', 'Mercado Pago confirms this payment');
      if (changeForCents !== null && changeForCents < cur.total_cents)
        throw new HttpError(422, 'INVALID_CHANGE', 'change must be for at least the total', {
          field: 'changeForCents',
          minCents: cur.total_cents,
        });

      const pdvRows = await tx<
        {
          id: string;
          session_id: string;
          method: PdvMethod;
          amount_cents: number;
          closed_at: Date | null;
        }[]
      >`
        select p.id, p.session_id, p.method, p.amount_cents, s.closed_at
        from pdv_payments p
        join cash_sessions s on s.tenant_id = p.tenant_id and s.id = p.session_id
        where p.tenant_id = ${t.id} and p.order_id = ${id} and p.voided_at is null
        order by p.at, p.id
      `;
      const beforeLabel =
        (typeof cur.payment.label === 'string' && cur.payment.label) ||
        PAYMENT_METHOD_LABEL[String(cur.payment.method ?? '')] ||
        String(cur.payment.method ?? '');

      if (pdvRows.length > 0) {
        if (
          !openCaixa ||
          pdvRows.some((r) => r.closed_at !== null || r.session_id !== openCaixa.id)
        )
          throw new HttpError(
            409,
            'PAYMENT_CAIXA_CLOSED',
            'the caixa for this payment is already closed',
          );
        // a caixa payment takes a built-in PDV method or one of the store's own (0160)
        const settings = await loadSettings(tx, t.id);
        const own = isCustomMethodId(rawMethod) ? customMethod(settings, rawMethod) : null;
        if (!isBuiltInPdvMethod(rawMethod) && !own)
          throw new HttpError(
            422,
            'INVALID_PAYMENT_METHOD',
            'a caixa payment must use a built-in method or a store custom method',
            { field: 'method' },
          );
        const method = rawMethod as PdvMethod;
        const label = own?.label ?? null;
        const totalPaid = pdvRows.reduce((n, r) => n + r.amount_cents, 0);
        if (
          pdvRows.length === 1 &&
          pdvRows[0]!.method === method &&
          cur.payment.method === method &&
          (cur.payment.label ?? null) === label
        )
          return { status: 200, body: { order: await loadOrderView(tx, t.id, id) } };
        if (pdvRows.length === 1) {
          await tx`
            update pdv_payments set method = ${method}, tendered_cents = null, change_cents = 0,
              label = ${label}
            where tenant_id = ${t.id} and id = ${pdvRows[0]!.id}
          `;
        } else {
          await tx`
            update pdv_payments
            set voided_at = now(), voided_by = ${m.name}, void_reason = 'forma de pagamento alterada'
            where tenant_id = ${t.id} and order_id = ${id} and session_id = ${openCaixa.id}
              and voided_at is null
          `;
          await tx`
            insert into pdv_payments (tenant_id, session_id, order_id, tab_id, method, amount_cents,
                                      tendered_cents, change_cents, by_name, label)
            values (${t.id}, ${openCaixa.id}, ${id}, null, ${method}, ${totalPaid}, null, 0, ${m.name}, ${label})
          `;
        }
        await tx`
          update orders
          set payment = (payment - 'label') || ${tx.json({ provider: 'pdv', method, ...(label ? { label } : {}), online: false, pdv: [{ method, cents: totalPaid, ...(label ? { label } : {}) }], changeForCents: null } as never)},
              rev = rev + 1, updated_at = now()
          where tenant_id = ${t.id} and id = ${id}
        `;
        await tx`select pg_notify(${ORDER_CHANNEL}, ${id})`;
        const afterLabel = own?.label ?? PAYMENT_METHOD_LABEL[method] ?? method;
        await Promise.all([
          audit(tx, t.id, m, {
            action: 'order.payment.method',
            entity: 'order',
            entityId: id,
            summary: `pedido #${cur.number}: pagamento ${beforeLabel} → ${afterLabel}`,
            before: { method: cur.payment.method, pdv: cur.payment.pdv ?? null },
            after: { method, pdv: [{ method, cents: totalPaid, ...(label ? { label } : {}) }] },
          }),
          emitAdminTx(tx, t.id, 'order.changed', id),
          emitAdminTx(tx, t.id, 'pdv', openCaixa.id),
        ]);
        return { status: 200, body: { order: await loadOrderView(tx, t.id, id) } };
      }

      const settings = await loadSettings(tx, t.id);
      const own = isCustomMethodId(rawMethod) ? customMethod(settings, rawMethod) : null;
      if (isCustomMethodId(rawMethod) && !own)
        throw new HttpError(422, 'INVALID_PAYMENT_METHOD', 'custom payment method not found', {
          field: 'method',
        });
      const wasPaid = cur.payment.status === 'paid';
      const nowPaid = wasPaid || markPaid === 'paid';
      const now = new Date().toISOString();
      const keepPdvProvider = cur.payment.provider === 'pdv' && !nowPaid;
      let patch: Record<string, unknown>;
      if (sinal) {
        const nextSinal: OrderSinal = nowPaid
          ? {
              ...sinal,
              depositPaidAt: sinal.depositPaidAt ?? now,
              depositVia: sinal.depositVia ?? 'manual',
              balancePaidAt: sinal.balancePaidAt ?? now,
              balanceVia: sinal.balanceVia ?? 'manual',
            }
          : sinal;
        const off =
          !nowPaid && rawMethod === 'pix'
            ? offlineSinalPayment(settings, cur.number, nextSinal)
            : !nowPaid
              ? offlinePayment(settings, rawMethod, cur.total_cents, cur.number)
              : null;
        patch = {
          provider: 'sandbox',
          online: false,
          method: rawMethod,
          ...(own ? { label: own.label } : {}),
          status: nowPaid ? 'paid' : 'pending',
          paidAt: nowPaid ? (wasPaid ? (cur.payment.paidAt ?? now) : now) : null,
          confirmedBy: nowPaid
            ? wasPaid
              ? (cur.payment.confirmedBy ?? m.name)
              : m.name
            : nextSinal.depositPaidAt
              ? (cur.payment.confirmedBy ?? m.name)
              : null,
          pix: nowPaid ? null : (off?.pix ?? null),
          instructions: nowPaid ? null : (off?.instructions ?? null),
          redirectUrl: null,
          changeForCents: !nowPaid && rawMethod === 'cash' ? changeForCents : null,
          sinal: nextSinal,
        };
      } else {
        const off = !nowPaid
          ? offlinePayment(settings, rawMethod, cur.total_cents, cur.number)
          : null;
        if (
          !cur.payment.online &&
          cur.payment.method === rawMethod &&
          (cur.payment.label ?? null) === (own?.label ?? null) &&
          (cur.payment.changeForCents ?? null) === (nowPaid ? null : changeForCents) &&
          wasPaid === nowPaid
        )
          return { status: 200, body: { order: await loadOrderView(tx, t.id, id) } };
        patch = {
          provider: keepPdvProvider ? 'pdv' : 'sandbox',
          online: false,
          method: rawMethod,
          ...(own ? { label: own.label } : {}),
          status: nowPaid ? 'paid' : 'pending',
          paidAt: nowPaid ? (wasPaid ? (cur.payment.paidAt ?? now) : now) : null,
          confirmedBy: nowPaid ? (wasPaid ? (cur.payment.confirmedBy ?? m.name) : m.name) : null,
          pix: off?.pix ?? null,
          instructions: off?.instructions ?? null,
          redirectUrl: null,
          changeForCents: !nowPaid && rawMethod === 'cash' ? changeForCents : null,
        };
      }
      await tx`
        update orders
        set payment = (payment - 'label' - 'pdv') || ${tx.json(patch as never)},
            rev = rev + 1, updated_at = now()
        where tenant_id = ${t.id} and id = ${id}
      `;
      await tx`select pg_notify(${ORDER_CHANNEL}, ${id})`;
      if (!wasPaid && nowPaid) {
        await recordOrderStep(tx, t.id, { id, number: cur.number }, 'paid', 'merchant');
        await enqueueOrderMessageTx(tx, t.id, id, 'paid');
      }
      const afterLabel = own?.label ?? PAYMENT_METHOD_LABEL[rawMethod] ?? rawMethod;
      await audit(tx, t.id, m, {
        action: 'order.payment.method',
        entity: 'order',
        entityId: id,
        summary: `pedido #${cur.number}: pagamento ${beforeLabel} → ${afterLabel}${!wasPaid && nowPaid ? ' (marcado como pago)' : ''}`,
        before: {
          method: cur.payment.method,
          label: cur.payment.label ?? null,
          status: cur.payment.status,
          changeForCents: cur.payment.changeForCents ?? null,
        },
        after: {
          method: rawMethod,
          label: own?.label ?? null,
          status: nowPaid ? 'paid' : 'pending',
          changeForCents: !nowPaid && rawMethod === 'cash' ? changeForCents : null,
        },
      });
      await emitAdminTx(tx, t.id, 'order.changed', id);
      return { status: 200, body: { order: await loadOrderView(tx, t.id, id) } };
    })(c);
  });

  // "Atrasou": an accepted order's promise moves later by a few minutes, the shopper's order page
  // follows it (rev + notify) and the store's WhatsApp tells them the new time.
  admin.post(
    '/orders/:id/delay',
    write('attendant', async (tx, t, m, c) => {
      const id = uuidParam(c, 'id');
      const body = await bodyJson(c, 1024);
      const minutes = int(body.minutes, 'minutes', 5, 120);
      const cur = (
        await tx<
          {
            number: number;
            state: OrderState;
            delivery: OrderView['delivery'];
            scheduled: boolean;
          }[]
        >`
          select number, state, delivery, scheduled_for is not null as scheduled from orders
          where tenant_id = ${t.id} and id = ${id} for update
        `
      )[0];
      if (!cur) throw new HttpError(404, 'ORDER_NOT_FOUND', 'order not found');
      if (!DELAYABLE.includes(cur.state))
        throw new HttpError(
          409,
          'ORDER_NOT_DELAYABLE',
          `a ${cur.state} order has no promise to move`,
        );
      if (cur.scheduled)
        throw new HttpError(409, 'ORDER_NOT_DELAYABLE', 'an encomenda is promised for its day');
      const { notified } = await delayOrderTx(tx, t.id, m, id, cur, minutes);
      // whether the shopper hears of it: the store's WhatsApp sends this step to their number
      return { status: 200, body: { order: await loadOrderView(tx, t.id, id), notified } };
    }),
  );

  // Estornar. Online: through Mercado Pago (partial allowed; a delivered order refunded in full
  // becomes `refunded`), with MP called before the recorded tx. Offline: record-only — the store
  // gave the money back itself.
  admin.post('/orders/:id/refund', async (c) => {
    const m0 = need(c, 'manager');
    const t0 = c.get('tenant');
    const id = uuidParam(c, 'id');
    const body = await bodyJson(c);
    const amountCents = optInt(body.amountCents, 'amountCents', 1, 100_000_000) ?? null;
    const reason = optText(body.reason, 'reason', 200) ?? null;
    const key = requestKey(c);
    const pre = await withTenant(
      d.sql,
      t0.id,
      async (tx) =>
        (
          await tx<{ payment: { online?: boolean } }[]>`
            select payment from orders where tenant_id = ${t0.id} and id = ${id}
          `
        )[0],
    );
    if (!pre) throw new HttpError(404, 'ORDER_NOT_FOUND', 'order not found');
    const out = pre.payment.online
      ? await refundOrderPayments(pay, t0.id, id, {
          amountCents,
          reason,
          requestedBy: m0.userId,
          key,
        })
      : null;
    return write('manager', async (tx, t, m) => {
      const cur = await lockPayment(tx, t.id, id);
      if (!cur) throw new HttpError(404, 'ORDER_NOT_FOUND', 'order not found');
      if (!out) {
        if (!canTransition(cur.state, 'refunded', cur.mode))
          throw new HttpError(
            409,
            'INVALID_ORDER_TRANSITION',
            `cannot move ${cur.state} → refunded`,
          );
        await transitionOrder(tx, t.id, id, 'refunded', 'merchant', {
          by: m.name,
          ...(reason ? { reason } : {}),
        });
        await audit(tx, t.id, m, {
          action: 'order.refunded',
          entity: 'order',
          entityId: id,
          summary: `pedido #${cur.number}: estorno registrado${reason ? ` (${reason})` : ''}`,
          before: { state: cur.state },
          after: { state: 'refunded' },
        });
      } else {
        if (out.remainingCents === 0 && canTransition(cur.state, 'refunded', cur.mode))
          await transitionOrder(tx, t.id, id, 'refunded', 'merchant', {
            by: m.name,
            refundedCents: out.refundedCents,
            ...(reason ? { reason } : {}),
          });
        await audit(tx, t.id, m, {
          action: 'order.payment.refund',
          entity: 'order',
          entityId: id,
          summary: `pedido #${cur.number}: estornou ${brl(out.refundedCents)} no Mercado Pago${reason ? ` (${reason})` : ''}`,
          before: { payment: cur.payment.status, state: cur.state },
          after: { refundedCents: out.refundedCents, remainingCents: out.remainingCents },
        });
      }
      await emitAdminTx(tx, t.id, 'order.changed', id);
      return {
        status: 200,
        body: {
          order: await loadOrderView(tx, t.id, id),
          payments: await orderPayments(tx, t.id, id),
        },
      };
    })(c);
  });
}

/**
 * "Atrasou": the promise moves `minutes` later (from now, if already past; the window keeps its
 * width), the shopper's page re-reads, and the store's WhatsApp says so. Freio's late notice
 * (admin/late-orders.ts) runs the same path, with its apology coupon on the message.
 */
export async function delayOrderTx(
  tx: Sql,
  tenantId: string,
  actor: Pick<Merchant, 'name'> & { userId: string | null },
  id: string,
  cur: { number: number; delivery: OrderView['delivery'] },
  minutes: number,
  apology: { code: string; words: string } | null = null,
): Promise<{ notified: boolean }> {
  const d = cur.delivery;
  const now = Date.now();
  const to0 = Date.parse(d.promisedTo ?? '');
  const from0 = Date.parse(d.promisedFrom ?? '');
  // a promise already past starts again from now; the window keeps its width
  const to = (Number.isFinite(to0) ? Math.max(to0, now) : now) + minutes * 60_000;
  const width = Number.isFinite(to0) && Number.isFinite(from0) ? Math.max(0, to0 - from0) : 0;
  const patch = {
    promisedFrom: new Date(to - width).toISOString(),
    promisedTo: new Date(to).toISOString(),
    delayMinutes: (d.delayMinutes ?? 0) + minutes,
  };
  // rev is the live cursor: the shopper's order page re-reads on it
  await tx`
    update orders set delivery = delivery || ${tx.json(patch)}, rev = rev + 1, updated_at = now()
    where tenant_id = ${tenantId} and id = ${id}
  `;
  await tx`select pg_notify(${ORDER_CHANNEL}, ${id})`;
  await emitAdminTx(tx, tenantId, 'order.changed', id);
  const notified = await enqueueOrderMessageTx(tx, tenantId, id, 'delayed', {
    occurrence: String(to),
    ...(apology ? { apology } : {}),
  });
  await audit(tx, tenantId, actor, {
    action: 'order.delayed',
    entity: 'order',
    entityId: id,
    summary: `pedido #${cur.number}: atrasou ${minutes} min${apology ? `, cupom ${apology.code}` : ''}`,
    before: { promisedFrom: d.promisedFrom ?? null, promisedTo: d.promisedTo ?? null },
    after: patch,
  });
  return { notified };
}
