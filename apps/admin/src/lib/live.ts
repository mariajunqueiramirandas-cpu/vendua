import { useEffect, useSyncExternalStore } from 'react';
import { queryClient, qk } from './query.ts';
import {
  chimeNewOrder,
  chimePaid,
  DEFAULT_ORDER_SOUND_BEEPS,
  DEFAULT_ORDER_SOUND_PLAYS,
  type OrderSoundStyle,
} from './sound.ts';
import { haptic } from './haptics.ts';
import { platform } from '../platform/index.ts';
import type { Board, Order } from './api.ts';
import { money } from './format.ts';

// One stream per signed-in tab (Core: GET /admin/v1/events, read by platform.stream). Each change
// invalidates what shows it; a new order also rings: chime + double vibration +
// a live-region announcement, with a bounded number of repeats while it awaits acceptance.

type Topic =
  | 'order.placed'
  | 'order.changed'
  | 'order.alert_seen'
  | 'catalog'
  | 'store'
  | 'marketing'
  | 'team'
  | 'appearance'
  | 'surfaces'
  | 'payment.received'
  | 'billing'
  | 'alerts'
  | 'import'
  | 'whatsapp'
  | 'printers'
  | 'kitchen'
  | 'vendedor'
  | 'vendedor.waiting'
  | 'vendedor.ask'
  | 'vendedor.exhausted'
  | 'copilot'
  | 'pdv';

const TOPIC_KEYS: Record<Topic, readonly (readonly unknown[])[]> = {
  // an order from a table's QR lands on its comanda (ADR 0036): Mesas and the comanda follow it
  'order.placed': [['orders'], qk.home, ['customers'], ['catalog'], qk.activity, ['pdv']],
  'order.changed': [
    ['orders'],
    qk.home,
    qk.payments,
    ['customers'],
    ['reports'],
    qk.activity,
    ['pdv'],
  ],
  'order.alert_seen': [],
  catalog: [['catalog'], qk.home, qk.share, qk.activity],
  store: [qk.store, qk.home, qk.payments, qk.activity, qk.session],
  marketing: [qk.marketing, qk.home, qk.activity],
  // the session carries Perfil's "Duá pelo WhatsApp", which the owner's switch in Equipe gates
  team: [qk.team, qk.activity, qk.session],
  appearance: [qk.appearance, qk.activity],
  // storefront operations changed elsewhere (prep time, demand) show in Loja too
  surfaces: [qk.store],
  'payment.received': [['orders'], qk.home, ['payments'], ['reports'], qk.activity],
  // a payment can open a plan's features: the session carries what is open
  billing: [qk.account, qk.payments, qk.home, qk.store, qk.session],
  alerts: [qk.alerts, qk.home],
  import: [qk.imports],
  whatsapp: [qk.whatsapp],
  printers: [['printers']],
  kitchen: [qk.kitchen],
  // the session carries the Vendedor's tab and its "precisa de você" badge
  // a conversation counted moves Conta's usage meter too
  vendedor: [['vendedor'], qk.session, qk.account],
  'vendedor.waiting': [['vendedor'], qk.session],
  // a new contact Duá won't answer until the owner says who it is ("para decidir")
  'vendedor.ask': [['vendedor']],
  'vendedor.exhausted': [['vendedor'], qk.account],
  // Duá Copilot's reply (or a card decided on another device) for this person
  copilot: [qk.copilot],
  // a comanda or the caixa moved; its rounds and receipts are orders too
  pdv: [['pdv'], ['orders'], qk.home],
};

// ── connection + alert state (a tiny external store) ───────────────────────
interface LiveState {
  online: boolean;
  streaming: boolean;
  unseen: string[];
  /** who's in the storefront right now — null until the stream says (or while it's down) */
  presence: { viewers: number; carts: number } | null;
}
let state: LiveState = {
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  streaming: false,
  unseen: [],
  presence: null,
};
const subs = new Set<() => void>();
const set = (patch: Partial<LiveState>) => {
  state = { ...state, ...patch };
  subs.forEach((s) => s());
};
/**
 * How often a screen should poll: the stream pushes every change while it's up, so polling
 * is only the fallback for when it's down (or a long safety net where missing one costs).
 */
