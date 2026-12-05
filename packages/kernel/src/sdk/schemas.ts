import {
  boolean,
  category,
  defineBlock,
  defineSection,
  list,
  number,
  product,
  richText,
  select,
  text,
  url,
  type BlockSchema,
  type SectionSchema,
} from '../composition/schema.ts';

// SDK section/block schemas — pure data (no React) so the build plugin can
// publish the catalog in the artifact manifest. Settings are additive-only
// within a Contract major, like slot props. Kernel 1.14: also what the merchant
// admin needs from the Kernel (`@vendua/kernel/sdk-catalog`): section names, the
// default templates, the settings resolver and the editor-preview messages.

export { DEFAULT_TEMPLATES } from './defaults.ts';
export { resolveSettings } from '../composition/schema.ts';
export { PREVIEW_MESSAGE, PREVIEW_QUERY_PARAM } from '../preview-protocol.ts';

export const pageContent = defineSection({
  type: 'sdk:page-content',
  title: 'Conteúdo da página',
  settings: {},
});

export const header = defineSection({
  type: 'sdk:header',
  title: 'Topo da loja',
  settings: {
    brand: text({ max: 60 }),
    logo: url(),
    links: list({ label: text({ max: 40, default: '' }), href: url({ default: '/' }) }, { max: 6 }),
    showStatus: boolean({ default: true }),
    cartLabel: text({ max: 30, default: 'Sacola' }),
  },
  areas: { actions: { accepts: ['badge', 'info'], max: 2 } },
});

export const footer = defineSection({
  type: 'sdk:footer',
  title: 'Rodapé',
  settings: {
    note: text({ max: 160 }),
    showHours: boolean({ default: true }),
    showContacts: boolean({ default: true }),
    links: list({ label: text({ max: 40, default: '' }), href: url({ default: '/' }) }, { max: 8 }),
  },
  areas: { extra: { accepts: ['info', 'social-proof', 'promo'], max: 3 } },
});

export const announcementBar = defineSection({
  type: 'sdk:announcement-bar',
  title: 'Faixa de aviso',
  addable: true,
  settings: {
    text: text({ max: 140, default: '' }),
    href: url(),
    linkLabel: text({ max: 40 }),
    tone: select(['accent', 'surface'], { default: 'accent' }),
  },
});

export const headerCart = defineSection({
  type: 'sdk:header-cart',
  title: 'Botão da sacola',
  settings: {
    label: text({ max: 30, default: 'Sacola' }),
    variant: select(['pill', 'text'], { default: 'pill' }),
  },
});

/** Kernel 1.5 — phones: a sticky "ver sacola" bar with the count and Core's subtotal. */
export const bagBar = defineSection({
  type: 'sdk:bag-bar',
  title: 'Barra da sacola',
  settings: {
    label: text({ max: 30, default: 'Ver sacola' }),
  },
});

export const purchasePanel = defineSection({
  type: 'sdk:purchase-panel',
  title: 'Produto e botão de comprar',
  settings: {
    variant: select(['split', 'compact', 'editorial'], { default: 'split' }),
    /** feature a fixed product (e.g. on home); empty = the route's product */
    product: product(),
    showDescription: boolean({ default: true }),
    addLabel: text({ max: 40, default: 'Adicionar à sacola' }),
    backLabel: text({ max: 40, default: 'Voltar ao catálogo' }),
    soldOutText: text({ max: 80, default: 'Esgotado no momento.' }),
    afterAdd: select(['cart', 'stay'], { default: 'cart' }),
    /** Kernel 1.21 — "Compartilhar": the share sheet with the product's link */
    showShare: boolean({ default: true, label: 'Botão de compartilhar' }),
    /** Kernel 1.21 — "Alguma observação?" for this item ("sem cebola"), carried to the kitchen */
    showNote: boolean({ default: true, label: 'Campo de observação do item' }),
  },
  areas: {
    media: { accepts: ['media', 'badge'], max: 3 },
    'after-price': { accepts: ['purchase-extras', 'badge', 'promo', 'info'], max: 4 },
    'after-cta': { accepts: ['purchase-extras', 'info', 'social-proof'], max: 4 },
  },
});

