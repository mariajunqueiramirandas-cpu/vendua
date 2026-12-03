import type { Sql } from '../platform/db.ts';
import { HttpError, UUID_RE } from '../platform/http.ts';
import {
  liveStatus,
  scheduleOpen,
  type AvailabilitySchedule,
  type Modifier,
  type ModifierGroup,
  type PricingRule,
  type ScheduledComboSlotItem,
  type ProductDetail,
} from './catalog.ts';
import {
  comboDelta,
  comboFloorCents,
  parseSelections,
  validateCombo,
  type ComboPick,
  type ComboSelection,
  type ComboSlot,
} from './combos.ts';
import { couponLabel, couponUsage, evaluateCoupon, loadCoupon } from './coupons.ts';
import {
  effectiveFee,
  foldName,
  resolveDelivery,
  validCoords,
  type DistancePricing,
  type DistanceZone,
  type RouteQuote,
  type ZoneLike,
  type ZoneMatch,
} from './geo.ts';
import { adjustmentFor, paymentAdjustmentCents } from './payment-adjustments.ts';
import { datesWithRoomTx, orderPartyTx, type CartParty } from './encomenda-capacity.ts';
import { cartPlanTx, dayOfWeek, type CartPlan } from './shopper-plan-base.ts';
import { preorderPastStock, scheduleView, type ScheduleView } from './preorder.ts';
import { assertAddonStock, assertStock, modifierDemand, stockDemand } from './stock.ts';
import { deliveryWindow, freioConfig, promiseZoneOf } from './freio.ts';
import { newSinal, sinalApplies, sinalRule } from './sinal.ts';
import { deriveStatus, pickupMinOrderCents, type StoreSettingsRow } from './store.ts';
import { vehicleFeeCents, vehicleFor, type Vehicle } from './vehicles.ts';
import {
  configureOptions,
  customizationPrice,
  optionAllowed,
  parseCustomText,
  type CustomText,
} from './customization.ts';
import { deliveryPolicyFor, type DeliveryPolicy } from './delivery-policy.ts';

/**
 * Server-side carts (non-negotiable — docs/architecture/01-core.md): all
 * pricing computed here from live rows; the Kernel only renders.
 */

export interface CartItemIn {
  productId: string;
  qty: number;
  modifierIds?: string[];
  /** options with a quantity; an id here without qty, or in modifierIds, is one unit */
  modifiers?: { id: string; qty?: number }[];
  comboSelections?: ComboSelection[];
  customText?: CustomText;
  /** "sem cebola" — part of the line's identity ('' = none) */
  note?: string;
}

export const ITEM_NOTE_MAX = 140;

/** A line's note as stored: one line of text, trimmed; '' = none. */
export function parseItemNote(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string')
    throw new HttpError(422, 'INVALID_NOTES', 'note must be text', { field: 'note' });
  const note = v.replace(/\s+/g, ' ').trim();
  if (note.length > ITEM_NOTE_MAX)
    throw new HttpError(422, 'INVALID_NOTES', `note accepts at most ${ITEM_NOTE_MAX} characters`, {
      field: 'note',
    });
  return note;
}

/** `{ modifierId: qty }`, only for options taken more than once (absent = 1) */
export type ModifierQty = Record<string, number>;

/** frozen at add time; `qty` missing on rows written before option quantities = 1 */
export interface ModifierSnapshot {
  id: string;
  name: string;
  groupName?: string;
  textField?: boolean;
  priceDeltaCents: number;
  qty?: number;
}

interface ItemRow {
  id: string;
  product_id: string;
  qty: number;
  modifier_ids: string[];
  modifier_qty: ModifierQty;
  custom_text: CustomText;
  note: string;
  /** Price accepted at add time — checkout refreshes it to the live price (repriceLines). */
  unit_price_cents: number;
  /** frozen at add time; status stays live. */
  modifier_snapshot: ModifierSnapshot[];
  combo_selections: ComboSelection[];
  combo_snapshot: {
    slotId: string;
    slotName: string;
    productId: string;
    name: string;
    qty: number;
    priceDeltaCents: number;
  }[];
  name: string;
  slug: string;
  product_status: string;
  stock_quantity: number | null;
  requires_preorder: boolean;
  preorder_lead_days: number;
  /** 0159 */
  preorder_when_sold_out?: boolean;
  delivery_vehicle?: Vehicle | null;
  delivery_policy?: DeliveryPolicy;
  image_url: string | null;
  availability_schedule: AvailabilitySchedule | null;
}

export interface ComboLine {
  slotId: string;
  slotName: string;
  productId: string;
  name: string;
  qty: number;
  priceDeltaCents: number;
  /** live availability of the picked item */
  status: string;
  /** the picked item's tracked stock (null = not tracked) — storefronts cap the kit's qty */
  stockQuantity: number | null;
}

export interface PricedItem {
  id: string;
  productId: string;
  slug: string;
  name: string;
  qty: number;
  unitPriceCents: number;
  /** live product status — badge lines that went unavailable since carting */
  productStatus: string;
  /** priceDeltaCents is per unit; qty units of it were chosen */
  modifiers: {
    id: string;
    name: string;
    groupName?: string;
    textField?: boolean;
    priceDeltaCents: number;
    qty: number;
    status: string;
  }[];
  /** modifier ids as submitted; checkout revalidates against the live product */
  modifierIds: string[];
  /** quantities above 1, keyed by modifier id */
  modifierQty: ModifierQty;
  customText?: CustomText;
  /** kit picks (kind 'combo'); [] otherwise */
  combo: ComboLine[];
  comboSelections: ComboSelection[];
  /** the shopper's note for this line; null = none */
  note?: string | null;
  lineTotalCents: number;
  imageUrl: string | null;
  stockQuantity: number | null;
  /** an encomenda line: the product always is one, or (0159) it is sold past its stock and the
   *  stock can't cover the cart, or the store is closed */
  requiresPreorder: boolean;
  preorderLeadDays: number;
  /** 0159: from stock without a date while it lasts; by encomenda past it or with a date */
  preorderWhenSoldOut?: boolean;
  /** 0159: the vehicle the line needs to travel (its own or a kit pick's); null = any */
  deliveryVehicle?: Vehicle | null;
  deliveryPolicy?: DeliveryPolicy;
}

export interface AppliedCoupon {
  code: string;
  label: string;
  kind: 'percent' | 'fixed' | 'free_delivery';
  /** false = kept on the cart but not discounting now; `reason` says why */
  applies: boolean;
  reason?: string;
  details?: Record<string, unknown>;
}