export function usePollWhenOffline(ms: number, whileStreaming: number | false = false) {
  const streaming = useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    () => state.streaming,
  );
  return streaming ? whileStreaming : ms;
}

/** ms until an ISO instant (+2 s so the server's clock has passed it), capped for timers. */
export function untilChange(iso: string | null | undefined): number | false {
  if (!iso) return false;
  const ms = Date.parse(iso) - Date.now() + 2000;
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 5000), 6 * 60 * 60_000) : false;
}

const pausedCount = () =>
  queryClient
    .getMutationCache()
    .getAll()
    .filter((m) => m.state.isPaused).length;

/** Writes waiting for the connection: what the offline banner counts. */
export function usePendingWrites(): number {
  return useSyncExternalStore(
    (fn) => queryClient.getMutationCache().subscribe(() => fn()),
    pausedCount,
  );
}

export function useLiveState(): LiveState {
  return useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    () => state,
  );
}

let soundOn = true;
let orderSound = {
  style: 'marimba' as OrderSoundStyle,
  beeps: DEFAULT_ORDER_SOUND_BEEPS,
  plays: DEFAULT_ORDER_SOUND_PLAYS,
};
export function setSoundOn(v: boolean) {
  soundOn = v;
  if (!v) stopChime();
}

export function setOrderSound(style: OrderSoundStyle, beeps: number, plays: number) {
  orderSound = { style, beeps, plays };
  scheduleRepeat();
}

let announce: (text: string) => void = () => {};
export function setAnnouncer(fn: (text: string) => void) {
  announce = fn;
}

const orderRepeats = new Map<string, { played: number; at: number }>();
const recentOrders = new Set<string>();
const acknowledging = new Set<string>();
let repeat: ReturnType<typeof setTimeout> | undefined;
let ringing = new Set<string>();
let cancelChime: (() => void) | undefined;

function stopChime() {
  cancelChime?.();
  cancelChime = undefined;
  ringing.clear();
}

function playOrders(ids: string[]) {
  if (!soundOn) return;
  stopChime();
  ringing = new Set(ids);
  cancelChime = chimeNewOrder(orderSound.style, orderSound.beeps);
}

function scheduleRepeat() {
  clearTimeout(repeat);
  for (const [id, r] of orderRepeats) if (r.played >= orderSound.plays) orderRepeats.delete(id);
  if (!orderRepeats.size) return;
  const at = Math.min(...Array.from(orderRepeats.values(), (r) => r.at));
  repeat = setTimeout(
    () => {
      const now = Date.now();
      const due: string[] = [];
      for (const [id, r] of orderRepeats) {
        if (r.at > now) continue;
        due.push(id);
        r.played++;
        r.at = now + Math.min(120_000, 20_000 * 2 ** (r.played - 1));
      }
      if (due.length) playOrders(due);
      scheduleRepeat();
    },
    Math.max(0, at - Date.now()),
  );
}

export function stopOrderSound(id: string) {
  const hadRepeat = orderRepeats.delete(id);
  const wasRinging = ringing.delete(id);
  if (!hadRepeat && !wasRinging) return;
  if (!ringing.size) stopChime();
  scheduleRepeat();
}

function clearOrderNotices(ids: readonly string[]) {
  const unseen = state.unseen.filter((id) => !ids.includes(id));
  if (unseen.length !== state.unseen.length) set({ unseen });
  platform.ordersSeen(ids);
}

