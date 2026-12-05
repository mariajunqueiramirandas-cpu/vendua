import {
  ArrowDown,
  ArrowUp,
  ClipboardText,
  DotsThree,
  DownloadSimple,
  Clock,
  FolderSimplePlus,
  GridFour,
  ListBullets,
  MagnifyingGlass,
  PencilSimple,
  Plus,
  Selection,
  SlidersHorizontal,
  Trash,
  X,
} from '@phosphor-icons/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, ApiError, type BulkBefore, type Category, type Product } from '../../lib/api.ts';
import { money, plural } from '../../lib/format.ts';
import { haptic } from '../../lib/haptics.ts';
import { reducedMotion, SPRING, springEasing } from '../../lib/spring.ts';
import { optimistic, qk, useMutation } from '../../lib/query.ts';
import { Button, IconButton } from '../../ui/Button.tsx';
import { Card } from '../../ui/Card.tsx';
import { cn } from '../../ui/cn.ts';
import { EmptyState, ErrorState, Hint, messageOf } from '../../ui/feedback.tsx';
import { Field, MoneyField, Select, Segmented, TextArea, TextInput } from '../../ui/fields.tsx';
import { Mascote } from '../../ui/Mascote.tsx';
import { PageBody, PageHeader } from '../../ui/Page.tsx';
import { usePreload } from '../../app/routes.ts';
import { MenuSkeleton } from '../../ui/skeletons.tsx';
import { availability, ProductTile } from '../../ui/ProductTile.tsx';
import { outsideNow } from './schedule.ts';
import { readableNames } from '../import/copy.ts';
import { Sheet } from '../../ui/Sheet.tsx';
import { toast } from '../../ui/Toast.tsx';
import {
  BulkCategorySheet,
  BulkMoreSheet,
  BulkLinkOptionsSheet,
  BulkPreorderSheet,
  BulkPriceSheet,
  BulkScheduleSheet,
  BulkStockSheet,
  BulkVehicleSheet,
} from './BulkSheets.tsx';
import { useHeld } from './held.ts';
import { MenuTabs } from './MenuTabs.tsx';
import { mediaUrl } from '../../lib/media.ts';
import { FEATURED_TAG, hasProductTag, NEW_TAG } from '../../lib/merchandising.ts';

type View = 'grade' | 'lista';
type Avail = 'available' | 'sold_out_today' | 'sold_out' | 'hidden';

const AVAIL_LABEL: Record<Avail, string> = {
  available: 'disponível',
  sold_out_today: 'esgotado hoje',
  sold_out: 'esgotado',
  hidden: 'escondido',
};

function readView(): View {
  try {
    return localStorage.getItem('vendua-menu-view') === 'lista' ? 'lista' : 'grade';
  } catch {
    return 'grade';
  }
}

type Filter =
  'todos' | 'disponiveis' | 'esgotados' | 'escondidos' | 'promocao' | 'novidades' | 'destaques';
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'todos', label: 'todos' },
  { value: 'disponiveis', label: 'disponíveis' },
  { value: 'esgotados', label: 'esgotados' },
  { value: 'escondidos', label: 'escondidos' },
  { value: 'promocao', label: 'em promoção' },
  { value: 'novidades', label: 'novidades' },
  { value: 'destaques', label: 'destaques' },
];

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('pt-BR');

const inFilter = (p: Product, f: Filter) => {
  if (f === 'todos') return true;
  if (f === 'promocao') return p.compareAtPriceCents !== null || !!p.promoSchedule;
  if (f === 'novidades') return hasProductTag(p, NEW_TAG);
  if (f === 'destaques') return hasProductTag(p, FEATURED_TAG);
  const a = availability(p);
  return f === 'disponiveis'
    ? a === 'available'
    : f === 'esgotados'
      ? a === 'sold_out'
      : a === 'hidden';
};

type Sheet_ =
  | null
  | 'new'
  | 'category'
  | 'import'
  | 'organize'
  | 'bulk-price'
  | 'bulk-more'
  | 'bulk-category'
  | 'bulk-copy'
  | 'bulk-preorder'
  | 'bulk-vehicle'
  | 'bulk-stock'
  | 'bulk-link-options'
  | 'bulk-schedule';

/** what the toast says after the count; [one, many] when it agrees with it */
type BulkLabel = string | [string, string];
type Bulk = { ids: string[]; action: string; extra?: Record<string, unknown>; label: BulkLabel };

