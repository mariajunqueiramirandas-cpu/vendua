import { eveReminderPass } from '../modules/party.ts';
import { planCyclePass, planPaymentPass } from '../modules/shopper-plan-cycles.ts';
import type { PaymentProvider } from '../modules/payments/provider.ts';
import type { PendingQuery, Row } from 'postgres';
import { withTenant, type Sql } from '../platform/db.ts';
import { ownsJob } from '../platform/job-lease.ts';
import { log } from '../platform/log.ts';
import { cartReminderPass } from '../modules/cart-reminder.ts';
import { usualReminderPass } from '../modules/usual-reminder.ts';
import { statusDayPass } from '../modules/status-do-dia.ts';
import { FREIO_ACTOR, freioPassTx } from '../modules/freio.ts';
import { latePassTx } from './late-orders.ts';
import { setStock } from '../modules/stock.ts';
import { wakeStoreWaitlist } from '../modules/storefront-platform.ts';
import { maskPhone } from '../vendedor/threads.ts';
import type { MerchantNotify } from './context.ts';
import { emitAdminTx, type AdminHub } from './live.ts';
import { audit } from './audit.ts';
import { DEMAND_DEFAULT_MINUTES } from './routes-store.ts';
import { sendPushResult, vapidConfig, vapidPublicKey, type PushResult } from './webpush.ts';
import { nativePushConfigured, sendNativeResult, type NativeMessage } from './nativepush.ts';
import { orderAlertPendingTx } from './order-alerts.ts';

const workLog = log.child({ mod: 'admin-workers' });

/** WhatsApp fallback looks this far back — push_deliveries (its dedupe) lives two days */
const FALLBACK_WINDOW = '12 hours';

export interface AlertOpts {
  notify?: MerchantNotify | undefined;
  /** `https://<admin host>` for links in messages; null = no link */
  adminOrigin?: string | null | undefined;
  /** the install's payment driver: a plan's weekly order is checked out like any other */
  provider?: PaymentProvider | undefined;
}

/** Where an alert goes: a browser's web push subscription or the store app (ADR 0044 §5). */
type Target =
  | { kind: 'web'; id: string; user_id: string; endpoint: string; p256dh: string; auth: string }
  | { kind: 'app'; id: string; user_id: string; platform: 'ios' | 'android'; token: string };

/** The devices of the store's people that `who` (a condition on merchant_users `u`) picks. */
export async function alertTargets(
  tx: Sql,
  tenantId: string,
  who: PendingQuery<Row[]>,
): Promise<Target[]> {
  const web = await tx<Omit<Extract<Target, { kind: 'web' }>, 'kind'>[]>`
    select s.id, s.user_id, s.endpoint, s.p256dh, s.auth from push_subscriptions s
      join merchant_users u on u.id = s.user_id
    where s.tenant_id = ${tenantId} and ${who}`;
  const app = await tx<Omit<Extract<Target, { kind: 'app' }>, 'kind'>[]>`
    select d.id, d.user_id, d.platform, d.token from push_devices d
      join merchant_users u on u.id = d.user_id
    where d.tenant_id = ${tenantId} and ${who}`;
  return [
    ...(vapidPublicKey() ? web.map((t) => ({ kind: 'web' as const, ...t })) : []),
    ...app
      .filter((d) => nativePushConfigured()[d.platform])
      .map((t) => ({ kind: 'app' as const, ...t })),
  ];
}

/** Some kind of alert can go out: web push (VAPID) or the app's (APNs/FCM). */
export const anyPushConfigured = () => {
  const n = nativePushConfigured();
  return !!vapidPublicKey() || n.ios || n.android;
};

/** One alert to one device: a web push, or the app's native alert. */
export function sendAlert(t: Target, message: object): Promise<PushResult> {
  return (
    t.kind === 'web' ? sendPushResult(t, message) : sendNativeResult(t, message as NativeMessage)
  ).catch((): PushResult => ({ result: 'error', detail: 'delivery failed' }));
}

/** What an attempt did to its device: delivered, failed, or gone (deleted). */
export async function recordDelivery(
  tx: Sql,
  tenantId: string,
  t: { kind: 'web' | 'app'; id: string },
  r: PushResult,
) {
  const table = t.kind === 'web' ? tx`push_subscriptions` : tx`push_devices`;
  if (r.result === 'gone')
    await tx`delete from ${table} where tenant_id = ${tenantId} and id = ${t.id}`;
  else if (r.result === 'ok')
    await tx`update ${table} set last_ok_at = now(), last_error = null where id = ${t.id}`;
  else
    await tx`update ${table} set last_error = ${r.detail ?? 'delivery failed'} where id = ${t.id}`;
}

