import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  BlockArea,
  boolean,
  cardState,
  category,
  defineSection,
  number,
  priceDisplay,
  select,
  text,
  url,
  useMenu,
  usePageContext,
  type CatalogProduct,
  type SectionProps,
} from '@vendua/kernel';
import { ProductCard } from './_shared/ProductCard.tsx';
import { Reveal } from './_shared/Reveal.tsx';
import { Skeleton } from './_shared/Skeleton.tsx';

// Product showcase: a heading row, then cards — numbered "ficha" cards or captioned feature cards.
export const schema = defineSection({
  type: 'store:showcase',
  title: 'Vitrine',
  addable: true,
  settings: {
    eyebrow: text({ max: 60 }),
    title: text({ max: 80 }),
    lede: text({ max: 240 }),
    category: category(),
    source: select(['auto', 'featured', 'new', 'promo'], {
      default: 'auto',
      label: 'Quais produtos',
    }),
    limit: number({ min: 1, max: 8, default: 4 }),
    numbered: boolean({ default: true }),
    cardCaption: text({ max: 30 }),
    cardCta: text({ max: 30 }),
    ctaLabel: text({ max: 40 }),
    ctaHref: url(),
    /** larger, horizontal cards — for kits and combos */
    feature: boolean({ default: false }),
  },
  areas: { 'before-grid': { accepts: ['promo', 'info'], max: 1 } },
});

type ShowcaseSource = 'auto' | 'featured' | 'new' | 'promo';

const inShowcaseSource = (p: CatalogProduct, source: ShowcaseSource) => {
  if (source === 'featured') return (p.tags ?? []).some((t) => t.toLowerCase() === 'destaque');
  if (source === 'new') return (p.tags ?? []).some((t) => t.toLowerCase() === 'novidade');
  if (source === 'promo') return priceDisplay(p).form === 'promo';
  return true;
};

const isFeatured = (p: CatalogProduct) =>
  (p.tags ?? []).some((t) => t.toLowerCase() === 'destaque');

const featuredFirst = (a: CatalogProduct, b: CatalogProduct) =>
  Number(!isFeatured(a)) - Number(!isFeatured(b));

export default function Showcase({ settings: s }: SectionProps<typeof schema>) {
  const { categories, loading } = useMenu();
  const { params } = usePageContext();
  const pool = s.category
    ? (categories.find((c) => c.slug === s.category)?.products ?? [])
    : categories.flatMap((c) => c.products);
  // a showcase sells: only what can be bought today, and never the product already open
  const products = [...pool]
    .filter(
      (p) => p.slug !== params.slug && !cardState(p, null).soldOut && inShowcaseSource(p, s.source),
    )
    .sort((a, b) => (s.source === 'auto' ? featuredFirst(a, b) : 0))
    .slice(0, s.limit);
  if (!loading && products.length === 0) return null;
  const title =
    s.title ??
    (s.source === 'new'
      ? 'Novidades'
      : s.source === 'promo'
        ? 'Promoções'
        : s.source === 'featured'
          ? 'Destaques'
          : undefined);
  const spotlight =
    s.source === 'new'
      ? 'novo na vitrine'
      : s.source === 'promo'
        ? 'preço bom agora'
        : s.source === 'featured'
          ? 'escolha da casa'
          : 'vitrine de hoje';

  return (
    <section className="container showcase" data-source={s.source}>
      <Reveal className="section-head section-head--row">
        <div>
          {s.eyebrow ? <p className="eyebrow">{s.eyebrow}</p> : null}
          {title ? <h2 className="display display-lg">{title}</h2> : null}
          {s.lede ? <p className="lede">{s.lede}</p> : null}
        </div>
        {s.ctaLabel && s.ctaHref ? (
          s.ctaHref.startsWith('/') && !s.ctaHref.startsWith('//') ? (
            <Link to={s.ctaHref} className="link-arrow">
              {s.ctaLabel} <ArrowRight size={16} aria-hidden="true" />
            </Link>
          ) : (
            <a
              href={s.ctaHref}
              className="link-arrow"
              {...(/^https?:\/\//i.test(s.ctaHref)
                ? { target: '_blank', rel: 'noopener noreferrer' }
                : {})}
            >
              {s.ctaLabel} <ArrowRight size={16} aria-hidden="true" />
            </a>
          )
        ) : null}
      </Reveal>
      <BlockArea name="before-grid" />
      {loading && products.length === 0 ? (
        <div className="card-grid" aria-busy="true" aria-label="Carregando destaques">
          {Array.from({ length: s.limit }, (_, i) => (
            <div key={i}>
              <Skeleton style={{ aspectRatio: '1', width: '100%', borderRadius: 24 }} />
              <div style={{ paddingTop: 14, display: 'grid', gap: 8 }}>
                <Skeleton style={{ height: 22, width: '75%' }} />
                <Skeleton style={{ height: 14, width: '40%' }} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <Reveal as="ol" className={`card-grid${s.feature ? ' card-grid--feature' : ''}`}>
          {products.map((p, i) => (
            <ProductCard
              key={p.id}
              product={p}
              feature={s.feature}
              number={s.numbered ? String(i + 1).padStart(2, '0') : undefined}
              eyebrow={s.cardCaption}
              cta={s.cardCta}
              badge={
                i === 0 && !s.feature
                  ? s.source === 'auto' && isFeatured(p)
                    ? 'escolha da casa'
                    : spotlight
                  : undefined
              }
            />
          ))}
        </Reveal>
      )}
    </section>
  );
}
