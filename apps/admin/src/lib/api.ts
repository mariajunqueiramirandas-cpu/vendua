import type { ProductCustomization } from '@vendua/kernel';
import type { PageTemplate, SectionInstance, StorefrontTokens } from '@vendua/templates';
import { platform, type PushConfig } from '../platform/index.ts';
import { mpDeviceId, mpDeviceReady } from './mercadopago.ts';

// Typed client for /admin/v1 — the session (a cookie on the web, a bearer token in the app:
// src/platform), the x-vendua-admin CSRF marker, and an Idempotency-Key minted per call (a
// retried mutation reuses its own key).

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
  get field(): string | undefined {
    return typeof this.details?.field === 'string' ? this.details.field : undefined;
  }
}

type Init = RequestInit & {
  idem?: string;
  raw?: boolean;
  /** the body as a Blob (audio Core makes) */
  blob?: boolean;
  timeoutMs?: number;
  /** may issue a plan Pix: waits briefly for Mercado Pago's fingerprint */
  pix?: boolean;
};

// A dropped connection or a timeout leaves a write's outcome unknown: Core may have applied it.
// Inside one mutation (lib/query.ts `useMutation`), its retries resend the same request with the
// same key, so Core replays the first result instead of applying it twice. A new tap is a new
// mutation and a new key: it must not be answered with a stale replay.
let scope: object | null = null;
const scopedKeys = new WeakMap<object, Map<string, string>>();
export function withRetryScope<T>(owner: object, run: () => T): T {
  const prev = scope;
  scope = owner;
  try {
    return run();
  } finally {
    scope = prev;
  }
}

// a phone on a weak signal can hang a request for minutes; fail it so retry/offline UI takes over
const timeoutFor = (mutating: boolean, raw: boolean) => (raw ? 60_000 : mutating ? 30_000 : 20_000);

let sessionEpoch = 0;
export function advanceSessionEpoch() {
  sessionEpoch++;
}

async function req<T>(path: string, init: Init = {}): Promise<T> {
  const { idem, raw, blob, timeoutMs, pix, ...rest } = init;
  const caller = rest.signal;
  caller?.throwIfAborted();
  const epoch = sessionEpoch;
  const method = rest.method ?? 'GET';
  const mutating = method !== 'GET';
  // read before the first await: the scope is only set while the mutationFn starts
  let key = idem;
  if (mutating && !key) {
    let keys = scope ? scopedKeys.get(scope) : undefined;
    if (scope && !keys) scopedKeys.set(scope, (keys = new Map()));
    const print = `${method} ${path} ${typeof rest.body === 'string' ? rest.body : ''}`;
    key = keys?.get(print) ?? crypto.randomUUID();
    keys?.set(print, key);
  }

  const device = pix ? await mpDeviceReady() : mpDeviceId();
  caller?.throwIfAborted();
  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(
    () => {
      timedOut = true;
      ctl.abort();
    },
    timeoutMs ?? timeoutFor(mutating, !!raw),
  );
  const abort = () => ctl.abort(caller?.reason);
  caller?.addEventListener('abort', abort, { once: true });
  const lost = () => {
    if (caller?.aborted && !timedOut) return caller.reason as Error;
    return timedOut
      ? new ApiError(0, 'TIMEOUT', 'a conexão está lenta')
      : new ApiError(0, 'NETWORK_ERROR', 'sem conexão');
  };
  const auth = platform.http.headers();
  try {
    let res: Response;
    try {
      res = await fetch(platform.http.url(`/admin/v1${path}`), {
        credentials: platform.http.credentials,
        ...rest,
        signal: ctl.signal,
        headers: {
          ...(raw ? {} : { 'content-type': 'application/json' }),
          ...auth,
          'x-vendua-admin': '1',
          ...(key ? { 'idempotency-key': key } : {}),
          ...(device ? { 'x-vendua-device': device } : {}),
          ...rest.headers,
        },
      });
    } catch {
      throw lost();
    }
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as {
        error?: { code?: string; message?: string; details?: Record<string, unknown> };
      };
      const err = new ApiError(
        res.status,
        data.error?.code ?? 'ERROR',
        data.error?.message ?? res.statusText,
        data.error?.details,
      );
      // not for /session itself: App re-checks the session on this event, so a 401 there would loop;
      // nor for a session already replaced (a sign-in while this request was out)
      if (
        res.status === 401 &&
        path !== '/session' &&
        !PUBLIC_AUTH.test(path) &&
        epoch === sessionEpoch &&
        auth.authorization === platform.http.headers().authorization
      )
        window.dispatchEvent(new CustomEvent('vendua:unauthenticated'));
      // the app's shell is below Core's floor (ADR 0044 §2): only the store has the fix
      if (res.status === 426)
        window.dispatchEvent(new CustomEvent('vendua:store-update', { detail: { hard: true } }));
      throw err;
    }
    const ct = res.headers.get('content-type') ?? '';
    let out: unknown;
    try {
      out = await (blob ? res.blob() : ct.includes('json') ? res.json() : res.text());
    } catch {
      // the connection died mid-body: Core answered, but we can't know what
      throw lost();
    }
    // the app's sessions come back as a token (ADR 0044 §3): kept by the platform, never cached
    const token = (out as { token?: unknown } | null)?.token;
    if (SIGN_IN.test(path) && (out as SignInResult | null)?.signedIn === true) {
      advanceSessionEpoch();
      if (typeof token === 'string') {
        await platform.session.set(token);
        delete (out as { token?: unknown }).token;
      }
    }
    return out as T;
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener('abort', abort);
    if (path === '/auth/logout') await platform.session.clear().catch(() => undefined);
  }
}

/** where a sign-in answers with a session (a cookie on the web, `token` in the app) */
const PUBLIC_AUTH = /^\/(auth\/(?!logout$)|signup(?:\/|$))/;
const SIGN_IN = /^\/(auth\/(otp\/verify|email\/verify|select|demo)|session\/switch|signup)$/;

