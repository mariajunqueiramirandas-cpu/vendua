import { emitAdminTx } from '../admin/live.ts';
import type { Sql } from '../platform/db.ts';
import { HttpError } from '../platform/http.ts';
import { enqueueOrderNoteTx } from '../store-whatsapp/messages.ts';
import { loadStoreSettings } from './cart.ts';
import { ORDER_CHANNEL } from './orders.ts';
import { MAX_ORDER_CENTS } from './place-order.ts';
import type { PaymentProvider } from './payments/provider.ts';
import {
  freePayment,
  offlinePayment,
  offlineSinalPayment,
  onlineOffer,
  onlinePayment,
  onlineSinalPayment,
} from './payments/store-payments.ts';
import { newSinal, sinalApplies, type SinalRule } from './sinal.ts';

export interface DeliveryQuoteTerms {
  adjustmentCents: number;
  freeDeliveryCoupon: { maxDiscountCents: number | null } | null;
  sinalRule: SinalRule | null;
}

const brl = (cents: number) =>
  (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export async function quoteOrderDeliveryTx(
  tx: Sql,
  tenantId: string,
  orderId: string,
  feeCents: number,
  provider: PaymentProvider,
  now = new Date(),
) {
  const [order] = await tx<
    {
      number: number;
      state: string;
      subtotal_cents: number;
      discount_cents: number;
      method: 'pix' | 'card_online';
      party: boolean;
      terms: DeliveryQuoteTerms | null;
    }[]
  >`
    select number, state, subtotal_cents, discount_cents, payment ->> 'method' as method,
           party is not null as party, delivery_quote_terms as terms
    from orders where tenant_id = ${tenantId} and id = ${orderId} for update
  `;
  if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', 'order not found');
  const terms = order.terms;
  if (!terms || order.state !== 'placed')
    throw new HttpError(
      409,
      'DELIVERY_QUOTE_CLOSED',
      'this order is not waiting for a delivery quote',
    );

  const coupon = terms.freeDeliveryCoupon;
  const deliveryDiscount = coupon ? Math.min(feeCents, coupon.maxDiscountCents ?? feeCents) : 0;
  const discount = order.discount_cents + deliveryDiscount;
  const beforeAdjustment = order.subtotal_cents + feeCents - discount;
  const adjustment = Math.max(terms.adjustmentCents, -beforeAdjustment);
  const total = beforeAdjustment + adjustment;
  if (total > MAX_ORDER_CENTS)
    throw new HttpError(422, 'ORDER_TOO_LARGE', 'this order is larger than a store can take', {
      maxCents: MAX_ORDER_CENTS,
    });

  const [settings, offer] = await Promise.all([
    loadStoreSettings(tx, tenantId),
    onlineOffer(tx, tenantId, provider),
  ]);
  const method = order.method;
  if (
    total > 0 &&
    !offer.provider &&
    (method !== 'pix' || !settings?.pix_key || !settings.pix_key_type)
  )
    throw new HttpError(
      409,
      'DELIVERY_QUOTE_PAYMENT_UNAVAILABLE',
      'the selected payment is no longer available',
    );
  const sinal = sinalApplies(terms.sinalRule, { party: order.party, totalCents: total })
    ? newSinal(total, terms.sinalRule)
    : null;
  const payment =
    total === 0
      ? freePayment(method, now)
      : sinal
        ? {
            ...(offer.provider
              ? onlineSinalPayment(offer.provider, sinal)
              : offlineSinalPayment(settings, order.number, sinal)),
            sinal,
          }
        : offer.provider
          ? onlinePayment(offer.provider, method, total)
          : offlinePayment(settings, method, total, order.number);

  if (coupon) {
    if (deliveryDiscount > 0)
      await tx`update coupon_redemptions set discount_cents = ${deliveryDiscount}
               where tenant_id = ${tenantId} and order_id = ${orderId}`;
    else
      await tx`delete from coupon_redemptions where tenant_id = ${tenantId} and order_id = ${orderId}`;
  }
  const delivery = { quoteStatus: 'quoted', feeCents };
  await tx`
    update orders set delivery = delivery || ${tx.json(delivery)}, payment = ${tx.json(payment as never)},
      delivery_fee_cents = ${feeCents}, discount_cents = ${discount},
      payment_adjustment_cents = ${adjustment}, total_cents = ${total},
      coupon_code = ${coupon && !deliveryDiscount ? tx`null` : tx`coupon_code`},
      deposit_cents = ${sinal?.depositCents ?? null}, delivery_quote_terms = null,
      rev = rev + 1, updated_at = now()
    where tenant_id = ${tenantId} and id = ${orderId}
  `;
  await tx`select pg_notify(${ORDER_CHANNEL}, ${orderId})`;
  await emitAdminTx(tx, tenantId, 'order.changed', orderId);
  await enqueueOrderNoteTx(
    tx,
    tenantId,
    orderId,
    'delivery_quote',
    (o) => {
      const text = `A ${o.storeName} cotou a entrega do pedido #${o.number} em ${brl(feeCents)}. O total ficou em ${brl(total)}.`;
      return o.trackUrl
        ? `${text}\n\n${total > 0 ? 'Ver cotação e pagar' : 'Ver o pedido'}: ${o.trackUrl}`
        : text;
    },
    { linkIssuedAt: now },
  );
  return { number: order.number, totalCents: total };
}