/** Acknowledges notification delivery for the team. The panel sound follows the order state. */
export function markOrdersSeen(ids: readonly string[]) {
  const batch = [...new Set(ids)].filter((id) => !acknowledging.has(id));
  if (!batch.length) return;
  clearOrderNotices(batch);
  const generation = liveGeneration;
  for (let i = 0; i < batch.length; i += 50) {
    const orders = batch.slice(i, i + 50);
    orders.forEach((id) => acknowledging.add(id));
    void import('./api.ts')
      .then(({ api }) => api.seeOrderAlerts(orders))
      .catch(() => undefined)
      .finally(() => {
        if (generation === liveGeneration) orders.forEach((id) => acknowledging.delete(id));
      });
  }
}

export function useVisibleOrderAlerts(ids: readonly string[], acknowledge: boolean) {
  const key = ids.join(',');
  useEffect(() => {
    if (!key) return;
    const orderIds = key.split(',');
    const seen = () => {
      if (document.visibilityState === 'visible') {
        if (acknowledge) markOrdersSeen(orderIds);
        else clearOrderNotices(orderIds);
      }
    };
    seen();
    document.addEventListener('visibilitychange', seen);
    window.addEventListener('online', seen);
    return () => {
      document.removeEventListener('visibilitychange', seen);
      window.removeEventListener('online', seen);
    };
  }, [key, acknowledge]);
}

function recheckOrderAlerts(ids = [...new Set([...orderRepeats.keys(), ...ringing])]) {
  const tracked = ids.filter((id) => orderRepeats.has(id) || ringing.has(id));
  if (!tracked.length) return;
  const generation = liveGeneration;
  void import('./api.ts').then(({ api }) => {
    if (generation !== liveGeneration) return;
    for (const id of tracked)
      void api
        .orderAlert(id)
        .then(async ({ pending, awaitingAcceptance }) => {
          // Older Core versions report only whether the notification was seen.
          const handled =
            awaitingAcceptance === false ||
            (awaitingAcceptance === undefined &&
              !pending &&
              (await api.order(id)).order.state !== 'placed');
          if (generation !== liveGeneration) return;
          if (!pending && state.unseen.includes(id)) clearOrderNotices([id]);
          if (handled) stopOrderSound(id);
        })
        .catch(() => undefined);
  });
}

async function onPlaced(orderId: string) {
  if (recentOrders.has(orderId) || orderRepeats.has(orderId) || ringing.has(orderId)) return;
  recentOrders.add(orderId);
  if (recentOrders.size > 200) recentOrders.delete(recentOrders.values().next().value!);
  const generation = liveGeneration;
  set({ unseen: [...state.unseen, orderId] });
  playOrders([orderId]);
  haptic.newOrder();
  orderRepeats.set(orderId, { played: 1, at: Date.now() + 20_000 });
  scheduleRepeat();
  try {
    const { api } = await import('./api.ts');
    const { order } = await api.order(orderId);
    if (generation !== liveGeneration) return;
    if (order.state !== 'placed') stopOrderSound(orderId);
    announce(`Pedido ${order.number} chegou, ${money(order.totalCents)}`);
    window.dispatchEvent(new CustomEvent('vendua:new-order', { detail: order }));
  } catch {
    if (generation === liveGeneration) announce('Pedido novo chegou');
  }
}

// A shopper waiting for the store in a Vendedor conversation: the one Vendedor event that may
// make sound (law 13). Once per handoff; Core emits it when a thread starts waiting.
const rung = new Map<string, number>();
async function onShopperWaiting(threadId: string) {
  const generation = liveGeneration;
  const last = rung.get(threadId) ?? 0;
  if (Date.now() - last < 60_000) return;
  rung.set(threadId, Date.now());
  // already looking at that conversation: the floor on screen says it, no need to ring
  const loc = window.location;
  const here =
    document.visibilityState === 'visible' &&
    (loc.pathname.endsWith(`/vendedor/conversas/${threadId}`) ||
      // the desktop inbox keeps the open conversation in ?c=
      (loc.pathname.endsWith('/vendedor/conversas') &&
        new URLSearchParams(loc.search).get('c') === threadId));
  if (!here) {
    if (soundOn) chimeNewOrder(orderSound.style, 1);
    haptic.newOrder();
  }
  try {
    const { api } = await import('./api.ts');
    const { thread } = await api.vendedor.thread(threadId);
    if (generation !== liveGeneration || !thread.waitingSince) return;
    announce(
      thread.reason
        ? `${thread.name} precisa de você, ${thread.reason}`
        : `${thread.name} precisa de você`,
    );
    window.dispatchEvent(new CustomEvent('vendua:shopper-waiting', { detail: thread }));
  } catch {
    if (generation === liveGeneration) announce('Um cliente precisa de você');
  }
}

