import { useId, useMemo } from 'react';
import {
  category,
  defineSection,
  number,
  priceDisplay,
  select,
  text,
  useCatalog,
  useCopy,
  usePageContext,
  type CatalogProduct,
  type SectionProps,
} from '@vendua/kernel';
import { DishCard, type DishLabels } from './_shared/Dish.tsx';

// A swipeable row of dishes: the store's highlights on the home page, "peça também" under a product.
export const schema = defineSection({
  type: 'store:menu-rail',
  title: 'Vitrine',
  addable: true,
  settings: {
    title: text({ max: 60 }),
    category: category(),
    source: select(['auto', 'featured', 'new', 'promo'], {
      default: 'auto',
      label: 'Quais produtos',
    }),
    limit: number({ min: 2, max: 12, default: 8 }),
    addLabel: text({ max: 30, default: 'adicionar' }),
    soldOutLabel: text({ max: 30, default: 'esgotado' }),
    lowStockLabel: text({ max: 30, default: 'restam' }),
    preorderLabel: text({ max: 30, default: 'sob encomenda' }),
    inBagLabel: text({ max: 30, default: '' }),
    allInBagLabel: text({ max: 30, default: '' }),
  },
});

type RailSource = 'auto' | 'featured' | 'new' | 'promo';

const inRailSource = (p: CatalogProduct, source: RailSource) => {
  if (source === 'featured') return (p.tags ?? []).some((t) => t.toLowerCase() === 'destaque');
  if (source === 'new') return (p.tags ?? []).some((t) => t.toLowerCase() === 'novidade');
  if (source === 'promo') return priceDisplay(p).form === 'promo';
  return true;
};

const isFeatured = (p: CatalogProduct) =>
  (p.tags ?? []).some((t) => t.toLowerCase() === 'destaque');

const featuredFirst = (a: CatalogProduct, b: CatalogProduct) =>
  Number(!isFeatured(a)) - Number(!isFeatured(b));

export default function MenuRail({ settings: s }: SectionProps<typeof schema>) {
  const { categories } = useCatalog();
  const { params } = usePageContext();
  const { vocabulary } = useCopy();
  const titleId = useId();

  // one of each category first, so the rail shows the range of the menu; photos lead
  const picks = useMemo(() => {
    const pool = categories
      .filter((c) => !s.category || c.slug === s.category)
      .map((c) => ({
        name: c.name,
        products: c.products
          .filter(
            (p) => p.status === 'active' && p.slug !== params.slug && inRailSource(p, s.source),
          )
          .sort(
            (a, b) =>
              (s.source === 'auto' ? featuredFirst(a, b) : 0) ||
              Number(!a.imageUrl) - Number(!b.imageUrl),
          ),
      }));
    const rounds: { product: (typeof pool)[number]['products'][number]; category: string }[] = [];
    for (let i = 0; pool.some((c) => c.products[i]); i++)
      for (const c of pool)
        if (c.products[i]) rounds.push({ product: c.products[i]!, category: c.name });
    const ordered =
      s.source === 'auto'
        ? [
            ...rounds.filter((x) => isFeatured(x.product)),
            ...rounds.filter((x) => !isFeatured(x.product)),
          ]
        : rounds;
    return ordered.slice(0, s.limit);
  }, [categories, s.category, s.source, s.limit, params.slug]);

  if (picks.length === 0) return null;

  const title =
    s.title ??
    (s.source === 'new' ? 'Novidades' : s.source === 'promo' ? 'Promoções' : 'Destaques');
  const note =
    s.source === 'new'
      ? 'recém-saído da cozinha'
      : s.source === 'promo'
        ? 'por tempo limitado'
        : s.source === 'featured'
          ? 'escolha da confeitaria'
          : 'a seleção de hoje';

  const labels: DishLabels = {
    add: s.addLabel,
    soldOut: s.soldOutLabel,
    lowStock: s.lowStockLabel,
    preorder: s.preorderLabel,
    inBag: s.inBagLabel || vocabulary.inBag,
    allInBag: s.allInBagLabel || `tudo ${vocabulary.inBag}`,
  };

  return (
    <section className="rail" data-source={s.source} aria-labelledby={titleId}>
      <div className="rail-case">
        <div className="rail-head">
          <p className="rail-note">{note}</p>
          <h2 id={titleId} className="rail-title">
            {title}
          </h2>
        </div>
        <ol className="rail-list">
          {picks.map(({ product, category: c }) => (
            <DishCard key={product.id} product={product} category={c} labels={labels} />
          ))}
        </ol>
      </div>
    </section>
  );
}
