import {
  ArrowRight,
  BellRinging,
  Check,
  Clock,
  CreditCard,
  DeviceMobile,
  ForkKnife,
  Megaphone,
  Motorcycle,
  PixLogo,
  SealCheck,
  Storefront,
  WhatsappLogo,
  type Icon,
} from '@phosphor-icons/react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, type ChecklistItem } from '../../lib/api.ts';
import { qk } from '../../lib/query.ts';
import { can, useSession } from '../../lib/session.ts';
import { platform } from '../../platform/index.ts';
import { Card } from '../../ui/Card.tsx';
import { cn } from '../../ui/cn.ts';
import { Spinner } from '../../ui/Spinner.tsx';
import { useDeviceStep } from '../home/DeviceCard.tsx';

// Everything a new store still has to do, in one list, wherever it's shown (Início, the
// onboarding's finale): what it takes to open, what keeps an order from being missed (this
// device ringing, the store's own WhatsApp, card on the site) and the first order. Core's
// checklist is the first group; the rest is read here. A finished group folds into one line.

interface Row {
  id: string;
  label: string;
  line?: string | undefined;
  done: boolean;
  Icon: Icon;
  to?: string;
  run?: () => void;
  busy?: boolean;
}

const CORE: Record<string, { Icon: Icon; line: string }> = {
  profile: { Icon: Storefront, line: 'O cliente reconhece a loja e fala com você.' },
  hours: { Icon: Clock, line: 'O site mostra se a loja está aberta agora.' },
  delivery: { Icon: Motorcycle, line: 'Retirada, entrega e quanto custa.' },
  pix: { Icon: PixLogo, line: 'O dinheiro cai direto na sua conta.' },
  menu: { Icon: ForkKnife, line: 'Foto é o que faz o cliente pedir.' },
  first_order: { Icon: Megaphone, line: 'Mande o link para os clientes.' },
};

/** Where an item of Core's checklist is answered: the onboarding screen that asks it. */
function linkOf(c: ChecklistItem, hasLogo: boolean): string {
  switch (c.id) {
    case 'profile':
      return `/bem-vindo?passo=${hasLogo ? 'horarios' : 'cara'}`;
    case 'hours':
      return '/bem-vindo?passo=horarios';
    case 'delivery':
      return '/bem-vindo?passo=entrega';
    case 'pix':
      return '/bem-vindo?passo=pagamento';
    case 'menu':
      return '/cardapio';
    case 'first_order':
      return '/marketing/divulgar';
    default:
      return c.href;
  }
}

export function useSetupRows(checklist: ChecklistItem[]) {
  const s = useSession();
  const owner = can(s.user.role, 'owner');
  const manager = can(s.user.role, 'manager');
  const wa = useQuery({ queryKey: qk.whatsapp, queryFn: api.whatsapp, enabled: manager });
  const store = useQuery({ queryKey: qk.store, queryFn: api.store, enabled: manager });
  const hasLogo = !!store.data?.profile.logoUrl;
  const hasWhatsapp = !!store.data?.profile.whatsapp;
  const pay = useQuery({ queryKey: qk.payments, queryFn: api.payments, enabled: owner });
  const device = useDeviceStep();

  const core = (c: ChecklistItem): Row => ({
    id: c.id,
    // "logo e WhatsApp": named by whichever of the two is still missing
    label:
      c.id === 'profile' && !c.done && store.data
        ? hasLogo
          ? 'WhatsApp da loja'
          : hasWhatsapp
            ? 'Foto ou logo da loja'
            : c.label
        : c.label,
    line:
      c.id === 'profile' && hasWhatsapp && !hasLogo
        ? 'A foto vira o ícone da loja.'
        : CORE[c.id]?.line,
    done: c.done,
    Icon: CORE[c.id]?.Icon ?? Check,
    to: linkOf(c, hasLogo),
  });
  const open = checklist.filter((c) => c.id !== 'first_order' && (c.id !== 'pix' || owner));
  const orders: Row[] = [
    ...(device.step
      ? [
          {
            id: 'device',
            label:
              device.step === 'install' ? 'Instalar o app no celular' : 'Ligar os avisos de pedido',
            line:
              device.step === 'install'
                ? 'Abre num toque e toca quando chega pedido.'
                : 'Toca e vibra mesmo com o app fechado.',
            done: false,
            Icon: device.step === 'install' ? DeviceMobile : BellRinging,
            run: () => void device.run(),
            busy: device.busy,
          },
        ]
      : []),
    ...(wa.data?.available
      ? [
          {
            id: 'whatsapp',
            label: 'Conectar o WhatsApp da loja',
            line: 'O cliente recebe cada passo do pedido no WhatsApp.',
            done: wa.data.state === 'open',
            Icon: WhatsappLogo,
            to: '/whatsapp',
          },
        ]
      : []),
    ...(owner && platform.canPay && pay.data?.mercadoPago.available
      ? [
          {
            id: 'mp',
            label: 'Receber cartão pelo site',
            line: 'Conecte o Mercado Pago: o pedido já chega pago.',
            done: pay.data.mercadoPago.status === 'connected',
            Icon: CreditCard,
            to: '/bem-vindo?passo=pagamento',
          },
        ]
      : []),
  ];
  const first = checklist.filter((c) => c.id === 'first_order').map(core);
  const groups = [
    { id: 'abrir', title: 'Para abrir a loja', rows: open.map(core) },
    { id: 'pedidos', title: 'Para não perder pedidos', rows: orders },
    { id: 'primeiro', title: 'O primeiro pedido', rows: first },
  ].filter((g) => g.rows.length);
  const all = groups.flatMap((g) => g.rows);
  return { groups, done: all.filter((r) => r.done).length, total: all.length, sheet: device.sheet };
}

