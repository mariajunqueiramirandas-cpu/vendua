import { Check, ChevronRight, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  AddToCart,
  ProductImage,
  ProductLink,
  priceDisplay,
  priceWords,
  productAnchor,
  useCardState,
  useStore,
  type CardState,
  type CatalogProduct,
  type PriceDisplay,
} from '@vendua/kernel';
import { dietaryBadges } from '@vendua/kernel/rules';
import { DishArt, dishOf } from './DishArt.tsx';
import { Price } from './Price.tsx';
import { useInBag } from './useInBag.ts';

export interface DishLabels {
  add: string;
  soldOut: string;
  lowStock: string;
  preorder: string;
  inBag: string;
  allInBag: string;
}

interface DishProps {
  product: CatalogProduct;
  category?: string | undefined;
  labels: DishLabels;
}

function useDish(p: CatalogProduct) {
  const card = useCardState(p);
  const inBag = useInBag(p.id);
  // counts adds, so every tap replays the "+1" even while the last one is still showing
  const [adds, setAdds] = useState(0);
  const [added, setAdded] = useState(false);
  useEffect(() => {
    if (!added) return;
    const t = setTimeout(() => setAdded(false), 1400);
    return () => clearTimeout(t);
  }, [added, adds]);
  // AddToCart already gives the haptic tick
  const onAdded = () => {
    setAdds((n) => n + 1);
    setAdded(true);
  };
  return { card, inBag, adds, added, onAdded };
}

type DishState = ReturnType<typeof useDish>;

const merchTag = (p: CatalogProduct) => {
  const tags = (p.tags ?? []).map((t) => t.toLowerCase());
  if (tags.includes('novidade')) return 'novo';
  if (tags.includes('destaque')) return 'destaque';
  return null;
};

function Media({
  p,
  category,
  d,
  labels,
  sizes,
}: {
  p: CatalogProduct;
  category: string | undefined;
  d: DishState;
  labels: DishLabels;
  sizes: string;
}) {
  return (
    // the photo morphs into the product page's picture (data-vt-dst on store:dish-media)
    <span className="dish-media" data-vt-src={`product:${p.slug}`}>
      <ProductImage
        product={p}
        alt=""
        width={176}
        height={176}
        sizes={sizes}
        fallback={<DishArt dish={p.kind === 'combo' ? 'box' : dishOf(p.name, category)} />}
      />
      {d.card.soldOut ? <span className="dish-stamp">{labels.soldOut}</span> : null}
      {d.inBag > 0 ? (
        <span key={d.inBag} className="dish-inbag" aria-label={`${d.inBag} ${labels.inBag}`}>
          {d.inBag}
        </span>
      ) : null}
    </span>
  );
}

// the Kernel picks the one badge; the words are the menu's
function Tags({
  p,
  card,
  shown,
  diets,
  labels,
}: {
  p: CatalogProduct;
  card: CardState;
  shown: PriceDisplay;
  diets: string[];
  labels: DishLabels;
}) {
  const merch = merchTag(p);
  const promo = shown.promoLabel ?? (shown.form === 'promo' ? 'promoção' : null);
  let primary = null;
  switch (card.badge) {
    case 'sold-out':
      primary = card.scheduleLabel ? <span className="dish-tag">{card.scheduleLabel}</span> : null;
      break;
    case 'all-in-bag':
      primary = <span className="dish-tag">{labels.allInBag}</span>;
      break;
    case 'low-stock':
      primary = (
        <span className="dish-tag" data-tone="spark">
          {labels.lowStock}
          {card.stockLeft ? ` ${card.stockLeft}` : ''}
        </span>
      );
      break;
    case 'preorder':
      primary = <span className="dish-tag">{labels.preorder}</span>;
      break;
  }
  return (
    <>
      {merch ? <span className="dish-tag">{merch}</span> : null}
      {promo ? (
        <span className="dish-tag" data-tone="spark">
          {promo}
        </span>
      ) : null}
      {primary}
      {diets.map((tag) => (
        <span key={tag} className="dish-tag">
          {tag}
        </span>
      ))}
    </>
  );
}

function AddButton({ p, d, labels }: { p: CatalogProduct; d: DishState; labels: DishLabels }) {
  if (d.card.soldOut) return null;
  // everything left is already in the sacola: say so rather than offer a dead "+"
  if (d.card.allInBag)
    return (
      <span className="dish-add" data-kind="full" aria-hidden="true">
        <Check size={20} strokeWidth={2.6} />
      </span>
    );
  if (!d.card.canQuickAdd)
    return (
      <span className="dish-add" data-kind="choose" aria-hidden="true">
        <ChevronRight size={20} strokeWidth={2.4} />
      </span>
    );
  return (
    <AddToCart product={p} asChild onAdded={d.onAdded}>
      <button
        type="button"
        className="dish-add"
        data-added={d.added || undefined}
        aria-label={`${labels.add}: ${p.name}`}
      >
        <span className="dish-add-icon" key={d.added ? `ok${d.adds}` : 'plus'}>
          {d.added ? (
            <Check size={20} strokeWidth={2.6} aria-hidden="true" />
          ) : (
            <Plus size={20} strokeWidth={2.6} aria-hidden="true" />
          )}
        </span>
        {d.added ? (
          <span key={d.adds} className="dish-plus1" aria-hidden="true">
            +1
          </span>
        ) : null}
      </button>
    </AddToCart>
  );
}

