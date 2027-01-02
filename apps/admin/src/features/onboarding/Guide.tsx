import type { ReactNode } from 'react';
import { cn } from '../../ui/cn.ts';
import { Mascote } from '../../ui/Mascote.tsx';

/**
 * Duá's line under a question's title, in signup and in the setup: the hint is his (it already
 * speaks in the first person), and the answer just given gets his praise in front of it ("Ficou a
 * sua cara! Confira o número e os dias.").
 */
export function Say({ praise, children }: { praise?: ReactNode; children?: ReactNode }) {
  if (!praise && !children) return null;
  return (
    <div className="flex items-start gap-3">
      <span
        aria-hidden
        className={cn(
          'dua-disc grid size-9 shrink-0 place-items-center bg-spark-soft',
          praise && 'animate-pop',
        )}
      >
        <Mascote pose={praise ? 'avatar-feliz' : 'avatar-ola'} size={36} className="size-8" />
      </span>
      <p
        role={praise ? 'status' : undefined}
        // the first line's middle on the face's middle (26 px line, 36 px disc)
        className="t-body-lg min-w-0 max-w-[34rem] text-pretty pt-1 text-muted"
      >
        {praise ? <strong className="font-semibold text-ink">{praise} </strong> : null}
        {children}
      </p>
    </div>
  );
}
