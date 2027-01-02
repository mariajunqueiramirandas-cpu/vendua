/// <reference types="bun" />
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Wallet } from '@phosphor-icons/react';
import { afterEach, expect, spyOn, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { PaymentSection } from '../src/features/orders/PaymentSection.tsx';
import { OwnMethodSheet } from '../src/features/payments/OwnMethods.tsx';
import Caixa from '../src/features/pdv/Caixa.tsx';
import CaixaReport from '../src/features/pdv/CaixaReport.tsx';
import { PaySheet } from '../src/features/pdv/PaySheet.tsx';
import {
  api,
  type CaixaDetail,
  type CaixaReport as Report,
  type Order,
  type Payments,
  type PdvPaymentIn,
  type PdvState,
  type Session,
} from '../src/lib/api.ts';
import { qk } from '../src/lib/query.ts';
import { SessionCtx } from '../src/lib/session.ts';
import { pdvMethodLabel } from '../src/ui/PaymentChip.tsx';
import { pdvMethodIcon, pdvMethodOrder, PDV_METHODS } from '../src/ui/pdv/methods.ts';

const MUMBUCA = { id: 'custom_mumbuca' as const, label: 'Mumbuca' };
const VALE = { id: 'custom_vale' as const, label: 'Vale local' };
const OWN = [MUMBUCA, VALE];

let root: Root | undefined;
let box: HTMLDivElement;
async function render(
  child: ReactNode,
  client: QueryClient,
  { path = '/', role = 'manager' }: { path?: string; role?: string } = {},
) {
  if (!root) {
    box = document.createElement('div');
    document.body.append(box);
    root = createRoot(box);
  }
  await act(async () =>
    root?.render(
      <QueryClientProvider client={client}>
        <MemoryRouter
          initialEntries={[path]}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <SessionCtx.Provider
            value={
              {
                user: { role },
                store: { id: 's1' },
                plan: { features: { pdv: true } },
              } as unknown as Session
            }
          >
            {child}
          </SessionCtx.Provider>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  box?.remove();
  localStorage.clear();
});

const newClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
const buttons = () => Array.from(document.querySelectorAll('button'));
function click(text: string) {
  const hit = buttons().find((b) => b.textContent?.trim().includes(text));
  if (!hit) throw new Error(`no button "${text}"`);
  act(() => hit.click());
}
function type(input: HTMLTextAreaElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!;
  act(() => {
    input.focus();
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => input.blur());
}

test('the helpers name, draw and order any method', () => {
  expect(pdvMethodIcon('custom_x')).toBe(Wallet);
  for (const m of PDV_METHODS) expect(pdvMethodIcon(m)).toBeDefined();
  expect(pdvMethodLabel('custom_mumbuca', OWN)).toBe('Mumbuca');
  expect(pdvMethodLabel('custom_mumbuca', { custom_mumbuca: 'Moeda' })).toBe('Moeda');
  expect(pdvMethodLabel('custom_mumbuca', OWN, 'Nome antigo')).toBe('Nome antigo');
  expect(pdvMethodLabel('credit', null, null)).toBe('Crédito');
  expect(pdvMethodLabel('mixed')).toBe('Misto');
  expect(pdvMethodLabel('custom_gone', OWN)).toBe('custom_gone');
  expect(pdvMethodOrder(['custom_gone', 'cash', VALE.id], OWN)).toEqual([
    ...PDV_METHODS,
    MUMBUCA.id,
    VALE.id,
    'custom_gone' as const,
  ]);
});

function sheet(props: Partial<Parameters<typeof PaySheet>[0]> = {}) {
  return (
    <PaySheet
      open
      title="Cobrar"
      onOpenChange={() => {}}
      totalCents={5000}
      caixaOpen
      busy={false}
      onSubmit={() => {}}
      {...props}
    />
  );
}

test('PaySheet takes a custom method on its own', async () => {
  const paid: PdvPaymentIn[][] = [];
  await render(sheet({ customMethods: OWN, onSubmit: (p) => paid.push(p) }), newClient());
  click('Vale local');
  click('confirmar');
  expect(paid).toEqual([[{ method: VALE.id, amountCents: 5000 }]]);
});

test('PaySheet splits between cash and a custom method', async () => {
  const paid: PdvPaymentIn[][] = [];
  await render(sheet({ customMethods: OWN, onSubmit: (p) => paid.push(p) }), newClient());
  click('dividir em formas');
  click('Dinheiro');
  type(document.querySelector('ul[aria-label="pagamentos"] textarea')!, '20,00');
  click('Mumbuca');
  expect(document.querySelector('[aria-label="tirar Mumbuca"]')).not.toBeNull();
  click('confirmar');
  expect(paid).toEqual([
    [
      { method: 'cash', amountCents: 2000 },
      { method: MUMBUCA.id, amountCents: 3000 },
    ],
  ]);
});

test('PaySheet charges a custom method at the door', async () => {
  const later: unknown[] = [];
  await render(
    sheet({ customMethods: OWN, caixaOpen: false, later: { onSubmit: (p) => later.push(p) } }),
    newClient(),
  );
  click('Cobrar na entrega');
  // the pay-now picker stays mounted but hidden: the door's comes first
  click('Mumbuca');
  click('enviar o pedido');
  expect(later).toEqual([{ method: MUMBUCA.id }]);
});

test('PaySheet falls back to what the app already loaded, without fetching', async () => {
  const state = spyOn(api.pdv, 'state');
  const store = spyOn(api, 'store');
  try {
    const client = newClient();
    client.setQueryData(qk.store, { customPaymentMethods: [VALE] });
    await render(sheet(), client);
    expect(buttons().some((b) => b.textContent === 'Vale local')).toBe(true);
    expect(state).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
  } finally {
    state.mockRestore();
    store.mockRestore();
  }
});

const zero = (cents: number | null = 0) =>
  Object.fromEntries(PDV_METHODS.map((m) => [m, { count: 0, cents }]));
const zeros = Object.fromEntries(PDV_METHODS.map((m) => [m, 0]));

/** An open caixa with a sale in Mumbuca and one in a method deleted since. */
function openCaixa(blind: boolean): CaixaDetail {
  return {
    id: 'cx-1',
    openedAt: '2027-01-02T12:00:00Z',
    openedBy: 'Ana',
    openingCents: 1000,
    movements: [],
    byMethod: {
      ...zero(blind ? null : 0),
      [MUMBUCA.id]: { count: 1, cents: blind ? null : 3000 },
      [VALE.id]: { count: 0, cents: blind ? null : 0 },
      custom_gone: { count: 1, cents: blind ? null : 700 },
    },
    expected: blind ? null : { ...zeros, cash: 1000, [MUMBUCA.id]: 3000, custom_gone: 700 },
    methodLabels: { [MUMBUCA.id]: 'Mumbuca', [VALE.id]: 'Vale local', custom_gone: 'Vale antigo' },
    salesCount: 2,
    changeCents: 0,
    serviceCents: 0,
  } as unknown as CaixaDetail;
}
function caixaClient(caixa: CaixaDetail) {
  const client = newClient();
  client.setQueryData(qk.pdv.caixa, { caixa });
  client.setQueryData(qk.pdv.state, {
    caixa,
    customMethods: OWN,
    tables: [],
    tabs: [],
    serviceBps: 0,
  } as unknown as PdvState);
  client.setQueryData(qk.pdv.history, { sessions: [] });
  return client;
}

test('the open caixa lists custom methods and counts the used ones at closing', async () => {
  const caixa = openCaixa(true);
  const report = { ...caixa, id: 'cx-1' } as unknown as Report;
  const close = spyOn(api.pdv, 'closeCaixa').mockResolvedValue({ report });
  const caixaGet = spyOn(api.pdv, 'caixa').mockResolvedValue({ caixa: null });
  const stateGet = spyOn(api.pdv, 'state').mockRejectedValue(new Error('offline'));
  const historyGet = spyOn(api.pdv, 'history').mockResolvedValue({ sessions: [] });
  // happy-dom has no Web Animations: the hold ends as soon as it starts
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  const { animate, getAnimations } = proto;
  const matrix = globalThis.DOMMatrixReadOnly;
  const held: { onfinish: (() => void) | null; cancel: () => void }[] = [];
  proto.getAnimations = () => [];
  proto.animate = () => {
    const a = { onfinish: null, cancel: () => {} };
    held.push(a);
    return a;
  };
  globalThis.DOMMatrixReadOnly = class {
    a = 0;
  } as unknown as typeof DOMMatrixReadOnly;
  try {
    await render(<Caixa />, caixaClient(caixa), { path: '/pdv/caixa', role: 'attendant' });
    const cards = Array.from(box.querySelectorAll('[aria-labelledby="formas-t"] li')).map(
      (li) => li.querySelector('p')!.textContent,
    );
    expect(cards).toEqual([
      'Dinheiro',
      'Pix',
      'Crédito',
      'Débito',
      'Vale-refeição',
      'Mumbuca',
      'Vale local',
      'Vale antigo',
    ]);
    click('fechar caixa');
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(Array.from(dialog.querySelectorAll('label')).map((l) => l.textContent)).toEqual([
      'Dinheiro',
      'Mumbuca',
      'Vale antigo',
      'Observação(opcional)',
    ]);
    expect(dialog.textContent).toContain('O total recebido nessa forma durante este caixa.');
    const inputs = Array.from(dialog.querySelectorAll('textarea'));
    ['10,00', '30,00', '7,00'].forEach((v, i) => type(inputs[i]!, v));
    const hold = buttons().find((b) => b.textContent?.includes('segure para fechar o caixa'))!;
    act(
      () => void hold.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );
    await act(async () => held.at(-1)!.onfinish?.());
    expect(close).toHaveBeenCalledWith({
      counted: { ...zeros, cash: 1000, [MUMBUCA.id]: 3000, [VALE.id]: 0, custom_gone: 700 },
    } as never);
  } finally {
    proto.animate = animate;
    proto.getAnimations = getAnimations;
    globalThis.DOMMatrixReadOnly = matrix;
    for (const s of [close, caixaGet, stateGet, historyGet]) s.mockRestore();
  }
});

test('the closing report names a deleted method and adds it to the total', async () => {
  const report = {
    ...openCaixa(false),
    closedAt: '2027-01-02T22:00:00Z',
    closedBy: 'Ana',
    counted: { ...zeros, cash: 1000, [MUMBUCA.id]: 2500, custom_gone: 700 },
    differences: { ...zeros, [MUMBUCA.id]: -500 },
    notes: null,
  } as unknown as Report;
  const client = newClient();
  client.setQueryData(qk.pdv.session('cx-1'), { report });
  await render(
    <Routes>
      <Route path="/pdv/caixa/:id" element={<CaixaReport />} />
    </Routes>,
    client,
    { path: '/pdv/caixa/cx-1' },
  );
  const rows = Array.from(box.querySelectorAll('tbody tr')).map((r) => r.textContent);
  expect(rows).toHaveLength(8);
  expect(rows.find((r) => r?.startsWith('Mumbuca'))).toContain('faltou');
  expect(rows.at(-1)).toContain('Vale antigo');
  expect(box.textContent).toMatch(/No totalfaltou R\$\s5,00/);
});

const order = (payment: Partial<Order['payment']>): Order =>
  ({
    id: 'ord-1',
    number: 42,
    state: 'confirmed',
    totalCents: 5000,
    delivery: { mode: 'pickup' },
    payment: { provider: 'pdv', status: 'paid', online: false, ...payment },
    items: [],
  }) as unknown as Order;
async function section(o: Order) {
  const client = newClient();
  client.setQueryData(qk.store, { status: { changesAt: null }, customPaymentMethods: OWN });
  await render(
    <PaymentSection order={o} payments={[]} pdvPaymentHeld canRefund={false} onRefund={() => {}} />,
    client,
  );
}

test('the order shows custom names in a split, and the name a payment kept', async () => {
  await section(
    order({
      method: 'mixed',
      pdv: [
        { method: 'cash', cents: 2000 },
        { method: VALE.id, cents: 1000 },
        { method: 'custom_gone', cents: 2000, label: 'Vale antigo' },
      ],
    }),
  );
  expect(box.textContent).toMatch(
    /Dinheiro R\$\s20,00 \+ Vale local R\$\s10,00 \+ Vale antigo R\$\s20,00/,
  );
  await section(order({ method: 'custom_gone', label: 'Vale antigo' }));
  expect(box.textContent).toContain('Vale antigo no caixa');
  await section(order({ method: MUMBUCA.id, label: 'Mumbuca', status: 'pending' }));
  expect(box.textContent).toContain('Mumbuca na retirada');
});

test('a PDV order moves to a custom method and back', async () => {
  const change = spyOn(api, 'changePayment').mockImplementation(async (_, p) => ({
    order: order({ method: p.method as Order['payment']['method'] }),
  }));
  try {
    await section(order({ method: 'cash' }));
    click('trocar forma');
    click('Mumbuca');
    click('salvar');
    await act(async () => {});
    expect(change).toHaveBeenLastCalledWith('ord-1', { method: MUMBUCA.id });

    await section(order({ method: VALE.id, label: 'Vale local' }));
    click('trocar forma');
    expect(document.querySelector('[aria-pressed="true"]')?.textContent).toBe('Vale local');
    expect(buttons().find((b) => b.textContent === 'salvar')!.disabled).toBe(true);
    click('Débito');
    click('salvar');
    await act(async () => {});
    expect(change).toHaveBeenLastCalledWith('ord-1', { method: 'debit' });
  } finally {
    change.mockRestore();
  }
});

test('a new own method refreshes the store and the PDV', async () => {
  const data = { customBounds: { labelMax: 40, instructionsMax: 120 } } as unknown as Payments;
  const add = spyOn(api, 'addOwnMethod').mockResolvedValue({ ...data, id: MUMBUCA.id });
  try {
    const client = newClient();
    client.setQueryData(qk.store, {});
    client.setQueryData(qk.pdv.state, {});
    await render(<OwnMethodSheet open onOpenChange={() => {}} method={null} data={data} />, client);
    type(document.querySelector('#own-method-label')!, 'Mumbuca');
    click('adicionar');
    await act(async () => {});
    expect(add).toHaveBeenCalledWith({ label: 'Mumbuca', instructions: null });
    expect(client.getQueryState(qk.store)?.isInvalidated).toBe(true);
    expect(client.getQueryState(qk.pdv.state)?.isInvalidated).toBe(true);
  } finally {
    add.mockRestore();
  }
});
