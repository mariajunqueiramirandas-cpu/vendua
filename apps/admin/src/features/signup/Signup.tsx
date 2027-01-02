import {
  ChatCircleDots,
  SignIn,
  Storefront,
  User,
  Wallet,
  X,
  type Icon,
} from '@phosphor-icons/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { appPath } from '../../app/paths.ts';
import { trackPageview } from '../../lib/analytics.ts';
import { api, type Session } from '../../lib/api.ts';
import { parsePhone } from '../../lib/parse.ts';
import { resetClient } from '../../lib/persist.ts';
import { qk } from '../../lib/query.ts';
import { useMercadoPago } from '../../lib/mercadopago.ts';
import { ErrorState } from '../../ui/feedback.tsx';
import { useKeyboard } from '../../ui/keyboard.ts';
import { BLANK, type StoreLook } from '../onboarding/draft.ts';
import type { Spot } from '../onboarding/flow.ts';
import { JourneyFrame } from '../onboarding/Journey.tsx';
import { Voice } from '../onboarding/kit.tsx';
import { MiniStore } from '../onboarding/MiniStore.tsx';
import { GENERIC, segmentOf } from '../onboarding/segments.ts';
import { CardConfirm, CardHandoff, PixPay, SignupSkeleton, Welcome } from './after.tsx';
import { CodeStep, ExistingStep } from './CodeStep.tsx';
import { cleanCode, useSignupCoupon } from './coupon.tsx';
import { addressOf, type FlowProps, type Say } from './flow.ts';
import { PayStep } from './PayStep.tsx';
import { cleanReferral, useSignupReferral } from './referral.tsx';
import {
  afterCreate,
  clearDraft,
  trialOf,
  EMPTY,
  loadDraft,
  loadToken,
  saveDraft,
  saveToken,
  type Draft,
  type StepId,
  type Verified,
} from './progress.ts';
import { StoreStep } from './StoreStep.tsx';
import { YouStep } from './YouStep.tsx';

// Self-serve signup (/comecar): four screens in the same frame as the setup that follows. The store
// (name, address, what it sells) → you and your WhatsApp → the code → the plan and how to pay →
// create; then a card hand-off to Mercado Pago or a Pix to pay here, and the welcome into
// /bem-vindo. The plan comes last, once the merchant has something of theirs on screen and Core
// knows whether the phone may trial.

const QUESTIONS: { id: StepId; label: string; Icon: Icon }[] = [
  { id: 'loja', label: 'Nome da loja', Icon: Storefront },
  { id: 'voce', label: 'Você', Icon: User },
  { id: 'codigo', label: 'Código do WhatsApp', Icon: ChatCircleDots },
  { id: 'pagamento', label: 'Seu plano', Icon: Wallet },
];
const AT: Partial<Record<StepId, number>> = {
  loja: 0,
  voce: 1,
  codigo: 2,
  existente: 2,
  pagamento: 3,
};
const PRE = new Set<StepId>(['loja', 'voce', 'codigo', 'existente', 'pagamento']);

const PLACE: Partial<Record<StepId, string>> = {
  existente: 'Suas lojas',
  cartao: 'Pagamento',
  confirmando: 'Pagamento',
  pix: 'Pagamento',
  pronto: 'Loja criada',
};

/** under the window's shelf, where the step changes nothing in the store */
const LINE: Partial<Record<StepId, string>> = {
  voce: 'Guardei o nome e o endereço dela. Agora falta saber de quem é.',
  codigo: 'Ela fica aqui esperando o seu código.',
  existente: 'Essa é a loja nova. As que você já tem continuam como estão.',
  cartao: 'Ela abre para pedidos assim que o pagamento entrar.',
  confirmando: 'Ela abre para pedidos assim que o pagamento entrar.',
  pix: 'Ela abre para pedidos assim que o Pix cair.',
  pronto: 'Agora é só deixar do seu jeito.',
};