export interface CartTotals {
  subtotalCents: number;
  deliveryFeeCents: number;
  discountCents: number;
  /** the chosen payment method's discount (<0) or surcharge (>0); 0 without one */
  paymentAdjustmentCents: number;
  totalCents: number;
  itemCount: number;
  minOrderCents: number;
  /** cents short of the minimum order (Core owns money math) */
  remainingMinOrderCents: number;
  belowMinOrder: boolean;
  /** below the minimum of delivery and of pickup alike (0133: each has its own) — the checkout
   *  button waits on this; `belowMinOrder` is the cart's chosen mode's */
  belowEveryMinOrder?: boolean;
  /** the matched zone's free-delivery threshold, when it has one */
  freeDeliveryThresholdCents: number | null;
  /** cents short of free delivery; 0 once reached; null without a threshold */
  freeDeliveryRemainingCents: number | null;
  /** Festa calculada F2 (0128): the sinal of this total when the order is an encomenda (paid by
   *  Pix to lock the date), and the rest; absent when the store asks for none */
  depositCents?: number;
  balanceCents?: number;
  /** 0159: the part of deliveryFeeCents the cart's vehicle adds; 0 without one */
  vehicleFeeCents?: number;
}

export interface CartDelivery {
  /** dine_in: a cart at a table (ADR 0036) — no fee, no minimum */
  mode: 'pickup' | 'delivery' | 'dine_in';
  neighborhood?: string | null;
  address?: string | null;
  street?: string | null;
  number?: string | null;
  complement?: string | null;
  reference?: string | null;
  cep?: string | null;
  lat?: number | null;
  lng?: number | null;
}

export interface CartView {
  id: string;
  status: 'open' | 'completed' | 'abandoned';
  items: PricedItem[];
  totals: CartTotals;
  delivery:
    | (CartDelivery & {
        zoneId?: string | null;
        zoneName?: string | null;
        distanceKm?: number | null;
        /** distance pricing: 'estimate' = straight line × detour factor, no road route was had */
        distanceSource?: 'route' | 'estimate' | null;
        etaMin?: number | null;
        etaMax?: number | null;
      })
    | null;
  coupon: AppliedCoupon | null;
  /** encomenda calendar — dates Core accepts for `scheduledFor` */
  schedule: ScheduleView;
  /** Festa calculada (0126): the guests the cart was built for; null = an ordinary cart */
  party?: CartParty | null;
  /** Plano semanal (0127): the plan this cart was built from — its checkout offers it */
  plan?: CartPlan | null;
  /** Festa calculada F2 (0128): the sinal asked of this cart as an encomenda — its share and the
   *  store's own cancellation words; the amounts are in `totals` */
  sinal?: { percent: number; policy: string | null } | null;
  /** 0159: the vehicle a delivery of these items needs (vehicles.ts); null = the usual one */
  vehicle?: Vehicle | null;
  deliveryPolicy?: DeliveryPolicy;
}

export interface GroupPicks {
  pricingRule: PricingRule;
  picks: { priceDeltaCents: number; qty: number }[];
}

/**
 * One group's share of the unit price. sum: Σ delta×qty. most_expensive: the
 * dearest pick, once. average: Σ delta×qty ÷ Σ qty, half rounded up (integer math).
 */
export function groupDeltaCents({ pricingRule, picks }: GroupPicks): number {
  if (picks.length === 0) return 0;
  if (pricingRule === 'most_expensive') return Math.max(...picks.map((p) => p.priceDeltaCents));
  const total = picks.reduce((s, p) => s + p.priceDeltaCents * p.qty, 0);
  if (pricingRule !== 'average') return total;
  const units = picks.reduce((s, p) => s + p.qty, 0);
  return Math.floor((2 * total + units) / (2 * units));
}

export function unitPriceCents(basePriceCents: number, groups: GroupPicks[]): number {
  return basePriceCents + groups.reduce((sum, g) => sum + groupDeltaCents(g), 0);
}

/**
 * The least one configured unit can cost — "a partir de", display only. For a fixed number of
 * units the cheapest units are the cheapest pick under every rule, so each group takes the
 * best over every count it allows (a required group at least one); a kit adds its cheapest
 * valid picks (comboFloorCents). null when a group or slot can't be filled.
 */
export function fromPriceCents(
  basePriceCents: number,
  groups: readonly Pick<
    ModifierGroup,
    'required' | 'minSelect' | 'maxSelect' | 'pricingRule' | 'modifiers'
  >[],
  comboSlots: readonly ComboSlot[] = [],
): number | null {
  const kit = comboFloorCents(comboSlots);
  if (kit === null) return null;
  let total = basePriceCents + kit;
  for (const g of groups) {
    const need = g.required ? Math.max(1, g.minSelect) : g.minSelect;
    const units: number[] = [];
    for (const m of g.modifiers
      .filter((m) => m.status === 'active')
      .sort((a, b) => a.priceDeltaCents - b.priceDeltaCents))
      for (let q = 0; q < (m.maxQty || 1) && units.length < g.maxSelect; q++)
        units.push(m.priceDeltaCents);
    if (units.length < need) return null;
    const rule = g.pricingRule ?? 'sum';
    let best = need === 0 ? 0 : Infinity;
    let sum = 0;
    for (let k = 1; k <= units.length; k++) {
      sum += units[k - 1]!;
      if (k < need) continue;
      // groupDeltaCents over the k cheapest units, its rounding included
      const d =
        rule === 'most_expensive'
          ? units[k - 1]!
          : rule === 'average'
            ? Math.floor((2 * sum + k) / (2 * k))
            : sum;
      best = Math.min(best, d);
    }
    total += best;
  }
  return total;
}

/** The options a line picks, grouped with each group's rule — the input to unitPriceCents. */
export function pickedOptions(
  product: Pick<ProductDetail, 'modifierGroups'>,
  modifierIds: readonly string[],
  modifierQty: ModifierQty = {},
): { groups: GroupPicks[]; snapshot: ModifierSnapshot[] } {
  const ids = new Set(modifierIds);
  const groups: GroupPicks[] = [];
  const snapshot: ModifierSnapshot[] = [];
  for (const g of product.modifierGroups) {
    const picks = g.modifiers.filter((m) => ids.has(m.id));
    groups.push({
      pricingRule: g.pricingRule ?? 'sum',
      picks: picks.map((m) => ({
        priceDeltaCents: m.priceDeltaCents,
        qty: modifierQty[m.id] ?? 1,
      })),
    });
    for (const m of picks)
      snapshot.push({
        id: m.id,
        name: m.name,
        groupName: g.name,
        priceDeltaCents: m.priceDeltaCents,
        qty: modifierQty[m.id] ?? 1,
      });
  }
  return { groups, snapshot };
}

