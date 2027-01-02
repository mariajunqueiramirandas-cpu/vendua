import { Check, type Icon } from '@phosphor-icons/react';
import { cn } from '../../ui/cn.ts';

export interface MapStep {
  id: string;
  label: string;
  Icon: Icon;
  state: 'done' | 'now' | 'next';
  /** opens it; a step without it only shows where it stands */
  onPick?: (() => void) | undefined;
}

/**
 * Every step of the journey and where the merchant is in it: the rail beside the question from
 * 1200 px and, below that, the sheet the header's place opens. Steps that share a part of the store
 * sit together under its name.
 */
export function StepMap({
  groups,
  label,
}: {
  groups: { id: string; title?: string | undefined; steps: MapStep[] }[];
  label: string;
}) {
  return (
    <nav aria-label={label}>
      <ol className="space-y-1">
        {groups.map((g) => (
          <li key={g.id} className={cn(g.title && 'py-2')}>
            {g.title ? (
              <p className="t-caption mb-1 px-2 font-semibold text-muted">{g.title}</p>
            ) : null}
            <ol className="space-y-1">
              {g.steps.map((x) => (
                <li key={x.id}>
                  <Step x={x} />
                </li>
              ))}
            </ol>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function Step({ x }: { x: MapStep }) {
  const done = x.state === 'done';
  const now = x.state === 'now';
  const inner = (
    <>
      <span
        className={cn(
          'grid size-8 shrink-0 place-items-center rounded-full',
          done
            ? 'bg-success-soft text-success'
            : now
              ? 'bg-spark text-on-spark'
              : 'bg-sunken text-muted',
        )}
      >
        {done ? (
          <Check weight="bold" className="size-4" aria-hidden />
        ) : (
          <x.Icon weight="duotone" className="size-4.5" aria-hidden />
        )}
      </span>
      <span className={cn('min-w-0', x.state === 'next' && 'text-muted')}>
        {x.label}
        {done ? <span className="sr-only">, pronto</span> : null}
      </span>
    </>
  );
  const cls = cn(
    't-body flex min-h-12 w-full items-center gap-3 rounded-md px-2 py-1.5 text-left',
    now && 'bg-surface font-semibold depth-1',
  );
  return x.onPick ? (
    <button
      type="button"
      onClick={x.onPick}
      aria-current={now ? 'step' : undefined}
      className={cn(cls, 'press-row', !now && 'hover:bg-hover')}
    >
      {inner}
    </button>
  ) : (
    <span aria-current={now ? 'step' : undefined} className={cls}>
      {inner}
    </span>
  );
}
