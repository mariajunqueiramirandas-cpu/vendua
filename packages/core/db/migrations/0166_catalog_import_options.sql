alter table menu_imports add column allow_ai boolean not null default false;
alter table products add column price_pending boolean not null default false;
alter table modifier_groups add column shared_key uuid;
alter table modifiers add column shared_option_key uuid;
create unique index modifier_groups_shared_product
  on modifier_groups (tenant_id, product_id, shared_key) where shared_key is not null;
create index modifier_groups_shared_lookup
  on modifier_groups (tenant_id, shared_key) where shared_key is not null;
create unique index modifiers_shared_option
  on modifiers (group_id, shared_option_key) where shared_option_key is not null;
alter table modifier_groups add column shared_revision uuid;

-- Keep historical counters keyed as before. New catalog groups count each option by its role.
alter table modifier_groups add column stock_scope text;
alter table modifiers add column stock_scope text;
alter table modifiers drop column stock_key;
alter table modifiers add column stock_key text generated always as (
  case when stock_scope is null then vendua_stock_key(name)
  else 'grupo-' || md5(stock_scope || chr(31) || vendua_stock_key(name)) end
) stored;
create index modifiers_by_stock_key on modifiers (tenant_id, stock_key);

create function vendua_modifier_stock_scope() returns trigger
language plpgsql set search_path = public as $$
begin
  select g.stock_scope into new.stock_scope from modifier_groups g
  where g.tenant_id = new.tenant_id and g.id = new.group_id;
  return new;
end
$$;
create trigger modifiers_stock_scope before insert or update of group_id on modifiers
  for each row execute function vendua_modifier_stock_scope();
