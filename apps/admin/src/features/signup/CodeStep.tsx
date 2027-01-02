import { ArrowRight, Storefront, WhatsappLogo } from '@phosphor-icons/react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { appPath } from '../../app/paths.ts';
import { api, withRetryScope, type Session, type StoreRef } from '../../lib/api.ts';
import { phone as fmtPhone } from '../../lib/format.ts';
import { haptic } from '../../lib/haptics.ts';
import { resetClient } from '../../lib/persist.ts';
import { qk, useMutation } from '../../lib/query.ts';
import { ROLE_LABEL } from '../../lib/session.ts';
import { platform } from '../../platform/index.ts';
import { Button } from '../../ui/Button.tsx';
import { CodeInput, type CodeInputHandle } from '../../ui/CodeInput.tsx';
import { messageOf } from '../../ui/feedback.tsx';
import { Spinner } from '../../ui/Spinner.tsx';
import { toast } from '../../ui/Toast.tsx';
import { expiry, savePending } from '../auth/pending.ts';
import { Frame } from '../onboarding/kit.tsx';
import type { FlowProps } from './flow.ts';
import { saveToken, type Verified } from './progress.ts';

// 3 · the WhatsApp code, and the stores that WhatsApp may already have.

const RESEND_AFTER = 30;

export function CodeStep({
  d,
  patch,
  go,
  devCode,
  onDevCode,
  onVerified,
}: FlowProps & {
  devCode: string | null;
  onDevCode: (c: string | null) => void;
  onVerified: (v: Verified) => void;
}) {
  const [code, setCode] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<CodeInputHandle>(null);
  const [wait, setWait] = useState(() =>
    Math.max(0, RESEND_AFTER - Math.floor((Date.now() - (d.codeSentAt ?? 0)) / 1000)),
  );
  useEffect(() => {
    const t = setInterval(() => setWait((w) => Math.max(0, w - 1)), 1000);
    return () => clearInterval(t);
  }, []);
  const phone = d.phone ?? '';
  const verify = useMutation({
    mutationFn: (c: string) => api.signup.otpVerify(phone, c),
    onSuccess: (r) => {
      haptic.commit();
      const v = {
        token: r.signupToken,
        phone,
        existingStores: r.existingStores,
        trialEligible: r.trialEligible,
      };
      saveToken(v);
      onVerified(v);
      go(r.existingStores.length ? 'existente' : 'pagamento', { praise: 'WhatsApp confirmado!' });
    },
    onError: (e) => {
      setErr(messageOf(e));
      setCode('');
      input.current?.focus();
    },
  });
  // the sixth number sends it, and so does the button: whichever comes first
  const check = (c: string) => {
    if (verify.isPending) return;
    setErr(null);
    verify.mutate(c);
  };
  const resend = useMutation({
    mutationFn: () => api.signup.otpStart(phone),
    onSuccess: (r) => {
      onDevCode(r.devCode ?? null);
      setErr(null);
      setWait(RESEND_AFTER);
      patch({ codeSentAt: Date.now(), codeExpiresAt: expiry(r.expiresAt) });
      toast('Mandei um código novo. Vale só o último.');
      input.current?.focus();
    },
    onError: (e) => setErr(messageOf(e)),
  });
  return (
    <Frame
      title="Digite o código"
      hint="Mandei 6 números no seu WhatsApp. Pode abrir, eu espero aqui."
      back={() => go('voce')}
      busy={verify.isPending}
      disabled={!/^\d{6}$/.test(code)}
      why="Digite os 6 números que chegaram no WhatsApp."
      label="confirmar"
      focusTitle={false}
      onSubmit={() => check(code)}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md bg-success-soft py-1.5 pl-4 pr-1.5">
        <p className="flex min-w-0 items-center gap-2.5">
          <WhatsappLogo weight="fill" className="size-6 shrink-0 text-success" aria-hidden />
          <strong className="tnum whitespace-nowrap font-semibold">{fmtPhone(phone)}</strong>
        </p>
        <Button variant="ghost" onClick={() => go('voce')} className="px-3!">
          trocar número
        </Button>
      </div>
      {devCode ? (
        <p className="t-caption rounded-sm bg-info-soft px-3 py-2 text-info">
          Ambiente de teste: o código é {devCode}
        </p>
      ) : null}
      <div>
        <CodeInput
          ref={input}
          value={code}
          onChange={(c) => {
            setErr(null);
            setCode(c);
          }}
          onComplete={check}
          invalid={!!err}
          onPasteMiss={() => setErr('Não achei um código de 6 números copiado. Digite o código.')}
        />
        {err ? (
          <p className="t-body mt-3 text-danger" role="alert">
            {err}
          </p>
        ) : null}
      </div>
      <div className="t-body flex min-h-12 flex-wrap items-center gap-x-2 text-muted">
        {wait > 0 ? (
          <span className="tnum">Não chegou? Dá para pedir outro em {wait} s.</span>
        ) : (
          <>
            Não chegou?
            <Button
              variant="ghost"
              loading={resend.isPending}
              onClick={() => resend.mutate()}
              className="-ml-2 px-2! underline underline-offset-2"
            >
              mandar outro código
            </Button>
          </>
        )}
      </div>
    </Frame>
  );
}

