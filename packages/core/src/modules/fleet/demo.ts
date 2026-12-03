import { createHash, randomBytes } from 'node:crypto';
import type { Sql } from '../../platform/db.ts';
import { HttpError } from '../../platform/http.ts';
import { platformHost } from '../../platform/store-origin.ts';
import { controlTx } from '../control.ts';
import type { FleetDeps } from './deps.ts';
import type { ProvisioningRow } from './provision.ts';

export const DEMO_PHONE = '00000000000';
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

async function lockDemo(tx: Sql, id: string) {
  const [demo] = await tx<ProvisioningRow[]>`
    select * from provisionings where id = ${id} and source = 'demo' for update
  `;
  if (!demo) throw new HttpError(404, 'DEMO_NOT_FOUND', 'Demonstração indisponível.');
  await tx`select set_config('vendua.tenant_id', ${demo.tenant_id}, true)`;
  return demo;
}

export async function demoLink(sql: Sql, d: FleetDeps, id: string) {
  return controlTx(sql, async (tx) => {
    const demo = await lockDemo(tx, id);
    const [tenant] = await tx<{ slug: string }[]>`
      select slug from tenants where id = ${demo.tenant_id}
    `;
    const token = randomBytes(32).toString('base64url');
    await tx`delete from demo_admin_links where expires_at <= now() or provisioning_id = ${id}`;
    const [link] = await tx<{ expires_at: Date }[]>`
      insert into demo_admin_links (token_hash, provisioning_id, expires_at)
      values (${hash(token)}, ${id}, now() + interval '10 minutes') returning expires_at
    `;
    const host = d.adminHost ?? platformHost(tenant!.slug, d.storeDomain);
    return { url: `https://${host}/admin/#demo=${token}`, expiresAt: link!.expires_at };
  });
}

export async function consumeDemoLink(sql: Sql, token: unknown): Promise<string> {
  const invalid = () => new HttpError(401, 'INVALID_DEMO_LINK', 'Link usado ou vencido.');
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw invalid();
  const tokenHash = hash(token);
  return controlTx(sql, async (tx) => {
    const [link] = await tx<{ provisioning_id: string }[]>`
      select provisioning_id from demo_admin_links where token_hash = ${tokenHash} and expires_at > now()
    `;
    if (!link) throw invalid();
    const demo = await lockDemo(tx, link.provisioning_id);
    const used = await tx`
      delete from demo_admin_links where token_hash = ${tokenHash} and expires_at > now() returning 1
    `;
    if (!used.length) throw invalid();
    const secret = randomBytes(32).toString('base64url');
    const [session] = await tx<{ id: string }[]>`
      insert into merchant_sessions (tenant_id, user_id, secret_hash, user_agent, expires_at)
      select tenant_id, id, ${hash(secret)}, 'Demonstração CRM', now() + interval '2 hours'
      from merchant_users where tenant_id = ${demo.tenant_id} and demo_account and status = 'active'
      returning id
    `;
    if (!session) throw invalid();
    return `${demo.tenant_id}.${session.id}.${secret}`;
  });
}

export async function transferDemoTx(
  tx: Sql,
  id: string,
  owner: { name: string; phone: string; email: string | null },
) {
  const demo = await lockDemo(tx, id);
  await tx`
    update merchant_sessions set revoked_at = now()
    where tenant_id = ${demo.tenant_id} and revoked_at is null
      and user_id in (select id from merchant_users where tenant_id = ${demo.tenant_id} and demo_account)
  `;
  await tx`delete from demo_admin_links where provisioning_id = ${id}`;
  await tx`update merchant_users set status = 'revoked' where tenant_id = ${demo.tenant_id} and demo_account`;
  await tx`
    insert into merchant_users (tenant_id, name, phone, email, role)
    values (${demo.tenant_id}, ${owner.name}, ${owner.phone}, ${owner.email}, 'owner')
  `;
  await tx`
    update store_settings set email = ${owner.email}, demo_mode = false,
      pause_message = case when pause_message = 'Loja de demonstração' then 'A loja abre em breve.' else pause_message end
    where tenant_id = ${demo.tenant_id}
  `;
  const [row] = await tx<ProvisioningRow[]>`
    update provisionings set source = 'invite', demo_transferred_at = now(),
      state = case when state = 'live' then 'invite' else state end,
      next_attempt_at = now(), attempts = 0, last_error = null, updated_at = now()
    where id = ${id} returning *
  `;
  return row!;
}
