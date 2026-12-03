import { useId, useState } from 'react';
import type { Order, OrderState } from '../../lib/api.ts';
import { Button } from '../../ui/Button.tsx';
import { Field, TextInput } from '../../ui/fields.tsx';
import { canTrackDelivery, deliveryQuoteAction, deliveryTrackingHref } from '../../ui/orderMode.ts';
import { Sheet } from '../../ui/Sheet.tsx';
import { holdMove } from './transition.ts';

export function useDeliveryAdvance() {
  const [pending, setPending] = useState<{
    order: Order;
    to: OrderState;
    prepMinutes: number | undefined;
  } | null>(null);

  const advance = (order: Order, to: OrderState, prepMinutes?: number) => {
    if (deliveryQuoteAction(order)) return;
    if (canTrackDelivery(order.delivery.mode, to)) setPending({ order, to, prepMinutes });
    else holdMove(order, to, prepMinutes);
  };

  const sheet = pending ? (
    <DeliveryAdvanceSheet
      key={`${pending.order.id}:${pending.to}`}
      delivered={pending.to === 'delivered'}
      order={pending.order}
      close={() => setPending(null)}
      confirm={(trackingUrl) => {
        setPending(null);
        holdMove(pending.order, pending.to, pending.prepMinutes, trackingUrl);
      }}
    />
  ) : null;

  return { advance, sheet };
}

function DeliveryAdvanceSheet({
  delivered,
  order,
  close,
  confirm,
}: {
  delivered: boolean;
  order: Order;
  close: () => void;
  confirm: (trackingUrl?: string) => void;
}) {
  const id = useId();
  const [input, setInput] = useState('');
  const [invalid, setInvalid] = useState(false);
  return (
    <Sheet
      open
      onOpenChange={(open) => !open && close()}
      title={delivered ? `Entrega do pedido #${order.number}` : `Saída do pedido #${order.number}`}
      description="O cliente pode abrir o link na página do pedido."
      footer={
        <Button type="submit" form={`${id}-form`} size="lg" block>
          {delivered ? 'Marcar como entregue' : 'Marcar como saiu para entrega'}
        </Button>
      }
    >
      <form
        id={`${id}-form`}
        className="pt-2"
        onSubmit={(event) => {
          event.preventDefault();
          const href = deliveryTrackingHref(input);
          if (input.trim() && !href) setInvalid(true);
          else confirm(href ?? undefined);
        }}
      >
        <Field
          htmlFor={id}
          label="Link de rastreio"
          optional
          helper={order.delivery.trackingUrl ? 'Deixe em branco para manter o link atual.' : null}
          error={invalid ? 'Cole um link válido que comece com https:// ou http://.' : null}
        >
          <TextInput
            id={id}
            type="url"
            value={input}
            aria-invalid={invalid || undefined}
            onChange={(event) => {
              setInput(event.target.value);
              setInvalid(false);
            }}
          />
        </Field>
      </form>
    </Sheet>
  );
}
