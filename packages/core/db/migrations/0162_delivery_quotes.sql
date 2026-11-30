alter table products add column if not exists delivery_policy text not null default 'store_default';
alter table products drop constraint if exists products_delivery_policy_check;
alter table products add constraint products_delivery_policy_check
  check (delivery_policy in ('store_default', 'pickup_only', 'pickup_or_quote')) not valid;

-- The terms agreed at checkout while the fee is unknown. Cleared when the store quotes it.
alter table orders add column if not exists delivery_quote_terms jsonb;
