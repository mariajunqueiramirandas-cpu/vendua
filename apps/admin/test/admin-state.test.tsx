/// <reference types="bun" />
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, jest, spyOn, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { PaymentSection } from '../src/features/orders/PaymentSection.tsx';
import { PaySheet } from '../src/features/pdv/PaySheet.tsx';
import { useTicket, type PickedLine, type Ticket } from '../src/features/pdv/data.ts';
import {
  api,
  type Order,
  type PdvMethod,
  type PdvPaymentIn,
  type Session,
} from '../src/lib/api.ts';
import { qk } from '../src/lib/query.ts';
import {
  resetLive,
  setOrderSound,
  useLiveState,
  useLiveStream,
  useVisibleOrderAlerts,
} from '../src/lib/live.ts';
import { SessionCtx } from '../src/lib/session.ts';
import * as sound from '../src/lib/sound.ts';
import { platform } from '../src/platform/index.ts';

let root: Root | undefined;
let box: HTMLDivElement;
async function render(child: ReactNode) {
  if (!root) {
    box = document.createElement('div');
    document.body.append(box);
    root = createRoot(box);
  }
  await act(async () => root?.render(child));
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  box?.remove();
  localStorage.clear();
  resetLive();
});

const line = (name: string): PickedLine => ({
  key: name,
  productId: name,
  name,
  qty: 1,
  modifiers: [],
  combo: [],
  note: '',
});

test('a ticket storage key change loads its own draft and ignores old callbacks', async () => {
  localStorage.setItem('counter-a', JSON.stringify([line('A')]));
  localStorage.setItem('table-b', JSON.stringify([line('B')]));
  let ticket!: Ticket;
  function Probe({ storage }: { storage: string }) {
    ticket = useTicket(storage);
    return <div>{ticket.lines.map((l) => l.name).join(',')}</div>;
  }
  await render(<Probe storage="counter-a" />);
  expect(box.textContent).toBe('A');
  const clearA = ticket.clear;
  await render(<Probe storage="table-b" />);
  act(clearA);
  expect(box.textContent).toBe('B');
  expect(JSON.parse(localStorage.getItem('table-b')!)).toEqual([line('B')]);
  await render(<Probe storage="empty" />);
  expect(box.textContent).toBe('');
  expect(localStorage.getItem('empty')).toBeNull();
  expect(JSON.parse(localStorage.getItem('counter-a')!)).toEqual([line('A')]);
});

test('resetLive clears order alerts and disconnects the live stream', async () => {
  let stream!: Parameters<typeof platform.stream>[1];
  let disconnects = 0;
  const connect = spyOn(platform, 'stream').mockImplementation((_, handlers) => {
    stream = handlers;
    return () => {
      disconnects++;
    };
  });
  const order = spyOn(api, 'order').mockRejectedValue(new Error('offline'));
  function Probe() {
    useLiveStream(true);
    const { streaming, unseen, presence } = useLiveState();
    return <div>{JSON.stringify({ streaming, unseen, presence })}</div>;
  }
  try {
    await render(<Probe />);
    await act(async () => {
      stream.event('hello', '{}');
      stream.event('presence', '{"viewers":2,"carts":1}');
      stream.event('change', '{"topic":"order.placed","id":"example"}');
    });
    expect(box.textContent).toContain('"unseen":["example"]');
    act(resetLive);
    expect(JSON.parse(box.textContent!)).toEqual({ streaming: false, unseen: [], presence: null });
    expect(disconnects).toBe(1);
    act(() => stream.event('hello', '{}'));
    expect(JSON.parse(box.textContent!).streaming).toBe(false);
  } finally {
    connect.mockRestore();
    order.mockRestore();
  }
});

