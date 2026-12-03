import { mountFreio } from './routes-freio.ts';
import { mountBundleManifest } from './app-bundle.ts';
import { mountParty } from './routes-party.ts';
import { mountShopperPlansAdmin } from './routes-plans.ts';
import type { Context, Hono } from 'hono';
import { planAccess } from '../modules/billing/plans.ts';
import { streamSSE } from 'hono/streaming';
import { withTenant, type Sql } from '../platform/db.ts';
import {
  HttpError,
  UUID_RE,
  bodyJson,
  checkKey,
  clientIp,
  idempotencyFingerprint,
  windowCounter,
} from '../platform/http.ts';
import type { Tenant } from '../platform/tenancy.ts';
import { recordStaffEventTx } from '../modules/staff-events.ts';
import { audit } from './audit.ts';
import {
  adminGate,
  clearAdminCookie,
  createSession,
  forgetGate,
  issueSession,
  membershipsFor,
  membershipsOf,
  pickerToken,
  readPickerToken,
  revokeSession,
  sessionAlive,
  sessionDevice,
  sessionStores,
  sessionValue,
  startEmailChange,
  startEmailLink,
  startOtp,
  validAdminEmail,
  validAdminPhone,
  verifyEmailLink,
  verifyOtp,
  type Membership,
  type OtpSender,
  type Verified,
} from './auth.ts';
import {
  type AdminApp,
  type AdminCtx,
  type AdminDeps,
  type Merchant,
  type MerchantNotify,
  type Role,
  isObj,
  need,
  optText,
  text,
} from './context.ts';
import { emitAdminTx, type AdminHub } from './live.ts';
import { activeCarts, type PresenceTracker } from '../modules/presence.ts';
import { mountPaymentsPublic } from '../modules/payments/routes-public.ts';
import type { PaymentProvider } from '../modules/payments/provider.ts';
import { mountSignup } from '../modules/billing/routes-signup.ts';
import { mountPrintAgent } from '../modules/printing/agent-routes.ts';
import { publicIncidents, statusProbeHosts } from '../modules/incidents.ts';
import { consumeDemoLink } from '../modules/fleet/demo.ts';
import { mountImports } from '../modules/menu-import/routes.ts';
import { mountAccount } from './routes-account.ts';
import { mountDomains } from './routes-domains.ts';
import { mountAppearance } from './routes-appearance.ts';
import { mountCatalog } from './routes-catalog.ts';
import { mountCopilot } from './routes-copilot.ts';
import { mountCustomers } from './routes-customers.ts';
import { mountHome } from './routes-home.ts';
import { mountKitchen } from './routes-kitchen.ts';
import { mountPdv } from './routes-pdv.ts';
import { mountVendedor } from './routes-vendedor.ts';
import { mountSpeech } from './routes-speech.ts';
import { AGENT_NAME } from '../vendedor/settings.ts';
import { mountMarketing } from './routes-marketing.ts';
import { mountOnboarding } from './routes-onboarding.ts';
import { mountOrders } from './routes-orders.ts';
import { mountPayments } from './routes-payments.ts';
import { mountInsumos } from './routes-insumos.ts';
import { mountReports } from './routes-reports.ts';
import { mountStock } from './routes-stock.ts';
import { mountStore } from './routes-store.ts';
import { mountTeam } from './routes-team.ts';
import { mountWhatsapp } from './routes-whatsapp.ts';
import { mountPrinting } from './routes-print.ts';
import {
  MEDIA_QUOTA_BYTES,
  mediaBytesUsed,
  processedBytes,
  processImage,
  sniffImage,
} from './media.ts';
import { isPushEndpoint, pushServiceLabel, vapidPublicKey } from './webpush.ts';
import { alertTargets, recordDelivery, recordPushAttempt, sendAlert } from './workers.ts';
import { nativePushConfigured } from './nativepush.ts';
import { getIntegration } from '../modules/integrations.ts';
import { waIdentity } from '../crm/channels/whatsapp.ts';
import { storeOrigin } from '../platform/store-origin.ts';

export interface MountAdminOpts {
  app: Hono<{ Variables: { tenant: Tenant } }>;
  admin: AdminApp;
  sql: Sql;
  sessionSecret: string;
  hub: AdminHub;
  presence: PresenceTracker;
  trustProxy: boolean;
  /** trusted proxies beyond the client's own X-Forwarded-For entry (VENDUA_PROXY_HOPS) */
  proxyHops: number;
  otpSender: OtpSender;
  idempotency: AdminDeps['idempotency'];
  storeDomain: string;
  provider: PaymentProvider;
  notify: MerchantNotify;
  publicOrigin: (c: Context) => string;
  geocode: AdminDeps['geocode'];
  places: AdminDeps['places'];
  cepLookup: AdminDeps['cepLookup'];
  signupReady: AdminDeps['signupReady'];
  domains: AdminDeps['domains'];
  fleet: AdminDeps['fleet'];
  copilotMedia: AdminDeps['copilotMedia'];
}

const STREAM_HEARTBEAT_MS = 20_000;
const STREAM_MAX_MS = 30 * 60_000;
/** carts have no change signal — one cheap count per open admin stream */
const PRESENCE_POLL_MS = 20_000;
const MEDIA_MAX = 2 * 1024 * 1024;
const PUSH_SUBS_PER_USER = 10;

