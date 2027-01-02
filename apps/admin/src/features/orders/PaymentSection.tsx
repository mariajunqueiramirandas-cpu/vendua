import {
  ArrowCounterClockwise,
  ArrowsLeftRight,
  CashRegister,
  CheckCircle,
  CreditCard,
  Money,
  PixLogo,
} from '@phosphor-icons/react';
import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { isOwnMethod, type Order, type OrderPayment, type OrderSinal } from '../../lib/api.ts';
import { clock, money, when } from '../../lib/format.ts';
import { useFeature } from '../../lib/session.ts';
import { Button } from '../../ui/Button.tsx';
import { Card } from '../../ui/Card.tsx';
import { cn } from '../../ui/cn.ts';
import { Notice } from '../../ui/Notice.tsx';
import { attemptMeta, payLabel, pdvMethodLabel, REVIEW } from '../../ui/PaymentChip.tsx';
import { pdvMethodIcon, type OwnMethod } from '../../ui/pdv/methods.ts';
import { Bone } from '../../ui/skeletons.tsx';
import { useStoreQuery } from '../store/StatusPill.tsx';
import { paymentTotals, refundable } from './payment-totals.ts';
import { useMarkPaid } from './actions.ts';
import { ChangePaymentSheet } from './ChangePaymentSheet.tsx';

// the PDV's payment flow, only fetched when someone receives an order at the counter
const ReceiveSheet = lazy(() => import('../pdv/ReceiveSheet.tsx'));

const SETTLED = ['approved', 'partially_refunded', 'refunded', 'charged_back', 'in_mediation'];
const UNPAID_STATUS = ['pending', 'failed', 'expired'];

export function paymentCapabilities(
  order: Order,
  payments: OrderPayment[] | undefined,
  pdvOpen: boolean,
  opts?: { pdvPaymentHeld?: boolean | undefined; pdvPaymentLocked?: boolean | undefined },
) {
  const p = order.payment;
  const online = !!p.online;
  const pdv = p.provider === 'pdv';
  const open = !['cancelled', 'refunded'].includes(order.state);
  const quoted = p.status !== 'awaiting_delivery_quote';
  const onTab = p.method === 'tab' || !!order.delivery.tabId;
  const hasSettledOnline = (payments ?? []).some(
    (x) => SETTLED.includes(x.status) && x.review !== 'amount_mismatch',
  );
  const heldInCaixa = opts?.pdvPaymentHeld ?? (pdv && p.status === 'paid');
  const lockedInCaixa = opts?.pdvPaymentLocked === true;
  const sinal = p.sinal;
  const restOpen = !!sinal?.depositPaidAt && !sinal.balancePaidAt;
  const unpaid = UNPAID_STATUS.includes(p.status);
  const canMarkPaid =
    open &&
    quoted &&
    !onTab &&
    !heldInCaixa &&
    p.status !== 'paid' &&
    (restOpen || (unpaid && (!online || !hasSettledOnline)));
  const canUnmarkPaid =
    open &&
    quoted &&
    !onTab &&
    !heldInCaixa &&
    ((p.status === 'paid' && !online && !pdv) ||
      (!!sinal &&
        ((sinal.balanceVia === 'manual' && !!sinal.balancePaidAt) ||
          (!online && sinal.depositVia === 'manual' && !!sinal.depositPaidAt))));
  const pdvLater = pdv && p.status === 'pending' && !onTab;
  const canReceive =
    pdvOpen &&
    open &&
    quoted &&
    !onTab &&
    (!online || restOpen) &&
    (!pdv || pdvLater) &&
    p.status !== 'paid';
  const canChangeMethod =
    open &&
    quoted &&
    !onTab &&
    !lockedInCaixa &&
    (heldInCaixa ||
      (!online && (p.status === 'paid' || unpaid)) ||
      (online && !hasSettledOnline && unpaid && sinal?.depositVia !== 'online'));
  return {
    open,
    quoted,
    onTab,
    hasSettledOnline,
    heldInCaixa,
    lockedInCaixa,
    restOpen,
    canMarkPaid,
    canUnmarkPaid,
    canReceive,
    canChangeMethod,
  };
}

/** The attempt that carries the money (the paid one with some left to give back — a sinal's
 *  when its rest went back already), else the latest. */
export function primaryPayment(payments: OrderPayment[] | undefined): OrderPayment | null {
  if (!payments?.length) return null;
  const byNew = [...payments].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    byNew.find((p) => refundable(p) > 0) ??
    byNew.find((p) => SETTLED.includes(p.status)) ??
    byNew[0]!
  );
}