export const catalogGrid = defineSection({
  type: 'sdk:catalog-grid',
  title: 'Cardápio com fotos',
  addable: true,
  settings: {
    eyebrow: text({ max: 60 }),
    title: text({ max: 80 }),
    intro: text({ max: 240 }),
    variant: select(['grid', 'list'], { default: 'grid' }),
    showSearch: boolean({ default: false }),
    searchLabel: text({ max: 60, default: 'Buscar no cardápio' }),
    showCategoryTabs: boolean({ default: true }),
    allLabel: text({ max: 40, default: 'Tudo' }),
    emptyText: text({ max: 160, default: 'O cardápio ainda está vazio.' }),
    /** Kernel 1.21 — "Vegano", "Sem glúten"… chips, only for diets some product states */
    showDietFilter: boolean({ default: true, label: 'Filtros de dieta' }),
    /** Kernel 1.21 — the category tabs: 'filter' shows one category at a time; 'jump' keeps
     *  the whole menu on the page and scrolls to it, the tab of the category being read lit */
    categoryNav: select(['filter', 'jump'], { default: 'filter', label: 'Abas de categoria' }),
  },
  areas: { 'before-grid': { accepts: ['promo', 'info'], max: 2 } },
});

export const productList = defineSection({
  type: 'sdk:product-list',
  title: 'Vitrine de produtos',
  addable: true,
  settings: {
    eyebrow: text({ max: 60 }),
    title: text({ max: 80 }),
    intro: text({ max: 240 }),
    category: category(),
    /** Kernel 1.36 — `featured`/`new` read the product tags `destaque`/`novidade` (any casing);
     *  `promo` reads the live strike-through price. `auto` lists everything, merchant destaques first. */
    source: select(['auto', 'featured', 'new', 'promo'], {
      default: 'auto',
      label: 'Quais produtos',
    }),
    limit: number({ min: 1, max: 12, default: 4 }),
    variant: select(['grid', 'list'], { default: 'grid' }),
    ctaLabel: text({ max: 40 }),
    ctaHref: url(),
  },
});

export const storeStatus = defineSection({
  type: 'sdk:store-status',
  title: 'Horários e endereço',
  addable: true,
  settings: {
    title: text({ max: 80, default: 'Horários' }),
    showHours: boolean({ default: true }),
    showAddress: boolean({ default: true }),
    variant: select(['card', 'inline'], { default: 'card' }),
  },
});

export const richTextSection = defineSection({
  type: 'sdk:rich-text',
  title: 'Texto',
  addable: true,
  settings: {
    eyebrow: text({ max: 60 }),
    title: text({ max: 120 }),
    body: richText({ max: 4000 }),
  },
});

export const stockCounter = defineBlock({
  type: 'sdk:stock-counter',
  category: 'purchase-extras',
  settings: {
    // Kernel 1.14: ignored — low stock is Core's (the product's own threshold); kept so saved
    // templates stay valid
    threshold: number({
      min: 1,
      max: 50,
      default: 5,
      label: 'Limite (sem efeito: vale o estoque baixo do produto)',
    }),
    showWhenPlenty: boolean({ default: false }),
  },
});

export const notifyMe = defineBlock({
  type: 'sdk:notify-me',
  category: 'purchase-extras',
  settings: {
    title: text({ max: 80, default: 'Esgotou? A gente te avisa quando voltar.' }),
    successText: text({ max: 120, default: 'Pronto! Você recebe uma mensagem quando voltar.' }),
    /** Kernel 1.21 — the store is closed or paused (not the product sold out) */
    storeTitle: text({
      max: 80,
      default: 'Estamos fechados agora. Quer um aviso quando abrir?',
      label: 'Título quando a loja está fechada',
    }),
  },
});

export const promoBadge = defineBlock({
  type: 'sdk:promo-badge',
  category: 'badge',
  settings: {
    text: text({ max: 40, default: '' }),
    tone: select(['accent', 'surface'], { default: 'accent' }),
  },
});

