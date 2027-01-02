import {
  Check,
  CreditCard,
  ForkKnife,
  LockSimple,
  Money,
  PixLogo,
  type Icon,
} from '@phosphor-icons/react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, type MethodId, type Payments, type PayMethod } from '../../lib/api.ts';
import { maskDocument, maskPhone } from '../../lib/parse.ts';
import { qk } from '../../lib/query.ts';
import { platform } from '../../platform/index.ts';
import { Button } from '../../ui/Button.tsx';
import { Card } from '../../ui/Card.tsx';
import { cn } from '../../ui/cn.ts';
import { messageOf } from '../../ui/feedback.tsx';
import { Chips, Field, TextInput } from '../../ui/fields.tsx';
import { toast } from '../../ui/Toast.tsx';
import { Frame, Section, Settled, THUMB, Tile, useBusy, type ScreenProps } from './kit.tsx';

// 4 · Como você recebe (the owner's): what the store takes, the Pix key, and Mercado Pago for card on
// the site.

const METHODS: { id: PayMethod; label: string; body: string; Icon: Icon }[] = [
  { id: 'pix', label: 'Pix', body: 'Direto na sua conta', Icon: PixLogo },
  { id: 'card_on_delivery', label: 'Cartão', body: 'Na maquininha', Icon: CreditCard },
  { id: 'cash', label: 'Dinheiro', body: 'Com troco', Icon: Money },
  { id: 'meal_voucher', label: 'Vale-refeição', body: 'Na maquininha', Icon: ForkKnife },
];

const KEY_TYPES = [
  { value: 'phone', label: 'celular' },
  { value: 'cpf', label: 'CPF' },
  { value: 'cnpj', label: 'CNPJ' },
  { value: 'email', label: 'e-mail' },
  { value: 'random', label: 'aleatória' },
] as const;
type KeyType = (typeof KEY_TYPES)[number]['value'];

const KEY_HINT: Record<KeyType, string> = {
  phone: '(22) 99999-0000',
  cpf: '000.000.000-00',
  cnpj: '00.000.000/0000-00',
  email: 'maria@gmail.com',
  random: 'Cole a chave do app do banco',
};

/** The key as its kind is usually written; Core keeps it without the punctuation. */
const shape = (type: KeyType, v: string) =>
  type === 'phone' ? maskPhone(v) : type === 'cpf' || type === 'cnpj' ? maskDocument(v) : v;

