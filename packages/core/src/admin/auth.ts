import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { getIntegration } from '../modules/integrations.ts';
import { normalizePhone } from '../modules/customer.ts';
import { recordStaffEventTx } from '../modules/staff-events.ts';
import { sendPlatformText } from '../platform-whatsapp/send.ts';
import { withTenant, type Sql } from '../platform/db.ts';
import { HttpError, UUID_RE, windowCounter } from '../platform/http.ts';
import { log } from '../platform/log.ts';
import type { AdminVars, Merchant, Role } from './context.ts';
import { merchantOtpText, type MerchantOtpPurpose } from './otp-text.ts';
import { phoneVariants } from '../store-whatsapp/text.ts';

// Merchant identity (ADR 0020): phone OTP → a session bound to ONE tenant. The
// cookie is `<tenantId>.<sessionId>.<secret>`; only sha256(secret) is stored, and
// the tenant it names is where the session row must live (RLS), so a cookie can't
// be replayed into another store. Tenant comes from the session, never the URL.

const authLog = log.child({ mod: 'admin-auth' });

export const ADMIN_COOKIE = 'vendua_admin';
const SESSION_DAYS = 60;
const CODE_TTL_MIN = 10;
const CODE_MAX_ATTEMPTS = 5;
/** per phone, per rolling hour — a phone can't be spammed with codes */
const CODES_PER_HOUR = 5;
/** per (phone, ip), per rolling day: wrong codes across all of the phone's codes */
const FAILED_CODES_PER_IP_DAY = 10;
/**
 * per phone, per rolling day, from any IP: the brute-force ceiling. Past it, a guess needs a new
 * code asked from an IP with no failures yet — at most CODES_PER_HOUR × 24 more a day — so the
 * owner still gets in while strangers burn their own budget.
 */
const FAILED_CODES_PER_DAY = 30;
const PICKER_TTL_MS = 10 * 60_000;
const LINK_TTL_MIN = 15;
/** per address, per rolling hour */
const LINKS_PER_HOUR = 5;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function b64url(buf: Buffer | Uint8Array) {
  return Buffer.from(buf).toString('base64url');
}

function safeEq(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Start a delivery without waiting for it; failures go to the log. */
function detach(run: () => Promise<void>, msg: string) {
  try {
    run().catch((err) => authLog.warn({ err }, msg));
  } catch (err) {
    authLog.warn({ err }, msg);
  }
}

export function validAdminPhone(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 40) return null;
  const p = normalizePhone(v);
  return /^\d{10,11}$/.test(p) && p !== '00000000000' ? p : null;
}

/** pre-tenant rows (login codes) live behind this GUC, like the CRM's vendua.control */
function authTx<T>(sql: Sql, work: (tx: Sql) => Promise<T>): Promise<T> {
  return sql.begin(async (t) => {
    const tx = t as unknown as Sql;
    await tx`select set_config('vendua.merchant_auth', '1', true)`;
    return work(tx);
  }) as Promise<T>;
}

/** WhatsApp intake reads only the latest request's purpose, never the code or its hash. */
export async function recentMerchantOtpPurpose(
  sql: Sql,
  phone: string,
  receivedAt: Date,
): Promise<MerchantOtpPurpose | null> {
  const [row] = await authTx(
    sql,
    (tx) => tx<{ purpose: MerchantOtpPurpose }[]>`
      select purpose from merchant_login_codes
      where phone in ${tx(phoneVariants(phone))}
        and created_at > ${receivedAt}::timestamptz - interval '20 minutes'
        and created_at < ${receivedAt}::timestamptz + interval '1 second'
      order by created_at desc, id desc limit 1`,
  );
  return row?.purpose ?? null;
}

export interface Membership {
  tenant_id: string;
  slug: string;
  name: string;
  user_id: string;
  role: Role;
}

export async function membershipsFor(sql: Sql, phone: string): Promise<Membership[]> {
  return sql<Membership[]>`select * from merchant_memberships_for_phone(${phone})`;
}

export async function membershipsForEmail(sql: Sql, email: string): Promise<Membership[]> {
  return sql<Membership[]>`select * from merchant_memberships_for_email(${email})`;
}

/** Who just proved themselves: a phone (OTP) or an address (email link). */
export type Verified = { kind: 'phone' | 'email'; subject: string };