test('an open Pedidos board rings until acceptance or the configured number of plays', async () => {
  let stream!: Parameters<typeof platform.stream>[1];
  const connect = spyOn(platform, 'stream').mockImplementation((_, handlers) => {
    stream = handlers;
    return () => {};
  });
  const cancelChime = jest.fn();
  const chime = spyOn(sound, 'chimeNewOrder').mockReturnValue(cancelChime);
  const order = spyOn(api, 'order').mockImplementation(async (id) => ({
    order: { id, state: 'placed', number: 1, totalCents: 1000 } as Order,
    customer: null,
  }));
  const status = spyOn(api, 'orderAlert').mockResolvedValue({
    pending: false,
    awaitingAcceptance: false,
  });
  const notices = spyOn(platform, 'ordersSeen').mockImplementation(() => {});
  function Board({ ids }: { ids: string[] }) {
    useLiveStream(true);
    useVisibleOrderAlerts(ids, false);
    return null;
  }
  const change = (topic: string, id: string) =>
    act(async () => stream.event('change', JSON.stringify({ topic, id })));
  const tick = (ms: number) => act(async () => jest.advanceTimersByTime(ms));

  jest.useFakeTimers();
  setOrderSound('beep', 3, 2);
  try {
    await render(<Board ids={[]} />);
    await act(async () => stream.event('hello', '{}'));
    await change('order.placed', 'accepted');
    await render(<Board ids={['accepted']} />);
    expect(notices).toHaveBeenCalledWith(['accepted']);
    expect(chime.mock.calls).toEqual([['beep', 3]]);
    expect(cancelChime).not.toHaveBeenCalled();
    await change('order.changed', 'accepted');
    expect(status).toHaveBeenCalledWith('accepted');
    expect(cancelChime).toHaveBeenCalledTimes(1);
    await tick(20_000);
    expect(chime).toHaveBeenCalledTimes(1);

    await change('order.placed', 'waiting');
    await render(<Board ids={['waiting']} />);
    // Reading elsewhere clears the system notification while the order still needs acceptance.
    await change('order.alert_seen', 'waiting');
    status.mockResolvedValueOnce({ pending: false, awaitingAcceptance: true });
    await act(async () => stream.event('hello', '{}'));
    expect(status).toHaveBeenLastCalledWith('waiting');
    await tick(20_000);
    expect(chime.mock.calls).toEqual([
      ['beep', 3],
      ['beep', 3],
      ['beep', 3],
    ]);
    await tick(120_000);
    await change('order.placed', 'waiting');
    expect(chime).toHaveBeenCalledTimes(3);
  } finally {
    act(resetLive);
    setOrderSound('marimba', sound.DEFAULT_ORDER_SOUND_BEEPS, sound.DEFAULT_ORDER_SOUND_PLAYS);
    jest.useRealTimers();
    connect.mockRestore();
    chime.mockRestore();
    order.mockRestore();
    status.mockRestore();
    notices.mockRestore();
  }
});