export function PagamentoScreen({
  s,
  patch,
  next,
  back,
  me,
  glow,
  pay,
  onLeave,
}: Pick<ScreenProps, 's' | 'patch' | 'next' | 'back' | 'me' | 'glow'> & {
  pay: Payments;
  /** Mercado Pago is about to take the tab */
  onLeave: () => void;
}) {
  const qc = useQueryClient();
  const [busy, run] = useBusy();
  const [methods, setMethods] = useState<MethodId[]>(pay.methods);
  useEffect(() => patch({ methods }), [methods, patch]);
  // the owner's verified number is the commonest Pix key; their name is the beneficiary
  const mine = me.phone ? maskPhone(me.phone.replace(/^55(?=\d{10,11}$)/, '')) : '';
  const [type, setType] = useState<KeyType>('phone');
  const [key, setKey] = useState(mine);
  const [name, setName] = useState(me.name.slice(0, 25));
  const [err, setErr] = useState<string | null>(null);
  const [later, setLater] = useState(false);
  const pixOn = methods.includes('pix');
  const askKey = pixOn && !pay.pix && !later;
  const online = platform.canPay && pay.mercadoPago.available;
  const missing = !methods.length
    ? 'Deixe pelo menos uma forma de pagamento.'
    : askKey && !key.trim()
      ? 'Coloque a sua chave Pix, ou deixe para depois.'
      : askKey && name.trim().length < 2
        ? 'Escreva o nome de quem recebe, como no banco.'
        : null;
  const changed =
    methods.length !== pay.methods.length || methods.some((m) => !pay.methods.includes(m));

  /** `ways`: only what the store takes, while the key is still missing something */
  const store = async (only?: 'ways'): Promise<boolean> => {
    const withKey = askKey && !only;
    setErr(null);
    const body: Parameters<typeof api.updatePayments>[0] = {};
    if (changed && methods.length) body.methods = methods;
    if (withKey)
      body.pix = {
        keyType: type,
        key: key.trim(),
        beneficiary: name.trim(),
        city: s.profile.city?.slice(0, 15) || null,
      };
    if (!Object.keys(body).length) return true;
    try {
      qc.setQueryData(qk.payments, await api.updatePayments(body));
      void qc.invalidateQueries({ queryKey: qk.home });
      return true;
    } catch (e) {
      // the key is the only field here Core judges; anything else has no field to sit under
      if (withKey) setErr(messageOf(e));
      else toast.error(messageOf(e));
      return false;
    }
  };
  // Mercado Pago takes this tab away: what's answered here is saved before it goes
  const connect = async () => {
    if (!(await store(missing ? 'ways' : undefined))) return;
    try {
      const { url } = await api.mpConnect('onboarding');
      onLeave();
      platform.openExternal(url);
    } catch (e) {
      toast.error(messageOf(e));
    }
  };
  return (
    <Frame
      title="Como você recebe"
      hint="Marque o que você aceita: o site só mostra essas opções."
      back={back}
      busy={busy}
      disabled={!!missing}
      why={missing}
      onSubmit={() =>
        void run(
          store().then((ok) => {
            if (ok) next(askKey ? 'Pix pronto, o dinheiro cai direto na sua conta.' : 'Combinado!');
          }),
        )
      }
    >
      <div className="space-y-7">
        <Section title="O que você aceita" spot="pay">
          <div className="grid grid-cols-2 gap-3">
            {METHODS.map((m) => {
              const on = methods.includes(m.id);
              return (
                <Tile
                  key={m.id}
                  on={on}
                  onClick={() => {
                    setMethods((x) => (on ? x.filter((y) => y !== m.id) : [...x, m.id]));
                    glow();
                  }}
                  icon={<m.Icon weight="duotone" />}
                  title={m.label}
                  body={m.body}
                />
              );
            })}
          </div>
        </Section>

        {pixOn ? (
          <Section
            title="Chave Pix"
            hint={
              askKey && mine && key === mine ? 'Coloquei o seu celular. É essa a chave?' : undefined
            }
            spot="pay"
          >
            {pay.pix ? (
              <Settled>
                A chave <strong className="break-all font-semibold">{pay.pix.key}</strong> recebe os
                pedidos.
              </Settled>
            ) : later ? (
              <div className="t-body rounded-md bg-sunken px-4 py-3">
                <p className="text-muted">
                  Sem a chave, o cliente ainda não consegue pagar com Pix. Ela fica na sua lista.
                </p>
                <Button
                  variant="ghost"
                  size="sm"
                  className={cn('-mx-3.5 mt-1', THUMB)}
                  onClick={() => setLater(false)}
                >
                  colocar agora
                </Button>
              </div>
            ) : (
              <>
                <Chips<KeyType>
                  label="tipo de chave"
                  value={type}
                  onChange={(t) => {
                    setType(t);
                    setErr(null);
                    // a key of one kind is never right for another
                    setKey(t === 'phone' ? mine : '');
                  }}
                  options={[...KEY_TYPES]}
                />
                <Field label="Sua chave" htmlFor="ob-pix" error={err}>
                  <TextInput
                    id="ob-pix"
                    value={key}
                    maxLength={100}
                    inputMode={type === 'email' ? 'email' : type === 'random' ? 'text' : 'numeric'}
                    autoComplete="off"
                    autoCapitalize="none"
                    placeholder={KEY_HINT[type]}
                    aria-invalid={err ? true : undefined}
                    className="tnum"
                    onChange={(e) => {
                      setErr(null);
                      setKey(shape(type, e.target.value));
                    }}
                  />
                </Field>
                <Field
                  label="Nome de quem recebe"
                  htmlFor="ob-pixname"
                  helper="Como aparece no seu banco."
                >
                  <TextInput
                    id="ob-pixname"
                    maxLength={25}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </Field>
                <Button
                  variant="ghost"
                  size="sm"
                  className={cn('-mx-3.5 text-muted', THUMB)}
                  onClick={() => setLater(true)}
                >
                  deixar a chave para depois
                </Button>
              </>
            )}
          </Section>
        ) : null}

        {online ? (
          <Section title="Cartão pelo site" optional spot="pay">
            {pay.mercadoPago.status === 'connected' ? (
              <Settled>Mercado Pago conectado: o pedido com cartão já chega pago.</Settled>
            ) : (
              <Card className="space-y-4 p-4">
                <ul className="t-body space-y-2">
                  {[
                    'O cliente paga no site e o pedido já chega pago.',
                    'Você entra no Mercado Pago, autoriza e volta para cá.',
                  ].map((t) => (
                    <li key={t} className="flex items-start gap-2.5">
                      <Check
                        weight="bold"
                        className="mt-0.5 size-4 shrink-0 text-success"
                        aria-hidden
                      />
                      {t}
                    </li>
                  ))}
                </ul>
                <Button
                  variant="secondary"
                  block
                  icon={<CreditCard />}
                  loading={busy}
                  onClick={() => void run(connect())}
                >
                  conectar o Mercado Pago
                </Button>
                <p className="t-caption flex items-start gap-2 text-muted">
                  <LockSimple className="mt-px size-4 shrink-0" aria-hidden /> O Mercado Pago cobra
                  a tarifa dele. A Venduá não cobra nada por pedido.
                </p>
              </Card>
            )}
          </Section>
        ) : null}
      </div>
    </Frame>
  );
}
