import { Camera, Check, ClipboardText, DownloadSimple, Plus } from '@phosphor-icons/react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, withRetryScope, type Category } from '../../lib/api.ts';
import { money } from '../../lib/format.ts';
import { haptic } from '../../lib/haptics.ts';
import { mediaUrl } from '../../lib/media.ts';
import { qk, useMutation } from '../../lib/query.ts';
import { Button } from '../../ui/Button.tsx';
import { Card } from '../../ui/Card.tsx';
import { cn } from '../../ui/cn.ts';
import { messageOf } from '../../ui/feedback.tsx';
import { Field, MoneyField, TextArea, TextInput } from '../../ui/fields.tsx';
import { PhotoField, type Photo } from '../../ui/PhotoField.tsx';
import { toast } from '../../ui/Toast.tsx';
import type { Item } from './draft.ts';
import { Detour, Frame, Lit, THUMB, type ScreenProps } from './kit.tsx';
import { GENERIC } from './segments.ts';

// 5 · Seu cardápio: the first three products with a photo. A dish the store probably sells is one
// tap and a price; a list from WhatsApp pastes in; another app's menu comes over whole.

const CHEERS = ['Que delícia!', 'Esse vai vender!', 'Deu fome aqui!', 'Já quero um!'];
const GOAL = 3;

const plain = (s: string) =>
  s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** What a store like this usually sells and this one hasn't added yet: one tap starts a product.
 *  A store of no known kind has phrases there, not dishes, so it gets none. */
export const startersOf = (segment: { id: string; examples: readonly string[] }, have: string[]) =>
  segment.id === GENERIC.id
    ? []
    : segment.examples.filter((x) => !have.some((h) => plain(h) === plain(x)));