function paySheet(
  totalCents: number,
  onSubmit: (p: PdvPaymentIn[]) => void,
  caixaOpen = true,
  later?: {
    onSubmit: (p: { method: PdvMethod; changeForCents?: number }) => void;
    label?: string;
    question?: string;
    hint?: string;
    submitLabel?: string;
    scheduled?: boolean;
  },
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(qk.pdvPix(totalCents), { copyPaste: null });
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <SessionCtx.Provider value={{ user: { role: 'manager' } } as Session}>
          <PaySheet
            open
            title="Receber"
            onOpenChange={() => {}}
            totalCents={totalCents}
            caixaOpen={caixaOpen}
            busy={false}
            onSubmit={onSubmit}
            {...(later ? { later } : {})}
          />
        </SessionCtx.Provider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function click(text: string) {
  const hit = Array.from(document.querySelectorAll('button')).find((btn) =>
    btn.textContent?.trim().includes(text),
  );
  expect(hit).toBeDefined();
  act(() => hit!.click());
}

test('the PDV submits a courtesy sale with an empty payment list', async () => {
  const values: PdvPaymentIn[][] = [];
  await render(paySheet(0, (p) => values.push(p), false));
  click('confirmar cortesia');
  expect(values).toEqual([[]]);
});

test('turning off split keeps one payment for the full amount', async () => {
  const values: PdvPaymentIn[][] = [];
  await render(paySheet(2000, (p) => values.push(p)));
  click('Pix');
  click('dividir em formas');
  click('Dinheiro');
  click('uma forma só');
  click('confirmar');
  expect(values).toEqual([[{ method: 'pix', amountCents: 2000 }]]);
});

test('scheduled PaySheet supports payLater with custom pickup copy even when caixa is closed', async () => {
  const laterValues: { method: PdvMethod; changeForCents?: number }[] = [];
  await render(
    paySheet(2000, () => {}, false, {
      onSubmit: (p) => laterValues.push(p),
      label: 'Cobrar na retirada',
      question: 'Como vai pagar na retirada?',
      hint: 'Agendado para retirada sem pagamento agora.',
      submitLabel: 'agendar e cobrar na retirada',
      scheduled: true,
    }),
  );
  click('Cobrar na retirada');
  expect(document.body.textContent).toContain('Como vai pagar na retirada?');
  expect(document.body.textContent).toContain('Agendado para retirada sem pagamento agora.');
  click('Pix');
  click('agendar e cobrar na retirada');
  expect(laterValues).toEqual([{ method: 'pix' }]);
});

function makeOrder(patch: Partial<Order> = {}): Order {
  return {
    id: 'ord-1',
    number: 42,
    state: 'confirmed',
    totalCents: 2500,
    subtotalCents: 2500,
    deliveryFeeCents: 0,
    discountCents: 0,
    paymentAdjustmentCents: 0,
    placedAt: '2026-12-29T12:00:00Z',
    customer: { name: 'Joana', phone: '21999990000' },
    delivery: { mode: 'pickup', address: null, neighborhood: null, feeCents: 0 },
    payment: { provider: 'sandbox', method: 'cash', status: 'pending', online: false },
    items: [],
    timeline: [],
    notes: null,
    version: 1,
    ...patch,
  } as Order;
}

function wrapPaymentSection(
  order: Order,
  opts: { pdvPaymentHeld?: boolean; pdvPaymentLocked?: boolean } = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(qk.store, { status: { changesAt: null }, customPaymentMethods: [] });
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <SessionCtx.Provider
          value={
            {
              user: { role: 'manager' },
              plan: { features: { pdv: true } },
            } as unknown as Session
          }
        >
          <PaymentSection
            order={order}
            payments={[]}
            pdvPaymentHeld={opts.pdvPaymentHeld}
            pdvPaymentLocked={opts.pdvPaymentLocked}
            canRefund={false}
            onRefund={() => {}}
          />
        </SessionCtx.Provider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

test('PaymentSection handles unpaid PDV payLater, offline unmark, method change with toggle, and locked caixa', async () => {
  const markSpy = spyOn(api, 'markPaid').mockImplementation(async (id, status) => ({
    order: makeOrder({
      id,
      payment: { provider: 'sandbox', method: 'credit', status, online: false },
    }),
  }));
  const changeSpy = spyOn(api, 'changePayment').mockImplementation(async (id, p) => ({
    order: makeOrder({
      id,
      payment: {
        provider: 'sandbox',
        method: p.method as Order['payment']['method'],
        status: p.status ?? 'pending',
        online: false,
      },
    }),
  }));
  try {
    // 1. Unpaid PDV payLater shows marcar pago + trocar forma
    const pdvPending = makeOrder({
      payment: { provider: 'pdv', method: 'credit', status: 'pending', online: false },
    });
    await render(wrapPaymentSection(pdvPending));
    expect(box.textContent).toContain('Crédito na retirada');
    expect(box.textContent).toContain('trocar forma');
    click('marcar pago');
    await act(async () => {});
    expect(markSpy).toHaveBeenCalledWith('ord-1', 'paid', undefined);

    // 2. Paid offline order shows desmarcar pago + trocar forma
    const offlinePaid = makeOrder({
      payment: { provider: 'sandbox', method: 'pix', status: 'paid', online: false },
    });
    await render(wrapPaymentSection(offlinePaid));
    expect(box.textContent).toContain('desmarcar pago');
    expect(box.textContent).toContain('trocar forma');
    click('desmarcar pago');
    await act(async () => {});
    expect(markSpy).toHaveBeenCalledWith('ord-1', 'pending', undefined);

    // 3. Unpaid order: ChangePaymentSheet without toggle and with toggle
    const unpaid = makeOrder({
      payment: { provider: 'sandbox', method: 'cash', status: 'pending', online: false },
    });
    await render(wrapPaymentSection(unpaid));
    click('trocar forma');
    click('Pix');
    click('salvar');
    await act(async () => {});
    expect(changeSpy).toHaveBeenLastCalledWith('ord-1', { method: 'pix' });

    await render(wrapPaymentSection(unpaid));
    click('trocar forma');
    click('Pix');
    const toggle = document.querySelector('input[role="switch"]') as HTMLInputElement;
    expect(toggle).not.toBeNull();
    act(() => toggle.click());
    click('salvar e marcar pago');
    await act(async () => {});
    expect(changeSpy).toHaveBeenLastCalledWith('ord-1', { method: 'pix', status: 'paid' });

    // 4. Paid PDV order whose caixa closed hides trocar forma and explains why
    const locked = makeOrder({
      payment: { provider: 'pdv', method: 'cash', status: 'paid', online: false },
    });
    await render(wrapPaymentSection(locked, { pdvPaymentHeld: true, pdvPaymentLocked: true }));
    expect(box.textContent).not.toContain('trocar forma');
    expect(box.textContent).toContain('O caixa desse pagamento já fechou.');
  } finally {
    markSpy.mockRestore();
    changeSpy.mockRestore();
  }
});
