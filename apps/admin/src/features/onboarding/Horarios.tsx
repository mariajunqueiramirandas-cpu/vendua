import { Clock, Minus, Plus, WhatsappLogo } from '@phosphor-icons/react';
import { whatsappDigits } from '@vendua/kernel/rules';
import { useEffect, useState } from 'react';
import { phone as fmtPhone } from '../../lib/format.ts';
import { haptic } from '../../lib/haptics.ts';
import { IconButton } from '../../ui/Button.tsx';
import { cn } from '../../ui/cn.ts';
import { Disclosure } from '../../ui/Disclosure.tsx';
import { Chips, Field, PhoneInput, TimeInput } from '../../ui/fields.tsx';
import { fromWeek, TimeRangeField, type WeekModel } from '../../ui/TimeRangeField.tsx';
import { statusOf } from './draft.ts';
import { Frame, Section, useBusy, type ScreenProps } from './kit.tsx';
import type { HoursPreset } from './segments.ts';

// 2 · WhatsApp e horários: how customers reach the store, and when it's open.

const PRESETS: Record<HoursPreset, { label: string; days: readonly number[] }> = {
  todos: { label: 'Todos os dias', days: [0, 1, 2, 3, 4, 5, 6] },
  sab: { label: 'Segunda a sábado', days: [1, 2, 3, 4, 5, 6] },
  tdom: { label: 'Terça a domingo', days: [0, 2, 3, 4, 5, 6] },
  semana: { label: 'Segunda a sexta', days: [1, 2, 3, 4, 5] },
  fim: { label: 'Fim de semana', days: [0, 6] },
};

export const build = (days: readonly number[], open: string, close: string): WeekModel =>
  Array.from({ length: 7 }, (_, d) => (days.includes(d) ? [{ open, close }] : []));

/** Which preset (and hours) a saved week is, or null when it's more custom than that. */
export function detect(w: WeekModel): { preset: HoursPreset; open: string; close: string } | null {
  const days = w.flatMap((r, d) => (r.length ? [d] : []));
  const first = w[days[0] ?? 0]?.[0];
  if (!first) return null;
  if (
    !days.every(
      (d) => w[d]!.length === 1 && w[d]![0]!.open === first.open && w[d]![0]!.close === first.close,
    )
  )
    return null;
  const hit = (Object.keys(PRESETS) as HoursPreset[]).find(
    (k) => PRESETS[k].days.length === days.length && PRESETS[k].days.every((d) => days.includes(d)),
  );
  return hit ? { preset: hit, open: first.open, close: first.close } : null;
}

