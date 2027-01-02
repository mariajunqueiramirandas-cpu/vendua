import { CheckCircle, Globe, WarningCircle } from '@phosphor-icons/react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api.ts';
import { Button, ButtonLink } from '../../ui/Button.tsx';
import { cn } from '../../ui/cn.ts';
import { DuaNote } from '../../ui/feedback.tsx';
import { Field, LineInput, TextInput } from '../../ui/fields.tsx';
import { Notice } from '../../ui/Notice.tsx';
import { Spinner } from '../../ui/Spinner.tsx';
import { Frame, Lit, THUMB } from '../onboarding/kit.tsx';
import { SegmentPicker } from '../onboarding/SegmentPicker.tsx';
import { segmentOf } from '../onboarding/segments.ts';
import type { FlowProps } from './flow.ts';

// 1 · loja: the name, its address (which follows the name by itself) and what it sells.

function useDebounced<T>(v: T, ms: number) {
  const [x, setX] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setX(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return x;
}

const SLUG_WHY: Record<string, string> = {
  taken: 'Esse endereço já tem dono.',
  reserved: 'Esse endereço é reservado da Venduá.',
  invalid: 'Use de 3 a 40 letras sem acento, números ou hífen.',
};

/** what's typed, as an address can hold it */
export const typedSlug = (v: string) =>
  v
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '');

