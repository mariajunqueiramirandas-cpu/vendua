import { X } from '@phosphor-icons/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { trackPageview } from '../../lib/analytics.ts';
import {
  api,
  type Appearance,
  type Category,
  type Onboarding as OnboardingData,
  type Payments,
  type StoreTokens,
  type StoreView,
} from '../../lib/api.ts';
import { qk } from '../../lib/query.ts';
import { can, useSession } from '../../lib/session.ts';
import { platform } from '../../platform/index.ts';
import { Button, ButtonLink } from '../../ui/Button.tsx';
import { ErrorState, Loading, messageOf } from '../../ui/feedback.tsx';
import { useKeyboard } from '../../ui/keyboard.ts';
import { Mascote } from '../../ui/Mascote.tsx';
import { toWeek } from '../../ui/TimeRangeField.tsx';
import { toast } from '../../ui/Toast.tsx';
import { ImportFlow } from '../import/ImportFlow.tsx';
import { CaraScreen } from './Cara.tsx';
import { CardapioScreen } from './Cardapio.tsx';
import type { Draft, StoreLook } from './draft.ts';
import { EntregaScreen } from './Entrega.tsx';
import { Finale } from './Finale.tsx';
import {
  CHAPTERS,
  resumeAt,
  SCREENS,
  screenOf,
  screensFor,
  type QuestionId,
  type Spot,
  type StepId,
} from './flow.ts';
import { Say } from './Guide.tsx';
import { HorariosScreen } from './Horarios.tsx';
import { JourneyFrame } from './Journey.tsx';
import { Voice, type ScreenProps } from './kit.tsx';
import { MiniStore } from './MiniStore.tsx';
import { PagamentoScreen } from './Pagamento.tsx';
import { planState, PlanBanner, PlanPix, usePlan } from './PlanPay.tsx';
import {
  forgetIfReset,
  markLeft,
  readSolo,
  readStep,
  saveSolo,
  saveStep,
  type Solo,
} from './progress.ts';
import { GENERIC, segmentOf } from './segments.ts';

// The store builds itself (§6.8): five short screens, each with one job and good answers already
// filled in, and the store taking shape as they're answered: a strip under the header on phones, a
// shop window beside the question from 1200 px. Every screen saves on "continuar"; where the
// merchant stopped lives in Core, so any device picks up from there.

const draftOf = (s: StoreView, t: StoreTokens | null, methods: readonly string[]): Draft => ({
  name: s.profile.name,
  tagline: s.profile.tagline ?? '',
  logoUrl: s.profile.logoUrl,
  week: toWeek(s.hours.windows),
  pickup: s.operations.pickupEnabled,
  delivery: s.operations.deliveryEnabled,
  accent: t?.color.accent ?? null,
  onAccent: t?.color.onAccent ?? null,
  whatsapp: !!s.profile.whatsapp,
  prep: s.operations.prepTimeMinutes || null,
  methods,
  adding: null,
});

/** The store's settings are the manager's: an attendant would only meet "no permission". */
function NoAccess() {
  return (
    <main className="mx-auto grid min-h-dvh max-w-md content-center justify-items-center gap-6 p-6 text-center">
      <span className="dua-disc grid size-36 place-items-center" aria-hidden>
        <Mascote pose="seguranca" size={136} className="size-32" />
      </span>
      <div>
        <h1 className="t-title-1">Montar a loja é com o dono ou um gerente</h1>
        <p className="t-body-lg mt-2 text-muted">
          Peça a eles para terminar por aqui. Os pedidos já estão no seu painel.
        </p>
      </div>
      <ButtonLink to="/" size="lg" block>
        ir para o painel
      </ButtonLink>
    </main>
  );
}