export function membershipsOf(sql: Sql, v: Verified): Promise<Membership[]> {
  return v.kind === 'phone' ? membershipsFor(sql, v.subject) : membershipsForEmail(sql, v.subject);
}

export function validAdminEmail(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 200) return null;
  const e = v.trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && e.length >= 3 ? e : null;
}

export type OtpSender = (phone: string, text: string) => Promise<void>;

/** WhatsApp through the platform's active number; the log driver just prints it. */
export function whatsappOtpSender(sql: Sql): OtpSender {
  return async (phone, text) => {
    const wa = await getIntegration(sql, 'whatsapp');
    if (!wa && process.env.NODE_ENV !== 'production') {
      // local dev without a WhatsApp number: the code goes to the log
      authLog.info({ phone: `…${phone.slice(-4)}`, text }, 'dev otp (no whatsapp integration)');
      return;
    }
    if (!wa) throw new HttpError(503, 'OTP_UNAVAILABLE', 'code delivery is unavailable right now');
    await sendPlatformText(sql, wa, {
      to: `55${phone}`,
      text,
      purpose: 'otp',
      dedupeKey: `otp:${phone}:${crypto.randomUUID()}`,
    });
  };
}

const ipHash = (ip: string) => sha256(`admin-otp-ip|${ip}`);

/**
 * App Review can't receive a WhatsApp code (ADR 0044, decision 3): VENDUA_REVIEW_LOGIN=
 * `<phone>:<6 digits>` makes that one phone sign in with that fixed code, only while every store
 * behind the phone is a demo store (tenants.is_demo), so it can never open a real one. The same
 * attempt limits as any sign-in apply; each session it opens is a staff event. Unset = off.
 */
export function reviewLogin(): { phone: string; code: string } | null {
  const raw = process.env.VENDUA_REVIEW_LOGIN?.trim();
  if (!raw) return null;
  const [p, code, extra] = raw.split(':');
  const phone = validAdminPhone(p);
  return phone && code && /^\d{6}$/.test(code) && extra === undefined ? { phone, code } : null;
}

const isReviewPhone = (phone: string) => reviewLogin()?.phone === phone;

/** Every store behind the phone is a demo store (and there is one). */
async function onlyDemoStores(sql: Sql, phone: string): Promise<boolean> {
  const ids = (await membershipsFor(sql, phone)).map((m) => m.tenant_id);
  if (!ids.length) return false;
  const [r] = await sql<{ real: number }[]>`
    select count(*)::int as real from tenants where id = any(${ids}::uuid[]) and not is_demo`;
  return r!.real === 0;
}

