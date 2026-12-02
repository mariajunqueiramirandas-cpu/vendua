/// <reference types="bun" />
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, jest, spyOn, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { PaySheet } from '../src/features/pdv/PaySheet.tsx';
import { useTicket, type PickedLine, type Ticket } from '../src/features/pdv/data.ts';
import { api, type Order, type PdvPaymentIn, type Session } from '../src/lib/api.ts';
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

function paySheet(totalCents: number, onSubmit: (p: PdvPaymentIn[]) => void, caixaOpen = true) {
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