/** The merchant admin API (docs/merchant-admin.md). Mounted at /admin/v1. */
export function mountAdmin(o: MountAdminOpts) {
  const { admin, sql, sessionSecret, hub, presence } = o;
  const secure = (c: Context) =>
    c.req.url.startsWith('https://') ||
    (o.trustProxy && c.req.header('x-forwarded-proto') === 'https');

  // ── sign-in (pre-tenant) ─────────────────────────────────────────────────
  // one bucket per client IP for the whole auth surface — codes are the scarce thing
  const ipFlags = { trustForwardedFor: o.trustProxy, proxyHops: o.proxyHops };
  const authLimit = rateLimitByIp(20, ipFlags);

  admin.post('/auth/demo', authLimit, async (c) => {
    const { token } = await bodyJson(c, 1024);
    const session = await consumeDemoLink(sql, token);
    c.header('cache-control', 'no-store');
    return c.json({ signedIn: true, ...issueSession(c, session, secure(c)) });
  });

  admin.post('/auth/otp/start', authLimit, async (c) => {
    const body = await bodyJson(c);
    const phone = validAdminPhone(body.phone);
    if (!phone)
      throw new HttpError(422, 'INVALID_PHONE', 'type the phone with DDD', { field: 'phone' });
    return c.json(await startOtp(sql, phone, o.otpSender, clientIp(c, ipFlags)));
  });

  // one or several stores behind the verified phone/address: a session, or the picker
  const signInAs = async (c: Context, who: Verified, stores: Membership[]) => {
    if (stores.length === 1) {
      const sess = issueSession(
        c,
        await createSession(sql, stores[0]!, sessionDevice(c), who),
        secure(c),
      );
      return c.json({ signedIn: true, store: publicStore(stores[0]!), ...sess });
    }
    return c.json({
      signedIn: false,
      pickerToken: pickerToken(sessionSecret, who),
      stores: stores.map(publicStore),
    });
  };

  admin.post('/auth/otp/verify', authLimit, async (c) => {
    const body = await bodyJson(c);
    const phone = validAdminPhone(body.phone);
    const code = typeof body.code === 'string' ? body.code.replace(/\D/g, '') : '';
    if (!phone || !(await verifyOtp(sql, phone, code, clientIp(c, ipFlags))))
      throw new HttpError(422, 'INVALID_CODE', 'wrong or expired code', { field: 'code' });
    const stores = await membershipsFor(sql, phone);
    if (stores.length === 0)
      throw new HttpError(422, 'INVALID_CODE', 'wrong or expired code', { field: 'code' });
    return signInAs(c, { kind: 'phone', subject: phone }, stores);
  });

  // the fallback when the WhatsApp code doesn't arrive (no SMS): a one-time link by email
  const allowLinkPerEmail = windowCounter({ windowMs: 3_600_000, max: 10 });
  admin.post('/auth/email/start', authLimit, async (c) => {
    const body = await bodyJson(c);
    const email = validAdminEmail(body.email);
    if (!email)
      throw new HttpError(422, 'INVALID_EMAIL', 'type the email you use at the store', {
        field: 'email',
      });
    // the DB cap only sees addresses that got a link; this one also bounds the lookups
    if (!allowLinkPerEmail(email)) return c.json({ sent: true });
    const origin = o.publicOrigin(c);
    return c.json(
      await startEmailLink(
        sql,
        email,
        (token) => `${origin}/admin/entrar?link=${token}`,
        (to, link, linkId) =>
          o.notify.email(
            to,
            'Seu link para entrar na Venduá',
            `Toque no link para entrar no painel da sua loja:\n\n${link}\n\nEle vale por 15 minutos e funciona uma vez. Se não foi você que pediu, ignore este email.`,
            `admin-login-link:${linkId}`,
          ),
      ),
    );
  });

  // the member opened the link sent to the address they typed in Perfil: now it signs in
  const confirmEmail = (email: string, to: { tenantId: string; userId: string }) =>
    withTenant(sql, to.tenantId, async (tx) => {
      const cur = (
        await tx<{ name: string; email: string | null }[]>`
          select name, email from merchant_users
          where tenant_id = ${to.tenantId} and id = ${to.userId} and status = 'active'
            and pending_email = ${email}
          for update
        `
      )[0];
      if (!cur) return false;
      await tx`
        update merchant_users set email = pending_email, pending_email = null
        where tenant_id = ${to.tenantId} and id = ${to.userId}
      `;
      await audit(
        tx,
        to.tenantId,
        { userId: to.userId, name: cur.name },
        {
          action: 'me.email',
          entity: 'member',
          entityId: to.userId,
          summary: cur.email ? 'trocou o e-mail de acesso' : 'cadastrou um e-mail de acesso',
          before: { email: cur.email },
          after: { email },
        },
      );
      await emitAdminTx(tx, to.tenantId, 'team');
      return true;
    });

  admin.post('/auth/email/verify', authLimit, async (c) => {
    const body = await bodyJson(c);
    const link = await verifyEmailLink(sql, body.token);
    const email =
      link && (!link.change || (await confirmEmail(link.email, link.change))) ? link.email : null;
    const stores = email ? await membershipsOf(sql, { kind: 'email', subject: email }) : [];
    if (!email || stores.length === 0)
      throw new HttpError(422, 'INVALID_LINK', 'this link is used or expired — ask for a new one', {
        field: 'token',
      });
    return signInAs(c, { kind: 'email', subject: email }, stores);
  });

  admin.post('/auth/select', authLimit, async (c) => {
    const body = await bodyJson(c);
    const who = readPickerToken(sessionSecret, body.pickerToken);
    if (!who) throw new HttpError(401, 'UNAUTHENTICATED', 'sign in again');
    const m = (await membershipsOf(sql, who)).find((s) => s.tenant_id === body.storeId);
    if (!m) throw new HttpError(404, 'STORE_NOT_FOUND', 'store not found');
    const sess = issueSession(c, await createSession(sql, m, sessionDevice(c), who), secure(c));
    return c.json({ signedIn: true, store: publicStore(m), ...sess });
  });

  admin.post('/auth/logout', async (c) => {
    const { value, bearer } = sessionValue(c);
    const [tenantId, sessionId] = (value ?? '').split('.');
    if (tenantId && sessionId && UUID_RE.test(tenantId) && UUID_RE.test(sessionId))
      await revokeSession(sql, tenantId, sessionId).catch(() => undefined);
    if (!bearer) clearAdminCookie(c);
    return c.json({ ok: true });
  });

  // ── public, pre-session: Mercado Pago webhooks, self-serve signup ─────────
  const shared: Omit<AdminDeps, 'admin'> = {
    sql,
    sessionSecret,
    hub,
    idempotency: o.idempotency,
    storeDomain: o.storeDomain,
    provider: o.provider,
    notify: o.notify,
    publicOrigin: o.publicOrigin,
    geocode: o.geocode,
    places: o.places,
    cepLookup: o.cepLookup,
    signupReady: o.signupReady,
    domains: o.domains,
    fleet: o.fleet,
    copilotMedia: o.copilotMedia,
  };
  mountPaymentsPublic(admin, shared);
  mountSignup(admin, shared);
  // print agents: anonymous pairing, then their own device token — never the session cookie
  mountPrintAgent({
    admin,
    sql,
    idempotency: o.idempotency,
    publicOrigin: o.publicOrigin,
    trustProxy: o.trustProxy,
    proxyHops: o.proxyHops,
  });

  // the app's over-the-air bundle: asked before sign-in too, so a signed-out app updates
  mountBundleManifest(admin);

  // status.vendua.com.br's checker (apps/status) reads this from outside, every few minutes
  const statusLimit = rateLimitByIp(60, {
    trustForwardedFor: o.trustProxy,
    proxyHops: o.proxyHops,
  });
  admin.get('/status', statusLimit, async (c) => {
    c.header('cache-control', 'no-store');
    return c.json({
      incidents: await publicIncidents(sql),
      stores: await statusProbeHosts(sql, o.storeDomain),
    });
  });

  // ── everything below needs a session ─────────────────────────────────────
  admin.use('*', adminGate(sql, { trustProxy: o.trustProxy }));

  const deps: AdminDeps = { admin, ...shared };

  admin.get('/session', async (c) => {
    const tenant = c.get('tenant');
    const m = c.get('merchant');
    // the session's stores and the store's own reads run side by side, the latter in one batch
    const [{ stores }, { settings, url, plan, agent }] = await Promise.all([
      sessionStores(sql, tenant.id, m.sessionId, currentMembership(c)),
      withTenant(sql, tenant.id, async (tx) => {
        const [url, plan, [settings], [agent]] = await Promise.all([
          storeOrigin(tx, tenant, o.storeDomain),
          // which screens open and which show the plan that has them (ADR 0032)
          planAccess(tx, tenant.id),
          tx<
            {
              logo_url: string | null;
              prefs: Record<string, unknown>;
              email: string | null;
              pending_email: string | null;
              dua_whatsapp_managers: boolean | null;
            }[]
          >`
            select s.logo_url, u.prefs, u.email, u.pending_email, s.dua_whatsapp_managers from merchant_users u
              left join store_settings s on s.tenant_id = u.tenant_id
            where u.id = ${m.userId}
          `,
          // the nav: Duá's tab and its "precisa de você" badge (sales-agent-ux §2)
          tx<{ enabled: boolean; waiting: number }[]>`
            select coalesce(a.enabled, false) as enabled,
              (select count(*) from shopper_threads t where t.tenant_id = ${tenant.id}
                 and t.waiting_since is not null and t.owner <> 'muted' and t.channel = 'whatsapp')::int as waiting
            from (select 1) one left join store_agent a on a.tenant_id = ${tenant.id}
          `,
        ]);
        return { url, plan, settings, agent };
      }),
    ]);
    return c.json({
      user: {
        id: m.userId,
        name: m.name,
        phone: m.phone,
        role: m.role,
        email: settings?.email ?? null,
        // typed in Perfil, waiting for its link to be opened
        pendingEmail: settings?.pending_email ?? null,
        prefs: settings?.prefs ?? {},
      },
      store: {
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        logoUrl: settings?.logo_url ?? null,
        url,
      },
      plan,
      stores: stores.map(publicStore),
      // web push (VAPID) and the app's native alerts, each on when its keys are set
      push: { publicKey: vapidPublicKey(), ...nativePushConfigured() },
      // "falar com a Venduá" (Ajuda); unset = the page offers the in-app message only
      support: { whatsapp: process.env.VENDUA_SUPPORT_WHATSAPP?.replace(/\D/g, '') || null },
      vendedor: {
        // on in the bar only while the plan opens it too (ADR 0032)
        enabled: (agent?.enabled ?? false) && plan.features.vendedor,
        name: AGENT_NAME,
        waiting: agent?.waiting ?? 0,
      },
      // Perfil's "Duá pelo WhatsApp": owners and managers on a plan with the copilot
      duaWhatsapp:
        (m.role === 'owner' || m.role === 'manager') && plan.features.copilot
          ? {
              number: waIdentity()?.phone?.replace(/\D/g, '') || null,
              allowed: m.role === 'owner' || (settings?.dua_whatsapp_managers ?? true),
            }
          : null,
    });
  });

  // switch store without re-entering a code: only to stores behind what this session proved
  admin.post('/session/switch', async (c) => {
    const m = c.get('merchant');
    const body = await bodyJson(c);
    const { proof, stores } = await sessionStores(
      sql,
      c.get('tenant').id,
      m.sessionId,
      currentMembership(c),
    );
    const target = stores.find((s) => s.tenant_id === body.storeId);
    if (!target) throw new HttpError(404, 'STORE_NOT_FOUND', 'store not found');
    const next = await createSession(sql, target, sessionDevice(c), proof);
    const previous = c.get('tenant').id;
    if (target.tenant_id !== previous) {
      // Once the switch succeeds, retire this device's alerts in the previous store.
      await withTenant(sql, previous, async (tx) => {
        await tx`delete from push_subscriptions where tenant_id = ${previous} and session_id = ${m.sessionId}`;
        await tx`delete from push_devices where tenant_id = ${previous} and session_id = ${m.sessionId}`;
      });
    }
    return c.json({
      signedIn: true,
      store: publicStore(target),
      ...issueSession(c, next, secure(c)),
    });
  });

  admin.patch('/me', async (c) => {
    const m = c.get('merchant');
    const tenant = c.get('tenant');
    let confirm = null as string | null;
    const res = await o.idempotency(sql, async (c, tx) => {
      const body = await bodyJson(c);
      const name = body.name === undefined ? undefined : text(body.name, 'name', 80, 1);
      const typed = optText(body.email, 'email', 200);
      const email = typed ? validAdminEmail(typed) : typed;
      if (email === null && typed)
        throw new HttpError(422, 'BAD_REQUEST', 'email looks wrong', { field: 'email' });
      let prefs: Record<string, unknown> | undefined;
      if (body.prefs !== undefined) {
        if (!isObj(body.prefs) || JSON.stringify(body.prefs).length > 2000)
          throw new HttpError(422, 'BAD_REQUEST', 'prefs must be a small object');
        prefs = pickPrefs(body.prefs);
      }
      const cur = (
        await tx<{ email: string | null }[]>`
          select email from merchant_users where tenant_id = ${tenant.id} and id = ${m.userId} for update
        `
      )[0]!;
      // the address is a sign-in factor: a new one waits for its link; removing one is immediate
      const same = email && cur.email?.toLowerCase() === email;
      const pending = email && !same ? email : null;
      const row = (
        await tx<
          {
            id: string;
            name: string;
            email: string | null;
            pendingEmail: string | null;
            prefs: unknown;
          }[]
        >`
          update merchant_users set
            name = ${name ?? tx`name`},
            email = ${email === null ? null : tx`email`},
            pending_email = ${email === undefined ? tx`pending_email` : pending},
            prefs = ${prefs ? tx`prefs || ${tx.json(prefs as never)}` : tx`prefs`}
          where tenant_id = ${tenant.id} and id = ${m.userId}
          returning id, name, email, pending_email as "pendingEmail", prefs
        `
      )[0]!;
      if (email === null && cur.email)
        await audit(tx, tenant.id, m, {
          action: 'me.email',
          entity: 'member',
          entityId: m.userId,
          summary: 'removeu o e-mail de acesso',
          before: { email: cur.email },
          after: { email: null },
        });
      confirm = pending;
      await emitAdminTx(tx, tenant.id, 'team');
      return { status: 200, body: { user: row } };
    })(c);
    if (!confirm || res.status !== 200) return res;
    const origin = o.publicOrigin(c);
    const out = await startEmailChange(
      sql,
      { tenantId: tenant.id, userId: m.userId, email: confirm },
      (token) => `${origin}/admin/entrar?link=${token}`,
      (to, link, linkId) =>
        o.notify.email(
          to,
          'Confirme seu email na Venduá',
          `${m.name}, toque no link para confirmar este email no painel da ${tenant.name}:\n\n${link}\n\nEle vale por 15 minutos e funciona uma vez. Depois disso, você também pode entrar com este email. Se não foi você que pediu, ignore este email.`,
          `admin-email-change:${linkId}`,
        ),
    );
    const { user } = (await res.json()) as { user: unknown };
    return c.json({
      user,
      emailConfirmation: out.sent ? 'sent' : 'rate_limited',
      ...(out.devLink ? { devLink: out.devLink } : {}),
    });
  });

  admin.get('/me/sessions', async (c) => {
    const m = c.get('merchant');
    const tenant = c.get('tenant');
    const rows = await withTenant(
      sql,
      tenant.id,
      (tx) => tx<{ id: string; user_agent: string; created_at: string; last_seen_at: string }[]>`
        select id, user_agent, created_at, last_seen_at from merchant_sessions
        where tenant_id = ${tenant.id} and user_id = ${m.userId} and revoked_at is null and expires_at > now()
        order by last_seen_at desc limit 20
      `,
    );
    return c.json({
      sessions: rows.map((r) => ({
        id: r.id,
        device: r.user_agent,
        createdAt: r.created_at,
        lastSeenAt: r.last_seen_at,
        current: r.id === m.sessionId,
      })),
    });
  });

  admin.delete('/me/sessions/:id', async (c) => {
    const m = c.get('merchant');
    const tenant = c.get('tenant');
    const id = c.req.param('id');
    if (!UUID_RE.test(id)) throw new HttpError(400, 'BAD_REQUEST', 'id must be a uuid');
    return o.idempotency(sql, async (_c, tx) => {
      await tx`
        update merchant_sessions set revoked_at = now()
        where tenant_id = ${tenant.id} and user_id = ${m.userId} and id = ${id}
      `;
      // the device it ended stops getting the store's pushes too
      await tx`
        delete from push_subscriptions
        where tenant_id = ${tenant.id} and user_id = ${m.userId}
          and (session_id = ${id} or session_id is null)
      `;
      await tx`
        delete from push_devices
        where tenant_id = ${tenant.id} and user_id = ${m.userId} and session_id = ${id}
      `;
      forgetGate();
      return { status: 200, body: { ok: true } };
    })(c);
  });

  // ── web push ─────────────────────────────────────────────────────────────
  admin.post('/push/subscribe', async (c) => {
    const m = c.get('merchant');
    const tenant = c.get('tenant');
    return o.idempotency(sql, async (c, tx) => {
      const body = await bodyJson(c);
      const endpoint = text(body.endpoint, 'endpoint', 1000, 10);
      if (!isPushEndpoint(endpoint))
        throw new HttpError(422, 'BAD_REQUEST', 'endpoint is not a browser push service', {
          field: 'endpoint',
        });
      const keys = isObj(body.keys) ? body.keys : {};
      const p256dh = text(keys.p256dh, 'keys.p256dh', 200, 20);
      const auth = text(keys.auth, 'keys.auth', 100, 8);
      await tx`
        insert into push_subscriptions (tenant_id, user_id, session_id, endpoint, p256dh, auth)
        values (${tenant.id}, ${m.userId}, ${m.sessionId}, ${endpoint}, ${p256dh}, ${auth})
        on conflict (tenant_id, endpoint) do update set user_id = excluded.user_id,
          session_id = excluded.session_id, p256dh = excluded.p256dh, auth = excluded.auth,
          last_error = null
      `;
      // a browser re-subscribes with a fresh endpoint now and then: keep the newest few
      await tx`
        delete from push_subscriptions where id in (
          select id from push_subscriptions
          where tenant_id = ${tenant.id} and user_id = ${m.userId}
          order by created_at desc, id offset ${PUSH_SUBS_PER_USER}
        )
      `;
      return { status: 201, body: { subscribed: true } };
    })(c);
  });

  admin.post('/push/unsubscribe', async (c) => {
    const tenant = c.get('tenant');
    return o.idempotency(sql, async (c, tx) => {
      const body = await bodyJson(c);
      const endpoint = text(body.endpoint, 'endpoint', 1000);
      await tx`delete from push_subscriptions where tenant_id = ${tenant.id} and endpoint = ${endpoint}`;
      return { status: 200, body: { subscribed: false } };
    })(c);
  });

  // a subscription saved before pushes were tied to a session (null session_id) is claimed by
  // the device's next sign-in: until then, ending any of the member's sessions drops it
  admin.post('/push/rebind', async (c) => {
    const m = c.get('merchant');
    const tenant = c.get('tenant');
    return o.idempotency(sql, async (c, tx) => {
      const body = await bodyJson(c);
      const endpoint = text(body.endpoint, 'endpoint', 1000);
      const rows = await tx`
        update push_subscriptions set session_id = ${m.sessionId}
        where tenant_id = ${tenant.id} and user_id = ${m.userId} and endpoint = ${endpoint}
          and session_id is null
        returning id
      `;
      return { status: 200, body: { rebound: rows.length > 0 } };
    })(c);
  });

  // ── the app's native alerts (ADR 0044 §5) ─────────────────────────────────
  // one row per installed app, tied to the session that turned it on: signing out, "encerrar
  // sessão" or leaving the team deletes it with the session
  admin.post('/push/devices', async (c) => {
    const m = c.get('merchant');
    const tenant = c.get('tenant');
    return o.idempotency(sql, async (c, tx) => {
      const body = await bodyJson(c);
      const platform = body.platform;
      if (platform !== 'ios' && platform !== 'android')
        throw new HttpError(422, 'BAD_REQUEST', 'platform must be ios or android', {
          field: 'platform',
        });
      const token = text(body.token, 'token', 4096, 8);
      const appVersion = optText(body.appVersion, 'appVersion', 80) ?? null;
      await tx`
        insert into push_devices (tenant_id, user_id, session_id, platform, token, app_version)
        values (${tenant.id}, ${m.userId}, ${m.sessionId}, ${platform}, ${token}, ${appVersion})
        on conflict (tenant_id, token) do update set user_id = excluded.user_id,
          session_id = excluded.session_id, platform = excluded.platform,
          app_version = excluded.app_version, last_error = null
      `;
      await tx`
        delete from push_devices where id in (
          select id from push_devices
          where tenant_id = ${tenant.id} and user_id = ${m.userId}
          order by created_at desc, id offset ${PUSH_SUBS_PER_USER}
        )
      `;
      await emitAdminTx(tx, tenant.id, 'alerts');
      return { status: 201, body: { registered: true } };
    })(c);
  });

  admin.post('/push/devices/remove', async (c) => {
    const tenant = c.get('tenant');
    const m = c.get('merchant');
    return o.idempotency(sql, async (c, tx) => {
      const body = await bodyJson(c);
      const token = text(body.token, 'token', 4096);
      // only the caller's own device: another member's alerts are theirs to turn off
      await tx`
        delete from push_devices
        where tenant_id = ${tenant.id} and user_id = ${m.userId} and token = ${token}
      `;
      await emitAdminTx(tx, tenant.id, 'alerts');
      return { status: 200, body: { registered: false } };
    })(c);
  });

  // ── search: orders, products, customers together ─────────────────────────
  admin.get('/search', async (c) => {
    const tenant = c.get('tenant');
    const m = c.get('merchant');
    const q = (c.req.query('q') ?? '').trim().slice(0, 80);
    if (q.length < 1) return c.json({ orders: [], products: [], customers: [] });
    const digits = q.replace(/\D/g, '');
    const like = `%${fold(q)}%`;
    const out = await withTenant(sql, tenant.id, async (tx) => {
      const orders = await tx`
        select id, number, state, customer ->> 'name' as name, total_cents as "totalCents", placed_at as "placedAt"
        from orders where tenant_id = ${tenant.id} and (
          ${/^\d{1,8}$/.test(q) ? tx`number = ${Number(q)} or` : tx``}
          translate(lower(customer ->> 'name'), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc') like ${like}
          ${digits.length >= 4 ? tx`or customer_phone like ${'%' + digits + '%'}` : tx``}
        )
        order by placed_at desc limit 8
      `;
      if (m.role === 'attendant') return { orders, products: [], customers: [] };
      const products = await tx`
        select p.id, p.name, p.status, p.base_price_cents as "priceCents", p.stock_quantity as "stockQuantity",
          (select url from product_media where product_id = p.id order by sort limit 1) as "imageUrl"
        from products p where p.tenant_id = ${tenant.id} and p.deleted_at is null
          and translate(lower(p.name), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc') like ${like}
        order by p.status = 'archived', p.name limit 8
      `;
      const customers = await tx`
        with matches as (
          select customer_phone as phone
          from orders where tenant_id = ${tenant.id} and customer_phone is not null and (
            translate(lower(customer ->> 'name'), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc') like ${like}
            ${digits.length >= 4 ? tx`or customer_phone like ${'%' + digits + '%'}` : tx``}
          )
          union
          select phone from customer_contacts where tenant_id = ${tenant.id} and (
            translate(lower(name), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc') like ${like}
            ${digits.length >= 4 ? tx`or phone like ${'%' + digits + '%'}` : tx``}
          )
        )
        select m.phone, coalesce(o.name, c.name) as name, o.orders
        from matches m
        left join customer_contacts c on c.tenant_id = ${tenant.id} and c.phone = m.phone
        cross join lateral (
          select (array_agg(customer ->> 'name' order by placed_at desc))[1] as name,
                 count(*)::int as orders, max(placed_at) as last_order
          from orders where tenant_id = ${tenant.id} and customer_phone = m.phone
        ) o
        order by coalesce(o.last_order, c.created_at) desc, m.phone limit 8
      `;
      return { orders, products, customers };
    });
    return c.json(out);
  });

  // ── live stream: one per signed-in device ────────────────────────────────
  admin.get('/events', async (c) => {
    const tenant = c.get('tenant');
    const merchant = c.get('merchant');
    const res = streamSSE(c, async (stream) => {
      let finish!: () => void;
      const done = new Promise<void>((r) => (finish = r));
      stream.onAbort(() => finish());
      let seq = 0;
      const unsubscribe = await hub.subscribe(tenant.id, (e) => {
        if (e.topic === 'copilot' && e.id !== merchant.userId) return;
        void stream.writeSSE({ event: 'change', id: String(++seq), data: JSON.stringify(e) });
      });
      // who's in the store: viewers move with streams, carts with the database — send on change
      let lastPresence = '';
      let sending = false;
      const sendPresence = async () => {
        if (sending) return;
        sending = true;
        try {
          const p = {
            viewers: presence.viewers(tenant.id),
            carts: await activeCarts(sql, tenant.id),
          };
          const data = JSON.stringify(p);
          if (data !== lastPresence) {
            lastPresence = data;
            await stream.writeSSE({ event: 'presence', data });
          }
        } catch {
          /* the next tick tries again */
        } finally {
          sending = false;
        }
      };
      const unwatch = await presence.subscribe(tenant.id, () => void sendPresence());
      await stream.writeSSE({ event: 'hello', data: JSON.stringify({ at: new Date() }) });
      void sendPresence();
      const carts = setInterval(() => void sendPresence(), PRESENCE_POLL_MS);
      // a named event, not a comment: the admin's watchdog sees it and reconnects a silent stream.
      // Each beat also re-checks the session, so a device signed out elsewhere (sair, encerrar
      // sessão, removed from the team, expired) stops getting events and drops to sign-in.
      const beat = setInterval(async () => {
        try {
          if (!(await sessionAlive(sql, tenant.id, merchant.sessionId))) {
            await stream.writeSSE({ event: 'signedout', data: '' });
            return finish();
          }
        } catch {
          /* the database blinked: keep the stream, the next beat asks again */
        }
        await stream.writeSSE({ event: 'ping', data: '' }).catch(() => finish());
      }, STREAM_HEARTBEAT_MS);
      const lifetime = setTimeout(finish, STREAM_MAX_MS);
      await done;
      unsubscribe();
      unwatch();
      clearInterval(carts);
      clearInterval(beat);
      clearTimeout(lifetime);
    });
    c.header('cache-control', 'no-cache, no-transform');
    c.header('x-accel-buffering', 'no');
    return c.newResponse(res.body);
  });

  // ── media: decoded, upright, metadata-free WebP + srcset widths, served from /v1/media ──
  admin.post('/media', async (c) => {
    const tenant = c.get('tenant');
    const m = need(c, 'manager');
    const mime = (c.req.header('content-type') ?? '').split(';')[0]!.trim();
    if (!['image/webp', 'image/jpeg', 'image/png'].includes(mime))
      throw new HttpError(415, 'UNSUPPORTED_MEDIA', 'send a webp, jpeg or png image');
    const key = c.req.header('idempotency-key');
    checkKey(key);
    // a retry replays the stored answer before the body is read or decoded again — only to the
    // caller and route that stored it (claim's own rule); anyone else falls through to its 422
    const done = await withTenant(
      sql,
      tenant.id,
      (tx) => tx<{ response: unknown; status_code: number }[]>`
        select response, status_code from idempotency_keys
        where tenant_id = ${tenant.id} and key = ${key} and response is not null
          and (fingerprint is null or fingerprint = ${idempotencyFingerprint(c)})
      `,
    );
    if (done[0])
      return c.json(done[0].response, done[0].status_code as 201, {
        'x-idempotent-replay': 'true',
      });
    const declared = Number(c.req.header('content-length'));
    if (Number.isFinite(declared) && declared > MEDIA_MAX)
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'image is larger than 2 MB');
    const dominant = c.req.query('dominant');
    const bytes = await readCapped(c, MEDIA_MAX);
    if (bytes.byteLength === 0)
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'image is empty or larger than 2 MB');
    if (sniffImage(bytes) !== mime)
      throw new HttpError(415, 'UNSUPPORTED_MEDIA', 'the file is not the image type it claims');
    // decode + encode outside the claim tx: it's CPU, not data
    const img = await processImage(bytes);
    return o.idempotency(sql, async (_c, tx) => {
      if ((await mediaBytesUsed(tx, tenant.id)) + processedBytes(img) > MEDIA_QUOTA_BYTES)
        throw new HttpError(
          413,
          'MEDIA_QUOTA',
          'this store uploaded too many photos this month — try again in a few days',
        );
      const dom = dominant && /^#[0-9a-f]{6}$/.test(dominant) ? dominant : null;
      const row = (
        await tx<{ id: string }[]>`
          insert into media_objects (tenant_id, mime, bytes, width, height, dominant, created_by)
          values (${tenant.id}, 'image/webp', ${img.bytes}, ${img.width}, ${img.height}, ${dom}, ${m.userId})
          returning id
        `
      )[0]!;
      for (const v of img.variants)
        await tx`
          insert into media_variants (tenant_id, media_id, width, mime, bytes)
          values (${tenant.id}, ${row.id}, ${v.width}, 'image/webp', ${v.bytes})
        `;
      return {
        status: 201,
        body: {
          id: row.id,
          url: `/v1/media/${tenant.id}/${row.id}.webp`,
          width: img.width,
          height: img.height,
          dominant: dom,
          variants: img.variants.map((v) => v.width),
        },
      };
    })(c);
  });

  // ── alerts: did the new-order ring reach a phone? ─────────────────────────
  admin.get('/alerts', async (c) => {
    need(c, 'manager');
    const tenant = c.get('tenant');
    const out = await withTenant(sql, tenant.id, async (tx) => ({
      devices: await tx`
        select s.id, s.user_id as "userId", u.name as "userName", s.endpoint, null as platform,
               s.created_at as "createdAt", s.last_ok_at as "lastOkAt", s.last_error as "lastError",
               a.result as "lastResult", a.at as "lastAt"
        from push_subscriptions s join merchant_users u on u.id = s.user_id
          left join lateral (
            select result, at from push_attempts
            where tenant_id = ${tenant.id} and subscription_id = s.id order by at desc limit 1
          ) a on true
        where s.tenant_id = ${tenant.id} and u.status = 'active'
        union all
        select d.id, d.user_id, u.name, null, d.platform, d.created_at, d.last_ok_at, d.last_error,
               a.result, a.at
        from push_devices d join merchant_users u on u.id = d.user_id
          left join lateral (
            select result, at from push_attempts
            where tenant_id = ${tenant.id} and device_id = d.id order by at desc limit 1
          ) a on true
        where d.tenant_id = ${tenant.id} and u.status = 'active'
        order by "userName", "createdAt"
      `,
      recent: await tx`
        select a.event, a.ref, a.channel, a.result, a.detail, a.at, u.name as "userName"
        from push_attempts a left join merchant_users u on u.id = a.user_id
        where a.tenant_id = ${tenant.id} order by a.at desc, a.id desc limit 30
      `,
    }));
    const wa = await getIntegration(sql, 'whatsapp').catch(() => null);
    c.header('cache-control', 'no-store');
    return c.json({
      devices: out.devices.map(({ endpoint, platform, ...d }) => ({
        ...d,
        // the store app reads as "App iPhone" / "App Android" (the admin's deviceName)
        device: platform ? `VenduaApp/${String(platform)}` : pushServiceLabel(String(endpoint)),
      })),
      recent: out.recent,
      whatsappFallback: !!wa,
    });
  });

  // "testar notificação": a push to the caller's own devices, recorded like a real alert
  // The claim only picks the devices and a ref; pushes go out after it commits and each
  // attempt is recorded under that ref, so a retry of the same key answers from the record.
  admin.post('/alerts/test', async (c) => {
    const tenant = c.get('tenant');
    const m = c.get('merchant');
    const res = await o.idempotency(sql, async (_c, tx) => {
      const devices = await alertTargets(tx, tenant.id, tx`u.id = ${m.userId}`);
      return {
        status: 200,
        body: {
          job: {
            ref: `test:${crypto.randomUUID()}`,
            devices: devices.map((d) => ({ kind: d.kind, id: d.id })),
          },
        },
      };
    })(c);
    if (res.status !== 200) return res;
    const { job } = (await res.json()) as {
      job: { ref: string; devices: { kind: 'web' | 'app'; id: string }[] };
    };
    if (res.headers.get('x-idempotent-replay') === 'true') {
      const ok = (
        await withTenant(
          sql,
          tenant.id,
          (tx) => tx<{ n: number }[]>`
            select count(*)::int as n from push_attempts
            where tenant_id = ${tenant.id} and event = 'test' and ref = ${job.ref} and result = 'ok'
          `,
        )
      )[0]!.n;
      c.header('x-idempotent-replay', 'true');
      return c.json({ devices: job.devices.length, ok, failed: job.devices.length - ok });
    }
    // a device removed between the claim and now isn't there to send to: it counts as not reached
    const picked = new Set(job.devices.map((d) => `${d.kind}:${d.id}`));
    const targets = job.devices.length
      ? (
          await withTenant(sql, tenant.id, (tx) =>
            alertTargets(tx, tenant.id, tx`u.id = ${m.userId}`),
          )
        ).filter((t) => picked.has(`${t.kind}:${t.id}`))
      : [];
    const results = await Promise.all(
      targets.map((t) =>
        sendAlert(t, {
          title: 'Notificações ligadas',
          body: 'É assim que um pedido novo vai aparecer.',
          tag: 'vendua-test',
          url: '/admin/',
        }),
      ),
    );
    if (targets.length)
      await withTenant(sql, tenant.id, async (tx) => {
        for (const [i, t] of targets.entries()) {
          const r = results[i]!;
          await recordPushAttempt(tx, tenant.id, {
            subscriptionId: t.kind === 'web' && r.result !== 'gone' ? t.id : null,
            deviceId: t.kind === 'app' && r.result !== 'gone' ? t.id : null,
            userId: m.userId,
            event: 'test',
            ref: job.ref,
            channel: 'push',
            ...r,
          });
          await recordDelivery(tx, tenant.id, t, r);
        }
        await emitAdminTx(tx, tenant.id, 'alerts');
      });
    const ok = results.filter((r) => r.result === 'ok').length;
    return c.json({ devices: job.devices.length, ok, failed: job.devices.length - ok });
  });

  // Ajuda: "a Venduá está com instabilidade" — open incidents and the last week's
  admin.get('/help/status', async (c) => {
    const incidents = await sql`
      select id, title, body, severity, started_at as "startedAt", resolved_at as "resolvedAt"
      from platform_incidents
      where resolved_at is null or resolved_at > now() - interval '7 days'
      order by resolved_at is not null, started_at desc limit 20
    `;
    c.header('cache-control', 'no-store');
    return c.json({ incidents });
  });

  // ── help: "falar com a Venduá" lands with the team ───────────────────────
  admin.post('/help', async (c) => {
    const tenant = c.get('tenant');
    const m = c.get('merchant');
    return o.idempotency(sql, async (c, tx) => {
      const body = await bodyJson(c);
      const message = text(body.message, 'message', 2000, 3);
      const topic = optText(body.topic, 'topic', 60) ?? 'geral';
      await audit(tx, tenant.id, m, {
        action: 'help.request',
        entity: 'help',
        summary: `pediu ajuda (${topic})`,
        after: { topic, message },
      });
      await recordStaffEventTx(
        tx,
        'merchant.help',
        {
          storeName: tenant.name,
          slug: tenant.slug,
          who: m.name,
          topic,
          message,
          contact: m.phone ? formatPhone(m.phone) : null,
        },
        { tenantId: tenant.id },
      );
      return { status: 201, body: { sent: true } };
    })(c);
  });

  mountHome(deps);
  mountFreio(deps);
  mountParty(deps);
  mountShopperPlansAdmin(deps);
  mountOnboarding(deps);
  mountOrders(deps);
  mountCatalog(deps);
  mountStock(deps);
  mountInsumos(deps);
  mountStore(deps);
  mountPayments(deps);
  mountCustomers(deps);
  mountMarketing(deps);
  mountReports(deps);
  mountTeam(deps);
  mountWhatsapp(deps);
  mountPrinting(deps);
  mountKitchen(deps);
  mountPdv(deps);
  mountVendedor(deps);
  mountSpeech(deps);
  mountAccount(deps);
  mountDomains(deps);
  mountAppearance(deps);
  mountImports(deps);
  mountCopilot(deps);

  // public media read — storefront hosts proxy /v1 to Core, so the same URL works everywhere.
  // ?w= picks the smallest stored width that covers it (Kernel Img's srcset), else the original.
  o.app.get('/v1/media/:tenantId/:file', async (c) => {
    const tenantId = c.req.param('tenantId');
    const m = /^([0-9a-f-]{36})\.(webp|jpg|png)$/.exec(c.req.param('file'));
    if (!UUID_RE.test(tenantId) || !m || !UUID_RE.test(m[1]!))
      throw new HttpError(404, 'NOT_FOUND', 'not found');
    const wq = c.req.query('w');
    const want = wq !== undefined && /^\d{1,4}$/.test(wq) ? Number(wq) : null;
    const row = await withTenant(sql, tenantId, async (tx) => {
      if (want)
        for (const v of await tx<{ mime: string; bytes: Uint8Array }[]>`
          select mime, bytes from media_variants
          where tenant_id = ${tenantId} and media_id = ${m[1]!} and width >= ${want}
          order by width limit 1
        `)
          return v;
      return (
        await tx<{ mime: string; bytes: Uint8Array }[]>`
          select mime, bytes from media_objects where tenant_id = ${tenantId} and id = ${m[1]!}
        `
      )[0];
    });
    if (!row) throw new HttpError(404, 'NOT_FOUND', 'not found');
    c.header('content-type', row.mime);
    c.header('cache-control', 'public, max-age=31536000, immutable');
    c.header('x-content-type-options', 'nosniff');
    // public bytes: the admin app draws them on a canvas (share cards) from its own origin, and a
    // CDN copy made for a browser tab must work there too, so no per-origin answer (ADR 0044)
    c.header('access-control-allow-origin', '*');
    return c.body(row.bytes as unknown as ArrayBuffer);
  });

  admin.notFound((c) => c.json({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404));
}

