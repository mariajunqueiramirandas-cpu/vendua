import { deliveryPaused } from './freio.ts';
import { HttpError } from '../platform/http.ts';
import { isCalendarDate } from '../platform/tz.ts';
import { validPhone } from './customer.ts';
import { deliveryPricing, validateLine, type CartView } from './cart.ts';
import type { ProductDetail } from './catalog.ts';
import {
  normalizeCep,
  resolveDelivery,
  validCoords,
  type Coords,
  type DistanceZone,
  type RouteQuote,
  type ZoneLike,
} from './geo.ts';
import {
  isMethodId,
  methodsForDeliveryQuote,
  methodsForMode,
  type MethodId,
} from './payment-adjustments.ts';
import { pickupMinOrderCents, type DerivedStatus, type StoreSettingsRow } from './store.ts';

export interface CheckoutInput {
  customer: { name: string; phone: string };
  delivery: {
    /** dine_in: ordered from a table's QR code (ADR 0036) */
    mode: 'pickup' | 'delivery' | 'dine_in';
    /** The store sets the fee after checkout. Only offered for products configured for it. */
    quote?: boolean;
    /** dine_in: the table's signed QR token */
    table?: string;
    neighborhood?: string;
    /** freeform line — still accepted; structured fields below win when present */
    address?: string;
    street?: string;
    number?: string;
    complement?: string;
    reference?: string;
    cep?: string;
    lat?: number;
    lng?: number;
  };
  /** card_online: Mercado Pago's hosted checkout — offered only while the store is connected */
  /** changeForCents: cash only — the note the shopper will pay with (≥ the total) */
  /** tab: dine_in only — paid at the table, on its comanda */
  payment: { method: MethodId | 'tab'; changeForCents?: number | null };
  /** "Alguma observação?" */
  notes?: string;
  /** encomenda date, YYYY-MM-DD in the store's timezone */
  scheduledFor?: string;
  /** the total Core showed the shopper; a different one now → 409 PRICES_CHANGED */
  expectedTotalCents?: number | null;
  /** the link the shopper came from (`?ref=`, a Status post or the bag card); anything that
   *  isn't one is dropped, never a 4xx */
  ref?: string | null;
  /** Plano semanal (0127): the shopper's yes to the plan the cart was built from */
  subscribe?: boolean;
}

export type ZoneRowLike = ZoneLike;

export interface AddressParts {
  street: string | null;
  number: string | null;
  complement: string | null;
  neighborhood: string | null;
  reference: string | null;
  cep: string | null;
}

/** One display line for couriers and receipts, from the structured parts. */
export function composeAddress(d: CheckoutInput['delivery']): string | null {
  const street = d.street?.trim();
  if (street) {
    const head = [street, d.number?.trim()].filter(Boolean).join(', ');
    return [head, d.complement?.trim()].filter(Boolean).join(' — ');
  }
  return d.address?.trim() || null;
}

export function addressParts(d: CheckoutInput['delivery']): AddressParts {
  const t = (s: string | undefined) => s?.trim() || null;
  return {
    street: t(d.street),
    number: t(d.number),
    complement: t(d.complement),
    neighborhood: t(d.neighborhood),
    reference: t(d.reference),
    cep: d.cep ? normalizeCep(d.cep) : null,
  };
}

export function preordersWhileClosed(settings: StoreSettingsRow | null): boolean {
  return settings?.preorders_while_closed ?? true;
}

/** A closed store takes only a cart of encomendas, and only when the merchant allows it. */
export function takesOrdersWhileClosed(
  settings: StoreSettingsRow | null,
  cart: Pick<CartView, 'items'>,
  /** the locked rows: a line is an encomenda only if the cart (whose schedule checkout
   *  enforces) and the locked product both say so — one sold past its stock (0159) is an
   *  encomenda whenever the store is closed */
  products?: Map<string, ProductDetail | null>,
): boolean {
  const byOrder = (id: string) => {
    const p = products?.get(id);
    return p ? p.requiresPreorder || p.preorderWhenSoldOut : true;
  };
  return (
    preordersWhileClosed(settings) &&
    cart.items.length > 0 &&
    cart.items.every((i) => i.requiresPreorder && byOrder(i.productId))
  );
}