/**
 * modifierIds + modifiers[{id, qty}] → the distinct sorted id list and the
 * quantities above 1. A repeated id never double-charges: its largest qty wins.
 */
export function normalizeModifiers(input: Pick<CartItemIn, 'modifierIds' | 'modifiers'>): {
  modifierIds: string[];
  modifierQty: ModifierQty;
} {
  const qty = new Map<string, number>();
  for (const id of input.modifierIds ?? []) qty.set(id, Math.max(qty.get(id) ?? 0, 1));
  for (const m of input.modifiers ?? []) {
    const n = m.qty ?? 1;
    if (!Number.isInteger(n) || n < 1 || n > 20)
      throw new HttpError(422, 'INVALID_MODIFIER', 'option qty must be an integer from 1 to 20');
    qty.set(m.id, Math.max(qty.get(m.id) ?? 0, n));
  }
  if (qty.size > MAX_OPTION_PICKS)
    throw new HttpError(
      422,
      'INVALID_MODIFIER',
      `Escolha até ${MAX_OPTION_PICKS} opções por item.`,
    );
  const modifierIds = [...qty.keys()].sort();
  const modifierQty: ModifierQty = {};
  for (const id of modifierIds) if (qty.get(id)! > 1) modifierQty[id] = qty.get(id)!;
  return { modifierIds, modifierQty };
}

export function computeTotals(
  items: { qty: number; lineTotalCents: number }[],
  deliveryFeeCents: number,
  minOrderCents: number,
  discountCents = 0,
  freeDeliveryThresholdCents: number | null = null,
  paymentAdjustmentCents = 0,
): CartTotals {
  const subtotal = items.reduce((s, i) => s + i.lineTotalCents, 0);
  const itemCount = items.reduce((s, i) => s + i.qty, 0);
  const discount = Math.max(0, Math.min(discountCents, subtotal + deliveryFeeCents));
  const adjustment = Math.max(paymentAdjustmentCents, -(subtotal + deliveryFeeCents - discount));
  return {
    subtotalCents: subtotal,
    deliveryFeeCents,
    discountCents: discount,
    paymentAdjustmentCents: adjustment,
    totalCents: subtotal + deliveryFeeCents - discount + adjustment,
    itemCount,
    minOrderCents,
    remainingMinOrderCents: Math.max(0, minOrderCents - subtotal),
    belowMinOrder: itemCount > 0 && subtotal < minOrderCents,
    freeDeliveryThresholdCents,
    freeDeliveryRemainingCents:
      freeDeliveryThresholdCents == null
        ? null
        : Math.max(0, freeDeliveryThresholdCents - subtotal),
  };
}

export function validateItemModifiers(
  product: Pick<ProductDetail, 'status' | 'modifierGroups' | 'availabilityLabel'>,
  modifierIds: string[],
  modifierQty: ModifierQty = {},
): HttpError | null {
  if (product.status !== 'active')
    return product.availabilityLabel
      ? new HttpError(409, 'SOLD_OUT', 'product is outside its availability schedule', {
          reason: 'schedule',
          availabilityLabel: product.availabilityLabel,
        })
      : new HttpError(409, 'SOLD_OUT', 'product is sold out');

  const byId = new Map(
    product.modifierGroups.flatMap((g: ModifierGroup) =>
      g.modifiers.map((m) => [m.id, m] as const),
    ),
  );
  for (const id of modifierIds) {
    const modifier: Modifier | undefined = byId.get(id);
    if (!modifier) {
      return new HttpError(422, 'INVALID_MODIFIER', `unknown modifier ${id}`);
    }
    if (modifier.status === 'sold_out') {
      return new HttpError(409, 'MODIFIER_SOLD_OUT', `"${modifier.name}" is sold out`);
    }
    const maxQty = modifier.maxQty ?? 1;
    if ((modifierQty[id] ?? 1) > maxQty) {
      return new HttpError(422, 'MODIFIER_LIMIT', `"${modifier.name}" accepts at most ${maxQty}`, {
        modifierId: id,
        maxQty,
      });
    }
  }
  for (const id of Object.keys(modifierQty)) {
    if (!modifierIds.includes(id))
      return new HttpError(422, 'INVALID_MODIFIER', `unknown modifier ${id}`);
  }
  for (const group of product.modifierGroups) {
    const selected = modifierIds
      .filter((id) => group.modifiers.some((m) => m.id === id))
      .reduce((n, id) => n + (modifierQty[id] ?? 1), 0);
    if (group.required && selected < Math.max(1, group.minSelect)) {
      return new HttpError(
        422,
        'MODIFIER_REQUIRED',
        `choose at least ${Math.max(1, group.minSelect)} in "${group.name}"`,
      );
    }
    if (selected > group.maxSelect) {
      return new HttpError(
        422,
        'MODIFIER_LIMIT',
        `"${group.name}" accepts at most ${group.maxSelect}`,
      );
    }
  }
  return null;
}

