// First-party page views (Core's /analytics/v1/collect, proxied by this site's own nginx).

let first = true;
const IDS_KEY = 'vendua.site.analytics';
const VISITOR_MS = 395 * 86_400_000;
const IDLE_MS = 30 * 60_000;
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function browserIds() {
  try {
    const now = Date.now();
    const ids = JSON.parse(localStorage.getItem(IDS_KEY) ?? 'null');
    const sameVisitor = ID.test(ids?.visitorId) && now < ids.expiresAt;
    const sameSession =
      sameVisitor && ID.test(ids.sessionId) && now >= ids.lastAt && now - ids.lastAt < IDLE_MS;
    const visitorId = sameVisitor ? ids.visitorId : crypto.randomUUID();
    const sessionId = sameSession ? ids.sessionId : crypto.randomUUID();
    localStorage.setItem(
      IDS_KEY,
      JSON.stringify({
        visitorId,
        sessionId,
        expiresAt: sameVisitor ? ids.expiresAt : now + VISITOR_MS,
        lastAt: now,
      }),
    );
    return { visitorId, sessionId };
  } catch {
    return {};
  }
}

/** Measuring this visit is fine: the counter and Google Analytics (gtag.ts) both ask. */
export function measured(): boolean {
  if (typeof navigator === 'undefined' || navigator.webdriver) return false;
  const n = navigator as Navigator & { globalPrivacyControl?: boolean };
  if (n.globalPrivacyControl || n.doNotTrack === '1') return false;
  return !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
}

let landing: URLSearchParams | undefined;

export function signupAttribution(): URLSearchParams {
  if (!measured()) return new URLSearchParams();
  if (landing) return landing;
  landing = new URLSearchParams();
  const q = new URLSearchParams(location.search);
  for (const key of ['utm_source', 'utm_medium', 'utm_campaign']) {
    const value = q.get(key)?.trim().toLowerCase();
    if (value && /^[a-z0-9 ._+-]{1,60}$/.test(value) && !/\d{4,}/.test(value)) {
      landing.set(key, value);
    }
  }
  if (document.referrer) {
    const ref = new URL(document.referrer).hostname.toLowerCase().replace(/^www\./, '');
    if (
      ref !== location.hostname.replace(/^www\./, '') &&
      ref.length <= 100 &&
      /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(ref)
    ) {
      landing.set('landing_referrer', ref);
    }
  }
  return landing;
}

function track(event?: 'cta_click' | 'form_submit', action?: string): void {
  if (!measured()) return;
  const q = signupAttribution();
  const includeSource = !event && first;
  if (!event) first = false;
  const body = JSON.stringify({
    p: event ? 'site_action' : 'site',
    id: (crypto.randomUUID?.() ?? `${Date.now()}${Math.random()}`).replace(/[^A-Za-z0-9]/g, ''),
    ...browserIds(),
    path: location.pathname,
    event,
    action,
    ref: includeSource ? q.get('landing_referrer') : undefined,
    w: window.innerWidth,
    utm: includeSource
      ? {
          source: q.get('utm_source') ?? undefined,
          medium: q.get('utm_medium') ?? undefined,
          campaign: q.get('utm_campaign') ?? undefined,
        }
      : undefined,
  });
  try {
    const blob = new Blob([body], { type: 'application/json' });
    if (navigator.sendBeacon?.('/analytics/v1/collect', blob)) return;
    void fetch('/analytics/v1/collect', { method: 'POST', body, keepalive: true }).catch(() => {});
  } catch {
    /* lossy by design */
  }
}

export function trackPageview(): void {
  track();
}

export function trackCta(action: 'header' | 'pitch' | 'closing' | 'night' | 'plan'): void {
  track('cta_click', action);
}

export function trackForm(action: 'contact' | 'partner'): void {
  track('form_submit', action);
}
