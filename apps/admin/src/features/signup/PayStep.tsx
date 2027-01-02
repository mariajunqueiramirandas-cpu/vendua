import {
  BellRinging,
  CalendarCheck,
  CheckCircle,
  CreditCard,
  Key,
  LockSimple,
  PixLogo,
  ShieldCheck,
  Storefront,
  type Icon,
} from '@phosphor-icons/react';
import { useState, type ReactNode } from 'react';
import { api, ApiError, type Plan } from '../../lib/api.ts';
import { money } from '../../lib/format.ts';
import { haptic } from '../../lib/haptics.ts';
import { useMutation } from '../../lib/query.ts';
import { Button } from '../../ui/Button.tsx';
import { cn } from '../../ui/cn.ts';
import { messageOf } from '../../ui/feedback.tsx';
import { Field, TextInput } from '../../ui/fields.tsx';
import { Notice } from '../../ui/Notice.tsx';
import { perMonth, publicPlans } from '../../ui/PlanCard.tsx';
import { CLOSED_LINE, PlanCompare, promiseOf } from '../../ui/PlanPicker.tsx';
import { Frame } from '../onboarding/kit.tsx';
import { dayOf } from '../onboarding/LaunchHero.tsx';
import { CouponField, couponError, discountLine, useSignupCoupon } from './coupon.tsx';
import { CREATE_ERR, stepFor, type FlowProps, type PlansData } from './flow.ts';
import type { Verified } from './progress.ts';
import { ReferralNote, useSignupReferral } from './referral.tsx';

// 4 · pagamento: the plan, what happens and when, and the button that makes the store.

const METHODS: { id: 'pix' | 'card'; Icon: Icon; title: string; body: string }[] = [
  {
    id: 'pix',
    Icon: PixLogo,
    title: 'Pix todo mês',
    body: 'A fatura chega com um Pix, e você paga no app do banco.',
  },
  {
    id: 'card',
    Icon: CreditCard,
    title: 'Cartão de crédito',
    body: 'Cobrança automática. O cartão fica só com o Mercado Pago.',
  },
];

const DAY = 86_400_000;
/** how long before the end Core's reminder goes out */
const NUDGE_DAYS = 3;

/** The trial's moments: today, the reminder (when there's time for one) and the first charge. */
export function momentsOf(days: number, now = Date.now()) {
  const end = now + days * DAY;
  return {
    nudge: days > NUDGE_DAYS ? end - NUDGE_DAYS * DAY : null,
    end,
  };
}

/** The trial told as what happens when, each moment with what it costs on the right: "sem cobrança
 *  agora" is something to see, not to take on faith. */