function currentMembership(c: AdminCtx): Membership {
  const t = c.get('tenant');
  const m = c.get('merchant');
  return { tenant_id: t.id, slug: t.slug, name: t.name, user_id: m.userId, role: m.role };
}

function publicStore(s: { tenant_id: string; slug: string; name: string; role: Role }) {
  return { id: s.tenant_id, slug: s.slug, name: s.name, role: s.role };
}

export function formatPhone(p: string) {
  return p.length === 11
    ? `(${p.slice(0, 2)}) ${p.slice(2, 7)}-${p.slice(7)}`
    : `(${p.slice(0, 2)}) ${p.slice(2, 6)}-${p.slice(6)}`;
}

/** accent-folded lowercase, matching the SQL translate() used for search */
export function fold(s: string) {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[%_\\]/g, '');
}

const PREF_KEYS: Record<string, 'boolean' | 'number' | 'string' | 'list'> = {
  sound: 'boolean',
  volume: 'number',
  orderSoundStyle: 'string',
  orderSoundBeeps: 'number',
  orderSoundPlays: 'number',
  push: 'boolean',
  pushPayments: 'boolean',
  pushWaiting: 'boolean',
  whatsappAlerts: 'boolean',
  // every new order on the person's WhatsApp: opt-in, absent = off
  whatsappOrders: 'boolean',
  emailInvoices: 'boolean',
  // Duá pelo WhatsApp: opt-in, absent = off
  duaWhatsapp: 'boolean',
  theme: 'string',
  dismissedHints: 'list',
};

