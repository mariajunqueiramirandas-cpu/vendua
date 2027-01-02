import { useContext, useLayoutEffect, useMemo, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { UNSAFE_NavigationContext, useLocation, type Location, type To } from 'react-router-dom';
import { savedScroll } from './scroll.tsx';
import { reducedMotion } from './spring.ts';

// Native-feeling navigation without owning the router (stores mount <BrowserRouter>, K02):
// pushes run through a wrapped navigator, back/forward through a capture-phase popstate
// listener that holds the event and replays it inside document.startViewTransition. Type
// vocabulary shared with the admin: push (deeper), pop (shallower), tab (sibling), fade.
// The browser's own swipe-back animation (hasUAVisualTransition) always wins.
//
// What a transition may hold still or carry across is decided before the old page is captured,
// because a snapshot can't be taken back: chrome is pinned (html[data-vt-pin]) only when it will
// sit in the same place on the next page and no modal covers it, and a photo is carried
// (html[data-vt-morph]) only when both ends are known. Everything else travels with its page.

export type VtType = 'push' | 'pop' | 'tab' | 'fade';
type Dir = 'push' | 'pop' | 'none';
export type Loc = Pick<Location, 'pathname' | 'search' | 'hash' | 'state' | 'key'>;

/** what the Kernel keeps in history entries (react-router's `state`) */
export interface NavState {
  /** the page a modal route (the bag sheet) is drawn over */
  vBackground?: Loc;
  /** checkout step entries */
  vStep?: string;
  vStepN?: number;
  vFrom?: string;
  /** explicit transition for a push/replace */
  vt?: VtType;
}

const stateOf = (l: { state?: unknown } | null | undefined) =>
  (l?.state && typeof l.state === 'object' ? l.state : null) as NavState | null;
export const backgroundOf = (l: { state?: unknown } | null | undefined): Loc | null =>
  stateOf(l)?.vBackground ?? null;

const MORPH = 'vt-morph';
let depthOf: (pathname: string) => number = () => 0;
/** the location the app last rendered (React Router's) */
let seen: Loc | null = null;
let pointer: { el: Element; t: number } | null = null;
/** the transition on screen; `end` takes its names and attributes off the page */
let active: { vt: ViewTransitionLike | null; t: number; end: () => void } | null = null;
/** a router update waiting for its transition's snapshot of the old page */
let pending: (() => void) | null = null;
/** a press that cut a transition short: its click still has to reach what was under it */
let cutAt = 0;
let replaying = false;
/** closes the open bag sheet (animated), then `done` instead of popping its route; returns
 * a way to call the close off while it animates */
type SheetCloser = (done?: () => void) => (() => void) | void;
let sheetCloser: SheetCloser | null = null;
/** a back press the sheet is animating away for (the router hasn't seen it yet) */
let held: { reopen: (() => void) | void } | null = null;
let blocked = false;
/** the entry the browser itself animated the last traversal to */
let uaKey: string | null = null;

interface ViewTransitionLike {
  finished: Promise<void>;
  ready: Promise<void>;
  updateCallbackDone: Promise<void>;
  skipTransition?: () => void;
}
type StartVT = (
  arg: (() => Promise<void>) | { update: () => Promise<void>; types: string[] },
) => ViewTransitionLike;

const startVT = (): StartVT | null => {
  if (typeof document === 'undefined') return null;
  const d = document as Document & { startViewTransition?: StartVT };
  return typeof d.startViewTransition === 'function' ? d.startViewTransition.bind(d) : null;
};
const wide = () => typeof matchMedia !== 'undefined' && matchMedia('(min-width: 768px)').matches;

/** True while a page transition runs (rendering is frozen; the sheet skips its own entrance). */
export const transitionRunning = () => active !== null;

/** True when the browser animated the traversal to this entry itself (no entrance on top). */
export const uaTraversal = (key: string) => uaKey === key;

/** The bag sheet hands the popstate listener its animated close while it is open. */
export function registerSheet(close: SheetCloser): () => void {
  sheetCloser = close;
  return () => {
    if (sheetCloser === close) sheetCloser = null;
  };
}

/** A blocking notice is up: no sheet stays open over it. */
export function blockSheet(on: boolean) {
  blocked = on;
  if (on) sheetCloser?.();
}
export const sheetBlocked = () => blocked;

export function transitionFor(from: Loc | null, to: Loc): { type: VtType; dir: Dir } | null {
  if (!from) return null;
  const fb = backgroundOf(from);
  const tb = backgroundOf(to);
  // the sheet opening over this page / closing back onto it animates itself
  if (tb && !fb && tb.key === from.key) return null;
  if (fb && !tb && (to.key === fb.key || to.pathname === fb.pathname)) return null;
  if (fb && tb) return null;
  const a = fb ?? from;
  const b = tb ?? to;
  // same page (a checkout step, a filter): no page transition — it would swallow the next
  // tap while it runs; the page animates its own content
  if (a.pathname === b.pathname)
    return stateOf(to)?.vt ? { type: stateOf(to)!.vt!, dir: 'none' } : null;
  const da = depthOf(a.pathname);
  const db = depthOf(b.pathname);
  const dir: Dir = db > da ? 'push' : db < da ? 'pop' : 'none';
  let type: VtType = stateOf(to)?.vt ?? (dir === 'none' ? 'tab' : dir);
  if ((type === 'push' || type === 'pop') && wide()) type = 'fade';
  return { type, dir };
}

const visible = (el: Element) => {
  const r = el.getBoundingClientRect();
  return (
    r.width > 0 &&
    r.height > 0 &&
    r.bottom > 0 &&
    r.right > 0 &&
    r.top < innerHeight &&
    r.left < innerWidth
  );
};

/* ── the shared photo ─────────────────────────────────────────────────────── */

/** the card a page was left through, so "back" returns the photo to that very card (a product
 *  can sit in a rail and in the menu at once) — by history entry */
const trail = new Map<string, { key: string; index: number }>();
/** the picture each product was last tapped on: already decoded, so the next page opens with it */
const thumbs = new Map<string, string>();
const keep = <V,>(map: Map<string, V>, key: string, value: V) => {
  map.delete(key);
  map.set(key, value);
  if (map.size > 50) map.delete(map.keys().next().value!);
};
const entryKey = (l: Loc) => (l.key === 'default' ? `default:${l.pathname}` : l.key);

/** The photo `data-vt-src="<key>"` was tapped on, for the page it opens to draw at once. */
export const thumbOf = (key: string): string | null => thumbs.get(key) ?? null;

const drawn = (img: HTMLImageElement) => img.complete && img.naturalWidth > 0;
const imagesIn = (host: HTMLElement) =>
  host instanceof HTMLImageElement ? [host] : [...host.querySelectorAll('img')];

/** the part of the screen no bar covers: a photo outside it would fly over the chrome */
function band(): [number, number] {
  const head = document.querySelector('.v-header')?.getBoundingClientRect();
  const bar = [...document.querySelectorAll('.v-bag-bar, .v-pp-buy')]
    .map((el) => el.getBoundingClientRect())
    .find((r) => r.height > 0 && r.top > innerHeight / 2 && r.top < innerHeight);
  return [head ? Math.max(0, head.bottom) : 0, bar ? bar.top : innerHeight];
}

/** the picture inside `host` worth carrying across: loaded, showing, clear of the bars */
function photoIn(host: HTMLElement | null | undefined): HTMLImageElement | null {
  if (!host) return null;
  const box = host.getBoundingClientRect();
  const [top, bottom] = band();
  return (
    imagesIn(host).find((img) => {
      if (!drawn(img)) return false;
      const r = img.getBoundingClientRect();
      const x = r.left + r.width / 2;
      if (r.width === 0 || r.height === 0 || x < box.left || x > box.right) return false;
      const wide = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
      const tall = Math.min(r.bottom, bottom) - Math.max(r.top, top);
      return r.top >= top - 8 && wide >= r.width * 0.9 && tall >= r.height * 0.6;
    }) ?? null
  );
}

/** the corners `img` shows: its own, or those of the box that clips it */
function cornersOf(img: HTMLElement, host: HTMLElement): string {
  for (let el: HTMLElement | null = img; el; el = el.parentElement) {
    const r = getComputedStyle(el).borderTopLeftRadius;
    if (r && r !== '0px') return r;
    if (el === host) break;
  }
  return '0px';
}

/** the tapped element's morph source: itself, or the one inside the link/button it is in */
function tapped(): HTMLElement | null {
  const recent = pointer && performance.now() - pointer.t < 1000 && pointer.el.isConnected;
  const from = recent ? pointer!.el : document.activeElement;
  if (!from || from === document.body) return null;
  return (
    from.closest<HTMLElement>('[data-vt-src]') ??
    from.closest('a,button,[role=button]')?.querySelector<HTMLElement>('[data-vt-src]') ??
    null
  );
}

const marked = (attr: 'data-vt-src' | 'data-vt-dst', key: string) => [
  ...document.querySelectorAll<HTMLElement>(
    `[${attr}="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(key) : key}"]`,
  ),
];

/** remembers which card (and which picture) the shopper is leaving `from` through */
function remember(from: Loc) {
  const host = tapped();
  const key = host?.dataset.vtSrc;
  const at = entryKey(from);
  if (!host || !key) return void trail.delete(at);
  keep(trail, at, { key, index: marked('data-vt-src', key).indexOf(host) });
  const img = imagesIn(host).find(drawn);
  if (img) keep(thumbs, key, img.currentSrc || img.src);
}

interface Photo {
  key: string;
  host: HTMLElement;
  img: HTMLImageElement;
}
const photoOf = (key: string, host: HTMLElement | undefined): Photo | null => {
  const img = photoIn(host);
  return host && img ? { key, host, img } : null;
};
const cardOf = (at: Loc | null) => {
  const card = at ? trail.get(entryKey(at)) : undefined;
  return card ? photoOf(card.key, marked('data-vt-src', card.key)[card.index]) : null;
};
const heroOf = (key: string) => {
  for (const host of marked('data-vt-dst', key)) {
    const photo = photoOf(key, host);
    if (photo) return photo;
  }
  return null;
};

/* ── the chrome ───────────────────────────────────────────────────────────── */

let bagBarOn: ((pathname: string) => boolean) | null = null;
/** sdk:bag-bar says which pages it shows on. */
export function registerBagBar(on: (pathname: string) => boolean): () => void {
  bagBarOn = on;
  return () => {
    if (bagBarOn === on) bagBarOn = null;
  };
}

const MODAL = 'dialog[open], [data-vendua="blocking-overlay"]';

/** which bars stay put: same place on both pages, nothing modal over either */
function pinned(dest: Destination | undefined): string[] {
  if (!dest || document.querySelector(MODAL) || backgroundOf(dest.to)) return [];
  const pins: string[] = [];
  const y = dest.pop ? (savedScroll(dest.to) ?? 0) : 0;
  const header = document.querySelector<HTMLElement>('.v-header');
  if (header && !dest.to.hash && visible(header)) {
    const now = header.getBoundingClientRect().top;
    const cs = getComputedStyle(header);
    const stuck = parseFloat(cs.top) || 0;
    let next = now;
    if (cs.position !== 'fixed') {
      // where the header sits when nothing sticks it: read, never painted
      const was = header.style.position;
      header.style.position = 'static';
      const flow = header.getBoundingClientRect().top + window.scrollY - y;
      header.style.position = was;
      next = cs.position === 'sticky' ? Math.max(stuck, flow) : flow;
    }
    const banner = document.querySelector('.v-banner-stack')?.getBoundingClientRect();
    const over = now - stuck;
    // the notices over it stay with it; anything else up there moves with the page
    if (Math.abs(next - now) < 1 && (over < 1 || (banner && banner.bottom >= now - 1))) {
      pins.push('header');
      if (over >= 1) pins.push('banner');
    }
  }
  const shows = (sel: string) => {
    const el = document.querySelector(sel);
    return Boolean(el && visible(el));
  };
  if (bagBarOn?.(dest.to.pathname) && shows('.v-bag-bar')) pins.push('bag');
  if (shows('.v-chat-launcher')) pins.push('chat');
  if (shows('.v-consent')) pins.push('consent');
  if (shows('.v-toast')) pins.push('toast');
  return pins;
}

/**
 * The page that just arrived is already at rest: entrances it would play on mount (and colour
 * settling, and the fade of photos the browser has at hand) are finished in place, or they would
 * run a second time once the snapshots lift.
 */
function settleEntrances() {
  for (const img of document.querySelectorAll<HTMLImageElement>('img[data-loaded="false"]'))
    if (drawn(img)) img.dataset.loaded = 'true';
  if (typeof document.getAnimations !== 'function') return;
  for (const a of document.getAnimations()) {
    const css = 'animationName' in a || 'transitionProperty' in a;
    // the Kernel's own WAAPI (sheet, toasts), scroll-driven and endless ones go on
    if (!css || a.timeline !== document.timeline) continue;
    const effect = a.effect as KeyframeEffect | null;
    if (effect?.pseudoElement?.startsWith('::view-transition')) continue;
    if (effect?.getComputedTiming().endTime === Infinity) continue;
    try {
      a.finish();
    } catch {
      /* nothing to finish */
    }
  }
}

/** a router update still waiting for its snapshot happens now: what follows builds on it */
function settle() {
  const update = pending;
  pending = null;
  update?.();
}

interface Destination {
  to: Loc;
  /** back/forward: the page returns to the scroll position it was left at */
  pop: boolean;
}

/** Runs `update` (a synchronous router update) as a view transition of `type`. */
export function runTransition(
  type: VtType,
  dir: Dir,
  update: () => void,
  dest?: Destination,
): void {
  settle();
  const start = startVT();
  if (!start) return update();
  const before = active;
  before?.end();
  before?.vt?.skipTransition?.();

  const html = document.documentElement;
  const pins = pinned(dest);
  // phones only (wide screens crossfade), never under reduced motion
  const carries = (type === 'push' || type === 'pop') && !reducedMotion();
  let old: Photo | null = null;
  if (carries && dir === 'push') old = cardOf(seen);
  else if (carries && dir === 'pop' && dest) {
    const card = trail.get(entryKey(dest.to));
    old = card ? heroOf(card.key) : null;
  }
  let next: Photo | null = null;
  const name = (p: Photo | null, on: boolean) =>
    on
      ? p?.img.style.setProperty('view-transition-name', MORPH)
      : p?.img.style.removeProperty('view-transition-name');

  const mine: NonNullable<typeof active> = {
    vt: null,
    t: performance.now(),
    end: () => {
      name(old, false);
      name(next, false);
      if (active !== mine) return;
      active = null;
      delete html.dataset.vt;
      delete html.dataset.vtPin;
      delete html.dataset.vtMorph;
      html.style.removeProperty('--_v-vt-from');
      html.style.removeProperty('--_v-vt-to');
    },
  };
  active = mine;
  html.dataset.vt = type;
  if (pins.length) html.dataset.vtPin = pins.join(' ');
  if (old) {
    name(old, true);
    html.dataset.vtMorph = '';
    html.style.setProperty('--_v-vt-from', cornersOf(old.img, old.host));
  }

  let committed = false;
  const commit = () => {
    if (committed) return;
    committed = true;
    if (pending === commit) pending = null;
    flushSync(update);
  };
  pending = commit;
  const run = async () => {
    name(old, false);
    commit();
    if (active !== mine) return;
    settleEntrances();
    if (!old) return;
    next = dir === 'push' ? heroOf(old.key) : cardOf(dest?.to ?? null);
    if (next && next.key === old.key) {
      name(next, true);
      html.style.setProperty('--_v-vt-to', cornersOf(next.img, next.host));
    } else {
      // no place for it on the new page: a plain slide, the photo riding its own page
      next = null;
      delete html.dataset.vtMorph;
    }
  };
  let vt: ViewTransitionLike;
  try {
    vt = start({ update: run, types: [type] });
  } catch {
    // engines without typed transitions take only the callback
    try {
      vt = start(run);
    } catch {
      mine.end();
      commit();
      return;
    }
  }
  mine.vt = vt;
  vt.finished.then(mine.end, mine.end);
  vt.ready.catch(() => {});
  vt.updateCallbackDone.catch(() => {});
}

function replay(state: unknown) {
  replaying = true;
  try {
    window.dispatchEvent(new PopStateEvent('popstate', { state }));
  } finally {
    replaying = false;
  }
}

function windowLoc(): Loc {
  const s = (history.state ?? null) as { usr?: unknown; key?: string } | null;
  return {
    pathname: location.pathname,
    search: location.search,
    hash: location.hash,
    state: s?.usr ?? null,
    key: s?.key ?? 'default',
  };
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (e.target instanceof Element) pointer = { el: e.target, t: performance.now() };
      // snapshots take every press: past the first instant (a double tap's second half), a press
      // ends the animation and goes to the page it was aimed at
      if (active?.vt && !pending && performance.now() - active.t > 300) {
        cutAt = performance.now();
        const { vt, end } = active;
        end();
        vt.skipTransition?.();
      }
    },
    { capture: true, passive: true },
  );
  document.addEventListener(
    'click',
    (e) => {
      if (!cutAt) return;
      const late = performance.now() - cutAt > 700;
      cutAt = 0;
      if (late || !e.isTrusted || e.target !== document.documentElement) return;
      const el = document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest<HTMLElement>('a, button, input, label, summary, [role=button]');
      if (!el) return;
      pointer = { el, t: performance.now() };
      el.click();
    },
    true,
  );
  // capture on window runs before the router's own (bubble) popstate listener
  window.addEventListener(
    'popstate',
    (e) => {
      if (replaying || !seen) return;
      settle();
      const ua = (e as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition;
      const from = seen;
      const to = windowLoc();
      uaKey = ua ? to.key : null;
      const fb = backgroundOf(from);
      // forward again while the sheet animates away for a back press: it stays open
      if (held && to.key === from.key) {
        const h = held;
        held = null;
        e.stopImmediatePropagation();
        h.reopen?.();
        return;
      }
      if (sheetCloser && fb && !backgroundOf(to) && to.pathname === fb.pathname) {
        if (ua) return;
        e.stopImmediatePropagation();
        const state = e.state;
        const h: { reopen: (() => void) | void } = { reopen: undefined };
        held = h;
        h.reopen = sheetCloser(() => {
          if (held === h) held = null;
          replay(state);
        });
        return;
      }
      if (ua || !startVT()) return;
      const t = transitionFor(from, to);
      if (!t) return;
      e.stopImmediatePropagation();
      const state = e.state;
      runTransition(t.type, t.dir, () => replay(state), { to, pop: true });
    },
    true,
  );
}