// Core's price in the form the Kernel decides: "a partir de", "de … por …" or plain
function DishPrice({ shown }: { shown: PriceDisplay }) {
  if (shown.form === 'pending') return <span className="dish-price">Preço sob consulta</span>;
  if (shown.form === 'from')
    return (
      <span className="dish-price">
        <span className="price-cur">a partir de</span> <Price cents={shown.cents} />
      </span>
    );
  if (shown.struckCents !== null)
    return (
      <span className="dish-price">
        <s className="dish-struck" aria-hidden="true">
          <Price cents={shown.struckCents} />
        </s>{' '}
        <Price cents={shown.cents} />
      </span>
    );
  return <Price cents={shown.cents} className="dish-price" />;
}

function useLinkLabel(
  p: CatalogProduct,
  shown: PriceDisplay,
  d: DishState,
  diets: string[],
  labels: DishLabels,
) {
  const { store } = useStore();
  const parts = [p.name, priceWords(shown, store?.currency)];
  const merch = merchTag(p);
  if (merch) parts.push(merch);
  if (shown.promoLabel) parts.push(shown.promoLabel);
  else if (shown.form === 'promo') parts.push('promoção');
  if (d.card.soldOut) parts.push(labels.soldOut);
  else if (d.card.allInBag) parts.push(labels.allInBag);
  else if (d.card.badge === 'low-stock')
    parts.push(`${labels.lowStock}${d.card.stockLeft ? ` ${d.card.stockLeft}` : ''}`);
  else if (d.card.badge === 'preorder') parts.push(labels.preorder);
  if (diets.length) parts.push(...diets);
  if (d.inBag) parts.push(`${d.inBag} ${labels.inBag}`);
  return parts.join(', ');
}

/** A menu line: words on the left, the dish on the right, one-tap add on the photo's corner. */
export function DishRow({ product: p, category, labels }: DishProps) {
  const d = useDish(p);
  const shown = priceDisplay(p);
  const diets = dietaryBadges(p).map((badge) => badge.label);
  const label = useLinkLabel(p, shown, d, diets, labels);
  return (
    // the Kernel scrolls a #produto-<slug> link here and marks it data-target for a moment
    <li
      id={productAnchor(p.slug)}
      className="dish"
      data-soldout={d.card.soldOut || undefined}
      data-inbag={d.inBag > 0 || undefined}
    >
      <ProductLink product={p} asChild>
        <a className="dish-link" aria-label={label}>
          <span className="dish-text">
            <span className="dish-name">{p.name}</span>
            {p.description ? <span className="dish-desc">{p.description}</span> : null}
            <span className="dish-foot">
              <DishPrice shown={shown} />
              <Tags p={p} card={d.card} shown={shown} diets={diets} labels={labels} />
            </span>
          </span>
          <Media
            p={p}
            category={category}
            d={d}
            labels={labels}
            sizes="(min-width: 880px) 120px, 104px"
          />
        </a>
      </ProductLink>
      <AddButton p={p} d={d} labels={labels} />
    </li>
  );
}

/** The same dish as a small upright card, for rails of highlights. */
export function DishCard({ product: p, category, labels }: DishProps) {
  const d = useDish(p);
  const shown = priceDisplay(p);
  const diets = dietaryBadges(p).map((badge) => badge.label);
  const label = useLinkLabel(p, shown, d, diets, labels);
  return (
    <li
      className="dish-card"
      data-soldout={d.card.soldOut || undefined}
      data-inbag={d.inBag > 0 || undefined}
    >
      <ProductLink product={p} asChild>
        <a className="dish-card-link" aria-label={label}>
          <Media
            p={p}
            category={category}
            d={d}
            labels={labels}
            sizes="(min-width: 768px) 176px, 148px"
          />
          <span className="dish-card-text">
            <span className="dish-name">{p.name}</span>
            <span className="dish-foot">
              <DishPrice shown={shown} />
              <Tags p={p} card={d.card} shown={shown} diets={diets} labels={labels} />
            </span>
          </span>
        </a>
      </ProductLink>
      <AddButton p={p} d={d} labels={labels} />
    </li>
  );
}