// A burst of events (a drag across lanes, a bulk edit) becomes one refetch per key, not one each.
const INVALIDATE_MS = 150;
let dirty = new Map<string, readonly unknown[]>();
let everything = false;
let paidWatch = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

let liveGeneration = 0;
let disconnect: (() => void) | undefined;

export function resetLive() {
  liveGeneration++;
  disconnect?.();
  disconnect = undefined;
  clearTimeout(repeat);
  stopChime();
  orderRepeats.clear();
  recentOrders.clear();
  acknowledging.clear();
  if (flushTimer) clearTimeout(flushTimer);
  repeat = undefined;
  flushTimer = null;
  dirty.clear();
  paidWatch.clear();
  rung.clear();
  everything = false;
  set({ streaming: false, unseen: [], presence: null });
}

function queueInvalidate(keys: readonly (readonly unknown[])[] | 'all') {
  if (keys === 'all') everything = true;
  else for (const k of keys) dirty.set(JSON.stringify(k), k);
  flushTimer ??= setTimeout(() => void flush(), INVALIDATE_MS);
}

async function flush() {
  const generation = liveGeneration;
  flushTimer = null;
  const keys = [...dirty.values()];
  const all = everything;
  const watch = paidWatch;
  dirty = new Map();
  everything = false;
  paidWatch = new Set();
  await Promise.all(
    all
      ? [queryClient.invalidateQueries()]
      : keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
  ).catch(() => undefined);
  if (generation === liveGeneration) for (const id of watch) void chimeIfPaid(id);
}

const isPaid = (id: string) =>
  queryClient.getQueryData<{ order: Order }>(qk.order(id))?.order.payment.status === 'paid' ||
  queryClient.getQueryData<Board>(qk.board)?.orders.find((o) => o.id === id)?.payment.status ===
    'paid';
const knows = (id: string) =>
  !!queryClient.getQueryData(qk.order(id)) ||
  !!queryClient.getQueryData<Board>(qk.board)?.orders.some((o) => o.id === id);

/** An order this device knew as unpaid changed: ring if it's paid now (Pix landed). */
async function chimeIfPaid(id: string) {
  const generation = liveGeneration;
  try {
    // a fresh copy from the flush's own refetch counts; only an inactive one goes to the network
    const after = await queryClient.fetchQuery({
      queryKey: qk.order(id),
      queryFn: async () => (await import('./api.ts')).api.order(id),
      staleTime: 5_000,
    });
    if (generation === liveGeneration && after.order.payment.status === 'paid' && soundOn)
      chimePaid();
  } catch {
    /* the board still shows it */
  }
}

// Core pings every 20 s; a phone that hopped networks can hold a dead socket for minutes
// without the browser noticing, so silence past this means reconnect.
const SILENT_MS = 50_000;