type Nav = {
  push: (to: To, state?: unknown, opts?: unknown) => void;
  replace: (to: To, state?: unknown, opts?: unknown) => void;
};

function target(to: To, state: unknown, from: Loc): Loc {
  if (typeof to === 'string') {
    const u = new URL(to, `http://x${from.pathname}${from.search}`);
    return { pathname: u.pathname, search: u.search, hash: u.hash, state, key: '' };
  }
  return {
    pathname: to.pathname ?? from.pathname,
    search: to.search ?? '',
    hash: to.hash ?? '',
    state,
    key: '',
  };
}

const hrefOf = (l: Loc) => l.pathname + l.search + l.hash;

function wrap<N extends Nav>(real: N): N {
  const nav = Object.create(real) as N;
  const via = (method: 'push' | 'replace') => (to: To, state?: unknown, opts?: unknown) => {
    settle();
    const call = () => real[method](to, state, opts);
    const from = seen;
    uaKey = null;
    if (from && method === 'push') {
      const next = target(to, state, from);
      // the same link tapped twice before the page moved: one entry, like the browser's own
      if (active && !state && hrefOf(next) === hrefOf(from)) return real.replace(to, state, opts);
      if (next.pathname !== from.pathname) remember(from);
    }
    // a replace (filters, redirects) never animates unless it asks to
    if (!from || !startVT() || (method === 'replace' && !stateOf({ state })?.vt)) return call();
    const t = transitionFor(from, target(to, state, from));
    if (!t) return call();
    runTransition(t.type, t.dir, call, { to: target(to, state, from), pop: false });
  };
  nav.push = via('push');
  nav.replace = via('replace');
  return nav;
}

/**
 * Re-provides the router's navigator so every Kernel push, store `<Link>` and
 * `useNavigate()` below runs as a view transition; records what was rendered for the
 * popstate listener.
 */
export function NativeNavigation({
  depth,
  children,
}: {
  depth: (pathname: string) => number;
  children: ReactNode;
}) {
  const ctx = useContext(UNSAFE_NavigationContext);
  const loc = useLocation();
  depthOf = depth;
  useLayoutEffect(() => {
    seen = loc;
    // the browser slid this page in itself: it is already at rest
    if (uaKey !== null && uaKey === loc.key) settleEntrances();
  }, [loc]);
  useLayoutEffect(
    () => () => {
      seen = null;
    },
    [],
  );
  const value = useMemo(
    () => ({
      ...ctx,
      navigator: wrap(ctx.navigator as unknown as Nav) as unknown as typeof ctx.navigator,
    }),
    [ctx],
  );
  return (
    <UNSAFE_NavigationContext.Provider value={value}>{children}</UNSAFE_NavigationContext.Provider>
  );
}