const get = <T>(p: string) => req<T>(p);
const send = <T>(method: string, p: string, body?: unknown) =>
  req<T>(p, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const sendPix = <T>(method: string, p: string, body?: unknown) =>
  req<T>(p, { method, pix: true, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

// ── types ───────────────────────────────────────────────────────────────────

export type Role = 'owner' | 'manager' | 'attendant';
export type OrderState =
  | 'placed'
  | 'confirmed'
  | 'preparing'
  | 'ready'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled'
  | 'refunded';
export type StoreStatus = 'open' | 'closed' | 'paused';
export type PayMethod = 'pix' | 'card_online' | 'card_on_delivery' | 'cash' | 'meal_voucher';
/** a store's own method (0160): a city's social currency, a local voucher */
export type OwnMethodId = `custom_${string}`;
/** any method a store's lists name: a built-in one or one of its own */
export type MethodId = PayMethod | OwnMethodId;
export interface OwnPayMethod {
  id: OwnMethodId;
  label: string;
  /** the line the shopper reads at checkout and on the order; null = none */
  instructions: string | null;
}
export const isOwnMethod = (m: string): m is OwnMethodId => m.startsWith('custom_');
/** signed: negative = discount, positive = surcharge; Core applies it to subtotal − coupon */
export interface PaymentAdjustment {
  percentBps?: number;
  fixedCents?: number;
}
export type PaymentAdjustments = Partial<Record<MethodId, PaymentAdjustment>>;
export type PaymentStatus =
  | 'awaiting_delivery_quote'
  | 'pending'
  | 'paid'
  | 'failed'
  | 'expired'
  | 'refunded'
  | 'partially_refunded'
  | 'charged_back'
  | 'in_mediation';
/** 'dine_in': taken by the staff at the PDV, on a table or at the counter (ADR 0035) */
export type OrderMode = 'pickup' | 'delivery' | 'dine_in';
/** the counter's own five (ADR 0035), not the storefront's */
export type BuiltInPdvMethod = 'cash' | 'pix' | 'credit' | 'debit' | 'voucher';
/** what the counter takes: its five, plus the store's own methods */
export type PdvMethod = BuiltInPdvMethod | OwnMethodId;
/** an order's method: the storefront's, a counter one, several ('mixed') or its comanda ('tab') */
export type OrderPayMethod = PayMethod | PdvMethod | 'mixed' | 'tab' | OwnMethodId;
export type MpStatus = 'not_connected' | 'connected' | 'expiring' | 'disconnected' | 'restricted';

export type PlanFeature =
  'customDomain' | 'customSite' | 'kds' | 'printing' | 'loyalty' | 'vendedor' | 'copilot' | 'pdv';
export type PlanFeatures = Record<PlanFeature, boolean>;

export interface Plan {
  id: string;
  name: string;
  /** null for a legacy/pilot plan with no catalog price */
  priceCents: number | null;
  feeBps: number;
  features: PlanFeatures;
  /** a new store on this plan starts with these free days, no card (0 = none; ADR 0025) */
  trialDays: number;
  /** the one plan the admin points to first (exactly one public plan has it) */
  recommended: boolean;
  /** Duá's conversations a month (0 without it) */
  aiConversations: number;
  /** …and during the free trial */
  aiTrialConversations: number;
  /** a store can pick it now; a closed one is shown, never picked (PLAN_UNAVAILABLE) */
  available: boolean;
}

export interface StoreRef {
  id: string;
  slug: string;
  name: string;
  role: Role;
}

export interface Session {
  user: {
    id: string;
    name: string;
    phone: string;
    role: Role;
    email: string | null;
    /** typed in Perfil, waiting for its confirmation link */
    pendingEmail?: string | null;
    prefs: {
      sound?: boolean;
      volume?: number;
      orderSoundStyle?: import('./sound.ts').OrderSoundStyle;
      orderSoundBeeps?: number;
      orderSoundPlays?: number;
      push?: boolean;
      /** push when an online payment lands (default on) */
      pushPayments?: boolean;
      /** push (and its re-pings) when a shopper waits in a Duá conversation (default on) */
      pushWaiting?: boolean;
      /** WhatsApp when an order waits past the accept target and no alert reached a device */
      whatsappAlerts?: boolean;
      /** every new order on my WhatsApp, from Venduá's number (opt-in, absent = off) */
      whatsappOrders?: boolean;
      emailInvoices?: boolean;
      /** Duá pelo WhatsApp: opt-in, absent = off */
      duaWhatsapp?: boolean;
      theme?: string;
      dismissedHints?: string[];
    };
  };
  store: { id: string; slug: string; name: string; logoUrl: string | null; url: string };
  stores: StoreRef[];
  /** what this Core can send: web push (VAPID) and the app's native alerts */
  push: PushConfig;
  support: { whatsapp: string | null };
  /** `features` is what's open right now: in the plan AND paid for (or in its trial) */
  plan: { id: string; name: string; features: PlanFeatures };
  /** the nav: Vendedor in the phone bar once on, its "precisa de você" count as the badge */
  vendedor?: { enabled: boolean; name: string; waiting: number };
  /** Perfil's "Duá pelo WhatsApp": null unless owner/manager on a plan with the copilot.
   *  `number` is Venduá's WhatsApp in international digits; `allowed` is false for a manager
   *  whose owner turned it off for managers */
  duaWhatsapp?: { number: string | null; allowed: boolean } | null;
}

export interface Order {
  id: string;
  number: number;
  state: OrderState;
  customer: { name: string; phone: string };
  delivery: {
    mode: OrderMode;
    /** dine-in: the table's label (null at the counter) and its comanda */
    table?: string | null;
    tabId?: string | null;
    neighborhood?: string | null;
    address?: string | null;
    addressParts?: Record<string, string | null>;
    zoneName?: string | null;
    distanceKm?: number | null;
    feeCents?: number;
    quoteStatus?: 'pending' | 'quoted';
    etaMin?: number | null;
    etaMax?: number | null;
    promisedFrom?: string | null;
    promisedTo?: string | null;
    /** minutes "atrasou" pushed the promise back, summed */
    delayMinutes?: number;
    trackingUrl?: string;
    lat?: number;
    lng?: number;
  };
  payment: {
    /** 'sandbox' (offline methods) · 'mercadopago' | 'fake' (online) — branch on `online` */
    provider: string;
    method: OrderPayMethod;
    /** a store's own method: its name when the order was placed */
    label?: string;
    status: PaymentStatus;
    /** provider 'pdv' with method 'mixed': what each method took */
    pdv?: { method: PdvMethod; cents: number; label?: string | null }[];
    /** cash on delivery: the note the customer pays with */
    changeForCents?: number | null;
    /** Mercado Pago handles it (webhook-confirmed); false = the merchant confirms by hand */
    online?: boolean;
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
    /** an encomenda with a sinal (0128) */
    sinal?: OrderSinal;
  };
  items: {
    productId: string | null;
    slug: string;
    name: string;
    qty: number;
    unitPriceCents: number;
    modifiers: { name: string; groupName?: string; priceDeltaCents: number; qty?: number }[];
    combo: { slotName: string; name: string; qty: number }[];
    lineTotalCents: number;
    /** the shopper's note for this line ("sem cebola") */
    note?: string | null;
  }[];
  notes: string | null;
  scheduledFor: string | null;
  /** 0159: the vehicle the delivery needs (its items'); absent/null = the usual one */
  deliveryVehicle?: Vehicle | null;
  subtotalCents: number;
  deliveryFeeCents: number;
  discountCents: number;
  /** the payment method's discount (negative) or surcharge; 0 when none */
  paymentAdjustmentCents?: number;
  coupon: { code: string } | null;
  totalCents: number;
  placedAt: string;
  /** Only stand-alone PDV sales can override the date. */
  saleAt?: string | null;
  updatedAt: string;
  version: number;
  timeline: {
    at: string;
    from: string | null;
    to: OrderState;
    actor: string;
    meta: Record<string, unknown>;
  }[];
}

export interface OrderPayment {
  id: string;
  kind: 'pix' | 'card';
  status:
    | 'creating'
    | 'pending'
    | 'approved'
    | 'rejected'
    | 'cancelled'
    | 'expired'
    | 'refunded'
    | 'partially_refunded'
    | 'charged_back'
    | 'in_mediation';
  amountCents: number;
  refundedCents: number;
  /** Core's figure: amount − refunded − refunds still pending (the refund sheet's cap) */
  refundableCents: number;
  /** set when a person has to look at this payment */
  review?: PaymentReview | null;
  providerFeeCents: number | null;
  netCents: number | null;
  approvedAt: string | null;
  createdAt: string;
  /** a sinal order's part (0128); null = the whole order */
  charge?: 'deposit' | 'balance' | null;
  refunds: {
    amountCents: number;
    status: 'pending' | 'approved' | 'rejected';
    reason: string | null;
    createdAt: string;
  }[];
}

export interface OrderRow {
  id: string;
  number: number;
  state: OrderState;
  name: string;
  phone: string | null;
  totalCents: number;
  placedAt: string;
  mode: OrderMode;
  neighborhood: string | null;
  paymentMethod: OrderPayMethod;
  /** a store's own method: its name on the order */
  paymentLabel?: string | null;
  paymentStatus: string;
  itemCount: number;
  scheduledFor: string | null;
  deliveryVehicle?: Vehicle | null;
}

export interface Board {
  orders: Order[];
  scheduledUpcoming: number;
  acceptTargetMinutes: number;
  now: string;
}

/** the kitchen screen (Cozinha): what's being made now — no prices, first names only */
export interface Kitchen {
  tickets: KitchenTicket[];
  stations: KitchenStation[];
  categories: { id: string; name: string }[];
  stats: KitchenStats;
  prepDefaultMinutes: number;
  acceptTargetMinutes: number;
  now: string;
}
export type KitchenState = 'placed' | 'confirmed' | 'preparing' | 'ready';
export interface KitchenTicket {
  id: string;
  number: number;
  state: KitchenState;
  mode: OrderMode;
  /** dine-in: the table's label */
  table?: string | null;
  /** the customer's first name */
  name: string;
  notes: string | null;
  scheduledFor: string | null;
  placedAt: string;
  acceptedAt: string | null;
  startedAt: string | null;
  readyAt: string | null;
  /** chosen on "aceitar", else the store's usual */
  prepMinutes: number;
  rush: boolean;
  paid: boolean;
  payMethod: OrderPayMethod;
  /** a store's own method: its name on the order */
  payLabel?: string | null;
  version: number;
  items: KitchenItem[];
}
export interface KitchenItem {
  id: string;
  name: string;
  qty: number;
  modifiers: { name: string; groupName?: string; qty: number }[];
  combo: { slotName: string; name: string; qty: number }[];
  /** the shopper's note for this line ("sem cebola") */
  note?: string | null;
  categoryId: string | null;
  stationId: string | null;
  doneAt: string | null;
}
export interface KitchenStation {
  id: string;
  name: string;
  categoryIds: string[];
}
export interface KitchenStats {
  readyToday: number;
  avgMakeSeconds: number | null;
  /** 0..1 */
  onTimeRate: number | null;
  readyLastHour: number;
  /** readies per hour of today, index = hour (store time) */
  hourly: number[];
}

/** 0159: a vehicle an item needs to travel; a car carries what a moto does */
export type Vehicle = 'moto' | 'car';

export interface Product {
  id: string;
  categoryId: string;
  slug: string;
  name: string;
  description: string | null;
  priceCents: number;
  pricePending?: boolean;
  /** "de" price, display-only strike-through; always above priceCents */
  compareAtPriceCents: number | null;
  status: 'active' | 'sold_out' | 'archived';
  /** Core's live status: stock 0 reads sold out; archived stays archived */
  liveStatus: 'active' | 'sold_out' | 'archived';
  kind: 'simple' | 'combo';
  stockQuantity: number | null;
  lowStockThreshold: number | null;
  /** Core's low-stock call, the storefront's own */
  lowStock: boolean;
  requiresPreorder: boolean;
  preorderLeadDays: number;
  /** 0159: sold from stock, by encomenda once it runs out (requiresPreorder off) */
  preorderWhenSoldOut?: boolean;
  deliveryPolicy?: 'store_default' | 'pickup_only' | 'pickup_or_quote';
  /** 0159: travels only by this vehicle; null = any */
  deliveryVehicle?: Vehicle | null;
  sort: number;
  soldOutUntil: string | null;
  availabilitySchedule?: AvailabilitySchedule | null;
  /** false while outside its schedule */
  availableNow?: boolean;
  /** a lower price on some days and hours; it applies only while below priceCents */
  promoSchedule?: PromoSchedule | null;
  /** true while one of the promotion's windows holds */
  promoNow?: boolean;
  tags: string[];
  /** allergens and diets the merchant states (Core's DIETARY_TAGS) */
  dietary?: DietaryTag[];
  imageUrl: string | null;
  dominant: string | null;
  mediaCount: number;
  groupCount: number;
  waiting: number;
  // optional: a cache saved (lib/persist.ts) before Core sent them lacks them; read as null
  /** unit cost; null = not stated */
  costCents?: number | null;
  /** the pricing calculator's saved inputs */
  pricing?: Pricing | null;
  /** Core: real margin at the current price after fee and tax; null without a cost or a price */
  marginBp?: number | null;
  /** Core: the price that reaches pricing.marginBp; null without pricing */
  suggestedPriceCents?: number | null;
  /** Core: the ficha técnica's cost with the dearest mode's packaging; null = no ficha. With one,
   *  the margin counts it plus the calculator's lines ("outros custos") */
  fichaCostCents?: number | null;
}

/** The precificação calculator's inputs. Percentages are basis points (1% = 100). */
export interface Pricing {
  lines: { label: string; cents: number }[];
  /** maquininha / app de entrega */
  feeBp: number;
  taxBp: number;
  /** the margin the merchant wants */
  marginBp: number;
}
/** the percentages the store last saved on any product; null = never saved */
export type PricingDefaults = Pick<Pricing, 'feeBp' | 'taxBp' | 'marginBp'>;

/** why a count moved: the −/+ taps, "chegou mais", "perdi" */
export type StockReason = 'adjust' | 'delivery' | 'loss';

/** An adicional counted by name across the store (every "Bacon extra" draws from one count). */
export interface Addon {
  /** identity: Core's normalized name, sent back as-is */
  key: string;
  name: string;
  tracked: boolean;
  stockQuantity: number | null;
  lowStockThreshold: number | null;
  lowStock: boolean;
  costCents: number | null;
  /** 'sold_out' when counted at 0, or every option with this name is marked esgotado */
  status: 'active' | 'sold_out';
  priceDeltaCents: number;
  /** products that offer it; 0 = counted but no longer offered */
  productCount: number;
  /** up to 5 */
  products: { id: string; name: string }[];
}

export interface StockMovement {
  id: string;
  at: string;
  reason: 'sale' | 'cancel' | 'delivery' | 'count' | 'adjust' | 'loss' | 'start' | 'stop';
  /** signed units */
  delta: number;
  /** the count after it; null on 'stop' */
  after: number | null;
  order: { id: string; number: number } | null;
  /** who in the team; null when the system did it (sales, cancels) */
  by: string | null;
}

export interface StockOverview {
  /** Σ cost × count over counted items with a cost */
  valueCents: number;
  costedItems: number;
  /** counted items without a cost: the value leaves them out */
  uncostedItems: number;
  /** units sold in the last 7 days, by product id and by adicional key */
  sold7d: { products: Record<string, number>; addons: Record<string, number> };
}

export type DietaryTag =
  | 'sem_gluten'
  | 'contem_gluten'
  | 'sem_lactose'
  | 'contem_lactose'
  | 'vegano'
  | 'vegetariano'
  | 'contem_amendoim'
  | 'contem_castanhas'
  | 'contem_ovo'
  | 'contem_frutos_do_mar'
  | 'apimentado';

/** what a bulk change replaced, per product: `revert` with it is the "desfazer" */
export type BulkBefore = { id: string } & Record<string, unknown>;

export interface AvailabilitySchedule {
  /** days: 0 = domingo … 6 = sábado; no from/to = the whole day */
  windows: { days: number[]; from?: string; to?: string }[];
  /** outside the windows: listed as unavailable, or not listed at all */
  outside: 'unavailable' | 'hidden';
}

export interface PromoSchedule {
  priceCents: number;
  /** the same windows as AvailabilitySchedule, in store time */
  windows: AvailabilitySchedule['windows'];
}

export type PricingRule = 'sum' | 'average' | 'most_expensive';

export interface OptionItem {
  id?: string;
  name: string;
  priceDeltaCents: number;
  status: 'active' | 'sold_out';
  /** how many of this one a shopper may take (1..20; 1 = a toggle) */
  maxQty?: number;
  description?: string | null;
  imageUrl?: string | null;
}

export interface OptionGroup {
  id?: string;
  sharedKey?: string;
  sharedRevision?: string | null;
  linkFrom?: string;
  name: string;
  required?: boolean;
  minSelect: number;
  /** counts units: up to the sum of the options' maxQty */
  maxSelect: number;
  pricingRule?: PricingRule;
  options: OptionItem[];
}

export interface KitSlot {
  id?: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  qtyPerItem: number;
  items: { productId: string; name?: string; priceDeltaCents: number; imageUrl?: string | null }[];
}

/** What the shopper sees now: Core's storefront summary of the product, schedules in words. */
export interface StorefrontPreview {
  status: 'active' | 'sold_out' | 'archived';
  basePriceCents: number;
  compareAtPriceCents: number | null;
  fromPriceCents: number | null;
  promoLabel: string | null;
  availabilityLabel: string | null;
  lowStock: boolean;
  /** the availability schedule in words, whether or not it holds now */
  availabilityScheduleLabel: string | null;
  /** the promotion's days and hours in words, whether or not it applies now */
  promoScheduleLabel: string | null;
}

export interface ProductDetail extends Product {
  customization?: ProductCustomization;
  groups: OptionGroup[];
  gallery: { url: string; alt: string | null; width: number | null; height: number | null }[];
  comboSlots: KitSlot[];
  sales30: { qty: number; revenueCents: number };
  storefront: StorefrontPreview;
}

export interface Category {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  sort: number;
  products: Product[];
}

export interface Window_ {
  days: number[];
  open: string;
  close: string;
}
export interface SpecialDay {
  date: string;
  closed: boolean;
  open?: string;
  close?: string;
  label?: string;
  /** last day of a range, inclusive */
  until?: string;
  /** the same days every year */
  yearly?: boolean;
}
export interface Zone {
  id: string;
  name: string;
  kind: 'neighborhood' | 'radius' | 'polygon';
  neighborhoods: string[];
  /** [lat, lng] vertices, ring not closed; only for kind 'polygon' */
  polygon: [number, number][] | null;
  feeCents: number;
  minOrderCents: number;
  etaMin: number;
  etaMax: number;
  active: boolean;
  maxDistanceKm: number | null;
  feePerKmCents: number;
  freeDeliveryOverCents: number | null;
}

export type DemandSpan = '30m' | '1h' | '2h' | 'today' | 'off';

export interface StoreView {
  url: string;
  profile: {
    name: string;
    tagline: string | null;
    description: string | null;
    /** 55 + DDD + number */
    whatsapp: string | null;
    /** the bare handle, no @ */
    instagram: string | null;
    email: string | null;
    city: string | null;
    address: string | null;
    /** 8 digits */
    cep: string | null;
    logoUrl: string | null;
  };
  status: {
    status: StoreStatus;
    resumesAt: string | null;
    /** when the status may flip by the clock (opens, closes, a pause ends) */
    changesAt: string | null;
    override: 'paused' | 'closed' | null;
    pauseMessage: string | null;
    closedMessage: string | null;
    /** a self-serve store waits for its first plan payment; it can't be opened until then */
    billingHold: boolean;
  };
  hours: { timezone: string; windows: Window_[] };
  specialDays: SpecialDay[];
  /** the single dates they cover from today on (ranges and yearly repeats spelled out) */
  specialDaysAhead?: SpecialDay[];
  operations: {
    prepTimeMinutes: number;
    acceptTargetMinutes: number;
    /** delivery's (each area may ask more) */
    minOrderCents: number;
    /** pickup's own (0 = none) */
    pickupMinOrderCents: number;
    pickupEnabled: boolean;
    pickupAddress: string | null;
    pickupInstructions: string | null;
    deliveryEnabled: boolean;
    demand: 'normal' | 'high';
    /** "muitos pedidos agora" ends by itself then */
    demandUntil: string | null;
  };
  location: { latitude: number; longitude: number } | null;
  /** ADR 0024: an address with a pin is priced by road distance from `location` */
  distancePricing: {
    enabled: boolean;
    baseFeeCents: number;
    feePerKmCents: number;
    minFeeCents: number;
    maxKm: number;
    freeOverCents: number | null;
  };
  /** the store's own payment methods, for the lists that name them (Encomendas) */
  customPaymentMethods?: { id: OwnMethodId; label: string }[];
  preorder: {
    paymentMethods: MethodId[];
    maxDays: number;
    /** while closed, a cart made only of encomendas still goes through */
    whileClosed: boolean;
    /** Festa calculada (0126): encomendas a day, per weekday (Sunday first) and per date; null =
     *  no ceiling */
    capacity: EncomendaCapacity | null;
    /** the D−1 message from the store's WhatsApp */
    reminder: boolean;
    /** 0159: dates the shopper's calendar leaves out, from today on (YYYY-MM-DD) */
    blockedDates?: string[];
  };
  /** 0159: the extra a delivery pays for the vehicle its items need; a missing one = none */
  vehicleFees?: Partial<Record<Vehicle, number>>;
  /** Festa calculada F2 (0128): the sinal by Pix that locks a party's date (bps 0 = off), and an
   *  encomenda's from minCents; policy = the store's own cancellation words. Owner-only. */
  sinal: { bps: number; minCents: number | null; policy: string | null };
  zones: Zone[];
}

/** An order's sinal (0128): two parts, each paid on its own; status reads paid once both are */
export interface OrderSinal {
  depositCents: number;
  balanceCents: number;
  depositPaidAt: string | null;
  depositVia: 'online' | 'manual' | 'pdv' | null;
  balancePaidAt: string | null;
  balanceVia: 'online' | 'manual' | 'pdv' | null;
  policy: string | null;
}

export interface Home {
  greetingName: string;
  timezone: string;
  status: {
    status: StoreStatus;
    resumesAt: string | null;
    /** when the status may flip by the clock (opens, closes, a pause ends) */
    changesAt: string | null;
    override: string | null;
  };
  /** "muitos pedidos agora", and when it ends by itself */
  demand: { level: 'normal' | 'high'; until: string | null };
  hours: { timezone: string; windows: Window_[] };
  specialDays: SpecialDay[];
  today: {
    salesCents: number;
    orders: number;
    avgTicketCents: number;
    lastWeekSalesCents: number;
    lastWeekOrders: number;
  };
  spark: { date: string; salesCents: number }[];
  waiting: { n: number; late: number; oldest: string | null };
  inProgress: number;
  attention: {
    /** orders_waiting | closed_with_orders | pix_to_confirm | low_stock | waitlist |
     *  waitlist_open | alerts_failing | mp_expiring | mp_disconnected | mp_restricted | billing_pending |
     *  billing_past_due | invoice_open | trial_ending | incident */
    kind: string;
    count: number;
    title: string;
    detail?: string;
    href: string;
    productId?: string;
  }[];
  checklist: ChecklistItem[];
  /** where the store's setup stands (the onboarding at /bem-vindo) */
  onboarding: {
    finished: boolean;
    dismissed: boolean;
    from: 'signup' | null;
    step: string | null;
    /** staff reset the store then: devices forget their saved place in the wizard */
    resetAt: string | null;
  };
  totalOrders: number;
  feed: {
    at: string;
    to: OrderState;
    from: OrderState | null;
    actor: string;
    orderId: string;
    number: number;
    name: string;
    totalCents: number;
  }[];
  live: { visitors: number; carts: number };
  best: { productId: string | null; name: string; qty: number; imageUrl: string | null }[];
  busiest: { hour: number; orders: number } | null;
}

export interface Customer {
  phone: string;
  name: string;
  orders: number;
  spentCents: number;
  firstAt: string;
  /** null for an imported contact who hasn't ordered here yet */
  lastAt: string | null;
  /** came from a list the store imported (Clientes › Importar) */
  imported?: boolean;
  /** list rows: the store's tags on this customer */
  tags?: string[];
}

/** what the store wrote down about a customer; autosaved from the customer page */
export interface CustomerNotes {
  note: string;
  tags: string[];
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface CustomerDetail {
  customer: Customer & { cancelled: number; avgTicketCents: number };
  notes: CustomerNotes;
  /** the store's tags, most used first: suggestions */
  knownTags: string[];
  orders: OrderRow[];
  favorites: { name: string; qty: number }[];
  loyalty: {
    enabled: boolean;
    stampsRequired: number;
    stamps: number;
    rewardLabel: string;
    rewards: { code: string; label: string; expiresAt: string | null }[];
  };
  lastAddress: { address: string | null; neighborhood: string | null } | null;
}

export interface Coupon {
  id: string;
  code: string;
  kind: 'percent' | 'fixed' | 'free_delivery';
  value: number;
  /** the merchant's own words; null = none */
  label: string | null;
  /** what the shopper reads (Core's label rule) */
  displayLabel: string;
  minSubtotalCents: number;
  maxDiscountCents: number | null;
  startsAt: string | null;
  endsAt: string | null;
  maxRedemptions: number | null;
  perPhoneLimit: number | null;
  firstOrderOnly: boolean;
  active: boolean;
  source: string;
  createdAt: string;
  redemptions: number;
  revenueCents: number;
  discountCents: number;
}

export interface LoyaltyProgram {
  stampsRequired: number;
  minOrderCents: number;
  reward: {
    kind: 'percent' | 'fixed' | 'free_delivery';
    value: number;
    /** only words the merchant typed; Core names the reward otherwise */
    label?: string | null;
  };
  rewardValidDays: number;
}
/** as Core serves it: `displayLabel` is what the shopper reads */
export interface LoyaltyProgramView extends LoyaltyProgram {
  reward: LoyaltyProgram['reward'] & { label: string | null; displayLabel: string };
}

export interface Marketing {
  coupons: Coupon[];
  loyalty: { program: LoyaltyProgramView | null; issued: number; redeemed: number };
  waitlist: {
    productId: string;
    name: string;
    status: string;
    stockQuantity: number | null;
    imageUrl: string | null;
    waiting: number;
    contacts: { contact: string; since: string }[];
  }[];
  announcement: { title: string; body?: string } | null;
}

export interface Kpis {
  revenueCents: number;
  orders: number;
  avgTicketCents: number;
  customers: number;
  newCustomers: number;
  cancelled: number;
  deliveryShare: number;
}

export type InsumoUnit = 'g' | 'ml' | 'un';

/** An insumo (bought) or a preparo (made here). Quantities are thousandths of the unit. */
export interface Insumo {
  id: string;
  kind: 'insumo' | 'preparo';
  name: string;
  unit: InsumoUnit;
  /** null = not counted; may be below zero (sales never stop for an insumo) */
  stockMilli: number | null;
  lowMilli: number | null;
  /** the ideal level the shopping list buys back up to */
  parMilli: number | null;
  /** how it's bought: a "caixa" of 24 un */
  packMilli: number | null;
  packName: string | null;
  /** what 1000 units cost (a kg, a litre, a thousand un); a preparo's comes from its ficha */
  costPerKCents: number | null;
  /** insumos without a cost that a preparo's ficha reaches */
  missingCost: string[];
  yieldMilli: number | null;
  lines: { ingredientId: string; qtyMilli: number; costCents: number }[];
  low: boolean;
  uses: number;
  sold7dMilli: number;
  valueCents: number | null;
  buyMilli: number | null;
  buyPacks: number | null;
}

export interface FichaLine {
  ingredientId: string;
  name: string;
  unit: InsumoUnit;
  kind: 'insumo' | 'preparo';
  qtyMilli: number;
  /** null = every order */
  mode: OrderMode | null;
  costCents: number;
}

/** What a ficha line is sent as */
export type FichaLineIn = { ingredientId: string; qtyMilli: number; mode?: OrderMode | null };

export interface ProductFicha {
  kind: string;
  lines: FichaLine[];
  cost: { baseCents: number; byMode: Record<OrderMode, number>; maxCents: number } | null;
  options: {
    id: string;
    groupId: string;
    groupName: string;
    name: string;
    priceDeltaCents: number;
    lines: FichaLine[];
    costCents: number | null;
    /** options across the store with this name, this one included */
    sameName: number;
  }[];
  missingCost: string[];
  perOrderCents: Record<OrderMode, number>;
}

export interface InsumosList {
  insumos: Insumo[];
  perOrder: FichaLine[];
  perOrderCents: Record<OrderMode, number>;
  valueCents: number;
}

/** one line of a nota, receipt or price list, as Core read it from a photo or print */
export interface InsumoPhotoRow {
  printed: string | null;
  name: string;
  unit: InsumoUnit;
  /** bought, in thousandths of `unit`; null on a price list */
  qtyMilli: number | null;
  costCents: number | null;
  /** a price list's price and the amount it is for */
  price: { cents: number; milli: number } | null;
  costPerKCents: number | null;
  packMilli: number | null;
  packName: string | null;
  /** the store's insumo with this name */
  matchId: string | null;
}

/** a reviewed line: an insumo (id) or a new one (name), bought or priced */
export interface InsumoImportItem {
  id?: string;
  name?: string;
  unit: InsumoUnit;
  qtyMilli?: number;
  costCents?: number;
  cost?: { cents: number; milli: number };
  packMilli?: number | null;
  packName?: string | null;
}

export interface InsumoMovement {
  id: string;
  at: string;
  reason:
    | 'sale'
    | 'cancel'
    | 'purchase'
    | 'count'
    | 'adjust'
    | 'loss'
    | 'made'
    | 'used'
    | 'start'
    | 'stop';
  deltaMilli: number;
  afterMilli: number | null;
  /** a purchase: what was paid; otherwise its value at the average cost */
  costCents: number | null;
  order: { id: string; number: number } | null;
  by: string | null;
  note: string | null;
}

export interface CmvTotals {
  salesCents: number;
  costedSalesCents: number;
  itemsCostCents: number;
  packagingCents: number;
  costCents: number;
  orders: number;
  /** sales with a known cost, less what they cost */
  grossCents: number;
  /** the cost over what the items with a known cost sold for */
  cmvBp: number | null;
  grossBp: number | null;
  /** share of sales with a known cost */
  coverageBp: number | null;
}

export interface CmvReport {
  range: Reports['range'];
  current: CmvTotals;
  previous: CmvTotals;
  products: {
    key: string;
    name: string;
    qty: number;
    salesCents: number;
    /** what its lines with a known cost sold for: the margin is over these */
    costedSalesCents: number;
    costCents: number | null;
    marginBp: number | null;
  }[];
  purchasesCents: number;
  lossesCents: number;
}

export interface Reports {
  /** a preset's days are resolved by Core, in the store's calendar */
  range: {
    period: string;
    from: string;
    to: string;
    days: number;
    prevFrom: string;
    prevTo: string;
  };
  current: Kpis;
  previous: Kpis;
  series: { date: string; revenueCents: number; orders: number }[];
  hours: { dow: number; hour: number; orders: number }[];
  products: {
    key: string;
    name: string;
    qty: number;
    revenueCents: number;
    imageUrl: string | null;
  }[];
  funnel: {
    visits: number;
    pageviews: number;
    uniqueVisitors: number;
    returningVisitors: number;
    unlinkedViews: number;
    productViews: number;
    carts: number;
    checkouts: number;
    orders: number;
    /** sessions that reached each step of the checkout */
    checkoutSteps?: {
      dados: number;
      entrega: number;
      pagamento: number;
      submitted: number;
    };
  };
  zones: {
    name: string;
    orders: number;
    revenueCents: number;
    feesCents: number;
    /** distinct carts that asked for delivery here */
    quotes: number;
    /** orders ÷ quotes; null when nobody asked */
    conversion: number | null;
  }[];
  /** places people asked for that no zone covers (top 10) */
  outOfZone: { neighborhood: string; quotes: number }[];
  payments: {
    method: OrderPayMethod;
    label?: string | null;
    orders: number;
    revenueCents: number;
  }[];
  coupons: { code: string; orders: number; discountCents: number; revenueCents: number }[];
  repeat: { customers: number; returning: number };
}

export interface Member {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  /** typed on the invite, waiting for its link to be opened (only then a way to sign in) */
  pendingEmail?: string | null;
  role: Role;
  status: 'active' | 'revoked';
  createdAt: string;
  lastSeenAt: string | null;
  inviteSentAt: string | null;
  inviteChannels: string[];
  inviteError: string | null;
  /** every new order also reaches this person's WhatsApp (their pref; the owner can set it) */
  whatsappOrders?: boolean;
}

export type InviteResult = {
  whatsapp: 'sent' | 'failed' | 'skipped';
  email: 'sent' | 'failed' | 'skipped';
};

export interface ActivityEntry {
  id: number;
  actor: string;
  action: string;
  entity: string;
  entityId: string | null;
  summary: string;
  at: string;
  /** Core's readable diff: ≤ 6 fields, `hidden` when the values aren't shown */
  changes: { label: string; from: string | null; to: string | null; hidden?: true }[];
  more: number;
}

/** Order steps the store's WhatsApp can tell shoppers about (ADR 0026). */
export type WaEvent =
  | 'placed'
  | 'paid'
  | 'confirmed'
  | 'delayed'
  | 'preparing'
  | 'ready'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled'
  | 'refunded';

export type PrinterKind = 'spooler' | 'tcp' | 'serial' | 'usb' | 'bluetooth';
export type CodePage = 'cp850' | 'cp860' | 'ascii';
export interface Printer {
  id: string;
  deviceId: string;
  kind: PrinterKind;
  /** the merchant's label, else what the app calls it */
  name: string;
  reportedName: string;
  label: string | null;
  address: string;
  source: 'agent' | 'manual';
  /** the app saw it in its last search */
  present: boolean;
  auto: boolean;
  paper: 58 | 80;
  codepage: CodePage;
  copies: number;
  cut: boolean;
  lastOkAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  archivedAt?: string | null;
}
export interface PrintDevice {
  id: string;
  name: string;
  platform: 'windows' | 'android' | 'linux';
  version: string | null;
  online: boolean;
  /** the app picked up its connection after you approved it */
  ready: boolean;
  lastSeenAt: string | null;
  createdAt: string;
  printers: Printer[];
  excludedPrinters?: Printer[];
}
export interface Printers {
  /** the plan has printing (when false, `devices` is empty and the screen shows the lock) */
  included: boolean;
  printOn: 'placed' | 'confirmed';
  devices: PrintDevice[];
  downloads: { windows: string; android: string; linux: string };
}
export interface Pairing {
  code: string;
  platform: PrintDevice['platform'];
  name: string;
  status: 'pending' | 'approved' | 'expired' | 'taken';
  expiresAt: string;
  deviceId: string | null;
}
/** one ticket of an order (GET /orders/:id/prints), newest first */
export interface OrderPrintJob {
  id: string;
  status: 'pending' | 'sent' | 'done' | 'failed' | 'expired';
  trigger: 'placed' | 'confirmed' | 'manual';
  printerId: string;
  printer: string;
  /** the computer or phone that holds the printer */
  device: string;
  deviceOnline: boolean;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}
export type PrinterPatch = Partial<
  Pick<Printer, 'label' | 'auto' | 'paper' | 'codepage' | 'copies' | 'cut'>
>;

export type WaState = 'off' | 'connecting' | 'pairing' | 'open' | 'logged_out' | 'banned' | 'error';

export interface WaMessage {
  id: string;
  kind:
    | 'order'
    | 'opt_out'
    | 'opt_in'
    | 'test'
    | 'agent'
    | 'chat'
    /** "lembrete de sacola", once per bag a shopper asked for at checkout */
    | 'cart_reminder'
    /** "avise-me quando abrir" */
    | 'store_open'
    /** "o pedido de sempre", at most weekly to a shopper who asked */
    | 'usual_reminder';
  /** 'usual' on an opt_in: the ack to a shopper's LEMBRAR; 'plan': a weekly plan's answer or
   *  note. On an order: 'reminder_eve' (Festa) and a plan's 'plan_confirm' / 'plan_cycle' */
  event: WaEvent | 'usual' | 'plan' | 'reminder_eve' | 'plan_confirm' | 'plan_cycle' | null;
  orderId: string | null;
  orderNumber: number | null;
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'expired' | 'skipped';
  /** a code, never copy: not_on_whatsapp, opted_out, disconnected, … */
  error: string | null;
  createdAt: string;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
}

export interface Whatsapp {
  /** the Venduá service that runs the stores' WhatsApp is up */
  available: boolean;
  state: WaState;
  /** a code: pair_requested, pair_expired, reconnecting, gateway_offline, logged_out, … */
  detail: string | null;
  /** the linked account, digits with the country code */
  phone: string | null;
  name: string | null;
  connectedAt: string | null;
  pairCode: string | null;
  pairCodeExpiresAt: string | null;
  pairPhone: string | null;
  disconnecting: boolean;
  /** the store's contact WhatsApp, national digits — the number to suggest */
  suggestedPhone: string | null;
  events: Record<WaEvent, boolean>;
  /** what the shopper reads at each step (a sample order); null = this step says nothing */
  previews: Record<WaEvent, string | null>;
  stats: { sent: number; failed: number; optouts: number };
  /** "Lembrete de sacola": one message per bag, to shoppers who asked for it at checkout */
  cartReminder: {
    on: boolean;
    /** the Vendedor is on and follows up open bags itself: this stays off */
    vendedor: boolean;
    /** what the shopper reads, in the store's words (a sample bag from its menu) */
    preview: string;
    /** reminders queued in the last 7 days, and how many of those bags became orders */
    week: { sent: number; ordered: number };
  };
  /** "O pedido de sempre" (0122): a weekly reminder to shoppers who asked for it */
  usualReminder: {
    on: boolean;
    /** the store's daily ceiling, 1–200 */
    perDay: number;
    /** shoppers who asked (at checkout or with LEMBRAR) */
    asked: number;
    /** sent in the last 7 days, and how many of them ordered within 3 days */
    week: { sent: number; ordered: number };
    preview: string;
  };
  recent: WaMessage[];
}

/** Cardápio › Festa (0126): a party kind and its per-guest rules, as Core keeps them */
export interface PartyProfile {
  id: string;
  name: string;
  description: string | null;
  /** how much a child counts, 0..1 */
  childFactor: number;
  minGuests: number;
  maxGuests: number;
  active: boolean;
  groups: {
    id: string;
    name: string;
    /** pieces per guest */
    perGuest: number;
    maxChoices: number;
    required: boolean;
    /** pieces of the group a day across party orders; null = no ceiling */
    dailyCapUnits: number | null;
    products: {
      productId: string;
      name: string;
      slug: string;
      unitsPerSale: number;
      /** asks for a required option or a kit: the calculator can't add it */
      needsChoices?: boolean;
    }[];
  }[];
}

export interface PartyView {
  profiles: PartyProfile[];
  /** products that ask for a choice: the picker leaves them out */
  needsChoices: string[];
}

export interface PartyProfileIn {
  name: string;
  description: string | null;
  childFactor: number;
  minGuests: number;
  maxGuests: number;
  active: boolean;
  groups: {
    id: string | null;
    name: string;
    perGuest: number;
    maxChoices: number;
    required: boolean;
    dailyCapUnits: number | null;
    products: { productId: string; unitsPerSale: number }[];
  }[];
}

/** Cardápio › Planos (0127): a weekly basket, as Core keeps it */
export interface ShopperPlanIn {
  name: string;
  description: string | null;
  /** 0 = Sunday; null = the weekday of the shopper's first date */
  weekday: number | null;
  /** the week's order is placed this many days before its date */
  leadDays: number;
  items: { productId: string; qty: number }[];
  active: boolean;
}

export interface ShopperPlan extends ShopperPlanIn {
  id: string;
  /** active and waiting for ASSINAR */
  subscribers: number;
}

export type PlanSubscriptionState = 'pending' | 'active' | 'paused' | 'cancelled';

export interface PlanSubscription {
  id: string;
  planId: string;
  name: string;
  phone: string;
  state: PlanSubscriptionState;
  mode: 'pickup' | 'delivery';
  method: PayMethod;
  weekday: number;
  nextOn: string | null;
  /** the last week's error code ('missed', 'opted_out', a checkout code) */
  lastError: string | null;
  createdAt: string;
  /** weeks placed so far */
  weeks: number;
  /** the latest week placed: its Pix paid yet? */
  lastOrder: {
    id: string;
    number: number;
    day: string;
    totalCents: number;
    state: OrderState;
    paid: boolean;
  } | null;
}

export interface PlansView {
  /** the store's WhatsApp is on: without it no plan reaches the shopper */
  offered: boolean;
  /** why no plan reaches the shopper: no WhatsApp, or no way to take a Pix (own key or Mercado Pago) */
  blocked: 'whatsapp' | 'pix' | null;
  plans: ShopperPlan[];
  subscriptions: PlanSubscription[];
  needsChoices: string[];
}

export interface EncomendaCapacity {
  days?: (number | null)[];
  dates?: Record<string, number | null>;
}

export type FreioLevel = 'normal' | 'busy' | 'full' | 'pickup_only';
export type FreioMode = 'off' | 'suggest' | 'auto';

/** Loja › Freio automático (0125): the kitchen now, the brake and its settings */
export interface Freio {
  settings: {
    mode: FreioMode;
    capacity: number;
    bufferMinutes: number;
    maxPromiseMinutes: number;
    lateMode: FreioMode;
    apologyKind: 'free_delivery' | 'fixed';
    apologyValueCents: number;
    apologyBudgetCents: number;
  };
  now: {
    /** orders in the kitchen's queue */
    queue: number;
    backlogMinutes: number;
    pickupMinutes: number;
    level: FreioLevel;
    deliveryPausedUntil: string | null;
    deliveryEnabled: boolean;
    suggestion: { level: FreioLevel; pausedUntil: string | null } | null;
  };
  /** Automático opens once the board is used: 80% of last week's orders marked ready */
  auto: { unlocked: boolean; readyRate: number; orders: number };
  apology: { spentCents: number; leftCents: number };
  late: {
    orderId: string;
    number: number;
    predictedMinutes: number;
    mode: 'suggest' | 'auto';
    state: string;
    createdAt: string;
  }[];
}

export type FreioPatch = Partial<Freio['settings']>;

export interface HomeSavings {
  /** what the owner said their delivery app charges, 1–50; 0 = no app; null = not told */
  feePercent: number | null;
  /** this calendar month in the store's timezone; PDV sales don't count */
  month: { orders: number; salesCents: number; feeCents: number };
  all: { orders: number; feeCents: number };
  /** the first own-site order, YYYY-MM-DD */
  since: string | null;
}

/** Marketing › Status do dia (0124): Core prepares, the owner posts from the phone. */
export interface StatusDoDia {
  plan: {
    enabled: boolean;
    /** HH:MM, the store's time */
    postAt: string;
    /** 0 = Sunday */
    days: number[];
    mode: 'auto' | 'pinned';
    picks: string[];
    caption: string | null;
  };
  store: { name: string; url: string };
  today: {
    id: string;
    day: string;
    state: StatusPostState;
    /** the text to paste, the post's link at the end */
    caption: string;
    ref: string;
    orders: number;
    revenueCents: number;
    products: {
      id: string;
      name: string;
      /** Core's words for the price ("R$ 12,90"); the image prints them as they are */
      priceLabel: string;
      compareAtLabel: string | null;
      imageUrl: string | null;
      /** sold out or outside its hours since the post was prepared */
      available: boolean;
      url: string;
    }[];
  } | null;
  recent: {
    id: string;
    day: string;
    state: StatusPostState;
    orders: number;
    revenueCents: number;
  }[];
}
export type StatusPostState = 'ready' | 'shared' | 'skipped';

export type HandoverMode = 'delivery' | 'pickup';

export interface Payments {
  methods: MethodId[];
  /** methods the store takes, but not for that mode */
  methodsOff: Record<HandoverMode, MethodId[]>;
  /** the store's own methods, on or off (on = in `methods`) */
  custom: OwnPayMethod[];
  customBounds: { max: number; labelMax: number; instructionsMax: number };
  /** which modes are on (Loja › Entrega e retirada) */
  modes: Record<HandoverMode, boolean>;
  /** each mode must keep one of these (Loja › Encomendas), and Pix while a sinal is on */
  encomendas: { methods: MethodId[]; sinal: boolean };
  adjustments: PaymentAdjustments;
  cardMaxInstallments: number;
  cardInstallmentBounds: { max: number };
  pix: { key: string; keyType: string; beneficiary: string; city: string; sample: string } | null;
  mercadoPago: {
    /** the install has Mercado Pago credentials */
    available: boolean;
    status: MpStatus;
    accountId: string | null;
    liveMode: boolean | null;
    connectedAt: string | null;
    expiresAt: string | null;
    lastError: string | null;
  };
  /** what PATCH accepts, either sign */
  adjustmentBounds: { maxPercentBps: number; maxFixedCents: number };
  last30: {
    method: MethodId;
    label: string | null;
    status: string;
    orders: number;
    cents: number;
  }[];
  last30TotalCents: number;
  last30Orders: number;
  /** per method, most money first */
  last30ByMethod: { method: MethodId; label: string | null; cents: number; orders: number }[];
  awaitingPix: {
    id: string;
    number: number;
    name: string;
    totalCents: number;
    placedAt: string;
    /** a sinal order: the part this Pix pays, and its amount */
    part: 'deposit' | 'balance' | null;
    dueCents: number;
  }[];
  month: StatementTotals & { month: string };
  /** money Core couldn't verify or settle by itself — a person looks at each (newest 50) */
  review: {
    paymentId: string;
    orderId: string;
    orderNumber: number;
    reason: PaymentReview;
    status: OrderPayment['status'];
    amountCents: number;
    at: string;
  }[];
}

/** unverified (no usable token to confirm it) · amount_mismatch (paid ≠ order) ·
 *  paid_twice (a second payment landed on a paid order) ·
 *  refund_duplicate / refund_amount_mismatch / refund_failed (a refund MP didn't settle as asked) */
export type PaymentReview =
  | 'unverified'
  | 'amount_mismatch'
  | 'paid_twice'
  | 'refund_duplicate'
  | 'refund_amount_mismatch'
  | 'refund_failed';

export interface StatementTotals {
  grossCents: number;
  providerFeeCents: number;
  applicationFeeCents: number;
  netCents: number;
  refundedCents: number;
  count: number;
}

export interface Statement {
  month: string;
  /** netCents is what MP reports before any refund; refunds are their own line */
  netBasis?: 'before_refunds';
  totals: StatementTotals;
  payments: {
    id: string;
    orderId: string;
    orderNumber: number;
    kind: 'pix' | 'card';
    status: OrderPayment['status'];
    amountCents: number;
    providerFeeCents: number | null;
    netCents: number | null;
    refundedCents: number;
    approvedAt: string | null;
    createdAt: string;
  }[];
}

export interface Alerts {
  devices: {
    id: string;
    userId: string;
    userName: string;
    device: string;
    createdAt: string;
    lastOkAt: string | null;
    lastError: string | null;
    lastResult: 'ok' | 'error' | 'gone' | null;
    lastAt: string | null;
  }[];
  recent: {
    event: string;
    ref: string | null;
    channel: 'push' | 'whatsapp';
    result: 'ok' | 'error' | 'gone';
    detail: string | null;
    at: string;
    userName: string | null;
  }[];
  /** the platform's WhatsApp is set up, so missed alerts fall back to it */
  whatsappFallback: boolean;
}

export interface Incident {
  id: string;
  title: string;
  body: string | null;
  severity: 'info' | 'degraded' | 'outage';
  startedAt: string;
  resolvedAt: string | null;
}

export type SubscriptionStatus = 'pending' | 'trialing' | 'active' | 'past_due' | 'cancelled';
export type InvoiceStatus = 'open' | 'paid' | 'failed' | 'void';
/** a custom domain's state (ADR 0038); `removing` never reaches the admin */
export type CustomDomainStatus =
  'ordering' | 'pending_dns' | 'dns_ok' | 'active' | 'repairing' | 'lapsed' | 'failed';
/** an address of the store: the platform one is always `active` */
export type DomainStatus = CustomDomainStatus;

export type DnsRecordType = 'A' | 'AAAA' | 'CNAME' | 'MX' | 'TXT';
/** an owner record in a zone Venduá hosts. name: '@' or relative ('mail', '_dmarc');
 *  '@' and 'www' A/AAAA/CNAME are Venduá's and refused */
/** a record found on the domain's DNS that a zone Venduá hosts can't hold: it stops working
 *  once the nameservers move */
export interface SkippedDnsRecord {
  type: string;
  name: string;
  value: string;
}
export interface DnsRecord {
  type: DnsRecordType;
  name: string;
  value: string;
  priority?: number;
}

export interface HolderAddress {
  street: string;
  number: string;
  complement?: string;
  district: string;
  city: string;
  /** UF */
  state: string;
  /** 8 digits */
  postalCode: string;
}

export type DomainOrderStatus =
  'awaiting_payment' | 'queued' | 'pending' | 'registered' | 'conflict' | 'failed' | 'cancelled';

export interface DomainOrderInput {
  /** label.com.br */
  host: string;
  holder: {
    document: string;
    name: string;
    email: string;
    phone: string;
    address: HolderAddress;
  };
  authorize: true;
}

export interface ChecklistItem {
  /** profile | hours | delivery | pix | menu | first_order */
  id: string;
  label: string;
  done: boolean;
  href: string;
}

/** The store's setup, kept by Core so it resumes on any device (GET/PATCH /onboarding). */
export interface Onboarding {
  /** what the store sells: one of Core's segment ids (features/onboarding/segments.ts) */
  segment: string | null;
  /** 'signup': born in /comecar — the onboarding doesn't ask again what signup knew */
  from: 'signup' | null;
  step: string | null;
  skipped: string[];
  finishedAt: string | null;
  dismissedAt: string | null;
  /** staff reset the store then (CRM): devices forget their saved place in the wizard */
  resetAt: string | null;
  checklist: ChecklistItem[];
}

export interface Invoice {
  id: string;
  number: number;
  /** 'upgrade': the difference to change plan mid-period; the plan changes once it's paid.
   *  'ai_pack': a one-off pack of the Vendedor's conversations */
  kind: 'period' | 'upgrade' | 'ai_pack';
  planName: string;
  aiPackName: string | null;
  /** a paid pack's conversations went in; false = paid after the plan lost Duá, refunded */
  aiCredited: boolean | null;
  amountCents: number;
  /** a signup coupon's discount, already off amountCents (ADR 0042) */
  discountCents: number;
  periodStart: string;
  periodEnd: string;
  method: 'card' | 'pix';
  status: InvoiceStatus;
  dueAt: string;
  paidAt: string | null;
  pix: { copyPaste: string; expiresAt: string | null } | null;
}

/** what a signup coupon gives (ADR 0042); `label` is Core's own words for it */
export interface SignupCoupon {
  code: string;
  freeDays: number;
  /** percent: 1–99; amount: cents off each discounted month */
  discount: { kind: 'percent' | 'amount'; value: number; months: number } | null;
  label: string;
}

export interface Account {
  plan: Plan & { since: string };
  plans: Plan[];
  subscription: {
    status: SubscriptionStatus;
    method: 'card' | 'pix';
    planId: string;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
    pendingPlan: { id: string; name: string } | null;
    /** an upgrade waiting for its invoice (amount from Core) */
    pendingUpgrade: {
      planId: string;
      planName: string;
      amountCents: number;
      until: string;
      invoice: Invoice;
    } | null;
    /** card: where the owner authorizes the recurring charge (while pending) */
    checkoutUrl: string | null;
    payerEmail: string | null;
    /** the plan payer's CPF (11 digits) or CNPJ (14) */
    payerDocument: string | null;
    /** the free trial's end (the first charge); kept after it converts */
    trialEndsAt: string | null;
  } | null;
  /** the coupon the store signed up with (ADR 0042) */
  coupon: (SignupCoupon & { discountMonthsLeft: number }) | null;
  /** publicKey: MercadoPago.js's key (MP_PUBLIC_KEY), null off Mercado Pago */
  billing: { available: boolean; publicKey: string | null };
  /** Duá's conversations: this month's (or the trial's) allowance, plus packs bought */
  ai: {
    included: boolean;
    period: 'month' | 'trial' | null;
    limit: number;
    used: number;
    /** bought in packs and left over: each pack lasts 30 days from its payment */
    packRemaining: number;
    /** when the first of those packs lapses */
    packExpiresAt: string | null;
    remaining: number;
    resetsAt: string | null;
  };
  aiPacks: AiPack[];
  invoices: Invoice[];
  address: string;
  domains: {
    host: string;
    kind: 'store' | 'custom';
    status: CustomDomainStatus;
    primary: boolean;
  }[];
  customDomain: {
    id: string;
    host: string;
    status: CustomDomainStatus;
    source: 'connected' | 'included';
    method: 'cname' | 'ns';
    /** the www./root counterpart, served too (redirects to host) */
    aliasHost: string | null;
    /** method cname: the CNAME target (or A records at `domainOptions.edgeIpv4`) */
    cnameTarget: string;
    txtName: string;
    txtValue: string;
    /** method ns: the pair to set at the registry, [] until the zone exists */
    nameServers: string[];
    /** method ns: the owner's records copied into the zone */
    records: DnsRecord[];
    /** method ns: the owner confirmed the list (the zone is then created) */
    recordsConfirmed: boolean;
    /** method ns: a DS record at registro.br blocks the delegation */
    dnssecSigned: boolean;
    /** registry expiry when known */
    expiresAt: string | null;
    lastCheckedAt: string | null;
    lastError: string | null;
  } | null;
  /** the latest register order: open, or finished in the last 30 days */
  domainOrder: {
    id: string;
    host: string;
    status: DomainOrderStatus;
    /** document masked: '12.345.678/0001-**' */
    holder: { kind: 'cnpj' | 'cpf'; document: string; name: string };
    createdAt: string;
    placedAt: string | null;
    conflictSince: string | null;
    /** human pt-BR */
    lastError: string | null;
    /** the provider owners pick in registro.br's "Alterar provedor" */
    providerName: string | null;
  } | null;
  domainOptions: {
    /** owners can point their nameservers at Venduá */
    delegation: boolean;
    /** a .com.br can be registered with the plan */
    purchase: boolean;
    edgeIpv4: string | null;
  };
  siteRequest: SiteRequest | null;
}

/** The brief Duá writes with the owner and the owner approves on his card (Core's spec.ts). */
export interface DesignSpec {
  version: 1;
  /** one or two sentences: what the site should feel like */
  summary: string;
  brand: {
    personality: string[];
    palette: { primary: string | null; accents: string[]; notes: string | null };
    typography: string;
    references: { url: string; note: string }[];
  };
  experience: {
    mustHave: string[];
    differentials: string[];
    motion: 'none' | 'subtle' | 'expressive';
    avoid: string[];
  };
  copy: { tone: string; language: 'pt-BR' };
}

/** The site sob medida (Pangolim): the owner's request and, while it's built, where it stands. */
export interface SiteRequest {
  id: string;
  status: 'requested' | 'in_progress' | 'delivered' | 'cancelled';
  brief: string | null;
  createdAt: string;
  updatedAt: string;
  /** the brief the owner approved on Duá's card (the adjusted one after the revision) */
  spec: DesignSpec | null;
  /** while building: ready by then (24 h from the approval) */
  dueAt: string | null;
  deliveredAt: string | null;
  revisionsUsed: 0 | 1;
  revisionsIncluded: 1;
  building: {
    kind: 'generate' | 'revision';
    stage: 'fila' | 'construindo' | 'revisao' | 'publicando';
  } | null;
}

export interface AiPack {
  id: string;
  name: string;
  priceCents: number;
  conversations: number;
}

export type SignInResult =
  | { signedIn: true; store: StoreRef }
  | { signedIn: false; pickerToken: string; stores: StoreRef[] };

export type PayNext =
  | { kind: 'card'; url: string }
  | { kind: 'pix'; invoiceId: string }
  /** signed up with an access code: the team confirms this invoice by hand */
  | { kind: 'manual'; invoiceId: string }
  /** a free trial: the store is open and nothing is charged until `endsAt` */
  | { kind: 'trial'; endsAt: string };

export type { PageTemplate };
export type TemplateSection = SectionInstance;
export type StoreTokens = StorefrontTokens;
export interface Appearance {
  url: string;
  previewUrl: string;
  pages: {
    page: string;
    label: string;
    version: number;
    template: PageTemplate;
    source: string;
    updatedAt: string;
  }[];
  tokens: { version: number; tokens: StoreTokens } | null;
  publish: { state: 'publishing' | 'live'; since: string | null; lastBuildAt: string | null };
  sections: Record<string, unknown>;
  /** the store has a site sob medida: which one it shows (null = no choice to make) */
  site: { mode: SiteMode } | null;
}

export type SiteMode = 'custom' | 'template';

export interface SearchResult {
  orders: {
    id: string;
    number: number;
    state: OrderState;
    name: string;
    totalCents: number;
    placedAt: string;
  }[];
  products: {
    id: string;
    name: string;
    status: string;
    priceCents: number;
    /** null = not tracked; 0 reads sold out whatever the status says (absent in an older cache) */
    stockQuantity?: number | null;
    imageUrl: string | null;
  }[];
  customers: { phone: string; name: string; orders: number }[];
}

// ── endpoints ───────────────────────────────────────────────────────────────

// ── menu import ("cole o link do seu cardápio") ─────────────────────────────

export type ImportSection = 'profile' | 'hours' | 'delivery' | 'payments';
export type ImportStatus = 'reading' | 'ready' | 'failed' | 'applying' | 'applied' | 'expired';
export interface ImportLost {
  scope: 'store' | 'category' | 'product';
  subject?: string;
  code: string;
  detail?: string;
}
export interface ImportPreviewProduct {
  name: string;
  description: string | null;
  priceCents: number;
  compareAtPriceCents: number | null;
  /** archived = comes over hidden, for the merchant to check */
  status: 'active' | 'sold_out' | 'archived';
  stockQuantity: number | null;
  tags: string[];
  /** the old platform's thumbnail; re-hosted on apply */
  image: string | null;
  photos: number;
  optionGroups: { name: string; min: number; max: number; options: number }[];
  scheduled: boolean;
}
export interface MenuImport {
  id: string;
  /** null until a custom domain's platform is found */
  platform: string | null;
  sourceUrl: string;
  status: ImportStatus;
  errorCode: 'NOT_FOUND' | 'BLOCKED' | 'UNREADABLE' | 'TOO_LARGE' | 'TIMEOUT' | null;
  createdAt: string;
  readAt: string | null;
  appliedAt: string | null;
  counts: {
    categories: number;
    products: number;
    hidden: number;
    photos: number;
    optionGroups: number;
    hours: number;
    zones: number;
    paymentMethods: number;
    pix: boolean;
    logo: boolean;
    cover: boolean;
    lost: number;
  } | null;
  preview: {
    store: {
      name?: string;
      tagline?: string;
      announcement?: { title: string; body?: string };
      whatsapp?: string;
      instagram?: string;
      address?: string;
      city?: string;
      logoUrl?: string;
      coverUrl?: string;
      brandColor?: string;
    };
    hours: { days: number[]; open: string; close: string }[];
    operations: {
      minOrderCents?: number;
      prepTimeMinutes?: number;
      pickup?: boolean;
      delivery?: boolean;
    };
    zones: {
      name: string;
      kind: 'neighborhood' | 'radius' | 'polygon';
      feeCents: number;
      neighborhoods: number;
      maxDistanceKm: number | null;
    }[];
    payments: {
      methods: PayMethod[];
      adjustments: PaymentAdjustments;
      pix: { type: string; key: string; beneficiary: string; city: string | null } | null;
    } | null;
    categories: { name: string; description: string | null; products: ImportPreviewProduct[] }[];
  } | null;
  lost: ImportLost[];
  mode: 'add' | 'replace' | null;
  sections: ImportSection[] | null;
  result: {
    categories: { created: number; reused: number };
    products: number;
    hidden: number;
    archived: number;
    images: number;
    sections: ImportSection[];
  } | null;
  images: { total: number; done: number; failed: number; finished: boolean };
}

// ── Vendedor (ADR 0031; Core: src/vendedor/views.ts, results.ts, settings.ts, pack.ts, gaps.ts,
// cards.ts and the inline shapes of src/admin/routes-vendedor.ts) ─────────────────────────────

export type VendedorPresence =
  | 'off'
  /** "pausar 1 h / até amanhã": `agent.pausedUntil` says until when */
  | 'paused'
  | 'answering'
  | 'rehearsal'
  | 'covering'
  | 'disconnected'
  | 'budget'
  | 'trouble';
export type Coverage = 'rehearsal' | 'when_slow' | 'after_hours' | 'always';
export type AgentTone = 'relaxed' | 'balanced' | 'formal';
export type IncentiveReason = 'recovery' | 'first_order' | 'hesitation';
/** whose WhatsApp messages Duá answers: the store's number is often the owner's own */
export type AnswerWho = 'known_and_new' | 'known_only' | 'everyone';

export interface StoreAgentSettings {
  name: string;
  disclose: boolean;
  tone: AgentTone;
  voice: string;
  coverage: Coverage;
  slowAfterMin: 1 | 2 | 5;
  capabilities: { closeOrder: boolean; sendPix: boolean; suggest: boolean; coupons: boolean };
  pinnedPairings: { whenCategoryId: string; suggestProductId: string }[];
  handoff: {
    complaint: boolean;
    allergy: boolean;
    aboveCents: number | null;
    newCashCustomer: boolean;
  };
  humanSilenceMin: number;
  answerWho: AnswerWho;
  recovery: { enabled: boolean; delayMin: number };
  incentives: null | {
    couponIds: string[];
    reasons: IncentiveReason[];
    minOrderCents: number;
    monthlyBudgetCents: number;
    perCustomerDays: number;
  };
  pixOnlyAfterCancels: number | null;
  voiceReplies: boolean;
  /** the voice his audio replies use ('' = Venduá's default); one of `VoiceList.voices` */
  speechVoice: string;
}

/** A voice the store's spoken replies can use (Core's TTS sidecar, ADR 0048). */
export interface SpeechVoice {
  id: string;
  name: string;
  gender: 'female' | 'male' | null;
  /** young | young_adult | adult | middle_age | older */
  age: string | null;
  description: string | null;
}

export interface VoiceList {
  /** a voice can speak now; off, the switch explains instead of offering the voices */
  available: boolean;
  /** the voice used while the store picked none */
  default: string | null;
  voices: SpeechVoice[];
}

export interface WaitingRow {
  threadId: string;
  name: string;
  preview: string | null;
  reason: string | null;
  since: string;
}

export interface VendedorHome {
  agent: {
    enabled: boolean;
    name: string;
    disclose: boolean;
    intro: string;
    coverage: Coverage;
    slowAfterMin: number;
    enabledAt: string | null;
    firstSaleAt: string | null;
    /** set only while a pause holds; he comes back on his own then */
    pausedUntil: string | null;
  };
  presence: VendedorPresence;
  /** what Duá can still take this period: 0 left means new shoppers go to the store */
  allowance: {
    period: 'month' | 'trial' | null;
    limit: number;
    used: number;
    remaining: number;
    resetsAt: string | null;
  };
  whatsapp: { state: string | null; linked: boolean };
  active: number;
  replyP50Sec: number | null;
  today: {
    closedCents: number;
    orders: number;
    averageCents: number | null;
    conversations: number;
    conversion: number | null;
    suggestionsOffered: number;
    suggestionsTaken: number;
    drafts: number;
  };
  waiting: WaitingRow[];
  whileAway: {
    orderId: string;
    number: number;
    totalCents: number;
    placedAt: string;
    scheduledFor: string | null;
  }[];
  demand: {
    unmet: { term: string; count: number }[];
    outOfZone: { term: string; count: number }[];
  };
  onboarding: { started: boolean; finished: boolean; part: string | null };
}

export type ThreadFilter = 'all' | 'waiting' | 'ask' | 'orders' | 'agent' | 'personal' | 'others';
/** who answers now: Duá, Ensaio, the store, the store's grace minutes, muted, Duá paused, nobody */
export type ThreadFloor = 'agent' | 'rehearsal' | 'store' | 'wait' | 'muted' | 'paused' | 'off';
export type ThreadOwner = 'open' | 'agent' | 'human' | 'muted';
export type ThreadStage =
  'browsing' | 'building' | 'checkout' | 'confirming' | 'paying' | 'ordered' | 'after';
export type ThreadChannel = 'whatsapp' | 'test' | 'web' | 'instagram';
/** checking: Duá is reading the chat's last messages; ask: the owner decides; personal: never answered */
export type ThreadClass = 'unknown' | 'checking' | 'ask' | 'shopper' | 'personal' | 'other';
export type ClassSource =
  'orders' | 'owner' | 'command' | 'history' | 'new_contact' | 'message' | 'setting' | 'content';
/** Core's code for why a thread has its class, never the model's words */
export type ClassReason =
  | 'ordered_before'
  | 'owner_marked'
  | 'no_prior_chat'
  | 'looks_personal'
  | 'looks_customer'
  | 'unclear'
  | 'history_unavailable'
  | 'known_only'
  | 'everyone'
  | 'not_a_shopper';

export interface ThreadRow {
  id: string;
  name: string;
  /** masked by Core */
  phone: string | null;
  owner: ThreadOwner;
  floor: ThreadFloor;
  reason: string | null;
  waitingSince: string | null;
  stage: ThreadStage;
  class: ThreadClass;
  /** null for threads classified before Core kept the reason */
  classReason: ClassReason | null;
  classSource: ClassSource | null;
  preview: string | null;
  previewAuthor: string | null;
  lastAt: string;
  orderNumber: number | null;
  /** the shopper wrote last, after the store last opened it */
  unread: boolean;
  /** a search that matched a message: the words around the match */
  match?: string | null | undefined;
}

export interface ThreadList {
  threads: ThreadRow[];
  next: string | null;
  /** per filter, when Core sends it ("para decidir · 3") */
  counts?: Partial<Record<ThreadFilter, number>> | undefined;
}

export type MessageAuthor = 'shopper' | 'agent' | 'merchant' | 'core';

export interface ThreadMessage {
  id: string;
  author: MessageAuthor;
  kind: string;
  body: string | null;
  transcript: string | null;
  /** 'draft' = Ensaio: written, never sent */
  status: string;
  at: string;
  /** Core's cards: summary | pix | order | link | product */
  card: string | null;
  /** SummaryCardData for card 'summary', OrderCardData for 'order' */
  data: unknown;
  hasMedia: boolean;
  seconds: number | null;
  verdict: string | null;
  turnId: string | null;
  suggestion: boolean;
}

export type SacolaStep = 'montar' | 'endereco' | 'pagamento' | 'confirmar' | 'feito';

export interface Sacola {
  count: number;
  totalCents: number;
  lines: { text: string; totalCents: number }[];
  step: SacolaStep;
}

export interface CustomerCard {
  firstName: string | null;
  orders: number;
  lastOrder: { number: number; placedAt: string; items: string; state: string } | null;
  usual: string | null;
  addresses: { label: string; hasPin: boolean }[];
  preferredPayment: string | null;
  cancelledRecently: number;
}

export interface ThreadDetail {
  thread: ThreadRow & {
    humanUntil: string | null;
    profileName: string | null;
    test: boolean;
    channel: ThreadChannel;
  };
  messages: ThreadMessage[];
  sacola: Sacola | null;
  customer: (CustomerCard & { phone: string | null; firstSeen: string | null }) | null;
  order: {
    id: string;
    number: number;
    state: string;
    totalCents: number;
    paymentStatus: string;
  } | null;
  humanSilenceMin: number;
  /** the store paused Duá until then (null when he isn't) */
  pausedUntil?: string | null | undefined;
}

/** Core's receipt: every figure here is Core's ("calculado pela loja") */
/** Core's order card (src/vendedor/cards.ts) */
export interface OrderCardData {
  number: number;
  state: string;
  totalCents: number;
  payment: string | null;
  paymentUrl: string | null;
}

export interface SummaryCardData {
  id: string;
  lines: { text: string; totalCents: number }[];
  subtotalCents: number;
  feeCents: number;
  discountCents: number;
  discountLabel: string | null;
  adjustmentCents: number;
  totalCents: number;
  mode: 'pickup' | 'delivery';
  address: string | null;
  eta: string | null;
  payment: string | null;
  changeForCents: number | null;
  scheduledFor: string | null;
  unusual: string[];
  test: boolean;
}

export interface WhyView {
  asked: string | null;
  steps: { kind: 'lookup' | 'figure' | 'rule' | 'action' | 'blocked'; text: string }[];
}

export interface KnowledgeItem {
  id: string;
  kind: 'answer' | 'rule' | 'question';
  status: string;
  source: string;
  question: string | null;
  answer: string | null;
  /** the system enforces it ("sempre cumprida"); otherwise "orientação" */
  guaranteed: boolean;
  guarantee: string | null;
  askedCount: number;
  usedCount: number;
  at: string;
}

export interface Knowledge {
  questions: KnowledgeItem[];
  learned: KnowledgeItem[];
  answers: KnowledgeItem[];
  rules: KnowledgeItem[];
}

export interface EnsaioView {
  drafts: number;
  compared: number;
  agreed: number;
  disagreements: {
    threadId: string;
    draftId: string;
    shopper: string | null;
    draft: string;
    merchant: string | null;
    at: string;
  }[];
}

export interface ClienteOcultoResult {
  name: string;
  check: string;
  passed: boolean;
  /** not scored: the AI failed one side of the conversation */
  skipped?: boolean;
  why: string;
  turns: number;
  threadId: string | null;
}

export interface ClienteOculto {
  latest: {
    id: string;
    trigger: string;
    status: string;
    passed: number | null;
    total: number | null;
    skipped: number;
    results: ClienteOcultoResult[] | null;
    error: string | null;
    at: string;
    finishedAt: string | null;
  } | null;
  history: {
    id: string;
    passed: number | null;
    total: number | null;
    skipped: number;
    status: string;
    at: string;
  }[];
}

export type ResultsPeriod = 'today' | '7d' | '30d';

export interface VendedorResults {
  period: ResultsPeriod;
  since: string;
  closed: { cents: number; orders: number; averageCents: number | null };
  assisted: { cents: number; orders: number; windowHours: number };
  siteAverageCents: number | null;
  funnel: { conversations: number; carts: number; summaries: number; orders: number };
  suggestions: { offered: number; taken: number; revenueCents: number };
  recovered: { orders: number; cents: number };
  replySec: { p50: number | null; p95: number | null };
  handoffs: { reason: string; count: number }[];
  proposals: {
    kind: 'answer' | 'retire_suggestion' | 'recovery_delay';
    text: string;
    evidence: string;
    ref: string | null;
  }[];
  enoughData: boolean;
}

export interface VendedorSettings {
  enabled: boolean;
  settings: StoreAgentSettings;
  /** how Duá introduces himself to a shopper: "o Duá, assistente virtual da …" */
  intro: string;
  coupons: { id: string; code: string; label: string | null; kind: string; value: number }[];
  incentivesUsedCents: number;
  /** "pausar 1 h / até amanhã": set only while the pause holds */
  pausedUntil?: string | null | undefined;
}

/** a short reply the store saved, put into the composer with a tap */
export interface QuickReply {
  id: string;
  text: string;
  position: number;
  at: string;
}

/** partial settings; nested groups merge field by field in Core. The name is always Duá. */
export type VendedorSettingsPatch = Partial<
  Omit<StoreAgentSettings, 'name' | 'capabilities' | 'handoff' | 'recovery'>
> & {
  enabled?: boolean;
  capabilities?: Partial<StoreAgentSettings['capabilities']>;
  handoff?: Partial<StoreAgentSettings['handoff']>;
  recovery?: Partial<StoreAgentSettings['recovery']>;
};

export type GapKind =
  'size_unstated' | 'unpriced_option' | 'no_allergen_info' | 'duplicate_name' | 'empty_combo_slot';

export interface MenuGap {
  kind: GapKind;
  productId: string | null;
  categoryId: string | null;
  title: string;
  detail: string;
}

export interface VendedorOnboardingProgress {
  started?: boolean;
  finished?: boolean;
  part?: string;
  step?: string;
  skipped?: string[];
  interviewDone?: boolean;
  tested?: boolean;
}

export interface VendedorOnboarding {
  progress: VendedorOnboardingProgress;
  enabled: boolean;
  settings: StoreAgentSettings;
  readiness: {
    menu: boolean;
    hours: boolean;
    fulfilment: boolean;
    whatsapp: boolean;
    whatsappState: string | null;
  };
  read: { products: number; zones: number };
  gaps: MenuGap[];
  interview: { threadId: string; messages: ThreadMessage[] };
  proposals: KnowledgeItem[];
  taught: { answers: number; rules: number };
}

export interface CustomerFact {
  key: string;
  label: string;
  value: unknown;
  sensitive: boolean;
  /** who wrote it: the store by hand, or Duá from the conversation */
  source?: 'store' | 'agent' | undefined;
  at: string;
}

// ── Duá Copilot (ADR 0034): the store's people ask Duá in the admin; he prepares changes as
// cards and nothing changes until someone with the role confirms one.

export type CopilotActionKind =
  | 'store.pause'
  | 'store.resume'
  | 'store.operations'
  | 'store.special_day'
  | 'product.update'
  | 'products.price'
  | 'products.link_options'
  | 'coupon.create'
  | 'coupon.update'
  | 'site.build'
  | 'site.revise';

/** one line of a proposal's diff, formatted by Core (pt-BR); `from: null` is something new */
export interface CopilotLine {
  label: string;
  from: string | null;
  to: string;
}

export interface CopilotAction {
  id: string;
  kind: CopilotActionKind;
  /** "Pausar a loja", "Aumentar 10% o preço de 3 produtos" */
  title: string;
  lines: CopilotLine[];
  /** touches prices or discounts */
  money: boolean;
  status: 'proposed' | 'applied' | 'declined' | 'expired' | 'failed';
  /** why the store refused it, when failed (shown as is) */
  error: string | null;
  /** what happened, when applied ("Loja pausada até hoje às 15:30") */
  done: string | null;
  /** an admin path that shows the result */
  link: string | null;
  /** this person may confirm or decline it now */
  canDecide: boolean;
  at: string;
  decidedAt: string | null;
  expiresAt: string;
}

export interface CopilotMessage {
  id: string;
  author: 'merchant' | 'dua';
  text: string;
  at: string;
  /** the door it came through; missing = 'admin' */
  channel?: 'admin' | 'whatsapp';
  /** a voice message, WhatsApp or the admin's (the text is its transcript) */
  voice?: boolean;
  /** a photo the person sent: a same-origin URL (cookie auth); the text is its caption */
  image: string | null;
  /** Duá's reply to a voice message, said out loud: an /admin/v1 path (session auth) */
  audio?: string | null;
}

export type CopilotItem =
  ({ type: 'message' } & CopilotMessage) | ({ type: 'action' } & CopilotAction);

export interface CopilotView {
  /** oldest first; each of Duá's replies is followed by the cards it proposed */
  items: CopilotItem[];
  /** Duá is working on the last message (Core stops saying so after 2 min) */
  busy: boolean;
  /** what this Core takes besides text; absent = text only */
  media?: { voice: boolean; image: boolean };
}

/** a product read from a photo of the old menu, priced by Core; the owner reviews it */
export interface PhotoMenuItem {
  category: string | null;
  name: string;
  description: string | null;
  priceCents: number;
}

/** a voice message or a photo for Duá: the bytes as base64 (no `data:` prefix), ≤ 2 MB decoded */
export type CopilotMediaIn =
  | { kind: 'voice'; mime: string; data: string; seconds?: number; screen?: string }
  | {
      kind: 'image';
      mime: 'image/jpeg' | 'image/png' | 'image/webp';
      data: string;
      /** the caption */
      text?: string;
      screen?: string;
    };

// ── PDV (ADR 0035, docs/features/pdv.md): Core prices, splits and makes change ──

export interface PdvLineIn {
  productId: string;
  qty: number;
  modifiers?: { id: string; qty?: number }[];
  comboSelections?: { slotId: string; productId: string; qty: number }[];
  note?: string;
}
export interface PdvDiscountIn {
  kind: 'fixed' | 'percent';
  /** cents (fixed) or basis points (percent) */
  value: number;
  reason: string;
}
export interface PdvPaymentIn {
  method: PdvMethod;
  amountCents: number;
  /** cash only: the notes handed over */
  tenderedCents?: number;
}
export interface PdvQuoteLine {
  productId: string;
  name: string;
  qty: number;
  unitPriceCents: number;
  lineTotalCents: number;
  modifiers: { name: string; groupName?: string; qty: number; priceDeltaCents: number }[];
  combo: { slotName: string; name: string; qty: number }[];
  note: string | null;
}
export interface PdvQuote {
  lines: PdvQuoteLine[];
  subtotalCents: number;
  discountCents: number;
  /** 0 without a delivery */
  deliveryFeeCents?: number;
  delivery?: PdvDeliveryQuote | null;
  totalCents: number;
}
/** a phone order's address (docs/features/pdv.md, "Delivery from the counter") */
export interface PdvDeliveryIn {
  street: string;
  number?: string;
  complement?: string;
  neighborhood: string;
  reference?: string;
  /** 8 digits */
  cep?: string;
  lat?: number;
  lng?: number;
  /** manager: a fee typed by hand, skips the zones */
  feeCents?: number;
}
export interface PdvDeliveryQuote {
  feeCents: number;
  /** null with a hand-typed fee */
  zoneName: string | null;
  etaMin: number | null;
  etaMax: number | null;
  distanceKm: number | null;
}
/** a street Core found for what is typed in "Rua" (GET /admin/v1/places) */
export interface PlaceSuggestion {
  street: string;
  /** a house OSM knows, matching the typed number; null = the street */
  number: string | null;
  neighborhood: string | null;
  city: string | null;
  /** UF ("SP") */
  state: string | null;
  cep: string | null;
  lat: number;
  lng: number;
  precision: 'address' | 'street';
}

export interface PdvCustomer {
  name: string | null;
  phone: string;
  orders: number;
  lastDelivery: {
    street?: string | null;
    number?: string | null;
    complement?: string | null;
    neighborhood?: string | null;
    reference?: string | null;
    cep?: string | null;
    lat?: number | null;
    lng?: number | null;
  } | null;
}
export interface PdvArchivedTable extends PdvTable {
  archivedAt: string;
}
export interface PdvTables {
  tables: PdvTable[];
  /** newest first */
  archived: PdvArchivedTable[];
}
/** 422 PRINTER_REQUIRED's details: the screen asks which one */
export interface PdvPrinterChoice {
  id: string;
  name: string;
}
export interface PdvPayment {
  id: string;
  method: PdvMethod;
  /** a store's own method: its name when the payment was taken */
  label?: string | null;
  amountCents: number;
  tenderedCents: number | null;
  changeCents: number;
  at: string;
  by: string;
  voided: boolean;
}
export interface PdvSale {
  orderId: string;
  number: number;
  totalCents: number;
  changeCents: number;
  payments: PdvPayment[];
}
export interface PdvTable {
  id: string;
  label: string;
  sort: number;
  /** what the table's printed QR opens: the store's origin with `?mesa=<signed token>` (ADR 0036) */
  qrUrl: string;
}
export interface TabSummary {
  id: string;
  label: string;
  tableId: string | null;
  openedAt: string;
  openedBy: string;
  customerName: string | null;
  rounds: number;
  subtotalCents: number;
  totalCents: number;
  paidCents: number;
}
export interface TabRound {
  orderId: string;
  number: number;
  state: OrderState;
  /** 'table_qr': the customer ordered from the table's QR (ADR 0036) */
  source: 'pdv' | 'table_qr';
  /** paid online by the customer: listed, but outside the comanda's totals and what remains */
  paidOnline: boolean;
  /** chose to pay online and hasn't yet: not owed here, and it holds the comanda open */
  onlinePending: boolean;
  placedAt: string;
  totalCents: number;
  items: {
    name: string;
    qty: number;
    lineTotalCents: number;
    modifiers: { name: string; groupName?: string; qty: number }[];
    note: string | null;
  }[];
}
export interface TabDetail extends TabSummary {
  status: 'open' | 'closed' | 'cancelled';
  closedAt: string | null;
  serviceBps: number;
  serviceFee: boolean;
  discount: { kind: 'fixed' | 'percent'; value: number; reason: string } | null;
  discountCents: number;
  serviceCents: number;
  /** can go below 0 after a cancelled round */
  remainingCents: number;
  roundsList: TabRound[];
  payments: PdvPayment[];
  split: { ways: number; sharesCents: number[] } | null;
}
/** always the built-in five; a store's own methods come by id when configured or used */
export type ByMethod<T> = Record<BuiltInPdvMethod, T> & Record<string, T>;
export interface CaixaDetail {
  id: string;
  openedAt: string;
  openedBy: string;
  openingCents: number;
  movements: {
    id: string;
    kind: 'sangria' | 'suprimento';
    amountCents: number;
    reason: string;
    by: string;
    at: string;
  }[];
  /** cents null for attendants while it is open: the amounts would give the count away */
  byMethod: ByMethod<{ count: number; cents: number | null }>;
  salesCount: number;
  changeCents: number;
  serviceCents: number;
  /** null for attendants: they close blind */
  expected: ByMethod<number> | null;
  /** the names of the own methods in this caixa, deleted ones included */
  methodLabels?: Record<string, string>;
}
export interface CaixaReport extends CaixaDetail {
  closedAt: string;
  closedBy: string;
  counted: ByMethod<number>;
  differences: ByMethod<number>;
  notes: string | null;
}
export interface CaixaHistoryRow {
  id: string;
  openedAt: string;
  closedAt: string;
  openedBy: string;
  closedBy: string;
  totalCents: number;
  differenceCents: number;
}
export interface PdvState {
  caixa: CaixaDetail | null;
  /** the store's own methods, in its order */
  customMethods?: { id: OwnMethodId; label: string }[];
  tables: PdvTable[];
  /** the open ones */
  tabs: TabSummary[];
  serviceBps: number;
  /** customers order from the table's QR (the store's switch; ADR 0036) */
  qrOrders: boolean;
}
export interface PdvSettings {
  serviceBps: number;
  qrOrders: boolean;
}

export const api = {
  /** a kitchen or pickup announcement spoken in the store's voice (MP3) */
  speech: (text: string, signal?: AbortSignal) =>
    req<Blob>('/speech', {
      method: 'POST',
      body: JSON.stringify({ text }),
      blob: true,
      timeoutMs: 8000,
      ...(signal ? { signal } : {}),
    }),
  auth: {
    demo: (token: string) => send<{ signedIn: true }>('POST', '/auth/demo', { token }),
    start: (phone: string) =>
      send<{ sent: boolean; devCode?: string; expiresAt: string }>('POST', '/auth/otp/start', {
        phone,
      }),
    verify: (phone: string, code: string) =>
      send<
        | { signedIn: true; store: StoreRef }
        | { signedIn: false; pickerToken: string; stores: StoreRef[] }
      >('POST', '/auth/otp/verify', { phone, code }),
    select: (pickerToken: string, storeId: string) =>
      send<{ signedIn: true; store: StoreRef }>('POST', '/auth/select', { pickerToken, storeId }),
    logout: () => send<{ ok: true }>('POST', '/auth/logout'),
    emailStart: (email: string) =>
      send<{ sent: true; devLink?: string }>('POST', '/auth/email/start', { email }),
    emailVerify: (token: string) => send<SignInResult>('POST', '/auth/email/verify', { token }),
  },
  signup: {
    plans: () =>
      get<{
        plans: Plan[];
        billing: { available: boolean; accessCode: boolean; publicKey: string | null };
        /** the team turned signup on and its WhatsApp, email and billing are set up */
        signup: { open: boolean };
        storeDomain: string;
      }>('/signup/plans'),
    slug: (slug: string) =>
      get<{
        slug: string;
        available: boolean;
        reason?: 'taken' | 'reserved' | 'invalid';
        suggestion?: string;
      }>(`/signup/slug?slug=${encodeURIComponent(slug)}`),
    /** what a coupon gives, and on `planId` each discounted month's price (Core computes it) */
    coupon: (code: string, planId: string) =>
      get<{
        coupon: SignupCoupon & { planIds: string[] | null };
        priceCents: number;
        discountedCents: number | null;
      }>(`/signup/coupon?code=${encodeURIComponent(code)}&planId=${encodeURIComponent(planId)}`),
    /** who a referral link names; with the confirmed phone, whether its welcome month holds */
    referral: (code: string, planId: string | null, signupToken: string | null) =>
      get<{ referral: { kind: 'store' | 'partner'; name: string; welcomeDays: number } }>(
        `/signup/referral?code=${encodeURIComponent(code)}${planId ? `&planId=${encodeURIComponent(planId)}` : ''}${signupToken ? `&signupToken=${encodeURIComponent(signupToken)}` : ''}`,
      ),
    otpStart: (phone: string) =>
      send<{ sent: boolean; devCode?: string; expiresAt: string }>('POST', '/signup/otp/start', {
        phone,
      }),
    otpVerify: (phone: string, code: string) =>
      send<{ signupToken: string; existingStores: StoreRef[]; trialEligible: boolean }>(
        'POST',
        '/signup/otp/verify',
        { phone, code },
      ),
    create: (p: {
      signupToken: string;
      salesLead?: string;
      planId: string;
      /** the plan's free trial: no payment method asked */
      trial?: boolean;
      method?: 'card' | 'pix';
      storeName: string;
      slug: string;
      ownerName: string;
      email: string;
      /** the plan payer's CPF or CNPJ */
      document: string;
      segment?: string;
      accessCode?: string;
      /** a signup coupon (ADR 0042): its free days replace `trial` and the payment method */
      coupon?: string;
      /** a referral link's code; a store's gives a welcome month (Core decides) */
      referral?: string;
    }) => sendPix<{ signedIn: true; store: StoreRef; next: PayNext }>('POST', '/signup', p),
  },
  session: (signal?: AbortSignal) => req<Session>('/session', { signal: signal ?? null }),
  switchStore: (storeId: string) =>
    send<{ signedIn: true }>('POST', '/session/switch', { storeId }),
  updateMe: (patch: {
    name?: string;
    email?: string | null;
    prefs?: Partial<Session['user']['prefs']>;
  }) => send<{ user: unknown; emailConfirmation?: 'sent' | 'rate_limited' }>('PATCH', '/me', patch),
  sessions: () =>
    get<{
      sessions: {
        id: string;
        device: string;
        createdAt: string;
        lastSeenAt: string;
        current: boolean;
      }[];
    }>('/me/sessions'),
  endSession: (id: string) => send<{ ok: true }>('DELETE', `/me/sessions/${id}`),
  pushSubscribe: (sub: PushSubscriptionJSON) => send('POST', '/push/subscribe', sub),
  pushUnsubscribe: (endpoint: string) => send('POST', '/push/unsubscribe', { endpoint }),
  pushRebind: (endpoint: string) =>
    send<{ rebound: boolean }>('POST', '/push/rebind', { endpoint }),
  /** the store app's alerts (APNs/FCM token), tied to this session (ADR 0044 §5) */
  pushDevice: (d: { platform: 'ios' | 'android'; token: string; appVersion: string }) =>
    send<{ registered: true }>('POST', '/push/devices', d),
  pushDeviceRemove: (token: string) =>
    send<{ registered: false }>('POST', '/push/devices/remove', { token }),

  home: () => get<Home>('/home'),
  party: () => get<PartyView>('/party'),
  createParty: (b: PartyProfileIn) =>
    send<PartyView & { id: string }>('POST', '/party/profiles', b),
  saveParty: (id: string, b: PartyProfileIn) => send<PartyView>('PUT', `/party/profiles/${id}`, b),
  deleteParty: (id: string) => send<PartyView>('DELETE', `/party/profiles/${id}`),
  plans: () => get<PlansView>('/plans'),
  createPlan: (b: ShopperPlanIn) => send<PlansView & { id: string }>('POST', '/plans', b),
  savePlan: (id: string, b: ShopperPlanIn) => send<PlansView>('PUT', `/plans/${id}`, b),
  deletePlan: (id: string) => send<PlansView>('DELETE', `/plans/${id}`),
  planSubscription: (id: string, action: 'pause' | 'resume' | 'cancel') =>
    send<PlansView>('POST', `/plans/subscriptions/${id}/${action}`),
  freio: () => get<Freio>('/freio'),
  patchFreio: (b: FreioPatch) => send<Freio>('PATCH', '/freio', b),
  freioApply: () => send<Freio>('POST', '/freio/apply'),
  freioDismiss: () => send<Freio>('POST', '/freio/dismiss'),
  freioRelease: () => send<Freio>('POST', '/freio/release'),
  freioLateSend: (orderId: string) =>
    send<{ notified: boolean; coupon: string | null; freio: Freio }>(
      'POST',
      `/freio/late/${orderId}`,
    ),
  freioLateDismiss: (orderId: string) => send<Freio>('POST', `/freio/late/${orderId}/dismiss`),
  homeSavings: () => get<HomeSavings>('/home/savings'),
  setMarketplaceFee: (feePercent: number | null) =>
    send<HomeSavings>('PUT', '/home/savings', { feePercent }),
  search: (q: string) => get<SearchResult>(`/search?q=${encodeURIComponent(q)}`),

  board: () => get<Board>('/orders/board'),
  orderAlert: (id: string) =>
    get<{ pending: boolean; awaitingAcceptance?: boolean }>(`/orders/${id}/alert`),
  seeOrderAlerts: (orderIds: string[]) =>
    send<{ ok: boolean }>('POST', '/orders/alerts/seen', { orderIds }),
  orders: (p: {
    q?: string | undefined;
    state?: string | undefined;
    from?: string | undefined;
    to?: string | undefined;
    before?: string | undefined;
    method?: string | undefined;
    /** delivery | pickup | scheduled */
    mode?: string | undefined;
    unpaid?: '1' | undefined;
  }) => {
    const s = new URLSearchParams();
    for (const [k, v] of Object.entries(p)) if (v) s.set(k, v);
    return get<{ orders: OrderRow[]; next: string | null }>(`/orders?${s}`);
  },
  scheduled: (from: string, to: string) =>
    get<{
      orders: OrderRow[];
      days: { date: string; count: number; totalCents: number }[];
      /** each day's ceiling, only when the store set one */
      caps?: Record<string, number>;
      /** pieces per party group a day (Festa calculada), only when there are party orders */
      production?: Record<string, { name: string; units: number }[]>;
    }>(`/orders/scheduled?from=${from}&to=${to}`),
  order: (id: string) =>
    get<{
      order: Order;
      customer: { phone: string; orders: number; firstAt: string; spentCents: number } | null;
      /** absent in placeholder data seeded from the board */
      payments?: OrderPayment[];
      pdvPaymentHeld?: boolean;
      pdvPaymentLocked?: boolean;
    }>(`/orders/${id}`),
  transition: (
    id: string,
    to: OrderState,
    extra: { prepMinutes?: number; reason?: string; trackingUrl?: string } = {},
    idem?: string,
    /** keepalive: the request outlives the page (the kitchen sends a held "pronto" on leaving) */
    opts: { keepalive?: boolean } = {},
  ) =>
    req<{ order: Order }>(`/orders/${id}/transition`, {
      method: 'POST',
      body: JSON.stringify({ to, ...extra }),
      ...(idem ? { idem } : {}),
      ...(opts.keepalive ? { keepalive: true } : {}),
    }),
  /** a sinal order (0128): 'deposit' marks the sinal, 'all' everything still open */
  markPaid: (id: string, status: 'paid' | 'pending', charge?: 'deposit' | 'all') =>
    send<{ order: Order }>('POST', `/orders/${id}/payment`, {
      status,
      ...(charge ? { charge } : {}),
    }),
  changePayment: (
    id: string,
    p: { method: string; changeForCents?: number | null; status?: 'paid' },
  ) => send<{ order: Order }>('PATCH', `/orders/${id}/payment`, p),
  quoteDelivery: (id: string, feeCents: number) =>
    send<{ order: Order }>('POST', `/orders/${id}/delivery-quote`, { feeCents }),
  /** "atrasou": the promise moves later; the shopper hears the new time on WhatsApp */
  delay: (id: string, minutes: number, idem: string, opts: { keepalive?: boolean } = {}) =>
    req<{ order: Order; notified: boolean }>(`/orders/${id}/delay`, {
      method: 'POST',
      body: JSON.stringify({ minutes }),
      idem,
      ...(opts.keepalive ? { keepalive: true } : {}),
    }),
  orderPrints: (id: string) => get<{ jobs: OrderPrintJob[] }>(`/orders/${id}/prints`),
  refund: (id: string, p: { amountCents?: number | null; reason?: string }) =>
    send<{ order: Order; payments: OrderPayment[] }>('POST', `/orders/${id}/refund`, p),

  kitchen: () => get<Kitchen>('/kitchen'),
  kitchenItems: (orderId: string, items: string[], done: boolean) =>
    send<{ ticket: KitchenTicket }>('POST', `/kitchen/orders/${orderId}/items`, { items, done }),
  kitchenRush: (orderId: string, rush: boolean) =>
    send<{ ticket: KitchenTicket }>('POST', `/kitchen/orders/${orderId}/rush`, { rush }),
  kitchenStations: (stations: { id?: string; name: string; categoryIds: string[] }[]) =>
    send<{ stations: KitchenStation[] }>('PUT', '/kitchen/stations', { stations }),

  catalog: () => get<{ categories: Category[] }>('/catalog'),
  product: (id: string) =>
    get<{ product: ProductDetail; pricingDefaults: PricingDefaults | null }>(`/products/${id}`),
  createProduct: (p: {
    name: string;
    categoryId: string;
    priceCents: number;
    description?: string | null;
  }) => send<{ product: ProductDetail }>('POST', '/products', p),
  updateProduct: (id: string, patch: Record<string, unknown>) =>
    send<{ product: ProductDetail; waitlistWoken: number }>('PATCH', `/products/${id}`, patch),
  /** a copy beside the original (hidden, "(cópia)"); with a category, the same item there too */
  duplicateProduct: (id: string, categoryId?: string) =>
    send<{ product: ProductDetail }>(
      'POST',
      `/products/${id}/duplicate`,
      categoryId ? { categoryId } : undefined,
    ),
  setMedia: (
    id: string,
    media: { url: string; alt?: string | null; width?: number | null; height?: number | null }[],
  ) => send<{ product: ProductDetail }>('PUT', `/products/${id}/media`, { media }),
  setOptions: (id: string, groups: OptionGroup[]) =>
    send<{ product: ProductDetail }>('PUT', `/products/${id}/options`, { groups }),
  setKit: (id: string, slots: KitSlot[]) =>
    send<{ product: ProductDetail }>('PUT', `/products/${id}/kit`, { slots }),
  orderProducts: (categoryId: string, ids: string[]) =>
    send('PUT', '/products/order', { categoryId, ids }),
  /** relative changes (+5, −2): a sale drawn meanwhile still counts; Core floors at 0 */
  // keepalive: the Estoque screen sends its last taps as the app closes
  adjustStock: (changes: { productId: string; add: number; reason?: StockReason }[]) =>
    req<{ stock: Record<string, number>; waitlistWoken: number }>('/products/stock', {
      method: 'POST',
      body: JSON.stringify({ changes }),
      keepalive: true,
    }),
  addons: () => get<{ addons: Addon[] }>('/stock/addons'),
  /** stockQuantity: a number starts counting (or sets the count); null stops (forgets threshold and cost) */
  updateAddon: (body: {
    key: string;
    stockQuantity?: number | null;
    lowStockThreshold?: number | null;
    costCents?: number | null;
  }) => send<{ addon: Addon }>('PATCH', '/stock/addons', body),
  // keepalive, as adjustStock: the last taps leave with the app
  adjustAddons: (changes: { key: string; add: number; reason?: StockReason }[]) =>
    req<{ stock: Record<string, number> }>('/stock/addons/adjust', {
      method: 'POST',
      body: JSON.stringify({ changes }),
      keepalive: true,
    }),
  /** 30 per page, newest first; `next` goes back as `before` */
  stockMovements: (of: { productId: string } | { addonKey: string }, before?: string) => {
    const q = new URLSearchParams(
      'productId' in of ? { productId: of.productId } : { addonKey: of.addonKey },
    );
    if (before) q.set('before', before);
    return get<{ movements: StockMovement[]; next: string | null }>(`/stock/movements?${q}`);
  },
  stockOverview: () => get<StockOverview>('/stock/overview'),

  insumos: () => get<InsumosList>('/insumos'),
  createInsumo: (body: Record<string, unknown>) =>
    send<{ insumo: Insumo }>('POST', '/insumos', body),
  /** cost: what an amount cost ({cents, milli}); stockMilli: a count, null stops counting */
  updateInsumo: (id: string, body: Record<string, unknown>) =>
    send<{ insumo: Insumo }>('PATCH', `/insumos/${id}`, body),
  deleteInsumo: (id: string) => send<{ deleted: boolean }>('DELETE', `/insumos/${id}`),
  insumoUses: (id: string) =>
    get<{
      products: { id: string; name: string; option: string | null }[];
      preparos: { id: string; name: string }[];
      perOrder: boolean;
    }>(`/insumos/${id}/uses`),
  setPreparoFicha: (id: string, body: { lines: FichaLineIn[]; yieldMilli?: number }) =>
    send<{ insumo: Insumo }>('PUT', `/insumos/${id}/ficha`, body),
  adjustInsumos: (changes: { id: string; addMilli: number; reason?: 'adjust' | 'loss' }[]) =>
    send<{ stock: Record<string, number> }>('POST', '/insumos/adjust', { changes }),
  purchaseInsumos: (
    items: { id: string; qtyMilli: number; costCents: number }[],
    note?: string | null,
  ) => send<{ insumos: Insumo[] }>('POST', '/insumos/purchases', { items, note: note || null }),
  /** one photo or print of a nota or price list, read for review: nothing is written */
  insumosPhoto: (photo: { mime: 'image/jpeg' | 'image/png' | 'image/webp'; data: string }) =>
    req<{ kind: 'compra' | 'lista'; rows: InsumoPhotoRow[] }>('/insumos/photo', {
      method: 'POST',
      body: JSON.stringify(photo),
      timeoutMs: 90_000,
    }),
  /** the reviewed photo, all or nothing: new insumos, one purchase, list prices */
  importInsumos: (items: InsumoImportItem[], note?: string | null) =>
    send<{ created: number; bought: number; priced: number; totalCents: number }>(
      'POST',
      '/insumos/import',
      { items, note: note || null },
    ),
  madeInsumo: (id: string, qtyMilli: number) =>
    send<{ insumo: Insumo }>('POST', `/insumos/${id}/made`, { qtyMilli }),
  insumoMovements: (id: string, before?: string) =>
    get<{ movements: InsumoMovement[]; next: string | null }>(
      `/insumos/${id}/movements${before ? `?before=${encodeURIComponent(before)}` : ''}`,
    ),
  setPerOrder: (lines: FichaLineIn[]) =>
    send<{ perOrder: FichaLine[]; perOrderCents: Record<OrderMode, number> }>(
      'PUT',
      '/insumos/por-pedido',
      { lines },
    ),
  productFicha: (id: string) => get<{ ficha: ProductFicha }>(`/products/${id}/ficha`),
  setProductFicha: (
    id: string,
    body: {
      lines?: FichaLineIn[];
      options?: { id: string; lines: FichaLineIn[]; sameName?: boolean }[];
    },
  ) => send<{ ficha: ProductFicha }>('PUT', `/products/${id}/ficha`, body),
  bulk: (ids: string[], action: string, extra: Record<string, unknown> = {}) =>
    send<{ updated: number; before?: BulkBefore[]; created?: string[]; waitlistWoken?: number }>(
      'POST',
      '/products/bulk',
      { ids, action, ...extra },
    ),
  /** puts back what a bulk change replaced: Core's own `before`, sent back */
  bulkRevert: (items: BulkBefore[]) =>
    send<{ updated: number }>('POST', '/products/bulk', { action: 'revert', items }),
  /** a soft delete: orders keep their lines; restoreProduct undoes it */
  deleteProduct: (id: string) => send<{ deleted: boolean }>('DELETE', `/products/${id}`),
  restoreProduct: (id: string) =>
    send<{ product: ProductDetail }>('POST', `/products/${id}/restore`),
  importPreview: (text: string) =>
    send<{ items: { name: string; priceCents: number }[] }>('POST', '/products/import/preview', {
      text,
    }),
  importProducts: (text: string, categoryId: string) =>
    send<{ created: number }>('POST', '/products/import', { text, categoryId }),
  /** one photo of a menu, read by Core for review: nothing is written (≤ 2 MB decoded) */
  importPhoto: (photo: { mime: 'image/jpeg' | 'image/png' | 'image/webp'; data: string }) =>
    req<{ items: PhotoMenuItem[] }>('/products/import/photo', {
      method: 'POST',
      body: JSON.stringify(photo),
      timeoutMs: 90_000,
    }),
  /** the reviewed list: categories matched by name, a new one created */
  importItems: (items: PhotoMenuItem[]) =>
    send<{ created: number; categories: number }>('POST', '/products/import/items', { items }),
  customerImportPreview: (text: string) =>
    send<{ contacts: { name: string; phone: string }[]; total: number; skipped: number }>(
      'POST',
      '/customers/import/preview',
      { text },
    ),
  importCustomers: (text: string) =>
    send<{ imported: number; known: number; skipped: number }>('POST', '/customers/import', {
      text,
    }),
  createCategory: (name: string, description?: string | null) =>
    send<{ category: Category }>('POST', '/categories', {
      name,
      ...(description ? { description } : {}),
    }),
  updateCategory: (id: string, c: { name?: string; description?: string | null }) =>
    send('PATCH', `/categories/${id}`, c),
  // keepalive: a delete held for "desfazer" is sent as the app closes
  deleteCategory: (id: string, opts: { keepalive?: boolean } = {}) =>
    req(`/categories/${id}`, { method: 'DELETE', ...(opts.keepalive ? { keepalive: true } : {}) }),
  orderCategories: (ids: string[]) => send('PUT', '/categories/order', { ids }),

  uploadMedia: async (
    blob: Blob,
    meta: { width: number; height: number; dominant: string | null },
  ) => {
    const q = new URLSearchParams({ w: String(meta.width), h: String(meta.height) });
    if (meta.dominant) q.set('dominant', meta.dominant);
    return req<{
      id: string;
      url: string;
      width: number;
      height: number;
      dominant: string | null;
      variants: number[];
    }>(`/media?${q}`, {
      method: 'POST',
      body: blob,
      raw: true,
      headers: { 'content-type': blob.type },
    });
  },

  onboarding: () => get<Onboarding>('/onboarding'),
  updateOnboarding: (p: {
    step?: string | null;
    skipped?: string[];
    segment?: string | null;
    finished?: true;
    dismissed?: boolean;
  }) => send<Onboarding>('PATCH', '/onboarding', p),

  store: () => get<StoreView>('/store'),
  updateStore: (patch: Record<string, unknown>) => send<StoreView>('PATCH', '/store', patch),
  /** roughly where a one-line address is (Core asks the geocoder); null = not found */
  geocode: (q: string, cep?: string | null) =>
    get<{
      point: {
        lat: number;
        lng: number;
        precision: 'address' | 'street' | 'postcode' | 'area';
      } | null;
    }>(
      `/geocode?q=${encodeURIComponent(q.slice(0, 300))}${cep ? `&cep=${encodeURIComponent(cep)}` : ''}`,
    ),
  /** a CEP's street, bairro and city (ViaCEP through Core); 404 CEP_NOT_FOUND */
  cep: (cep: string) =>
    get<{
      address: {
        cep: string;
        street: string | null;
        neighborhood: string | null;
        city: string | null;
        state: string | null;
      };
    }>(`/cep/${encodeURIComponent(cep.replace(/\D/g, '').slice(0, 8))}`),
  /** streets named like what is typed (OpenStreetMap through Core), the store's area first */
  places: (q: string) =>
    get<{ places: PlaceSuggestion[] }>(`/places?q=${encodeURIComponent(q.slice(0, 120))}`),
  pause: (p: {
    for: '15m' | '1h' | 'today' | 'indefinite' | 'minutes';
    minutes?: number;
    message?: string | null;
  }) => send<StoreView>('POST', '/store/pause', p),
  resume: () => send<StoreView>('POST', '/store/resume'),
  /** "muitos pedidos agora" for a while (it always ends by itself), or off */
  demand: (span: DemandSpan) => send<StoreView>('POST', '/store/demand', { for: span }),
  createZone: (z: Partial<Zone>) => send<{ zones: Zone[] }>('POST', '/zones', z),
  updateZone: (id: string, z: Partial<Zone>) => send<{ zones: Zone[] }>('PATCH', `/zones/${id}`, z),
  deleteZone: (id: string, opts: { keepalive?: boolean } = {}) =>
    req<{ zones: Zone[] }>(`/zones/${id}`, {
      method: 'DELETE',
      ...(opts.keepalive ? { keepalive: true } : {}),
    }),

  payments: () => get<Payments>('/payments'),
  updatePayments: (p: {
    methods?: MethodId[];
    /** replaces both lists */
    methodsOff?: Record<HandoverMode, MethodId[]>;
    pix?: Record<string, unknown> | null;
    /** replaces the whole map */
    adjustments?: PaymentAdjustments | null;
    cardMaxInstallments?: number;
  }) => send<Payments>('PATCH', '/payments', p),
  /** a store's own method: on at once */
  addOwnMethod: (p: { label: string; instructions: string | null }) =>
    send<Payments & { id: OwnMethodId }>('POST', '/payments/custom', p),
  updateOwnMethod: (id: OwnMethodId, p: { label?: string; instructions?: string | null }) =>
    send<Payments>('PATCH', `/payments/custom/${encodeURIComponent(id)}`, p),
  deleteOwnMethod: (id: OwnMethodId) =>
    send<Payments>('DELETE', `/payments/custom/${encodeURIComponent(id)}`),
  /** back: 'onboarding' — Mercado Pago returns to /bem-vindo instead of Pagamentos */
  mpConnect: (back?: 'onboarding') =>
    send<{ url: string }>('POST', '/payments/mercadopago/connect', back ? { back } : undefined),
  mpDisconnect: () => send<Payments>('POST', '/payments/mercadopago/disconnect'),

  whatsapp: () => get<Whatsapp>('/whatsapp'),
  whatsappPair: (phone: string) => send<Whatsapp>('POST', '/whatsapp/pair', { phone }),
  whatsappDisconnect: () => send<Whatsapp>('POST', '/whatsapp/disconnect'),
  whatsappCartReminder: (on: boolean) =>
    send<Whatsapp>('PATCH', '/whatsapp/settings', { cartReminder: on }),
  whatsappUsualReminder: (p: { on?: boolean; perDay?: number }) =>
    send<Whatsapp>('PATCH', '/whatsapp/settings', { usualReminder: p }),
  whatsappSettings: (events: Partial<Record<WaEvent, boolean>>) =>
    send<Whatsapp>('PATCH', '/whatsapp/settings', { events }),
  whatsappTest: () => send<Whatsapp>('POST', '/whatsapp/test'),

  printers: () => get<Printers>('/printers'),
  printersSettings: (printOn: Printers['printOn']) =>
    send<Printers>('PATCH', '/printers/settings', { printOn }),
  pairing: (code: string) => get<Pairing>(`/printers/pairing/${encodeURIComponent(code)}`),
  pairDevice: (code: string) =>
    send<Printers & { deviceId: string }>('POST', '/printers/pairing', { code }),
  unpairDevice: (id: string) => send<Printers>('DELETE', `/printers/devices/${id}`),
  addNetworkPrinter: (deviceId: string, address: string) =>
    send<Printer>('POST', `/printers/devices/${deviceId}/printers`, { address }),
  updatePrinter: (id: string, patch: PrinterPatch) =>
    send<Printer>('PATCH', `/printers/${id}`, patch),
  removePrinter: (id: string) => send<Printers>('DELETE', `/printers/${id}`),
  restorePrinter: (id: string) => send<Printers>('POST', `/printers/${id}/restore`),
  testPrinter: (id: string) => send<{ jobId: string }>('POST', `/printers/${id}/test`),
  printOrder: (orderId: string, printerId?: string) =>
    send<{ jobs: number; printers: string[] }>(
      'POST',
      `/orders/${orderId}/print`,
      printerId ? { printerId } : {},
    ),
  statement: (month: string) => get<Statement>(`/payments/statement?month=${month}`),

  alerts: () => get<Alerts>('/alerts'),
  testAlert: () => send<{ devices: number; ok: number; failed: number }>('POST', '/alerts/test'),
  helpStatus: () => get<{ incidents: Incident[] }>('/help/status'),

  customers: (p: { q?: string; sort?: string; tag?: string; offset?: number }) => {
    const s = new URLSearchParams();
    if (p.q) s.set('q', p.q);
    if (p.sort) s.set('sort', p.sort);
    if (p.tag) s.set('tag', p.tag);
    if (p.offset) s.set('offset', String(p.offset));
    return get<{
      customers: Customer[];
      stats: { customers: number; repeat: number; newThisMonth: number; imported: number };
      /** the store's tags, most used first */
      tags: { tag: string; customers: number }[];
      next: number | null;
    }>(`/customers?${s}`);
  },
  customer: (phone: string) => get<CustomerDetail>(`/customers/${phone}`),
  saveCustomerNotes: (phone: string, p: { note?: string; tags?: string[] }) =>
    send<{ notes: CustomerNotes; knownTags: string[] }>('PUT', `/customers/${phone}/notes`, p),
  exportCustomer: (phone: string) => get<unknown>(`/customers/${phone}/export`),
  forgetCustomer: (phone: string, confirm: string) =>
    send<{ anonymized: number }>('POST', `/customers/${phone}/forget`, { confirm }),

  marketing: () => get<Marketing>('/marketing'),
  statusDoDia: () => get<StatusDoDia>('/marketing/status'),
  saveStatusPlan: (p: Partial<StatusDoDia['plan']>) =>
    send<StatusDoDia>('PATCH', '/marketing/status', p),
  prepareStatus: () => send<StatusDoDia>('POST', '/marketing/status/today'),
  updateStatusPost: (id: string, p: { state?: StatusPostState; productIds?: string[] }) =>
    send<StatusDoDia>('POST', `/marketing/status/${id}`, p),
  createCoupon: (c: Record<string, unknown>) => send<{ coupons: Coupon[] }>('POST', '/coupons', c),
  updateCoupon: (id: string, c: Record<string, unknown>) =>
    send<{ coupons: Coupon[] }>('PATCH', `/coupons/${id}`, c),
  /** archived: off the list and off carts; updateCoupon({ archived: false }) brings it back */
  deleteCoupon: (id: string) => send<{ coupons: Coupon[] }>('DELETE', `/coupons/${id}`),
  cloneCoupon: (id: string, code: string) =>
    send<{ coupon: { id: string; code: string }; coupons: Coupon[] }>(
      'POST',
      `/coupons/${id}/clone`,
      { code },
    ),
  setLoyalty: (program: LoyaltyProgram | null) =>
    send<{ program: LoyaltyProgramView | null }>('PUT', '/loyalty', { program }),
  waitlistNotified: (productId: string) =>
    send<{ notified: number }>('POST', `/waitlist/${productId}/notified`),
  setAnnouncement: (a: { title: string; body?: string } | null) =>
    send('PUT', '/announcement', { announcement: a }),
  share: () =>
    get<{
      store: { name: string; url: string };
      products: {
        id: string;
        slug: string;
        name: string;
        priceCents: number;
        imageUrl: string | null;
        url: string;
      }[];
    }>('/share'),

  /** a preset (`period`) or a custom range; Core answers with the days it used */
  reports: (p: { period: string } | { from: string; to: string }) =>
    get<Reports>(`/reports?${new URLSearchParams(p)}`),
  cmv: (p: { period: string } | { from: string; to: string }) =>
    get<CmvReport>(`/reports/cmv?${new URLSearchParams(p)}`),

  team: () => get<{ members: Member[]; duaWhatsappManagers?: boolean }>('/team'),
  teamSettings: (p: { duaWhatsappManagers: boolean }) =>
    send<{ duaWhatsappManagers: boolean }>('PATCH', '/team/settings', p),
  addMember: (m: { name: string; phone: string; role: Role; email?: string | null }) =>
    send<{ members: Member[]; invite: InviteResult; signInUrl: string }>('POST', '/team', m),
  resendInvite: (id: string) =>
    send<{ members: Member[]; invite: InviteResult }>('POST', `/team/${id}/invite`),
  updateMember: (id: string, m: { role?: Role; name?: string; whatsappOrders?: boolean }) =>
    send<{ members: Member[] }>('PATCH', `/team/${id}`, m),
  removeMember: (id: string) => send<{ members: Member[] }>('DELETE', `/team/${id}`),
  activity: (before?: number, kind?: string) => {
    const s = new URLSearchParams();
    if (before) s.set('before', String(before));
    if (kind) s.set('kind', kind);
    return get<{ entries: ActivityEntry[]; next: number | null }>(`/activity?${s}`);
  },
  account: () => get<Account>('/account'),
  /** Indique e ganhe: the store's link code and the stores it brought (migration 0120) */
  referrals: () =>
    get<{
      code: string;
      stores: { name: string; joinedAt: string; rewarded: boolean }[];
      pendingMonths: number;
      appliedMonths: number;
      welcomeDays: number;
      referredBy: string | null;
    }>('/account/referrals'),
  startSubscription: (p: {
    planId: string;
    method: 'card' | 'pix';
    payerEmail: string;
    payerDocument: string;
  }) => sendPix<Account>('POST', '/account/subscription', p),
  updateSubscription: (p: {
    planId?: string;
    method?: 'card' | 'pix';
    payerEmail?: string;
    payerDocument?: string;
  }) => sendPix<Account>('PATCH', '/account/subscription', p),
  cancelSubscription: () => send<Account>('POST', '/account/subscription/cancel'),
  resumeSubscription: () => sendPix<Account>('POST', '/account/subscription/resume'),
  invoicePix: (id: string) => sendPix<Account>('POST', `/account/invoices/${id}/pix`),
  /** a one-off Pix invoice for the pack (an open one is reused); the terms shown go along, so a
   *  pack repriced meanwhile answers AI_PACK_CHANGED instead of charging something else */
  buyAiPack: (pack: Pick<AiPack, 'id' | 'priceCents' | 'conversations'>) =>
    sendPix<Account & { invoiceId: string }>('POST', '/account/ai-packs', {
      packId: pack.id,
      priceCents: pack.priceCents,
      conversations: pack.conversations,
    }),
  addDomain: (host: string, method?: 'cname' | 'ns') =>
    send<Account>('POST', '/account/domains', method ? { host, method } : { host }),
  checkDomain: (id: string) => send<Account>('POST', `/account/domains/${id}/check`),
  removeDomain: (id: string) => send<Account>('DELETE', `/account/domains/${id}`),
  /** the records Core finds on the domain's current DNS (read-only), and the ones a hosted zone
   *  can't hold (`skipped`; a Core older than the field doesn't send it) */
  discoverDomainRecords: (id: string) =>
    send<{ records: DnsRecord[]; skipped?: SkippedDnsRecord[] }>(
      'POST',
      `/account/domains/${id}/discover`,
    ),
  saveDomainRecords: (id: string, records: DnsRecord[], confirm?: boolean) =>
    send<Account>(
      'PUT',
      `/account/domains/${id}/records`,
      confirm ? { records, confirm: true } : { records },
    ),
  searchDomains: (q: string) =>
    get<{
      query: string;
      /** available: null = couldn't tell */
      results: { host: string; available: boolean | null }[];
      purchase: boolean;
    }>(`/account/domains/search?q=${encodeURIComponent(q)}`),
  /** a CNPJ's public record, to pre-fill the holder (a CPF answers nulls) */
  domainHolder: (document: string) =>
    get<{
      kind: 'cnpj' | 'cpf';
      document: string;
      name: string | null;
      address: HolderAddress | null;
    }>(`/account/domains/holder?document=${encodeURIComponent(document)}`),
  orderDomain: (body: DomainOrderInput) => send<Account>('POST', '/account/domains/order', body),
  cancelDomainOrder: (id: string) => send<Account>('POST', `/account/domains/order/${id}/cancel`),
  retryDomainOrder: (id: string) => send<Account>('POST', `/account/domains/order/${id}/retry`),
  requestSite: (brief: string) => send<Account>('POST', '/account/site-request', { brief }),
  updateSiteRequest: (brief: string) => send<Account>('PATCH', '/account/site-request', { brief }),

  appearance: () => get<Appearance>('/appearance'),
  pageHistory: (page: string) =>
    get<{ history: { version: number; source: string; at: string; by: string }[] }>(
      `/appearance/pages/${encodeURIComponent(page)}/history`,
    ),
  savePage: (page: string, template: PageTemplate, expectVersion?: number) =>
    send<{ version: number; template: PageTemplate }>(
      'PUT',
      `/appearance/pages/${encodeURIComponent(page)}`,
      {
        template,
        ...(expectVersion !== undefined ? { expectVersion } : {}),
      },
    ),
  restorePage: (page: string, toVersion: number) =>
    send<{ version: number }>('POST', `/appearance/pages/${encodeURIComponent(page)}/restore`, {
      toVersion,
    }),
  saveTokens: (tokens: StoreTokens) =>
    send<{ version: number }>('PUT', '/appearance/tokens', { tokens }),
  setSite: (mode: SiteMode) =>
    send<{ site: { mode: SiteMode } }>('PUT', '/appearance/site', { mode }),

  startImport: (url: string) =>
    send<{ id: string; platform: string | null }>('POST', '/imports', { url }),
  importOf: (id: string) => get<MenuImport>(`/imports/${id}`),
  imports: () => get<{ imports: MenuImport[] }>('/imports'),
  applyImport: (id: string, body: { mode: 'add' | 'replace'; sections: ImportSection[] }) =>
    send<MenuImport>('POST', `/imports/${id}/apply`, body),
  discardImport: (id: string) => send<MenuImport>('POST', `/imports/${id}/discard`),

  help: (message: string, topic?: string) =>
    send<{ sent: true }>('POST', '/help', { message, topic }),

  copilot: {
    view: () => get<CopilotView>('/copilot'),
    /** `screen`: the admin path the person is on, so Duá knows what "este pedido" is */
    send: (text: string, screen?: string, idem?: string) =>
      req<CopilotView>('/copilot/messages', {
        method: 'POST',
        body: JSON.stringify(screen ? { text, screen } : { text }),
        ...(idem ? { idem } : {}),
      }),
    /** Core hears the voice or reads the photo inside the request: it may take a while */
    sendMedia: (body: CopilotMediaIn, idem?: string) =>
      req<CopilotView>('/copilot/messages/media', {
        method: 'POST',
        body: JSON.stringify(body),
        timeoutMs: 60_000,
        ...(idem ? { idem } : {}),
      }),
    decide: (id: string, decision: 'confirm' | 'decline') =>
      send<CopilotView>('POST', `/copilot/actions/${encodeURIComponent(id)}`, { decision }),
    /** "nova conversa": Duá forgets this person's chat; what was applied stays */
    reset: () => send<CopilotView>('DELETE', '/copilot'),
  },

  vendedor: {
    home: () => get<VendedorHome>('/vendedor'),
    threads: (p: { filter?: ThreadFilter; q?: string; before?: string; limit?: number } = {}) => {
      const s = new URLSearchParams();
      if (p.filter && p.filter !== 'all') s.set('filter', p.filter);
      if (p.q) s.set('q', p.q);
      if (p.before) s.set('before', p.before);
      if (p.limit) s.set('limit', String(p.limit));
      const qs = s.toString();
      return get<ThreadList>(`/vendedor/threads${qs ? `?${qs}` : ''}`);
    },
    thread: (id: string) => get<ThreadDetail>(`/vendedor/threads/${encodeURIComponent(id)}`),
    why: (threadId: string, messageId: string) =>
      get<WhyView>(
        `/vendedor/threads/${encodeURIComponent(threadId)}/why/${encodeURIComponent(messageId)}`,
      ),
    suggestions: (threadId: string) =>
      get<{ replies: string[] }>(`/vendedor/threads/${encodeURIComponent(threadId)}/suggestions`),
    take: (threadId: string) =>
      send<ThreadDetail>('POST', `/vendedor/threads/${encodeURIComponent(threadId)}/take`, {}),
    release: (threadId: string) =>
      send<ThreadDetail>('POST', `/vendedor/threads/${encodeURIComponent(threadId)}/release`, {}),
    /** `idem`: the bubble's key, so retrying a failed bubble never sends the reply twice */
    reply: (threadId: string, text: string, idem?: string) =>
      req<ThreadDetail>(`/vendedor/threads/${encodeURIComponent(threadId)}/reply`, {
        method: 'POST',
        body: JSON.stringify({ text }),
        ...(idem ? { idem } : {}),
      }),
    /** "não é cliente" */
    mute: (threadId: string) =>
      send<ThreadDetail>('POST', `/vendedor/threads/${encodeURIComponent(threadId)}/mute`, {}),
    unmute: (threadId: string) =>
      send<ThreadDetail>('POST', `/vendedor/threads/${encodeURIComponent(threadId)}/unmute`, {}),
    /** the owner decides who a contact is: sticky, and releases what Duá was holding */
    classify: (threadId: string, as: 'shopper' | 'personal') =>
      send<ThreadDetail>('POST', `/vendedor/threads/${encodeURIComponent(threadId)}/classify`, {
        as,
      }),
    /** several "para decidir" at once (up to 100); what can't be decided comes back skipped */
    classifyMany: (ids: string[], as: 'shopper' | 'personal') =>
      send<{ classified: string[]; skipped: string[] }>('POST', '/vendedor/threads/classify', {
        ids,
        as,
      }),
    /** the store opened it: no longer bold in the list */
    seen: (threadId: string) =>
      send<{ seenAt: string }>(
        'POST',
        `/vendedor/threads/${encodeURIComponent(threadId)}/seen`,
        {},
      ),
    pause: (span: '1h' | 'tomorrow') =>
      send<VendedorSettings>('POST', '/vendedor/pause', { for: span }),
    resume: () => send<VendedorSettings>('POST', '/vendedor/resume', {}),

    quickReplies: () => get<{ replies: QuickReply[] }>('/vendedor/quick-replies'),
    addQuickReply: (text: string, position?: number) =>
      send<{ replies: QuickReply[] }>('POST', '/vendedor/quick-replies', {
        text,
        ...(position !== undefined ? { position } : {}),
      }),
    updateQuickReply: (id: string, text: string) =>
      send<{ replies: QuickReply[] }>(
        'PATCH',
        `/vendedor/quick-replies/${encodeURIComponent(id)}`,
        { text },
      ),
    deleteQuickReply: (id: string) =>
      send<{ replies: QuickReply[] }>(
        'DELETE',
        `/vendedor/quick-replies/${encodeURIComponent(id)}`,
      ),

    settings: () => get<VendedorSettings>('/vendedor/settings'),
    updateSettings: (patch: VendedorSettingsPatch) =>
      send<VendedorSettings>('PATCH', '/vendedor/settings', patch),
    voices: () => get<VoiceList>('/vendedor/voices'),
    /** the store's greeting in that voice: a src for <audio> (the session rides along) */
    voiceSample: (id: string) =>
      platform.http.privateMedia(`/admin/v1/vendedor/voices/${encodeURIComponent(id)}/sample`),

    knowledge: () => get<Knowledge>('/vendedor/knowledge'),
    previewRule: (text: string) =>
      get<{ guaranteed: boolean; guarantee: string | null }>(
        `/vendedor/knowledge/preview?text=${encodeURIComponent(text)}`,
      ),
    teach: (
      item: { kind: 'answer'; question: string; answer: string } | { kind: 'rule'; text: string },
    ) => send<Knowledge>('POST', '/vendedor/knowledge', item),
    updateKnowledge: (
      id: string,
      patch: {
        question?: string;
        answer?: string;
        status?: 'live' | 'dismissed';
        replyWaiting?: boolean;
      },
    ) => send<Knowledge>('PATCH', `/vendedor/knowledge/${encodeURIComponent(id)}`, patch),
    deleteKnowledge: (id: string) =>
      send<Knowledge>('DELETE', `/vendedor/knowledge/${encodeURIComponent(id)}`),

    ensaio: () => get<EnsaioView>('/vendedor/ensaio'),
    verdict: (
      draftId: string,
      v: {
        verdict: 'same' | 'different' | 'dismissed';
        teach?: true;
        question?: string;
        answer?: string;
      },
    ) => send<EnsaioView>('POST', `/vendedor/drafts/${encodeURIComponent(draftId)}/verdict`, v),

    clienteOculto: () => get<ClienteOculto>('/vendedor/cliente-oculto'),
    runClienteOculto: () => send<ClienteOculto>('POST', '/vendedor/cliente-oculto', {}),

    results: (period: ResultsPeriod) =>
      get<VendedorResults>(`/vendedor/resultados?period=${period}`),

    testChat: () => get<ThreadDetail>('/vendedor/test-chat'),
    sendTest: (text: string) => send<ThreadDetail>('POST', '/vendedor/test-chat', { text }),
    resetTest: () => send<ThreadDetail>('DELETE', '/vendedor/test-chat'),

    onboarding: () => get<VendedorOnboarding>('/vendedor/onboarding'),
    updateOnboarding: (p: VendedorOnboardingProgress) =>
      send<VendedorOnboarding>('PATCH', '/vendedor/onboarding', p),
    interview: (text: string) =>
      send<VendedorOnboarding>('POST', '/vendedor/onboarding/interview', { text }),

    /** `canNote`: a WhatsApp conversation exists for the store's own notes to live in */
    customerFacts: (phone: string) =>
      get<{ facts: CustomerFact[]; canNote?: boolean }>(
        `/customers/${encodeURIComponent(phone)}/vendedor`,
      ),
    forgetFact: (phone: string, key: string) =>
      send<{ facts: CustomerFact[] }>(
        'DELETE',
        `/customers/${encodeURIComponent(phone)}/vendedor/facts/${encodeURIComponent(key)}`,
      ),
    /** "sem cebola", "paga no Pix": the store tells Duá something about this customer */
    addFact: (phone: string, text: string) =>
      send<{ facts: CustomerFact[] }>(
        'POST',
        `/customers/${encodeURIComponent(phone)}/vendedor/facts`,
        { text },
      ),
  },

  pdv: {
    state: () => get<PdvState>('/pdv/state'),
    quote: (p: { lines: PdvLineIn[]; discount?: PdvDiscountIn; delivery?: PdvDeliveryIn }) =>
      send<{ quote: PdvQuote }>('POST', '/pdv/quote', p),
    sale: (p: {
      lines: PdvLineIn[];
      discount?: PdvDiscountIn;
      mode: 'takeaway' | 'here' | 'delivery';
      delivery?: PdvDeliveryIn;
      customer?: { name?: string; phone?: string };
      notes?: string;
      payments: PdvPaymentIn[];
      /** a delivery charged at the door: payments [] */
      payLater?: { method: PdvMethod; changeForCents?: number };
      quotedTotalCents: number;
      serveNow?: boolean;
      saleDate?: string;
      scheduledFor?: string;
    }) => send<{ order: Order; sale: PdvSale }>('POST', '/pdv/sales', p),
    updateSaleDate: (id: string, saleDate: string) =>
      send<{ order: Order }>('PATCH', `/pdv/sales/${id}/date`, { saleDate }),
    /** the name and last address this phone ordered with */
    customer: (phone: string) =>
      get<{ customer: PdvCustomer | null }>(`/pdv/customer?phone=${encodeURIComponent(phone)}`),
    geocode: (p: { street: string; number?: string; neighborhood: string; cep?: string }) =>
      get<{ point: { lat: number; lng: number; precision: string } | null }>(
        `/pdv/geocode?${new URLSearchParams(
          Object.entries(p).filter((e): e is [string, string] => !!e[1]),
        ).toString()}`,
      ),
    printTab: (id: string, p: { printerId?: string; ways?: number }) =>
      send<{ jobIds: string[] }>('POST', `/pdv/tabs/${id}/print`, p),
    printCaixa: (id: string, p: { printerId?: string }) =>
      send<{ jobIds: string[] }>('POST', `/pdv/caixa/${id}/print`, p),
    /** the store's static Pix for this amount; null without a Pix key */
    pix: (amountCents: number) =>
      send<{ copyPaste: string | null }>('POST', '/pdv/pix', { amountCents }),
    receive: (orderId: string, payments: PdvPaymentIn[]) =>
      send<{ order: Order; changeCents: number }>('POST', `/pdv/orders/${orderId}/payments`, {
        payments,
      }),
    openTab: (p: { tableId?: string; label?: string; customerName?: string }) =>
      send<{ tab: TabDetail }>('POST', '/pdv/tabs', p),
    tab: (id: string, ways?: number) =>
      get<{ tab: TabDetail }>(`/pdv/tabs/${id}${ways ? `?ways=${ways}` : ''}`),
    round: (id: string, p: { lines: PdvLineIn[]; notes?: string; serveNow?: boolean }) =>
      send<{ tab: TabDetail; orderId: string }>('POST', `/pdv/tabs/${id}/rounds`, p),
    updateTab: (
      id: string,
      patch: {
        serviceFee?: boolean;
        tableId?: string;
        label?: string;
        customerName?: string;
        discount?: PdvDiscountIn | null;
      },
    ) => send<{ tab: TabDetail }>('PATCH', `/pdv/tabs/${id}`, patch),
    payTab: (id: string, p: PdvPaymentIn) =>
      send<{ tab: TabDetail; payment: PdvPayment }>('POST', `/pdv/tabs/${id}/payments`, p),
    closeTab: (id: string) => send<{ tab: TabDetail }>('POST', `/pdv/tabs/${id}/close`),
    cancelTab: (id: string, reason: string) =>
      send<{ tab: TabDetail }>('POST', `/pdv/tabs/${id}/cancel`, { reason }),
    voidPayment: (id: string, reason: string) =>
      send<{ tab: TabDetail }>('POST', `/pdv/payments/${id}/void`, { reason }),
    caixa: () => get<{ caixa: CaixaDetail | null }>('/pdv/caixa'),
    openCaixa: (openingCents: number) =>
      send<{ caixa: CaixaDetail }>('POST', '/pdv/caixa/open', { openingCents }),
    movement: (p: { kind: 'sangria' | 'suprimento'; amountCents: number; reason: string }) =>
      send<{ caixa: CaixaDetail }>('POST', '/pdv/caixa/movements', p),
    closeCaixa: (p: { counted: ByMethod<number>; notes?: string }) =>
      send<{ report: CaixaReport }>('POST', '/pdv/caixa/close', p),
    history: () => get<{ sessions: CaixaHistoryRow[] }>('/pdv/caixa/history?limit=30'),
    session: (id: string) =>
      get<{ report: CaixaReport } | { caixa: CaixaDetail }>(`/pdv/caixa/${id}`),
    addTables: (labels: string[]) =>
      send<{ tables: PdvTable[] }>('POST', '/pdv/tables', { labels }),
    updateTable: (id: string, patch: { label?: string; sort?: number }) =>
      send<{ table: PdvTable }>('PATCH', `/pdv/tables/${id}`, patch),
    tables: () => get<PdvTables>('/pdv/tables'),
    archiveTable: (id: string) => send<PdvTables>('DELETE', `/pdv/tables/${id}`),
    restoreTable: (id: string) => send<PdvTables>('POST', `/pdv/tables/${id}/restore`),
    settings: (patch: { serviceBps?: number; qrOrders?: boolean }) =>
      send<PdvSettings>('PATCH', '/pdv/settings', patch),
    /** a new QR for this table: the printed one stops working at once */
    tableQr: (id: string) => send<{ table: PdvTable }>('POST', `/pdv/tables/${id}/qr`),
  },
};