/** Where a saved draft may pick up: never on a step whose token or code has gone. */
function resume(d: Draft): { d: Draft; notice: string | null } {
  const back = new URLSearchParams(window.location.search).get('assinatura') === 'retorno';
  if (d.created) {
    if (back && d.created.next.kind === 'card')
      return { d: { ...d, step: 'confirmando' }, notice: null };
    return {
      d: PRE.has(d.step) ? { ...d, step: afterCreate(d.created.next) } : d,
      notice: null,
    };
  }
  if (!PRE.has(d.step)) return { d: { ...d, step: 'loja' }, notice: null };
  if (d.step === 'codigo' && (!d.codeExpiresAt || d.codeExpiresAt < Date.now()))
    return { d: { ...d, step: 'voce' }, notice: 'O código venceu. Peça outro.' };
  if ((d.step === 'existente' || d.step === 'pagamento') && !loadToken(d.phone))
    return {
      d: { ...d, step: 'voce' },
      notice: 'Para continuar de onde parou, confirme o WhatsApp de novo.',
    };
  return { d, notice: null };
}

export default function Signup({ signedIn = false }: { signedIn?: boolean }) {
  useKeyboard();
  const qc = useQueryClient();
  const nav = useNavigate();
  const plans = useQuery({
    queryKey: qk.signupPlans,
    queryFn: api.signup.plans,
    staleTime: 5 * 60_000,
  });
  useMercadoPago(plans.data?.billing);
  const first = useRef<ReturnType<typeof resume>>();
  first.current ??= resume(
    signedIn ? prefill(loadDraft(), qc.getQueryData<Session>(qk.session)) : loadDraft(),
  );
  const [d, setD] = useState<Draft>(first.current.d);
  const [notice, setNotice] = useState<string | null>(first.current.notice);
  const [praise, setPraise] = useState<string | null>(null);
  const [dir, setDir] = useState<'fwd' | 'back'>('fwd');
  // grows when an answer changed the store, so its light swells
  const [spark, setSpark] = useState(0);
  const glow = useCallback(() => setSpark((n) => n + 1), []);
  const [lit, setLit] = useState<Spot | null>(null);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [verified, setVerified] = useState<Verified | null>(() =>
    loadToken(first.current!.d.phone),
  );
  // one source of truth that's saved synchronously: a reload (or a redirect) right after an
  // answer must find it on disk
  const cur = useRef(d);
  const patch = useCallback((p: Partial<Draft>) => {
    const n = { ...cur.current, ...p };
    cur.current = n;
    saveDraft(n);
    setD(n);
  }, []);
  const go = useCallback(
    (step: StepId, say: Say = {}) => {
      setNotice(say.notice ?? null);
      setPraise(say.praise ?? null);
      // (the steps after the store exists have no place in the map: always forward)
      setDir((AT[step] ?? 9) < (AT[cur.current.step] ?? 9) ? 'back' : 'fwd');
      setLit(null);
      if (say.praise) setSpark((n) => n + 1);
      patch({ step });
      window.scrollTo({ top: 0 });
    },
    [patch],
  );

  // the return from Mercado Pago lands with ?assinatura=retorno: drop it once read
  useEffect(() => {
    if (window.location.search.includes('assinatura='))
      window.history.replaceState(null, '', appPath('/comecar'));
  }, []);

  // the plan chosen on the site (?plano=) wins; otherwise the one with the trial (said above the
  // cards), then the recommended one: one less tap
  const fromSite = useRef(new URLSearchParams(window.location.search).get('plano'));
  const salesLead = useRef(new URLSearchParams(window.location.search).get('lead'));
  useEffect(() => {
    const token = salesLead.current;
    salesLead.current = null;
    if (token && token.length <= 120 && !cur.current.created) patch({ salesLead: token });
  }, [patch]);
  // a coupon in the link (?cupom=, from a flyer or a message): the last step shows it applied
  const couponLink = useRef(new URLSearchParams(window.location.search).get('cupom'));
  // a referral link (?indica= a store's address, ?parceiro= a partner's code): kept in the draft
  const referralLink = useRef(
    new URLSearchParams(window.location.search).get('indica') ??
      new URLSearchParams(window.location.search).get('parceiro'),
  );
  useEffect(() => {
    const r = referralLink.current ? cleanReferral(referralLink.current) : '';
    referralLink.current = null;
    if (r.length >= 3 && !cur.current.created) patch({ referral: r });
  }, [patch]);
  useEffect(() => {
    const c = couponLink.current ? cleanCode(couponLink.current).slice(0, 40) : '';
    couponLink.current = null;
    if (c.length >= 3 && !cur.current.created) patch({ coupon: c });
  }, [patch]);
  useEffect(() => {
    const list = plans.data?.plans;
    if (!list?.length) return;
    const site = fromSite.current;
    fromSite.current = null;
    // a closed plan (Pangolim before own domains) is never preselected, even from the site
    const open = list.filter((p) => p.available);
    if (site && !cur.current.created && open.some((p) => p.id === site)) {
      patch({ planId: site });
      if (/[?&](plano|cupom|indica|parceiro)=/.test(window.location.search))
        window.history.replaceState(null, '', appPath('/comecar'));
    } else if (
      !list.some((p) => p.id === cur.current.planId) ||
      // a closed plan is swapped only before the owner moves on: further along (a signup that
      // created its store and is resuming) Core decides whether the store still holds it
      (!cur.current.created && !open.some((p) => p.id === cur.current.planId))
    ) {
      const trials = plans.data?.billing.available
        ? open.filter((p) => p.trialDays > 0 && p.priceCents !== null)
        : [];
      const trial = trials.find((p) => p.recommended) ?? trials[0];
      const pick = trial ?? open.find((p) => p.recommended) ?? open[0];
      if (pick) patch({ planId: pick.id });
    }
  }, [plans.data, patch]);

  const storeDomain = plans.data?.storeDomain;
  const finish = useCallback(
    (converted: boolean) => {
      clearDraft();
      // in production (the admin on painel.<storeDomain>) the way to the first steps passes the
      // site's /loja-criada/: Google Ads counts sign-ups on the site's own domain
      // (site/src/lib/gtag.ts). Only a store that is open (paid or trialing) counts: leaving with
      // the payment still pending is not a sign-up yet.
      if (converted && storeDomain && window.location.hostname.endsWith(`.${storeDomain}`))
        window.location.replace(`https://${storeDomain}/loja-criada/`);
      else nav('/bem-vindo', { replace: true });
    },
    [nav, storeDomain],
  );
  const finishOpen = useCallback(() => finish(true), [finish]);
  const finishPending = useCallback(() => finish(false), [finish]);
  const toPronto = useCallback(() => go('pronto'), [go]);

  const step = d.step;
  // each question counts as its own page (no answer is sent), so the CRM sees where signups stop
  useEffect(() => trackPageview(`/comecar/${step}`), [step]);
  const at = AT[step];
  const done = !PRE.has(step);

  const props: FlowProps | null = plans.data
    ? { d, patch, go, notice, glow, plans: plans.data }
    : null;
  // asked for here as well, so the plan's screen opens with them already known
  useSignupCoupon(d.created ? null : d.coupon, d.planId);
  useSignupReferral(d.created ? null : d.referral, d.planId, verified?.token ?? null);

  const look: StoreLook = {
    draft: { ...BLANK, name: d.created?.store.name ?? d.storeName },
    products: [],
    timeZone: 'America/Sao_Paulo',
    specialDays: [],
    url: addressOf(d.created?.store.slug ?? d.slug, plans.data?.storeDomain ?? 'vendua.com.br'),
    examples: (segmentOf(d.segment) ?? GENERIC).examples,
  };

  let body: React.ReactNode;
  if (step === 'pronto')
    body = (
      <Welcome
        storeName={look.draft.name}
        address={look.url}
        phone={<MiniStore look={look} />}
        paid={d.created?.next.kind === 'pix' || d.created?.next.kind === 'card'}
        trialEndsAt={trialOf(d.created?.next)}
        onGo={
          // an access-code store waits on the team's confirmation: not a sign-up for Ads yet
          d.created?.next.kind === 'pix' ||
          d.created?.next.kind === 'card' ||
          trialOf(d.created?.next)
            ? finishOpen
            : finishPending
        }
      />
    );
  else if (step === 'cartao')
    body = (
      <CardHandoff
        d={d}
        onLeave={() => patch({ created: { ...cur.current.created!, handedOff: true } })}
        onPix={(invoiceId) => {
          patch({
            created: {
              ...cur.current.created!,
              next: invoiceId ? { kind: 'pix', invoiceId } : { kind: 'pix', invoiceId: '' },
            },
          });
          go('pix');
        }}
      />
    );
  else if (step === 'confirmando') body = <CardConfirm onPaid={toPronto} onLater={finishPending} />;
  else if (step === 'pix')
    body = (
      <PixPay
        invoiceId={d.created?.next.kind === 'pix' ? d.created.next.invoiceId || null : null}
        onPaid={toPronto}
        onLater={finishPending}
        onCard={(url) => {
          patch({
            created: { ...cur.current.created!, next: { kind: 'card', url }, handedOff: false },
          });
          go('cartao');
        }}
      />
    );
  else if (!props)
    body = plans.error ? (
      <ErrorState error={plans.error} retry={() => void plans.refetch()} />
    ) : (
      <SignupSkeleton />
    );
  else if (step === 'loja') body = <StoreStep {...props} />;
  else if (step === 'voce')
    body = <YouStep {...props} verified={verified} onDevCode={setDevCode} />;
  else if (step === 'codigo')
    body = (
      <CodeStep {...props} devCode={devCode} onDevCode={setDevCode} onVerified={setVerified} />
    );
  else if (!verified)
    // the token went (another tab, cleared storage): the phone must be confirmed again
    body = (
      <YouStep
        {...props}
        verified={null}
        notice="Confirme o WhatsApp de novo para continuar."
        onDevCode={setDevCode}
      />
    );
  else if (step === 'existente') body = <ExistingStep {...props} verified={verified} />;
  else
    body = (
      <PayStep
        {...props}
        verified={verified}
        onExpired={() => {
          saveToken(null);
          setVerified(null);
        }}
        onCreated={async (r) => {
          const created = { store: r.store, next: r.next };
          patch({ created, step: afterCreate(r.next) });
          setNotice(null);
          setPraise(null);
          setVerified(null);
          if (signedIn) {
            // signed in to another store until now: none of its data may carry into this one
            await resetClient(qc);
            window.location.replace(appPath('/comecar'));
            return;
          }
          void qc.invalidateQueries({ queryKey: qk.session });
          window.scrollTo({ top: 0 });
        }}
      />
    );

  const exit = done ? null : signedIn ? (
    <Link
      to="/"
      className="t-label -mr-3 inline-flex min-h-12 items-center gap-1 whitespace-nowrap rounded-md px-3 text-muted hover:bg-hover"
      aria-label="sair do cadastro e voltar ao painel"
    >
      <X className="size-5" aria-hidden />{' '}
      <span className="hidden sm:inline">voltar ao painel</span>
    </Link>
  ) : (
    <Link
      to="/entrar"
      className="t-label -mr-3 inline-flex min-h-12 items-center gap-1.5 whitespace-nowrap rounded-md px-3 text-muted hover:bg-hover"
    >
      <SignIn className="size-5" aria-hidden /> <span>já tenho loja</span>
    </Link>
  );

  const bar = !!props && !done && plans.data !== undefined;
  const spot: Spot | null = step === 'loja' ? (lit ?? 'name') : null;
  return (
    <JourneyFrame
      ribbon={{
        phase: step === 'pronto' ? 'loja' : 'cadastro',
        place: PLACE[step] ?? QUESTIONS[at ?? 0]!.label,
        count:
          at !== undefined && step !== 'existente' ? `${at + 1} de ${QUESTIONS.length}` : undefined,
        parts: QUESTIONS.map((q, i) => ({
          id: q.id,
          fill: done || i < at! ? 1 : i === at ? 0.5 : 0,
        })),
        exit,
      }}
      map={
        done
          ? undefined
          : [
              {
                id: 'cadastro',
                steps: QUESTIONS.map((q, i) => ({
                  id: q.id,
                  label: q.label,
                  Icon: q.Icon,
                  state: i === at ? 'now' : i < at! ? 'done' : 'next',
                  // the code is spent once it's confirmed: there's nothing to go back to
                  onPick: i < at! && q.id !== 'codigo' ? () => go(q.id) : undefined,
                })),
              },
            ]
      }
      look={look}
      spot={spot}
      spark={spark}
      title={step === 'pronto' ? 'Sua loja, criada' : 'Sua loja, tomando forma'}
      line={LINE[step] ?? (step === 'pagamento' ? 'Última tela, e ela é sua.' : undefined)}
      strip={step !== 'pronto'}
      bar={bar}
      turn={step}
      dir={dir}
    >
      <Voice.Provider value={{ praise, light: setLit }}>{body}</Voice.Provider>
    </JourneyFrame>
  );
}

/** Signed in already (a second store): the person is known, only the store is new. */
function prefill(d: Draft, s: Session | undefined): Draft {
  if (!s || d !== EMPTY) return d;
  return {
    ...d,
    ownerName: s.user.name,
    email: s.user.email ?? '',
    phone: parsePhone(s.user.phone),
  };
}
