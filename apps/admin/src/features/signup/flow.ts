import { ApiError, type api } from '../../lib/api.ts';
import { DOCUMENT_ERR } from '../auth/pending.ts';
import type { Draft, StepId, Verified } from './progress.ts';

// What signup's screens share: the answers so far, how to move on, and where a refusal from Core
// sends the merchant back to.

export type PlansData = Awaited<ReturnType<typeof api.signup.plans>>;
export type Say = { praise?: string | null; notice?: string | null };

export interface FlowProps {
  d: Draft;
  patch: (p: Partial<Draft>) => void;
  go: (step: StepId, say?: Say) => void;
  /** a note carried into the next step ("o código venceu") */
  notice: string | null;
  plans: PlansData;
  /** an answer just changed the store: its light swells */
  glow: () => void;
}

export const addressOf = (slug: string, domain: string) => `${slug || 'sualoja'}.${domain}`;

/** The step after the merchant's own details: none of it asks for a second code while the one this
 *  WhatsApp confirmed still counts. */
export const afterYou = (v: Verified | null, phone: string): StepId =>
  !v || v.phone !== phone ? 'codigo' : v.existingStores.length ? 'existente' : 'pagamento';

/** Where a refused signup sends the merchant back to, from the field Core names. */
export function stepFor(e: unknown): { step: StepId; notice: string } | null {
  if (!(e instanceof ApiError)) return null;
  const field = e.field ?? '';
  if (e.code === 'SIGNUP_EXPIRED')
    return {
      step: 'voce',
      notice: 'Passou tempo demais desde o código. Confirme o WhatsApp de novo.',
    };
  if (e.code === 'SLUG_TAKEN')
    return { step: 'loja', notice: 'Esse endereço acabou de ficar indisponível. Escolha outro.' };
  if (field === 'slug')
    return { step: 'loja', notice: 'Esse endereço não pode ser usado. Escolha outro.' };
  if (field === 'storeName')
    return { step: 'loja', notice: 'O nome da loja precisa ter de 2 a 60 letras.' };
  if (field === 'ownerName' || field === 'email' || field === 'document')
    return {
      step: 'voce',
      notice:
        field === 'email'
          ? 'Confira o e-mail, como maria@gmail.com.'
          : field === 'document'
            ? DOCUMENT_ERR
            : 'Confira o seu nome.',
    };
  if (field === 'segment') return { step: 'loja', notice: 'Escolha de novo o que a loja vende.' };
  if (e.code === 'PLAN_UNAVAILABLE')
    return {
      step: 'pagamento',
      notice: 'Esse plano ainda não está aberto para assinatura. Escolha outro.',
    };
  if (e.code === 'UNKNOWN_PLAN' || field === 'planId')
    return { step: 'pagamento', notice: 'Esse plano mudou. Escolha de novo.' };
  return null;
}

export const CREATE_ERR: Record<string, string> = {
  SIGNUP_LIMIT: 'Esse WhatsApp já abriu lojas demais hoje. Tente de novo amanhã.',
  BILLING_UNAVAILABLE: 'O cadastro pela internet ainda não abriu. Tente de novo em breve.',
  BILLING_PROVIDER_ERROR:
    'O Mercado Pago não gerou a cobrança agora. A equipe da Venduá já foi avisada. Tente de novo em alguns minutos.',
  SIGNUP_CLOSED: 'O cadastro pela internet está fechado agora. Tente de novo mais tarde.',
  INVALID_ACCESS_CODE: 'Esse código não confere. Confira e tente de novo.',
};
