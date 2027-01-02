import type { CSSProperties, ReactNode } from 'react';
import { Confetti } from '../../ui/Celebration.tsx';
import { Mascote, type Pose } from '../../ui/Mascote.tsx';
import { glowOf } from './Vitrine.tsx';

/**
 * The journey's two big moments, the store created and the store on air, told the same way. On
 * phones and tablets the shop window itself, its awning open and the store rising lit out of it with
 * Duá beside it; from 1200 px the window already stands beside the page, so the words stay on paper.
 */
export function LaunchHero({
  title,
  line,
  party,
  pose,
  phone,
  accent,
}: {
  title: string;
  line: ReactNode;
  /** confetti: something really did just open */
  party: boolean;
  pose: Pose;
  /** the store, as it is now */
  phone: ReactNode;
  accent: string | null;
}) {
  return (
    <>
      <section
        className="relative overflow-hidden rounded-xl text-on-stage depth-2 lg:hidden"
        style={{ background: 'linear-gradient(180deg, var(--stage) 0%, var(--stage-deep) 100%)' }}
      >
        <span
          aria-hidden
          className="awning block h-7 [--awning-w:22px]"
          style={{ '--awning': accent ?? 'var(--chart)' } as CSSProperties}
        />
        <span
          aria-hidden
          className="pointer-events-none absolute -bottom-40 left-1/2 aspect-square w-[32rem] -translate-x-1/2 rounded-full opacity-70"
          style={{
            background: `radial-gradient(closest-side, color-mix(in srgb, ${glowOf(accent)} 45%, transparent), transparent)`,
          }}
        />
        <div className="relative px-5 pt-5 sm:px-7">
          <h1 className="t-moment text-balance text-[2.25rem] leading-[2.5rem] sm:text-[2.5rem] sm:leading-[2.75rem]">
            {title}
          </h1>
          <p className="t-body-lg mt-2 text-pretty text-on-stage-muted">{line}</p>
        </div>
        <div className="relative mx-auto mt-6 h-[14rem] w-[13rem] overflow-hidden">{phone}</div>
        {party ? <Confetti /> : null}
        {/* Duá on the shelf beside the store, on a cream disc (on forest, always) */}
        <span
          aria-hidden
          data-dark
          className="dua-disc absolute bottom-4 left-[max(1rem,calc(50%-11.5rem))] grid size-20 place-items-center depth-2"
        >
          <Mascote pose={pose} size={80} className="size-[4.5rem]" />
        </span>
        <div aria-hidden className="relative mx-5 h-px bg-stage-line">
          <span className="absolute left-1/2 top-0 h-4 w-44 -translate-x-1/2 -translate-y-1/2 rounded-[50%] bg-black/40 blur-md" />
        </div>
        <div aria-hidden className="h-5" />
      </section>

      <section className="relative hidden items-end gap-6 pb-2 lg:flex">
        {party ? <Confetti /> : null}
        <span
          aria-hidden
          className="dua-disc grid size-32 shrink-0 place-items-center bg-spark-soft"
        >
          <Mascote pose={pose} size={128} className="size-[7.5rem]" />
        </span>
        <div className="min-w-0 pb-2">
          <h1 className="t-moment text-balance text-[3rem] leading-[3.25rem]">{title}</h1>
          <p className="t-body-lg mt-2 text-pretty text-muted">{line}</p>
        </div>
      </section>
    </>
  );
}

/** "14 de março" */
export const dayOf = (at: string | number | Date) =>
  new Date(at).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long' });