/** "18:00" half an hour later or earlier, around the clock. */
export const shift = (t: string, by: number) => {
  const m = (Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) + by + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

export function HorariosScreen({ s, draft, patch, save, next, back, segment, me }: ScreenProps) {
  const [busy, run] = useBusy();

  // the number signup (or sign-in) just confirmed is the likeliest answer
  const [wa, setWa] = useState(fmtPhone(s.profile.whatsapp ?? (me.phone || null)));
  const digits = whatsappDigits(wa);
  useEffect(() => patch({ whatsapp: !!digits }), [digits, patch]);

  // a first visit shows the week a store like this usually keeps
  const typical = segment.hours;
  const [first] = useState(() => {
    const saved = detect(draft.week);
    const any = draft.week.some((d) => d.length);
    return {
      fresh: !any,
      preset: saved?.preset ?? (any ? ('custom' as const) : typical.preset),
      open: saved?.open ?? typical.open,
      close: saved?.close ?? typical.close,
    };
  });
  const [preset, setPreset] = useState<HoursPreset | 'custom'>(first.preset);
  const [open, setOpen] = useState(first.open);
  const [close, setClose] = useState(first.close);
  useEffect(() => {
    if (first.fresh)
      patch({ week: build(PRESETS[typical.preset].days, typical.open, typical.close) });
    // on arrival only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const apply = (p: HoursPreset, o: string, c: string) => {
    setPreset(p);
    setOpen(o);
    setClose(c);
    patch({ week: build(PRESETS[p].days, o, c) });
  };
  const status = statusOf(draft.week, s.hours.timezone, s.specialDays);

  const missing = !digits
    ? 'Coloque o WhatsApp da loja com DDD.'
    : !status
      ? 'Deixe pelo menos um dia aberto.'
      : null;
  const submit = async () => {
    const body: Record<string, unknown> = { hours: fromWeek(draft.week) };
    if (digits !== s.profile.whatsapp) body.profile = { whatsapp: digits };
    // apart, as each is its own change: a refused number doesn't take the hours with it
    if (body.profile && !(await save({ profile: body.profile }))) return;
    if (!(await save({ hours: body.hours }))) return;
    next('Agora o cliente sabe quando te achar.');
  };
  // the usual week of a store like this comes first
  const order = [
    typical.preset,
    ...(Object.keys(PRESETS) as HoursPreset[]).filter((k) => k !== typical.preset),
  ];
  return (
    <Frame
      title="WhatsApp e horários"
      hint={
        first.fresh
          ? 'Já deixei o que costuma funcionar para lojas como a sua. Confira e ajuste.'
          : 'Confira o número e os dias em que você atende.'
      }
      back={back}
      busy={busy}
      disabled={!!missing}
      why={missing}
      onSubmit={() => void run(submit())}
    >
      <div className="space-y-7">
        <Section title="WhatsApp da loja" spot="whatsapp">
          <Field
            label={
              <span className="inline-flex items-center gap-2">
                <WhatsappLogo weight="fill" className="size-5 text-success" aria-hidden /> Número
                com DDD
              </span>
            }
            htmlFor="ob-wa"
            error={wa && !digits ? 'Faltam números: DDD e o número, como (22) 99999-0000.' : null}
            helper={
              !s.profile.whatsapp && me.phone
                ? 'É o que você confirmou no cadastro. Se os clientes falam com outro, troque.'
                : 'É por ele que os clientes falam com você.'
            }
          >
            <PhoneInput id="ob-wa" value={wa} onChange={(v) => setWa(v)} />
          </Field>
        </Section>

        <Section title="Quando abre" spot="hours">
          <Chips
            label="dias de funcionamento"
            value={preset}
            onChange={(p) => (p === 'custom' ? setPreset('custom') : apply(p, open, close))}
            options={[
              ...order.map((k) => ({ value: k, label: PRESETS[k].label })),
              ...(preset === 'custom' ? [{ value: 'custom' as const, label: 'Do meu jeito' }] : []),
            ]}
          />
          {preset !== 'custom' ? (
            <div className="divide-y divide-line rounded-lg bg-surface px-4 depth-1">
              <TimeDial
                label="Abre às"
                name="abre às"
                value={open}
                onChange={(t) => apply(preset, t, close)}
              />
              <TimeDial
                label="Fecha às"
                name="fecha às"
                value={close}
                onChange={(t) => apply(preset, open, t)}
              />
            </div>
          ) : null}
          <p
            role="status"
            className={cn(
              't-body flex items-center gap-2 rounded-md px-4 py-3',
              status?.open ? 'bg-success-soft' : 'bg-sunken',
            )}
          >
            <Clock
              weight="duotone"
              className={cn('size-5 shrink-0', status?.open ? 'text-success' : 'text-muted')}
              aria-hidden
            />
            <span>
              {!status ? (
                'Nenhum dia aberto ainda.'
              ) : (
                <>
                  Com esse horário, o cliente vê:{' '}
                  <strong className="font-semibold">
                    {status.label}
                    {status.when ? `${status.open ? ', ' : ': '}${status.when}` : ''}
                  </strong>
                </>
              )}
            </span>
          </p>
          <Disclosure
            title="Cada dia é diferente?"
            summary="Ajuste dia por dia, com almoço e jantar"
            defaultOpen={preset === 'custom'}
          >
            <TimeRangeField
              value={draft.week}
              onChange={(week) => {
                setPreset('custom');
                patch({ week });
              }}
            />
          </Disclosure>
        </Section>
      </div>
    </Frame>
  );
}

/** A time set by thumb, half an hour a tap, or typed as people say it ("18h30"). */
function TimeDial({
  label,
  name,
  value,
  onChange,
}: {
  label: string;
  name: string;
  value: string;
  onChange: (t: string) => void;
}) {
  const move = (by: number) => {
    haptic.tick();
    onChange(shift(value, by));
  };
  return (
    <div
      role="group"
      aria-label={label}
      className="flex min-h-16 flex-wrap items-center justify-between gap-x-3 py-2"
    >
      <span className="font-semibold" aria-hidden>
        {label}
      </span>
      <span className="flex items-center gap-1">
        <IconButton label={`${name}: meia hora antes`} variant="quiet" onClick={() => move(-30)}>
          <Minus />
        </IconButton>
        <TimeInput label={name} value={value} onCommit={onChange} />
        <IconButton label={`${name}: meia hora depois`} variant="quiet" onClick={() => move(30)}>
          <Plus />
        </IconButton>
      </span>
    </div>
  );
}
