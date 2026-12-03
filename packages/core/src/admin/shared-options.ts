import type { Sql } from '../platform/db.ts';
import { HttpError } from '../platform/http.ts';

export function lockSharedOptions(tx: Sql, tenantId: string) {
  return tx`select pg_advisory_xact_lock(hashtext(${`shared-options:${tenantId}`}))`;
}

export async function linkOptionGroup(
  tx: Sql,
  tenantId: string,
  productId: string,
  sourceId: string,
  sort: number,
  skipExisting = false,
) {
  const [source] = await tx<{ product_id: string; shared_key: string | null }[]>`
    select product_id, shared_key from modifier_groups where tenant_id = ${tenantId} and id = ${sourceId}
  `;
  if (!source) throw new HttpError(404, 'GROUP_NOT_FOUND', 'Grupo de opções indisponível.');
  if (source.product_id === productId) {
    if (skipExisting) return null;
    throw new HttpError(422, 'BAD_REQUEST', 'Escolha um grupo de outro produto.');
  }
  const key = source.shared_key ?? crypto.randomUUID();
  const [target] = await tx<{ n: number; linked: boolean }[]>`
    select count(*)::int as n, coalesce(bool_or(shared_key = ${key}), false) as linked
    from modifier_groups where tenant_id = ${tenantId} and product_id = ${productId}
  `;
  if (target?.linked) {
    if (skipExisting) return null;
    throw new HttpError(409, 'GROUP_ALREADY_LINKED', 'Este grupo já está vinculado ao produto.');
  }
  if ((target?.n ?? 0) >= 12)
    throw new HttpError(422, 'BAD_REQUEST', 'Um produto pode ter até 12 grupos de opções.');
  if (!source.shared_key) {
    await tx`update modifier_groups set shared_key = ${key}, shared_revision = gen_random_uuid()
      where tenant_id = ${tenantId} and id = ${sourceId}`;
    await tx`update modifiers set shared_option_key = gen_random_uuid()
      where tenant_id = ${tenantId} and group_id = ${sourceId}`;
  }
  const [created] = await tx<{ id: string; shared_revision: string }[]>`
    insert into modifier_groups (tenant_id, product_id, name, required, min_select, max_select,
      pricing_rule, sort, shared_key, shared_revision, stock_scope)
    select tenant_id, ${productId}, name, required, min_select, max_select, pricing_rule, ${sort},
      shared_key, shared_revision, stock_scope
    from modifier_groups where id = ${sourceId} and tenant_id = ${tenantId}
    returning id, shared_revision
  `;
  await tx`
    insert into modifiers (tenant_id, group_id, name, price_delta_cents, status, max_qty,
      description, image_url, sort, shared_option_key)
    select tenant_id, ${created!.id}, name, price_delta_cents, status, max_qty,
      description, image_url, sort, shared_option_key
    from modifiers where tenant_id = ${tenantId} and group_id = ${sourceId}
  `;
  return created!;
}

export async function syncOptionGroup(
  tx: Sql,
  tenantId: string,
  groupId: string,
  sharedKey: string,
) {
  const revision = crypto.randomUUID();
  await tx`
    update modifiers set shared_option_key = gen_random_uuid()
    where tenant_id = ${tenantId} and group_id = ${groupId} and shared_option_key is null
  `;
  await tx`
    update modifier_groups g set name = source.name, required = source.required,
      min_select = source.min_select, max_select = source.max_select, pricing_rule = source.pricing_rule,
      shared_revision = ${revision}
    from modifier_groups source where source.tenant_id = ${tenantId} and source.id = ${groupId}
      and g.tenant_id = ${tenantId} and g.shared_key = ${sharedKey}
  `;
  await tx`
    delete from modifiers m using modifier_groups g
    where g.tenant_id = ${tenantId} and g.shared_key = ${sharedKey}
      and g.id <> ${groupId} and m.tenant_id = g.tenant_id and m.group_id = g.id
      and not exists (select 1 from modifiers source where source.tenant_id = ${tenantId}
        and source.group_id = ${groupId} and source.shared_option_key = m.shared_option_key)
  `;
  await tx`
    insert into modifiers (tenant_id, group_id, name, price_delta_cents, status, max_qty,
      description, image_url, sort, shared_option_key)
    select g.tenant_id, g.id, source.name, source.price_delta_cents, source.status, source.max_qty,
      source.description, source.image_url, source.sort, source.shared_option_key
    from modifier_groups g join modifiers source on source.tenant_id = g.tenant_id
      and source.group_id = ${groupId}
    where g.tenant_id = ${tenantId} and g.shared_key = ${sharedKey} and g.id <> ${groupId}
    on conflict (group_id, shared_option_key) where shared_option_key is not null do update set
      name = excluded.name, price_delta_cents = excluded.price_delta_cents, status = excluded.status,
      max_qty = excluded.max_qty, description = excluded.description, image_url = excluded.image_url,
      sort = excluded.sort
  `;
}