function TrialTimeline({
  plan,
  days,
  firstMonths,
}: {
  plan: Plan;
  days: number;
  /** a coupon's discount on the first paid months, worded (Core's amounts) */
  firstMonths?: string | null | undefined;
}) {
  const at = momentsOf(days);
  const steps: { id: string; Icon: Icon; when: string; what: ReactNode; cost: string }[] = [
    {
      id: 'hoje',
      Icon: Storefront,
      when: 'Hoje',
      what: 'A loja abre para pedidos. Nenhum cartão é pedido.',
      cost: money(0),
    },
    ...(at.nudge
      ? [
          {
            id: 'aviso',
            Icon: BellRinging,
            when: `${dayOf(at.nudge)}, ${NUDGE_DAYS} dias antes`,
            what: 'Um aviso no WhatsApp: o teste está acabando.',
            cost: money(0),
          },
        ]
      : []),
    {
      id: 'fim',
      Icon: CalendarCheck,
      when: `${dayOf(at.end)}, fim do teste`,
      what: firstMonths
        ? `Se quiser continuar, começa o ${plan.name} com o cupom: ${firstMonths}.`
        : `Se quiser continuar, começa o ${plan.name}. Pix ou cartão, você escolhe.`,
      cost: firstMonths ? 'com desconto' : (perMonth(plan) ?? ''),
    },
  ];
  return (
    <section
      aria-label="como funciona o teste grátis"
      className="overflow-hidden rounded-lg bg-surface depth-1"
    >
      <p className="flex items-center gap-2.5 bg-success-soft px-4 py-3 font-semibold">
        <ShieldCheck weight="fill" className="size-5 shrink-0 text-success" aria-hidden />
        Sem cartão e sem cobrança agora
      </p>
      <ol className="px-4 pb-4 pt-4">
        {steps.map((st, i) => (
          <li key={st.id} className="relative flex gap-3.5 pb-5 last:pb-0">
            {/* the days between one moment and the next */}
            {i < steps.length - 1 ? (
              <span
                aria-hidden
                className={cn(
                  'absolute bottom-0 left-5 top-10 w-0.5 -translate-x-1/2',
                  i === 0 ? 'bg-spark noite:bg-spark/60' : 'bg-line-strong',
                )}
              />
            ) : null}
            <span
              aria-hidden
              className={cn(
                'relative grid size-10 shrink-0 place-items-center rounded-full',
                i === 0 ? 'bg-spark text-on-spark' : 'bg-sunken text-muted',
              )}
            >
              <st.Icon weight="duotone" className="size-5.5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="font-semibold">{st.when}</span>
                <span
                  className={cn(
                    'tnum font-display font-semibold',
                    i < steps.length - 1 ? 'text-success' : 'text-ink',
                  )}
                >
                  {st.cost}
                </span>
              </span>
              <span className="t-body mt-0.5 block text-pretty text-muted">{st.what}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="t-caption border-t border-line px-4 py-3 text-muted">
        Não quer continuar? É só não pagar: a loja pausa os pedidos e nada é cobrado.
      </p>
    </section>
  );
}

/**
 * The plan, on the last screen: the chosen one as a single row (the site's pick, or the one with
 * the trial) with "trocar"; open, every public plan as a compact radio row and the comparison.
 */
function PlanChoice({
  plans,
  selected,
  onSelect,
  trial,
}: {
  plans: PlansData;
  selected: string | null;
  onSelect: (id: string) => void;
  /** the free days show beside the plans that have them */
  trial: boolean;
}) {
  const list = publicPlans(plans.plans);
  const chosen = list.find((p) => p.id === selected);
  const [open, setOpen] = useState(!chosen);
  const row = (p: Plan, on: boolean) => (
    <span className="min-w-0 flex-1">
      <span className="flex items-baseline justify-between gap-3">
        <span className="font-display text-[1.125rem] font-semibold leading-6 tracking-[-0.01em]">
          {p.name}
        </span>
        <span className="tnum shrink-0 font-display font-semibold">{perMonth(p)}</span>
      </span>
      <span className="mt-1 flex items-start justify-between gap-3">
        <span className="t-caption min-w-0 text-muted">
          {p.available ? promiseOf(p) : CLOSED_LINE}
        </span>
        {on ? (
          <CheckCircle weight="fill" className="size-6 shrink-0 text-primary" aria-hidden />
        ) : trial && p.available && p.trialDays > 0 ? (
          <span className="t-caption shrink-0 font-semibold text-success">
            {p.trialDays} dias grátis
          </span>
        ) : null}
      </span>
      {p.recommended ? (
        <span className="t-caption mt-2 inline-block rounded-full bg-spark px-2 py-0.5 font-semibold text-on-spark">
          recomendado
        </span>
      ) : null}
    </span>
  );
  if (!open && chosen)
    return (
      <div>
        <div className="mb-2 flex items-center justify-between gap-3">
          <h2 className="t-label">Seu plano</h2>
          <button
            type="button"
            aria-expanded={false}
            onClick={() => setOpen(true)}
            className="t-label -my-2 -mr-2 inline-flex min-h-12 items-center rounded-md px-2 underline underline-offset-2 hover:bg-hover"
          >
            {list.length > 1 ? 'trocar de plano' : 'ver o que vem nele'}
          </button>
        </div>
        <div className="flex rounded-lg bg-surface p-4 depth-1">{row(chosen, false)}</div>
      </div>
    );
  return (
    <div className="space-y-3">
      <div role="radiogroup" aria-label="planos" className="space-y-2">
        {list.map((p) => {
          const on = p.id === selected;
          return (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={!p.available}
              onClick={() => {
                haptic.tick();
                onSelect(p.id);
              }}
              className={cn(
                'press flex w-full items-center gap-3 rounded-lg bg-surface p-4 text-left transition-[box-shadow,background-color] hover:bg-hover disabled:opacity-60',
                on ? 'ring-2 ring-primary depth-1' : 'ring-1 ring-line',
              )}
            >
              {row(p, on)}
            </button>
          );
        })}
      </div>
      <PlanCompare plans={plans.plans} trial={trial} />
      {chosen ? (
        <Button variant="secondary" block onClick={() => setOpen(false)}>
          ficar com o {chosen.name}
        </Button>
      ) : null}
    </div>
  );
}

export function PayStep({
  d,
  patch,
  go,
  plans,
  notice,
  verified,
  onExpired,
  onCreated,
}: FlowProps & {
  verified: Verified;
  /** the confirmed WhatsApp no longer counts: it takes a new code */
  onExpired: () => void;
  onCreated: (r: Awaited<ReturnType<typeof api.signup.create>>) => void;
}) {
  const plan: Plan | undefined = plans.plans.find((p) => p.id === d.planId);
  const [err, setErr] = useState<string | null>(null);
  // a coupon (ADR 0042): Core says what it gives on this plan; its free days replace the trial
  const coupon = useSignupCoupon(d.coupon, d.planId);
  const [couponErr, setCouponErr] = useState<string | null>(null);
  const applied = d.coupon && coupon.data && !coupon.isError && !couponErr ? coupon.data : null;
  const couponDays = applied?.coupon.freeDays ?? 0;
  // a store's referral (migration 0120): a welcome month on top of the trial, once per WhatsApp;
  // a coupon's free days win over it
  const referral = useSignupReferral(d.referral, d.planId, verified.token);
  const welcomeDays =
    !couponDays && !d.byCode && plans.billing.available && referral.data?.referral.kind === 'store'
      ? referral.data.referral.welcomeDays
      : 0;
  // Core refuses free days with an access code (COUPON_NEEDS_BILLING): with billing on, the
  // coupon's free days win over the code the owner picked
  const codeChosen = d.byCode && !(couponDays > 0 && plans.billing.available);
  const byCode = plans.billing.accessCode && (!plans.billing.available || codeChosen);
  const [code, setCode] = useState('');
  // a parallel signup from this phone took its one trial meanwhile: pay like any other
  const [trialLost, setTrialLost] = useState(false);
  const planTrialDays = plan?.trialDays ?? 0;
  const firstMonths = applied ? discountLine(applied) : null;
  const planTrial =
    !byCode &&
    plans.billing.available &&
    planTrialDays > 0 &&
    !!verified.trialEligible &&
    !trialLost;
  const freeDays = couponDays || welcomeDays;
  const trial = freeDays > 0 || planTrial;
  const trialDays = freeDays || planTrialDays;
  // a coupon still being checked, or refused: fix or take it off before creating the store
  const couponPending = !!d.coupon && !applied;
  const create = useMutation({
    mutationFn: () =>
      api.signup.create({
        signupToken: verified.token,
        ...(d.salesLead ? { salesLead: d.salesLead } : {}),
        planId: d.planId!,
        ...(freeDays ? {} : trial ? { trial: true } : { method: d.method }),
        ...(applied ? { coupon: d.coupon! } : {}),
        // an unknown code is dropped by Core, never in the way
        ...(d.referral && referral.data ? { referral: d.referral } : {}),
        storeName: d.storeName.trim(),
        slug: d.slug,
        ownerName: d.ownerName.trim(),
        email: d.email.trim(),
        document: d.document,
        ...(d.segment ? { segment: d.segment } : {}),
        ...(byCode ? { accessCode: code.trim() } : {}),
      }),
    onSuccess: onCreated,
    onError: (e) => {
      if (e instanceof ApiError && e.code.startsWith('COUPON_'))
        return setCouponErr(couponError(e));
      if (e instanceof ApiError && e.code === 'REFERRAL_CHANGED') {
        void referral.refetch();
        return setErr('A indicação mudou enquanto você respondia. Confira e tente de novo.');
      }
      if (e instanceof ApiError && e.code === 'TRIAL_USED') {
        setTrialLost(true);
        return setErr('Esse WhatsApp já usou o teste grátis em outra loja. Escolha como pagar.');
      }
      if (e instanceof ApiError && e.code === 'SIGNUP_EXPIRED') onExpired();
      const back = stepFor(e);
      if (back) go(back.step, { notice: back.notice });
      else setErr((e instanceof ApiError && CREATE_ERR[e.code]) || messageOf(e));
    },
  });
  const couponField = (
    <CouponField
      code={d.coupon}
      planId={d.planId}
      error={couponErr}
      onChange={(c) => {
        setCouponErr(null);
        patch({ coupon: c });
      }}
    />
  );
  const summary = !plan
    ? null
    : byCode
      ? 'com código de acesso'
      : trial
        ? `${trialDays} dias grátis, hoje ${money(0)}`
        : applied?.discountedCents != null
          ? `${money(applied.discountedCents)}/mês com o cupom`
          : perMonth(plan);
  return (
    <Frame
      title={
        byCode
          ? 'Qual é o seu código de acesso?'
          : trial
            ? `Comece com ${trialDays} dias grátis`
            : 'Como prefere pagar o plano?'
      }
      hint={
        byCode
          ? 'Com ele, você cria a loja agora e acerta o plano com a equipe da Venduá.'
          : couponDays
            ? 'Presente do cupom. A loja já abre para pedidos.'
            : welcomeDays
              ? `Presente da indicação da ${referral.data?.referral.name}. A loja já abre para pedidos.`
              : trial
                ? 'Última tela, prometo. A loja já sai daqui aberta para pedidos.'
                : 'Última tela, prometo. Dá para trocar depois, em Conta.'
      }
      back={() => go(verified.existingStores.length ? 'existente' : 'voce')}
      busy={create.isPending}
      disabled={
        !plan?.available ||
        couponPending ||
        (byCode ? code.trim().length < 12 : !plans.billing.available)
      }
      why={
        !plan?.available
          ? 'Escolha um plano para continuar.'
          : couponPending
            ? 'Confira o cupom, ou tire ele para seguir.'
            : byCode
              ? 'Digite o código de acesso inteiro.'
              : 'O pagamento pela internet ainda não abriu. Tente de novo em breve.'
      }
      label={
        freeDays
          ? 'começar meus dias grátis'
          : trial
            ? 'começar meu teste grátis'
            : 'criar minha loja'
      }
      note={
        plan && summary ? (
          <p className="t-caption flex items-baseline justify-between gap-3 lg:hidden kb:hidden">
            <span className="min-w-0 truncate text-muted">{plan.name}</span>
            <span className="tnum shrink-0 font-semibold">{summary}</span>
          </p>
        ) : null
      }
      onSubmit={() => {
        setErr(null);
        create.mutate();
      }}
    >
      {notice ? <Notice tone="warning" title={notice} role="status" /> : null}
      {referral.data ? <ReferralNote referral={referral.data.referral} /> : null}
      {/* an applied coupon is why this step reads as it does: it leads */}
      {d.coupon ? couponField : null}
      <PlanChoice
        plans={plans}
        selected={d.planId}
        onSelect={(planId) => patch({ planId })}
        trial={!byCode && plans.billing.available && !!verified.trialEligible && !trialLost}
      />
      {byCode ? (
        <Field label="Código de acesso" htmlFor="su-access" error={err}>
          <TextInput
            id="su-access"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={200}
            lead={<Key className="size-5" aria-hidden />}
            value={code}
            onChange={(e) => {
              setErr(null);
              setCode(e.target.value);
            }}
          />
        </Field>
      ) : trial && plan ? (
        <TrialTimeline plan={plan} days={trialDays} firstMonths={firstMonths} />
      ) : (
        <div className="space-y-3">
          <div
            role="radiogroup"
            aria-label="forma de pagamento"
            className="grid gap-3 sm:grid-cols-2"
          >
            {METHODS.map((m) => {
              const on = d.method === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => {
                    haptic.tick();
                    patch({ method: m.id });
                  }}
                  className={cn(
                    'press flex items-start gap-3 rounded-lg p-4 text-left ring-inset transition-[scale,box-shadow,background-color]',
                    on
                      ? 'bg-spark-soft ring-2 ring-primary'
                      : 'bg-surface ring-1 ring-line-strong hover:bg-hover',
                  )}
                >
                  <span
                    className={cn(
                      'grid size-11 shrink-0 place-items-center rounded-full',
                      on ? 'bg-spark text-on-spark' : 'bg-sunken',
                    )}
                  >
                    <m.Icon weight="duotone" className="size-6" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">{m.title}</span>
                    <span className="t-caption mt-0.5 block text-muted">{m.body}</span>
                  </span>
                  {on ? (
                    <CheckCircle
                      weight="fill"
                      className="size-6 shrink-0 text-primary"
                      aria-hidden
                    />
                  ) : null}
                </button>
              );
            })}
          </div>
          <p className="t-caption flex items-start gap-2 text-muted">
            <LockSimple weight="fill" className="mt-px size-4 shrink-0" aria-hidden />
            Pagamento seguro pelo Mercado Pago. A Venduá não vê nem guarda o número do cartão.
          </p>
        </div>
      )}
      {!trial && trialDays > 0 && verified.trialEligible === false && !byCode ? (
        <p className="t-body text-muted">
          Esse WhatsApp já usou o teste grátis em outra loja, então esta começa pelo primeiro mês.
        </p>
      ) : null}
      {plan && !trial ? (
        <div className="space-y-2 rounded-md bg-sunken p-4">
          {applied?.discountedCents != null ? (
            <p className="flex items-baseline gap-2">
              <s className="tnum text-muted">{perMonth(plan)}</s>
              <span className="tnum font-display text-lg font-semibold text-success">
                {money(applied.discountedCents)}/mês
              </span>
            </p>
          ) : null}
          {firstMonths ? <p className="t-body font-semibold">{firstMonths}</p> : null}
          <p className="t-body text-muted">
            {byCode
              ? 'A loja abre para pedidos quando a equipe confirmar o pagamento. Enquanto isso, você já monta o cardápio.'
              : 'A loja abre para pedidos assim que o primeiro pagamento entrar. Enquanto isso, você já monta o cardápio.'}
          </p>
          {plan.feeBps === 0 ? (
            <p className="t-caption text-muted">
              Nenhuma taxa da Venduá por pedido. O Mercado Pago cobra a tarifa dele nos pagamentos
              online dos seus clientes.
            </p>
          ) : null}
        </div>
      ) : null}
      {/* the two ways in most people don't have: quiet, side by side */}
      <div className="flex flex-wrap items-start gap-x-2 empty:hidden">
        {d.coupon ? null : couponField}
        {plans.billing.available && plans.billing.accessCode && !couponDays ? (
          <Button
            variant="ghost"
            className="-mx-3.5 px-3.5! text-muted"
            icon={byCode ? undefined : <Key />}
            onClick={() => {
              setErr(null);
              patch({ byCode: !d.byCode });
            }}
          >
            {byCode ? 'prefiro pagar o plano' : 'tenho um código de acesso'}
          </Button>
        ) : null}
      </div>
      {err && !byCode ? (
        <p className="t-body text-danger" role="alert">
          {err}
        </p>
      ) : null}
    </Frame>
  );
}
