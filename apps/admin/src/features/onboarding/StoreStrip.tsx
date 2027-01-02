import { CaretRight } from '@phosphor-icons/react';
import type { CSSProperties } from 'react';
import { mediaUrl } from '../../lib/media.ts';
import { cn } from '../../ui/cn.ts';
import { lineOf, statusOf, type StoreLook } from './draft.ts';
import type { Spot } from './flow.ts';

/**
 * The store on phones and tablets: a shop front one thumb tall, under its own awning, that stays at
 * the top while the questions scroll. The icon, the name and one line that follows the open
 * question, so each answer is seen landing without giving up the screen. An answer that changed the
 * store sweeps a light across it once; a tap opens the whole store.
 */
export function StoreStrip({
  look,
  spot,
  spark,
  onOpen,
}: {
  look: StoreLook;
  spot: Spot | null;
  /** changes when an answer changed the store: the light sweeps once */
  spark: number;
  onOpen: () => void;
}) {
  const { draft } = look;
  const name = draft.name.trim();
  const line = lineOf(look, spot);
  const open = statusOf(draft.week, look.timeZone, look.specialDays)?.open;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Ver a loja ao vivo: ${name || 'sem nome ainda'}, ${line}`}
      className="press relative block min-h-18 w-full overflow-hidden rounded-md bg-surface text-left ring-1 ring-line depth-2"
      style={{ '--awning': draft.accent ?? 'var(--stage)' } as CSSProperties}
    >
      <span
        aria-hidden
        className={cn('awning absolute inset-x-0 top-0', spot === 'color' ? 'h-4' : 'h-3')}
      />
      <span
        key={spark}
        aria-hidden
        className={cn(
          'pointer-events-none absolute inset-y-0 left-0 w-2/5 bg-linear-to-r from-transparent via-spark/70 to-transparent opacity-0',
          spark > 0 && 'animate-sweep',
        )}
      />
      <span className="relative flex items-center gap-3 pb-2.5 pl-3 pr-2.5 pt-[1.125rem]">
        <span
          aria-hidden
          className={cn(
            'relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-[12px] bg-spark font-display text-[1.125rem] font-semibold leading-none text-on-spark ring-2 transition-shadow duration-(--duration-smooth)',
            spot === 'logo' ? 'animate-settle ring-spark' : 'ring-surface',
          )}
        >
          {draft.logoUrl ? (
            <img src={mediaUrl(draft.logoUrl)} alt="" className="size-full bg-white object-cover" />
          ) : (
            (name.slice(0, 1) || '?').toUpperCase()
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              'block truncate font-display text-[1rem] font-semibold leading-5 tracking-[-0.015em]',
              !name && 'text-muted',
            )}
          >
            {name || 'Nome da sua loja'}
          </span>
          <span className="t-caption flex items-center gap-1.5 text-muted">
            {open && (spot === 'hours' || spot === 'whatsapp') ? (
              <span aria-hidden className="size-2 shrink-0 rounded-full bg-success" />
            ) : null}
            <span key={line} className="animate-fade-up min-w-0 truncate">
              {line}
            </span>
          </span>
        </span>
        <span className="t-caption inline-flex min-h-8 shrink-0 items-center gap-0.5 rounded-full bg-sunken py-1 pl-3 pr-2 font-semibold text-ink">
          ver loja <CaretRight weight="bold" className="size-3.5" aria-hidden />
        </span>
      </span>
    </button>
  );
}
