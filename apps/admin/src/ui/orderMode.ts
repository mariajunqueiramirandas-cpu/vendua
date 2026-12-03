import { Bag, ForkKnife, Moped, type Icon } from '@phosphor-icons/react';
import type { Order, OrderMode, OrderState } from '../lib/api.ts';

/** The Kernel's order path has two shapes: a dine-in order walks the pickup one (never "saiu"). */
export const pathMode = (mode: OrderMode): 'pickup' | 'delivery' =>
  mode === 'delivery' ? 'delivery' : 'pickup';

/** "Mesa 5" for a bare number, the label as the store wrote it otherwise. */
export const tableName = (label: string) => (/^\d+$/.test(label.trim()) ? `Mesa ${label}` : label);

export function canTrackDelivery(mode: OrderMode, state: OrderState): boolean {
  return mode === 'delivery' && (state === 'out_for_delivery' || state === 'delivered');
}

export function deliveryTrackingHref(raw?: string): string | null {
  const href = raw?.trim();
  if (!href || href.length > 2048 || !/^https?:\/\//i.test(href)) return null;
  try {
    const url = new URL(href);
    return url.username || url.password ? null : href;
  } catch {
    return null;
  }
}

export function deliveryQuoteAction(order: Pick<Order, 'state' | 'delivery' | 'payment'>) {
  if (order.state !== 'placed') return null;
  if (order.delivery.quoteStatus === 'pending') return 'quote';
  if (
    order.delivery.quoteStatus === 'quoted' &&
    order.payment.status !== 'paid' &&
    order.payment.status !== 'partially_refunded' &&
    !order.payment.sinal?.depositPaidAt
  )
    return 'wait_for_payment';
  return null;
}

/** How the order reaches the customer, in a word and an icon: Entrega, Retirada, Mesa 5, No local. */
export function modeOf(d: { mode: OrderMode; table?: string | null | undefined }): {
  label: string;
  Icon: Icon;
} {
  if (d.mode === 'delivery') return { label: 'Entrega', Icon: Moped };
  if (d.mode === 'dine_in')
    return { label: d.table ? tableName(d.table) : 'No local', Icon: ForkKnife };
  return { label: 'Retirada', Icon: Bag };
}