/** Modifiers + kit composition against the live product — shared by add and checkout. */
export function validateLine(
  product: Pick<
    ProductDetail,
    | 'status'
    | 'modifierGroups'
    | 'kind'
    | 'comboSlots'
    | 'availabilityLabel'
    | 'pricePending'
    | 'customization'
  >,
  modifierIds: string[],
  selections: ComboSelection[],
  modifierQty: ModifierQty = {},
  customText: CustomText = {},
): HttpError | null {
  if (product.pricePending)
    return new HttpError(409, 'PRICE_PENDING', 'Produto com preço sob consulta.');
  const selected = new Set(modifierIds);
  if (modifierIds.some((id) => !optionAllowed(product.customization, id, selected)))
    return new HttpError(422, 'MODIFIER_UNAVAILABLE', 'Essa opção depende de outra escolha.');
  const groups = configureOptions(product.modifierGroups, product.customization, selected);
  const invalid = validateItemModifiers(
    { ...product, modifierGroups: groups },
    modifierIds,
    modifierQty,
  );
  if (invalid) return invalid;
  try {
    customizationPrice(product.customization, customText, modifierIds);
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
  if (product.kind !== 'combo') {
    return selections.length > 0
      ? new HttpError(422, 'INVALID_COMBO', 'only kits take comboSelections')
      : null;
  }
  for (const sel of selections) {
    const item = product.comboSlots
      .find((s) => s.id === sel.slotId)
      ?.items.find((i) => i.productId === sel.productId) as ScheduledComboSlotItem | undefined;
    if (item?.availabilityLabel)
      return new HttpError(409, 'SOLD_OUT', `"${item.name}" is outside its availability schedule`, {
        reason: 'schedule',
        slotId: sel.slotId,
        productId: item.productId,
        availabilityLabel: item.availabilityLabel,
      });
  }
  return validateCombo(product.comboSlots, selections).error;
}

/** place-order's MAX_ORDER_CENTS (that module imports this one) */
const MAX_UNIT_CENTS = 1_000_000_000;

/** A validated line's unit price: base + option groups + kit picks, never below zero. */
function pricedUnit(
  product: Pick<ProductDetail, 'basePriceCents' | 'modifierGroups' | 'customization'>,
  modifierIds: readonly string[],
  modifierQty: ModifierQty,
  picks: Pick<ComboPick, 'priceDeltaCents' | 'qty'>[],
  customText: CustomText = {},
): { unitPriceCents: number; snapshot: ModifierSnapshot[] } {
  const chosen = pickedOptions(product, modifierIds, modifierQty);
  const custom = customizationPrice(product.customization, customText, [...modifierIds]);
  const unit =
    unitPriceCents(product.basePriceCents, chosen.groups) + comboDelta(picks) + custom.cents;
  if (unit < 0)
    throw new HttpError(422, 'INVALID_MODIFIER', 'the selected options price this item below zero');
  // cart_items.unit_price_cents is an int4: past it the insert is a 500, so the order cap holds here
  if (unit > MAX_UNIT_CENTS)
    throw new HttpError(422, 'ORDER_TOO_LARGE', 'the selected options price this item too high', {
      maxCents: MAX_UNIT_CENTS,
    });
  return { unitPriceCents: unit, snapshot: [...chosen.snapshot, ...custom.snapshot] };
}

export interface LinePrice {
  modifierIds: string[];
  modifierQty: ModifierQty;
  selections: ComboSelection[];
  picks: ComboPick[];
  snapshot: ModifierSnapshot[];
  customText: CustomText;
  unitPriceCents: number;
}

/**
 * The one pricing path for a new line: add-to-cart freezes it, the quote route serves it.
 * Validates options and kit picks against the live product and throws the client's typed error;
 * stock is not checked here (add does that against the whole cart).
 */
export function priceLine(
  product: ProductDetail,
  input: Pick<CartItemIn, 'modifierIds' | 'modifiers' | 'comboSelections' | 'customText'>,
): LinePrice {
  // dedupe + sort: a repeated id would double-charge; order-independence
  // merges reordered selections into one line
  const { modifierIds, modifierQty } = normalizeModifiers(input);
  const selections = parseSelections(input.comboSelections ?? []);
  const customText = parseCustomText(input.customText);
  const invalid = validateLine(product, modifierIds, selections, modifierQty, customText);
  if (invalid) throw invalid;
  const picks = product.kind === 'combo' ? validateCombo(product.comboSlots, selections).picks : [];
  const { unitPriceCents, snapshot } = pricedUnit(
    product,
    modifierIds,
    modifierQty,
    picks,
    customText,
  );
  return { modifierIds, modifierQty, selections, picks, snapshot, customText, unitPriceCents };
}

export const MAX_OPTION_PICKS = 120;
const QUOTE_MAX_COMBO_PICKS = 32;

/**
 * The quote route's query — `qty=N&modifiers=<id>:<qty>,…&combo=<slotId>:<productId>:<qty>,…`
 * (a missing `:<qty>` is 1). Malformed input is 422 BAD_REQUEST; the option and kit rules
 * themselves are priceLine's, with add-to-cart's codes.
 */
export function quoteInput(q: {
  qty?: string | undefined;
  modifiers?: string | undefined;
  combo?: string | undefined;
}): { qty: number; modifiers: { id: string; qty: number }[]; comboSelections: ComboSelection[] } {
  const bad = (message: string, field: string): never => {
    throw new HttpError(422, 'BAD_REQUEST', message, { field });
  };
  const qty = q.qty === undefined ? 1 : /^\d{1,2}$/.test(q.qty) ? Number(q.qty) : 0;
  if (qty < 1) bad('qty must be an integer from 1 to 99', 'qty');
  const list = (v: string | undefined, field: string, max: number) => {
    if (!v) return [];
    if (v.length > max * 80) bad(`${field} is too long`, field);
    const parts = v.split(',');
    if (parts.length > max) bad(`${field} accepts at most ${max}`, field);
    return parts.map((p) => p.split(':'));
  };
  const count = (n: string | undefined, field: string) => {
    if (n === undefined) return 1;
    if (!/^\d{1,2}$/.test(n)) bad(`${field} quantities are whole numbers`, field);
    return Number(n);
  };
  const modifiers = list(q.modifiers, 'modifiers', MAX_OPTION_PICKS).map(([id, n, ...rest]) => {
    if (!id || !UUID_RE.test(id) || rest.length) bad('modifiers are <uuid>:<qty>', 'modifiers');
    return { id: id!, qty: count(n, 'modifiers') };
  });
  const comboSelections = list(q.combo, 'combo', QUOTE_MAX_COMBO_PICKS).map(
    ([slotId, productId, n, ...rest]) => {
      if (!slotId || !productId || !UUID_RE.test(slotId) || !UUID_RE.test(productId) || rest.length)
        bad('combo picks are <slotId>:<productId>:<qty>', 'combo');
      return { slotId: slotId!, productId: productId!, qty: count(n, 'combo') };
    },
  );
  return { qty, modifiers, comboSelections };
}

function loadItemRows(tx: Sql, tenantId: string, cartId: string) {
  return tx<ItemRow[]>`
    select ci.id, ci.product_id, ci.qty, ci.modifier_ids, ci.modifier_qty, ci.note, ci.custom_text, ci.unit_price_cents,
           ci.modifier_snapshot, ci.combo_selections, ci.combo_snapshot,
           p.name, p.slug, p.status as product_status, p.stock_quantity,
           p.requires_preorder, p.preorder_lead_days, p.preorder_when_sold_out, p.delivery_vehicle,
           p.availability_schedule, p.delivery_policy,
           (select m.url from product_media m where m.product_id = p.id order by m.sort, m.id limit 1) as image_url
    from cart_items ci join products p on p.id = ci.product_id
    where ci.tenant_id = ${tenantId} and ci.cart_id = ${cartId}
    order by ci.created_at
  `;
}

async function priceItems(
  tx: Sql,
  tenantId: string,
  items: readonly ItemRow[],
  tz: string,
  /** the store is closed: nothing goes out now, so a line sold past its stock is an encomenda */
  closed = false,
): Promise<PricedItem[]> {
  if (items.length === 0) return [];
  // live read is only for status — names/prices come from the add-time
  // snapshot; checkout reprices stale lines (repriceLines) before placing
  const modifierIds = items.flatMap((i) => i.modifier_ids);
  const pickIds = items.flatMap((i) => i.combo_snapshot.map((c) => c.productId));
  const [mods, picks] = await Promise.all([
    modifierIds.length
      ? tx<{ id: string; status: string }[]>`
          select m.id,
                 case when exists (select 1 from addon_stock a where a.tenant_id = m.tenant_id
                                     and a.key = m.stock_key and a.stock_quantity = 0)
                      then 'sold_out' else m.status end as status
          from modifiers m
          where m.tenant_id = ${tenantId} and m.id = any(${modifierIds}::uuid[])
        `
      : [],
    pickIds.length
      ? tx<
          {
            id: string;
            status: string;
            stock_quantity: number | null;
            availability_schedule: AvailabilitySchedule | null;
            delivery_vehicle: Vehicle | null;
            delivery_policy: DeliveryPolicy;
          }[]
        >`
          select id, status, stock_quantity, availability_schedule, delivery_vehicle, delivery_policy from products
          where tenant_id = ${tenantId} and id = any(${pickIds}::uuid[])
        `
      : [],
  ]);
  const liveMod = new Map(mods.map((m) => [m.id, m.status]));
  const now = new Date();
  // 0159: past its stock a product is made to order — never sold out, and the whole cart's demand
  // (kit picks included) against the stock decides whether its lines are encomendas
  const demand = stockDemand(
    items.map((i) => ({ productId: i.product_id, qty: i.qty, combo: i.combo_selections })),
  );
  const short = (i: ItemRow) =>
    closed || (i.stock_quantity !== null && (demand.get(i.product_id) ?? 0) > i.stock_quantity);
  const status = (i: ItemRow) => {
    const s = liveStatus(i.product_status, preorderPastStock(i) ? null : i.stock_quantity);
    return s === 'active' && !scheduleOpen(i.availability_schedule, now, tz) ? 'sold_out' : s;
  };
  const pickStock = new Map(picks.map((p) => [p.id, p.stock_quantity]));
  const pickVehicle = new Map(picks.map((p) => [p.id, p.delivery_vehicle]));
  const pickPolicy = new Map(picks.map((p) => [p.id, p.delivery_policy]));
  const livePick = new Map(
    picks.map((p) => {
      const st = liveStatus(p.status, p.stock_quantity);
      return [
        p.id,
        st === 'active' && !scheduleOpen(p.availability_schedule, now, tz) ? 'sold_out' : st,
      ];
    }),
  );
  return items.map((item) => ({
    id: item.id,
    productId: item.product_id,
    slug: item.slug,
    name: item.name,
    qty: item.qty,
    unitPriceCents: item.unit_price_cents,
    productStatus: status(item),
    modifierIds: item.modifier_ids,
    modifierQty: item.modifier_qty ?? {},
    ...(Object.keys(item.custom_text).length ? { customText: item.custom_text } : {}),
    modifiers: item.modifier_snapshot.map((m) => ({
      id: m.id,
      name: m.name,
      ...(m.groupName ? { groupName: m.groupName } : {}),
      ...(m.textField ? { textField: true } : {}),
      priceDeltaCents: m.priceDeltaCents,
      qty: m.qty ?? 1,
      status: m.textField ? 'active' : (liveMod.get(m.id) ?? 'archived'),
    })),
    combo: item.combo_snapshot.map((c) => ({
      ...c,
      status: livePick.get(c.productId) ?? 'archived',
      stockQuantity: pickStock.get(c.productId) ?? null,
    })),
    comboSelections: item.combo_selections,
    note: item.note || null,
    lineTotalCents: item.unit_price_cents * item.qty,
    imageUrl: item.image_url,
    stockQuantity: preorderPastStock(item) ? null : item.stock_quantity,
    requiresPreorder: item.requires_preorder || (preorderPastStock(item) && short(item)),
    preorderLeadDays: item.preorder_lead_days,
    preorderWhenSoldOut: preorderPastStock(item),
    deliveryVehicle: vehicleFor([
      item.delivery_vehicle,
      ...item.combo_snapshot.map((c) => pickVehicle.get(c.productId)),
    ]),
    deliveryPolicy: deliveryPolicyFor([
      item.delivery_policy,
      ...item.combo_snapshot.map((c) => pickPolicy.get(c.productId)),
    ]),
  }));
}

/** The cart columns its view reads. */
export interface CartRow {
  id: string;
  status: CartView['status'];
  delivery: CartDelivery | null;
  delivery_route: RouteQuote | null;
  coupon_code: string | null;
  /** Festa calculada (0126): the guests this cart was built for */
  party?: CartParty | null;
  plan_id?: string | null;
}

export function loadCartRow(
  tx: Sql,
  tenantId: string,
  cartId: string,
  opts: { forUpdate?: boolean } = {},
): Promise<CartRow | undefined> {
  const lock = opts.forUpdate ? tx`for update` : tx``;
  return tx<CartRow[]>`
    select id, status, delivery, delivery_route, coupon_code, party, plan_id from carts
    where tenant_id = ${tenantId} and id = ${cartId} ${lock}
  `.then((rows) => rows[0]);
}

export function loadStoreSettings(tx: Sql, tenantId: string): Promise<StoreSettingsRow | null> {
  return tx<StoreSettingsRow[]>`select * from store_settings where tenant_id = ${tenantId}`.then(
    (rows) => rows[0] ?? null,
  );
}

/** Cart must exist and be open; a completed cart is 409, not 404. Returns the locked row. */
export async function assertCartOpen(tx: Sql, tenantId: string, cartId: string): Promise<CartRow> {
  // FOR UPDATE serializes mutations with checkout — a mutation lands
  // before or re-reads the completed status and 409s
  const cart = await loadCartRow(tx, tenantId, cartId, { forUpdate: true });
  if (!cart) throw new HttpError(404, 'CART_NOT_FOUND', 'cart not found');
  if (cart.status !== 'open') {
    throw new HttpError(409, 'CART_NOT_OPEN', 'cart is not open', { cartStatus: cart.status });
  }
  return cart;
}

export interface ZoneRow extends ZoneLike {
  kind: 'neighborhood' | 'radius' | 'polygon';
  max_distance_km: string | null;
  fee_per_km_cents: number;
  free_delivery_over_cents: number | null;
}

export async function loadZoneRows(
  tx: Sql,
  tenantId: string,
  opts: { forUpdate?: boolean } = {},
): Promise<ZoneRow[]> {
  const lock = opts.forUpdate ? tx`for update` : tx``;
  return tx<ZoneRow[]>`
    select id, name, kind, neighborhoods, fee_cents, min_order_cents, eta_min_minutes, eta_max_minutes,
           max_distance_km, fee_per_km_cents, free_delivery_over_cents, polygon
    from delivery_zones where tenant_id = ${tenantId} and active order by name ${lock}
  `;
}

/** Neighborhood-name match (accent/case-insensitive); kept for callers without coordinates. */
export function matchZone<Z extends { neighborhoods: string[]; kind?: string }>(
  zones: Z[],
  neighborhood: string | undefined,
): Z | null {
  if (!neighborhood) return null;
  const needle = foldName(neighborhood);
  return (
    zones.find((z) => z.kind !== 'radius' && z.neighborhoods.some((n) => foldName(n) === needle)) ??
    null
  );
}

export function storeCoords(settings: StoreSettingsRow | null | undefined) {
  return settings ? validCoords(settings.latitude ?? null, settings.longitude ?? null) : null;
}

/** The store's distance pricing when it is on (ADR 0024); null = zones price every address. */
export function distancePricingOf(
  settings: StoreSettingsRow | null | undefined,
): DistancePricing | null {
  if (!settings?.distance_pricing) return null;
  return {
    baseFeeCents: settings.delivery_base_fee_cents ?? 0,
    feePerKmCents: settings.delivery_fee_per_km_cents ?? 0,
    minFeeCents: settings.delivery_min_fee_cents ?? 0,
    maxKm: Number(settings.delivery_max_km ?? 8),
    freeOverCents: settings.delivery_free_over_cents ?? null,
  };
}

/** Everything `resolveDelivery` needs from the settings row, plus the cart's road leg. */
export function deliveryPricing(
  settings: StoreSettingsRow | null | undefined,
  route: RouteQuote | null | undefined = null,
) {
  return {
    pricing: distancePricingOf(settings),
    route,
    prepMinutes: settings?.prep_time_minutes ?? 30,
  };
}

export async function loadCartView(
  tx: Sql,
  tenantId: string,
  cartId: string,
  now = new Date(),
  /** previews: totals for this payment method / this delivery address (the quote), priced on
   *  this road leg (the quote's own; else the one stored with the cart's address) */
  opts: {
    paymentMethod?: string | null;
    delivery?: CartDelivery;
    route?: RouteQuote | null;
    /** rows this tx already read (or is reading), so the view doesn't read them again */
    have?: {
      cart?: CartRow | PromiseLike<CartRow | undefined>;
      /** only for a cart just created: [] */
      lines?: readonly ItemRow[];
      settings?: StoreSettingsRow | null | PromiseLike<StoreSettingsRow | null>;
      zones?: ZoneRow[] | PromiseLike<ZoneRow[]>;
    };
  } = {},
): Promise<CartView> {
  const have = opts.have ?? {};
  // zones only price a delivery: with the cart in hand, one that isn't (nor quoted as one) skips them
  const known = have.cart && !('then' in have.cart) ? have.cart : null;
  const noZones = known !== null && (opts.delivery ?? known.delivery)?.mode !== 'delivery';
  // independent reads go out together — postgres.js pipelines them on the tx's connection
  const [cart, rows, settings, zones] = await Promise.all([
    have.cart ?? loadCartRow(tx, tenantId, cartId),
    have.lines ?? loadItemRows(tx, tenantId, cartId),
    have.settings !== undefined ? have.settings : loadStoreSettings(tx, tenantId),
    have.zones ?? (noZones ? [] : loadZoneRows(tx, tenantId)),
  ]);
  if (!cart) throw new HttpError(404, 'CART_NOT_FOUND', 'cart not found');
  const delivery = opts.delivery ?? cart.delivery;
  const tz = settings?.hours?.timezone || 'America/Sao_Paulo';
  const closed =
    deriveStatus(
      { timezone: tz, windows: settings?.hours?.windows ?? [] },
      settings?.status_override ?? null,
      settings?.resumes_at ?? null,
      now,
      settings?.special_days ?? [],
    ).status === 'closed';
  const [items, couponRow] = await Promise.all([
    priceItems(tx, tenantId, rows, tz, closed),
    cart.coupon_code ? loadCoupon(tx, tenantId, cart.coupon_code) : null,
  ]);
  const subtotal = items.reduce((s, i) => s + i.lineTotalCents, 0);
  const deliveryPolicy = deliveryPolicyFor(items.map((i) => i.deliveryPolicy));

  let deliveryFee = 0;
  // delivery's minimum is the store's and the zone's; pickup has its own (0133); a table's none.
  // Before a mode is picked the cart reads as delivery when the store delivers.
  const storeMin = settings?.min_order_cents ?? 0;
  const pickupMin = pickupMinOrderCents(settings);
  const deliveryOn =
    deliveryPolicy === 'pickup_or_quote' ||
    (deliveryPolicy === 'store_default' && (settings?.delivery_enabled ?? true));
  const pickupOn = settings?.pickup_enabled ?? true;
  let effectiveMinOrder =
    delivery?.mode === 'dine_in'
      ? 0
      : delivery?.mode === 'pickup' ||
          (!deliveryOn && (!delivery?.mode || (pickupOn && deliveryPolicy === 'pickup_only')))
        ? pickupMin
        : storeMin;
  let match: ZoneMatch<ZoneRow | DistanceZone> | null = null;
  // 0159: the vehicle the items need adds its extra to a matched delivery, past free delivery
  const vehicle = vehicleFor(items.map((i) => i.deliveryVehicle));
  let vehicleFee = 0;
  if (delivery?.mode === 'delivery' && deliveryPolicy === 'store_default') {
    match = resolveDelivery(
      zones,
      {
        neighborhood: delivery.neighborhood,
        coords: validCoords(delivery.lat, delivery.lng),
      },
      storeCoords(settings),
      deliveryPricing(settings, opts.route ?? cart.delivery_route),
    );
    if (match) {
      vehicleFee = vehicleFeeCents(settings?.vehicle_fees, vehicle);
      deliveryFee = effectiveFee(match, subtotal) + vehicleFee;
      effectiveMinOrder = Math.max(effectiveMinOrder, match.zone.min_order_cents);
    }
  }

  // Freio (0125): the window the order would get now, from the queue the sweep last measured
  const quoteZone = promiseZoneOf(match?.zone);
  const quoteCfg = freioConfig(settings);
  const quoteWindow = quoteZone
    ? deliveryWindow(
        quoteZone,
        quoteCfg.prep + (settings?.freio_backlog_minutes ?? 0),
        quoteCfg.buffer,
      )
    : null;

  let coupon: AppliedCoupon | null = null;
  let discount = 0;
  let itemDiscount = 0;
  if (cart.coupon_code) {
    const row = couponRow;
    if (!row) {
      coupon = {
        code: cart.coupon_code,
        label: cart.coupon_code,
        kind: 'fixed',
        applies: false,
        reason: 'COUPON_NOT_FOUND',
      };
    } else {
      const out = evaluateCoupon(row, {
        subtotalCents: subtotal,
        // a free-delivery coupon waives the trip, not the vehicle's extra
        deliveryFeeCents: deliveryFee - vehicleFee,
        usage: await couponUsage(tx, tenantId, row.id),
        now,
      });
      discount = out.discountCents;
      if (row.kind !== 'free_delivery') itemDiscount = discount;
      coupon = {
        code: row.code,
        label: couponLabel(row),
        kind: row.kind,
        applies: out.ok,
        ...(out.reason ? { reason: out.reason } : {}),
        ...(out.details ? { details: out.details } : {}),
      };
    }
  }

  const schedule = scheduleView(
    items,
    {
      hours: settings?.hours ?? { timezone: 'America/Sao_Paulo', windows: [] },
      preorder_payment_methods: settings?.preorder_payment_methods ?? null,
      preorder_max_days: settings?.preorder_max_days ?? null,
      special_days: settings?.special_days ?? [],
      blocked_dates: settings?.blocked_dates ?? [],
    },
    now,
  );
  // Festa calculada (0126): a party is an encomenda; a day at its ceiling isn't offered
  if (cart.party) schedule.required = true;
  // Plano semanal (0127): the first week is an encomenda too, on the plan's day when it has one
  const plan = await cartPlanTx(tx, tenantId, cart.plan_id);
  if (plan) {
    schedule.required = true;
    // each week is a Pix the shopper pays from the store's message, the first one too
    schedule.paymentMethods = ['pix'];
    if (plan.weekday !== null)
      schedule.dates = schedule.dates.filter((d) => dayOfWeek(d) === plan.weekday);
  }
  if ((settings?.encomenda_capacity || cart.party) && (schedule.required || schedule.dates.length))
    schedule.dates = await datesWithRoomTx(
      tx,
      tenantId,
      settings?.encomenda_capacity,
      schedule.dates,
      cart.party ? await orderPartyTx(tx, tenantId, cart.party, items) : null,
    );

  const totals = computeTotals(
    items,
    deliveryFee,
    effectiveMinOrder,
    discount,
    // past the threshold a vehicle's extra is still paid: "entrega grátis" would be untrue
    vehicleFee ? null : (match?.zone.free_delivery_over_cents ?? null),
    paymentAdjustmentCents(subtotal, itemDiscount, adjustmentFor(settings, opts.paymentMethod)),
  );
  totals.vehicleFeeCents = vehicleFee;
  // the checkout button waits only while no way of getting the order would take it
  const lowestMin =
    delivery?.mode === 'dine_in'
      ? 0
      : Math.min(
          deliveryOn ? (delivery?.mode === 'delivery' ? effectiveMinOrder : storeMin) : Infinity,
          pickupOn ? pickupMin : Infinity,
          deliveryOn || pickupOn ? Infinity : effectiveMinOrder,
        );
  totals.belowEveryMinOrder = totals.itemCount > 0 && subtotal < lowestMin;
  // Festa calculada F2 (0128): what placeOrderTx will ask as a sinal once a date is picked
  const rule = plan ? null : sinalRule(settings);
  const sinal = sinalApplies(rule, { party: !!cart.party, totalCents: totals.totalCents })
    ? newSinal(totals.totalCents, rule)
    : null;
  if (sinal) {
    totals.depositCents = sinal.depositCents;
    totals.balanceCents = sinal.balanceCents;
    if (schedule.required) schedule.paymentMethods = ['pix'];
  }

  return {
    id: cart.id,
    status: cart.status,
    items,
    totals,
    // a zero fee can mean a free zone — branch on zoneId, not the amount
    delivery: delivery
      ? {
          ...delivery,
          zoneId: match?.zone.id ?? null,
          zoneName: match?.zone.name ?? null,
          distanceKm: match?.distanceKm ?? null,
          distanceSource: match?.distanceSource ?? null,
          etaMin: quoteWindow?.from ?? null,
          etaMax: quoteWindow?.to ?? null,
        }
      : null,
    coupon,
    schedule,
    party: cart.party ?? null,
    plan,
    sinal: sinal ? { percent: rule!.bps / 100, policy: rule!.policy } : null,
    vehicle,
    deliveryPolicy,
  };
}

export async function addItem(
  tx: Sql,
  tenantId: string,
  cartId: string,
  input: CartItemIn,
  getProductById: (tx: Sql, tenantId: string, id: string) => Promise<ProductDetail | null>,
  /** the cart's locked row and the store's settings, when the caller holds them */
  have: { cart?: CartRow; settings?: StoreSettingsRow | null } = {},
): Promise<{ cart: CartView; added: AddedLine }> {
  const added = await insertLine(tx, tenantId, cartId, input, getProductById);
  if (have.cart) have = { ...have, cart: { ...have.cart, plan_id: null } };
  return { cart: await loadCartView(tx, tenantId, cartId, new Date(), { have }), added };
}

/** What one add put in the cart: `qty` is this call's, priced in Core. */
export interface AddedLine {
  itemId: string;
  qty: number;
  unitPriceCents: number;
  lineTotalCents: number;
}

export const MAX_CART_LINES = 50;

/** Validates, freezes the price and merges into the cart; throws the client's typed error. */
export async function insertLine(
  tx: Sql,
  tenantId: string,
  cartId: string,
  input: CartItemIn,
  getProductById: (tx: Sql, tenantId: string, id: string) => Promise<ProductDetail | null>,
): Promise<AddedLine> {
  if (!Number.isInteger(input.qty) || input.qty <= 0 || input.qty > 99) {
    throw new HttpError(422, 'INVALID_QTY', 'qty must be an integer between 1 and 99');
  }
  const note = parseItemNote(input.note);
  // the cart's lines and their products' stock (for the check below) ride along with the product read
  const [product, existing] = await Promise.all([
    getProductById(tx, tenantId, input.productId),
    loadStockLines(tx, tenantId, cartId),
  ]);
  if (!product) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'product not found');
  // freeze the accepted price for the cart view; checkout re-checks it
  // against the live catalog (repriceLines)
  const line = priceLine(product, input);
  const { modifierIds, modifierQty, selections, picks } = line;

  // stock: what's already carted plus this addition must fit
  await assertStock(
    tx,
    tenantId,
    stockDemand([
      ...existing.map((e) => ({ productId: e.product_id, qty: e.qty, combo: e.combo_selections })),
      { productId: product.id, qty: input.qty, combo: selections },
    ]),
    new Map([
      ...stockOf(existing),
      [product.id, { name: product.name, stock: product.stockQuantity }],
    ]),
  );
  if (modifierIds.length)
    await assertAddonStock(
      tx,
      tenantId,
      modifierDemand([...existing.map(addonLine), { qty: input.qty, modifierIds, modifierQty }]),
    );

  // same product + modifier set + kit composition + note merges into one line; merged
  // qty capped by CHECK (qty <= 99) → INVALID_QTY like PATCH
  // `added` reads the row written: a merge keeps the line's frozen price (checkout reprices)
  let written: { id: string; unit_price_cents: number };
  try {
    // the cart's touch rides in the insert's statement (a failed insert fails it too); a bag that
    // changes is no longer the plan's basket (buildPlanCartTx sets the plan after its lines)
    const rows = await tx<{ id: string; unit_price_cents: number }[]>`
      with touched as (update carts set updated_at = now(), plan_id = null where id = ${cartId})
      insert into cart_items (tenant_id, cart_id, product_id, qty, modifier_ids, modifier_qty, unit_price_cents,
                              modifier_snapshot, combo_selections, combo_snapshot, note, custom_text)
      values (${tenantId}, ${cartId}, ${input.productId}, ${input.qty}, ${tx.json(modifierIds)}, ${tx.json(modifierQty)},
              ${line.unitPriceCents}, ${tx.json(line.snapshot as never)}, ${tx.json(selections as never)}, ${tx.json(picks as never)},
              ${note}, ${tx.json(line.customText)})
      on conflict (cart_id, product_id, configuration_key)
      do update set qty = cart_items.qty + excluded.qty
      returning id, unit_price_cents
    `;
    written = rows[0]!;
  } catch (err) {
    if ((err as { code?: string }).code === '23514') {
      throw new HttpError(422, 'INVALID_QTY', 'line quantity cannot exceed 99');
    }
    throw err;
  }
  // each note makes its own line: uncapped, a script grows one cart (and the order the kitchen
  // gets) without bound. A merge into a line already there is always fine; the throw rolls back.
  if (existing.length >= MAX_CART_LINES && !existing.some((e) => e.id === written.id))
    throw new HttpError(422, 'CART_FULL', `a bag holds at most ${MAX_CART_LINES} lines`, {
      maxLines: MAX_CART_LINES,
    });
  return {
    itemId: written.id,
    qty: input.qty,
    unitPriceCents: written.unit_price_cents,
    lineTotalCents: written.unit_price_cents * input.qty,
  };
}

