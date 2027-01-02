import { ShieldCheck, WhatsappLogo } from '@phosphor-icons/react';
import { useState, type ReactNode } from 'react';
import { api, ApiError } from '../../lib/api.ts';
import { phone as fmtPhone } from '../../lib/format.ts';
import { parseDocument } from '../../lib/parse.ts';
import { useMutation } from '../../lib/query.ts';
import { Card } from '../../ui/Card.tsx';
import { messageOf } from '../../ui/feedback.tsx';
import { DocumentInput, Field, PhoneInput, TextInput } from '../../ui/fields.tsx';
import { Notice } from '../../ui/Notice.tsx';
import { DOCUMENT_ERR, PAYER_EMAIL_RE, expiry } from '../auth/pending.ts';
import { Frame } from '../onboarding/kit.tsx';
import { afterYou, CREATE_ERR, type FlowProps } from './flow.ts';
import type { Verified } from './progress.ts';

// 2 · você: two calm blocks, each saying what its answers are for. The name and the WhatsApp open the
// panel; the email and the CPF/CNPJ go on the plan's invoice.

const PHONE_ERR = 'Digite o celular com DDD, como (22) 99999-0000.';

function Block({
  icon,
  title,
  note,
  children,
}: {
  icon: ReactNode;
  title: string;
  note: string;
  children: ReactNode;
}) {
  return (
    <Card as="section" className="space-y-4 p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className="grid size-10 shrink-0 place-items-center rounded-full bg-success-soft text-success [&_svg]:size-5.5"
        >
          {icon}
        </span>
        <div className="min-w-0">
          <h2 className="font-display text-[1.125rem] font-semibold leading-6 tracking-[-0.01em]">
            {title}
          </h2>
          <p className="t-body mt-0.5 text-pretty text-muted">{note}</p>
        </div>
      </div>
      {children}
    </Card>
  );
}

export function YouStep({
  d,
  patch,
  go,
  plans,
  notice,
  verified,
  onDevCode,
}: FlowProps & { verified: Verified | null; onDevCode: (c: string | null) => void }) {
  const [touched, setTouched] = useState(false);
  const [docTouched, setDocTouched] = useState(false);
  const [shown, setShown] = useState(fmtPhone(d.phone));
  const [digits, setDigits] = useState<string | null>(d.phone);
  const [phoneErr, setPhoneErr] = useState<string | null>(null);
  const name = d.ownerName.trim();
  const email = d.email.trim();
  const emailOk = PAYER_EMAIL_RE.test(email);
  const docOk = parseDocument(d.document) !== null;
  // Core sent us back here for one field: its notice goes on that field
  const aboutDoc = notice === DOCUMENT_ERR;
  const aboutEmail = !!notice && !aboutDoc && /e-mail/i.test(notice);
  const topNotice = aboutDoc || aboutEmail ? null : notice;
  // it's about the value Core saw, so it goes once that's edited
  const [refused] = useState({ email, document: d.document });
  const docNotice = aboutDoc && d.document === refused.document ? notice : null;
  const emailNotice = aboutEmail && email === refused.email ? notice : null;
  const first = name.split(/\s+/)[0] ?? '';
  const praise = first ? `Prazer, ${first}!` : null;
  const trial = plans.billing.available && plans.plans.some((p) => p.available && p.trialDays > 0);
  // the code this WhatsApp already confirmed still counts
  const known = !!digits && afterYou(verified, digits) !== 'codigo';
  const start = useMutation({
    mutationFn: (p: string) => api.signup.otpStart(p),
    onSuccess: (r, p) => {
      onDevCode(r.devCode ?? null);
      patch({ phone: p, codeSentAt: Date.now(), codeExpiresAt: expiry(r.expiresAt) });
      go('codigo', { praise });
    },
    onError: (e) =>
      setPhoneErr(
        e instanceof ApiError && e.code === 'SIGNUP_CLOSED'
          ? CREATE_ERR.SIGNUP_CLOSED!
          : messageOf(e),
      ),
  });
  return (
    <Frame
      title="E você, como se chama?"
      hint="Quatro respostas e a loja já tem dono."
      back={() => go('loja')}
      busy={start.isPending}
      disabled={name.length < 2}
      why="Escreva o seu nome."
      label={known ? 'continuar' : 'receber o código'}
      onSubmit={() => {
        setTouched(true);
        setDocTouched(true);
        setPhoneErr(digits ? null : PHONE_ERR);
        const bad = !digits ? 'su-phone' : !emailOk ? 'su-email' : !docOk ? 'su-doc' : null;
        // the first one to fix, in the order they're read
        if (bad) return document.getElementById(bad)?.focus();
        const to = afterYou(verified, digits!);
        if (to !== 'codigo') return go(to, { praise });
        start.mutate(digits!);
      }}
    >
      {topNotice ? <Notice tone="warning" title={topNotice} role="status" /> : null}
      <Block
        icon={<WhatsappLogo weight="fill" />}
        title="Para entrar no painel"
        note="O WhatsApp é a sua senha: a cada entrada, mando um código de 6 números."
      >
        <Field label="Seu nome" htmlFor="su-owner">
          <TextInput
            id="su-owner"
            maxLength={80}
            autoComplete="name"
            autoCapitalize="words"
            placeholder="Ex.: Maria Souza"
            value={d.ownerName}
            onChange={(e) => patch({ ownerName: e.target.value })}
          />
        </Field>
        <Field label="Seu WhatsApp, com DDD" htmlFor="su-phone" error={phoneErr}>
          <PhoneInput
            id="su-phone"
            value={shown}
            onChange={(v, dd) => {
              setShown(v);
              setDigits(dd);
              setPhoneErr(null);
            }}
          />
        </Field>
      </Block>
      <Block
        icon={<ShieldCheck weight="fill" />}
        title="Para a cobrança do plano"
        note={
          trial
            ? 'Nada é cobrado durante o teste grátis. Vai só na fatura, pelo Mercado Pago.'
            : 'Nada é cobrado nesta tela. Vai só na fatura, pelo Mercado Pago.'
        }
      >
        <Field
          label="Seu e-mail"
          htmlFor="su-email"
          error={
            emailNotice ??
            (touched && !emailOk
              ? /[^\x20-\x7e]/.test(email)
                ? 'Escreva o e-mail sem acento nem ç, como maria@gmail.com.'
                : 'Confira o e-mail, como maria@gmail.com.'
              : null)
          }
        >
          <TextInput
            id="su-email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            maxLength={200}
            placeholder="maria@gmail.com"
            value={d.email}
            aria-invalid={!!emailNotice || (touched && !emailOk) || undefined}
            onBlur={() => email && setTouched(true)}
            onChange={(e) => patch({ email: e.target.value })}
          />
        </Field>
        <Field
          label="CPF ou CNPJ"
          htmlFor="su-doc"
          error={docNotice ?? (docTouched && !docOk ? DOCUMENT_ERR : null)}
        >
          <DocumentInput
            id="su-doc"
            value={d.document}
            invalid={!!docNotice || (docTouched && !docOk)}
            onBlur={() => d.document && setDocTouched(true)}
            onChange={(v) => patch({ document: v })}
          />
        </Field>
      </Block>
    </Frame>
  );
}
