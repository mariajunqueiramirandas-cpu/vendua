import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { useReducedMotion } from './hooks.ts';
import { backgroundOf, transitionRunning, type Loc } from './transitions.tsx';

// Route changes reset scroll like page loads do: new page → top, #hash → that element (waiting
// for async content; smoothly, and marked `data-target` for a moment so a store can highlight
// it — `#produto-<slug>` lands on the catalog's card), back/forward → where the visitor was.
// Same-path changes (filters, ?query) never move the page. A modal route (the bag sheet) is not
// a page change: everything here follows the page under it.

const STORE = 'vendua:scroll';
const WAIT_MS = 2000;
const TARGET_MS = 2000;
/** a restored page keeps its place while the last of it lays out */
const HOLD_MS = 500;

function read(): Record<string, number> {
  try {
    return JSON.parse(sessionStorage.getItem(STORE) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
}

function write(key: string, y: number): void {
  try {
    const all = read();
    all[key] = y;
    const keys = Object.keys(all);
    if (keys.length > 50) delete all[keys[0]!];
    sessionStorage.setItem(STORE, JSON.stringify(all));
  } catch {
    /* storage blocked — restoration just degrades to top */
  }
}

// a typed URL / fresh tab has no entry key: don't let every such load share one position
const pageKey = (l: Pick<Loc, 'key' | 'pathname'>) =>
  l.key === 'default' ? `default:${l.pathname}` : l.key;

/** Where back/forward to `l` lands (the page under it, for the bag sheet). */
export const savedScroll = (l: Loc): number | undefined => read()[pageKey(backgroundOf(l) ?? l)];

function jump(y: number): void {
  window.scrollTo({ top: y, left: 0, behavior: 'instant' });
}

// Runs `attempt` until it reports done, on every DOM change, for at most WAIT_MS — or until the
// visitor touches the page: from then on it is theirs. `hold`: how long it goes on once done.
function until(attempt: () => boolean, hold = 0): () => void {
  let done = attempt();
  if (done && !hold) return () => {};
  const mo = new MutationObserver(() => {
    const ok = attempt();
    if (done || !ok) return;
    if (!hold) return stop();
    done = true;
    clearTimeout(timer);
    timer = setTimeout(stop, hold);
  });
  let timer = setTimeout(stop, done ? hold : WAIT_MS);
  const hands = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;
  for (const e of hands) window.addEventListener(e, stop, { passive: true });
  function stop() {
    mo.disconnect();
    clearTimeout(timer);
    for (const e of hands) window.removeEventListener(e, stop);
  }
  mo.observe(document.body, { childList: true, subtree: true });
  return stop;
}

export function ScrollManager() {
  const location = useLocation();
  const page = backgroundOf(location) ?? location;
  const { pathname, hash } = page;
  const key = pageKey(page);
  const type = useNavigationType();
  const prev = useRef<string | null>(null);
  // read, not a dependency: the sheet opening or closing changes the type, not the page
  const typeRef = useRef(type);
  typeRef.current = type;
  const keyRef = useRef(key);
  keyRef.current = key;
  /** the last scroll not yet written (a tap right after a flick) */
  const unsaved = useRef<{ key: string; y: number } | null>(null);
  const reduced = useRef(false);
  reduced.current = useReducedMotion();

  useEffect(() => {
    if (!('scrollRestoration' in history)) return;
    const before = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    return () => {
      history.scrollRestoration = before;
    };
  }, []);

  useEffect(() => {
    let raf = 0;
    const onScroll = () => {
      unsaved.current = { key: keyRef.current, y: window.scrollY };
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (unsaved.current) write(unsaved.current.key, unsaved.current.y);
        unsaved.current = null;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  useLayoutEffect(() => {
    const first = prev.current === null;
    const samePath = prev.current === pathname;
    prev.current = pathname;
    if (unsaved.current && unsaved.current.key !== key) {
      write(unsaved.current.key, unsaved.current.y);
      unsaved.current = null;
    }

    if (hash) {
      // a new page starts at its top, never at the last one's offset; inside a page transition
      // it goes straight to the element, before the page is captured
      const arriving = !first && !samePath;
      if (arriving) jump(0);
      let still = reduced.current || (arriving && transitionRunning());
      let id = hash.slice(1);
      try {
        id = decodeURIComponent(id);
      } catch {
        /* a malformed escape: look the id up as written */
      }
      let marked: HTMLElement | null = null;
      let unmark = 0;
      const stop = until(() => {
        const el = document.getElementById(id);
        if (!el) return false;
        el.scrollIntoView({ block: 'start', behavior: still ? 'instant' : 'smooth' });
        el.setAttribute('data-target', '');
        marked = el;
        unmark = window.setTimeout(() => el.removeAttribute('data-target'), TARGET_MS);
        return true;
      });
      still = reduced.current;
      return () => {
        stop();
        clearTimeout(unmark);
        (marked as HTMLElement | null)?.removeAttribute('data-target');
      };
    }
    if (typeRef.current === 'POP') {
      const y = read()[key];
      if (y === undefined) {
        if (!first) jump(0);
        return;
      }
      // content is async — retry until the page is tall enough to land there
      return until(() => {
        if (Math.abs(window.scrollY - y) >= 1) jump(y);
        return Math.abs(window.scrollY - y) < 2;
      }, HOLD_MS);
    }
    if (samePath || first) return;
    jump(0);
  }, [pathname, hash, key]);

  return null;
}