function pickPrefs(p: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) {
    const want = PREF_KEYS[k];
    if (!want) continue;
    if (want === 'list') {
      if (
        Array.isArray(v) &&
        v.length <= 50 &&
        v.every((x) => typeof x === 'string' && x.length < 40)
      )
        out[k] = v;
      continue;
    }
    if (typeof v === want) out[k] = v;
  }
  if (typeof out.volume === 'number') out.volume = Math.max(0, Math.min(1, out.volume as number));
  if (!['marimba', 'bell', 'beep', 'siren'].includes(out.orderSoundStyle as string))
    delete out.orderSoundStyle;
  for (const [key, max] of [
    ['orderSoundBeeps', 5],
    ['orderSoundPlays', 6],
  ] as const) {
    const n = out[key];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > max) delete out[key];
  }
  if (out.theme !== undefined && !['creme', 'noite', 'system'].includes(out.theme as string))
    delete out.theme;
  return out;
}

/** The body, refused past `max` bytes as it streams — no Content-Length needed. */
async function readCapped(c: Context, max: number): Promise<Uint8Array> {
  const body = c.req.raw.body;
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'image is larger than 2 MB');
    }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

function rateLimitByIp(max: number, flags: { trustForwardedFor: boolean; proxyHops: number }) {
  const allow = windowCounter({ windowMs: 60_000, max });
  return async (c: Context, next: () => Promise<void>) => {
    if (!allow(clientIp(c, flags)))
      throw new HttpError(429, 'RATE_LIMITED', 'too many attempts — wait a minute');
    await next();
  };
}