export function StoreStep({ d, patch, go, plans, notice, glow }: FlowProps) {
  // until it's edited, the address follows the name, folded by Core (the slug it will store)
  const source = d.slugTouched ? d.slug : d.storeName.trim();
  const debounced = useDebounced(source, 350);
  const check = useQuery({
    queryKey: ['signup', 'slug', debounced],
    queryFn: () => api.signup.slug(debounced),
    enabled: d.slugTouched ? debounced.length >= 3 : debounced.length > 0,
    staleTime: 30_000,
    retry: 1,
  });
  const settled = debounced === source && !check.isFetching;
  const res = settled && check.data ? check.data : null;
  useEffect(() => {
    if (!d.slugTouched && !source && d.slug) patch({ slug: '' });
    else if (!d.slugTouched && res && res.slug !== d.slug) patch({ slug: res.slug });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.slugTouched, source, res?.slug]);
  const slug = res?.slug ?? d.slug;
  // the address Core refused when creating the store: taken, whatever an earlier check said
  const [refused] = useState(() => (notice && /endereço/i.test(notice) ? d.slug : null));
  const state: 'idle' | 'checking' | 'free' | 'busy' | 'unknown' =
    slug.length < 3
      ? 'idle'
      : slug === refused
        ? 'busy'
        : !settled
          ? 'checking'
          : res
            ? res.available
              ? 'free'
              : 'busy'
            : check.error
              ? 'unknown'
              : 'checking';
  const name = d.storeName.trim();
  const open = plans.signup.open;
  // the address follows the name by itself: it opens for editing only when asked, or when
  // there's something to fix in it
  const [editSlug, setEditSlug] = useState(d.slugTouched || !!refused);
  const aboutName = !!notice && /nome da loja/i.test(notice);
  const [refusedName] = useState(name);
  const slugOpen = editSlug || state === 'busy';
  const slugRef = useRef<HTMLInputElement>(null);
  const missing =
    name.length < 2
      ? 'Escreva o nome da loja.'
      : state !== 'free' && state !== 'unknown'
        ? state === 'checking'
          ? 'Conferindo o endereço…'
          : 'Escolha outro endereço.'
        : !d.segment
          ? 'Toque no que a loja vende.'
          : null;
  return (
    <Frame
      title="Como se chama a sua loja?"
      hint="Me conte o nome e o que você vende. Com isso eu já monto o começo dela."
      // a check that failed (offline blip) doesn't block: Core checks again when creating
      disabled={!open || !!missing}
      why={open ? missing : 'O cadastro pela internet abre em breve.'}
      onSubmit={() =>
        go('voce', { praise: segmentOf(d.segment)?.praise ?? `${name}… que nome bonito!` })
      }
    >
      {!open ? (
        <DuaNote
          pose="horarios"
          title="O cadastro pela internet abre em breve"
          action={
            <ButtonLink to="/entrar" variant="secondary" size="sm" className={THUMB}>
              já tenho loja, entrar
            </ButtonLink>
          }
        >
          Ainda não dá para criar uma loja por aqui.
        </DuaNote>
      ) : null}
      {notice && !refused && !aboutName ? (
        <Notice tone="warning" title={notice} role="status" />
      ) : null}
      <Lit spot="name" className="space-y-3">
        <Field
          label="Nome da loja"
          htmlFor="su-name"
          error={aboutName && name === refusedName ? notice : null}
        >
          <TextInput
            id="su-name"
            maxLength={60}
            autoComplete="off"
            autoCapitalize="words"
            placeholder="Ex.: Doces da Maria"
            className="font-display text-[1.1875rem]! font-semibold"
            value={d.storeName}
            onChange={(e) => patch({ storeName: e.target.value })}
          />
        </Field>
        {name || slugOpen ? (
          <div
            className={cn(
              'animate-fade-up rounded-md px-4 py-1.5 ring-1 ring-inset transition-colors',
              state === 'free'
                ? 'bg-success-soft ring-success/30'
                : state === 'busy'
                  ? 'bg-danger-soft ring-danger/30'
                  : 'bg-surface ring-line-strong',
            )}
          >
            {/* large text on a narrow phone: the domain goes to its own line before it crushes the field */}
            <div className={cn('flex min-h-12 items-center gap-x-2.5', slugOpen && 'flex-wrap')}>
              <Globe className="size-5 shrink-0 text-muted" aria-hidden />
              {slugOpen ? (
                <>
                  <label htmlFor="su-slug" className="sr-only">
                    Endereço da loja
                  </label>
                  {/* a line inside the bar: the address is edited where it's read */}
                  <LineInput
                    ref={slugRef}
                    id="su-slug"
                    type="text"
                    inputMode="url"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    maxLength={40}
                    placeholder="doces-da-maria"
                    value={d.slug}
                    aria-invalid={state === 'busy' || undefined}
                    aria-describedby="su-slug-note"
                    className="tnum h-11 min-w-32 flex-1 rounded-sm bg-surface px-2.5 py-2.5! font-semibold leading-6 ring-1 ring-line-strong focus:outline-none focus:ring-2 focus:ring-primary"
                    // what was typed becomes the address Core will store ("doces-" → "doces")
                    onBlur={() => res && res.slug !== d.slug && patch({ slug: res.slug })}
                    onChange={(e) => patch({ slug: typedSlug(e.target.value), slugTouched: true })}
                  />
                  <span className="t-body min-w-0 break-all text-muted">.{plans.storeDomain}</span>
                </>
              ) : (
                <>
                  <p className="t-body min-w-0 flex-1">
                    <span className="break-all font-semibold">{slug || 'sualoja'}</span>
                    <wbr />
                    <span className="text-muted">.{plans.storeDomain}</span>
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setEditSlug(true);
                      requestAnimationFrame(() => slugRef.current?.focus());
                    }}
                    className="t-label -mr-2 inline-flex min-h-12 shrink-0 items-center rounded-md px-2 underline underline-offset-2 hover:bg-hover"
                  >
                    mudar
                  </button>
                </>
              )}
            </div>
            <p
              id="su-slug-note"
              aria-live="polite"
              className="t-caption flex items-center gap-1.5 pb-1.5 empty:hidden"
            >
              {refused && slug === refused ? (
                <span className="font-semibold text-danger">{notice}</span>
              ) : state === 'checking' ? (
                <>
                  <Spinner className="size-4" /> <span className="text-muted">conferindo…</span>
                </>
              ) : state === 'free' ? (
                <>
                  <CheckCircle weight="fill" className="size-4 shrink-0 text-success" aria-hidden />
                  <span>Livre! É o link que você manda para os clientes.</span>
                </>
              ) : state === 'busy' ? (
                <>
                  <WarningCircle
                    weight="fill"
                    className="size-4 shrink-0 text-danger"
                    aria-hidden
                  />
                  <span>{SLUG_WHY[res?.reason ?? 'taken'] ?? SLUG_WHY.taken}</span>
                </>
              ) : state === 'unknown' ? (
                <span className="text-muted">
                  Não deu para conferir agora. Pode seguir: eu confiro de novo ao criar a loja.
                </span>
              ) : (
                <span className="text-muted">Pelo menos 3 letras, sem acento.</span>
              )}
            </p>
          </div>
        ) : null}
        {state === 'busy' && res?.suggestion ? (
          <Button
            variant="secondary"
            className="h-auto! min-h-12 max-w-full whitespace-normal! break-all py-2"
            onClick={() => patch({ slug: res.suggestion!, slugTouched: true })}
          >
            usar {res.suggestion}
          </Button>
        ) : null}
      </Lit>
      <Lit spot="products">
        <h2 className="t-label mb-2.5">O que a loja vende?</h2>
        <SegmentPicker
          value={d.segment}
          onPick={(id) => {
            patch({ segment: id });
            glow();
          }}
        />
      </Lit>
    </Frame>
  );
}
