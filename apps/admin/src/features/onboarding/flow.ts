import { Clock, ForkKnife, Motorcycle, Storefront, Wallet, type Icon } from '@phosphor-icons/react';

// The onboarding's map: five short screens in four parts of the store, then the finale. Which
// screens a store gets depends on the role (money is the owner's).

export type ScreenId = 'cara' | 'horarios' | 'entrega' | 'pagamento' | 'cardapio' | 'pronto';
/** a screen that asks something (every one but the finale) */
export type QuestionId = Exclude<ScreenId, 'pronto'>;
/** the import from another app: a detour from a screen, not a screen of its own */
export type StepId = ScreenId | 'importar';

/** The part of the store an answer changes: the preview marks it while it's being answered. */
export type Spot =
  'name' | 'logo' | 'color' | 'tagline' | 'hours' | 'how' | 'whatsapp' | 'products' | 'pay';

export type ChapterId = 'cara' | 'atendimento' | 'pagamento' | 'cardapio';

export const CHAPTERS: { id: ChapterId; label: string }[] = [
  { id: 'cara', label: 'A cara da loja' },
  { id: 'atendimento', label: 'Atendimento' },
  { id: 'pagamento', label: 'Pagamento' },
  { id: 'cardapio', label: 'Cardápio' },
];

export interface Screen {
  id: QuestionId;
  chapter: ChapterId;
  label: string;
  Icon: Icon;
  /** what the preview marks as the screen opens */
  spot: Spot;
}

export const SCREENS: Screen[] = [
  { id: 'cara', chapter: 'cara', label: 'A cara da loja', Icon: Storefront, spot: 'logo' },
  {
    id: 'horarios',
    chapter: 'atendimento',
    label: 'WhatsApp e horários',
    Icon: Clock,
    spot: 'hours',
  },
  {
    id: 'entrega',
    chapter: 'atendimento',
    label: 'Retirada e entrega',
    Icon: Motorcycle,
    spot: 'how',
  },
  { id: 'pagamento', chapter: 'pagamento', label: 'Como você recebe', Icon: Wallet, spot: 'pay' },
  {
    id: 'cardapio',
    chapter: 'cardapio',
    label: 'Seu cardápio',
    Icon: ForkKnife,
    spot: 'products',
  },
];

export const screensFor = (owner: boolean): ScreenId[] => [
  ...SCREENS.map((x) => x.id).filter((x) => owner || x !== 'pagamento'),
  'pronto',
];

// Steps of the earlier wizards (one question per screen, then four screens), as Core may still hold
// them (where a store stopped) and as links carry them (`/bem-vindo?passo=whatsapp`): each lands on
// the screen that asks it now. `horarios` and `entrega` are screens again, so they need no alias.
const LEGACY: Record<string, ScreenId> = {
  oi: 'cara',
  tipo: 'cara',
  importar: 'cara',
  nome: 'cara',
  logo: 'cara',
  cores: 'cara',
  frase: 'cara',
  atendimento: 'horarios',
  whatsapp: 'horarios',
  endereco: 'entrega',
  como: 'entrega',
  retirada: 'entrega',
  formas: 'pagamento',
  pix: 'pagamento',
  mercadopago: 'pagamento',
  produtos: 'cardapio',
};

/** A saved place or a `?passo=` link as one of this store's screens (null when it names none). */
export function screenOf(v: unknown, screens: ScreenId[]): ScreenId | null {
  if (typeof v !== 'string') return null;
  const x = (screens as string[]).includes(v)
    ? (v as ScreenId)
    : Object.hasOwn(LEGACY, v)
      ? LEGACY[v]!
      : SCREENS.find((s) => s.id === v)?.id;
  if (!x) return null;
  // a manager has no payments screen: what it asked is the owner's
  return screens.includes(x) ? x : 'pronto';
}

/** Where a saved place reopens an unfinished setup. Core keeps one place per store, so a manager may
 *  find the owner's payments screen in it: they carry on from the menu, not from the finale. */
export function resumeAt(v: unknown, screens: ScreenId[]): ScreenId | null {
  const x = screenOf(v, screens);
  return x === 'pronto' && v !== 'pronto' ? 'cardapio' : x;
}
