alter table orders
  add column merchant_alert_seen_at timestamptz,
  add column merchant_alert_reminders smallint not null default 0,
  add column merchant_alert_reminded_at timestamptz;

create index platform_wa_order_alert_receipts on platform_wa_outbox (session, wa_id)
  where purpose = 'notice' and ref like 'order-alert:%';
