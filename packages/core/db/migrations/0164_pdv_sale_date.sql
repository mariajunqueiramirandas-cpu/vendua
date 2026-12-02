-- A corrected PDV sale date leaves the order and payment timestamps intact.
alter table orders add column if not exists sale_at timestamptz;

create index if not exists orders_by_tenant_sale_at
  on orders (tenant_id, (coalesce(sale_at, placed_at)) desc, number desc);
