import { CashRegister, LockSimple } from '@phosphor-icons/react';
import { isOwnMethod, type PdvMethod } from '../../lib/api.ts';
import { haptic } from '../../lib/haptics.ts';
import { cn } from '../cn.ts';
import { pdvMethodLabel } from '../PaymentChip.tsx';
import { pdvMethodIcon, pdvMethodOrder, type OwnMethod } from './methods.ts';

/** The counter's methods as big buttons, the store's own last; the picked ones carry the primary fill. */
export function MethodPicker({
  value,
  onPick,
  custom,
  label = 'forma de pagamento',
  className,
}: {
  value: readonly string[];
  onPick: (m: PdvMethod) => void;
  custom?: readonly OwnMethod[] | undefined;
  label?: string;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn('grid grid-cols-3 gap-2', className)}>
      {pdvMethodOrder([], custom).map((m) => {
        const Icon = pdvMethodIcon(m);
        const name = pdvMethodLabel(m, custom);
        const on = value.includes(m);
        return (
          <button
            key={m}
            type="button"
            aria-pressed={on}
            title={isOwnMethod(m) ? name : undefined}
            onClick={() => {
              haptic.tick();
              onPick(m);
            }}
            className={cn(
              'press t-label flex min-h-[72px] min-w-0 flex-col items-center justify-center gap-1 rounded-md px-1.5 py-2 text-center ring-1',
              on
                ? 'bg-primary text-on-primary ring-primary depth-1'
                : 'bg-surface text-ink ring-line-strong hover:bg-hover',
            )}
          >
            <Icon weight={on ? 'fill' : 'duotone'} className="size-7 shrink-0" aria-hidden />
            <span className="line-clamp-2 w-full text-balance break-words leading-tight">
              {name}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** The caixa in a word: open (alive, so lime) or closed (a sale needs it opened first). */
export function CaixaBadge({
  open,
  detail,
  className,
}: {
  open: boolean;
  detail?: string | undefined;
  className?: string;
}) {
  return (
    <span
      className={cn(
        't-caption inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 font-semibold',
        open ? 'bg-spark-soft text-ink' : 'bg-warning-soft text-warning',
        className,
      )}
    >
      {open ? (
        <CashRegister weight="bold" className="size-4" aria-hidden />
      ) : (
        <LockSimple weight="bold" className="size-4" aria-hidden />
      )}
      {open ? 'Caixa aberto' : 'Caixa fechado'}
      {detail ? <span className="font-medium text-muted">· {detail}</span> : null}
    </span>
  );
}