export function SetupCard({
  checklist,
  title = 'Deixe sua loja pronta',
  className,
}: {
  checklist: ChecklistItem[];
  title?: string;
  className?: string;
}) {
  const { groups, done, total, sheet } = useSetupRows(checklist);
  if (!total) return null;
  return (
    <Card as="section" className={cn('p-5', className)} aria-label={title}>
      <div className="flex items-center gap-4">
        <Ring done={done} total={total} />
        <div className="min-w-0">
          <h2 className="t-title-2">{title}</h2>
          <p className="t-body text-muted">
            {done === total
              ? 'Tudo pronto. Agora é vender.'
              : total - done === 1
                ? 'Falta só um passo.'
                : `Faltam ${total - done} passos, no seu tempo.`}
          </p>
        </div>
      </div>
      <div className="mt-5 space-y-5">
        {groups.map((g) => {
          const left = g.rows.filter((x) => !x.done);
          if (!left.length)
            return (
              <p
                key={g.id}
                className="animate-fade-up t-body flex min-h-12 items-center gap-3 rounded-md bg-success-soft px-3 py-2"
              >
                <SealCheck weight="fill" className="size-6 shrink-0 text-success" aria-hidden />
                <span>
                  <strong className="font-semibold">{g.title}</strong>: tudo certo
                </span>
              </p>
            );
          return (
            <section key={g.id} aria-labelledby={`setup-${g.id}`}>
              <div className="mb-1 flex items-baseline justify-between gap-3">
                <h3 id={`setup-${g.id}`} className="t-label">
                  {g.title}
                </h3>
                {g.rows.length > 1 ? (
                  <span className="t-caption tnum shrink-0 text-muted">
                    {g.rows.length - left.length} de {g.rows.length}
                  </span>
                ) : null}
              </div>
              <ul className="-mx-2">
                {[...left, ...g.rows.filter((x) => x.done)].map((x) => (
                  <li key={x.id}>
                    <SetupRow row={x} />
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      {sheet}
    </Card>
  );
}

/** How much is done, one arc per step, so the next one is a gap you can see closing. */
function Ring({ done, total }: { done: number; total: number }) {
  const r = 24;
  const c = 2 * Math.PI * r;
  const gap = total > 1 ? 5 : 0;
  const arc = c / total - gap;
  return (
    <span
      role="img"
      aria-label={`${done} de ${total} prontos`}
      className="relative grid size-16 shrink-0 place-items-center"
    >
      <svg viewBox="0 0 56 56" className="absolute inset-0 size-full -rotate-90" aria-hidden>
        {Array.from({ length: total }, (_, i) => (
          <circle
            key={i}
            cx="28"
            cy="28"
            r={r}
            fill="none"
            stroke={i < done ? 'var(--chart)' : 'var(--line-strong)'}
            strokeWidth="5"
            strokeDasharray={`${arc} ${c - arc}`}
            strokeDashoffset={-(i * (c / total) + gap / 2)}
            className="transition-[stroke] duration-(--duration-smooth)"
          />
        ))}
      </svg>
      <span className="tnum font-display text-[1.0625rem] font-semibold" aria-hidden>
        {done}/{total}
      </span>
    </span>
  );
}

function SetupRow({ row }: { row: Row }) {
  const inner = (
    <>
      <span
        className={cn(
          'grid size-10 shrink-0 place-items-center rounded-full',
          row.done ? 'bg-success-soft text-success' : 'bg-spark-soft text-ink',
        )}
      >
        {row.done ? (
          <Check weight="bold" className="size-5" aria-label="pronto" />
        ) : (
          <row.Icon weight="duotone" className="size-5" aria-hidden />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            'block font-semibold',
            row.done && 'font-normal text-muted line-through decoration-line-strong',
          )}
        >
          {row.label}
        </span>
        {row.line && !row.done ? (
          <span className="t-caption block text-muted">{row.line}</span>
        ) : null}
      </span>
      {row.done ? null : row.busy ? (
        <Spinner className="size-5 shrink-0" />
      ) : (
        <ArrowRight className="size-5 shrink-0 text-faint" aria-hidden />
      )}
    </>
  );
  const cls = cn(
    'press-row flex min-h-14 w-full items-center gap-3 rounded-md px-2 py-2 text-left',
    !row.done && 'hover:bg-hover',
  );
  if (row.done) return <div className={cls}>{inner}</div>;
  if (row.run)
    return (
      <button type="button" className={cls} onClick={row.run} disabled={row.busy}>
        {inner}
      </button>
    );
  return (
    <Link to={row.to!} className={cls}>
      {inner}
    </Link>
  );
}
