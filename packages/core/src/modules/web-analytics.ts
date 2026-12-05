import { createHash } from 'node:crypto';
import type { Context, Hono } from 'hono';
import type { PendingQuery, Row } from 'postgres';
import type { Sql } from '../platform/db.ts';
import { bodyJson, clientIp, HttpError, UUID_RE } from '../platform/http.ts';
import type { Tenant } from '../platform/tenancy.ts';
import { log } from '../platform/log.ts';
import { controlTx } from './control.ts';
import {
  emptyBrowserCounts,
  storefrontAudience,
  storefrontSessionCount,
  type BrowserCounts,
} from './analytics-audience.ts';
import { analyticsHost, analyticsSource } from './analytics-source.ts';
import { paidSources, type PaidSource } from './payment-analytics.ts';

// Privacy-first page views for Venduá's own surfaces (the marketing site, the merchant admin),
// plus the CRM's cross-store read of the storefront funnel (15-analytics.md). The collector keeps
// no cookie, IP or user agent. The site can supply its own random browser and session IDs.

export const WEB_PROPERTIES = ['site', 'admin'] as const;
export type WebProperty = (typeof WEB_PROPERTIES)[number];
export const REPORT_DAYS = [7, 30, 90] as const;
export type ReportDays = (typeof REPORT_DAYS)[number];

const TZ = 'America/Sao_Paulo';
const ID = /^[A-Za-z0-9_-]{8,64}$/;
const BOT_UA =
  /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|externalhit|curl|wget|python|go-http|node-fetch|axios|playwright|puppeteer/i;

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ });
/** Brazil's calendar day, YYYY-MM-DD. */
export const brDay = (d = new Date()) => dayFmt.format(d);

