import { useRef, type KeyboardEvent } from 'react';
import { haptic } from '../../lib/haptics.ts';
import { cn } from '../../ui/cn.ts';
import { KindGlyph } from './dishes.tsx';
import { SEGMENTS, type SegmentId } from './segments.ts';

/** What the store sells, one tap on its drawing. Three to a row on a phone, so all of them are seen
 *  without much scrolling; with large text the tiles grow and the rows get shorter by themselves. */
export function SegmentPicker({
  value,
  onPick,
  busy,
}: {
  value: string | null;
  onPick: (id: SegmentId) => void;
  busy?: boolean;
}) {
  const group = useRef<HTMLDivElement>(null);
  const at = SEGMENTS.findIndex((s) => s.id === value);
  // a radiogroup: Tab enters it once, the arrows move inside it and Space chooses
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!by) return;
    const tiles = [...(group.current?.querySelectorAll('button') ?? [])];
    const i = tiles.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    tiles[(i + by + tiles.length) % tiles.length]!.focus();
  };
  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label="o que a loja vende"
      onKeyDown={onKey}
      className="grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-2"
    >
      {SEGMENTS.map((s, i) => {
        const on = value === s.id;
        return (
          <button
            key={s.id}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={s.label}
            tabIndex={i === Math.max(0, at) ? 0 : -1}
            disabled={busy}
            onClick={() => {
              haptic.tick();
              onPick(s.id);
            }}
            className={cn(
              'press flex min-h-[5.25rem] flex-col items-center justify-center gap-1 rounded-md px-1.5 py-2 text-center ring-inset transition-[scale,background-color,box-shadow] duration-(--duration-quick) disabled:opacity-60',
              on
                ? 'bg-spark-soft ring-2 ring-primary'
                : 'bg-surface ring-1 ring-line-strong hover:bg-hover',
            )}
          >
            <KindGlyph kind={s.id} on={on} className="size-10" />
            <span className="t-caption text-balance font-semibold leading-4">
              {s.short ?? s.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
