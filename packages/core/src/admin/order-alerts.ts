import type { Sql } from '../platform/db.ts';
import { UUID_RE } from '../platform/http.ts';
import { emitAdminTx } from './live.ts';

export async function markOrderAlertsSeenTx(tx: Sql, tenantId: string, ids: string[]) {
  const seen = await tx<{ id: string; number: number }[]>`
    update orders set merchant_alert_seen_at = now()
    where tenant_id = ${tenantId} and id = any(${ids}::uuid[])
      and state = 'placed' and merchant_alert_seen_at is null
    returning id, number
  `;
  for (const { id } of seen) await emitAdminTx(tx, tenantId, 'order.alert_seen', id);
  return seen;
}

export async function orderAlertStatusTx(tx: Sql, tenantId: string, id: string) {
  const [order] = await tx<{ awaitingAcceptance: boolean; pending: boolean }[]>`
    select state = 'placed' as "awaitingAcceptance",
      state = 'placed' and merchant_alert_seen_at is null as pending
    from orders where tenant_id = ${tenantId} and id = ${id}
  `;
  return order ?? { awaitingAcceptance: false, pending: false };
}

export async function orderAlertPendingTx(tx: Sql, tenantId: string, id: string) {
  return (await orderAlertStatusTx(tx, tenantId, id)).pending;
}

export const orderAlertRef = (tenantId: string, orderId: string) =>
  `order-alert:${tenantId}:${orderId}`;

function parseRef(ref: string | null) {
  const [kind, tenantId, orderId, extra] = ref?.split(':', 4) ?? [];
  return kind === 'order-alert' &&
    tenantId &&
    orderId &&
    extra === undefined &&
    UUID_RE.test(tenantId) &&
    UUID_RE.test(orderId)
    ? { tenantId, orderId }
    : null;
}

/** Outbox senders hold control scope. Narrow order access to the tenant in the stored ref. */
async function inOrderTenant<T>(tx: Sql, tenantId: string, work: () => Promise<T>) {
  const [scope] = await tx<{ prior: string | null }[]>`
    select current_setting('vendua.tenant_id', true) as prior`;
  await tx`select set_config('vendua.tenant_id', ${tenantId}, true)`;
  const result = await work();
  await tx`select set_config('vendua.tenant_id', ${scope?.prior ?? ''}, true)`;
  return result;
}

export async function prepareOrderAlertTx(
  tx: Sql,
  row: { id: string; purpose: string; ref: string | null },
) {
  const ref = row.purpose === 'notice' ? parseRef(row.ref) : null;
  if (!ref) return true;
  const pending = await inOrderTenant(tx, ref.tenantId, () =>
    orderAlertPendingTx(tx, ref.tenantId, ref.orderId),
  );
  if (pending) return true;
  await tx`update platform_wa_outbox set status = 'expired', lease_until = null where id = ${row.id}`;
  return false;
}

export async function recordOrderAlertReceiptsTx(tx: Sql, session: string, ids: string[]) {
  const rows = await tx<{ ref: string }[]>`
    select distinct ref from platform_wa_outbox
    where session = ${session} and wa_id = any(${ids}::text[])
      and purpose = 'notice' and ref like 'order-alert:%'
    order by ref
  `;
  for (const row of rows) {
    const ref = parseRef(row.ref);
    if (ref)
      await inOrderTenant(tx, ref.tenantId, () =>
        markOrderAlertsSeenTx(tx, ref.tenantId, [ref.orderId]),
      );
  }
}