/** Kernel 1.1 — delivery/pickup times from Core (zones + prep time), never computed here. */
export const deliveryEta = defineBlock({
  type: 'sdk:delivery-eta',
  category: 'info',
  settings: {
    showFee: boolean({ default: true }),
    showPickup: boolean({ default: true }),
    /** Kernel 1.21 — "Pedido mínimo R$ 20,00 · grátis acima de R$ 80,00" (Core's zones) */
    showMinOrder: boolean({ default: true, label: 'Mostrar pedido mínimo e entrega grátis' }),
  },
});

/** Kernel 1.2 — the store's Pix key, copia e cola and QR (Core's BR Code). */
export const pixInfo = defineBlock({
  type: 'sdk:pix-info',
  category: 'info',
  settings: {
    title: text({ max: 60, default: 'Pague com Pix' }),
    showQr: boolean({ default: true }),
  },
});

/** Kernel 1.2 — "junte N selos, ganhe X": the store's stamp card, when it runs one. */
export const loyaltyTeaser = defineBlock({
  type: 'sdk:loyalty-teaser',
  category: 'promo',
  settings: {
    text: text({ max: 120, default: '' }),
  },
});

/** Kernel 1.21 — a returning shopper's last order on this device: "Acompanhar pedido #12" while
 *  it runs, "Pedir de novo" once it's done. Nothing on a device with no order. */
export const recentOrder = defineBlock({
  type: 'sdk:recent-order',
  category: 'promo',
  settings: {
    title: text({ max: 60, default: 'Seu último pedido' }),
  },
});

/** Kernel 1.26 — Festa calculada: a card to the party calculator (`/festa`). Nothing while the
 *  store has no party profile. */
export const partyCta = defineBlock({
  type: 'sdk:party-cta',
  category: 'promo',
  settings: {
    title: text({ max: 60, default: 'Vai dar uma festa?' }),
    text: text({ max: 160, default: 'Diga quantas pessoas vêm e a gente calcula tudo.' }),
    cta: text({ max: 30, default: 'Monte sua festa' }),
  },
});

/** Kernel 1.26 — Plano semanal: a card to the store's weekly plans (`/planos`). Nothing while the
 *  store offers none. */
export const plansCta = defineBlock({
  type: 'sdk:plans-cta',
  category: 'promo',
  settings: {
    title: text({ max: 60, default: 'Receba toda semana' }),
    text: text({
      max: 160,
      default: 'Escolha uma cesta e a loja entrega no mesmo dia, toda semana.',
    }),
    cta: text({ max: 30, default: 'Ver os planos' }),
  },
});

export const SDK_SCHEMAS: readonly (SectionSchema | BlockSchema)[] = [
  pageContent,
  header,
  footer,
  announcementBar,
  headerCart,
  bagBar,
  purchasePanel,
  catalogGrid,
  productList,
  storeStatus,
  richTextSection,
  stockCounter,
  notifyMe,
  promoBadge,
  deliveryEta,
  pixInfo,
  loyaltyTeaser,
  recentOrder,
  partyCta,
  plansCta,
];

/** The shape the artifact manifest publishes (template migrations target areas by category). */
export function catalogOf(schemas: readonly (SectionSchema | BlockSchema)[]): Record<
  string,
  {
    areas?: Record<string, { accepts: string[]; max?: number }>;
    order?: string[];
    category?: string;
  }
> {
  const out: Record<
    string,
    {
      areas?: Record<string, { accepts: string[]; max?: number }>;
      order?: string[];
      category?: string;
    }
  > = {};
  for (const s of schemas) {
    if (s.kind === 'block') out[s.type] = { category: s.category };
    else
      out[s.type] = s.areas
        ? {
            areas: Object.fromEntries(
              Object.entries(s.areas).map(([k, a]) => [
                k,
                { accepts: [...a.accepts], ...(a.max !== undefined ? { max: a.max } : {}) },
              ]),
            ),
            order: Object.keys(s.areas),
          }
        : {};
  }
  return out;
}
