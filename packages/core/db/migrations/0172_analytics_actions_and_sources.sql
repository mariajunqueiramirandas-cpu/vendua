alter table web_analytics_events
  add column event_name text not null default 'page_view',
  add column action text;

alter table provisionings add column signup_attribution jsonb;

create index analytics_placed_cart
  on analytics_events (tenant_id, session_id) where name = 'order_placed';

create unique index analytics_order_payment_occurrence
  on analytics_events (tenant_id, name, (props->>'order_id'), (props->>'occurrence'))
  where name in ('order_paid', 'order_refunded');
