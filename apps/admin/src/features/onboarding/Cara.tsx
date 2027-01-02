import { ArrowRight, Check, DownloadSimple } from '@phosphor-icons/react';
import { DEFAULT_TOKENS, paletteFrom, readableAccent } from '@vendua/templates';
import { useEffect, useState } from 'react';
import { api, type StoreTokens } from '../../lib/api.ts';
import { haptic } from '../../lib/haptics.ts';
import { mediaUrl } from '../../lib/media.ts';
import { cn } from '../../ui/cn.ts';
import { messageOf } from '../../ui/feedback.tsx';
import { Chips, Field, TextInput } from '../../ui/fields.tsx';
import { toast } from '../../ui/Toast.tsx';
import { logoColors, PRESETS as COLOR_PRESETS, readable } from '../appearance/Colors.tsx';
import { AnswerLogo } from './Answer.tsx';
import { DishPrint } from './dishes.tsx';
import type { Draft } from './draft.ts';
import { Frame, Section, useBusy, type ScreenProps } from './kit.tsx';
import { SegmentPicker } from './SegmentPicker.tsx';
import type { SegmentId } from './segments.ts';

// 1 · A cara da loja: the logo, the colour and a phrase. The name and what it sells only when
// signup didn't already ask.

export function CaraScreen({
  s,
  draft,
  patch,
  save,
  next,
  back,
  segment,
  glow,
  askName,
  segmentId,
  onSegment,
  tokens,
  onTokens,
  onImport,
}: ScreenProps & {
  /** the store wasn't born in signup: its name was never asked */
  askName: boolean;
  /** what the store sells, when the wizard has to ask it (null: not answered yet) */
  segmentId: string | null | undefined;
  onSegment: ((id: SegmentId) => Promise<boolean>) | null;
  tokens: StoreTokens | null;
  onTokens: (t: StoreTokens) => void;
  /** an empty menu: bring everything from another app instead */
  onImport: (() => void) | null;
}) {
  const [busy, run] = useBusy();
  const [picked, setPicked] = useState<StoreTokens | null>(null);
  const name = draft.name.trim();
  const tag = draft.tagline.trim();
  const missing =
    askName && name.length < 2
      ? 'Escreva o nome da loja.'
      : onSegment && !segmentId
        ? 'Toque no que a loja vende.'
        : null;
  const submit = async () => {
    const profile: Record<string, string> = {};
    if (askName && name !== s.profile.name) profile.name = name;
    if (tag !== (s.profile.tagline ?? '')) profile.tagline = tag;
    if (Object.keys(profile).length && !(await save({ profile }))) return;
    if (picked) {
      try {
        await api.saveTokens(picked);
        onTokens(picked);
      } catch (e) {
        return void toast.error(messageOf(e));
      }
    }
    next(draft.logoUrl || picked || tag ? 'Ficou a sua cara!' : undefined);
  };
  return (
    <Frame
      title="A cara da loja"
      hint="É o que o cliente vê primeiro. Nada aqui é obrigatório, e muda quando quiser."
      back={back}
      busy={busy}
      disabled={!!missing}
      why={missing}
      onSubmit={() => void run(submit())}
    >
      {onImport ? (
        <button
          type="button"
          onClick={onImport}
          className="press flex w-full items-center gap-3.5 rounded-lg bg-spark-soft p-3.5 text-left ring-1 ring-inset ring-line"
        >
          <span className="grid size-11 shrink-0 place-items-center rounded-full bg-spark text-on-spark">
            <DownloadSimple weight="bold" className="size-5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">Já vende em outro app?</span>
            <span className="t-caption block text-muted">
              Cole o link e eu trago produtos, fotos, horários e Pix.
            </span>
          </span>
          <ArrowRight className="size-5 shrink-0" aria-hidden />
        </button>
      ) : null}
      <div className="space-y-7">
        {askName ? (
          <Section title="Nome da loja" spot="name">
            <Field label="Nome que o cliente vê" htmlFor="ob-name">
              <TextInput
                id="ob-name"
                maxLength={80}
                autoComplete="off"
                autoCapitalize="words"
                value={draft.name}
                onChange={(e) => patch({ name: e.target.value })}
                placeholder="Doces da Maria"
              />
            </Field>
          </Section>
        ) : null}
        {onSegment ? (
          <Section
            title="O que a loja vende?"
            hint="Assim eu sugiro horários, frases e produtos."
            spot="products"
          >
            <SegmentPicker
              value={segmentId ?? null}
              busy={busy}
              onPick={(id) => void run(onSegment(id).then((ok) => ok && glow()))}
            />
          </Section>
        ) : null}
        <Section title="Logo ou foto" spot="logo">
          <AnswerLogo
            url={draft.logoUrl}
            onChange={async (logoUrl) => {
              patch({ logoUrl });
              if (await save({ profile: { logoUrl } })) glow();
              // what Core refused isn't the store's: the preview goes back to what is
              else patch({ logoUrl: s.profile.logoUrl });
            }}
          />
        </Section>
        <Section title="Cor" hint="Vai no toldo, nos botões e nos detalhes do site." spot="color">
          <ColorSwatches
            draft={draft}
            tokens={tokens}
            picked={picked}
            onPick={(t) => {
              setPicked(t);
              patch({ accent: t.color.accent, onAccent: t.color.onAccent });
              glow();
            }}
          />
        </Section>
        <Section title="Uma frase" hint="Curtinha, como você contaria a um vizinho." spot="tagline">
          <Field label="Frase da loja" htmlFor="ob-tag">
            <TextInput
              id="ob-tag"
              maxLength={120}
              value={draft.tagline}
              onChange={(e) => patch({ tagline: e.target.value })}
              placeholder={segment.taglines[0]}
            />
          </Field>
          <Chips
            label="ideias de frase"
            value={tag}
            // a second tap on the same idea takes it off
            onChange={(v) => patch({ tagline: v === tag ? '' : v })}
            options={segment.taglines.map((t) => ({ value: t, label: t }))}
          />
        </Section>
      </div>
    </Frame>
  );
}