export default function Onboarding() {
  const session = useSession();
  const manager = can(session.user.role, 'manager');
  const store = useQuery({ queryKey: qk.store, queryFn: api.store, enabled: manager });
  const cat = useQuery({ queryKey: qk.catalog, queryFn: api.catalog, enabled: manager });
  const pay = useQuery({ queryKey: qk.payments, queryFn: api.payments, enabled: manager });
  const ob = useQuery({ queryKey: qk.onboarding, queryFn: api.onboarding, enabled: manager });
  // the colours only tint the preview: the wizard doesn't wait for them
  const look = useQuery({ queryKey: qk.appearance, queryFn: api.appearance, enabled: manager });
  // the store's settings are the manager's; an attendant would only hit "no permission" on every step
  if (!manager) return <NoAccess />;
  if (!store.data || !cat.data || !ob.data || !pay.data) {
    const error = store.error ?? cat.error ?? ob.error ?? pay.error;
    return (
      <div className="mx-auto max-w-lg p-6">
        {error ? (
          <ErrorState
            error={error}
            retry={() => {
              for (const q of [store, cat, ob, pay]) void q.refetch();
            }}
          />
        ) : (
          <Loading />
        )}
      </div>
    );
  }
  return (
    <Flow
      s={store.data}
      categories={cat.data.categories}
      pay={pay.data}
      ob={ob.data}
      tokens={look.data?.tokens?.tokens ?? null}
    />
  );
}

