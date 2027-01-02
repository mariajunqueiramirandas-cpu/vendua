import { localNow, todayHours } from '@vendua/kernel/rules';
import type { SpecialDay } from '../../lib/api.ts';
import { hhmm } from '../../lib/format.ts';
import { fromWeek, type WeekModel } from '../../ui/TimeRangeField.tsx';
import type { Spot } from './flow.ts';

// The store as it's being answered, before anything is saved: what the live preview draws, from
// signup's first letter to the finale.

export type Item = { id: string; name: string; priceCents: number; imageUrl: string | null };

export interface Draft {
  name: string;
  tagline: string;
  logoUrl: string | null;
  week: WeekModel;
  pickup: boolean;
  delivery: boolean;
  /** the store's main colour (appearance tokens), null until chosen */
  accent: string | null;
  onAccent: string | null;
  /** there's a WhatsApp for customers */
  whatsapp: boolean;
  /** minutes to get an order ready, once it's known */
  prep: number | null;
  /** payment method ids the customer will see */
  methods: readonly string[];
  /** the product being typed: it's on the menu before it's saved */
  adding: { name: string; priceCents: number | null; imageUrl: string | null } | null;
}

export const BLANK: Draft = {
  name: '',
  tagline: '',
  logoUrl: null,
  week: Array.from({ length: 7 }, () => []),
  pickup: false,
  delivery: false,
  accent: null,
  onAccent: null,
  whatsapp: false,
  prep: null,
  methods: [],
  adding: null,
};

/** What the preview needs beside the draft. */
export interface StoreLook {
  draft: Draft;
  products: Item[];
  /** the store's: "today" is its day, not the phone's */
  timeZone: string;
  specialDays: SpecialDay[];
  /** the store's address, without https:// */
  url: string;
  /** sketched dishes until real ones exist (from what the store sells) */
  examples: readonly string[];
}

const minutes = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** "Aberto agora, até 19h", "Hoje, 18h–23h" or "Fechado hoje" on the store's own clock; null while
 *  there are no hours. */
export function statusOf(
  week: WeekModel,
  timeZone: string,
  specialDays: SpecialDay[],
): { open: boolean; label: string; when: string } | null {
  if (!week.some((d) => d.length)) return null;
  const today = todayHours({ timezone: timeZone, windows: fromWeek(week), specialDays }).windows;
  const now = localNow(timeZone).minutes;
  const on = today.find((w) => {
    const o = minutes(w.open);
    const c = minutes(w.close);
    return now >= o && (c <= o || now < c);
  });
  if (on) return { open: true, label: 'Aberto agora', when: `até ${hhmm(on.close)}` };
  return today.length
    ? {
        open: false,
        label: 'Hoje',
        when: today.map((h) => `${hhmm(h.open)}–${hhmm(h.close)}`).join(', '),
      }
    : { open: false, label: 'Fechado hoje', when: '' };
}

const METHOD_WORD: Record<string, string> = {
  pix: 'Pix',
  card_online: 'cartão no site',
  card_on_delivery: 'cartão',
  cash: 'dinheiro',
  meal_voucher: 'vale',
};

/** The methods in the order a customer reads them; the store's own ones go unnamed here. */
export const methodWords = (methods: readonly string[]) =>
  Object.keys(METHOD_WORD)
    .filter((m) => methods.includes(m))
    .map((m) => METHOD_WORD[m]!);

const listed = (xs: string[]) =>
  xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} e ${xs[xs.length - 1]}`;
const upper = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);

/** The strip's line under the store's name: what the open question is changing, or else the phrase,
 *  today's hours or the address. */
export function lineOf(v: StoreLook, spot: Spot | null): string {
  const { draft: d, products } = v;
  const s = statusOf(d.week, v.timeZone, v.specialDays);
  const status = s ? `${s.label}${s.when ? `${s.open ? ', ' : ': '}${s.when}` : ''}` : null;
  const how = [d.pickup ? 'retirada' : null, d.delivery ? 'entrega' : null].filter(
    (x): x is string => !!x,
  );
  const n = products.length;
  const adding = d.adding?.name.trim();
  const now =
    spot === 'hours' || spot === 'whatsapp'
      ? status
      : spot === 'how'
        ? how.length
          ? `${upper(listed(how))}${d.prep ? `, pronto em ${d.prep} min` : ''}`
          : null
        : spot === 'pay'
          ? upper(listed(methodWords(d.methods))) || null
          : spot === 'products'
            ? adding || (n ? `${n} ${n === 1 ? 'produto' : 'produtos'} no cardápio` : null)
            : null;
  return now ?? (d.tagline.trim() || (spot === 'name' ? v.url : (status ?? v.url)));
}