const brl = (cents: number) =>
  (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Every alert attempt, per device or person — how a merchant sees a ring that didn't arrive. */
export async function recordPushAttempt(
  tx: Sql,
  tenantId: string,
  a: {
    subscriptionId: string | null;
    /** the app device (push_devices) it went to */
    deviceId?: string | null;
    userId: string | null;
    event: string;
    ref: string | null;
    channel: 'push' | 'whatsapp';
  } & PushResult,
) {
  await tx`
    insert into push_attempts (tenant_id, subscription_id, device_id, user_id, event, ref, channel, result, detail)
    values (${tenantId}, ${a.subscriptionId}, ${a.deviceId ?? null}, ${a.userId}, ${a.event.slice(0, 40)}, ${a.ref?.slice(0, 120) ?? null},
            ${a.channel}, ${a.result}, ${a.detail?.slice(0, 200) ?? null})
  `;
}

/** New order / online payment → web push to the store's devices, and a new order to the
 *  WhatsApp of whoever asked for it. One replica wins each event (push_deliveries), so a scaled
 *  Core never double-rings a phone. */
export async function startPushNotifier(
  sql: Sql,
  hub: AdminHub,
  opts: AlertOpts = {},
): Promise<() => void> {
  // the only sign of a missing or broken key otherwise is a greyed-out toggle in every admin
  const { problem } = vapidConfig();
  if (problem) workLog.warn({ problem }, `web push is off: ${problem}`);
  return hub.onAny((tenantId, e) => {
    if (!e.id) return;
    if (e.topic === 'order.placed' && opts.notify)
      void whatsappOrder(sql, tenantId, e.id, opts).catch((err) =>
        workLog.warn({ err }, 'team whatsapp alert failed'),
      );
    if (!anyPushConfigured()) return;
    if (e.topic === 'order.placed')
      void pushOrder(sql, tenantId, e.id).catch((err) =>
        workLog.warn({ err }, 'order push failed'),
      );
    else if (e.topic === 'payment.received')
      void pushPayment(sql, tenantId, e.id).catch((err) =>
        workLog.warn({ err }, 'payment push failed'),
      );
    else if (e.topic === 'vendedor.waiting')
      void pushWaiting(sql, tenantId, e.id).catch((err) =>
        workLog.warn({ err }, 'vendedor push failed'),
      );
    else if (e.topic === 'vendedor.ask')
      void pushAsk(sql, tenantId, e.id).catch((err) =>
        workLog.warn({ err }, 'vendedor ask push failed'),
      );
    else if (e.topic === 'vendedor.exhausted')
      void pushExhausted(sql, tenantId, e.id).catch((err) =>
        workLog.warn({ err }, 'vendedor exhausted push failed'),
      );
    else if (e.topic === 'whatsapp' && (e.id === 'logged_out' || e.id === 'banned'))
      void pushWhatsappLost(sql, tenantId).catch((err) =>
        workLog.warn({ err }, 'whatsapp push failed'),
      );
  });
}

/** The store's own WhatsApp stopped for good (unlinked on the phone, or refused): its shoppers
 *  stopped getting order updates, so the owner and managers hear it once per drop. */
export async function pushWhatsappLost(sql: Sql, tenantId: string) {
  const job = await withTenant(sql, tenantId, async (tx) => {
    const wa = (
      await tx<{ state: string; at: Date }[]>`
        select state, state_changed_at as at from store_whatsapp
        where tenant_id = ${tenantId} and wanted and state in ('logged_out', 'banned')`
    )[0];
    if (!wa) return null;
    const won = await tx`
      insert into push_deliveries (tenant_id, key)
      values (${tenantId}, ${`whatsapp.lost:${wa.at.toISOString()}`})
      on conflict do nothing returning key
    `;
    if (!won[0]) return null;
    const subs = await alertTargets(
      tx,
      tenantId,
      tx`u.status = 'active' and u.role in ('owner', 'manager') and coalesce((u.prefs ->> 'push')::boolean, true)`,
    );
    return { state: wa.state, subs };
  });
  if (!job) return;
  await fanOut(
    sql,
    tenantId,
    job.subs,
    {
      title: 'WhatsApp da loja desconectado',
      body:
        job.state === 'banned'
          ? 'O WhatsApp recusou o número da loja. Toque para ver o que fazer.'
          : 'Seus clientes pararam de receber os avisos de pedido. Toque para conectar de novo.',
      tag: 'whatsapp-lost',
      url: '/admin/whatsapp',
    },
    'whatsapp.lost',
    job.state,
  );
}

/** Duá ran out of conversations (ADR 0032): the shoppers go to the store's inbox, so the owner
 *  and managers hear it. push_deliveries dedupes it, so a store that stays out hears it again
 *  once that row is swept (two days), not on every shopper. */
export async function pushExhausted(sql: Sql, tenantId: string, period: string) {
  const job = await withTenant(sql, tenantId, async (tx) => {
    const won = await tx`
      insert into push_deliveries (tenant_id, key)
      values (${tenantId}, ${`vendedor.exhausted:${period}`})
      on conflict do nothing returning key
    `;
    if (!won[0]) return null;
    return alertTargets(
      tx,
      tenantId,
      tx`u.status = 'active' and u.role in ('owner', 'manager') and coalesce((u.prefs ->> 'push')::boolean, true)`,
    );
  });
  if (!job) return;
  const resets = period === 'trial' ? null : new Date(period);
  await fanOut(
    sql,
    tenantId,
    job,
    {
      title: 'O Duá ficou sem conversas',
      body: resets
        ? `Os clientes novos vão para você até ${resets.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', timeZone: 'America/Sao_Paulo' })}. Para o Duá voltar antes, compre mais conversas.`
        : 'As conversas do teste grátis acabaram. Os clientes novos vão para você.',
      tag: 'vendedor-exhausted',
      url: '/admin/conta#vendedor',
    },
    'vendedor.exhausted',
    period,
  );
}

/** One push to the store's owner and managers, once per `key` (push_deliveries dedupes it for
 *  two days): Duá's store-manager nudges — Status do dia ready, Freio suggestions. */
export async function pushManagers(
  sql: Sql,
  tenantId: string,
  key: string,
  message: { title: string; body: string; tag: string; url: string },
  event: string,
) {
  const subs = await withTenant(sql, tenantId, async (tx) => {
    const won = await tx`
      insert into push_deliveries (tenant_id, key) values (${tenantId}, ${key})
      on conflict do nothing returning key`;
    if (!won[0]) return null;
    return alertTargets(
      tx,
      tenantId,
      tx`u.status = 'active' and u.role in ('owner', 'manager') and coalesce((u.prefs ->> 'push')::boolean, true)`,
    );
  });
  if (subs) await fanOut(sql, tenantId, subs, message, event, key);
}

async function fanOut(
  sql: Sql,
  tenantId: string,
  targets: Target[],
  message: NativeMessage,
  event: string,
  ref: string,
) {
  if (!targets.length) return;
  const results = await Promise.all(targets.map((t) => sendAlert(t, message)));
  await withTenant(sql, tenantId, async (tx) => {
    for (const [i, t] of targets.entries()) {
      const r = results[i]!;
      await recordPushAttempt(tx, tenantId, {
        subscriptionId: t.kind === 'web' && r.result !== 'gone' ? t.id : null,
        deviceId: t.kind === 'app' && r.result !== 'gone' ? t.id : null,
        userId: t.user_id,
        event,
        ref,
        channel: 'push',
        ...r,
      });
      await recordDelivery(tx, tenantId, t, r);
    }
    await emitAdminTx(tx, tenantId, 'alerts');
  });
}

/** A shopper waiting for the store in a Vendedor conversation (ADR 0031, law 13): one push per
 *  conversation per handoff, and again at each re-ping minute (`ping`); "assumir" opens it on
 *  the store's floor. Each person can turn these off apart from the other alerts (`pushWaiting`). */
export async function pushWaiting(sql: Sql, tenantId: string, threadId: string, ping = 0) {
  const job = await withTenant(sql, tenantId, async (tx) => {
    const t = (
      await tx<
        { since: Date; reason: string | null; name: string | null; preview: string | null }[]
      >`
        select t.waiting_since as since, t.owner_reason as reason,
          coalesce(t.checkout ->> 'name', split_part(t.profile_name, ' ', 1)) as name,
          (select coalesce(m.transcript, m.body) from shopper_messages m where m.thread_id = t.id
             and m.author = 'shopper' order by m.created_at desc limit 1) as preview
        from shopper_threads t
        where t.tenant_id = ${tenantId} and t.id = ${threadId} and t.waiting_since is not null
          and t.channel = 'whatsapp'`
    )[0];
    if (!t) return null;
    const won = await tx`
      insert into push_deliveries (tenant_id, key)
      values (${tenantId}, ${`vendedor.waiting:${threadId}:${t.since.toISOString()}${ping ? `:${ping}` : ''}`})
      on conflict do nothing returning key
    `;
    if (!won[0]) return null;
    const subs = await alertTargets(
      tx,
      tenantId,
      tx`u.status = 'active' and coalesce((u.prefs ->> 'push')::boolean, true) and coalesce((u.prefs ->> 'pushWaiting')::boolean, true)`,
    );
    return { t, subs };
  });
  if (!job) return;
  const { t, subs } = job;
  const minutes = Math.max(1, Math.round((Date.now() - t.since.getTime()) / 60_000));
  await fanOut(
    sql,
    tenantId,
    subs,
    {
      title: `${t.name || 'Um cliente'} precisa de você${t.reason ? ` · ${t.reason}` : ''}`,
      body: `${t.preview ? `“${t.preview.slice(0, 80)}” · ` : ''}esperando há ${minutes} min`,
      tag: `vendedor-${threadId}`,
      url: `/admin/vendedor/conversas/${threadId}`,
      threadId,
      actions: [{ action: 'take', title: 'assumir' }],
    },
    'vendedor.waiting',
    threadId,
  );
}

/** Minutes after a handoff at which a still-waiting shopper pings again; then it stops. */
export const WAITING_REPINGS = [5, 15] as const;

/** Nobody answered the shopper yet: "precisa de você" again at 5 and 15 min, and a WhatsApp to
 *  the owner and managers once per handoff if no ping reached a device (as orders do). An answer,
 *  or Duá taking back, clears waiting_since and ends both. */
export async function vendedorWaitingAlerts(sql: Sql, tenantId: string, opts: AlertOpts = {}) {
  const due = await withTenant(
    sql,
    tenantId,
    (tx) => tx<{ id: string; since: Date; mins: number; store: string }[]>`
      select t.id, t.waiting_since as since, s.name as store,
        floor(extract(epoch from now() - t.waiting_since) / 60)::int as mins
      from shopper_threads t join tenants s on s.id = t.tenant_id
      where t.tenant_id = ${tenantId} and t.waiting_since is not null and t.channel = 'whatsapp'
        and t.owner <> 'muted' and t.class not in ('personal', 'other')
        and t.waiting_since <= now() - make_interval(mins => ${WAITING_REPINGS[0]})
        and t.waiting_since > now() - interval '1 hour'
      order by t.waiting_since limit 20`,
  );
  for (const t of due) {
    const ping = [...WAITING_REPINGS].reverse().find((m) => t.mins >= m)!;
    if (anyPushConfigured()) await pushWaiting(sql, tenantId, t.id, ping);
    await waitingWhatsapp(sql, tenantId, t, opts);
  }
}

async function waitingWhatsapp(
  sql: Sql,
  tenantId: string,
  t: { id: string; since: Date; mins: number; store: string },
  opts: AlertOpts,
) {
  const notify = opts.notify;
  if (!notify) return;
  const people = await withTenant(sql, tenantId, async (tx) => {
    const reached = await tx`
      select 1 from push_attempts where tenant_id = ${tenantId} and event = 'vendedor.waiting'
        and ref = ${t.id} and channel = 'push' and result = 'ok' and at >= ${t.since} limit 1`;
    if (reached.length) return null;
    const won = await tx`
      insert into push_deliveries (tenant_id, key)
      values (${tenantId}, ${`vendedor.whatsapp:${t.id}:${t.since.toISOString()}`})
      on conflict do nothing returning key`;
    if (!won[0]) return null;
    return tx<{ id: string; phone: string }[]>`
      select id, phone from merchant_users
      where tenant_id = ${tenantId} and status = 'active' and role in ('owner', 'manager')
        and coalesce((prefs ->> 'whatsappAlerts')::boolean, true)
        and coalesce((prefs ->> 'pushWaiting')::boolean, true)`;
  });
  if (!people) return;
  // the store's own shopper stays out of a message sent from the platform's number
  const link = opts.adminOrigin
    ? `Responda em ${opts.adminOrigin}/admin/vendedor/conversas/${t.id}`
    : 'Abra o painel da Venduá para responder.';
  const text = `Venduá: um cliente está esperando por você numa conversa do Duá da ${t.store} há ${t.mins} min, e o aviso não chegou em nenhum aparelho. ${link}`;
  const results: { userId: string | null; r: PushResult }[] = [];
  for (const p of people) {
    try {
      await notify.whatsapp(p.phone, text);
      results.push({ userId: p.id, r: { result: 'ok', detail: null } });
    } catch (err) {
      results.push({
        userId: p.id,
        r: { result: 'error', detail: String((err as Error).message ?? err).slice(0, 200) },
      });
    }
  }
  if (!results.length)
    results.push({
      userId: null,
      r: { result: 'error', detail: 'nobody opted in to WhatsApp alerts' },
    });
  await withTenant(sql, tenantId, async (tx) => {
    for (const { userId, r } of results)
      await recordPushAttempt(tx, tenantId, {
        subscriptionId: null,
        userId,
        event: 'vendedor.whatsapp',
        ref: t.id,
        channel: 'whatsapp',
        ...r,
      });
    await emitAdminTx(tx, tenantId, 'alerts');
  });
}

/** A new number Duá can't tell is a customer (ADR 0033): "é cliente?", once per thread per
 *  `asked_at` (the ingest and the triage set it at most once a day). Never for personal ones. */
export async function pushAsk(sql: Sql, tenantId: string, threadId: string) {
  const job = await withTenant(sql, tenantId, async (tx) => {
    const t = (
      await tx<{ asked: Date; name: string | null; phone: string | null }[]>`
        select asked_at as asked, profile_name as name, phone from shopper_threads
        where tenant_id = ${tenantId} and id = ${threadId} and class = 'ask'
          and asked_at is not null and channel = 'whatsapp' and owner <> 'muted'`
    )[0];
    if (!t) return null;
    const won = await tx`
      insert into push_deliveries (tenant_id, key)
      values (${tenantId}, ${`vendedor.ask:${threadId}:${t.asked.toISOString()}`})
      on conflict do nothing returning key
    `;
    if (!won[0]) return null;
    const subs = await alertTargets(
      tx,
      tenantId,
      tx`u.status = 'active' and coalesce((u.prefs ->> 'push')::boolean, true)`,
    );
    return { t, subs };
  });
  if (!job) return;
  const who = job.t.name?.trim() || maskPhone(job.t.phone) || 'Um contato';
  await fanOut(
    sql,
    tenantId,
    job.subs,
    {
      title: 'Novo contato no WhatsApp',
      body: `${who} — é cliente?`,
      tag: `vendedor-ask-${threadId}`,
      url: `/admin/vendedor/conversas/${threadId}`,
      threadId,
      // the decision is made in the conversation; "assumir" (the default for a thread) isn't it
      actions: [{ action: 'open', title: 'abrir' }],
    },
    'vendedor.ask',
    threadId,
  );
}

export async function pushOrder(sql: Sql, tenantId: string, orderId: string, reminder = false) {
  const job = await withTenant(sql, tenantId, async (tx) => {
    if (!reminder) {
      const won = await tx`
        insert into push_deliveries (tenant_id, key) values (${tenantId}, ${`order.placed:${orderId}`})
        on conflict do nothing returning key
      `;
      if (!won[0]) return null;
    }
    const order = (
      await tx<{ number: number; name: string; total: number; mode: string }[]>`
        select number, customer ->> 'name' as name, total_cents as total, delivery ->> 'mode' as mode
        from orders where tenant_id = ${tenantId} and id = ${orderId}
          and state = 'placed' and merchant_alert_seen_at is null
      `
    )[0];
    if (!order) return null;
    const subs = await alertTargets(
      tx,
      tenantId,
      tx`u.status = 'active' and coalesce((u.prefs ->> 'push')::boolean, true)`,
    );
    return { order, subs: reminder ? subs.filter((t) => t.kind === 'web') : subs };
  });
  if (!job) return;
  const { order, subs } = job;
  if (
    !subs.length ||
    !(await withTenant(sql, tenantId, (tx) => orderAlertPendingTx(tx, tenantId, orderId)))
  )
    return;
  await fanOut(
    sql,
    tenantId,
    subs,
    {
      title: reminder ? `Pedido #${order.number} aguarda aceite` : `Pedido #${order.number} chegou`,
      body: `${order.name.split(' ')[0]} · ${brl(order.total)} · ${order.mode === 'delivery' ? 'entrega' : 'retirada'}`,
      tag: `order-${orderId}`,
      url: `/admin/pedidos/${orderId}`,
      orderId,
      actions: [{ action: 'accept', title: 'aceitar' }],
    },
    reminder ? 'order.reminder' : 'order.placed',
    orderId,
  );
}

export async function pushPayment(sql: Sql, tenantId: string, orderId: string) {
  const job = await withTenant(sql, tenantId, async (tx) => {
    const won = await tx`
      insert into push_deliveries (tenant_id, key) values (${tenantId}, ${`payment.received:${orderId}`})
      on conflict do nothing returning key
    `;
    if (!won[0]) return null;
    const order = (
      await tx<{ number: number; cents: number; method: string | null }[]>`
        select o.number, o.payment ->> 'method' as method,
               coalesce((select p.amount_cents from payments p
                          where p.tenant_id = o.tenant_id and p.order_id = o.id and p.status = 'approved'
                          order by p.approved_at desc nulls last limit 1), o.total_cents) as cents
        from orders o where o.tenant_id = ${tenantId} and o.id = ${orderId}
      `
    )[0];
    const subs = await alertTargets(
      tx,
      tenantId,
      tx`u.status = 'active' and coalesce((u.prefs ->> 'push')::boolean, true) and coalesce((u.prefs ->> 'pushPayments')::boolean, true)`,
    );
    return order ? { order, subs } : null;
  });
  if (!job) return;
  const { order, subs } = job;
  await fanOut(
    sql,
    tenantId,
    subs,
    {
      title: 'Pagamento recebido',
      body: `${brl(order.cents)} · pedido #${order.number}${order.method === 'pix' ? ' · Pix' : order.method === 'card_online' ? ' · cartão' : ''}`,
      tag: `payment-${orderId}`,
      url: `/admin/pedidos/${orderId}`,
      orderId,
    },
    'payment.received',
    orderId,
  );
}

/** If WhatsApp reconnects, an older round should expire before the next reminder goes out. */
const TEAM_WA_TTL_MS = 60_000;
const FALLBACK_WA_TTL_MS = 30 * 60_000;
/** per store: one store's runaway mustn't flood the number that sends every store's sign-in codes */
const TEAM_WA_PER_HOUR = 300;
/** the sweep sends what the live event missed (a restart between commit and notify) this far back */
const TEAM_WA_CATCH_UP = '10 minutes';
const TEAM_MODE: Record<string, string> = {
  delivery: 'entrega',
  pickup: 'retirada',
  dine_in: 'mesa',
};

export function teamOrderText(
  o: {
    store: string;
    number: number;
    total: number;
    mode: string | null;
    items: number;
    scheduled: string | null;
  },
  opts: { link: string | null; first: boolean; reminder?: boolean },
): string {
  const day = o.scheduled ? /^\d{4}-(\d{2})-(\d{2})/.exec(o.scheduled) : null;
  const bits = [
    brl(o.total),
    TEAM_MODE[o.mode ?? ''] ?? null,
    o.items ? `${o.items} ${o.items === 1 ? 'item' : 'itens'}` : null,
    day ? `para ${day[2]}/${day[1]}` : null,
  ].filter(Boolean);
  const link = opts.link ? `Veja em ${opts.link}` : 'Abra o painel da Venduá para ver.';
  const footer = opts.first
    ? '\n\n_Este aviso está ligado para você na equipe da loja. Para parar, desligue em Perfil › Avisos no painel._'
    : '';
  const status = opts.reminder ? 'ainda aguarda aceite' : 'chegou';
  return `Venduá · ${o.store}: pedido #${o.number} ${status}. ${bits.join(' · ')}.\n${link}${footer}`;
}

/** "Pedido novo no WhatsApp": every order the store receives also goes, from Venduá's number,
 *  to each person who has it on (in Perfil, or the owner in Equipe). One replica wins each order
 *  (push_deliveries); the outbox dedupes per person. The shopper stays out of the message. */
export async function whatsappOrder(
  sql: Sql,
  tenantId: string,
  orderId: string,
  opts: AlertOpts,
  round = 0,
) {
  const notify = opts.notify;
  if (!notify) return;
  const event = round ? 'order.team.reminder' : 'order.team';
  const job = await withTenant(sql, tenantId, async (tx) => {
    if (!round) {
      const won = await tx`
        insert into push_deliveries (tenant_id, key) values (${tenantId}, ${`order.team:${orderId}`})
        on conflict do nothing returning key
      `;
      if (!won[0]) return null;
    }
    // a PDV sale was made by the team itself: nothing arrived
    const order = (
      await tx<
        {
          store: string;
          number: number;
          total: number;
          mode: string | null;
          items: number;
          scheduled: string | null;
        }[]
      >`
        select t.name as store, o.number, o.total_cents as total, o.delivery ->> 'mode' as mode,
               o.scheduled_for::text as scheduled,
               (select coalesce(sum(i.qty), 0)::int from order_items i
                 where i.tenant_id = o.tenant_id and i.order_id = o.id) as items
        from orders o join tenants t on t.id = o.tenant_id
        where o.tenant_id = ${tenantId} and o.id = ${orderId} and o.source <> 'pdv'
          and o.state = 'placed' and o.merchant_alert_seen_at is null
      `
    )[0];
    if (!order) return null;
    const people = await tx<{ id: string; phone: string; first: boolean }[]>`
      select u.id, u.phone, not exists (
               select 1 from push_attempts a
               where a.tenant_id = u.tenant_id and a.user_id = u.id
                 and a.event in ('order.team', 'order.team.reminder') and a.result = 'ok') as first
      from merchant_users u
      where u.tenant_id = ${tenantId} and u.status = 'active'
        and coalesce((u.prefs ->> 'whatsappOrders')::boolean, false)
      order by u.created_at limit 20
    `;
    if (!people.length) return null;
    const sent = (
      await tx<{ n: number }[]>`
        select count(*)::int as n from push_attempts
        where tenant_id = ${tenantId} and event in ('order.team', 'order.team.reminder')
          and at > now() - interval '1 hour'
      `
    )[0]!.n;
    return { order, people, full: sent + people.length > TEAM_WA_PER_HOUR };
  });
  if (!job) return;
  const { order, people, full } = job;
  const link = opts.adminOrigin ? `${opts.adminOrigin}/admin/pedidos/${orderId}` : null;
  const results: { userId: string | null; r: PushResult }[] = [];
  if (full) results.push({ userId: null, r: { result: 'error', detail: 'hourly limit' } });
  else
    for (const p of people) {
      try {
        await notify.whatsapp(
          p.phone,
          teamOrderText(order, { link, first: p.first, reminder: round > 0 }),
          {
            dedupeKey: round
              ? `${event}:${orderId}:${round}:${p.id}`
              : `${event}:${orderId}:${p.id}`,
            ttlMs: TEAM_WA_TTL_MS,
            orderAlert: { tenantId, orderId },
          },
        );
        results.push({ userId: p.id, r: { result: 'ok', detail: null } });
      } catch (err) {
        results.push({
          userId: p.id,
          r: { result: 'error', detail: String((err as Error).message ?? err).slice(0, 200) },
        });
      }
    }
  await withTenant(sql, tenantId, async (tx) => {
    for (const { userId, r } of results)
      await recordPushAttempt(tx, tenantId, {
        subscriptionId: null,
        userId,
        event,
        ref: orderId,
        channel: 'whatsapp',
        ...r,
      });
    await emitAdminTx(tx, tenantId, 'alerts');
  });
}

/** The minute sweep's half of `whatsappOrder`: recent orders the live event never claimed. */
async function whatsappOrderCatchUp(sql: Sql, tenantId: string, opts: AlertOpts) {
  if (!opts.notify) return;
  const due = await withTenant(
    sql,
    tenantId,
    (tx) => tx<{ id: string }[]>`
      select o.id from orders o
      where o.tenant_id = ${tenantId} and o.source <> 'pdv'
        and o.state = 'placed' and o.merchant_alert_seen_at is null
        and o.merchant_alert_reminders = 0
        and o.placed_at > now() - ${TEAM_WA_CATCH_UP}::interval
        and exists (
          select 1 from merchant_users u
          where u.tenant_id = o.tenant_id and u.status = 'active'
            and coalesce((u.prefs ->> 'whatsappOrders')::boolean, false)
        )
        and not exists (
          select 1 from push_deliveries d
          where d.tenant_id = o.tenant_id and d.key = 'order.team:' || o.id::text
        )
      order by o.placed_at limit 20
    `,
  );
  for (const o of due) await whatsappOrder(sql, tenantId, o.id, opts);
}

/** An order still waiting past the accept target whose push reached no device → WhatsApp
 *  to the owners and managers, once per order. */
async function whatsappFallback(sql: Sql, tenantId: string, opts: AlertOpts) {
  const notify = opts.notify;
  if (!notify) return;
  const jobs = await withTenant(sql, tenantId, async (tx) => {
    const due = await tx<{ id: string; number: number; mins: number; store: string }[]>`
      select o.id, o.number, t.name as store,
             floor(extract(epoch from now() - o.placed_at) / 60)::int as mins
      from orders o join tenants t on t.id = o.tenant_id
        left join store_settings s on s.tenant_id = o.tenant_id
      where o.tenant_id = ${tenantId} and o.state = 'placed'
        and o.merchant_alert_seen_at is null and o.source <> 'pdv'
        and o.placed_at > now() - ${FALLBACK_WINDOW}::interval
        and o.placed_at < now() - make_interval(mins => coalesce(s.accept_target_minutes, 5))
        and not exists (
          select 1 from push_attempts a
          where a.tenant_id = o.tenant_id and a.event in ('order.placed', 'order.reminder') and a.ref = o.id::text
            and a.channel = 'push' and a.result = 'ok'
        )
        and not exists (
          select 1 from push_deliveries d
          where d.tenant_id = o.tenant_id and d.key = 'order.whatsapp:' || o.id::text
        )
      order by o.placed_at limit 20
    `;
    if (!due.length) return [];
    const people = await tx<{ id: string; phone: string }[]>`
      select id, phone from merchant_users
      where tenant_id = ${tenantId} and status = 'active' and role in ('owner', 'manager')
        and coalesce((prefs ->> 'whatsappAlerts')::boolean, true)
    `;
    // whoever already got the order itself on WhatsApp heard of it there
    const told = await tx<{ ref: string; user_id: string }[]>`
      select ref, user_id from push_attempts
      where tenant_id = ${tenantId} and event in ('order.team', 'order.team.reminder') and result = 'ok'
        and ref = any(${due.map((o) => o.id)}::text[])
    `;
    const out: {
      order: (typeof due)[number];
      people: { id: string; phone: string }[];
      heard: boolean;
    }[] = [];
    for (const o of due) {
      const won = await tx`
        insert into push_deliveries (tenant_id, key) values (${tenantId}, ${`order.whatsapp:${o.id}`})
        on conflict do nothing returning key
      `;
      const rest = people.filter(
        (p) => !told.some((t) => t.ref === String(o.id) && t.user_id === p.id),
      );
      if (won[0]) out.push({ order: o, people: rest, heard: rest.length < people.length });
    }
    return out;
  });
  for (const { order, people, heard } of jobs) {
    if (!(await withTenant(sql, tenantId, (tx) => orderAlertPendingTx(tx, tenantId, order.id))))
      continue;
    const link = opts.adminOrigin
      ? `Aceite em ${opts.adminOrigin}/admin/pedidos/${order.id}`
      : 'Abra o painel da Venduá para aceitar.';
    const text = `Venduá: o pedido #${order.number} da ${order.store} está esperando há ${order.mins} min e o aviso não chegou em nenhum aparelho. ${link}`;
    const results: { userId: string; r: PushResult }[] = [];
    for (const p of people) {
      try {
        await notify.whatsapp(p.phone, text, {
          dedupeKey: `order.whatsapp:${order.id}:${p.id}`,
          ttlMs: FALLBACK_WA_TTL_MS,
          orderAlert: { tenantId, orderId: order.id },
        });
        results.push({ userId: p.id, r: { result: 'ok', detail: null } });
      } catch (err) {
        results.push({
          userId: p.id,
          r: { result: 'error', detail: String((err as Error).message ?? err).slice(0, 200) },
        });
      }
    }
    await withTenant(sql, tenantId, async (tx) => {
      for (const { userId, r } of results)
        await recordPushAttempt(tx, tenantId, {
          subscriptionId: null,
          userId,
          event: 'order.whatsapp',
          ref: order.id,
          channel: 'whatsapp',
          ...r,
        });
      if (!results.length && !heard)
        await recordPushAttempt(tx, tenantId, {
          subscriptionId: null,
          userId: null,
          event: 'order.whatsapp',
          ref: order.id,
          channel: 'whatsapp',
          result: 'error',
          detail: 'nobody opted in to WhatsApp alerts',
        });
      await emitAdminTx(tx, tenantId, 'alerts');
    });
  }
}

/** Advance one round per sweep. After an interruption the next delay starts from the actual round. */
async function remindNewOrders(sql: Sql, tenantId: string, opts: AlertOpts) {
  const webPush = !!vapidPublicKey();
  if (!webPush && !opts.notify) return;
  const due = await withTenant(
    sql,
    tenantId,
    (tx) => tx<{ id: string; round: number }[]>`
    with due as (
      select id from orders
      where tenant_id = ${tenantId} and state = 'placed' and source <> 'pdv'
        and merchant_alert_seen_at is null and merchant_alert_reminders < 3
        and placed_at > now() - interval '15 minutes'
        and coalesce(merchant_alert_reminded_at, placed_at) + case merchant_alert_reminders
          when 0 then interval '1 minute'
          when 1 then interval '2 minutes'
          else interval '4 minutes'
        end <= now()
      order by placed_at, id limit 20
      for no key update skip locked
    )
    update orders o set merchant_alert_reminders = o.merchant_alert_reminders + 1,
      merchant_alert_reminded_at = now()
    from due where o.tenant_id = ${tenantId} and o.id = due.id
    returning o.id, o.merchant_alert_reminders as round
  `,
  );
  for (const { id, round } of due) {
    await Promise.allSettled([
      webPush && pushOrder(sql, tenantId, id, true),
      whatsappOrder(sql, tenantId, id, opts, round),
    ]).then((results) => {
      for (const r of results)
        if (r.status === 'rejected')
          workLog.warn({ err: r.reason, tenantId, orderId: id }, 'order alert reminder failed');
    });
  }
}

/** Once a minute: "esgotado hoje" ends at midnight, a timed pause clears its row, "muitos
 *  pedidos agora" ends, a missed new-order alert falls back to WhatsApp; hourly, retention. */
export async function sweepAdmin(sql: Sql, opts: AlertOpts = {}) {
  const tenants = await sql<{ id: string }[]>`select id from tenants where status = 'active'`;
  const prune = Date.now() >= nextPruneAt;
  if (prune) nextPruneAt = Date.now() + PRUNE_EVERY_MS;
  for (const t of tenants) {
    // one store's bad row must not stall the sweep for every store after it
    try {
      await sweepTenant(sql, t.id);
    } catch (err) {
      workLog.warn({ err, tenantId: t.id }, 'admin sweep failed for tenant');
    }
    await remindNewOrders(sql, t.id, opts).catch((err) =>
      workLog.warn({ err, tenantId: t.id }, 'order alert reminders failed'),
    );
    await whatsappOrderCatchUp(sql, t.id, opts).catch((err) =>
      workLog.warn({ err, tenantId: t.id }, 'team whatsapp catch-up failed'),
    );
    await whatsappFallback(sql, t.id, opts).catch((err) =>
      workLog.warn({ err, tenantId: t.id }, 'whatsapp alert fallback failed'),
    );
    await vendedorWaitingAlerts(sql, t.id, opts).catch((err) =>
      workLog.warn({ err, tenantId: t.id }, 'vendedor waiting re-ping failed'),
    );
    // "avise-me quando abrir": the store opened (hours or a resume) — its subscribers, once
    await withTenant(sql, t.id, (tx) => wakeStoreWaitlist(tx, t.id)).catch((err) =>
      workLog.warn({ err, tenantId: t.id }, 'store waitlist wake failed'),
    );
    // the bag reminder a shopper asked for at checkout, an hour after they stopped
    await cartReminderPass(sql, t.id).catch((err) =>
      workLog.warn({ err, tenantId: t.id }, 'bag reminder pass failed'),
    );
    // Freio automático: the kitchen's queue measured, the level stepped, delivery braked or not
    await withTenant(sql, t.id, (tx) =>
      freioPassTx(tx, t.id, new Date(), {
        audit: (summary) =>
          audit(tx, t.id, FREIO_ACTOR, { action: 'store.freio', entity: 'store', summary }),
        emitStore: () => emitAdminTx(tx, t.id, 'store'),
      }),
    )
      .then(
        (push) =>
          push &&
          pushManagers(
            sql,
            t.id,
            push.key,
            { title: push.title, body: push.body, tag: 'freio', url: '/admin/' },
            'freio',
          ),
      )
      .catch((err) => workLog.warn({ err, tenantId: t.id }, 'freio pass failed'));
    // Freio › atraso avisado: an order about to miss its promise, said before it's asked
    await withTenant(sql, t.id, (tx) => latePassTx(tx, t.id, new Date()))
      .then(async (pushes) => {
        for (const p of pushes)
          await pushManagers(
            sql,
            t.id,
            p.key,
            { title: p.title, body: p.body, tag: p.key, url: '/admin/' },
            'freio.late',
          );
      })
      .catch((err) => workLog.warn({ err, tenantId: t.id }, 'late order pass failed'));
    // Status do dia: today's post prepared at the owner's hour, and a push to go post it
    await statusDayPass(sql, t.id)
      .then(
        (post) =>
          post &&
          pushManagers(
            sql,
            t.id,
            `status:${post.id}`,
            {
              title: 'Seu status de hoje está pronto',
              body: `${post.products} ${post.products === 1 ? 'imagem' : 'imagens'} com o link da loja. Toque para postar.`,
              tag: 'status-do-dia',
              url: '/admin/marketing/status',
            },
            'status.ready',
          ),
      )
      .catch((err) => workLog.warn({ err, tenantId: t.id }, 'status do dia pass failed'));
    // "o de sempre": a shopper who asked, a week or more after their last order
    await usualReminderPass(sql, t.id).catch((err) =>
      workLog.warn({ err, tenantId: t.id }, 'usual reminder pass failed'),
    );
    // Festa calculada F0: tomorrow's encomendas hear from the store the day before
    await eveReminderPass(sql, t.id).catch((err) =>
      workLog.warn({ err, tenantId: t.id }, 'eve reminder pass failed'),
    );
    // Plano semanal (0127): each subscription's week, placed while the store is open
    await planCyclePass(sql, t.id, opts.provider).catch((err) =>
      workLog.warn({ err, tenantId: t.id }, 'plan cycle pass failed'),
    );
    // ...and a week whose Pix hasn't landed by the day before: the shopper and the store hear it
    await planPaymentPass(sql, t.id)
      .then(async (pushes) => {
        for (const p of pushes)
          await pushManagers(
            sql,
            t.id,
            p.key,
            { title: p.title, body: p.body, tag: p.key, url: '/admin/pedidos/agendados' },
            'plan.pix',
          );
      })
      .catch((err) => workLog.warn({ err, tenantId: t.id }, 'plan payment pass failed'));
    if (prune)
      await pruneTenant(sql, t.id).catch((err) =>
        workLog.warn({ err, tenantId: t.id }, 'retention prune failed'),
      );
  }
}

const PRUNE_EVERY_MS = 60 * 60_000;
const PRUNE_BATCH = 1000;
let nextPruneAt = 0;

/** Retention: funnel events past 13 months (web analytics' horizon), and carts that never held a
 *  line after 14 quiet days — every storefront session mints one. A cart an order, a Vendedor
 *  thread or a reminder points at stays. Batched: a backlog drains over a few passes. */
export async function pruneTenant(sql: Sql, tenantId: string) {
  await withTenant(sql, tenantId, async (tx) => {
    await tx`
      delete from analytics_events where id in (
        select id from analytics_events
        where tenant_id = ${tenantId} and at < now() - interval '13 months'
        limit ${PRUNE_BATCH}
      )
    `;
    await tx`
      delete from carts where id in (
        select c.id from carts c
        where c.tenant_id = ${tenantId} and c.status = 'open'
          and c.updated_at < now() - interval '14 days'
          and not exists (select 1 from cart_items i where i.cart_id = c.id)
          and not exists (select 1 from orders o where o.cart_id = c.id)
          and not exists (select 1 from shopper_threads t where t.cart_id = c.id)
          and not exists (select 1 from cart_reminders r where r.cart_id = c.id)
        limit ${PRUNE_BATCH}
      )
      -- re-read on the row itself: a line added while this waited touched updated_at
      and updated_at < now() - interval '14 days'
    `;
  });
}

async function sweepTenant(sql: Sql, tenantId: string) {
  await withTenant(sql, tenantId, async (tx) => {
    const due = await tx<{ id: string; status: string }[]>`
      select id, status from products where tenant_id = ${tenantId} and sold_out_until is not null and sold_out_until <= now()
    `;
    for (const p of due) {
      // only "esgotado hoje" comes back: an archived/hidden product with a stale timer stays put
      if (p.status === 'sold_out') await setStock(tx, tenantId, p.id, { status: 'active' });
      await tx`update products set sold_out_until = null where id = ${p.id}`;
    }
    // a store waiting for its first plan payment stays paused whatever the timer said
    const resumed = await tx`
      update store_settings set status_override = null, resumes_at = null
      where tenant_id = ${tenantId} and status_override is not null and resumes_at is not null
        and resumes_at <= now() and not billing_hold
      returning tenant_id
    `;
    // "muitos pedidos agora" always ends; one turned on with no end (the CRM) gets the default,
    // and an end left on a store back to normal goes, so turning it on again can't end at once
    const demand = await tx`
      update store_settings set
        demand_level = case when demand_level = 'high' and demand_until is null then 'high' else 'normal' end,
        demand_until = case when demand_level = 'high' and demand_until is null
                            then now() + make_interval(mins => ${DEMAND_DEFAULT_MINUTES}) end
      where tenant_id = ${tenantId} and (
        (demand_level = 'high' and (demand_until is null or demand_until <= now()))
        or (demand_level = 'normal' and demand_until is not null))
      returning tenant_id
    `;
    if (due.length) await emitAdminTx(tx, tenantId, 'catalog');
    if (resumed.length || demand.length) await emitAdminTx(tx, tenantId, 'store');
    await tx`delete from push_deliveries where tenant_id = ${tenantId} and created_at < now() - interval '2 days'`;
    await tx`delete from push_attempts where tenant_id = ${tenantId} and at < now() - interval '30 days'`;
  });
}

export function startAdminSweeper(
  sql: Sql,
  opts: AlertOpts = {},
  // one Core sweeps at a time (job-lease.ts); a test passes its own
  owns: () => Promise<boolean> = () => ownsJob(sql, 'admin.sweep', 180_000),
): () => void {
  let running = false;
  const timer = setInterval(() => {
    // a slow pass holds a pool connection — never stack a second one behind it
    if (running) return;
    running = true;
    void owns()
      .then((mine) => (mine ? sweepAdmin(sql, opts) : undefined))
      .catch((err) => workLog.warn({ err }, 'admin sweep failed'))
      .finally(() => {
        running = false;
      });
  }, 60_000);
  return () => clearInterval(timer);
}