function methodLabel(o: Order, own: readonly OwnMethod[] | undefined) {
  const split = o.payment.pdv;
  if (o.payment.method === 'mixed' && split?.length)
    return split
      .map((x) => `${pdvMethodLabel(x.method, own, x.label)} ${money(x.cents)}`)
      .join(' + ');
  if (o.payment.provider === 'pdv' && o.payment.method !== 'tab') {
    const later = o.delivery.mode === 'pickup' ? 'na retirada' : 'na entrega';
    return `${pdvMethodLabel(o.payment.method, own, o.payment.label)} ${
      o.payment.status === 'pending' ? later : 'no caixa'
    }`;
  }
  if (o.payment.method === 'pix')
    return o.payment.online ? 'Pix pelo Mercado Pago' : 'Pix na chave da loja';
  return payLabel(o.payment);
}

const VIA: Record<NonNullable<OrderSinal['depositVia']>, string> = {
  online: 'pelo Mercado Pago',
  manual: 'Pix na chave da loja',
  pdv: 'no caixa',
};

/** A sinal order still pending: which part waits, and where it comes from. */
function explainSinal(o: Order, s: OrderSinal): string {
  const door = o.delivery.mode === 'delivery' ? 'na entrega' : 'na retirada';
  if (!s.depositPaidAt)
    return o.payment.online
      ? 'Aguardando o sinal. O Mercado Pago confirma sozinho quando o cliente pagar.'
      : 'Aguardando o sinal por Pix. Confira no seu banco e marque quando cair.';
  return `Sinal recebido: a data está garantida. Falta ${money(s.balanceCents)}, por Pix antes do dia ou ${door}.`;
}

function explain(o: Order): string {
  const p = o.payment;
  const online = !!p.online;
  if (p.sinal && p.status === 'pending') return explainSinal(o, p.sinal);
  switch (p.status) {
    case 'paid':
      return online
        ? `Pago${p.paidAt ? ` ${when(p.paidAt)}` : ''} · confirmado pelo Mercado Pago`
        : `${p.provider === 'pdv' ? 'Pago no caixa' : 'Pago'}${p.confirmedBy ? `, recebido por ${p.confirmedBy}` : ''}`;
    case 'pending':
      if (p.method === 'tab') return 'Paga junto com a comanda, quando ela fechar.';
      if (p.provider === 'pdv') {
        const where = o.delivery.mode === 'pickup' ? 'na retirada' : 'na entrega';
        return `Cobrar ${where}${
          p.changeForCents ? `, com troco para ${money(p.changeForCents)}` : ''
        }. Quando receber, marque como pago ou receba no caixa.`;
      }
      if (online && p.method === 'pix')
        return p.pix?.expiresAt
          ? `O Mercado Pago confirma sozinho quando o cliente pagar. O Pix vale até ${clock(p.pix.expiresAt)}.`
          : 'O Mercado Pago confirma sozinho quando o cliente pagar.';
      if (online) return 'O cliente está pagando no Mercado Pago. A confirmação chega sozinha.';
      return p.method === 'pix'
        ? 'Aguardando o Pix — confira no seu banco'
        : 'Recebe na entrega ou retirada';
    case 'failed':
      return 'O pagamento não passou. O cliente pode tentar de novo pela página do pedido.';
    case 'expired':
      return 'O Pix venceu sem pagamento. O cliente pode gerar outro pela página do pedido.';
    case 'refunded':
      return 'O valor foi devolvido ao cliente.';
    case 'partially_refunded':
      return `${money(p.refundedCents ?? 0)} devolvido ao cliente.`;
    case 'charged_back':
      return 'O cliente contestou a compra com o banco. Acompanhe no app do Mercado Pago.';
    case 'in_mediation':
      return 'O cliente abriu uma reclamação no Mercado Pago. Responda por lá.';
    default:
      return '';
  }
}

