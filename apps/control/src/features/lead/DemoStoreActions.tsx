import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { KeyRound, UserRoundCheck } from 'lucide-react';
import { api, type Lead, type Provisioning } from '@/lib/api.ts';
import { errorMessage, qk } from '@/lib/query.ts';
import { Button } from '@/components/ui/button.tsx';
import { Field, Input } from '@/components/ui/input.tsx';
import { ResponsiveSheet } from '@/components/ui/overlay.tsx';

export function DemoStoreActions({ lead, store }: { lead: Lead; store: Provisioning }) {
  const qc = useQueryClient();
  const [transferring, setTransferring] = useState(false);
  const [ownerName, setOwnerName] = useState(lead.name);
  const [ownerPhone, setOwnerPhone] = useState(lead.whatsapp ?? lead.phone ?? '');
  const [ownerEmail, setOwnerEmail] = useState(lead.email ?? '');
  const login = useMutation({
    mutationFn: () => api.demoStoreLogin(store.id),
    onError: (error) => toast.error(errorMessage(error)),
  });
  const transfer = useMutation({
    mutationFn: () => api.transferDemoStore(store.id, { ownerName, ownerPhone, ownerEmail }),
    onSuccess: () => {
      login.reset();
      setTransferring(false);
      toast.success('Loja transferida. O convite entrou na fila de envio.');
      void qc.invalidateQueries({ queryKey: qk.fleetProvisionings(lead.id) });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={login.isPending}
          onClick={() => login.mutate()}
        >
          <KeyRound /> Gerar acesso ao painel
        </Button>
        <Button variant="outline" size="sm" onClick={() => setTransferring(true)}>
          <UserRoundCheck /> Transferir ao dono
        </Button>
      </div>
      {login.data && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Button size="sm" asChild>
            <a
              href={login.data.url}
              target="_blank"
              rel="noreferrer"
              onClick={() => setTimeout(() => login.reset(), 0)}
            >
              Abrir painel
            </a>
          </Button>
          <span>Uso único. Expira em 10 minutos.</span>
        </div>
      )}
      <ResponsiveSheet
        open={transferring}
        onOpenChange={setTransferring}
        title="Transferir loja"
        description="Confira o contato do dono. A transferência encerra o acesso de demonstração e envia o convite para o painel."
        footer={
          <Button
            form="transfer-demo"
            type="submit"
            disabled={transfer.isPending || ownerName.trim().length < 2 || !ownerPhone.trim()}
          >
            {transfer.isPending ? 'Transferindo…' : 'Transferir e convidar'}
          </Button>
        }
      >
        <form
          id="transfer-demo"
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            transfer.mutate();
          }}
        >
          <Field label="Nome do dono" htmlFor="demo-owner-name">
            <Input
              id="demo-owner-name"
              value={ownerName}
              maxLength={80}
              required
              onChange={(e) => setOwnerName(e.target.value)}
            />
          </Field>
          <Field label="WhatsApp com DDD" htmlFor="demo-owner-phone">
            <Input
              id="demo-owner-phone"
              type="tel"
              value={ownerPhone}
              required
              onChange={(e) => setOwnerPhone(e.target.value)}
            />
          </Field>
          <Field label="E-mail (opcional)" htmlFor="demo-owner-email">
            <Input
              id="demo-owner-email"
              type="email"
              value={ownerEmail}
              onChange={(e) => setOwnerEmail(e.target.value)}
            />
          </Field>
        </form>
      </ResponsiveSheet>
    </>
  );
}
