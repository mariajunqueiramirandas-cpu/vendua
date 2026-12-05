import type { Sql } from '../platform/db.ts';

export function storefrontSessionCount(tx: Sql) {
  return tx`count(distinct (tenant_id, session_id))
    filter (where name not in ('order_placed', 'delivery_quoted', 'order_paid', 'order_refunded'))::int`;
}

export interface BrowserCounts {
  uniqueVisitors: number;
  returningVisitors: number;
  unlinkedViews: number;
}

export const emptyBrowserCounts: BrowserCounts = {
  uniqueVisitors: 0,
  returningVisitors: 0,
  unlinkedViews: 0,
};

export async function storefrontAudience(
  tx: Sql,
  tz: string,
  from: string,
  to: string,
  tenantId?: string,
) {
  const start = tx`${from}::date::timestamp at time zone ${tz}`;
  const end = tx`(${to}::date + 1)::timestamp at time zone ${tz}`;
  const scope = tenantId ? tx`and tenant_id = ${tenantId}` : tx``;
  return tx<(BrowserCounts & { tenantId: string })[]>`
    with activity as (
      select tenant_id, at, visitor_id from analytics_events
      where (visitor_id is not null or name = 'page_view')
        and name not in ('order_placed', 'order_paid', 'order_refunded')
        and at >= ${start} and at < ${end} ${scope}
    ), browsers as (
      select tenant_id, visitor_id,
        min((at at time zone ${tz})::date) as first_day,
        max((at at time zone ${tz})::date) as last_day
      from activity where visitor_id is not null
      group by tenant_id, visitor_id
    ), counts as (
      select tenant_id, count(*)::int as unique_visitors,
        count(*) filter (where first_day <> last_day or exists (
          select 1 from analytics_events h
          where h.tenant_id = b.tenant_id and h.visitor_id = b.visitor_id
            and h.at < ${start}
            and h.name not in ('order_placed', 'order_paid', 'order_refunded')
        ))::int as returning_visitors
      from browsers b group by tenant_id
    )
    select v.tenant_id as "tenantId",
      coalesce(c.unique_visitors, 0) as "uniqueVisitors",
      coalesce(c.returning_visitors, 0) as "returningVisitors",
      v.unlinked_views as "unlinkedViews"
    from (
      select tenant_id, count(*) filter (where visitor_id is null)::int as unlinked_views
      from activity group by tenant_id
    ) v left join counts c using (tenant_id)
  `;
}
