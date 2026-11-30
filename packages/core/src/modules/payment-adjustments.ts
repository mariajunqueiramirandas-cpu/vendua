import { randomBytes } from 'node:crypto';
import { HttpError } from '../platform/http.ts';
import type { StoreSettingsRow } from './store.ts';

// Per-payment-method discount/surcharge (model gap 7). Core is the only place it is computed:
// the cart view and the quote preview it, placeOrderTx recomputes it from the locked settings.

export const PAYMENT_METHODS = [
  'pix',
  'card_online',
  'card_on_delivery',
  'cash',
  'meal_voucher',
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
/** what a store without the setting accepts (pre-0052 rows); meal_voucher is opt-in */
export const DEFAULT_PAYMENT_METHODS: PaymentMethod[] = ['pix', 'card_on_delivery', 'cash'];

// The store's own methods (0160): a city's social currency, a local voucher. Paid on delivery or
// at the counter and confirmed by the store, like cash; at par with the real (a discount for
// paying with one is an adjustment, as for any method). Every list above names one by its id.
export type CustomMethodId = `custom_${string}`;
/** any method a store's lists may name */
export type MethodId = PaymentMethod | CustomMethodId;
export interface CustomPaymentMethod {
  id: CustomMethodId;
  /** what the shopper and the team read ("Mumbuca") */
  label: string;
  /** a line for the shopper at checkout and on the order ("Pague pelo app na entrega") */
  instructions: string | null;
}
export const MAX_CUSTOM_METHODS = 6;
export const CUSTOM_LABEL_MAX = 40;
export const CUSTOM_INSTRUCTIONS_MAX = 160;
const CUSTOM_ID_RE = /^custom_[a-z0-9]{10}$/;
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export const isCustomMethodId = (m: unknown): m is CustomMethodId =>
  typeof m === 'string' && CUSTOM_ID_RE.test(m);
/** shape only: a built-in method or a custom id — whether this store takes it is methodsForMode's */
export const isMethodId = (m: unknown): m is MethodId => isPaymentMethod(m) || isCustomMethodId(m);

export function newCustomMethodId(): CustomMethodId {
  const bytes = randomBytes(10);
  let id = '';
  for (const b of bytes) id += ID_ALPHABET[b % ID_ALPHABET.length];
  return `custom_${id}`;
}

/** Written by the admin's /payments/custom only; reading stays defensive (a bad entry is skipped). */
export function readCustomMethods(raw: unknown): CustomPaymentMethod[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomPaymentMethod[] = [];
  for (const v of raw) {
    if (!v || typeof v !== 'object') continue;
    const { id, label, instructions } = v as Record<string, unknown>;
    if (!isCustomMethodId(id) || out.some((m) => m.id === id)) continue;
    if (typeof label !== 'string' || !label.trim()) continue;
    out.push({
      id,
      label: label.trim().slice(0, CUSTOM_LABEL_MAX),
      instructions:
        typeof instructions === 'string' && instructions.trim()
          ? instructions.trim().slice(0, CUSTOM_INSTRUCTIONS_MAX)
          : null,
    });
    if (out.length === MAX_CUSTOM_METHODS) break;
  }
  return out;
}

/** The store's own method `method` names, or null (a built-in method, or one it deleted). */
export function customMethod(
  settings: Pick<StoreSettingsRow, 'custom_payment_methods'> | null | undefined,
  method: string | null | undefined,
): CustomPaymentMethod | null {
  if (!isCustomMethodId(method)) return null;
  return readCustomMethods(settings?.custom_payment_methods).find((m) => m.id === method) ?? null;
}

export const MAX_PERCENT_BPS = 5000;
export const MAX_FIXED_CENTS = 1_000_000;

/** signed: negative = discount */
export interface PaymentAdjustment {
  percentBps?: number;
  fixedCents?: number;
}
export type PaymentAdjustments = Partial<Record<MethodId, PaymentAdjustment>>;

export const isPaymentMethod = (m: unknown): m is PaymentMethod =>
  typeof m === 'string' && (PAYMENT_METHODS as readonly string[]).includes(m);

const within = (v: unknown, max: number): v is number =>
  Number.isSafeInteger(v) && Math.abs(v as number) <= max;

/** Stored rows are validated on write; reading stays defensive so a bad row is ignored, not a 500. */
export function readPaymentAdjustments(raw: unknown): PaymentAdjustments {
  const out: PaymentAdjustments = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [method, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!isMethodId(method) || !v || typeof v !== 'object') continue;
    const { percentBps, fixedCents } = v as Record<string, unknown>;
    const adj: PaymentAdjustment = {};
    if (within(percentBps, MAX_PERCENT_BPS) && percentBps !== 0) adj.percentBps = percentBps;
    if (within(fixedCents, MAX_FIXED_CENTS) && fixedCents !== 0) adj.fixedCents = fixedCents;
    if (adj.percentBps !== undefined || adj.fixedCents !== undefined) out[method] = adj;
  }
  return out;
}

