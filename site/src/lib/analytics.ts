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

export function trackPageview(): void {
  if (!measured()) return;
  let ref = '';
  // a client-side navigation keeps the landing page's referrer: only the landing counts it
  if (first && document.referrer) {
    try {
      ref = new URL(document.referrer).host;
    } catch {
      /* not a URL */
    }
  }
  const q = new URLSearchParams(first ? location.search : '');
  first = false;
  const body = JSON.stringify({
    p: 'site',
    id: (crypto.randomUUID?.() ?? `${Date.now()}${Math.random()}`).replace(/[^A-Za-z0-9]/g, ''),
    ...browserIds(),
    path: location.pathname,
    ref,
    w: window.innerWidth,
    utm: {
      source: q.get('utm_source') ?? undefined,
      medium: q.get('utm_medium') ?? undefined,
      campaign: q.get('utm_campaign') ?? undefined,
    },
  });
  try {
    const blob = new Blob([body], { type: 'application/json' });
    if (navigator.sendBeacon?.('/analytics/v1/collect', blob)) return;
    void fetch('/analytics/v1/collect', { method: 'POST', body, keepalive: true }).catch(() => {});
  } catch {
    /* lossy by design */
  }
}