/** pure validation; throws the typed error a client sees */
export function validateCheckout<Z extends ZoneLike>(
  status: DerivedStatus,
  settings: StoreSettingsRow | null,
  cart: CartView,
  input: CheckoutInput,
  zones: Z[],
  products?: Map<string, ProductDetail | null>,
  store: Coords | null = null,
  /** the store's Mercado Pago connection can take a card right now */
  online: { card: boolean } = { card: false },
  /** distance pricing: the road leg the cart's quote was priced on (ignored for another pin) */
  route: RouteQuote | null = null,
): {
  zone: Z | DistanceZone | null;
  distanceKm: number | null;
  feeCents: number;
  distanceSource?: 'route' | 'estimate';
} {
  if (settings?.demo_mode || status.status === 'paused') {
    throw new HttpError(423, 'STORE_PAUSED', 'store is paused', {
      ...(status.resumesAt ? { resumesAt: status.resumesAt } : {}),
    });
  }
  const atTable = input.delivery.mode === 'dine_in';
  const manualQuote = input.delivery.mode === 'delivery' && input.delivery.quote === true;
  if (input.delivery.mode === 'delivery') {
    if (cart.deliveryPolicy === 'pickup_only')
      throw new HttpError(422, 'PICKUP_ONLY', 'this cart is only available for pickup');
    if (cart.deliveryPolicy === 'pickup_or_quote' && !manualQuote)
      throw new HttpError(422, 'DELIVERY_QUOTE_REQUIRED', 'the store must quote delivery');
    if (
      manualQuote &&
      (cart.deliveryPolicy !== 'pickup_or_quote' || (cart.plan && input.subscribe))
    )
      throw new HttpError(422, 'DELIVERY_QUOTE_UNAVAILABLE', 'a delivery quote is not available');
  }
  if (
    status.status === 'closed' &&
    (atTable || !takesOrdersWhileClosed(settings, cart, products))
  ) {
    throw new HttpError(423, 'STORE_CLOSED', 'store is closed', {
      ...(status.resumesAt ? { resumesAt: status.resumesAt } : {}),
      preordersOnly: preordersWhileClosed(settings),
    });
  }
  if (input.delivery.mode === 'pickup' && !(settings?.pickup_enabled ?? true)) {
    throw new HttpError(422, 'PICKUP_UNAVAILABLE', 'pickup is not available');
  }
  // at a table: the comanda, or the store's online payments (checked against its provider in
  // placeOrderTx); otherwise what the store takes for this mode (0133), turned off in the admin
  const offered = atTable
    ? input.payment.method === 'tab' || input.payment.method === 'pix' || online.card
    : (manualQuote
        ? methodsForDeliveryQuote(settings, online.card)
        : methodsForMode(settings, input.delivery.mode, online.card)
      ).includes(input.payment.method);
  if (!offered) {
    throw new HttpError(422, 'PAYMENT_METHOD_UNAVAILABLE', 'this payment method is not accepted', {
      field: 'payment.method',
    });
  }
  if (cart.items.length === 0) throw new HttpError(422, 'EMPTY_CART', 'cart is empty');
  // re-validate against the current product — a dropped modifier id must never quietly reprice the order
  for (const item of cart.items) {
    const product = products?.get(item.productId);
    if (product) {
      const invalid = validateLine(
        product,
        item.modifierIds,
        item.comboSelections ?? [],
        item.modifierQty ?? {},
        item.customText ?? {},
      );
      if (invalid) {
        // itemId: the bag line to fix
        invalid.details = { ...invalid.details, productId: item.productId, itemId: item.id };
        throw invalid;
      }
      continue;
    }
    if (item.productStatus !== 'active') {
      throw new HttpError(409, 'SOLD_OUT', `"${item.name}" is no longer available`, {
        productId: item.productId,
      });
    }
    if (products?.has(item.productId)) {
      // null in the map = deleted between carting and now; stored modifier ids can't be trusted
      throw new HttpError(409, 'SOLD_OUT', `"${item.name}" is no longer available`, {
        productId: item.productId,
      });
    }
    const soldOut = item.modifiers.find((m) => m.status === 'sold_out');
    if (soldOut) {
      throw new HttpError(409, 'MODIFIER_SOLD_OUT', `"${soldOut.name}" is sold out`, {
        productId: item.productId,
      });
    }
  }
  if (input.delivery.mode === 'delivery') {
    if (!manualQuote && !(settings?.delivery_enabled ?? true)) {
      throw new HttpError(422, 'DELIVERY_UNAVAILABLE', 'delivery is not available');
    }
    // Freio (0125): delivery braked for a while; pickup and another day's encomenda stay open
    const paused = input.scheduledFor ? null : deliveryPaused(settings);
    if (paused)
      throw new HttpError(409, 'DELIVERY_PAUSED', 'delivery is paused for now', {
        until: paused.toISOString(),
      });
    const match = manualQuote
      ? null
      : resolveDelivery(
          zones,
          {
            neighborhood: input.delivery.neighborhood,
            coords: validCoords(input.delivery.lat, input.delivery.lng),
          },
          store,
          deliveryPricing(settings, route),
        );
    if (!match && !manualQuote)
      throw new HttpError(422, 'OUT_OF_ZONE', 'address is outside the delivery area');
    const minOrder = Math.max(settings?.min_order_cents ?? 0, match?.zone.min_order_cents ?? 0);
    if (cart.totals.subtotalCents < minOrder) {
      throw new HttpError(422, 'ORDER_MIN_NOT_MET', `minimum order is ${minOrder} cents`, {
        minOrderCents: minOrder,
      });
    }
    return {
      zone: match?.zone ?? null,
      distanceKm: match?.distanceKm ?? null,
      feeCents: match?.feeCents ?? 0,
      ...(match?.distanceSource ? { distanceSource: match.distanceSource } : {}),
    };
  }
  // the minimum order is for orders that travel; a table's are eaten here
  if (atTable) return { zone: null, distanceKm: null, feeCents: 0 };
  const minOrder = pickupMinOrderCents(settings);
  if (cart.totals.subtotalCents < minOrder) {
    throw new HttpError(422, 'ORDER_MIN_NOT_MET', `minimum order is ${minOrder} cents`, {
      minOrderCents: minOrder,
    });
  }
  return { zone: null, distanceKm: null, feeCents: 0 };
}

