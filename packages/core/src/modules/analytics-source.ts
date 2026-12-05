import { UUID_RE } from '../platform/http.ts';

export function analyticsHost(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const h = v
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');
  return h.length <= 100 && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) ? h : null;
}

function label(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  return /^[a-z0-9 ._+-]{1,60}$/.test(s) && !/\d{4,}/.test(s) ? s : null;
}

export function analyticsSource(v: unknown, self?: string | null) {
  if (!v || typeof v !== 'object') return null;
  const a = v as Record<string, unknown>;
  const source = label(a.source);
  const medium = label(a.medium);
  const campaign = label(a.campaign);
  const ref = analyticsHost(a.referrer);
  const referrer = ref === self ? null : ref;
  return source || medium || campaign || referrer ? { source, medium, campaign, referrer } : null;
}

export function checkoutAnalyticsHeader(value: string | undefined, self: string) {
  if (!value || value.length > 512) return null;
  try {
    const ids = JSON.parse(value);
    if (
      typeof ids?.visitorId !== 'string' ||
      !UUID_RE.test(ids.visitorId) ||
      typeof ids.sessionId !== 'string' ||
      !UUID_RE.test(ids.sessionId)
    )
      return null;
    return {
      visitorId: ids.visitorId,
      sessionId: ids.sessionId,
      attribution: analyticsSource(ids.attribution, analyticsHost(self)),
    };
  } catch {
    return null;
  }
}