/**
 * Checkout's price check: a line keeps its add-time price while the shopper browses, but an
 * order is never placed at a stale one (a typo fixed since, a promo that ended). Lines whose
 * live price differs are rewritten to it; returns how many changed. Lines already validated
 * against `products` (validateCheckout) — a product missing here is left to that check.
 */
export async function repriceLines(
  tx: Sql,
  tenantId: string,
  items: PricedItem[],
  products: Map<string, ProductDetail | null>,
): Promise<number> {
  let changed = 0;
  for (const item of items) {
    const product = products.get(item.productId);
    if (!product) continue;
    const picks =
      product.kind === 'combo' ? validateCombo(product.comboSlots, item.comboSelections).picks : [];
    const { unitPriceCents: unit, snapshot } = pricedUnit(
      product,
      item.modifierIds,
      item.modifierQty,
      picks,
      item.customText,
    );
    if (unit === item.unitPriceCents) continue;
    changed++;
    await tx`
      update cart_items set unit_price_cents = ${unit},
        modifier_snapshot = ${tx.json(snapshot as never)},
        combo_snapshot = ${tx.json(picks as never)}
      where tenant_id = ${tenantId} and id = ${item.id}
    `;
  }
  return changed;
}

/** Stock check for a qty change on one line (PATCH). */
export async function assertLineQty(
  tx: Sql,
  tenantId: string,
  cartId: string,
  itemId: string,
  qty: number,
): Promise<void> {
  const lines = await loadStockLines(tx, tenantId, cartId);
  await assertStock(
    tx,
    tenantId,
    stockDemand(
      lines.map((l) => ({
        productId: l.product_id,
        qty: l.id === itemId ? qty : l.qty,
        combo: l.combo_selections,
      })),
    ),
    stockOf(lines),
  );
  const line = lines.find((l) => l.id === itemId);
  if (line?.modifier_ids.length)
    await assertAddonStock(
      tx,
      tenantId,
      modifierDemand(lines.map((l) => addonLine(l.id === itemId ? { ...l, qty } : l))),
    );
}