/** public checkout input must not be unbounded */
function bounded(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max;
}

function optional(v: unknown, max: number, field: string, code = 'INVALID_DELIVERY') {
  if (v !== undefined && v !== null && !bounded(v, max))
    throw new HttpError(422, code, `${field} is too long`, { field });
}

export function validateCheckoutShape(input: unknown): asserts input is CheckoutInput {
  const i = input as CheckoutInput;
  if (!i || typeof i !== 'object')
    throw new HttpError(422, 'BAD_REQUEST', 'body must be an object');
  if (!bounded(i.customer?.name, 200) || i.customer.name.trim().length < 2) {
    throw new HttpError(422, 'INVALID_CUSTOMER', 'customer.name is required', {
      field: 'customer.name',
    });
  }
  const atTable = i.delivery?.mode === 'dine_in';
  // a table asks only for a name (ADR 0036); a phone, when sent, is still bounded
  if (
    atTable
      ? i.customer.phone !== undefined &&
        i.customer.phone !== null &&
        !bounded(i.customer.phone, 40)
      : !bounded(i.customer?.phone, 40) || !i.customer.phone.trim()
  ) {
    throw new HttpError(422, 'INVALID_CUSTOMER', 'customer.phone is required', {
      field: 'customer.phone',
    });
  }
  // per-phone coupon limits and first-order rewards key on these digits
  if (!atTable && !validPhone(i.customer.phone))
    throw new HttpError(422, 'INVALID_CUSTOMER', 'customer.phone must have DDD and number', {
      field: 'customer.phone',
    });
  if (i.delivery?.mode !== 'pickup' && i.delivery?.mode !== 'delivery' && !atTable) {
    throw new HttpError(422, 'INVALID_DELIVERY', 'delivery.mode must be pickup or delivery', {
      field: 'delivery.mode',
    });
  }
  if (
    i.delivery.quote !== undefined &&
    (typeof i.delivery.quote !== 'boolean' || i.delivery.mode !== 'delivery')
  )
    throw new HttpError(422, 'INVALID_DELIVERY', 'delivery.quote is only for delivery', {
      field: 'delivery.quote',
    });
  if (atTable) {
    // no phone is asked at a table; one sent anyway must be a real one (it mints a customer token)
    const phone = typeof i.customer.phone === 'string' ? i.customer.phone.trim() : '';
    if (phone && !validPhone(phone))
      throw new HttpError(422, 'INVALID_CUSTOMER', 'customer.phone must have DDD and number', {
        field: 'customer.phone',
      });
    if (!bounded(i.delivery.table, 200) || !i.delivery.table)
      throw new HttpError(422, 'INVALID_DELIVERY', 'delivery.table is required', {
        field: 'delivery.table',
      });
    if (!['tab', 'pix', 'card_online'].includes(i.payment?.method as string))
      throw new HttpError(
        422,
        'PAYMENT_METHOD_UNAVAILABLE',
        'at a table: tab, pix or card_online',
        {
          field: 'payment.method',
        },
      );
    if (i.payment.changeForCents != null || i.scheduledFor != null)
      throw new HttpError(422, 'BAD_REQUEST', 'a table order takes no change and no date', {
        field: i.scheduledFor != null ? 'scheduledFor' : 'payment.changeForCents',
      });
  }
  if (
    i.expectedTotalCents != null &&
    (!Number.isSafeInteger(i.expectedTotalCents) || i.expectedTotalCents < 0)
  )
    throw new HttpError(422, 'BAD_REQUEST', 'expectedTotalCents must be a whole number of cents', {
      field: 'expectedTotalCents',
    });
  if (i.delivery.mode === 'delivery') {
    const d = i.delivery;
    optional(d.neighborhood, 200, 'delivery.neighborhood');
    optional(d.address, 500, 'delivery.address');
    optional(d.street, 120, 'delivery.street');
    optional(d.number, 10, 'delivery.number');
    optional(d.complement, 80, 'delivery.complement');
    optional(d.reference, 120, 'delivery.reference');
    if (d.cep !== undefined && d.cep !== null && (!bounded(d.cep, 12) || !normalizeCep(d.cep)))
      throw new HttpError(422, 'INVALID_DELIVERY', 'delivery.cep must have 8 digits', {
        field: 'delivery.cep',
      });
    if ((d.lat !== undefined || d.lng !== undefined) && !validCoords(d.lat, d.lng))
      throw new HttpError(422, 'INVALID_DELIVERY', 'delivery.lat/lng must be coordinates', {
        field: 'delivery.lat',
      });
    const structured = typeof d.street === 'string' && d.street.trim().length > 0;
    if (structured && !(typeof d.number === 'string' && d.number.trim().length > 0))
      throw new HttpError(422, 'INVALID_DELIVERY', 'delivery.number is required', {
        field: 'delivery.number',
      });
    if (!structured && !(typeof d.address === 'string' && d.address.trim().length > 0)) {
      throw new HttpError(422, 'INVALID_DELIVERY', 'delivery.address is required for delivery', {
        field: 'delivery.address',
      });
    }
  }
  if (!atTable && !isMethodId(i.payment?.method)) {
    throw new HttpError(
      422,
      'INVALID_PAYMENT',
      "payment.method must be pix, card_online, card_on_delivery, cash, meal_voucher or one of the store's own (custom_…)",
      {
        field: 'payment.method',
      },
    );
  }
  const change = i.payment.changeForCents;
  if (change !== undefined && change !== null && !Number.isInteger(change))
    throw new HttpError(422, 'INVALID_CHANGE', 'payment.changeForCents must be an integer', {
      field: 'payment.changeForCents',
    });
  optional(i.notes, 500, 'notes', 'INVALID_NOTES');
  if (i.scheduledFor !== undefined && i.scheduledFor !== null && !isCalendarDate(i.scheduledFor))
    throw new HttpError(422, 'INVALID_SCHEDULE', 'scheduledFor must be YYYY-MM-DD', {
      field: 'scheduledFor',
    });
}