export function useLiveStream(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let stop: (() => void) | null = null;
    let closed = false;
    let retry: ReturnType<typeof setTimeout>;
    let hellos = 0;
    let failures = 0;
    let lastSeen = Date.now();
    // armed by the first ping, so a Core without pings never trips it
    let pinged = false;
    const seen = () => void (lastSeen = Date.now());
    const handle = (name: string, data: string) => {
      if (closed) return;
      seen();
      if (name === 'hello') {
        failures = 0;
        // events sent while we were away (a reconnect, Core's stream lifetime) are gone: catch
        // up, and a Core that went away may have been a deploy: look for the new app version
        if (hellos++ > 0) {
          queueInvalidate('all');
          recheckOrderAlerts();
          platform.updates.check();
        }
        set({ streaming: true });
      } else if (name === 'signedout') {
        // signed out elsewhere (sair on another device, encerrar sessão, removed from the team):
        // straight to sign-in, no refresh needed
        closed = true;
        stop?.();
        set({ streaming: false, presence: null });
        window.dispatchEvent(new CustomEvent('vendua:unauthenticated'));
      } else if (name === 'ping') {
        pinged = true;
      } else if (name === 'presence') {
        try {
          const p = JSON.parse(data) as { viewers: number; carts: number };
          if (Number.isFinite(p.viewers) && Number.isFinite(p.carts)) set({ presence: p });
        } catch {
          /* ignored: the next one replaces it */
        }
      } else if (name === 'change') {
        let e: { topic: Topic; id: string };
        try {
          e = JSON.parse(data) as { topic: Topic; id: string };
        } catch {
          return queueInvalidate('all');
        }
        if (e.id === 'resync') {
          recheckOrderAlerts();
          return queueInvalidate('all');
        }
        queueInvalidate(TOPIC_KEYS[e.topic] ?? []);
        if (e.topic === 'order.changed' && e.id) {
          recheckOrderAlerts([e.id]);
          if (knows(e.id) && !isPaid(e.id)) paidWatch.add(e.id);
        }
        if (e.topic === 'order.placed' && e.id) void onPlaced(e.id);
        if (e.topic === 'order.alert_seen' && e.id) clearOrderNotices([e.id]);
        if (e.topic === 'vendedor.waiting' && e.id) void onShopperWaiting(e.id);
      }
    };
    const open = () => {
      if (closed) return;
      clearTimeout(retry);
      stop?.();
      pinged = false;
      seen();
      const mine = platform.stream('/admin/v1/events', {
        event: handle,
        closed: (status) => {
          if (stop !== mine || closed) return;
          set({ streaming: false, presence: null });
          // Core refused the stream (a 401, a proxy error mid-deploy): maybe the session is gone
          // (signed out, a redeploy with a fresh database). Re-checking the session drops to
          // sign-in on a 401, without a refresh.
          if (status) {
            void queryClient.invalidateQueries({ queryKey: qk.session });
            platform.updates.check();
          }
          // Core ends every stream after its lifetime, and a network blip ends it too: back at
          // once the first time, then easing off to a minute (a redeploy is back in seconds)
          retry = setTimeout(open, Math.min(60_000, (failures ? 2000 : 500) * 2 ** failures++));
        },
      });
      stop = mine;
    };
    open();
    const check = () => {
      if (!closed && pinged && navigator.onLine && Date.now() - lastSeen > SILENT_MS) {
        set({ streaming: false, presence: null });
        open();
      }
    };
    const watchdog = setInterval(check, 15_000);
    const up = () => {
      set({ online: true });
      void queryClient.invalidateQueries();
      void queryClient.resumePausedMutations();
      if (!state.streaming) open();
      else check();
    };
    const down = () => set({ online: false, streaming: false, presence: null });
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    // a closed laptop lid or a backgrounded phone misses events: catch up on return. The app's
    // WebView is suspended in the background, so its stream may be long dead: open a new one
    let resumed = 0;
    const vis = () => {
      if (document.visibilityState !== 'visible') return;
      void queryClient.invalidateQueries({ queryKey: ['orders'] });
      // the app hears both visibilitychange and the shell's resume: one reconnect for the two
      if (platform.shell && !closed) {
        if (Date.now() - resumed < 2000) return;
        resumed = Date.now();
        set({ streaming: false, presence: null });
        failures = 0;
        open();
        platform.updates.check();
      } else check();
    };
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('vendua:resume', vis);
    disconnect = () => {
      closed = true;
      clearTimeout(retry);
      clearInterval(watchdog);
      stop?.();
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
      document.removeEventListener('visibilitychange', vis);
      window.removeEventListener('vendua:resume', vis);
    };
    return resetLive;
  }, [enabled]);
}
