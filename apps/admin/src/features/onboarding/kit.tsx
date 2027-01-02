import { Check, CheckCircle } from '@phosphor-icons/react';
import { createContext, useContext, useState, type ReactNode } from 'react';
import type { StoreView } from '../../lib/api.ts';
import { haptic } from '../../lib/haptics.ts';
import { cn } from '../../ui/cn.ts';
import { StepFrame } from '../../ui/StepFrame.tsx';
import type { Draft } from './draft.ts';
import type { Spot } from './flow.ts';
import { Say } from './Guide.tsx';
import type { Segment } from './segments.ts';

// What the journey's screens are made of.

export interface ScreenProps {
  s: StoreView;
  draft: Draft;
  patch: (d: Partial<Draft>) => void;
  /** PATCH /store; false when Core said no (the toast already told the merchant why) */
  save: (body: Record<string, unknown>) => Promise<boolean>;
  next: (praise?: string) => void;
  back: (() => void) | null;
  segment: Segment;
  /** the person filling it in: their verified WhatsApp and name suggest answers */
  me: { name: string; phone: string };
  /** an answer just changed the store: its light swells */
  glow: () => void;
}

/** on a `sm` button: 40 px to the eye, a whole thumb (48) to the finger */
export const THUMB = 'after:absolute after:inset-x-0 after:-inset-y-1';

export function useBusy() {
  const [busy, setBusy] = useState(false);
  return [busy, (p: Promise<unknown>) => (setBusy(true), p.finally(() => setBusy(false)))] as const;
}

/** What the screen around a question lends it: Duá's praise for the last answer, and the light. */
export const Voice = createContext<{
  praise: string | null;
  /** marks the part of the store being changed right now */
  light: (s: Spot) => void;
}>({ praise: null, light: () => undefined });

/** One screen of the journey: the title, Duá's line, the answers, and the bar at the bottom. */
export function Frame({ hint, ...p }: Parameters<typeof StepFrame>[0]) {
  const { praise } = useContext(Voice);
  return (
    <StepFrame
      enter={false}
      big
      {...p}
      lead={hint || praise ? <Say praise={praise}>{hint}</Say> : undefined}
    />
  );
}

/** Touching or focusing what's inside lights the part of the store it changes. */
export function Lit({
  spot,
  as: As = 'div',
  className,
  children,
}: {
  spot: Spot;
  as?: 'div' | 'section';
  className?: string | undefined;
  children: ReactNode;
}) {
  const { light } = useContext(Voice);
  const on = () => light(spot);
  return (
    <As className={className} onFocusCapture={on} onPointerDownCapture={on}>
      {children}
    </As>
  );
}

/** One block of a screen: a small title, a line on why, and its fields. */
export function Section({
  title,
  hint,
  optional,
  spot,
  children,
}: {
  title: ReactNode;
  hint?: ReactNode;
  optional?: boolean;
  /** the part of the store it changes */
  spot?: Spot;
  children: ReactNode;
}) {
  const cls = 'space-y-4 border-t border-line pt-6 first:border-t-0 first:pt-0';
  const inner = (
    <>
      <div>
        <h2 className="t-title-2 flex items-baseline gap-2">
          {title}
          {optional ? <span className="t-caption font-sans text-muted">opcional</span> : null}
        </h2>
        {hint ? <p className="t-body mt-1 text-pretty text-muted">{hint}</p> : null}
      </div>
      {children}
    </>
  );
  return spot ? (
    <Lit as="section" spot={spot} className={cls}>
      {inner}
    </Lit>
  ) : (
    <section className={cls}>{inner}</section>
  );
}

/** A yes-or-no answer as a tile with its picture: retirada, entrega, each way to be paid. */
export function Tile({
  on,
  onClick,
  icon,
  title,
  body,
}: {
  on: boolean;
  onClick: () => void;
  icon: ReactNode;
  title: string;
  body: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      onClick={() => {
        haptic.tick();
        onClick();
      }}
      className={cn(
        'press relative flex min-h-28 flex-col items-start justify-between gap-3 rounded-lg p-4 text-left ring-inset transition-[scale,background-color,box-shadow] duration-(--duration-quick)',
        on
          ? 'bg-spark-soft ring-2 ring-primary'
          : 'bg-surface ring-1 ring-line-strong hover:bg-hover',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'grid size-11 place-items-center rounded-full transition-colors [&_svg]:size-6',
          on ? 'bg-spark text-on-spark' : 'bg-sunken text-ink',
        )}
      >
        {icon}
      </span>
      <span>
        <span className="block font-semibold">{title}</span>
        <span className="t-caption block text-muted">{body}</span>
      </span>
      <span
        aria-hidden
        className={cn(
          'absolute right-3 top-3 grid size-6 place-items-center rounded-full ring-2',
          on ? 'bg-primary text-on-primary ring-primary' : 'ring-line-strong',
        )}
      >
        {on ? <Check weight="bold" className="size-3.5" /> : null}
      </span>
    </button>
  );
}

/** Something already settled, said in one line instead of asked again. */
export function Settled({ children }: { children: ReactNode }) {
  return (
    <p className="t-body flex items-start gap-2.5 rounded-md bg-success-soft px-4 py-3 text-ink">
      <CheckCircle weight="fill" className="mt-px size-5 shrink-0 text-success" aria-hidden />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** A detour offered in place: bring the menu from another app. */
export function Detour({
  icon,
  title,
  body,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  body: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="press flex min-h-14 w-full items-center gap-3 rounded-lg border border-dashed border-line-strong px-4 py-3 text-left hover:bg-hover"
    >
      <span
        aria-hidden
        className="grid size-10 shrink-0 place-items-center rounded-full bg-sunken [&_svg]:size-5"
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{title}</span>
        <span className="t-caption block text-muted">{body}</span>
      </span>
    </button>
  );
}