/** Swatches only (logo colours first), each the store's own front in that colour: the full
 *  editor stays in Aparência. */
function ColorSwatches({
  draft,
  tokens,
  picked,
  onPick,
}: {
  draft: Draft;
  tokens: StoreTokens | null;
  picked: StoreTokens | null;
  onPick: (t: StoreTokens) => void;
}) {
  const [fromLogo, setFromLogo] = useState<string[]>([]);
  useEffect(() => {
    setFromLogo([]);
    if (!draft.logoUrl) return;
    let on = true;
    logoColors(mediaUrl(draft.logoUrl)).then(
      (c) => on && setFromLogo(c),
      () => undefined,
    );
    return () => {
      on = false;
    };
  }, [draft.logoUrl]);
  const base = tokens ?? DEFAULT_TOKENS;
  // two shades of one logo may read as the same colour once they're made legible
  const seen = new Set<string>();
  const swatches = [...fromLogo.map((c) => [c, 'do logo'] as [string, string]), ...COLOR_PRESETS]
    .filter(([c]) => {
      const a = readableAccent(c);
      return !seen.has(a) && !!seen.add(a);
    })
    .slice(0, 6);
  const current = (picked ?? tokens)?.color.accent ?? null;
  return (
    <div role="radiogroup" aria-label="cores" className="grid grid-cols-3 gap-2.5">
      {swatches.map(([c, name], i) => {
        const accent = readableAccent(c);
        const on = current === accent;
        const t = paletteFrom(c, base);
        return (
          <button
            key={c + i}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={`cor ${name}`}
            onClick={() => {
              if (!readable(t)) return toast.error('Essa cor fica difícil de ler. Tente outra.');
              haptic.tick();
              onPick(t);
            }}
            className={cn(
              'press relative overflow-hidden rounded-lg bg-surface text-left after:pointer-events-none after:absolute after:inset-0 after:rounded-lg after:ring-inset',
              on ? 'after:ring-2 after:ring-primary' : 'after:ring-1 after:ring-line-strong',
            )}
          >
            <span
              aria-hidden
              className="relative block h-11 overflow-hidden"
              style={{
                background: accent,
                color: `color-mix(in srgb, ${t.color.onAccent} 22%, transparent)`,
              }}
            >
              <DishPrint scale={0.28} />
            </span>
            <span className="flex min-h-9 items-center justify-between gap-1 px-2.5 py-1.5">
              <span className="t-caption truncate font-semibold">{name}</span>
              {on ? (
                <span className="grid size-4 shrink-0 place-items-center rounded-full bg-primary text-on-primary">
                  <Check weight="bold" className="size-2.5" aria-hidden />
                </span>
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