/** The two parts of a sinal order: how much, and when and how each came in. */
function SinalParts({ order, sinal }: { order: Order; sinal: OrderSinal }) {
  const share =
    order.totalCents > 0 ? Math.round((sinal.depositCents / order.totalCents) * 100) : 0;
  const row = (label: string, cents: number, at: string | null, via: OrderSinal['depositVia']) => (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="min-w-0">
        {label}
        <span className={cn('t-caption block', at ? 'text-success' : 'text-muted')}>
          {at ? `pago ${when(at)}${via ? ` · ${VIA[via]}` : ''}` : 'a pagar'}
        </span>
      </dt>
      <dd className="tnum font-semibold">{money(cents)}</dd>
    </div>
  );
  return (
    <div className="p-4">
      <dl className="t-body space-y-3" aria-label="sinal e restante">
        {row(`Sinal (${share}%)`, sinal.depositCents, sinal.depositPaidAt, sinal.depositVia)}
        {row('Restante', sinal.balanceCents, sinal.balancePaidAt, sinal.balanceVia)}
      </dl>
      {sinal.policy ? (
        <p className="t-caption mt-3 text-muted">
          <span className="font-semibold text-ink">Sua política: </span>
          {sinal.policy}
        </p>
      ) : null}
      {order.state === 'cancelled' && sinal.depositPaidAt && sinal.depositVia === 'online' ? (
        <p className="t-caption mt-3 text-muted">
          O sinal ficou com a loja. Para devolver, use “devolver dinheiro”.
        </p>
      ) : null}
    </div>
  );
}

const REFUND_STATE = { pending: 'processando', approved: 'devolvido', rejected: 'não passou' };

