alter table provisionings drop constraint provisionings_source_check;
alter table provisionings add constraint provisionings_source_check
  check (source in ('signup', 'invite', 'demo'));
alter table provisionings add column demo_transferred_at timestamptz;

alter table merchant_users add column demo_account boolean not null default false;

create table demo_admin_links (
  token_hash text primary key,
  provisioning_id uuid not null references provisionings(id) on delete cascade,
  expires_at timestamptz not null
);
alter table demo_admin_links enable row level security;
create policy staff_demo_links on demo_admin_links for all
  using (current_setting('vendua.control', true) = '1')
  with check (current_setting('vendua.control', true) = '1');
grant select, insert, update, delete on demo_admin_links to vendua_app;

alter table menu_imports add column source_pdf bytea
  check (octet_length(source_pdf) <= 10485760);