export function CardapioScreen({
  products,
  categories,
  patch,
  next,
  back,
  glow,
  segment,
  onImport,
}: Pick<ScreenProps, 'patch' | 'next' | 'back' | 'glow' | 'segment'> & {
  products: Item[];
  categories: Category[];
  /** an empty menu: bring it from another app instead */
  onImport: (() => void) | null;
}) {
  const qc = useQueryClient();
  const nameRef = useRef<HTMLInputElement>(null);
  const priceBox = useRef<HTMLDivElement>(null);
  const [name, setName] = useState('');
  const [price, setPrice] = useState<number | null>(null);
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [paste, setPaste] = useState(false);
  // the product is on the store's menu while it's still being typed
  useEffect(
    () => patch({ adding: { name, priceCents: price, imageUrl: photo?.url ?? null } }),
    [name, price, photo, patch],
  );
  useEffect(() => () => patch({ adding: null }), [patch]);

  // the menu's first category, named for what the store sells, made on the first product
  const category = async () =>
    categories[0]?.id ?? (await api.createCategory(segment.category)).category.id;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.catalog });
    void qc.invalidateQueries({ queryKey: qk.home });
  };
  const add = useMutation({
    mutationFn: async (_: void, ctx) => {
      const categoryId = await category();
      // past that await the retry scope is gone: back in it, a retry reuses the product's key
      const r = await withRetryScope(ctx, () =>
        api.createProduct({ name: name.trim(), priceCents: price ?? 0, categoryId }),
      );
      // the product exists once created: a failed photo must not leave the form to create it twice
      let photoFailed = false;
      if (photo)
        await api
          .setMedia(r.product.id, [
            { url: photo.url, width: photo.width ?? null, height: photo.height ?? null },
          ])
          .catch(() => (photoFailed = true));
      return { ...r, photoFailed };
    },
    onSuccess: (r) => {
      refresh();
      haptic.commit();
      glow();
      if (r.photoFailed)
        toast.error(
          `${r.product.name} entrou no cardápio, mas a foto não. Toque na câmera para pôr de novo.`,
        );
      else toast(`${r.product.name} no cardápio. ${CHEERS[products.length % CHEERS.length]}`);
      setName('');
      setPrice(null);
      setPhoto(null);
      nameRef.current?.focus({ preventScroll: true });
    },
    onError: (e) => toast.error(messageOf(e)),
  });
  const ready = name.trim().length >= 2 && price !== null;
  const started = !!name.trim() || price !== null || !!photo;
  const finish = () => next('Cardápio no ar!');
  const starters = startersOf(
    segment,
    products.map((p) => p.name),
  );
  return (
    <Frame
      title="Seu cardápio"
      hint={`Comece pelos ${GOAL} que mais saem, com foto. Detalhes e opções você coloca depois.`}
      back={back}
      busy={add.isPending}
      // a product half typed isn't "done": the button says what it still needs
      disabled={!ready && (started || !products.length)}
      why={
        name.trim().length < 2
          ? 'Escreva o nome do produto.'
          : 'Coloque o preço. Se for de graça, digite 0.'
      }
      label={ready || started || !products.length ? 'adicionar ao cardápio' : 'terminei'}
      aside={
        products.length ? (
          ready || started ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={finish}
              className={cn('-mr-3.5 text-muted', THUMB)}
            >
              terminei
            </Button>
          ) : undefined
        ) : (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => next()}
            className={cn('-mr-3.5 text-muted', THUMB)}
          >
            deixar para depois
          </Button>
        )
      }
      onSubmit={() => (ready ? add.mutate() : finish())}
    >
      <Meter products={products} />

      <Lit spot="products" className="space-y-4">
        {starters.length ? (
          <div>
            <p className="t-label mb-2" id="ob-starters">
              Toque para começar por um destes
            </p>
            <div role="group" aria-labelledby="ob-starters" className="flex flex-wrap gap-2">
              {starters.map((x) => (
                <button
                  key={x}
                  type="button"
                  aria-pressed={name === x}
                  onClick={() => {
                    haptic.tick();
                    setName(x);
                    // in the tap itself, or the iPhone keeps its keyboard down
                    priceBox.current?.querySelector<HTMLElement>('textarea, input')?.focus();
                  }}
                  className={cn(
                    'press t-label inline-flex min-h-12 items-center gap-1.5 rounded-full pl-3 pr-4 ring-1 ring-inset',
                    name === x
                      ? 'bg-spark-soft ring-2 ring-primary'
                      : 'bg-surface ring-line-strong hover:bg-hover',
                  )}
                >
                  {name === x ? (
                    <Check weight="bold" className="size-4" aria-hidden />
                  ) : (
                    <Plus weight="bold" className="size-4 text-muted" aria-hidden />
                  )}
                  {x}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <Card className="flex gap-4 p-4">
          <div className="w-24 shrink-0">
            <PhotoField
              label="foto do produto"
              aspect="1:1"
              max={1}
              photos={photo ? [photo] : []}
              onChange={(p) => setPhoto(p[0] ?? null)}
            />
          </div>
          <div className="min-w-0 flex-1 space-y-4">
            <Field label={products.length ? 'Mais um produto' : 'Nome do produto'} htmlFor="ob-p">
              <TextInput
                id="ob-p"
                ref={nameRef}
                maxLength={120}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={`Ex.: ${(segment.id === GENERIC.id ? null : segment.examples[products.length % 3]) ?? 'o mais vendido'}`}
              />
            </Field>
            <div ref={priceBox}>
              <Field label="Preço" htmlFor="ob-price">
                <MoneyField id="ob-price" cents={price} allowEmpty live onCommit={setPrice} />
              </Field>
            </div>
          </div>
        </Card>
      </Lit>

      {products.length ? (
        <ul className="space-y-2" aria-label="no cardápio">
          {[...products]
            // the ones still without a photo first: that's what is left to do
            .sort((a, b) => Number(!!a.imageUrl) - Number(!!b.imageUrl))
            .slice(0, 6)
            .map((p) => (
              <ProductRow
                key={p.id}
                p={p}
                onPhoto={() => {
                  refresh();
                  glow();
                }}
              />
            ))}
          {products.length > 6 ? (
            <li className="t-caption px-1 text-muted">
              e mais {products.length - 6} em Cardápio, no seu painel
            </li>
          ) : null}
        </ul>
      ) : null}

      {paste ? (
        <PasteList
          category={category}
          onDone={(n) => {
            refresh();
            glow();
            setPaste(false);
            toast(`${n} ${n === 1 ? 'produto entrou' : 'produtos entraram'} no cardápio`);
          }}
          onCancel={() => setPaste(false)}
        />
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          <Detour
            icon={<ClipboardText weight="duotone" />}
            title="Colar uma lista"
            body="Do WhatsApp, com nome e preço"
            onClick={() => setPaste(true)}
          />
          {onImport ? (
            <Detour
              icon={<DownloadSimple weight="duotone" />}
              title="Trazer de outro app"
              body="Cole o link do cardápio"
              onClick={onImport}
            />
          ) : null}
        </div>
      )}
    </Frame>
  );
}

/** The three plates a store opens with: each one fills with a product's photo. */
function Meter({ products }: { products: Item[] }) {
  const withPhoto = products.filter((p) => p.imageUrl);
  const waiting = products.filter((p) => !p.imageUrl);
  const plates = [...withPhoto, ...waiting].slice(0, GOAL);
  const done = Math.min(withPhoto.length, GOAL);
  const left = GOAL - done;
  return (
    <div className="flex items-center gap-4">
      <span className="flex shrink-0 -space-x-2" aria-hidden>
        {Array.from({ length: GOAL }, (_, i) => {
          const p = plates[i];
          return (
            <span
              key={p?.id ?? i}
              className={cn(
                'grid size-12 place-items-center overflow-hidden rounded-full ring-2 ring-bg',
                p?.imageUrl
                  ? 'animate-pop bg-surface'
                  : p
                    ? 'bg-spark-soft text-ink'
                    : 'border-2 border-dashed border-line-strong bg-sunken text-muted',
              )}
            >
              {p?.imageUrl ? (
                <img src={mediaUrl(p.imageUrl)} alt="" className="size-full object-cover" />
              ) : p ? (
                <Camera weight="duotone" className="size-5" />
              ) : (
                <span className="tnum font-display font-semibold">{i + 1}</span>
              )}
            </span>
          );
        })}
      </span>
      <p className="t-body min-w-0" role="status">
        <strong className="tnum font-semibold">
          {done}/{GOAL} com foto
        </strong>
        <span className="block text-muted">
          {!left
            ? 'A vitrine está pronta. Pode pôr mais, se quiser.'
            : left === 1
              ? 'Falta um para a vitrine ficar bonita.'
              : `Faltam ${left} para a vitrine ficar bonita.`}
        </span>
      </p>
    </div>
  );
}

function ProductRow({ p, onPhoto }: { p: Item; onPhoto: () => void }) {
  const qc = useQueryClient();
  const put = useMutation({
    mutationFn: (f: Photo) =>
      api.setMedia(p.id, [{ url: f.url, width: f.width ?? null, height: f.height ?? null }]),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.catalog });
      onPhoto();
    },
    onError: (e) => toast.error(messageOf(e)),
  });
  return (
    <li className="animate-fade-up flex min-h-16 items-center gap-3 rounded-md bg-surface px-3 py-2 depth-1">
      {p.imageUrl ? (
        <img
          src={mediaUrl(p.imageUrl)}
          alt=""
          className="size-12 shrink-0 rounded-md object-cover"
        />
      ) : (
        <div className={cn('w-12 shrink-0', put.isPending && 'opacity-60')}>
          <PhotoField
            label={`pôr foto em ${p.name}`}
            aspect="1:1"
            max={1}
            compact
            photos={[]}
            onChange={async (ph) => {
              // the error is already said; the field only needs to know it settled
              if (ph[0]) await put.mutateAsync(ph[0]).catch(() => undefined);
            }}
          />
        </div>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold">{p.name}</span>
        {!p.imageUrl ? (
          <span className="t-caption block text-muted">falta a foto: toque na câmera</span>
        ) : null}
      </span>
      <span className="tnum shrink-0 text-muted">{money(p.priceCents)}</span>
      {p.imageUrl ? (
        <Check weight="bold" className="size-5 shrink-0 text-success" aria-label="pronto" />
      ) : null}
    </li>
  );
}

/** "Cole a lista do WhatsApp": Core reads names and prices out of the text (Cardápio's own parser). */
function PasteList({
  category,
  onDone,
  onCancel,
}: {
  category: () => Promise<string>;
  onDone: (created: number) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState('');
  const [items, setItems] = useState<{ name: string; priceCents: number }[] | null>(null);
  useEffect(() => {
    const t = text.trim();
    if (t.length < 3) return setItems(null);
    let on = true;
    const h = setTimeout(() => {
      api.importPreview(t.slice(0, 20_000)).then(
        (r) => on && setItems(r.items),
        () => on && setItems([]),
      );
    }, 300);
    return () => {
      on = false;
      clearTimeout(h);
    };
  }, [text]);
  const run = useMutation({
    mutationFn: async (_: void, ctx) => {
      const categoryId = await category();
      return withRetryScope(ctx, () =>
        api.importProducts(text.trim().slice(0, 20_000), categoryId),
      );
    },
    onSuccess: (r) => onDone(r.created),
    onError: (e) => toast.error(messageOf(e)),
  });
  return (
    <Card className="animate-fade-up space-y-4 p-4">
      <Field
        label="Cole a lista aqui"
        htmlFor="ob-paste"
        helper="Um produto por linha, com o preço: “Pudim de leite 12,00”."
      >
        <TextArea
          id="ob-paste"
          rows={5}
          maxLength={20_000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={'Pudim de leite 12,00\nBolo de cenoura 25,00'}
          autoFocus
        />
      </Field>
      {items?.length ? (
        <ul className="t-body max-h-48 space-y-1 overflow-y-auto" aria-label="o que eu entendi">
          {items.slice(0, 30).map((i, n) => (
            <li key={n} className="flex justify-between gap-3">
              <span className="truncate">{i.name}</span>
              <span className="tnum shrink-0 text-muted">{money(i.priceCents)}</span>
            </li>
          ))}
        </ul>
      ) : items ? (
        <p className="t-caption text-muted">Ainda não achei produtos com preço nesse texto.</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button loading={run.isPending} disabled={!items?.length} onClick={() => run.mutate()}>
          {items?.length
            ? `adicionar ${items.length} ${items.length === 1 ? 'produto' : 'produtos'}`
            : 'adicionar'}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          cancelar
        </Button>
      </div>
    </Card>
  );
}