/** The cart's lines with their products' stock: assertStock reads only kit picks beyond them. */
function loadStockLines(tx: Sql, tenantId: string, cartId: string) {
  return tx<
    {
      id: string;
      product_id: string;
      qty: number;
      combo_selections: ComboSelection[];
      modifier_ids: string[];
      modifier_qty: ModifierQty;
      name: string;
      stock_quantity: number | null;
    }[]
  >`
    select ci.id, ci.product_id, ci.qty, ci.combo_selections, ci.modifier_ids, ci.modifier_qty,
           p.name,
           -- 0159: past its stock the line turns into an encomenda, so the stock caps nothing
           case when p.preorder_when_sold_out and not p.requires_preorder then null
                else p.stock_quantity end as stock_quantity
    from cart_items ci join products p on p.id = ci.product_id
    where ci.tenant_id = ${tenantId} and ci.cart_id = ${cartId}
  `;
}

const addonLine = (l: { qty: number; modifier_ids: string[]; modifier_qty: ModifierQty }) => ({
  qty: l.qty,
  modifierIds: l.modifier_ids,
  modifierQty: l.modifier_qty,
});

const stockOf = (lines: { product_id: string; name: string; stock_quantity: number | null }[]) =>
  new Map(lines.map((l) => [l.product_id, { name: l.name, stock: l.stock_quantity }]));