/** This WhatsApp already has a store: into one of them, or a new one on purpose. */
export function ExistingStep({ d, go, verified }: FlowProps & { verified: Verified }) {
  const qc = useQueryClient();
  const [err, setErr] = useState<string | null>(null);
  const enter = useMutation({
    mutationFn: async (s: StoreRef, ctx) => {
      const sess = qc.getQueryData<Session>(qk.session);
      // already signed in with this phone: switching is enough
      if (sess?.stores.some((x) => x.id === s.id)) {
        await withRetryScope(ctx, () => api.switchStore(s.id));
        await platform.push.disable().catch(() => undefined);
        await resetClient(qc);
        window.location.assign(appPath('/'));
        return;
      }
      // the signup code was spent confirming the phone: signing in takes a fresh one
      const r = await api.auth.start(verified.phone);
      savePending({ phone: verified.phone, sentAt: Date.now(), expiresAt: expiry(r.expiresAt) });
      window.location.assign(appPath('/entrar'));
    },
    onMutate: () => setErr(null),
    onError: (e) => setErr(messageOf(e)),
  });
  const n = verified.existingStores.length;
  return (
    <Frame
      title={n === 1 ? 'Você já tem uma loja aqui' : `Você já tem ${n} lojas aqui`}
      hint={
        n === 1
          ? 'Quer entrar nela, ou está abrindo outra? As duas podem conviver.'
          : 'Quer entrar numa delas, ou está abrindo outra? Todas podem conviver.'
      }
      back={() => go('voce')}
      label="criar uma loja nova"
      onSubmit={() => go('pagamento')}
    >
      <section aria-labelledby="su-mine">
        <h2 id="su-mine" className="t-label mb-2">
          {n === 1 ? 'Entrar na loja que eu já tenho' : 'Entrar numa loja que eu já tenho'}
        </h2>
        <ul className="space-y-2">
          {verified.existingStores.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                disabled={enter.isPending}
                onClick={() => enter.mutate(s)}
                aria-label={`entrar na loja ${s.name}`}
                className="press flex min-h-18 w-full items-center gap-4 rounded-lg bg-surface px-4 py-3 text-left depth-1 hover:bg-hover disabled:opacity-60"
              >
                <span className="grid size-11 shrink-0 place-items-center rounded-full bg-sunken">
                  <Storefront weight="duotone" className="size-6" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{s.name}</span>
                  <span className="t-caption text-muted">você é {ROLE_LABEL[s.role]}</span>
                </span>
                {enter.isPending && enter.variables?.id === s.id ? (
                  <Spinner className="size-5 shrink-0" />
                ) : (
                  <ArrowRight className="size-5 shrink-0 text-muted" aria-hidden />
                )}
              </button>
            </li>
          ))}
        </ul>
        {err ? (
          <p className="t-body mt-3 text-danger" role="alert">
            {err}
          </p>
        ) : (
          <p className="t-caption mt-2 text-muted">
            Por segurança, entrar pede um código novo no WhatsApp {fmtPhone(d.phone)}.
          </p>
        )}
      </section>
    </Frame>
  );
}
