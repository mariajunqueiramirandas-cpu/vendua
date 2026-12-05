import { isPreview } from './preview.ts';
import type { ConsentPurpose } from './config.ts';

// Analytics beacon (15-analytics.md): batched, lossy by design, never blocks
// commerce. Platform events are session-scoped funnel math and always flow;
// `custom.*` events need the store's analytics consent.

export const PLATFORM_EVENTS = [
  'page_view',
  'product_view',
  'add_to_cart',
  'cart_open',
  'checkout_start',
  'checkout_step',
  'payment_submit',
  'order_failed',
  'notice_shown',
  'notice_action',
  'notify_me',
  'slot_error',
  'section_unknown',
] as const;
export type PlatformEvent = (typeof PLATFORM_EVENTS)[number];

interface QueuedEvent {
  name: string;
  at: number;
  props: Record<string, unknown>;
}

const SID_KEY = 'vendua.sid';
const IDS_KEY = 'vendua.storefront.analytics';
const CONSENT_KEY = 'vendua.consent';
const MAX_BATCH = 20;
const FLUSH_MS = 4000;
const VISITOR_MS = 395 * 86_400_000;
const IDLE_MS = 30 * 60_000;
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function randomId(): string {
  return (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).replace(
    /[^A-Za-z0-9_-]/g,
    '',
  );
}

function tabSessionId(): string {
  try {
    let sid = globalThis.sessionStorage?.getItem(SID_KEY);
    if (!sid) {
      sid = randomId().slice(0, 32);
      globalThis.sessionStorage?.setItem(SID_KEY, sid);
    }
    return sid;
  } catch {
    return (memorySid ??= randomId().slice(0, 32));
  }
}
let memorySid: string | undefined;

interface AnalyticsIds {
  visitorId?: string;
  sessionId: string;
  attribution?: typeof landing;
}

let landing: { source?: string; medium?: string; campaign?: string; referrer?: string } | undefined;

function landingSource() {
  if (landing) return landing;
  landing = {};
  if (typeof location === 'undefined' || typeof document === 'undefined') return landing;
  const q = new URLSearchParams(location.search);
  for (const key of ['source', 'medium', 'campaign'] as const) {
    const value = q.get(`utm_${key}`)?.trim().toLowerCase();
    if (value && /^[a-z0-9 ._+-]{1,60}$/.test(value) && !/\d{4,}/.test(value)) landing[key] = value;
  }
  if (document.referrer) {
    const host = new URL(document.referrer).hostname.toLowerCase().replace(/^www\./, '');
    if (
      host !== location.hostname.replace(/^www\./, '') &&
      host.length <= 100 &&
      /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)
    )
      landing.referrer = host;
  }
  return landing;
}

function canPersistIds(): boolean {
  const n = globalThis.navigator as (Navigator & { globalPrivacyControl?: boolean }) | undefined;
  return !!n && !n.globalPrivacyControl && n.doNotTrack !== '1' && !isPreview();
}

function analyticsIds(): AnalyticsIds {
  if (canPersistIds()) {
    try {
      const now = Date.now();
      const ids = JSON.parse(localStorage.getItem(IDS_KEY) ?? 'null');
      const sameVisitor = ID.test(ids?.visitorId) && now < ids.expiresAt;
      const sameSession =
        sameVisitor && ID.test(ids.sessionId) && now >= ids.lastAt && now - ids.lastAt < IDLE_MS;
      const visitorId = sameVisitor ? ids.visitorId : crypto.randomUUID();
      const sessionId = sameSession ? ids.sessionId : crypto.randomUUID();
      const attribution = sameSession ? (ids.attribution ?? landingSource()) : landingSource();
      localStorage.setItem(
        IDS_KEY,
        JSON.stringify({
          visitorId,
          sessionId,
          expiresAt: sameVisitor ? ids.expiresAt : now + VISITOR_MS,
          lastAt: now,
          attribution,
        }),
      );
      return { visitorId, sessionId, attribution };
    } catch {
      // Storage may be blocked.
    }
  }
  return { sessionId: tabSessionId() };
}

export function checkoutAnalytics(): string | null {
  if (!canPersistIds()) return null;
  const ids = analyticsIds();
  return ids.visitorId ? JSON.stringify(ids) : null;
}

export interface ConsentState {
  version: 1;
  purposes: ConsentPurpose[];
  at: string;
}

export function readConsent(): ConsentState | null {
  try {
    const raw = globalThis.localStorage?.getItem(CONSENT_KEY);
    const parsed = raw ? (JSON.parse(raw) as ConsentState) : null;
    return parsed?.version === 1 && Array.isArray(parsed.purposes) ? parsed : null;
  } catch {
    return null;
  }
}

let cachedRaw: string | null | undefined;
let cachedConsent: ConsentState | null = null;
let memoryConsent: ConsentState | null = null;
const consentListeners = new Set<() => void>();