/** What the store takes, in its order. A custom id it no longer has is left out: pass the whole
 *  settings row (with `custom_payment_methods`), or the store's own methods drop out too. */
export function offeredMethods(
  settings: Pick<StoreSettingsRow, 'payment_methods' | 'custom_payment_methods'> | null | undefined,
): string[] {
  const list = settings?.payment_methods ?? DEFAULT_PAYMENT_METHODS;
  if (!list.some(isCustomMethodId)) return list;
  const own = new Set(readCustomMethods(settings?.custom_payment_methods).map((m) => m.id));
  return list.filter((m) => !isCustomMethodId(m) || own.has(m));
}

export type HandoverMode = 'delivery' | 'pickup';
export const HANDOVER_MODES: readonly HandoverMode[] = ['delivery', 'pickup'];
export type MethodsOff = Partial<Record<HandoverMode, MethodId[]>>;

/** Stored rows are validated on write; a stray entry is ignored on read. */
export function readMethodsOff(raw: unknown): MethodsOff {
  const out: MethodsOff = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const mode of HANDOVER_MODES) {
    const list = (raw as Record<string, unknown>)[mode];
    if (!Array.isArray(list)) continue;
    const methods = [...new Set(list.filter(isMethodId))];
    if (methods.length) out[mode] = methods;
  }
  return out;
}

/**
 * What an order handed over this way may be paid with: the store's methods less those it turned
 * off for the mode (`cardOnline`: Mercado Pago takes cards right now). A mode is never left with
 * nothing — exclusions that would empty it fall back to the store's whole list.
 */
export function methodsForMode(
  settings:
    | Pick<StoreSettingsRow, 'payment_methods' | 'payment_methods_off' | 'custom_payment_methods'>
    | null
    | undefined,
  mode: string | null | undefined,
  cardOnline: boolean,
): string[] {
  const usable = offeredMethods(settings).filter((m) => m !== 'card_online' || cardOnline);
  const off =
    mode === 'delivery' || mode === 'pickup'
      ? readMethodsOff(settings?.payment_methods_off)[mode]
      : undefined;
  const left = off ? usable.filter((m) => !(off as string[]).includes(m)) : usable;
  return left.length ? left : usable;
}

export function methodsForDeliveryQuote(
  settings: Pick<
    StoreSettingsRow,
    | 'payment_methods'
    | 'payment_methods_off'
    | 'custom_payment_methods'
    | 'pix_key'
    | 'pix_key_type'
  > | null,
  online: boolean,
): string[] {
  return methodsForMode(settings, 'delivery', online).filter(
    (method) =>
      method === 'card_online' ||
      (method === 'pix' && (online || (settings?.pix_key && settings.pix_key_type))),
  );
}

/**
 * The first mode the store's lists leave without a built-in method, or null. Each mode keeps one
 * (0160): a storefront on a Kernel before 1.33 offers only those, so a mode paid only with the
 * store's own methods would show it nothing to pay with.
 */
export function modeWithoutBuiltIn(methods: string[], off: MethodsOff): HandoverMode | null {
  for (const mode of HANDOVER_MODES)
    if (
      !methods.some((m) => isPaymentMethod(m) && !(off[mode] as string[] | undefined)?.includes(m))
    )
      return mode;
  return null;
}

