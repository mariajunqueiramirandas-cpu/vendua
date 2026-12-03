alter table products add column customization jsonb not null default '{}';
alter table cart_items add column custom_text jsonb not null default '{}';
alter table order_items add column custom_text jsonb not null default '{}';

-- A long list of UUIDs can exceed PostgreSQL's B-tree tuple limit.
alter table cart_items add column configuration_key text generated always as (
  md5(modifier_ids::text || chr(31) || modifier_qty::text || chr(31) ||
      combo_selections::text || chr(31) || length(note)::text || ':' || note || custom_text::text)
) stored;
create unique index cart_items_configuration_unique on cart_items (cart_id, product_id, configuration_key);
drop index cart_items_line_unique;