/** Payment on the order detail: method, state, Mercado Pago's numbers, refunds, the action. */
export function PaymentSection({
  order,
  payments,
  pdvPaymentHeld,
  pdvPaymentLocked,
  canRefund,
  onRefund,
}: {
  order: Order;
  payments: OrderPayment[] | undefined;
  pdvPaymentHeld?: boolean | undefined;
  pdvPaymentLocked?: boolean | undefined;
  canRefund: boolean;
  onRefund: () => void;
}) {
  const paid = useMarkPaid();
  const own = useStoreQuery().data?.customPaymentMethods;
  const p = order.payment;
  const online = !!p.online;
  const main = primaryPayment(payments);
  const others = (payments ?? []).filter((x) => x.id !== main?.id);
  const Icon = isOwnMethod(p.method)
    ? pdvMethodIcon(p.method)
    : p.method === 'pix'
      ? PixLogo
      : p.method === 'cash'
        ? Money
        : CreditCard;
  const settled = (payments ?? []).filter((p) => SETTLED.includes(p.status));
  const totals = paymentTotals(settled);
  const refunds = (payments ?? []).flatMap((x) => x.refunds);
  const reviews = (payments ?? []).filter((x) => x.review && REVIEW[x.review]);
  const pdvOpen = useFeature('pdv');
  const [receiving, setReceiving] = useState(false);
  const [changing, setChanging] = useState(false);
  const pdv = p.provider === 'pdv';
  const sinal = p.sinal;
  const cap = paymentCapabilities(order, payments, pdvOpen, {
    pdvPaymentHeld,
    pdvPaymentLocked,
  });

  return (
    <Card as="section" aria-label="pagamento" className="divide-y divide-line">
      <div className="flex items-start gap-3 p-4">
        <span className="grid size-11 shrink-0 place-items-center rounded-full bg-sunken">
          <Icon weight="duotone" className="size-6" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="break-words font-semibold">{methodLabel(order, own)}</p>
          <p className={cn('t-body mt-1', p.status === 'paid' ? 'text-success' : 'text-muted')}>
            {explain(order)}
          </p>
        </div>
      </div>

      {sinal ? <SinalParts order={order} sinal={sinal} /> : null}

      {reviews.length ? (
        <div className="space-y-2 p-4">
          {reviews.map((x) => (
            <Notice key={x.id} tone="warning" title={REVIEW[x.review!].title}>
              {REVIEW[x.review!].body}
            </Notice>
          ))}
        </div>
      ) : null}

      {online && payments === undefined && p.status !== 'pending' ? (
        <div className="space-y-2 p-4" aria-hidden>
          <Bone className="h-4 w-2/3" />
          <Bone className="h-4 w-1/2" />
        </div>
      ) : null}

      {settled.length > 0 ? (
        <dl className="t-body space-y-1.5 p-4">
          <div className="flex justify-between gap-3 text-muted">
            <dt>Valor pago</dt>
            <dd className="tnum">{money(totals.amount)}</dd>
          </div>
          {totals.fee !== null ? (
            <div className="flex justify-between gap-3 text-muted">
              <dt>Taxa do Mercado Pago</dt>
              <dd className="tnum">−{money(totals.fee)}</dd>
            </div>
          ) : null}
          {totals.net !== null ? (
            <div className="flex justify-between gap-3 font-semibold">
              <dt>Você recebe</dt>
              <dd className="tnum">{money(totals.net)}</dd>
            </div>
          ) : (
            <p className="t-caption text-muted">
              A taxa e o valor líquido aparecem quando o Mercado Pago liberar.
            </p>
          )}
        </dl>
      ) : null}

      {refunds.length ? (
        <div className="p-4">
          <p className="t-label mb-2">Devoluções</p>
          <ul className="space-y-2">
            {refunds.map((r, i) => (
              <li key={i} className="flex items-start gap-3">
                <ArrowCounterClockwise className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="t-body">
                    <span className="tnum font-semibold">{money(r.amountCents)}</span>
                    {r.reason ? <span className="text-muted"> · {r.reason}</span> : null}
                  </p>
                  <p
                    className={cn(
                      't-caption',
                      r.status === 'rejected' ? 'text-danger' : 'text-muted',
                    )}
                  >
                    {REFUND_STATE[r.status]} · {when(r.createdAt)}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {others.length ? (
        <p className="t-caption px-4 py-3 text-muted">
          {others.length === 1 ? 'Outra tentativa: ' : 'Outras tentativas: '}
          {others
            .map((x) => `${attemptMeta(x.kind, x.status).label} (${clock(x.createdAt)})`)
            .join(' · ')}
        </p>
      ) : null}

      {pdv && p.method === 'tab' && order.delivery.tabId && pdvOpen ? (
        <div className="p-4">
          <Link
            to={`/pdv/comanda/${order.delivery.tabId}`}
            className="t-label inline-flex min-h-11 items-center underline underline-offset-2"
          >
            abrir a comanda
          </Link>
        </div>
      ) : null}

      {canRefund ||
      cap.canMarkPaid ||
      cap.canUnmarkPaid ||
      cap.canReceive ||
      cap.canChangeMethod ||
      (cap.lockedInCaixa && cap.open) ? (
        <div className="space-y-2 p-4">
          {canRefund ||
          cap.canMarkPaid ||
          cap.canUnmarkPaid ||
          cap.canReceive ||
          cap.canChangeMethod ? (
            <div className="flex flex-wrap gap-2">
              {cap.canReceive ? (
                <Button icon={<CashRegister />} onClick={() => setReceiving(true)}>
                  {cap.restOpen ? 'receber o restante no caixa' : 'receber no caixa'}
                </Button>
              ) : null}
              {cap.canMarkPaid ? (
                <Button
                  variant={cap.canReceive ? 'secondary' : 'primary'}
                  loading={paid.isPending}
                  onClick={() =>
                    paid.mutate({
                      id: order.id,
                      status: 'paid',
                      ...(sinal ? { charge: sinal.depositPaidAt ? 'all' : 'deposit' } : {}),
                    })
                  }
                  icon={<CheckCircle />}
                >
                  {sinal
                    ? sinal.depositPaidAt
                      ? 'restante recebido'
                      : 'sinal recebido'
                    : 'marcar pago'}
                </Button>
              ) : null}
              {cap.canChangeMethod ? (
                <Button
                  variant="secondary"
                  icon={<ArrowsLeftRight />}
                  onClick={() => setChanging(true)}
                >
                  trocar forma
                </Button>
              ) : null}
              {cap.canUnmarkPaid ? (
                <Button
                  variant="ghost"
                  loading={paid.isPending}
                  onClick={() => paid.mutate({ id: order.id, status: 'pending' })}
                >
                  desmarcar pago
                </Button>
              ) : null}
              {canRefund ? (
                <Button variant="secondary" icon={<ArrowCounterClockwise />} onClick={onRefund}>
                  devolver dinheiro
                </Button>
              ) : null}
            </div>
          ) : null}
          {cap.lockedInCaixa && cap.open ? (
            <p className="t-caption text-muted">O caixa desse pagamento já fechou.</p>
          ) : null}
        </div>
      ) : null}
      {receiving ? (
        <Suspense fallback={null}>
          <ReceiveSheet order={order} onClose={() => setReceiving(false)} />
        </Suspense>
      ) : null}
      {changing ? (
        <ChangePaymentSheet
          order={order}
          open={changing}
          onOpenChange={setChanging}
          pdvOnly={cap.heldInCaixa || pdv || ['credit', 'debit', 'voucher'].includes(p.method)}
          canMarkPaid={!cap.heldInCaixa && p.status !== 'paid' && !sinal}
        />
      ) : null}
    </Card>
  );
}
