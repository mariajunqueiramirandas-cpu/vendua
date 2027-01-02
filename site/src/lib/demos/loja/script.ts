// The onboarding's words, from the admin's own setup (apps/admin/src/features/onboarding): its four
// parts in order (flow.ts CHAPTERS; Atendimento is two short screens there, one here), their titles and
// hints, the praise Duá says on the way out, and what a store of sweets starts with (segments.ts).

export type PartId = 'cara' | 'atendimento' | 'pagamento' | 'cardapio';
export type StepId = PartId | 'pronto';
export type Accent = 'caramelo' | 'floresta' | 'vinho';
export type Days = 'sab' | 'todos' | 'tdom';
export type Pay = 'pix' | 'card' | 'cash' | 'meal';
export type Cat = 'inteiros' | 'fatias' | 'encomendas';

export const NAME = 'Bolos da Nena';
export const URL = 'bolosdanena.vendua.com.br';

export const PARTS: { id: PartId; label: string; title: string; hint: string }[] = [
  {
    id: 'cara',
    label: 'A cara da loja',
    title: 'A cara da loja',
    hint: 'A cor e uma frase: é o que o cliente vê primeiro.',
  },
  {
    id: 'atendimento',
    label: 'Atendimento',
    title: 'Como você atende',
    hint: 'Já deixei o que costuma funcionar para lojas como a sua. Confira e ajuste.',
  },
  {
    id: 'pagamento',
    label: 'Pagamento',
    title: 'Como você recebe',
    hint: 'Marque o que você aceita: o site só mostra essas opções.',
  },
  {
    id: 'cardapio',
    label: 'Cardápio',
    title: 'Seu cardápio',
    hint: 'Toque no que entra no cardápio.',
  },
];

type Opt<T> = { id: T; label: string };

// the admin's colour presets (appearance/Colors.tsx PRESETS), three of them
export const ACCENTS: Opt<Accent>[] = [
  { id: 'floresta', label: 'floresta' },
  { id: 'caramelo', label: 'caramelo' },
  { id: 'vinho', label: 'vinho' },
];
export const TAGLINES = ['Feito com carinho', 'Doce que abraça', 'Sobremesa de vó'];
/** `short` is how the storefront says it */
export const DAYS: (Opt<Days> & { short: string })[] = [
  { id: 'sab', label: 'Segunda a sábado', short: 'Seg a sáb' },
  { id: 'todos', label: 'Todos os dias', short: 'Todo dia' },
  { id: 'tdom', label: 'Terça a domingo', short: 'Ter a dom' },
];
export const HOURS = '10h às 19h';
export const PAYS: (Opt<Pay> & { short: string })[] = [
  { id: 'pix', label: 'Pix', short: 'Pix' },
  { id: 'card', label: 'Cartão na entrega', short: 'cartão' },
  { id: 'cash', label: 'Dinheiro', short: 'dinheiro' },
  { id: 'meal', label: 'Vale-refeição', short: 'vale' },
];

// the store's real menu (scripts/assets.ts MENU), a few from each category
export const CATS: Opt<Cat>[] = [
  { id: 'inteiros', label: 'Bolos inteiros' },
  { id: 'fatias', label: 'Fatias do dia' },
  { id: 'encomendas', label: 'Encomendas' },
];

export const PRODUCTS: { cat: Cat; name: string; price: string }[] = [
  { cat: 'inteiros', name: 'Bolo de cenoura com brigadeiro', price: 'R$ 45,00' },
  { cat: 'inteiros', name: 'Bolo de chocolate molhadinho', price: 'R$ 48,00' },
  { cat: 'fatias', name: 'Fatia de cenoura com brigadeiro', price: 'R$ 9,00' },
  { cat: 'inteiros', name: 'Bolo de fubá com goiabada', price: 'R$ 38,00' },
  { cat: 'encomendas', name: 'Bolo de aniversário 2 kg', price: 'R$ 160,00' },
  { cat: 'encomendas', name: 'Kit festa: bolo + 50 docinhos', price: 'R$ 210,00' },
];

export interface Shop {
  accent: Accent;
  tagline: string;
  days: Days;
  pickup: boolean;
  delivery: boolean;
  pays: Pay[];
  cats: Cat[];
}

/** what the setup opens with: nothing starts blank */
export const START: Shop = {
  accent: 'floresta',
  tagline: 'Feito com carinho',
  days: 'sab',
  pickup: true,
  delivery: true,
  pays: ['pix', 'card', 'cash'],
  cats: ['inteiros'],
};
export const DONE: Shop = {
  ...START,
  accent: 'caramelo',
  tagline: 'Sobremesa de vó',
  cats: ['inteiros', 'fatias', 'encomendas'],
};

export const howOf = (s: Shop) =>
  s.pickup && s.delivery ? 'Entrega e retirada' : s.delivery ? 'Entrega' : 'Retirada';
export const daysOf = (s: Shop) => `${DAYS.find((d) => d.id === s.days)!.short}, ${HOURS}`;
export const paysOf = (s: Shop) =>
  PAYS.filter((p) => s.pays.includes(p.id))
    .map((p) => p.short)
    .join(', ');
export const catsOf = (s: Shop) =>
  CATS.filter((c) => s.cats.includes(c.id))
    .map((c) => c.label)
    .join(', ');
