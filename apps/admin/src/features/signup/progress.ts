import type { PayNext, StoreRef } from '../../lib/api.ts';

// Signup memory on this device, so a refresh (or iOS killing the tab while the merchant reads
// the WhatsApp code) never loses the answers. The answers live in localStorage; the signup
// token, which can create a store for this phone, only in sessionStorage (this tab).

export type StepId =
  | 'loja'
  | 'voce'
  | 'codigo'
  | 'existente'
  | 'pagamento'
  | 'cartao'
  | 'confirmando'
  | 'pix'
  | 'pronto';

export interface Draft {
  step: StepId;
  planId: string | null;
  storeName: string;
  slug: string;
  /** the merchant edited the address by hand: stop deriving it from the name */
  slugTouched: boolean;
  /** what the store sells (features/onboarding/segments.ts) — tunes the onboarding */
  segment: string | null;
  ownerName: string;
  email: string;
  /** CPF or CNPJ, as typed (masked); Core checks it */
  document: string;
  phone: string | null;
  codeSentAt: number | null;
  codeExpiresAt: number | null;
  method: 'pix' | 'card';
  /** signing up with an access code instead of paying (the code itself is never saved) */
  byCode: boolean;
  /** a signup coupon the owner applied (or the site's ?cupom=); Core checks it again at the end */
  coupon: string | null;
  /** a referral link's code (?indica= a store's address, ?parceiro= a partner's code) */
  referral?: string | null;
  salesLead?: string | null;
  attribution?:
    { source?: string; medium?: string; campaign?: string; referrer?: string } | undefined;
  /** after POST /signup: the store exists and this device is signed in to it */
  created: {
    store: StoreRef;
    next: PayNext;
    /** the card hand-off already sent them to Mercado Pago once: don't bounce them again */
    handedOff?: boolean;
  } | null;
}

export const EMPTY: Draft = {
  step: 'loja',
  planId: null,
  storeName: '',
  slug: '',
  slugTouched: false,
  segment: null,
  ownerName: '',
  email: '',
  document: '',
  phone: null,
  codeSentAt: null,
  codeExpiresAt: null,
  method: 'pix',
  byCode: false,
  coupon: null,
  referral: null,
  salesLead: null,
  created: null,
};

const LEGACY: Record<string, StepId> = { plano: 'loja', tipo: 'loja', whatsapp: 'voce' };

const KEY = 'vendua-signup';
const TOKEN = 'vendua-signup-token';
// an unfinished signup is kept 30 minutes from its last answer (the owner's call), as long as
// Core's signup token lasts: after that the flow starts over
export const MAX_AGE = 30 * 60_000;

export function loadDraft(): Draft {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as (Draft & { at?: number }) | null;
    if (raw && typeof raw.step === 'string' && Date.now() - (raw.at ?? 0) < MAX_AGE) {
      const { at: _at, ...d } = raw;
      // a draft from the longer flow (a plan first, the WhatsApp on its own screen)
      const step = (LEGACY[d.step as string] ?? d.step) as StepId;
      return { ...EMPTY, ...d, step };
    }
  } catch {
    /* private mode or a bad value: start over */
  }
  // an abandoned draft holds the owner's CPF/CNPJ and contacts: gone once it can't be resumed
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  return EMPTY;
}

/** At boot, on any screen: a signup abandoned on a shared device doesn't wait for /comecar. */
export function dropStaleDraft() {
  try {
    if (localStorage.getItem(KEY) !== null) loadDraft();
  } catch {
    /* ignore */
  }
}

export function saveDraft(d: Draft) {
  try {
    // once the store exists Core holds the CPF/CNPJ, and nothing here sends it again
    const kept = d.created ? { ...d, document: '' } : d;
    localStorage.setItem(KEY, JSON.stringify({ ...kept, at: Date.now() }));
  } catch {
    /* private mode: the flow lives in memory only */
  }
}

export function clearDraft() {
  try {
    localStorage.removeItem(KEY);
    sessionStorage.removeItem(TOKEN);
  } catch {
    /* ignore */
  }
}

export interface Verified {
  token: string;
  phone: string;
  existingStores: StoreRef[];
  /** this phone never had a free trial (one per owner) */
  trialEligible?: boolean;
}

export function loadToken(phone: string | null): Verified | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(TOKEN) ?? 'null') as Verified | null;
    return v && v.phone === phone ? v : null;
  } catch {
    return null;
  }
}

export function saveToken(v: Verified | null) {
  try {
    if (v) sessionStorage.setItem(TOKEN, JSON.stringify(v));
    else sessionStorage.removeItem(TOKEN);
  } catch {
    /* ignore */
  }
}

/** The step right after the store is created: pay by card or Pix, or (access code) the welcome —
 *  the team confirms that payment. */
export function afterCreate(next: PayNext): StepId {
  return next.kind === 'card' ? 'cartao' : next.kind === 'pix' ? 'pix' : 'pronto';
}

/** the store opened on a free trial: open now, first charge at `endsAt` */
export const trialOf = (next: PayNext | undefined) => (next?.kind === 'trial' ? next.endsAt : null);

/** The card hand-off is out at Mercado Pago: its return (`?assinatura=retorno`) belongs here. */
export function awaitingCardReturn(): boolean {
  const d = loadDraft();
  return !!d.created && d.created.next.kind === 'card' && d.step !== 'pronto';
}