function Flow({
  s,
  categories,
  pay,
  ob,
  tokens: savedTokens,
}: {
  s: StoreView;
  categories: Category[];
  pay: Payments;
  ob: OnboardingData;
  tokens: StoreTokens | null;
}) {
  useKeyboard();
  const session = useSession();
  const owner = can(session.user.role, 'owner');
  const storeId = session.store.id;
  const qc = useQueryClient();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const products = useMemo(() => categories.flatMap((c) => c.products), [categories]);

  // what decides the screens' questions is read once, as the wizard opens: an answer given on the
  // way doesn't make a question vanish under the merchant's thumb
  const [known] = useState(() => ({
    askSegment: !ob.segment,
    askName: ob.from !== 'signup',
    importable: products.length === 0,
  }));
  const [segmentId, setSegmentId] = useState(ob.segment);
  const segment = segmentOf(segmentId) ?? GENERIC;
  // the look saved last, also for the handlers that outlive a render
  const saved = useRef(savedTokens);
  const [tokens, setTokens] = useState(savedTokens);
  const [draft, setDraft] = useState<Draft>(() => draftOf(s, savedTokens, pay.methods));
  const patch = useCallback((d: Partial<Draft>) => setDraft((x) => ({ ...x, ...d })), []);
  // colours and an imported look arrive after the first paint
  useEffect(() => {
    if (!savedTokens) return;
    saved.current = savedTokens;
    setTokens(savedTokens);
    patch({ accent: savedTokens.color.accent, onAccent: savedTokens.color.onAccent });
  }, [savedTokens, patch]);
  // the logo saves by itself, maybe after its screen is gone: the preview follows the store's
  const liveLogo = s.profile.logoUrl;
  useEffect(() => patch({ logoUrl: liveLogo }), [liveLogo, patch]);
  /** the store as Core has it: an answer typed and never saved doesn't outlive its screen. Each
   *  screen puts what it saved in these caches before it calls `next`. */
  const settle = useCallback(() => {
    const now = qc.getQueryData<StoreView>(qk.store);
    const methods = qc.getQueryData<Payments>(qk.payments)?.methods;
    if (now) setDraft(draftOf(now, saved.current, methods ?? []));
  }, [qc]);

  const screens = useMemo(() => screensFor(owner), [owner]);
  const questions = screens.filter((x): x is QuestionId => x !== 'pronto');

  // where to open: a link to one screen (?passo=, the old step names too), Mercado Pago's return,
  // where the merchant stopped, the finale once it's done, or the first screen
  const first = useRef<{ step: StepId; solo: false | Solo } | null>(null);
  if (!first.current) {
    forgetIfReset(storeId, ob.resetAt);
    const passo = screenOf(params.get('passo'), screens);
    first.current =
      passo && passo !== 'pronto'
        ? { step: passo, solo: 'out' }
        : params.get('mp') && owner
          ? { step: 'pagamento', solo: readSolo(storeId) ?? (ob.finishedAt ? 'in' : false) }
          : ob.finishedAt
            ? { step: 'pronto', solo: false }
            : {
                step:
                  resumeAt(ob.step, screens) ??
                  resumeAt(readStep(storeId), screens) ??
                  questions[0]!,
                solo: false,
              };
  }
  const [step, setStep] = useState<StepId>(first.current.step);
  // a screen opened on its own goes back where it came from: 'out' of the wizard (the list on
  // Início, Duá's training), or to the finale it was opened from ('in')
  const [solo, setSolo] = useState<false | Solo>(first.current.solo);
  // in an effect, as StrictMode renders twice
  useEffect(() => saveSolo(storeId, null), [storeId]);
  // each screen counts as its own page, so the CRM sees where the setup stalls
  useEffect(() => trackPageview(`/bem-vindo/${step}`), [step]);
  const [praise, setPraise] = useState<string | null>(null);
  const [dir, setDir] = useState<'fwd' | 'back'>('fwd');
  // grows when an answer changed the store, so its light swells
  const [spark, setSpark] = useState(0);
  const glow = useCallback(() => setSpark((n) => n + 1), []);
  const [lit, setLit] = useState<Spot | null>(null);
  // the screen the import was opened from: it returns there
  const from = useRef<QuestionId>('cara');
  // the furthest screen reached: the header fills up to it
  const [furthest, setFurthest] = useState(() => {
    if (ob.finishedAt) return questions.length;
    const { step: opened, solo: alone } = first.current!;
    // a screen opened on its own says nothing about the ones before it
    const reached = alone
      ? (resumeAt(ob.step, screens) ?? resumeAt(readStep(storeId), screens))
      : opened;
    return Math.max(0, (screens as StepId[]).indexOf(reached ?? 'cara'));
  });

  const remember = useCallback(
    (body: Parameters<typeof api.updateOnboarding>[0]) =>
      api.updateOnboarding(body).then(
        (n) => qc.setQueryData(qk.onboarding, n),
        () => undefined, // where the wizard stands is a convenience: never block on it
      ),
    [qc],
  );
  const go = useCallback(
    (to: StepId, said: string | null = null) => {
      const at = (x: StepId) => screens.indexOf(x === 'importar' ? from.current : x);
      setDir(to === 'importar' || at(to) >= at(step) ? 'fwd' : 'back');
      setPraise(said);
      setLit(null);
      setStep(to);
      if (said) glow();
      if (to === 'importar') {
        if (step !== 'importar' && step !== 'pronto') from.current = step;
      } else {
        settle();
        setFurthest((f) => Math.max(f, at(to)));
        saveStep(storeId, to);
        void remember(to === 'pronto' ? { step: to, finished: true } : { step: to });
      }
      if (to === 'pronto') {
        setSolo(false);
        void qc.invalidateQueries({ queryKey: qk.home });
      }
      window.scrollTo({ top: 0 });
    },
    [screens, step, storeId, remember, qc, glow, settle],
  );

  // Mercado Pago's return, and a link to one screen: read, then out of the address. The finale's own
  // list links here too, with the wizard already open.
  const passo = params.get('passo');
  const mp = params.get('mp');
  const arrival = useRef(params);
  useEffect(() => {
    if (!mp && !passo) return;
    if (mp === 'connected') {
      toast('Mercado Pago conectado! O cartão já aparece no site.');
      void qc.invalidateQueries({ queryKey: qk.payments });
    } else if (mp === 'error')
      toast.error(
        params.get('reason') === 'access_denied'
          ? 'A conexão foi cancelada no Mercado Pago. Dá para tentar de novo.'
          : 'Não deu para conectar o Mercado Pago. Tente de novo.',
      );
    const to = screenOf(passo, screens);
    if (params !== arrival.current && to && to !== 'pronto') {
      setSolo('in');
      setDir('back');
      setPraise(null);
      setLit(null);
      setStep(to);
      window.scrollTo({ top: 0 });
    }
    setParams({}, { replace: true });
    // `params` and `screens` only follow these two
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passo, mp]);

  const save = useCallback(
    (body: Record<string, unknown>) =>
      api.updateStore(body).then(
        (n) => {
          qc.setQueryData(qk.store, n);
          void qc.invalidateQueries({ queryKey: qk.home });
          void qc.invalidateQueries({ queryKey: qk.session });
          return true;
        },
        (e) => {
          toast.error(messageOf(e));
          return false;
        },
      ),
    [qc],
  );

  const current: StepId = step === 'importar' ? from.current : step;
  const at = questions.indexOf(current as QuestionId);
  const next = (said?: string) => {
    if (solo) {
      if (said) toast(said);
      // (with no page before it in this tab, the finale is where a detour ends)
      if (solo === 'out' && (window.history.state as { idx?: number } | null)?.idx) return nav(-1);
      return go('pronto');
    }
    go(questions[at + 1] ?? 'pronto', said ?? null);
  };
  const back =
    solo === 'in' ? () => go('pronto') : solo || at <= 0 ? null : () => go(questions[at - 1]!);
  const me = { name: session.user.name, phone: session.user.phone };
  const props: ScreenProps = { s, draft, patch, save, next, back, segment, me, glow };

  const leave = () => {
    markLeft(storeId);
    void remember({ dismissed: true });
  };

  const hold = s.status.billingHold;
  const plan = usePlan(owner, hold);
  // the finale says until when a free trial runs (Conta is the owner's)
  const account = useQuery({
    queryKey: qk.account,
    queryFn: api.account,
    enabled: owner && step === 'pronto',
  });
  const ps = planState(plan.data);
  const finale = step === 'pronto';
  const question = !finale && step !== 'importar';
  const screen = SCREENS.find((x) => x.id === current);
  const isDone = (id: QuestionId) => id !== current && questions.indexOf(id) < furthest;
  const chapters = CHAPTERS.map((c) => ({
    ...c,
    screens: SCREENS.filter((x) => x.chapter === c.id && questions.includes(x.id)),
  })).filter((c) => c.screens.length);

  const look: StoreLook = {
    draft,
    products,
    timeZone: s.hours.timezone,
    specialDays: s.specialDays,
    url: session.store.url.replace(/^https?:\/\//, ''),
    examples: segment.examples,
  };
  const onImport = known.importable && products.length === 0 ? () => go('importar') : null;
  let body: React.ReactNode;
  if (step === 'importar')
    body = (
      <ImportFlow
        where="onboarding"
        owner={owner}
        hasProducts={products.length > 0}
        intro={
          <div>
            <h1 className="t-title-1 text-balance md:text-[2.25rem] md:leading-[2.625rem]">
              Trazer de outro app
            </h1>
            <div className="mt-4">
              <Say>
                Cole o link da sua loja e eu trago produtos, fotos, horários e Pix. Você confere
                tudo antes de entrar.
              </Say>
            </div>
          </div>
        }
        onSkip={() => go(from.current)}
        onBack={() => go(from.current)}
        onPhotosDone={() =>
          go(from.current, 'Cardápio dentro! Depois coloque as fotos de cada produto.')
        }
        onApplied={() =>
          void qc
            .fetchQuery({ queryKey: qk.store, queryFn: api.store, staleTime: 0 })
            .then(settle)
            .catch(() => undefined)
            // the import filled every part: they're checked from the first one
            .finally(() => go('cara', 'Trouxe tudo! Confira cada parte e ajuste o que quiser.'))
        }
      />
    );
  else if (step === 'cara')
    body = (
      <CaraScreen
        {...props}
        askName={known.askName}
        segmentId={segmentId}
        onSegment={
          known.askSegment
            ? async (id) => {
                try {
                  qc.setQueryData(qk.onboarding, await api.updateOnboarding({ segment: id }));
                  setSegmentId(id);
                  return true;
                } catch (e) {
                  toast.error(messageOf(e));
                  return false;
                }
              }
            : null
        }
        tokens={tokens}
        onTokens={(t) => {
          saved.current = t;
          setTokens(t);
          qc.setQueryData<Appearance>(
            qk.appearance,
            (a) => a && { ...a, tokens: a.tokens && { ...a.tokens, tokens: t } },
          );
          void qc.invalidateQueries({ queryKey: qk.appearance });
        }}
        onImport={onImport}
      />
    );
  else if (step === 'horarios') body = <HorariosScreen {...props} />;
  else if (step === 'entrega') body = <EntregaScreen {...props} />;
  else if (step === 'pagamento')
    body = <PagamentoScreen {...props} pay={pay} onLeave={() => saveSolo(storeId, solo || null)} />;
  else if (step === 'cardapio')
    body = (
      <CardapioScreen {...props} products={products} categories={categories} onImport={onImport} />
    );
  else
    body = (
      <Finale
        url={session.store.url}
        live={!hold}
        name={s.profile.name}
        phone={<MiniStore look={look} />}
        accent={draft.accent}
        trialEndsAt={
          account.data?.subscription?.status === 'trialing'
            ? account.data.subscription.trialEndsAt
            : null
        }
        waiting={
          platform.canPay && ps.kind === 'pix' && plan.data ? (
            <PlanPix a={plan.data} invoiceId={ps.invoiceId} />
          ) : platform.canPay && ps.kind === 'card' && ps.url ? (
            <Button onClick={() => platform.openExternal(ps.url!)}>
              autorizar o cartão no Mercado Pago
            </Button>
          ) : (
            <p className="t-body text-muted">
              {!platform.canPay
                ? 'A loja abre assim que o pagamento do plano for confirmado.'
                : owner
                  ? 'A equipe da Venduá confirma o pagamento do plano e a loja abre em seguida.'
                  : 'Quem é dono da loja acerta o plano em Conta. A loja abre logo depois.'}
            </p>
          )
        }
        checklist={ob.checklist}
      />
    );

  return (
    <JourneyFrame
      ribbon={{
        phase: finale ? 'ar' : 'loja',
        place: finale
          ? hold
            ? 'Sua loja, pronta'
            : 'Sua loja, no ar!'
          : step === 'importar'
            ? 'Trazer de outro app'
            : (screen?.label ?? ''),
        count: question && !solo ? `${at + 1} de ${questions.length}` : undefined,
        parts: chapters.map((c) => ({
          id: c.id,
          span: c.screens.length,
          fill:
            c.screens.reduce(
              (a, x) => a + (finale || isDone(x.id) ? 1 : x.id === current ? 0.5 : 0),
              0,
            ) / c.screens.length,
        })),
        done: finale && !hold,
        exit: <Exit leave={leave} done={finale} />,
      }}
      banner={finale ? null : <PlanBanner owner={owner} hold={hold} account={plan.data} />}
      map={
        question && !solo
          ? chapters.map((c) => ({
              id: c.id,
              title: c.screens.length > 1 ? c.label : undefined,
              steps: c.screens.map((x) => ({
                id: x.id,
                label: x.label,
                Icon: x.Icon,
                state: x.id === step ? 'now' : isDone(x.id) ? 'done' : 'next',
                onPick: x.id === step ? undefined : () => go(x.id),
              })),
            }))
          : undefined
      }
      drawer
      look={look}
      spot={question ? (lit ?? screen?.spot ?? null) : null}
      spark={spark}
      title={finale ? (hold ? 'Sua loja, pronta' : 'Sua loja, no ar') : 'Sua loja, ao vivo'}
      line={
        finale
          ? hold
            ? 'Ela abre para pedidos assim que o plano for confirmado.'
            : 'Seus clientes já podem pedir por esse link.'
          : undefined
      }
      strip={question}
      bar={question}
      turn={step}
      dir={dir}
    >
      <Voice.Provider value={{ praise: question ? praise : null, light: setLit }}>
        {body}
      </Voice.Provider>
    </JourneyFrame>
  );
}

function Exit({ leave, done }: { leave: () => void; done: boolean }) {
  return (
    <Link
      to="/"
      onClick={done ? undefined : leave}
      // -mr-3: the X sits on the column's right edge
      className="t-label -mr-3 inline-flex min-h-12 min-w-12 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 text-muted hover:bg-hover"
      aria-label={done ? 'ir para o painel' : 'sair e continuar depois'}
    >
      <X className="size-5" aria-hidden />
      {done ? null : <span className="hidden lg:inline">continuar depois</span>}
    </Link>
  );
}