export default function Menu() {
  const { data, error, refetch, isPending } = useQuery({
    queryKey: qk.catalog,
    queryFn: api.catalog,
  });
  const qc = useQueryClient();
  const nav = useNavigate();
  const [view, setView] = useState<View>(readView);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sheet, setSheet] = useState<Sheet_>(null);
  // a category's "ajustar": the bar's changes, over every product in it
  const [scope, setScope] = useState<{ id: string; name: string } | null>(null);
  // search and filter live in the address: back from a product lands on the same list
  const [search, setSearch] = useSearchParams();
  const update = (patch: Record<string, string | null>) =>
    setSearch(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
        return next;
      },
      { replace: true },
    );
  const [q, setQ] = useState(() => search.get('q') ?? '');
  useEffect(() => {
    const t = setTimeout(() => update({ q: q.trim() || null }), 200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  const shownFilter = search.get('mostrar');
  const filter: Filter = FILTERS.some((f) => f.value === shownFilter)
    ? (shownFilter as Filter)
    : 'todos';
  // the "Novo produto" app shortcut and photos shared from the gallery land here
  const shared = search.get('foto') === 'compartilhada';
  const [fromShare, setFromShare] = useState(false);
  useEffect(() => {
    if (search.get('novo') !== '1' && !shared) return;
    setFromShare(shared);
    setSheet('new');
    update({ novo: null, foto: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, shared]);
  const [availFor, setAvailFor] = useState<Product | null>(null);
  const preloadRoute = usePreload();
  const toImport = () => nav('/cardapio/importar');
  // a category deleted a moment ago stays gone while "desfazer" is up
  const { held, hold, cancel } = useHeld();
  const cats = useMemo(() => (data?.categories ?? []).filter((c) => !held.has(c.id)), [data, held]);
  useEffect(() => {
    try {
      localStorage.setItem('vendua-menu-view', view);
    } catch {
      /* ignore */
    }
  }, [view]);

  const setAvail = useMutation({
    mutationFn: (v: { p: Product; to: Avail; silent?: boolean }) =>
      api.updateProduct(v.p.id, { availability: v.to }),
    // the tile flips on tap; the refetch below settles the details (e.g. "hoje" until midnight)
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: qk.catalog });
      const prev = qc.getQueryData<{ categories: Category[] }>(qk.catalog);
      const status: Product['status'] =
        v.to === 'available' ? 'active' : v.to === 'hidden' ? 'archived' : 'sold_out';
      if (prev)
        qc.setQueryData<{ categories: Category[] }>(qk.catalog, {
          ...prev,
          categories: prev.categories.map((c) => ({
            ...c,
            products: c.products.map((p) =>
              p.id === v.p.id ? { ...p, status, liveStatus: status } : p,
            ),
          })),
        });
      return { prev };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(qk.catalog, ctx.prev);
      toast.error(messageOf(e));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: qk.catalog }),
    onSuccess: (r, v) => {
      if (v.silent) return;
      const status = availability(v.p);
      const prev = status === 'sold_out' && v.p.soldOutUntil ? 'sold_out_today' : status;
      toast(
        `${v.p.name}: ${AVAIL_LABEL[v.to]}${r.waitlistWoken ? ` · ${r.waitlistWoken} na lista de espera` : ''}`,
        {
          undo: () =>
            setAvail.mutate({
              p: { ...v.p },
              to: prev,
              silent: true,
            }),
        },
      );
    },
  });
  const done = () => {
    setPicked(new Set());
    setSelecting(false);
    setSheet(null);
    setScope(null);
  };
  // "desfazer" for the bar: Core's own `before` goes back (revert), an apagar is restored
  const undoBulk = useMutation({
    mutationFn: (u: { revert: BulkBefore[] } | { restore: string[] } | { remove: string[] }) =>
      'revert' in u
        ? api.bulkRevert(u.revert)
        : 'remove' in u
          ? api.bulk(u.remove, 'delete')
          : api.bulk(u.restore, 'restore'),
    onSettled: () => void qc.invalidateQueries({ queryKey: qk.catalog }),
    onSuccess: () => toast('Desfeito'),
    onError: (e) => toast.error(messageOf(e)),
  });
  const bulk = useMutation({
    mutationFn: (v: Bulk) => api.bulk(v.ids, v.action, v.extra),
    onMutate: async (v) => {
      const status =
        v.action === 'available'
          ? 'active'
          : v.action === 'hidden'
            ? 'archived'
            : v.action === 'sold_out_today'
              ? 'sold_out'
              : null;
      // price, stock, schedule and category moves are the server's to compute — those wait
      if (!status && v.action !== 'delete') return undefined;
      const ids = new Set(v.ids);
      done();
      return optimistic<{ categories: Category[] }>(qc, qk.catalog, (d) => ({
        ...d,
        categories: d.categories.map((c) => ({
          ...c,
          products:
            v.action === 'delete'
              ? c.products.filter((p) => !ids.has(p.id))
              : c.products.map((p) =>
                  ids.has(p.id) ? { ...p, status: status!, liveStatus: status! } : p,
                ),
        })),
      }));
    },
    onSuccess: (r, v) => {
      void qc.invalidateQueries({ queryKey: qk.catalog });
      done();
      const undo =
        v.action === 'delete'
          ? () => undoBulk.mutate({ restore: v.ids })
          : r.created?.length
            ? () => undoBulk.mutate({ remove: r.created! })
            : r.before?.length
              ? () => undoBulk.mutate({ revert: r.before! })
              : undefined;
      toast(
        `${plural(r.updated, 'produto', 'produtos')}: ${
          typeof v.label === 'string' ? v.label : v.label[r.updated === 1 ? 0 : 1]
        }${r.waitlistWoken ? ` · ${r.waitlistWoken} na lista de espera` : ''}`,
        undo ? { undo } : {},
      );
    },
    onError: (e, _v, ctx) => {
      ctx?.restore();
      const names =
        e instanceof ApiError && e.code === 'PRICE_NOT_POSITIVE'
          ? ((e.details?.products as { name: string }[] | undefined) ?? []).map((p) => p.name)
          : [];
      toast.error(
        names.length
          ? `${names.slice(0, 3).join(', ')} ficaria sem preço. Baixe menos, ou tire da seleção.`
          : messageOf(e),
      );
    },
  });
  // one sheet to the next: the closing one's history entry goes back first (ui/Sheet), or its
  // popstate would close the new one
  const switchSheet = (next: Sheet_) => {
    setSheet(null);
    let opened = false;
    const open = () => {
      if (opened) return;
      opened = true;
      window.removeEventListener('popstate', open);
      setSheet(next);
    };
    window.addEventListener('popstate', open);
    setTimeout(open, 400);
  };
  const run = (action: string, label: BulkLabel, extra?: Record<string, unknown>) =>
    bulk.mutate({ ids: [...picked], action, label, ...(extra ? { extra } : {}) });

  const toggle = (id: string) => {
    // a picked set of its own is no longer "the category"
    setScope(null);
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      haptic.tick();
      return n;
    });
  };

  const all = cats.flatMap((c) => c.products);
  const total = all.length;
  // what the search and the filter leave; dragging to reorder waits for the whole list
  const needle = fold(q.trim());
  const matches = (p: Product) => !needle || fold(p.name).includes(needle);
  const counts = Object.fromEntries(
    FILTERS.map((f) => [f.value, all.filter((p) => matches(p) && inFilter(p, f.value)).length]),
  ) as Record<Filter, number>;
  const narrowed = !!needle || filter !== 'todos';
  const shown = narrowed
    ? cats
        .map((c) => ({
          ...c,
          products: c.products.filter((p) => matches(p) && inFilter(p, filter)),
        }))
        .filter((c) => c.products.length)
    : cats;
  const shownCount = shown.reduce((n, c) => n + c.products.length, 0);
  const pickedProducts = all.filter((p) => picked.has(p.id));
  const clear = () => {
    setQ('');
    update({ q: null, mostrar: null });
  };

  return (
    <PageBody wide>
      <PageHeader
        title="Cardápio"
        subtitle={data ? `${total} produtos em ${cats.length} categorias` : undefined}
        actions={
          <>
            <Button
              variant="secondary"
              icon={<DownloadSimple />}
              onClick={toImport}
              {...preloadRoute('/cardapio/importar')}
            >
              importar
            </Button>
            <Button variant="secondary" icon={<ClipboardText />} onClick={() => setSheet('import')}>
              colar lista
            </Button>
            <Button icon={<Plus weight="bold" />} onClick={() => setSheet('new')}>
              novo produto
            </Button>
          </>
        }
      />
      <MenuTabs />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Segmented
          label="visualização"
          value={view}
          onChange={setView}
          className="w-full sm:w-72"
          options={[
            {
              value: 'grade',
              label: (
                <span className="inline-flex items-center gap-1.5">
                  <GridFour className="size-5" /> fotos
                </span>
              ),
            },
            {
              value: 'lista',
              label: (
                <span className="inline-flex items-center gap-1.5">
                  <ListBullets className="size-5" /> lista
                </span>
              ),
            },
          ]}
        />
        <div className="flex w-full gap-2 sm:ml-auto sm:w-auto">
          <Button
            variant={selecting ? 'primary' : 'ghost'}
            className="flex-1 sm:flex-none"
            icon={selecting ? <X /> : <Selection />}
            onClick={() => {
              setSelecting((v) => !v);
              setPicked(new Set());
            }}
          >
            {selecting ? 'cancelar seleção' : 'selecionar'}
          </Button>
          <Button
            variant="ghost"
            className="flex-1 sm:flex-none"
            icon={<FolderSimplePlus />}
            onClick={() => setSheet('organize')}
          >
            categorias
          </Button>
        </div>
      </div>

      {total > 8 || narrowed ? (
        <div className="mb-5 space-y-3 xl:flex xl:items-center xl:gap-4 xl:space-y-0">
          <div className="min-w-0 xl:max-w-sm xl:flex-1">
            <TextInput
              type="search"
              aria-label="buscar produto"
              placeholder="Buscar produto"
              value={q}
              maxLength={80}
              onChange={(e) => setQ(e.target.value)}
              lead={<MagnifyingGlass className="size-5" />}
            />
          </div>
          <div className="scroll-row -mx-4 px-4 md:-mx-8 md:px-8 xl:mx-0 xl:shrink-0 xl:px-0">
            <div
              role="radiogroup"
              aria-label="mostrar"
              className="flex w-max gap-1 rounded-md bg-sunken p-1"
            >
              {FILTERS.map((f) => {
                const on = f.value === filter;
                return (
                  <button
                    key={f.value}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => {
                      haptic.tick();
                      update({ mostrar: f.value === 'todos' ? null : f.value });
                    }}
                    className={cn(
                      'press t-label flex min-h-11 items-center gap-1.5 rounded-[12px] px-3.5 transition-[color,background-color,box-shadow,scale] duration-(--duration-quick)',
                      on ? 'bg-surface text-ink depth-1' : 'text-muted hover:text-ink',
                    )}
                  >
                    {f.label}
                    <span
                      className={cn(
                        'tnum min-w-6 rounded-full px-1.5 text-center text-[0.75rem] leading-6',
                        // over the sunken track a bg-line pill leaves muted text under 4.5:1
                        on && counts[f.value] > 0
                          ? 'bg-spark text-on-spark'
                          : 'bg-surface text-muted',
                      )}
                    >
                      {counts[f.value]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}

      {cats.length > 1 && !narrowed ? (
        <nav aria-label="categorias" className="scroll-row -mx-4 mb-5 px-4 md:-mx-8 md:px-8">
          <ul className="flex w-max gap-2">
            {cats.map((c) => (
              <li key={c.id}>
                <a
                  href={`#cat-${c.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    document
                      .getElementById(`cat-${c.id}`)
                      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }}
                  className="press t-label inline-flex min-h-11 items-center gap-2 rounded-full bg-surface px-4 ring-1 ring-line-strong hover:bg-hover"
                >
                  {c.name}
                  <span className="tnum text-muted">
                    {c.products.filter((p) => p.status !== 'archived').length}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}

      {narrowed ? (
        shownCount ? (
          <div className="mb-4 flex min-h-11 items-center gap-3 px-1" aria-live="polite">
            <p className="t-body min-w-0 flex-1 text-muted">
              {plural(shownCount, 'produto', 'produtos')}
              {needle ? ` com “${q.trim()}”` : ''}
              {filter !== 'todos' ? ` · ${FILTERS.find((f) => f.value === filter)!.label}` : ''}
            </p>
            <Button variant="ghost" size="sm" icon={<X />} onClick={clear}>
              limpar
            </Button>
          </div>
        ) : null
      ) : (
        <Hint id="menu-longpress" className="mb-5">
          Segure uma foto para arrastar e mudar a ordem. No modo lista, toque na disponibilidade
          para marcar “esgotado hoje”.
        </Hint>
      )}

      {error && !data ? (
        <ErrorState error={error} retry={() => void refetch()} />
      ) : isPending ? (
        <MenuSkeleton />
      ) : !cats.length ? (
        <EmptyState
          art={<Mascote pose="catalogo" />}
          title="Seu cardápio está vazio"
          body="Já vende em outro app de cardápio? Traga tudo de lá. Ou comece criando uma categoria, como “Doces” ou “Lanches”."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button
                icon={<DownloadSimple />}
                onClick={toImport}
                {...preloadRoute('/cardapio/importar')}
              >
                importar de outro app
              </Button>
              <Button
                variant="secondary"
                icon={<FolderSimplePlus />}
                onClick={() => setSheet('category')}
              >
                criar categoria
              </Button>
              <Button
                variant="secondary"
                icon={<ClipboardText />}
                onClick={() => setSheet('import')}
              >
                colar do WhatsApp
              </Button>
            </div>
          }
        />
      ) : narrowed && !shownCount ? (
        <EmptyState
          art={<Mascote pose="sem-resultados" />}
          title={
            needle
              ? `Nenhum produto com “${q.trim()}”`
              : `Nenhum produto ${FILTERS.find((f) => f.value === filter)!.label}`
          }
          body={
            needle
              ? 'Confira se está escrito certo, ou procure em todos os produtos.'
              : 'Quando algum produto ficar assim, ele aparece aqui.'
          }
          action={
            <Button variant="secondary" onClick={clear}>
              ver todos os produtos
            </Button>
          }
        />
      ) : (
        <div className="space-y-8">
          {shown.map((c) => (
            <section
              key={c.id}
              id={`cat-${c.id}`}
              className="scroll-mt-24"
              aria-labelledby={`cat-${c.id}-t`}
            >
              <div className="mb-3 flex min-h-11 items-center gap-2 px-1">
                <h2 id={`cat-${c.id}-t`} className="t-title-2 min-w-0 flex-1">
                  {c.name}
                </h2>
                {c.products.length && !narrowed ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<SlidersHorizontal />}
                    aria-label={`ajustar todos os produtos de ${c.name}`}
                    onClick={() => {
                      setPicked(new Set(c.products.map((p) => p.id)));
                      setSelecting(true);
                      setScope({ id: c.id, name: c.name });
                      setSheet('bulk-more');
                    }}
                  >
                    ajustar
                  </Button>
                ) : null}
              </div>
              {!c.products.length ? (
                <Card className="p-5 text-center">
                  <p className="t-body text-muted">Nenhum produto em {c.name} ainda.</p>
                  <Button
                    variant="secondary"
                    className="mt-3"
                    icon={<Plus />}
                    onClick={() => setSheet('new')}
                  >
                    adicionar produto
                  </Button>
                </Card>
              ) : view === 'grade' ? (
                <ReorderGrid
                  cat={c}
                  reorder={!narrowed}
                  selecting={selecting}
                  picked={picked}
                  onToggle={toggle}
                  onOpen={(p) => nav(`/cardapio/produto/${p.id}`)}
                />
              ) : (
                <Card className="divide-y divide-line overflow-hidden">
                  {c.products.map((p) => (
                    <ListRow
                      key={p.id}
                      p={p}
                      selecting={selecting}
                      picked={picked.has(p.id)}
                      onToggle={() => toggle(p.id)}
                      onAvail={() => setAvailFor(p)}
                      onSoldOutToday={() => setAvail.mutate({ p, to: 'sold_out_today' })}
                    />
                  ))}
                </Card>
              )}
            </section>
          ))}
          {!narrowed ? (
            <button
              type="button"
              onClick={toImport}
              {...preloadRoute('/cardapio/importar')}
              className="press-row flex min-h-16 w-full items-center gap-3 rounded-lg bg-surface px-4 py-3 text-left depth-1 md:hidden"
            >
              <span className="grid size-10 shrink-0 place-items-center rounded-full bg-sunken">
                <DownloadSimple className="size-5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">Importar de outro app</span>
                <span className="t-caption block text-muted">
                  Cole o link da sua loja no {readableNames()}
                </span>
              </span>
            </button>
          ) : null}
        </div>
      )}

      {/* phone: the primary action in the thumb zone */}
      {!selecting ? (
        <button
          type="button"
          onClick={() => setSheet('new')}
          className="press t-label fixed bottom-[calc(var(--tabbar-h,calc(72px+env(safe-area-inset-bottom)))+16px)] right-4 z-30 inline-flex h-14 items-center gap-2 rounded-full bg-primary px-5 text-on-primary depth-3 md:hidden kb:hidden"
        >
          <Plus weight="bold" className="size-5" /> produto
        </button>
      ) : (
        <div
          data-action-bar
          className="glass fixed inset-x-0 bottom-[var(--tabbar-h,calc(72px+env(safe-area-inset-bottom)))] z-30 border-t border-line px-4 py-3 md:bottom-4 md:left-auto md:right-[calc(var(--dock-w,0px)+1.5rem)] md:max-w-[34rem] md:rounded-lg md:border-0 md:depth-3"
        >
          <div className="mb-2 flex min-h-8 items-center gap-2">
            <p className="t-caption min-w-0 flex-1 text-muted" aria-live="polite">
              {picked.size === 1 ? '1 selecionado' : `${picked.size} selecionados`}
            </p>
            {shownCount > picked.size ? (
              <button
                type="button"
                className="t-caption min-h-8 rounded-full px-2 font-semibold underline underline-offset-2"
                onClick={() =>
                  setPicked(new Set(shown.flatMap((c) => c.products.map((p) => p.id))))
                }
              >
                selecionar {narrowed ? 'os mostrados' : 'todos'} ({shownCount})
              </button>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={!picked.size}
              onClick={() => run('available', ['disponível', 'disponíveis'])}
            >
              disponível
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={!picked.size}
              onClick={() => run('sold_out_today', ['esgotado hoje', 'esgotados hoje'])}
            >
              esgotado hoje
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={!picked.size}
              onClick={() => run('hidden', ['escondido', 'escondidos'])}
            >
              esconder
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={!picked.size}
              onClick={() => setSheet('bulk-price')}
            >
              preço
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={<DotsThree weight="bold" />}
              disabled={!picked.size}
              onClick={() => setSheet('bulk-more')}
            >
              mais
            </Button>
          </div>
        </div>
      )}

      <NewProductSheet
        open={sheet === 'new'}
        onOpenChange={(v) => setSheet(v ? 'new' : null)}
        cats={cats}
        sharedPhoto={fromShare}
        onNeedCategory={() => setSheet('category')}
      />
      <NewCategorySheet
        open={sheet === 'category'}
        onOpenChange={(v) => setSheet(v ? 'category' : null)}
      />
      <ImportSheet
        open={sheet === 'import'}
        onOpenChange={(v) => setSheet(v ? 'import' : null)}
        cats={cats}
        onNeedCategory={() => setSheet('category')}
      />
      <OrganizeSheet
        open={sheet === 'organize'}
        onOpenChange={(v) => setSheet(v ? 'organize' : null)}
        all={data?.categories ?? []}
        held={held}
        onUndo={cancel}
        onNew={() => setSheet('category')}
        onDelete={(c) => {
          // Core keeps a category with products on the menu: say so now, not 6 s later
          if (c.products.some((p) => p.status !== 'archived'))
            return void toast.error(
              `${c.name} ainda tem produtos na loja. Mova, esconda ou apague eles antes.`,
            );
          const hidden = c.products.length;
          hold(
            c.id,
            hidden
              ? `Categoria “${c.name}” apagada, com ${plural(hidden, 'produto escondido', 'produtos escondidos')}`
              : `Categoria “${c.name}” apagada`,
            (leaving) =>
              void api.deleteCategory(c.id, { keepalive: leaving }).then(
                () => qc.invalidateQueries({ queryKey: qk.catalog }),
                (e) => {
                  toast.error(messageOf(e));
                  void qc.invalidateQueries({ queryKey: qk.catalog });
                },
              ),
          );
        }}
      />
      <BulkPriceSheet
        open={sheet === 'bulk-price'}
        onOpenChange={(v) => setSheet(v ? 'bulk-price' : null)}
        products={pickedProducts}
        loading={bulk.isPending}
        onApply={(x) =>
          'percent' in x
            ? run('price_percent', `preço ${x.percent > 0 ? '+' : '−'}${Math.abs(x.percent)}%`, x)
            : run(
                'price_amount',
                `preço ${x.amountCents > 0 ? '+' : '−'}${money(Math.abs(x.amountCents))}`,
                x,
              )
        }
      />
      <BulkMoreSheet
        open={sheet === 'bulk-more'}
        onOpenChange={(v) => setSheet(v ? 'bulk-more' : null)}
        count={picked.size}
        {...(scope ? { title: `Ajustes de ${scope.name}` } : {})}
        onPick={(what) =>
          what === 'delete' ? run('delete', ['apagado', 'apagados']) : switchSheet(`bulk-${what}`)
        }
      />
      <BulkCategorySheet
        copy
        open={sheet === 'bulk-copy'}
        onOpenChange={(v) => setSheet(v ? 'bulk-copy' : null)}
        count={picked.size}
        cats={cats}
        from={new Set(pickedProducts.map((p) => p.categoryId))}
        onApply={(categoryId, name) =>
          run('copy', [`copiado para ${name}`, `copiados para ${name}`], { categoryId })
        }
      />
      <BulkPreorderSheet
        open={sheet === 'bulk-preorder'}
        onOpenChange={(v) => setSheet(v ? 'bulk-preorder' : null)}
        count={picked.size}
        loading={bulk.isPending}
        onApply={(x) =>
          run(
            'preorder',
            x.mode === 'ready'
              ? 'pronta entrega'
              : x.mode === 'always'
                ? 'só por encomenda'
                : 'encomenda quando acaba',
            x,
          )
        }
      />
      <BulkVehicleSheet
        open={sheet === 'bulk-vehicle'}
        onOpenChange={(v) => setSheet(v ? 'bulk-vehicle' : null)}
        count={picked.size}
        loading={bulk.isPending}
        onApply={(deliveryVehicle) =>
          run(
            'vehicle',
            deliveryVehicle === 'car'
              ? 'só de carro'
              : deliveryVehicle === 'moto'
                ? 'só de moto'
                : 'transporte de sempre',
            { deliveryVehicle },
          )
        }
      />
      <BulkCategorySheet
        open={sheet === 'bulk-category'}
        onOpenChange={(v) => setSheet(v ? 'bulk-category' : null)}
        count={picked.size}
        cats={cats}
        onApply={(categoryId, name) =>
          run('category', [`movido para ${name}`, `movidos para ${name}`], { categoryId })
        }
      />
      <BulkLinkOptionsSheet
        open={sheet === 'bulk-link-options'}
        onOpenChange={(v) => setSheet(v ? 'bulk-link-options' : null)}
        products={cats.flatMap((category) => category.products)}
        count={picked.size}
        loading={bulk.isPending}
        onApply={(groupId) => run('link_options', 'grupo vinculado', { groupId })}
      />
      <BulkStockSheet
        open={sheet === 'bulk-stock'}
        onOpenChange={(v) => setSheet(v ? 'bulk-stock' : null)}
        count={picked.size}
        loading={bulk.isPending}
        onApply={(stockQuantity) =>
          run(
            'stock',
            stockQuantity === null ? 'sem contar estoque' : `${stockQuantity} no estoque`,
            { stockQuantity },
          )
        }
      />
      <BulkScheduleSheet
        open={sheet === 'bulk-schedule'}
        onOpenChange={(v) => setSheet(v ? 'bulk-schedule' : null)}
        count={picked.size}
        loading={bulk.isPending}
        onApply={(availabilitySchedule) =>
          run(
            'schedule',
            availabilitySchedule ? 'horário de venda novo' : 'à venda sempre que a loja abre',
            { availabilitySchedule },
          )
        }
      />
      <Sheet
        open={!!availFor}
        onOpenChange={(v) => !v && setAvailFor(null)}
        title={availFor?.name ?? ''}
        description="Como fica na loja agora?"
      >
        <div className="grid gap-2 pt-1">
          {(['available', 'sold_out_today', 'sold_out', 'hidden'] as Avail[]).map((a) => (
            <Button
              key={a}
              variant={a === 'sold_out_today' ? 'primary' : 'secondary'}
              size="lg"
              block
              onClick={() => {
                if (availFor) setAvail.mutate({ p: availFor, to: a });
                setAvailFor(null);
              }}
            >
              {AVAIL_LABEL[a]}
              {a === 'sold_out_today' ? (
                <span className="t-caption opacity-80">· volta amanhã sozinho</span>
              ) : null}
            </Button>
          ))}
        </div>
      </Sheet>
    </PageBody>
  );
}

/** Long-press lifts a tile; the others make room; drop saves the order (§6.6). */
function ReorderGrid({
  cat,
  reorder,
  selecting,
  picked,
  onToggle,
  onOpen,
}: {
  cat: Category;
  /** off while the list is narrowed by a search or filter: a partial order can't be saved */
  reorder: boolean;
  selecting: boolean;
  picked: Set<string>;
  onToggle: (id: string) => void;
  onOpen: (p: Product) => void;
}) {
  const qc = useQueryClient();
  const preload = usePreload();
  const [order, setOrder] = useState<string[]>(() => cat.products.map((p) => p.id));
  const [lifted, setLifted] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const origin = useRef<{ x: number; y: number } | null>(null);
  const dragged = useRef(false);
  // a refetch mid-drag (focus, a live event) must not yank the tile out from under the finger
  const holding = useRef(false);
  holding.current = !!lifted;
  useEffect(() => {
    if (!holding.current) setOrder(cat.products.map((p) => p.id));
  }, [cat.products]);
  const byId = useMemo(() => new Map(cat.products.map((p) => [p.id, p])), [cat.products]);
  const save = useMutation({
    mutationFn: (ids: string[]) => api.orderProducts(cat.id, ids),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.catalog }),
    onError: (e) => {
      setOrder(cat.products.map((p) => p.id));
      toast.error(messageOf(e));
    },
  });

  const down = (id: string, e: React.PointerEvent) => {
    if (!reorder || selecting || (e.pointerType === 'mouse' && e.button !== 0)) return;
    origin.current = { x: e.clientX, y: e.clientY };
    dragged.current = false;
    const target = e.currentTarget as HTMLElement;
    const pid = e.pointerId;
    timer.current = setTimeout(() => {
      setLifted(id);
      haptic.tick();
      target.setPointerCapture(pid);
    }, 350);
  };
  const move = (e: React.PointerEvent) => {
    if (!lifted) {
      if (
        origin.current &&
        Math.hypot(e.clientX - origin.current.x, e.clientY - origin.current.y) > 8
      )
        clearTimeout(timer.current);
      return;
    }
    dragged.current = true;
    const el = document
      .elementFromPoint(e.clientX, e.clientY)
      ?.closest<HTMLElement>('[data-reorder-id]');
    const over = el?.dataset.reorderId;
    if (!over || over === lifted) return;
    setOrder((o) => {
      const from = o.indexOf(lifted);
      const to = o.indexOf(over);
      if (from < 0 || to < 0) return o;
      const n = [...o];
      n.splice(from, 1);
      n.splice(to, 0, lifted);
      haptic.tick();
      return n;
    });
  };
  const up = () => {
    clearTimeout(timer.current);
    if (lifted) {
      setLifted(null);
      const before = cat.products.map((p) => p.id).join();
      if (order.join() !== before) save.mutate(order);
    }
  };

  return (
    <ul
      className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6"
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    >
      {order.map((id) => {
        const p = byId.get(id);
        if (!p) return null;
        return (
          <li
            key={id}
            data-reorder-id={id}
            onPointerDown={(e) => down(id, e)}
            onContextMenu={(e) => e.preventDefault()}
            className={cn(
              'select-none',
              lifted && lifted !== id && 'transition-transform duration-(--duration-smooth)',
            )}
            style={{ touchAction: lifted ? 'none' : 'manipulation' }}
          >
            <button
              type="button"
              className={cn('block w-full text-left', lifted !== id && 'press')}
              aria-label={selecting ? `selecionar ${p.name}` : `editar ${p.name}`}
              aria-pressed={selecting ? picked.has(id) : undefined}
              {...(selecting ? {} : preload(`/cardapio/produto/${id}`))}
              onClick={(e) => {
                if (dragged.current) {
                  e.preventDefault();
                  return;
                }
                if (selecting) onToggle(id);
                else onOpen(p);
              }}
            >
              <ProductTile
                p={p}
                selecting={selecting}
                selected={picked.has(id)}
                lifted={lifted === id}
              />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Swipe left marks it "esgotado hoje": the row follows the finger, then springs home. */
function ListRow({
  p,
  selecting,
  picked,
  onToggle,
  onAvail,
  onSoldOutToday,
}: {
  p: Product;
  selecting: boolean;
  picked: boolean;
  onToggle: () => void;
  onAvail: () => void;
  onSoldOutToday: () => void;
}) {
  const a = availability(p);
  const preload = usePreload();
  const row = useRef<HTMLDivElement>(null);
  const [revealed, setRevealed] = useState(false);
  const drag = useRef<{
    x: number;
    y: number;
    lock: 'x' | 'y' | null;
    dx: number;
    armed: boolean;
    t: number;
    v: number;
  } | null>(null);
  const moved = useRef(false);
  const swipeable = !selecting && a !== 'sold_out';

  const put = (dx: number) => {
    if (row.current) row.current.style.transform = dx ? `translateX(${dx}px)` : '';
  };
  const settle = (from: number, velocity: number) => {
    const el = row.current;
    put(0);
    if (!el || !from || reducedMotion()) return setRevealed(false);
    // velocity toward home, in row-offsets per second
    const { easing, duration } = springEasing(SPRING, (velocity * 1000) / Math.abs(from));
    const anim = el.animate(
      [{ transform: `translateX(${from}px)` }, { transform: 'translateX(0)' }],
      { duration, easing },
    );
    anim.onfinish = anim.oncancel = () => setRevealed(false);
  };
  const end = (commit: boolean, at: number) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.lock !== 'x') return;
    if (commit && d.armed) {
      haptic.commit();
      onSoldOutToday();
    }
    // a finger that stopped before lifting has no fling left
    settle(d.dx, at - d.t > 80 ? 0 : d.v);
  };

  return (
    <div className="relative isolate">
      {revealed ? (
        <div
          aria-hidden
          className="absolute inset-0 -z-10 flex items-center justify-end bg-danger-soft px-5 t-label text-danger"
        >
          <span
            data-swipe-label
            className="origin-right transition-transform duration-(--duration-quick) ease-out"
          >
            esgotado hoje
          </span>
        </div>
      ) : null}
      <div
        ref={row}
        className="press-row flex min-h-18 items-center gap-3 bg-surface px-3 py-2"
        style={{
          touchAction: 'pan-y',
          // opaque while the swipe layer is underneath (press-row's tint is translucent)
          background: revealed ? 'var(--surface)' : undefined,
        }}
        onPointerDown={(e) => {
          moved.current = false;
          // the left edge belongs to the swipe-back gesture
          if (!swipeable || e.clientX < 24 || (e.pointerType === 'mouse' && e.button !== 0)) return;
          row.current?.getAnimations().forEach((x) => x.cancel());
          drag.current = {
            x: e.clientX,
            y: e.clientY,
            lock: null,
            dx: 0,
            armed: false,
            t: e.timeStamp,
            v: 0,
          };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const mx = e.clientX - d.x;
          if (!d.lock) {
            if (Math.abs(mx) < 8 && Math.abs(e.clientY - d.y) < 8) return;
            d.lock = Math.abs(mx) > Math.abs(e.clientY - d.y) ? 'x' : 'y';
            if (d.lock === 'y') return void (drag.current = null);
            moved.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            setRevealed(true);
          }
          const dx = Math.min(0, mx);
          const dt = e.timeStamp - d.t;
          if (dt > 0) d.v = 0.8 * ((dx - d.dx) / dt) + 0.2 * d.v;
          d.t = e.timeStamp;
          d.dx = dx;
          put(dx);
          const armed = dx < -e.currentTarget.offsetWidth * 0.35;
          if (armed !== d.armed) {
            d.armed = armed;
            haptic.tick();
            const label =
              e.currentTarget.parentElement?.querySelector<HTMLElement>('[data-swipe-label]');
            if (label) label.style.transform = armed ? 'scale(1.12)' : '';
          }
        }}
        onPointerUp={(e) => end(true, e.timeStamp)}
        onPointerCancel={(e) => end(false, e.timeStamp)}
        onClickCapture={(e) => {
          // a finished swipe must not also open the product; Enter or an AT click (detail 0) still does
          if (moved.current && e.detail > 0) {
            e.preventDefault();
            e.stopPropagation();
            moved.current = false;
          }
        }}
      >
        {selecting ? (
          <input
            type="checkbox"
            checked={picked}
            onChange={onToggle}
            aria-label={`selecionar ${p.name}`}
            className="size-6 accent-(--primary)"
          />
        ) : null}
        <Link
          to={`/cardapio/produto/${p.id}`}
          {...preload(`/cardapio/produto/${p.id}`)}
          className="flex min-w-0 flex-1 items-center gap-3 self-stretch"
        >
          <span
            data-vt-src={`product:${p.id}`}
            className={cn(
              'size-14 shrink-0 select-none overflow-hidden rounded-sm bg-sunken [-webkit-touch-callout:none]',
              a === 'sold_out' && 'grayscale',
            )}
            style={p.dominant ? { background: p.dominant } : undefined}
          >
            {p.imageUrl ? (
              <img
                src={mediaUrl(p.imageUrl)}
                alt=""
                draggable={false}
                className="size-full object-cover"
                loading="lazy"
              />
            ) : null}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">{p.name}</span>
            <span className="tnum t-body text-muted">
              {money(p.priceCents)}
              {p.stockQuantity != null ? ` · ${p.stockQuantity} un.` : ''}
            </span>
            {outsideNow(p) ? <OffHoursBadge className="ml-2 align-middle" /> : null}
          </span>
        </Link>
        <button
          type="button"
          onClick={onAvail}
          className={cn(
            'press t-caption min-h-11 shrink-0 rounded-full px-3 font-semibold ring-1',
            a === 'available' && 'bg-success-soft text-success ring-success/30',
            a === 'sold_out' && 'bg-danger-soft text-danger ring-danger/30',
            a === 'hidden' && 'bg-sunken text-muted ring-line',
          )}
        >
          {a === 'available'
            ? 'disponível'
            : a === 'sold_out'
              ? p.soldOutUntil
                ? 'esgotado hoje'
                : 'esgotado'
              : 'escondido'}
        </button>
      </div>
    </div>
  );
}

function NewProductSheet({
  open,
  onOpenChange,
  cats,
  onNeedCategory,
  sharedPhoto,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  cats: Category[];
  onNeedCategory: () => void;
  sharedPhoto?: boolean;
}) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [price, setPrice] = useState<number | null>(null);
  const [cat, setCat] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setName('');
      setPrice(null);
      setErr(null);
      setCat((c) => c || cats[0]?.id || '');
    }
  }, [open]);
  const create = useMutation({
    mutationFn: () =>
      api.createProduct({ name: name.trim(), priceCents: price ?? 0, categoryId: cat }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: qk.catalog });
      onOpenChange(false);
      toast(
        sharedPhoto
          ? `${r.product.name} criado. Ajuste a foto que você mandou.`
          : `${r.product.name} criado. Agora é só pôr uma foto.`,
      );
      nav(`/cardapio/produto/${r.product.id}?foto=${sharedPhoto ? 'compartilhada' : '1'}`);
    },
    onError: (e) => setErr(messageOf(e)),
  });
  useEffect(() => {
    // no category yet: the first product needs one
    if (open && !cats.length) {
      onOpenChange(false);
      onNeedCategory();
    }
  }, [open, cats.length, onOpenChange, onNeedCategory]);
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="Novo produto"
      description={
        sharedPhoto
          ? 'A foto chegou. Dê um nome e um preço; você ajusta a foto no próximo passo.'
          : 'Só o básico agora. Foto, opções e estoque vêm no próximo passo.'
      }
      footer={
        <Button
          size="lg"
          block
          loading={create.isPending}
          onClick={() => {
            if (name.trim().length < 2) return setErr('Dê um nome com pelo menos 2 letras.');
            if (price === null) return setErr('Informe o preço.');
            create.mutate();
          }}
        >
          {sharedPhoto ? 'criar com esta foto' : 'criar e adicionar foto'}
        </Button>
      }
    >
      <div className="space-y-5 pt-2">
        <Field label="Nome" htmlFor="np-name">
          <TextInput
            id="np-name"
            autoFocus
            maxLength={120}
            placeholder="Ex.: Pudim de leite"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="Preço" htmlFor="np-price">
          <MoneyField id="np-price" cents={price} onCommit={setPrice} />
        </Field>
        <Field label="Categoria" htmlFor="np-cat">
          <Select
            id="np-cat"
            value={cat}
            onChange={setCat}
            options={cats.map((c) => ({ value: c.id, label: c.name }))}
          />
        </Field>
        {err ? (
          <p className="t-body text-danger" role="alert">
            {err}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}

function NewCategorySheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const create = useMutation({
    mutationFn: () => api.createCategory(name.trim(), desc.trim() || null),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.catalog });
      toast(`Categoria “${name.trim()}” criada`);
      setName('');
      setDesc('');
      onOpenChange(false);
    },
    onError: (e) => toast.error(messageOf(e)),
  });
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="Nova categoria"
      footer={
        <Button
          size="lg"
          block
          loading={create.isPending}
          disabled={!name.trim()}
          onClick={() => create.mutate()}
        >
          criar categoria
        </Button>
      }
    >
      <Field
        label="Nome"
        htmlFor="nc-name"
        helper="Como aparece no cardápio: “Pudins”, “Bebidas”, “Kits”."
        className="pt-2"
      >
        <TextInput
          id="nc-name"
          autoFocus
          maxLength={60}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && name.trim() && create.mutate()}
        />
      </Field>
      <CategoryDescription id="nc-desc" value={desc} onChange={setDesc} className="mt-5" />
    </Sheet>
  );
}

function ImportSheet({
  open,
  onOpenChange,
  cats,
  onNeedCategory,
  sharedPhoto,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  cats: Category[];
  onNeedCategory: () => void;
  sharedPhoto?: boolean;
}) {
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [cat, setCat] = useState('');
  const [items, setItems] = useState<{ name: string; priceCents: number }[]>([]);
  useEffect(() => setCat((c) => c || cats[0]?.id || ''), [cats]);
  useEffect(() => {
    if (!text.trim()) return setItems([]);
    // a slow preview for older text must not replace the newer one
    let stale = false;
    const t = setTimeout(() => {
      api.importPreview(text).then(
        (r) => !stale && setItems(r.items),
        () => !stale && setItems([]),
      );
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [text]);
  const run = useMutation({
    mutationFn: () => api.importProducts(text, cat),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: qk.catalog });
      toast(`${r.created} produtos criados. Adicione as fotos quando puder.`);
      setText('');
      onOpenChange(false);
    },
    onError: (e) => toast.error(messageOf(e)),
  });
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="Colar cardápio do WhatsApp"
      description="Uma linha por produto, com o preço no fim. Ex.: “Pudim de leite - R$ 12,50”."
      wide
      footer={
        cats.length ? (
          <Button
            size="lg"
            block
            disabled={!items.length}
            loading={run.isPending}
            onClick={() => run.mutate()}
          >
            {items.length ? `criar ${items.length} produtos` : 'cole a lista acima'}
          </Button>
        ) : (
          <Button size="lg" block onClick={onNeedCategory}>
            criar uma categoria primeiro
          </Button>
        )
      }
    >
      <div className="space-y-4 pt-2">
        <Field label="Lista" htmlFor="imp-text">
          <TextArea
            id="imp-text"
            autoFocus
            rows={7}
            maxLength={20000}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={'Pudim de leite - 12,50\nPudim de coco - 14\nBrigadeiro 4,00'}
          />
        </Field>
        {cats.length ? (
          <Field label="Na categoria" htmlFor="imp-cat">
            <Select
              id="imp-cat"
              value={cat}
              onChange={setCat}
              options={cats.map((c) => ({ value: c.id, label: c.name }))}
            />
          </Field>
        ) : null}
        {items.length ? (
          <div>
            <p className="t-label mb-2">Vamos criar:</p>
            <ul className="divide-y divide-line rounded-md ring-1 ring-line">
              {items.map((it, i) => (
                <li key={i} className="flex justify-between gap-3 px-3 py-2">
                  <span className="truncate">{it.name}</span>
                  <span className="tnum shrink-0 font-semibold">{money(it.priceCents)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : text.trim() ? (
          <p className="t-body text-muted">Ainda não achamos linhas com nome e preço.</p>
        ) : null}
      </div>
    </Sheet>
  );
}

function OrganizeSheet({
  open,
  onOpenChange,
  all,
  held,
  onUndo,
  onNew,
  onDelete,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** every category, the ones being deleted included */
  all: Category[];
  /** deleted a moment ago: held behind "desfazer" by the screen, gone from every other list */
  held: ReadonlySet<string>;
  onUndo: (id: string) => void;
  onNew: () => void;
  onDelete: (c: Category) => void;
}) {
  const cats = all.filter((c) => !held.has(c.id));
  const qc = useQueryClient();
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const refresh = () => void qc.invalidateQueries({ queryKey: qk.catalog });
  const reorder = useMutation({
    mutationFn: api.orderCategories,
    onMutate: (ids: string[]) =>
      optimistic<{ categories: Category[] }>(qc, qk.catalog, (d) => ({
        ...d,
        categories: ids.flatMap((id) => d.categories.filter((c) => c.id === id)),
      })),
    onSettled: refresh,
    onError: (e, _ids, ctx) => {
      ctx?.restore();
      toast.error(messageOf(e));
    },
  });
  const rename = useMutation({
    mutationFn: ({ id, ...v }: { id: string; name?: string; description?: string | null }) =>
      api.updateCategory(id, v),
    onMutate: ({ id, ...v }) => {
      setEditing(null);
      return optimistic<{ categories: Category[] }>(qc, qk.catalog, (d) => ({
        ...d,
        categories: d.categories.map((c) => (c.id === id ? { ...c, ...v } : c)),
      }));
    },
    onSettled: refresh,
    onError: (e, _v, ctx) => {
      ctx?.restore();
      toast.error(messageOf(e));
    },
  });
  const move = (i: number, d: -1 | 1) => {
    const ids = cats.map((c) => c.id);
    const [x] = ids.splice(i, 1);
    ids.splice(i + d, 0, x!);
    haptic.tick();
    reorder.mutate(ids);
  };
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="Categorias"
      description="A ordem aqui é a ordem do cardápio na loja."
      footer={
        <Button variant="secondary" size="lg" block icon={<Plus />} onClick={onNew}>
          nova categoria
        </Button>
      }
    >
      <ul className="space-y-2 pt-2">
        {all.map((c) => {
          // the sheet covers the toast: its "desfazer" is here too
          if (held.has(c.id))
            return (
              <li
                key={c.id}
                className="flex min-h-14 items-center gap-2 rounded-md p-1.5 pl-3 ring-1 ring-line"
                aria-live="polite"
              >
                <span className="t-body min-w-0 flex-1 truncate text-muted">
                  “{c.name}” apagada
                </span>
                <Button variant="ghost" size="sm" onClick={() => onUndo(c.id)}>
                  desfazer
                </Button>
              </li>
            );
          const i = cats.indexOf(c);
          return editing === c.id ? (
            <li key={c.id} className="space-y-4 rounded-md bg-sunken p-3">
              <Field label="Nome" htmlFor="ec-name">
                <TextInput
                  id="ec-name"
                  autoFocus
                  value={name}
                  maxLength={60}
                  onChange={(e) => setName(e.target.value)}
                  className="bg-surface"
                />
              </Field>
              <CategoryDescription
                id="ec-desc"
                value={desc}
                onChange={setDesc}
                inputClassName="bg-surface"
              />
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setEditing(null)}>
                  cancelar
                </Button>
                <Button
                  size="sm"
                  disabled={!name.trim()}
                  onClick={() => {
                    const next = {
                      ...(name.trim() !== c.name ? { name: name.trim() } : {}),
                      ...((desc.trim() || null) !== c.description
                        ? { description: desc.trim() || null }
                        : {}),
                    };
                    if (Object.keys(next).length) rename.mutate({ id: c.id, ...next });
                    else setEditing(null);
                  }}
                >
                  salvar
                </Button>
              </div>
            </li>
          ) : (
            <li key={c.id} className="flex items-center gap-1 rounded-md bg-sunken p-1.5 pl-3">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{c.name}</span>
                {c.description ? (
                  <span className="t-caption block truncate text-muted">{c.description}</span>
                ) : null}
                <span className="t-caption text-muted">{c.products.length} produtos</span>
              </span>
              <IconButton label="subir" size="sm" disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp />
              </IconButton>
              <IconButton
                label="descer"
                size="sm"
                disabled={i === cats.length - 1}
                onClick={() => move(i, 1)}
              >
                <ArrowDown />
              </IconButton>
              <IconButton
                label={`editar ${c.name}`}
                size="sm"
                onClick={() => {
                  setEditing(c.id);
                  setName(c.name);
                  setDesc(c.description ?? '');
                }}
              >
                <PencilSimple />
              </IconButton>
              <IconButton label={`apagar ${c.name}`} size="sm" onClick={() => onDelete(c)}>
                <Trash />
              </IconButton>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}

function CategoryDescription({
  id,
  value,
  onChange,
  className,
  inputClassName,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  className?: string;
  inputClassName?: string;
}) {
  return (
    <Field
      label="Descrição"
      optional
      htmlFor={id}
      className={className ?? ''}
      helper={
        <span className="flex justify-between gap-3">
          <span>Aparece no topo da categoria na loja.</span>
          <span className="tnum shrink-0">{value.length}/500</span>
        </span>
      }
    >
      <TextArea
        id={id}
        rows={3}
        maxLength={500}
        value={value}
        placeholder="Ex.: Feitos no dia, com leite da fazenda."
        onChange={(e) => onChange(e.target.value)}
        className={cn('min-h-24', inputClassName)}
      />
    </Field>
  );
}

/** "fora do horário": the product has a schedule and this isn't one of its windows. */
function OffHoursBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        't-caption inline-flex h-6 items-center gap-1 rounded-full bg-warning-soft px-2 font-semibold text-warning',
        className,
      )}
    >
      <Clock className="size-3.5" aria-hidden />
      fora do horário
    </span>
  );
}