/** Route shape, not the address: ids, phones and order numbers become `:id`; query and hash go. */
export function normalizePath(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.length > 400) return null;
  const segs = raw
    .split(/[?#]/)[0]!
    .split('/')
    .map((seg) => {
      let s: string;
      try {
        s = decodeURIComponent(seg);
      } catch {
        return ':id';
      }
      if (/\d{4,}|@|^[0-9a-f-]{20,}$/i.test(s)) return ':id';
      return s.toLowerCase().replace(/[^a-z0-9:_.~-]/g, '');
    });
  return segs.join('/').slice(0, 200) || '/';
}

const CTA_ACTIONS = new Set(['header', 'pitch', 'closing', 'night', 'plan']);
const FORM_ACTIONS = new Set(['contact', 'partner']);

export const deviceOf = (w: unknown) =>
  typeof w !== 'number' || !(w > 0)
    ? 'desktop'
    : w < 640
      ? 'mobile'
      : w < 1024
        ? 'tablet'
        : 'desktop';

/** The day's salt; the DB picks the day, so every replica gets the same. Cached only once the
 *  DB's day matches this clock's, so a replica that crosses midnight first keeps asking. */
let salt: { day: string; value: string } | null = null;
async function daySalt(sql: Sql): Promise<{ day: string; value: string }> {
  if (salt?.day === brDay()) return salt;
  const row = (
    await sql<{ day: string; salt: string }[]>`select day::text, salt from web_analytics_salt()`
  )[0]!;
  const fresh = { day: row.day, value: row.salt };
  if (row.day === brDay()) salt = fresh;
  return fresh;
}

/** A visitor for one day: unlinkable to another day's once that day's salt is deleted. */
export const visitorHash = (salt: string, property: string, ip: string, userAgent: string) =>
  createHash('sha256').update(`${salt}|${property}|${ip}|${userAgent}`).digest('hex').slice(0, 16);

export interface CollectInput {
  body: Record<string, unknown>;
  ip: string;
  userAgent: string;
  /** the page's own host — a referrer from it is internal navigation, not a source */
  host: string;
}

/** Records one page view; false when it was dropped (a bot, a replayed beacon). */
export async function collectPageview(sql: Sql, input: CollectInput): Promise<boolean> {
  const b = input.body;
  const isAction = b.p === 'site_action';
  const property = isAction ? 'site' : b.p;
  if (!WEB_PROPERTIES.includes(property as WebProperty))
    throw new HttpError(400, 'BAD_REQUEST', `p must be one of ${WEB_PROPERTIES.join(', ')}`);
  const beaconId = typeof b.id === 'string' ? b.id : '';
  if (!ID.test(beaconId)) throw new HttpError(400, 'BAD_REQUEST', 'id must be 8–64 url-safe chars');
  const path = normalizePath(b.path);
  if (!path) throw new HttpError(400, 'BAD_REQUEST', 'path must start with / (≤ 400 chars)');
  if (!input.userAgent || BOT_UA.test(input.userAgent)) return false;

  const event = isAction ? b.event : 'page_view';
  const action = isAction && typeof b.action === 'string' ? b.action : null;
  if (
    isAction &&
    (!action ||
      !(event === 'cta_click' ? CTA_ACTIONS : event === 'form_submit' ? FORM_ACTIONS : null)?.has(
        action,
      ))
  )
    throw new HttpError(400, 'BAD_REQUEST', 'unknown site action');
  const self = analyticsHost(input.host.split(':')[0]);
  const u = (b.utm && typeof b.utm === 'object' ? b.utm : {}) as Record<string, unknown>;
  const source = isAction ? null : analyticsSource({ ...u, referrer: b.ref }, self);
  const { day, value } = await daySalt(sql);
  const suppliedId = (id: unknown) => (typeof id === 'string' && UUID_RE.test(id) ? id : null);
  const visitorId = property === 'site' ? suppliedId(b.visitorId) : null;
  const sessionId = visitorId ? suppliedId(b.sessionId) : null;
  const visitor = visitorId
    ? visitorHash(value, 'site', visitorId.toLowerCase(), '')
    : visitorHash(value, property as string, input.ip, input.userAgent);
  // a plain insert: ON CONFLICT and RETURNING both need to read the table, which the collector's
  // role can't (RLS) — a replayed beacon is the unique violation instead
  try {
    await sql`
      insert into web_analytics_events
        (beacon_id, property, day, path, referrer, utm_source, utm_medium, utm_campaign, device,
         visitor, visitor_id, session_id, event_name, action)
      values (${beaconId}, ${property as string}, ${day}::date, ${path},
        ${source?.referrer ?? null}, ${source?.source ?? null}, ${source?.medium ?? null},
        ${source?.campaign ?? null}, ${deviceOf(b.w)}, ${visitor}, ${visitorId}, ${sessionId},
        ${event as string}, ${action})
    `;
    return true;
  } catch (err) {
    if ((err as { code?: string }).code === '23505') return false;
    throw err;
  }
}

/** Fixed window per client IP, in memory — the collector has no store to key a tenant limit by. */
function ipLimiter(max: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  let nextSweep = 0;
  return (ip: string) => {
    const now = Date.now();
    if (now >= nextSweep) {
      nextSweep = now + windowMs;
      for (const [k, b] of hits) if (b.resetAt <= now) hits.delete(k);
    }
    const b = hits.get(ip);
    if (!b || b.resetAt <= now) hits.set(ip, { count: 1, resetAt: now + windowMs });
    else if (++b.count > max) return false;
    return true;
  };
}

// ── reports (the CRM) ──────────────────────────────────────────────────────────

export interface WebReport {
  property: WebProperty;
  days: ReportDays;
  totals: { visitors: number; pageviews: number; prevVisitors: number; prevPageviews: number };
  audience: (BrowserCounts & { sessions: number }) | null;
  series: { day: string; visitors: number; pageviews: number }[];
  pages: { path: string; visitors: number; pageviews: number }[];
  referrers: { referrer: string; visitors: number }[];
  campaigns: {
    source: string;
    medium: string;
    campaign: string;
    visitors: number;
    signups: number;
    activated: number;
  }[];
  actions: { event: string; action: string; path: string; count: number }[];
  devices: { device: string; visitors: number }[];
}

export async function webReport(
  sql: Sql,
  property: WebProperty,
  days: ReportDays,
): Promise<WebReport> {
  const today = brDay();
  return controlTx(sql, async (tx) => {
    const since = tx`${today}::date - ${days - 1}::int`;
    const ev = tx`web_analytics_events where property = ${property} and day >= ${since}
      and day <= ${today}::date and event_name = 'page_view'`;
    const [series, prev, pages, referrers, campaigns, devices, audience, actions] =
      await Promise.all([
        tx<WebReport['series']>`
        select d::date::text as day,
          coalesce(count(distinct e.visitor), 0)::int as visitors,
          count(e.id)::int as pageviews
        from generate_series(${since}, ${today}::date, interval '1 day') d
        left join web_analytics_events e
          on e.property = ${property} and e.day = d::date and e.event_name = 'page_view'
        group by d order by d
      `,
        tx<{ visitors: number; pageviews: number }[]>`
        select coalesce(sum(v), 0)::int as visitors, coalesce(sum(n), 0)::int as pageviews from (
          select count(distinct visitor) as v, count(*) as n from web_analytics_events
          where property = ${property} and day >= ${since} - ${days}::int and day < ${since}
            and event_name = 'page_view'
          group by day
        ) x
      `,
        tx<WebReport['pages']>`
        select path, count(distinct (day, visitor))::int as visitors, count(*)::int as pageviews
        from ${ev} group by path order by pageviews desc, path limit 10
      `,
        tx<WebReport['referrers']>`
        -- one source per visitor-day: the first referrer they arrived with, direct only if none
        select coalesce(src, '') as referrer, count(*)::int as visitors from (
          select (array_agg(referrer order by at, id) filter (where referrer is not null))[1] as src
          from ${ev} group by day, visitor
        ) v group by 1 order by visitors desc, 1 limit 10
      `,
        tx<WebReport['campaigns']>`
        with visits as (
          select coalesce(utm_source, referrer) as source, coalesce(utm_medium, '') as medium,
            coalesce(utm_campaign, '') as campaign, count(distinct (day, visitor))::int as visitors
          from ${ev} and coalesce(utm_source, referrer) is not null
          group by 1, 2, 3
        ), conversions as (
          select coalesce(p.signup_attribution->>'source', p.signup_attribution->>'referrer') as source,
            coalesce(p.signup_attribution->>'medium', '') as medium,
            coalesce(p.signup_attribution->>'campaign', '') as campaign,
            count(*)::int as signups, count(a.tenant_id)::int as activated
          from provisionings p
          left join (select distinct tenant_id from store_order_days(${since})) a using (tenant_id)
          where ${property}::text = 'site' and p.source = 'signup'
            and p.signup_attribution is not null
            and p.created_at >= (${since})::timestamp at time zone ${TZ}
          group by 1, 2, 3
        )
        select source, medium, campaign, coalesce(visits.visitors, 0) as visitors,
          coalesce(conversions.signups, 0) as signups, coalesce(conversions.activated, 0) as activated
        from visits full join conversions using (source, medium, campaign)
        where source is not null
        order by visitors desc, signups desc, source, medium, campaign limit 20
      `,
        tx<WebReport['devices']>`
        -- one device per visitor-day (the first seen): a rotated phone isn't also a tablet
        select device, count(*)::int as visitors from (
          select (array_agg(device order by at, id))[1] as device
          from ${ev} group by day, visitor
        ) v group by device order by visitors desc
      `,
        property === 'site'
          ? tx<(BrowserCounts & { sessions: number })[]>`
          with browsers as (
            select visitor_id, min(day) as first_day, max(day) as last_day
            from web_analytics_events where property = ${property}
              and day between ${since} and ${today}::date and visitor_id is not null
            group by visitor_id
          ), traffic as (
            select count(distinct session_id)::int as sessions,
              count(*) filter (where visitor_id is null and event_name = 'page_view')::int as "unlinkedViews"
            from web_analytics_events where property = ${property}
              and day between ${since} and ${today}::date
          )
          select traffic.*, (select count(*)::int from browsers) as "uniqueVisitors",
            (select count(*)::int from browsers b where first_day <> last_day or exists (
              select 1 from web_analytics_events h
              where h.property = ${property} and h.visitor_id = b.visitor_id
                and h.day < ${since}
            )) as "returningVisitors"
          from traffic
        `
          : [],
        property === 'site'
          ? tx<WebReport['actions']>`
          select event_name as event, action, path, count(*)::int as count
          from web_analytics_events where property = 'site' and event_name <> 'page_view'
            and day between ${since} and ${today}::date
          group by 1, 2, 3 order by event, count desc, action, path
        `
          : [],
      ]);
    return {
      property,
      days,
      totals: {
        // a visitor is unique per day: a range counts visitor-days
        visitors: series.reduce((t, d) => t + d.visitors, 0),
        pageviews: series.reduce((t, d) => t + d.pageviews, 0),
        prevVisitors: prev[0]?.visitors ?? 0,
        prevPageviews: prev[0]?.pageviews ?? 0,
      },
      series,
      pages,
      referrers,
      campaigns,
      actions,
      devices,
      audience: audience[0] ?? null,
    };
  });
}

interface Funnel {
  /** browsing sessions (legacy beacons supplied a tab ID) */
  sessions: number;
  pageviews: number;
  carts: number;
  checkouts: number;
  /** checkouts that placed an order — the funnel's last step */
  ordered: number;
  paid: number;
  /** orders from the orders table (every channel), cancelled and refunded left out */
  orders: number;
  revenueCents: number;
}
export interface StorefrontReport {
  days: ReportDays;
  totals: Funnel & BrowserCounts & { stores: number; avgTicketCents: number | null };
  series: { day: string; sessions: number; orders: number }[];
  stores: (Funnel & BrowserCounts & { tenantId: string; slug: string; name: string })[];
  paidSources: PaidSource[];
}

/** The storefront funnel across every store (15-analytics "Platform-facing"): counts, no PII. */
export async function storefrontReport(sql: Sql, days: ReportDays): Promise<StorefrontReport> {
  const today = brDay();
  return controlTx(sql, async (tx) => {
    const firstDay = brDay(new Date(Date.parse(`${today}T12:00:00Z`) - (days - 1) * 86_400_000));
    const from = tx`${firstDay}::date`;
    // client clocks may run up to a day ahead (ingest accepts them): the window ends with today,
    // as the daily series does
    const inWindow = (at: PendingQuery<Row[]>) =>
      tx`${at} >= ${from}::timestamp at time zone ${TZ}
        and ${at} < (${today}::date + 1)::timestamp at time zone ${TZ}`;
    // `order_placed` is Core's and keyed by cart, so it counts as a step, never as a session
    const funnel = tx`
      ${storefrontSessionCount(tx)} as sessions,
      count(*) filter (where e.name = 'page_view')::int as pageviews,
      count(distinct e.session_id) filter (where e.name = 'add_to_cart')::int as carts,
      count(distinct e.session_id) filter (where e.name = 'checkout_start')::int as checkouts,
      count(distinct e.session_id) filter (where e.name = 'order_placed')::int as ordered,
      count(*) filter (where e.name = 'order_paid')::int as paid
    `;
    // money comes from the orders themselves, through an aggregate-only definer function
    const od = tx`store_order_days(${from})`;
    const [totals, orderTotals, sessionDays, orderDays, stores, audience, sources] =
      await Promise.all([
        tx<Omit<Funnel, 'orders' | 'revenueCents'>[]>`
        select ${funnel} from analytics_events e where ${inWindow(tx`e.at`)}
      `,
        tx<
          { orders: number; revenueCents: string; avgTicketCents: number | null; stores: number }[]
        >`
        select coalesce(sum(orders), 0)::int as orders,
          coalesce(sum(revenue_cents), 0)::bigint as "revenueCents",
          round(sum(revenue_cents)::numeric / nullif(sum(orders), 0))::int as "avgTicketCents",
          (select count(*) from (
            select tenant_id from analytics_events where ${inWindow(tx`at`)}
            union select tenant_id from ${od}
          ) x)::int as stores
        from ${od}
      `,
        tx<{ day: string; sessions: number }[]>`
        select d::date::text as day,
          ${storefrontSessionCount(tx)} as sessions
        from generate_series(${from}, ${today}::date, interval '1 day') d
        left join analytics_events e
          on e.at >= d::timestamp at time zone ${TZ}
          and e.at < (d + interval '1 day')::timestamp at time zone ${TZ}
        group by d order by d
      `,
        tx<{ day: string; orders: number }[]>`
        select day::text, sum(orders)::int as orders from ${od} group by day
      `,
        tx<
          (Omit<Funnel, 'revenueCents'> & {
            revenueCents: string;
            tenantId: string;
            slug: string;
            name: string;
          })[]
        >`
        with ev as (
          select e.tenant_id, ${funnel} from analytics_events e
          where ${inWindow(tx`e.at`)} group by e.tenant_id
        ), o as (
          select tenant_id, sum(orders)::int as orders, sum(revenue_cents)::bigint as revenue
          from ${od} group by tenant_id
        )
        select t.id as "tenantId", t.slug, t.name,
          coalesce(ev.sessions, 0) as sessions, coalesce(ev.pageviews, 0) as pageviews,
          coalesce(ev.carts, 0) as carts, coalesce(ev.checkouts, 0) as checkouts,
          coalesce(ev.ordered, 0) as ordered, coalesce(ev.paid, 0) as paid,
          coalesce(o.orders, 0) as orders,
          coalesce(o.revenue, 0) as "revenueCents"
        from ev full join o using (tenant_id)
        join tenants t on t.id = tenant_id
        order by sessions desc, orders desc, t.slug limit 100
      `,
        storefrontAudience(tx, TZ, firstDay, today),
        paidSources(tx, TZ, firstDay, today),
      ]);
    const ordersOn = new Map(orderDays.map((d) => [d.day, d.orders]));
    const o = orderTotals[0]!;
    const audienceByStore = new Map(audience.map((row) => [row.tenantId, row]));
    const audienceTotals = audience.reduce(
      (sum, row) => ({
        uniqueVisitors: sum.uniqueVisitors + row.uniqueVisitors,
        returningVisitors: sum.returningVisitors + row.returningVisitors,
        unlinkedViews: sum.unlinkedViews + row.unlinkedViews,
      }),
      emptyBrowserCounts,
    );
    return {
      days,
      totals: {
        ...totals[0]!,
        ...audienceTotals,
        orders: o.orders,
        revenueCents: Number(o.revenueCents),
        avgTicketCents: o.avgTicketCents,
        stores: o.stores,
      },
      series: sessionDays.map((d) => ({ ...d, orders: ordersOn.get(d.day) ?? 0 })),
      paidSources: sources,
      stores: stores.map((r) => ({
        ...(audienceByStore.get(r.tenantId) ?? emptyBrowserCounts),
        ...r,
        revenueCents: Number(r.revenueCents),
      })),
    };
  });
}

/** The admin's signup questions, in order (apps/admin signup/progress.ts): each is sent as a page
 *  view of `/admin/comecar/<step>`, so drop-off is read from the same anonymous counts. */
export const SIGNUP_STEPS = ['loja', 'voce', 'codigo', 'pagamento', 'pronto'] as const;
/** The onboarding's screens, in order (apps/admin onboarding/flow.ts), as `/admin/bem-vindo/<step>`
 *  ('importar' is the detour from the first screen to bring a menu from another app). */
export const SETUP_STEPS = [
  'cara',
  'importar',
  'atendimento',
  'pagamento',
  'cardapio',
  'pronto',
] as const;

export interface SignupReport {
  days: ReportDays;
  /** visitor-days on the marketing site: the top of the funnel */
  siteVisitors: number;
  signup: { step: string; visitors: number }[];
  setup: { step: string; visitors: number }[];
  /** stores created by self-serve signup in the window, and how far each got */
  stores: {
    created: number;
    trialing: number;
    paid: number;
    firstOrder: number;
    /** median whole days from the store's creation to its first order, null with none */
    medianDaysToFirstOrder: number | null;
  };
}

/** Where merchants stop between the site and the first sale: anonymous step views, then stores. */
export async function signupReport(sql: Sql, days: ReportDays): Promise<SignupReport> {
  const today = brDay();
  return controlTx(sql, async (tx) => {
    const since = tx`(${today}::date - ${days - 1}::int)`;
    const stepCounts = (prefix: string, steps: readonly string[]) => tx<
      { step: string; visitors: number }[]
    >`
      -- a step nobody reached joins one all-null row, and (null, null) is a value to count(distinct)
      select s.step, count(distinct (e.day, e.visitor)) filter (where e.visitor is not null)::int as visitors
      from unnest(${steps as string[]}::text[]) with ordinality s(step, n)
      left join web_analytics_events e on e.property = 'admin' and e.day >= ${since}
        and e.path = ${prefix} || s.step
      group by s.step, s.n order by s.n
    `;
    const [site, signup, setup, stores] = await Promise.all([
      tx<{ visitors: number }[]>`
        select coalesce(sum(v), 0)::int as visitors from (
          select count(distinct visitor) as v from web_analytics_events
          where property = 'site' and day >= ${since} and event_name = 'page_view' group by day
        ) x
      `,
      stepCounts('/admin/comecar/', SIGNUP_STEPS),
      stepCounts('/admin/bem-vindo/', SETUP_STEPS),
      tx<SignupReport['stores'][]>`
        with t as (
          select p.tenant_id, (p.created_at at time zone ${TZ})::date as day from provisionings p
          where p.source = 'signup' and p.created_at >= ${since}::timestamp at time zone ${TZ}
        ), first_order as (
          select o.tenant_id, min(o.day) as day from store_order_days(${since}) o
          join t using (tenant_id) group by o.tenant_id
        )
        select count(*)::int as created,
          count(*) filter (where exists (
            select 1 from subscriptions s where s.tenant_id = t.tenant_id and s.trial_ends_at is not null
          ))::int as trialing,
          count(*) filter (where exists (
            select 1 from invoices i where i.tenant_id = t.tenant_id and i.status = 'paid'
          ))::int as paid,
          (select count(*) from first_order)::int as "firstOrder",
          (select percentile_disc(0.5) within group (order by f.day - t2.day)
            from first_order f join t t2 using (tenant_id))::int as "medianDaysToFirstOrder"
        from t
      `,
    ]);
    return { days, siteVisitors: site[0]?.visitors ?? 0, signup, setup, stores: stores[0]! };
  });
}

/** Hourly expiry (salts past their day, page views past 13 months), whatever the traffic. */
export function startWebAnalyticsJobs(sql: Sql): () => void {
  const run = () =>
    void sql`select web_analytics_prune()`.catch((err: unknown) =>
      log.warn({ err, mod: 'web-analytics' }, 'prune failed'),
    );
  const first = setTimeout(run, 30_000);
  const every = setInterval(run, 60 * 60_000);
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}

// ── routes ─────────────────────────────────────────────────────────────────────

export function mountWebAnalytics(o: {
  app: Hono<{ Variables: { tenant: Tenant } }>;
  sql: Sql;
  controlGate: (c: Context) => void;
  trustProxy: boolean;
  proxyHops: number;
}) {
  const { app, sql, controlGate } = o;
  const allow = ipLimiter(120, 60_000);

  // Public, reached through the site's and the admin's own nginx (first-party, same origin).
  app.post('/analytics/v1/collect', async (c) => {
    const ip = clientIp(c, { trustForwardedFor: o.trustProxy, proxyHops: o.proxyHops });
    if (!allow(ip)) throw new HttpError(429, 'RATE_LIMITED', 'too many requests — retry later');
    const body = await bodyJson(c, 2048);
    // a browser asking not to be tracked isn't counted at all
    if (c.req.header('sec-gpc') === '1' || c.req.header('dnt') === '1')
      return c.json({ accepted: false }, 202);
    const accepted = await collectPageview(sql, {
      body,
      ip,
      userAgent: (c.req.header('user-agent') ?? '').slice(0, 400),
      host:
        (o.trustProxy ? c.req.header('x-forwarded-host') : undefined) ?? c.req.header('host') ?? '',
    });
    return c.json({ accepted }, 202);
  });

  const days = (c: Context): ReportDays => {
    const d = Number(c.req.query('days') ?? '30');
    if (!REPORT_DAYS.includes(d as ReportDays))
      throw new HttpError(422, 'BAD_REQUEST', `days must be one of ${REPORT_DAYS.join(', ')}`);
    return d as ReportDays;
  };

  app.get('/control/v1/analytics/web', async (c) => {
    controlGate(c);
    const p = c.req.query('property') ?? 'site';
    if (!WEB_PROPERTIES.includes(p as WebProperty))
      throw new HttpError(
        422,
        'BAD_REQUEST',
        `property must be one of ${WEB_PROPERTIES.join(', ')}`,
      );
    c.header('cache-control', 'no-store');
    return c.json(await webReport(sql, p as WebProperty, days(c)));
  });

  app.get('/control/v1/analytics/signup', async (c) => {
    controlGate(c);
    c.header('cache-control', 'no-store');
    return c.json(await signupReport(sql, days(c)));
  });

  app.get('/control/v1/analytics/storefronts', async (c) => {
    controlGate(c);
    c.header('cache-control', 'no-store');
    return c.json(await storefrontReport(sql, days(c)));
  });
}