export interface EncomendaConflict {
  mode: HandoverMode;
  /** 'encomenda': none of the encomendas' methods; 'sinal': no Pix for the sinal */
  need: 'encomenda' | 'sinal';
  /** what that mode would need to take one of */
  methods: string[];
}

/**
 * A mode (one that is on) whose own exclusions leave an encomenda unpayable: the store takes one
 * of the encomendas' methods (or Pix, while it asks a sinal) but turned it off for that mode.
 * Every write that could cause it refuses it. Store-wide lists are the store's own call, as before.
 */
export function encomendaConflict(
  settings: Pick<
    StoreSettingsRow,
    | 'payment_methods'
    | 'payment_methods_off'
    | 'custom_payment_methods'
    | 'preorder_payment_methods'
    | 'deposit_bps'
    | 'pickup_enabled'
    | 'delivery_enabled'
  >,
): EncomendaConflict | null {
  const encomenda = settings.preorder_payment_methods ?? ['pix'];
  const store = methodsForMode(settings, null, true);
  const sinal = (settings.deposit_bps ?? 0) > 0 && store.includes('pix');
  for (const mode of HANDOVER_MODES) {
    if (!((mode === 'pickup' ? settings.pickup_enabled : settings.delivery_enabled) ?? true))
      continue;
    const takes = methodsForMode(settings, mode, true);
    const lost = (ms: string[]) =>
      ms.some((m) => store.includes(m)) && !ms.some((m) => takes.includes(m));
    if (lost(encomenda)) return { mode, need: 'encomenda', methods: encomenda };
    if (sinal && lost(['pix'])) return { mode, need: 'sinal', methods: ['pix'] };
  }
  return null;
}

/** 422 ENCOMENDA_PAYMENT_CONFLICT when `settings` (as they would be saved) leave one. */
export function assertNoEncomendaConflict(
  settings: Parameters<typeof encomendaConflict>[0],
  field: string,
): void {
  const c = encomendaConflict(settings);
  if (!c) return;
  // the store's own methods by name: the admin says which one, not its id
  const own = readCustomMethods(settings.custom_payment_methods).filter((m) =>
    c.methods.includes(m.id),
  );
  throw new HttpError(
    422,
    'ENCOMENDA_PAYMENT_CONFLICT',
    c.need === 'sinal'
      ? `${c.mode} must take pix while the store asks a sinal`
      : `${c.mode} must take one of the encomendas' payment methods`,
    {
      field,
      ...c,
      ...(own.length ? { labels: Object.fromEntries(own.map((m) => [m.id, m.label])) } : {}),
    },
  );
}

/** The rule for `method`, only while the store accepts it. */
export function adjustmentFor(
  settings:
    | Pick<StoreSettingsRow, 'payment_methods' | 'payment_adjustments' | 'custom_payment_methods'>
    | null
    | undefined,
  method: string | null | undefined,
): PaymentAdjustment | null {
  if (!method || !isMethodId(method) || !offeredMethods(settings).includes(method)) return null;
  return readPaymentAdjustments(settings?.payment_adjustments)[method] ?? null;
}

/** round(n / d) with halves away from zero, integers only (d > 0) */
function divRoundHalfUp(n: number, d: number): number {
  const q = Math.floor((Math.abs(n) * 2 + d) / (2 * d));
  return n < 0 ? -q : q;
}

/**
 * Cents the payment method adds (or, negative, takes off). Base = items after the coupon's item
 * discount — never the delivery fee — and a discount never takes the base below zero.
 */
export function paymentAdjustmentCents(
  subtotalCents: number,
  itemDiscountCents: number,
  adj: PaymentAdjustment | null | undefined,
): number {
  if (!adj || subtotalCents <= 0) return 0;
  const base = Math.max(0, subtotalCents - Math.max(0, itemDiscountCents));
  const raw = divRoundHalfUp(base * (adj.percentBps ?? 0), 10_000) + (adj.fixedCents ?? 0);
  return Math.max(-base, raw) || 0; // no -0 in the books
}
