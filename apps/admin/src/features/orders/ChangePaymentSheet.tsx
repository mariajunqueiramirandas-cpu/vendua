import { useEffect, useId, useRef, useState } from 'react';
import type { Order } from '../../lib/api.ts';
import { money } from '../../lib/format.ts';
import { moneyInput, parseMoney } from '../../lib/parse.ts';
import { Button } from '../../ui/Button.tsx';
import { Chips, Field, TextInput, Toggle } from '../../ui/fields.tsx';
import { Notice } from '../../ui/Notice.tsx';
import { MethodPicker } from '../../ui/pdv/MethodPicker.tsx';
import { PDV_METHODS } from '../../ui/pdv/methods.ts';
import { Sheet } from '../../ui/Sheet.tsx';
import { useStoreQuery } from '../store/StatusPill.tsx';
import { useChangePayment } from './actions.ts';

const MAX_CHANGE_CENTS = 1_000_000;
const PDV_LIST: readonly string[] = PDV_METHODS;
const STOREFRONT_METHODS = ['pix', 'card_on_delivery', 'cash', 'meal_voucher'];

export function ChangePaymentSheet({
  order,
  open,
  onOpenChange,
  pdvOnly = false,
  canMarkPaid,
}: {
  order: Order;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  pdvOnly?: boolean;
  /** overrides default eligibility for the "Já marcar como pago" toggle */
  canMarkPaid?: boolean;
}) {
  const store = useStoreQuery().data;
  const own = store?.customPaymentMethods ?? [];
  const ownRef = useRef(own);
  ownRef.current = own;
  const change = useChangePayment();
  const changeId = useId();
  const [method, setMethod] = useState('');
  const [changeText, setChangeText] = useState('');
  const [markPaid, setMarkPaid] = useState(false);

  useEffect(() => {
    if (!open) return;
    const cur = order.payment.method;
    const initial = pdvOnly
      ? PDV_LIST.includes(cur)
        ? cur
        : ''
      : STOREFRONT_METHODS.includes(cur) || ownRef.current.some((m) => m.id === cur)
        ? cur
        : '';
    setMethod(initial);
    setChangeText(
      cur === 'cash' && order.payment.changeForCents
        ? moneyInput(order.payment.changeForCents)
        : '',
    );
    setMarkPaid(false);
  }, [open, order.id, order.payment.method, order.payment.changeForCents, pdvOnly]);

  const allowMarkPaid =
    canMarkPaid ?? (order.payment.status !== 'paid' && !order.payment.sinal && !pdvOnly);
  const showChange = method === 'cash' && order.payment.status !== 'paid' && !markPaid;
  const trimmedChange = changeText.trim();
  const parsedChange = trimmedChange === '' ? null : parseMoney(trimmedChange);
  const invalidChange =
    showChange &&
    trimmedChange !== '' &&
    (parsedChange === null ||
      parsedChange < order.totalCents ||
      parsedChange > MAX_CHANGE_CENTS);
  const unchanged =
    !order.payment.online &&
    method === order.payment.method &&
    !markPaid &&
    (method !== 'cash' || (parsedChange ?? null) === (order.payment.changeForCents ?? null));

  const options = [
    { value: 'pix', label: 'Pix' },
    {
      value: 'card_on_delivery',
      label: order.delivery.mode === 'pickup' ? 'Cartão na retirada' : 'Cartão na entrega',
    },
    { value: 'cash', label: 'Dinheiro' },
    { value: 'meal_voucher', label: 'Vale-refeição' },
    ...own.map((m) => ({ value: m.id, label: m.label })),
  ];

  const submit = () => {
    if (!method || invalidChange || unchanged || change.isPending) return;
    change.mutate(
      {
        id: order.id,
        method,
        ...(showChange ? { changeForCents: trimmedChange === '' ? null : parsedChange } : {}),
        ...(allowMarkPaid && markPaid ? { status: 'paid' as const } : {}),
      },
      { onSuccess: () => onOpenChange(false) },
    );
  };

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={`Trocar forma de pagamento · #${order.number}`}
      description={
        order.payment.status === 'paid'
          ? 'Atualiza a forma registrada no pedido e nos relatórios.'
          : 'Escolha como o cliente vai pagar este pedido.'
      }
      footer={
        <Button
          size="lg"
          block
          loading={change.isPending}
          disabled={!method || invalidChange || unchanged}
          onClick={submit}
        >
          {allowMarkPaid && markPaid ? 'salvar e marcar pago' : 'salvar'}
        </Button>
      }
    >
      <div className="space-y-4 pt-1">
        {order.payment.online && order.payment.status !== 'paid' ? (
          <Notice tone="info" title="Pagamento online pendente">
            Ao salvar, o pagamento online em aberto é cancelado e passa a ser controlado pela loja.
          </Notice>
        ) : null}

        {pdvOnly ? (
          <MethodPicker
            value={method && PDV_LIST.includes(method) ? [method as (typeof PDV_METHODS)[number]] : []}
            onPick={(m) => setMethod(m)}
            label="forma de pagamento"
          />
        ) : (
          <Chips
            label="forma de pagamento"
            value={method}
            onChange={setMethod}
            options={options}
          />
        )}

        {order.paymentAdjustmentCents ? (
          <p className="t-caption text-muted">
            O total do pedido continua {money(order.totalCents)}.
          </p>
        ) : null}

        {showChange ? (
          <Field
            label="Troco para quanto?"
            htmlFor={changeId}
            helper={
              invalidChange
                ? parsedChange !== null && parsedChange > MAX_CHANGE_CENTS
                  ? `Informe um valor até ${money(MAX_CHANGE_CENTS)}.`
                  : `Informe pelo menos ${money(order.totalCents)}.`
                : 'Opcional. Em branco, o cliente paga o valor exato.'
            }
          >
            <TextInput
              id={changeId}
              lead="R$"
              inputMode="decimal"
              placeholder="0,00"
              value={changeText}
              onChange={(e) => setChangeText(e.target.value)}
            />
          </Field>
        ) : null}

        {allowMarkPaid ? (
          <Toggle
            checked={markPaid}
            onChange={setMarkPaid}
            label="Já marcar como pago"
            description="Troca a forma e já registra o pedido como pago."
          />
        ) : null}
      </div>
    </Sheet>
  );
}
