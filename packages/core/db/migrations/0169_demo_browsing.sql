alter table store_settings add column demo_mode boolean not null default false;
update store_settings s set demo_mode = true
from provisionings p where p.tenant_id = s.tenant_id and p.source = 'demo';