export function writeConsent(purposes: ConsentPurpose[]): ConsentState {
  const state: ConsentState = { version: 1, purposes, at: new Date().toISOString() };
  try {
    const raw = JSON.stringify(state);
    globalThis.localStorage?.setItem(CONSENT_KEY, raw);
    cachedRaw = raw;
    cachedConsent = state;
    memoryConsent = null;
  } catch {
    /* private mode — decision lives for this page only */
    memoryConsent = state;
  }
  consentListeners.forEach((fn) => fn());
  return state;
}

export function onConsentChange(fn: () => void): () => void {
  consentListeners.add(fn);
  return () => consentListeners.delete(fn);
}
export function currentConsent(): ConsentState | null {
  try {
    const raw = globalThis.localStorage?.getItem(CONSENT_KEY) ?? null;
    if (raw === null && memoryConsent) return memoryConsent;
    if (raw === cachedRaw) return cachedConsent;
    cachedRaw = raw;
    const parsed = raw ? (JSON.parse(raw) as ConsentState) : null;
    cachedConsent = parsed?.version === 1 && Array.isArray(parsed.purposes) ? parsed : null;
    return cachedConsent;
  } catch {
    return memoryConsent;
  }
}

class Beacon {
  private queue: QueuedEvent[] = [];
  private ids: AnalyticsIds | undefined;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private baseUrl = '';
  private wired = false;

  configure(baseUrl: string) {
    this.baseUrl = baseUrl;
    if (this.wired || typeof window === 'undefined') return;
    this.wired = true;
    // pagehide fires on mobile tab close where unload doesn't
    window.addEventListener('pagehide', () => this.flush(true));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.flush(true);
    });
  }

  push(name: string, props: Record<string, unknown>) {
    const ids = analyticsIds();
    if (this.ids?.sessionId !== ids.sessionId) this.flush();
    this.ids = ids;
    this.queue.push({
      name,
      at: Date.now(),
      props:
        name === 'page_view' && ids.attribution
          ? { ...props, attribution: ids.attribution }
          : props,
    });
    const w = globalThis as { __VENDUA_EVENTS__?: QueuedEvent[] };
    // conformance reads the local tape; bounded so a long session can't grow it forever
    (w.__VENDUA_EVENTS__ ??= []).push({ name, at: Date.now(), props });
    if (w.__VENDUA_EVENTS__.length > 200) w.__VENDUA_EVENTS__.splice(0, 100);
    if (this.queue.length >= MAX_BATCH) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), FLUSH_MS);
  }

  flush(unloading = false) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.queue.length === 0) return;
    const events = this.queue.splice(0, 50);
    const ids = canPersistIds() ? this.ids : { sessionId: tabSessionId() };
    const body = JSON.stringify({
      batchId: randomId().slice(0, 32),
      ...ids,
      events,
    });
    const url = `${this.baseUrl}/storefront/v1/events`;
    try {
      if (unloading && typeof navigator !== 'undefined' && navigator.sendBeacon) {
        navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
        return;
      }
      void fetch(url, {
        method: 'POST',
        body,
        keepalive: true,
        headers: { 'content-type': 'application/json' },
      }).catch(() => {});
    } catch {
      /* lossy by design */
    }
  }
}

export const beacon = new Beacon();

/** Kernel-internal: taxonomy events from primitives and surfaces. */
export function emit(name: PlatformEvent, props: Record<string, unknown> = {}) {
  // an editor preview isn't a shopper — keep it out of the store's funnel
  if (isPreview()) return;
  beacon.push(name, props);
}

/** Storefront-facing: only `custom.<name>`, only with analytics consent. */
export function trackCustom(name: string, props: Record<string, unknown> = {}): boolean {
  if (!/^custom\.[a-z0-9_.]{1,48}$/.test(name)) {
    console.warn(`[vendua] track('${name}') ignored — storefront events must be 'custom.<name>'`);
    return false;
  }
  if (!currentConsent()?.purposes.includes('analytics')) return false;
  if (JSON.stringify(props).length > 2048) return false;
  beacon.push(name, props);
  return true;
}

export interface KernelReport {
  kind: 'slot_error' | 'section_error' | 'section_unknown' | 'block_unknown';
  target: string;
  message: string;
  at: number;
}

/** Failures the Kernel degraded around (04: "the failure is reported"). */
export function reportFailure(r: Omit<KernelReport, 'at'>) {
  const entry = { ...r, at: Date.now() };
  const w = globalThis as { __VENDUA_REPORTS__?: KernelReport[] };
  (w.__VENDUA_REPORTS__ ??= []).push(entry);
  if (w.__VENDUA_REPORTS__.length > 100) w.__VENDUA_REPORTS__.splice(0, 50);
  emit(r.kind === 'slot_error' || r.kind === 'section_error' ? 'slot_error' : 'section_unknown', {
    kind: r.kind,
    target: r.target,
    message: r.message.slice(0, 200),
  });
  console.warn(`[vendua] ${r.kind}: ${r.target} — ${r.message}`);
}
