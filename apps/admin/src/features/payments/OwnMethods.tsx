import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, type OwnPayMethod, type Payments as PaymentsData } from '../../lib/api.ts';
import { qk, useMutation } from '../../lib/query.ts';
import { Button } from '../../ui/Button.tsx';
import { messageOf } from '../../ui/feedback.tsx';
import { Field, TextArea, TextInput } from '../../ui/fields.tsx';
import { HoldButton } from '../../ui/HoldButton.tsx';
import { Sheet } from '../../ui/Sheet.tsx';
import { toast } from '../../ui/Toast.tsx';

// A store's own way to pay (0160): a city's social currency, a local voucher. Paid on delivery
// or at the counter like cash; the store sees it on the order and confirms it got paid.

const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim();

export function OwnMethodSheet({
  open,
  onOpenChange,
  method,
  data,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** null = a new one */
  method: OwnPayMethod | null;
  data: PaymentsData;
}) {
  const qc = useQueryClient();
  const { labelMax, instructionsMax } = data.customBounds;
  const [label, setLabel] = useState('');
  const [line, setLine] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setLabel(method?.label ?? '');
    setLine(method?.instructions ?? '');
    setErr(null);
  }, [open, method?.id, method?.label, method?.instructions]);

  const name = oneLine(label);
  const said = oneLine(line);
  const unchanged = !!method && name === method.label && said === (method.instructions ?? '');
  // the store's lists and the PDV name these methods too
  const spread = (d: PaymentsData) => {
    qc.setQueryData(qk.payments, d);
    void qc.invalidateQueries({ queryKey: qk.store });
    void qc.invalidateQueries({ queryKey: ['pdv'] });
  };
  const save = useMutation({
    mutationFn: () =>
      method
        ? api.updateOwnMethod(method.id, { label: name, instructions: said || null })
        : api.addOwnMethod({ label: name, instructions: said || null }),
    onSuccess: (d) => {
      spread(d);
      onOpenChange(false);
      toast(method ? `${name} salvo` : `${name} já aparece na loja`);
    },
    onError: (e) => setErr(messageOf(e)),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteOwnMethod(method!.id),
    onSuccess: (d) => {
      spread(d);
      onOpenChange(false);
      toast(`${method!.label} saiu das formas de pagamento`);
    },
    onError: (e) => setErr(messageOf(e)),
  });
  const busy = save.isPending || remove.isPending;

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={method ? `Editar ${method.label}` : 'Nova forma de pagamento'}
      description="Uma moeda social da cidade, um vale da região: o cliente escolhe no site e paga na entrega ou na retirada."
      footer={
        <div className="space-y-2">
          <Button
            size="lg"
            block
            loading={save.isPending}
            disabled={busy || name.length < 2 || unchanged}
            onClick={() => save.mutate()}
          >
            {method ? 'salvar' : 'adicionar'}
          </Button>
          {method ? (
            <HoldButton disabled={busy} onConfirm={() => remove.mutate()}>
              {remove.isPending ? 'apagando…' : 'segure para apagar'}
            </HoldButton>
          ) : null}
        </div>
      }
    >
      <div className="space-y-5 pt-2">
        <Field
          label="Nome"
          htmlFor="own-method-label"
          helper="Como o cliente vê no site e no pedido."
        >
          <TextInput
            id="own-method-label"
            value={label}
            maxLength={labelMax}
            placeholder="Ex.: Mumbuca"
            autoComplete="off"
            onChange={(e) => setLabel(e.target.value)}
          />
        </Field>
        <Field
          label="Recado para o cliente"
          optional
          htmlFor="own-method-line"
          helper="Aparece embaixo do nome, na hora de pagar e no pedido."
        >
          <TextArea
            id="own-method-line"
            rows={2}
            className="min-h-20"
            value={line}
            maxLength={instructionsMax}
            placeholder="Ex.: Pague pelo app na entrega"
            onChange={(e) => setLine(e.target.value)}
          />
        </Field>
        <p className="t-caption text-muted">
          {method
            ? 'Os pedidos já feitos continuam com o nome que tinham.'
            : 'Vale o mesmo que o real. Para dar desconto a quem paga assim, use “desconto ou acréscimo” depois de adicionar.'}
        </p>
        {err ? (
          <p className="t-body text-danger" role="alert">
            {err}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}
