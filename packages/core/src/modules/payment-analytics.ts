import type { Sql } from '../platform/db.ts';

export async function recordPaymentAnalytics(
  tx: Sql,
  tenantId: string,
  orderId: string,
  name: 'order_paid' | 'order_refunded',
  occurrence: number,
  cents: number | null,
) {
  await tx`
    insert into analytics_events (tenant_id, name, at, session_id, visitor_id, props)
    select o.tenant_id, ${name}, now(),
      coalesce(placed.props->>'analytics_session_id', o.cart_id::text, o.id::text), placed.visitor_id,
      jsonb_build_object('order_id', o.id, 'occurrence', ${String(occurrence)}::text,
        'value', ${cents}::int, 'attribution', placed.props->'attribution')
    from orders o
    left join lateral (
      select e.props, e.visitor_id from analytics_events e
      where e.tenant_id = o.tenant_id and e.session_id = o.cart_id::text
        and e.name = 'order_placed' and e.props->>'order_id' = o.id::text
      order by e.id desc limit 1
    ) placed on true
    where o.tenant_id = ${tenantId} and o.id = ${orderId}
    on conflict do nothing
  `;
}

export interface PaidSource {
  source: string;
  medium: string;
  campaign: string;
  paid: number;
}

export function paidSources(tx: Sql, tz: string, from: string, to: string, tenantId?: string) {
  return tx<PaidSource[]>`
    select coalesce(props->'attribution'->>'source', props->'attribution'->>'referrer', '') as source,
      coalesce(props->'attribution'->>'medium', '') as medium,
      coalesce(props->'attribution'->>'campaign', '') as campaign, count(*)::int as paid
    from analytics_events where name = 'order_paid'
      and at >= ${from}::date::timestamp at time zone ${tz}
      and at < (${to}::date + 1)::timestamp at time zone ${tz}
      ${tenantId ? tx`and tenant_id = ${tenantId}` : tx``}
    group by 1, 2, 3 order by paid desc, 1, 2, 3 limit 20
  `;
}