async function verifyReviewCode(sql: Sql, phone: string, code: string, ip: string) {
  const review = reviewLogin();
  if (!review || !(await onlyDemoStores(sql, phone))) return false;
  const from = ipHash(ip);
  return authTx(sql, async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended(${`admin-otp:${phone}`}, 0))`;
    const failed = (
      await tx<{ mine: number; total: number }[]>`
        select (count(*) filter (where ip_hash = ${from}))::int as mine, count(*)::int as total
        from merchant_login_failures
        where phone = ${phone} and created_at > now() - interval '1 day'
      `
    )[0]!;
    if (failed.mine >= FAILED_CODES_PER_IP_DAY || failed.total >= FAILED_CODES_PER_DAY)
      return false;
    if (safeEq(sha256(`${phone}|${code}`), sha256(`${phone}|${review.code}`))) return true;
    await tx`insert into merchant_login_failures (phone, ip_hash) values (${phone}, ${from})`;
    return false;
  });
}

export async function startOtp(
  sql: Sql,
  phone: string,
  send: OtpSender,
  ip = 'local',
): Promise<{ sent: boolean; devCode?: string; expiresAt: string }> {
  const expiresAt = new Date(Date.now() + CODE_TTL_MIN * 60_000);
  // unknown phones get the same answer (no enumeration) but no code; the review phone's code is
  // fixed, so nothing is stored or sent for it
  const known = !isReviewPhone(phone) && (await membershipsFor(sql, phone)).length > 0;
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const limited = await authTx(sql, async (tx) => {
    // login and signup codes share the cap: it protects the phone, whatever asked
    const recent = (
      await tx<{ n: number }[]>`
        select count(*)::int as n from merchant_login_codes
        where phone = ${phone} and created_at > now() - interval '1 hour'
      `
    )[0]!.n;
    if (recent >= CODES_PER_HOUR) return true;
    await tx`delete from merchant_login_codes where created_at < now() - interval '1 day'`;
    await tx`delete from merchant_login_failures where created_at < now() - interval '1 day'`;
    if (known)
      await tx`
        insert into merchant_login_codes (phone, code_hash, expires_at, purpose, ip_hash)
        values (${phone}, ${sha256(`${phone}|${code}`)}, ${expiresAt}, 'login', ${ipHash(ip)})
      `;
    return false;
  });
  // over the cap answers like any other start, with no code: only known phones store codes,
  // so a 429 here would tell which phones have a store
  if (limited) return { sent: true, expiresAt: expiresAt.toISOString() };
  // not awaited: a known phone must answer as fast as an unknown one (no enumeration by
  // timing); a failed delivery only shows in the log — the person asks for a new code
  if (known)
    detach(() => send(phone, merchantOtpText('login', code, CODE_TTL_MIN)), 'otp delivery failed');
  return {
    sent: true,
    expiresAt: expiresAt.toISOString(),
    ...(known && process.env.NODE_ENV !== 'production' && process.env.VENDUA_ADMIN_DEV_OTP === '1'
      ? { devCode: code }
      : {}),
  };
}

export async function verifyOtp(
  sql: Sql,
  phone: string,
  code: string,
  ip = 'local',
): Promise<boolean> {
  if (!/^\d{6}$/.test(code)) return false;
  if (isReviewPhone(phone)) return verifyReviewCode(sql, phone, code, ip);
  const from = ipHash(ip);
  return authTx(sql, async (tx) => {
    // serializes verifies per phone, so parallel guesses can't all read the count under the cap
    await tx`select pg_advisory_xact_lock(hashtextextended(${`admin-otp:${phone}`}, 0))`;
    const failed = (
      await tx<{ mine: number; total: number }[]>`
        select (count(*) filter (where ip_hash = ${from}))::int as mine, count(*)::int as total
        from merchant_login_failures
        where phone = ${phone} and created_at > now() - interval '1 day'
      `
    )[0]!;
    if (failed.mine >= FAILED_CODES_PER_IP_DAY) return false;
    const row = (
      await tx<{ id: string; code_hash: string; attempts: number; ip_hash: string | null }[]>`
        select id, code_hash, attempts, ip_hash from merchant_login_codes
        where phone = ${phone} and purpose = 'login' and consumed_at is null and expires_at > now()
        order by created_at desc limit 1 for update
      `
    )[0];
    if (!row || row.attempts >= CODE_MAX_ATTEMPTS) return false;
    if (failed.total >= FAILED_CODES_PER_DAY && !(row.ip_hash === from && failed.mine === 0))
      return false;
    if (!safeEq(row.code_hash, sha256(`${phone}|${code}`))) {
      await tx`update merchant_login_codes set attempts = attempts + 1 where id = ${row.id}`;
      await tx`insert into merchant_login_failures (phone, ip_hash) values (${phone}, ${from})`;
      return false;
    }
    await tx`update merchant_login_codes set consumed_at = now() where id = ${row.id}`;
    return true;
  });
}

/** Short-lived proof that a phone or an address just verified — lets a multi-store user pick one. */
export function pickerToken(secret: string, who: Verified): string {
  const exp = Date.now() + PICKER_TTL_MS;
  // the subject is encoded: an address carries dots, and the kind is signed with it
  const body = `${who.kind === 'phone' ? 'p' : 'e'}.${b64url(Buffer.from(who.subject))}.${exp}`;
  const sig = createHmac('sha256', secret).update(`vendua.admin.pick|${body}`).digest('base64url');
  return `${body}.${sig}`;
}

export function readPickerToken(secret: string, token: unknown): Verified | null {
  if (typeof token !== 'string' || token.length > 500) return null;
  const [kind, subject, exp, sig, extra] = token.split('.');
  if (!kind || !subject || !exp || !sig || extra !== undefined) return null;
  if ((kind !== 'p' && kind !== 'e') || !/^\d{10,16}$/.test(exp) || Number(exp) < Date.now())
    return null;
  const want = createHmac('sha256', secret)
    .update(`vendua.admin.pick|${kind}.${subject}.${exp}`)
    .digest('base64url');
  if (!safeEq(want, sig)) return null;
  return {
    kind: kind === 'p' ? 'phone' : 'email',
    subject: Buffer.from(subject, 'base64url').toString('utf8'),
  };
}

export type LinkSender = (email: string, link: string, linkId: string) => Promise<void>;

/**
 * Email sign-in link — the fallback when the WhatsApp code doesn't arrive. Unknown and
 * over-the-cap addresses get the same answer and no mail, so the form can't enumerate
 * who has a store. Only sha256(token) is stored; the link works once, for 15 minutes.
 */
export async function startEmailLink(
  sql: Sql,
  email: string,
  linkFor: (token: string) => string,
  send: LinkSender,
): Promise<{ sent: true; devLink?: string }> {
  const known = (await membershipsForEmail(sql, email)).length > 0;
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  // strangers take the same path (lookup, cap check) and the mail isn't awaited, so the
  // answer's timing doesn't tell whether the address has a store
  const id = await authTx(sql, async (tx) => {
    const recent = (
      await tx<{ n: number }[]>`
        select count(*)::int as n from merchant_login_links
        where email = ${email} and created_at > now() - interval '1 hour'
      `
    )[0]!.n;
    if (!known || recent >= LINKS_PER_HOUR) return null;
    await tx`delete from merchant_login_links where created_at < now() - interval '1 day'`;
    return (
      await tx<{ id: string }[]>`
        insert into merchant_login_links (email, token_hash, expires_at)
        values (${email}, ${sha256(token)}, now() + make_interval(mins => ${LINK_TTL_MIN}))
        returning id
      `
    )[0]!.id;
  });
  if (!id) return { sent: true };
  const link = linkFor(token);
  detach(() => send(email, link, id), 'sign-in link delivery failed');
  return {
    sent: true,
    ...(process.env.NODE_ENV !== 'production' && process.env.VENDUA_ADMIN_DEV_OTP === '1'
      ? { devLink: link }
      : {}),
  };
}

/**
 * Proof of a member's new address (Perfil): a one-time link sent to it. Until it's opened the
 * address only sits in merchant_users.pending_email and signs nobody in — the session that
 * typed it may be a borrowed phone, and a typo would hand the store to a stranger's inbox.
 */
export async function startEmailChange(
  sql: Sql,
  who: { tenantId: string; userId: string; email: string },
  linkFor: (token: string) => string,
  send: LinkSender,
  /** an invite's link waits for someone who may read their email days later */
  ttlMin = LINK_TTL_MIN,
): Promise<{ sent: boolean; devLink?: string }> {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const id = await authTx(sql, async (tx) => {
    const recent = (
      await tx<{ n: number }[]>`
        select count(*)::int as n from merchant_login_links
        where (email = ${who.email} or user_id = ${who.userId}) and created_at > now() - interval '1 hour'
      `
    )[0]!.n;
    if (recent >= LINKS_PER_HOUR) return null;
    return (
      await tx<{ id: string }[]>`
        insert into merchant_login_links (email, token_hash, expires_at, purpose, tenant_id, user_id)
        values (${who.email}, ${sha256(token)}, now() + make_interval(mins => ${ttlMin}),
                'email_change', ${who.tenantId}, ${who.userId})
        returning id
      `
    )[0]!.id;
  });
  if (!id) return { sent: false };
  const link = linkFor(token);
  detach(() => send(who.email, link, id), 'email change link delivery failed');
  return {
    sent: true,
    ...(process.env.NODE_ENV !== 'production' && process.env.VENDUA_ADMIN_DEV_OTP === '1'
      ? { devLink: link }
      : {}),
  };
}

export type EmailLink = { email: string; change: { tenantId: string; userId: string } | null };

/** The address the link was sent to, once; null when unknown, used or expired. */
export async function verifyEmailLink(sql: Sql, token: unknown): Promise<EmailLink | null> {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return authTx(sql, async (tx) => {
    const row = (
      await tx<
        { email: string; purpose: string; tenant_id: string | null; user_id: string | null }[]
      >`
        update merchant_login_links set consumed_at = now()
        where token_hash = ${sha256(token)} and consumed_at is null and expires_at > now()
        returning email, purpose, tenant_id, user_id
      `
    )[0];
    if (!row) return null;
    return {
      email: row.email,
      change:
        row.purpose === 'email_change' && row.tenant_id && row.user_id
          ? { tenantId: row.tenant_id, userId: row.user_id }
          : null,
    };
  });
}

/**
 * `proof` is what the person verified to get here; switching stores later only reaches
 * stores behind that same proof. Without one the session stays in its own store.
 */
export async function createSession(
  sql: Sql,
  m: Membership,
  userAgent: string | undefined,
  proof?: Verified | null,
): Promise<string> {
  const secret = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const id = await withTenant(sql, m.tenant_id, async (tx) => {
    const row = (
      await tx<{ id: string }[]>`
        insert into merchant_sessions (tenant_id, user_id, secret_hash, user_agent, expires_at,
                                       proof_kind, proof_subject)
        values (${m.tenant_id}, ${m.user_id}, ${sha256(secret)}, ${(userAgent ?? '').slice(0, 300)},
                now() + make_interval(days => ${SESSION_DAYS}),
                ${proof?.kind ?? null}, ${proof?.subject ?? null})
        returning id
      `
    )[0]!;
    const first = (
      await tx<{ first: boolean }[]>`
        with before as (select last_seen_at from merchant_users where id = ${m.user_id})
        update merchant_users set last_seen_at = now() where id = ${m.user_id}
        returning (select last_seen_at is null from before) as first
      `
    )[0]?.first;
    if (first)
      await recordStaffEventTx(
        tx,
        'store.onboarding',
        { step: 'first_login' },
        { tenantId: m.tenant_id, dedupeKey: `onboarding:${m.tenant_id}:first_login` },
      );
    // the App Review sign-in (decision 3): the team sees every use, the phone stays out of it
    if (proof?.kind === 'phone' && isReviewPhone(proof.subject))
      await recordStaffEventTx(
        tx,
        'auth.review_login',
        { storeName: m.name },
        { tenantId: m.tenant_id },
      );
    return row.id;
  });
  return `${m.tenant_id}.${id}.${secret}`;
}

/** What this session was proven with; null for sessions from before proofs were kept. */
export async function sessionProof(
  sql: Sql,
  tenantId: string,
  sessionId: string,
): Promise<Verified | null> {
  const row = (
    await withTenant(
      sql,
      tenantId,
      (tx) => tx<{ proof_kind: Verified['kind'] | null; proof_subject: string | null }[]>`
        select proof_kind, proof_subject from merchant_sessions
        where tenant_id = ${tenantId} and id = ${sessionId}
      `,
    )
  )[0];
  return row?.proof_kind && row.proof_subject
    ? { kind: row.proof_kind, subject: row.proof_subject }
    : null;
}

/**
 * The stores this session may switch to: those behind its proof. The member row's own
 * phone/email is not evidence — an owner types those when inviting. A session with no
 * proof sees only its own store.
 */
export async function sessionStores(
  sql: Sql,
  tenantId: string,
  sessionId: string,
  current: Membership,
): Promise<{ proof: Verified | null; stores: Membership[] }> {
  const proof = await sessionProof(sql, tenantId, sessionId);
  if (!proof) return { proof, stores: [current] };
  const stores = await membershipsOf(sql, proof);
  // e.g. an email session whose member changed their address since: still lists its own store
  if (!stores.some((s) => s.tenant_id === current.tenant_id)) stores.unshift(current);
  return { proof, stores };
}

/** Who is calling (ADR 0044): `web/<build>`, or the app's `ios|android/<version>/<native>/<bundle>`. */
export type Client =
  | { kind: 'web'; build: string | null }
  | {
      kind: 'ios' | 'android';
      version: string;
      /** the shell's native level (app-version.json `native`) */
      native: number;
      bundle: string;
    };

const PART = /^[0-9A-Za-z._-]{1,40}$/;

export function clientOf(c: Context): Client {
  const raw = c.req.header('x-vendua-client');
  if (!raw || raw.length > 200) return { kind: 'web', build: null };
  const [kind, a, b, d, extra] = raw.split('/');
  if ((kind === 'ios' || kind === 'android') && a && b && d && extra === undefined) {
    const native = Number(b);
    if (PART.test(a) && /^\d{1,6}$/.test(b) && PART.test(d))
      return { kind, version: a, native, bundle: d };
  }
  return { kind: 'web', build: kind === 'web' && a && PART.test(a) ? a : null };
}

/** The app keeps its session as a bearer token; the website as the cookie. */
export const wantsToken = (c: Context) => clientOf(c).kind !== 'web';

/** What a sign-in answers about the session it opened: the cookie is set for the website, the
 *  app gets the same value as `token` in the body (ADR 0044 §3). Never both. */
export function issueSession(c: Context, value: string, secure: boolean): { token?: string } {
  if (wantsToken(c)) return { token: value };
  setAdminCookie(c, value, secure);
  return {};
}

/** The session this request carries: `Authorization: Bearer` when present, else the cookie. */
export function sessionValue(c: Context): { value: string | undefined; bearer: boolean } {
  const auth = c.req.header('authorization');
  if (auth !== undefined) {
    const m = /^Bearer ([^\s]{1,200})$/.exec(auth);
    return { value: m?.[1], bearer: true };
  }
  return { value: getCookie(c, ADMIN_COOKIE), bearer: false };
}

/** "Aparelhos conectados" names the app instead of showing a user agent. */
export function sessionDevice(c: Context): string {
  const who = clientOf(c);
  const ua = c.req.header('user-agent') ?? '';
  return who.kind === 'web' ? ua : `VenduaApp/${who.kind} ${who.version} (${ua})`;
}

export function setAdminCookie(c: Context, value: string, secure: boolean) {
  setCookie(c, ADMIN_COOKIE, value, {
    httpOnly: true,
    sameSite: 'Lax',
    secure,
    maxAge: 60 * 60 * 24 * SESSION_DAYS,
    path: '/admin',
  });
}

export function clearAdminCookie(c: Context) {
  deleteCookie(c, ADMIN_COOKIE, { path: '/admin' });
}

function parseCookie(v: string | undefined) {
  if (!v || v.length > 200) return null;
  const [tenantId, sessionId, secret] = v.split('.');
  if (!tenantId || !sessionId || !secret) return null;
  if (!UUID_RE.test(tenantId) || !UUID_RE.test(sessionId)) return null;
  return { tenantId, sessionId, secret };
}

/** Resolves the session (cookie or bearer) to (tenant, merchant) or 401. Also the CSRF line. */
type GateRow = {
  secret_hash: string;
  expires_at: string;
  last_seen_at: string;
  user_id: string;
  name: string;
  phone: string;
  role: Role;
  slug: string;
  tname: string;
  tstatus: string;
  demo_account: boolean;
};

// A valid session row, remembered for a few seconds: the gate otherwise costs a whole DB
// transaction on every admin request. Keyed by the full cookie, so the secret is still
// checked; a local revoke evicts, and another instance's revoke/role change lands within the TTL.
const GATE_TTL_MS = 5_000;
const GATE_MAX = 2_000;
const gateCache = new Map<string, { row: GateRow; until: number }>();
const gateKey = (tenantId: string, sessionId: string) => `${tenantId}.${sessionId}`;

// per-session backstop against a runaway client (each write takes row locks, an audit row and an SSE event);
// the UI debounces well below this, so real use never reaches it
const allowMutation = windowCounter({ windowMs: 60_000, max: 240 });

export function adminGate(
  sql: Sql,
  opts: { trustProxy: boolean },
): MiddlewareHandler<{ Variables: AdminVars }> {
  return async (c, next) => {
    const carried = sessionValue(c);
    const parsed = parseCookie(carried.value);
    if (!parsed) throw new HttpError(401, 'UNAUTHENTICATED', 'sign in to continue');
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      // mutations: a custom header (no simple cross-site form can set it), and for the cookie a
      // same-host Origin too. A bearer token isn't ambient: no other page can make the browser
      // attach it, so the app's other origin is no CSRF (ADR 0044 §3)
      if (c.req.header('x-vendua-admin') !== '1')
        throw new HttpError(403, 'CSRF', 'missing x-vendua-admin header');
      if (!allowMutation(parsed.sessionId))
        throw new HttpError(429, 'RATE_LIMITED', 'too many changes at once — wait a moment');
      const origin = carried.bearer ? undefined : c.req.header('origin');
      const reqHost =
        (opts.trustProxy ? c.req.header('x-forwarded-host') : undefined) ?? c.req.header('host');
      if (origin) {
        let host: string | null = null;
        try {
          host = new URL(origin).host;
        } catch {
          host = null;
        }
        if (host !== reqHost) throw new HttpError(403, 'CSRF', 'cross-origin request');
      }
    }
    const ck = gateKey(parsed.tenantId, parsed.sessionId);
    const hit = gateCache.get(ck);
    let found: GateRow | null = null;
    if (hit && hit.until > Date.now()) {
      if (safeEq(hit.row.secret_hash, sha256(parsed.secret))) found = hit.row;
    } else {
      found = await withTenant(sql, parsed.tenantId, async (tx) => {
        const rows = await tx<GateRow[]>`
          select s.secret_hash, s.expires_at, s.last_seen_at, u.id as user_id, u.name, u.phone, u.role,
                 t.slug, t.name as tname, t.status as tstatus, u.demo_account
          from merchant_sessions s
            join merchant_users u on u.id = s.user_id
            join tenants t on t.id = s.tenant_id
          where s.tenant_id = ${parsed.tenantId} and s.id = ${parsed.sessionId}
            and s.revoked_at is null and s.expires_at > now() and u.status = 'active'
        `;
        const row = rows[0];
        if (!row || !safeEq(row.secret_hash, sha256(parsed.secret))) return null;
        // sliding expiry, written at most hourly
        if (!row.demo_account && Date.now() - new Date(row.last_seen_at).getTime() > 3_600_000) {
          await tx`
            update merchant_sessions set last_seen_at = now(),
              expires_at = now() + make_interval(days => ${SESSION_DAYS})
            where id = ${parsed.sessionId}
          `;
          await tx`update merchant_users set last_seen_at = now() where id = ${row.user_id}`;
        }
        return row;
      });
      if (found && !found.demo_account) {
        if (gateCache.size >= GATE_MAX) gateCache.clear();
        gateCache.set(ck, { row: found, until: Date.now() + GATE_TTL_MS });
      } else gateCache.delete(ck);
    }
    if (!found) throw new HttpError(401, 'UNAUTHENTICATED', 'session expired — sign in again');
    if (found.demo_account && !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method))
      throw new HttpError(
        403,
        'DEMO_READ_ONLY',
        'O painel de demonstração está em modo de leitura.',
      );
    if (found.tstatus !== 'active') throw new HttpError(423, 'TENANT_SUSPENDED', 'store suspended');
    const merchant: Merchant = {
      userId: found.user_id,
      sessionId: parsed.sessionId,
      name: found.name,
      phone: found.phone,
      role: found.role,
    };
    c.set('tenant', {
      id: parsed.tenantId,
      slug: found.slug,
      name: found.tname,
      status: found.tstatus,
    });
    c.set('merchant', merchant);
    await next();
  };
}

/** Is this session still good (not revoked, expired or its member removed)? For long-lived streams. */
export async function sessionAlive(sql: Sql, tenantId: string, sessionId: string) {
  const rows = await withTenant(
    sql,
    tenantId,
    (tx) => tx`
      select 1 from merchant_sessions s join merchant_users u on u.id = s.user_id
      where s.tenant_id = ${tenantId} and s.id = ${sessionId}
        and s.revoked_at is null and s.expires_at > now() and u.status = 'active'
    `,
  );
  return rows.length > 0;
}

/** Drop remembered sessions after a role/membership/session write, so it bites here at once. */
export function forgetGate() {
  gateCache.clear();
}

export async function revokeSession(sql: Sql, tenantId: string, sessionId: string) {
  gateCache.delete(gateKey(tenantId, sessionId));
  // a signed-out device stops getting the store's pushes (orders, shopper previews) too
  await withTenant(sql, tenantId, async (tx) => {
    await Promise.all([
      tx`update merchant_sessions set revoked_at = now() where id = ${sessionId}`.execute(),
      tx`delete from push_subscriptions where tenant_id = ${tenantId} and session_id = ${sessionId}`.execute(),
      tx`delete from push_devices where tenant_id = ${tenantId} and session_id = ${sessionId}`.execute(),
    ]);
  });
}
