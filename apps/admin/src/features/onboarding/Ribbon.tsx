import { CaretDown, Check } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { cn } from '../../ui/cn.ts';

// The one header of the whole journey, signup and setup alike: the wordmark, where the merchant is
// ("WhatsApp e horários, 2 de 5": in the setup a tap opens the map below 1200 px) and the way out,
// with a hairline under it that fills part by part. From 1200 px there's room to say the journey in
// three words: cadastro, sua loja, no ar.

/** The page's columns from 1200 px (the map, the question, the window): the header uses the
 *  same tracks, so the wordmark sits over the map and the place over the question. */
export const TRACKS =
  'lg:grid lg:grid-cols-[13rem_minmax(0,34rem)_minmax(22rem,1fr)] lg:gap-10 xl:grid-cols-[14rem_minmax(0,34rem)_minmax(22rem,1fr)] xl:gap-14';

export type Phase = 'cadastro' | 'loja' | 'ar';

const PHASES: { id: Phase; label: string }[] = [
  { id: 'cadastro', label: 'cadastro' },
  { id: 'loja', label: 'sua loja' },
  { id: 'ar', label: 'no ar' },
];

export interface RibbonProps {
  phase: Phase;
  /** each part and how much of it is answered (0..1); `span`: how many screens it has */
  parts: { id: string; fill: number; span?: number }[];
  /** the open question's name, or where the screen is */
  place: string;
  /** "3 de 5" beside the place */
  count?: string | undefined;
  /** opens the map of questions (phones and tablets; it's beside the question from 1200 px) */
  onPlace?: (() => void) | undefined;
  exit?: ReactNode;
  /** everything full, in the colour of things that are done */
  done?: boolean | undefined;
}

export function Ribbon({ phase, parts, place, count, onPlace, exit, done }: RibbonProps) {
  const total = parts.reduce((a, p) => a + (p.span ?? 1), 0) || 1;
  const overall = Math.round((parts.reduce((a, p) => a + p.fill * (p.span ?? 1), 0) / total) * 100);
  const at = PHASES.findIndex((p) => p.id === phase);
  const label = (
    <>
      <span className="truncate font-semibold text-ink">{place}</span>
      {count ? <span className="tnum shrink-0 font-medium text-muted">{count}</span> : null}
    </>
  );
  return (
    <header className="sticky top-0 z-30 bg-bg/95 pt-[env(safe-area-inset-top)] backdrop-blur-sm kb:static">
      <div
        className={cn(
          'mx-auto flex min-h-14 max-w-[84rem] items-center gap-3 px-4 md:px-8',
          TRACKS,
          'lg:min-h-16',
        )}
      >
        <p className="font-display text-[1.125rem] font-semibold leading-none tracking-[-0.01em]">
          venduá
        </p>
        <div className="flex min-w-0 flex-1 justify-center lg:justify-start">
          {onPlace ? (
            <>
              <button
                type="button"
                onClick={onPlace}
                aria-label={`${place}${count ? `, ${count}` : ''}. Ver todos os passos`}
                // 40 px to the eye, a whole thumb to the finger
                className="press t-label relative inline-flex min-h-10 min-w-0 max-w-full items-center gap-1.5 rounded-full bg-sunken py-1 pl-3.5 pr-2.5 after:absolute after:inset-x-0 after:-inset-y-1 lg:hidden"
              >
                {label}
                <CaretDown weight="bold" className="size-3.5 shrink-0 text-muted" aria-hidden />
              </button>
              <span className="t-label hidden min-w-0 items-center gap-1.5 lg:inline-flex">
                {label}
              </span>
            </>
          ) : (
            <span className="t-label inline-flex min-w-0 items-center gap-1.5">{label}</span>
          )}
        </div>
        <div className="flex shrink-0 items-center justify-end gap-4 lg:justify-between">
          <ol className="t-caption hidden items-center gap-2 lg:flex" aria-label="a jornada">
            {PHASES.map((p, i) => {
              const past = i < at || (i === at && !!done);
              return (
                <li
                  key={p.id}
                  aria-current={i === at ? 'step' : undefined}
                  className={cn(
                    'inline-flex items-center gap-1',
                    i === at ? 'font-semibold text-ink' : 'text-muted',
                    i > 0 && 'before:mr-1 before:h-px before:w-4 before:bg-line-strong',
                  )}
                >
                  {past ? (
                    <Check weight="bold" className="size-3.5 text-success" aria-label="pronto" />
                  ) : null}
                  {p.label}
                </li>
              );
            })}
          </ol>
          {exit ?? <span className="block w-11" aria-hidden />}
        </div>
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={done ? 100 : overall}
        aria-valuetext={`${place}${count ? `, ${count}` : ''}`}
        aria-label="andamento"
        className="grid gap-[3px] px-[3px]"
        style={{
          gridTemplateColumns: parts.map((p) => `minmax(0, ${p.span ?? 1}fr)`).join(' '),
        }}
      >
        {parts.map((p) => (
          <span key={p.id} className="block h-[3px] overflow-hidden rounded-full bg-line-strong">
            <span
              className={cn(
                'block h-full rounded-full transition-[width] duration-(--duration-smooth) ease-(--ease-soft)',
                done ? 'bg-success' : 'bg-primary',
              )}
              style={{ width: `${(done ? 1 : Math.min(1, Math.max(0, p.fill))) * 100}%` }}
            />
          </span>
        ))}
      </div>
    </header>
  );
}
