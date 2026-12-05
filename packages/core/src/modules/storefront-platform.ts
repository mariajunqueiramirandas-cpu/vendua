import {
  PAGE_RE,
  findMigration,
  runMigration,
  validateTemplate,
  validateTokens,
  withRemovals,
  type PageId,
  type PageTemplate,
  type SectionCatalog,
  type StorefrontTokens,
  type TemplateMigration,
  type TemplateSet,
} from '@vendua/templates';
import { createHash } from 'node:crypto';
import { emitAdminTx } from '../admin/live.ts';
import { DEFAULT_BUNDLE } from './fleet/deps.ts';
import { withTenant, type Sql } from '../platform/db.ts';
import { HttpError, UUID_RE } from '../platform/http.ts';
import { storeOrigin } from '../platform/store-origin.ts';
import { analyticsSource } from './analytics-source.ts';
import { ipRateKey } from './billing/signup.ts';
import { optedOutTx } from '../store-whatsapp/messages.ts';
import { phoneVariants } from '../store-whatsapp/text.ts';
import {
  PROACTIVE_TTL,
  nationalPhone,
  proactiveRoomTx,
  storeOpenMessage,
  storeOpenNowTx,
  waLinkedTx,
} from '../store-whatsapp/proactive.ts';

// Phase 1b data plane for storefronts: templates (17), tokens as store data (04),
// ring + v.js kill switch (05), build manifests, template migrations by ring.

export type Ring = 'canary' | 'early' | 'stable';
export const RINGS: readonly Ring[] = ['canary', 'early', 'stable'];

export function assertPage(page: string): PageId {
  if (!PAGE_RE.test(page)) throw new HttpError(400, 'INVALID_PAGE', `unknown page '${page}'`);
  return page as PageId;
}

// ── templates ────────────────────────────────────────────────────────────────

// A saved design belongs to the bundle it was made for (ADR 0040): reads and writes default to
// the bundle the store runs, so switching bundles brings that bundle's layout and colors along.
function bundleSql(tx: Sql, tenantId: string, bundle?: string) {
  return bundle
    ? tx`${bundle}`
    : tx`coalesce((select bundle from storefront_ops where tenant_id = ${tenantId}), ${DEFAULT_BUNDLE})`;
}

export async function storeBundleTx(tx: Sql, tenantId: string): Promise<string> {
  const row = (
    await tx<{ bundle: string }[]>`select bundle from storefront_ops where tenant_id = ${tenantId}`
  )[0];
  return row?.bundle ?? DEFAULT_BUNDLE;
}

export async function currentTemplatesTx(
  tx: Sql,
  tenantId: string,
  bundle?: string,
): Promise<TemplateSet> {
  const rows = await tx<{ page: string; template: PageTemplate }[]>`
    select distinct on (page) page, template
    from storefront_templates
    where tenant_id = ${tenantId} and bundle = ${bundleSql(tx, tenantId, bundle)}
    order by page, version desc
  `;
  const out: TemplateSet = {};
  for (const r of rows) out[r.page as PageId] = r.template;
  return out;
}

export async function currentTemplateTx(
  tx: Sql,
  tenantId: string,
  page: PageId,
  bundle?: string,
): Promise<{ version: number; template: PageTemplate } | null> {
  const rows = await tx<{ version: number; template: PageTemplate }[]>`
    select version, template from storefront_templates
    where tenant_id = ${tenantId} and page = ${page} and bundle = ${bundleSql(tx, tenantId, bundle)}
    order by version desc limit 1
  `;
  return rows[0] ?? null;
}

/** Writes a new version. `trackRemovals` marks merchant/staff edits: dropped
 *  types become tombstones migrations respect. Migrations and rollbacks don't. */
export async function saveTemplateTx(
  tx: Sql,
  tenantId: string,
  page: PageId,
  input: unknown,
  source: string,
  opts: { trackRemovals?: boolean; expectVersion?: number; bundle?: string } = {},
): Promise<{ version: number; template: PageTemplate }> {
  const valid = validateTemplate(input, page);
  if (!valid.ok)
    throw new HttpError(422, 'INVALID_TEMPLATE', 'template failed validation', {
      errors: valid.errors.slice(0, 20),
    });
  // serialize writers per (tenant, page) — version numbers must not collide
  await tx`select pg_advisory_xact_lock(hashtext(${`tpl:${tenantId}:${page}`}))`;
  const bundle = opts.bundle ?? (await storeBundleTx(tx, tenantId));
  const cur = await currentTemplateTx(tx, tenantId, page, bundle);
  if (opts.expectVersion !== undefined && (cur?.version ?? 0) !== opts.expectVersion)
    throw new HttpError(409, 'TEMPLATE_VERSION_CONFLICT', 'template changed since it was read', {
      current: cur?.version ?? 0,
    });
  const template = opts.trackRemovals
    ? withRemovals(cur?.template ?? null, valid.template)
    : valid.template;
  // versions count across bundles: (tenant, page, version) stays unique
  const last = (
    await tx<{ version: number | null }[]>`
      select max(version) as version from storefront_templates
      where tenant_id = ${tenantId} and page = ${page}
    `
  )[0]?.version;
  const version = (last ?? 0) + 1;
  await tx`
    insert into storefront_templates (tenant_id, page, version, template, source, bundle)
    values (${tenantId}, ${page}, ${version}, ${tx.json(template as never)}, ${source.slice(0, 120)},
            ${bundle})
  `;
  return { version, template };
}

export async function templateHistoryTx(tx: Sql, tenantId: string, page: PageId) {
  return tx<{ version: number; source: string; created_at: string }[]>`
    select version, source, created_at from storefront_templates
    where tenant_id = ${tenantId} and page = ${page} and bundle = ${bundleSql(tx, tenantId)}
    order by version desc limit 50
  `;
}

/** Rollback = a new version whose body is an older one (history is append-only). */
export async function rollbackTemplateTx(
  tx: Sql,
  tenantId: string,
  page: PageId,
  toVersion?: number,
): Promise<{ version: number; template: PageTemplate; restored: number }> {
  const bundle = await storeBundleTx(tx, tenantId);
  const cur = await currentTemplateTx(tx, tenantId, page, bundle);
  if (!cur) throw new HttpError(404, 'TEMPLATE_NOT_FOUND', `no template for ${page}`);
  // the newest earlier version of this bundle: version numbers skip the other bundle's
  const rows = await tx<{ version: number; template: PageTemplate }[]>`
    select version, template from storefront_templates
    where tenant_id = ${tenantId} and page = ${page} and bundle = ${bundle}
      and ${toVersion === undefined ? tx`version < ${cur.version}` : tx`version = ${toVersion}`}
    order by version desc limit 1
  `;
  const target = rows[0]?.version ?? toVersion ?? cur.version - 1;
  if (!rows[0] || target >= cur.version)
    throw new HttpError(404, 'TEMPLATE_NOT_FOUND', `no earlier version ${target} for ${page}`);
  // saveTemplateTx takes the page lock after this read: an edit in between is a conflict
  const saved = await saveTemplateTx(tx, tenantId, page, rows[0].template, `rollback:${target}`, {
    expectVersion: cur.version,
    bundle,
  });
  return { ...saved, restored: target };
}

// ── tokens ───────────────────────────────────────────────────────────────────

export async function currentTokensTx(
  tx: Sql,
  tenantId: string,
  bundle?: string,
): Promise<{ version: number; tokens: StorefrontTokens } | null> {
  const rows = await tx<{ version: number; tokens: StorefrontTokens }[]>`
    select version, tokens from storefront_tokens
    where tenant_id = ${tenantId} and bundle = ${bundleSql(tx, tenantId, bundle)}
    order by version desc limit 1
  `;
  return rows[0] ?? null;
}

/** Kernel 1.10+ reads the store's tokens from the edge-injected state at every page load. */
export function appliesLiveTokens(kernelVersion: string | null): boolean {
  if (!kernelVersion) return true; // nothing promoted yet: the edge serves the bundle's newest build
  const [major = 0, minor = 0] = kernelVersion.split('.').map(Number);
  return major > 1 || (major === 1 && minor >= 10);
}

/** A token edit is a design update: validated (incl. WCAG AA) and versioned — no storefront
 *  code changes. Live at the next page load on Kernel 1.10+; an older live build queues a
 *  rebuild on the outbox (`vendua train --pending`). */
export async function saveTokensTx(
  tx: Sql,
  tenantId: string,
  input: unknown,
  source: string,
  opts: { bundle?: string } = {},
) {
  const valid = validateTokens(input);
  if (!valid.ok)
    throw new HttpError(422, 'INVALID_TOKENS', 'tokens failed validation', {
      errors: valid.errors.slice(0, 20),
    });
  await tx`select pg_advisory_xact_lock(hashtext(${`tok:${tenantId}`}))`;
  const live = (
    await tx<{ bundle: string; live_kernel_version: string | null }[]>`
      select bundle, live_kernel_version from storefront_ops where tenant_id = ${tenantId}
    `
  )[0];
  const bundle = opts.bundle ?? live?.bundle ?? DEFAULT_BUNDLE;
  const last = (
    await tx<{ version: number | null }[]>`
      select max(version) as version from storefront_tokens where tenant_id = ${tenantId}
    `
  )[0]?.version;
  const version = (last ?? 0) + 1;
  await tx`
    insert into storefront_tokens (tenant_id, version, tokens, source, bundle)
    values (${tenantId}, ${version}, ${tx.json(valid.tokens as never)}, ${source.slice(0, 120)},
            ${bundle})
  `;
  // only the bundle the store runs is on screen: a save for the other one waits for the switch
  if (
    bundle === (live?.bundle ?? DEFAULT_BUNDLE) &&
    !appliesLiveTokens(live?.live_kernel_version ?? null)
  )
    await tx`
      insert into outbox (tenant_id, topic, payload)
      values (${tenantId}, 'storefront.rebuild_requested', ${tx.json({ reason: 'tokens', version })})
    `;
  return { version, tokens: valid.tokens };
}

// ── ops: ring + loader kill switch ───────────────────────────────────────────

export interface StorefrontOps {
  ring: Ring;
  loader: { state: 'normal' | 'maintenance'; title?: string; message?: string; href?: string };
}

export async function opsTx(tx: Sql, tenantId: string): Promise<StorefrontOps> {
  const row = (
    await tx<
      {
        ring: Ring;
        loader_state: 'normal' | 'maintenance';
        loader_title: string | null;
        loader_message: string | null;
        loader_href: string | null;
      }[]
    >`select * from storefront_ops where tenant_id = ${tenantId}`
  )[0];
  if (!row) return { ring: 'stable', loader: { state: 'normal' } };
  return {
    ring: row.ring,
    loader: {
      state: row.loader_state,
      ...(row.loader_title ? { title: row.loader_title } : {}),
      ...(row.loader_message ? { message: row.loader_message } : {}),
      ...(row.loader_href ? { href: row.loader_href } : {}),
    },
  };
}

const optStr = (v: unknown, field: string, max: number): string | null => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > max)
    throw new HttpError(400, 'BAD_REQUEST', `${field} must be a string ≤ ${max} chars`);
  return v;
};

export async function saveOpsTx(tx: Sql, tenantId: string, body: Record<string, unknown>) {
  const cur = await opsTx(tx, tenantId);
  const ring = body.ring ?? cur.ring;
  if (!RINGS.includes(ring as Ring))
    throw new HttpError(400, 'BAD_REQUEST', `ring must be one of ${RINGS.join(', ')}`);
  const loader = (body.loader ?? cur.loader) as Record<string, unknown>;
  if (typeof loader !== 'object' || loader === null)
    throw new HttpError(400, 'BAD_REQUEST', 'loader must be an object');
  const state = loader.state ?? 'normal';
  if (state !== 'normal' && state !== 'maintenance')
    throw new HttpError(400, 'BAD_REQUEST', "loader.state must be 'normal' or 'maintenance'");
  const href = optStr(loader.href, 'loader.href', 300);
  if (href && !/^(https:\/\/|\/)/.test(href))
    throw new HttpError(400, 'BAD_REQUEST', 'loader.href must be https:// or a path');
  await tx`
    insert into storefront_ops (tenant_id, ring, loader_state, loader_title, loader_message, loader_href)
    values (${tenantId}, ${ring as string}, ${state}, ${optStr(loader.title, 'loader.title', 80)},
      ${optStr(loader.message, 'loader.message', 300)}, ${href})
    on conflict (tenant_id) do update set
      ring = excluded.ring, loader_state = excluded.loader_state, loader_title = excluded.loader_title,
      loader_message = excluded.loader_message, loader_href = excluded.loader_href, updated_at = now()
  `;
  return opsTx(tx, tenantId);
}

// ── builds (artifact manifests) ──────────────────────────────────────────────

export interface RecordedBuild {
  kernelVersion: string;
  contract: number;
  sections: SectionCatalog;
  recordedAt: string;
}

export async function recordBuildTx(tx: Sql, tenantId: string, manifest: unknown) {
  const m = manifest as Record<string, unknown> | null;
  if (
    !m ||
    typeof m.kernel !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(m.kernel) ||
    typeof m.contract !== 'number' ||
    new TextEncoder().encode(JSON.stringify(m)).length > 64 * 1024
  )
    throw new HttpError(422, 'INVALID_MANIFEST', 'manifest needs kernel (x.y.z) + contract, ≤64KB');
  await tx`
    insert into storefront_builds (tenant_id, kernel_version, contract, manifest)
    values (${tenantId}, ${m.kernel}, ${m.contract}, ${tx.json(m as never)})
  `;
}

export async function latestBuildTx(tx: Sql, tenantId: string): Promise<RecordedBuild | null> {
  const row = (
    await tx<
      {
        kernel_version: string;
        contract: number;
        manifest: { sections?: SectionCatalog };
        recorded_at: string;
      }[]
    >`
      select kernel_version, contract, manifest, recorded_at from storefront_builds
      where tenant_id = ${tenantId} order by recorded_at desc limit 1
    `
  )[0];
  if (!row) return null;
  return {
    kernelVersion: row.kernel_version,
    contract: row.contract,
    sections: row.manifest.sections ?? {},
    recordedAt: row.recorded_at,
  };
}

// ── template migrations ──────────────────────────────────────────────────────

export interface MigrationReportRow {
  tenant: string;
  ring: Ring;
  page: string;
  status: 'applied' | 'skipped' | 'conflict';
  reason?: string;
  fromVersion?: number;
  toVersion?: number;
}

/** Dry run reports what would change; a real run writes a new template version
 *  per applied page (so rollback is just "restore the previous version"). */
export async function runTemplateMigration(
  sql: Sql,
  migration: string | TemplateMigration,
  opts: { dry: boolean; ring?: Ring; tenants?: string[] },
): Promise<MigrationReportRow[]> {
  const m = typeof migration === 'string' ? findMigration(migration) : migration;
  if (!m)
    throw new HttpError(404, 'MIGRATION_NOT_FOUND', `no template migration '${String(migration)}'`);
  const tenants = await sql<{ id: string; slug: string }[]>`
    select id, slug from tenants where status = 'active' order by slug
  `;
  const report: MigrationReportRow[] = [];
  for (const t of tenants) {
    if (opts.tenants && !opts.tenants.includes(t.slug)) continue;
    await withTenant(sql, t.id, async (tx) => {
      const ops = await opsTx(tx, t.id);
      if (opts.ring && ops.ring !== opts.ring) return;
      const build = await latestBuildTx(tx, t.id);
      // the design on screen: the other bundle's waits for a rerun after the store switches
      const bundle = await storeBundleTx(tx, t.id);
      for (const page of m.pages) {
        // a real run locks the page first so a concurrent edit can't slip between read and write
        if (!opts.dry) await tx`select pg_advisory_xact_lock(hashtext(${`tpl:${t.id}:${page}`}))`;
        const cur = await currentTemplateTx(tx, t.id, page, bundle);
        if (!cur) {
          report.push({
            tenant: t.slug,
            ring: ops.ring,
            page,
            status: 'skipped',
            reason: 'no template',
          });
          continue;
        }
        const out = runMigration(m, cur.template, {
          kernelVersion: build?.kernelVersion,
          sections: build?.sections,
        });
        const row: MigrationReportRow = {
          tenant: t.slug,
          ring: ops.ring,
          page,
          status: out.status,
          fromVersion: cur.version,
          ...(out.status !== 'applied' ? { reason: out.reason } : {}),
        };
        if (out.status === 'applied' && !opts.dry) {
          const saved = await saveTemplateTx(tx, t.id, page, out.template, `migration:${m.id}`, {
            bundle,
          });
          row.toVersion = saved.version;
        }
        if (!opts.dry)
          await tx`
            insert into template_migration_runs (tenant_id, migration_id, page, status, reason, from_version, to_version)
            values (${t.id}, ${m.id}, ${page}, ${out.status}, ${row.reason ?? null}, ${cur.version}, ${row.toVersion ?? null})
          `;
        report.push(row);
      }
    });
  }
  return report;
}

/** Rolls back every page a migration applied for the given stores — only where
 *  the migration's version is still current (a later edit wins over the undo). A dry run
 *  reports what it would do and writes nothing. */
export async function rollbackTemplateMigration(
  sql: Sql,
  migrationId: string,
  opts: { dry?: boolean; ring?: Ring; tenants?: string[] },
): Promise<MigrationReportRow[]> {
  const tenants = await sql<{ id: string; slug: string }[]>`
    select id, slug from tenants where status = 'active' order by slug
  `;
  const report: MigrationReportRow[] = [];
  for (const t of tenants) {
    if (opts.tenants && !opts.tenants.includes(t.slug)) continue;
    await withTenant(sql, t.id, async (tx) => {
      const ops = await opsTx(tx, t.id);
      if (opts.ring && ops.ring !== opts.ring) return;
      const runs = await tx<{ page: string; to_version: number; from_version: number }[]>`
        select distinct on (r.page) r.page, r.to_version, r.from_version
        from template_migration_runs r
          join storefront_templates st on st.tenant_id = r.tenant_id and st.page = r.page
            and st.version = r.to_version
        where r.tenant_id = ${t.id} and r.migration_id = ${migrationId} and r.status = 'applied'
          -- the run on the design on screen: a rerun after a bundle switch is the other side's
          and st.bundle = ${bundleSql(tx, t.id)}
        order by r.page, r.created_at desc
      `;
      for (const r of runs) {
        // locked before the check, as a migration does, so an edit can't land between the two
        if (!opts.dry) await tx`select pg_advisory_xact_lock(hashtext(${`tpl:${t.id}:${r.page}`}))`;
        const cur = await currentTemplateTx(tx, t.id, r.page as PageId);
        if (!cur || cur.version !== r.to_version) {
          report.push({
            tenant: t.slug,
            ring: ops.ring,
            page: r.page,
            status: 'skipped',
            reason: 'template changed after the migration — leaving it',
          });
          continue;
        }
        if (opts.dry) {
          report.push({
            tenant: t.slug,
            ring: ops.ring,
            page: r.page,
            status: 'applied',
            reason: `would roll back to v${r.from_version}`,
            fromVersion: r.to_version,
          });
          continue;
        }
        const saved = await rollbackTemplateTx(tx, t.id, r.page as PageId, r.from_version);
        await tx`
          insert into template_migration_runs (tenant_id, migration_id, page, status, from_version, to_version)
          values (${t.id}, ${migrationId}, ${r.page}, 'rolled_back', ${r.to_version}, ${saved.version})
        `;
        report.push({
          tenant: t.slug,
          ring: ops.ring,
          page: r.page,
          status: 'applied',
          reason: `rolled back to v${r.from_version}`,
          fromVersion: r.to_version,
          toVersion: saved.version,
        });
      }
    });
  }
  return report;
}

// ── notify-me ────────────────────────────────────────────────────────────────

const STORE_OPEN_PER_PHONE = '7 days';
/** new "store open" subscriptions a day, per store and per client network: each one is a message
 *  the store's own WhatsApp will send to a number anyone could have typed */
export const STORE_OPEN_SUBS_PER_DAY = 50;
export const STORE_OPEN_SUBS_PER_IP_DAY = 5;

export async function subscribeNotifyTx(
  tx: Sql,
  tenantId: string,
  body: Record<string, unknown>,
  o: { ip?: string } = {},
): Promise<{ status: number; body: { subscribed: true } }> {
  const subject = body.subject;
  if (subject !== 'store' && subject !== 'product')
    throw new HttpError(400, 'INVALID_NOTIFY', "subject must be 'store' or 'product'");
  // national digits, as the store's WhatsApp queue keys a number: 11… and 5511… are one
  const contact =
    typeof body.phone === 'string' && body.phone.length <= 40 ? nationalPhone(body.phone) : null;
  if (!contact)
    throw new HttpError(400, 'INVALID_NOTIFY', 'phone must be a Brazilian number with DDD');
  let productId: string | null = null;
  if (subject === 'product') {
    if (typeof body.productId !== 'string' || !UUID_RE.test(body.productId))
      throw new HttpError(400, 'INVALID_NOTIFY', 'productId required for product subscriptions');
    const hit =
      await tx`select 1 from products where tenant_id = ${tenantId} and id = ${body.productId}`;
    if (!hit[0]) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'product not found');
    productId = body.productId;
  }
  // Anyone can type any number: a ceiling per store and per client network a day, checked before
  // anything about the number; then one "store open" message per number a week, with the same
  // answer whether or not this request will ever reach it.
  let ipHash: string | null = null;
  if (subject === 'store') {
    if (o.ip && o.ip !== 'local')
      ipHash = createHash('sha256')
        .update(`vendua.notify.ip|${ipRateKey(o.ip)}`)
        .digest('hex');
    // parallel requests (or replicas) can't each read the count under the ceiling
    await tx`select pg_advisory_xact_lock(hashtextextended(${`notify-store:${tenantId}`}, 0))`;
    const [today] = await tx<{ total: number; mine: number }[]>`
      select count(*)::int as total, count(*) filter (where ip_hash = ${ipHash})::int as mine
      from notify_requests
      where tenant_id = ${tenantId} and subject = 'store' and created_at > now() - interval '1 day'`;
    if (today!.total >= STORE_OPEN_SUBS_PER_DAY || today!.mine >= STORE_OPEN_SUBS_PER_IP_DAY)
      throw new HttpError(429, 'NOTIFY_LIMIT', 'too many sign-ups for this notice today');
    const [capped] = await tx`
      select 1 from notify_requests
      where tenant_id = ${tenantId} and subject = 'store' and contact = any(${phoneVariants(contact)})
        and (notified_at is null or notified_at > now() - ${STORE_OPEN_PER_PHONE}::interval)
      limit 1`;
    if (capped) return { status: 201, body: { subscribed: true } };
  }
  await tx`
    insert into notify_requests (tenant_id, subject, product_id, channel, contact, ip_hash)
    values (${tenantId}, ${subject}, ${productId}, 'whatsapp', ${contact}, ${ipHash})
    on conflict do nothing
  `;
  await emitAdminTx(tx, tenantId, 'marketing');
  return { status: 201, body: { subscribed: true } };
}

/**
 * "Avise-me quando abrir" (Kernel 1.21): once the store is open — its hours came round, or a
 * pause or close was lifted — each pending store subscriber gets one message from the store's own
 * WhatsApp, queued in the transaction that marks the request notified. Without a linked WhatsApp
 * nothing is consumed: the requests wait (Início lists them) until it is linked. The burst is
 * held under the store's ceiling for messages it starts; the rest go in the next minutes, while
 * it's open. A number that asked to stop, or that can't be reached, is consumed unsent. Run
 * inside the tenant's transaction (the admin sweep, once a minute). Returns how many were queued.
 */
export async function wakeStoreWaitlist(tx: Sql, tenantId: string, now = new Date()) {
  const [pending] = await tx<{ one: number }[]>`
    select 1 as one from notify_requests
    where tenant_id = ${tenantId} and subject = 'store' and notified_at is null limit 1
  `;
  if (!pending) return 0;
  if (!(await storeOpenNowTx(tx, tenantId, now))) return 0;
  if (!(await waLinkedTx(tx, tenantId))) return 0;
  const room = await proactiveRoomTx(tx, tenantId, 'store_open');
  if (room <= 0) return 0;
  // a second sweep running alongside skips the rows this one holds; materialized, so the limit
  // is taken once and not per row the update visits
  const woken = await tx<{ contact: string }[]>`
    with picked as materialized (
      select id from notify_requests
      where tenant_id = ${tenantId} and subject = 'store' and notified_at is null
      order by created_at limit ${room}
      for update skip locked)
    update notify_requests n set notified_at = now()
    from picked where n.id = picked.id
    returning n.contact
  `;
  if (!woken.length) return 0;
  const [store] = await tx<{ name: string; slug: string }[]>`
    select name, slug from tenants where id = ${tenantId}`;
  const url = await storeOrigin(
    tx,
    { id: tenantId, slug: store!.slug },
    process.env.VENDUA_STORE_DOMAIN ?? 'vendua.com.br',
  );
  const body = storeOpenMessage(store!.name, url);
  let queued = 0;
  // one lock per number (either spelling), taken in key order so two sweeps can't deadlock
  const lockKey = (phone: string) => [...phoneVariants(phone)].sort()[0]!;
  const phones = [...new Set(woken.map((w) => nationalPhone(w.contact)))]
    .filter((p): p is string => !!p)
    .sort((a, b) => (lockKey(a) < lockKey(b) ? -1 : lockKey(a) > lockKey(b) ? 1 : 0));
  for (const phone of phones) {
    if (await optedOutTx(tx, tenantId, phone)) continue;
    // a subscription from before the cap, or the same number with and without its 9: a sweep
    // alongside holding the other spelling waits on the lock, then sees this one's message
    const variants = phoneVariants(phone);
    await tx`select pg_advisory_xact_lock(hashtextextended(${`store-open:${tenantId}:${lockKey(phone)}`}, 0))`;
    const [recent] = await tx`
      select 1 from store_wa_messages
      where tenant_id = ${tenantId} and kind = 'store_open' and phone = any(${variants})
        and created_at > now() - ${STORE_OPEN_PER_PHONE}::interval
      limit 1`;
    if (recent) continue;
    await tx`
      insert into store_wa_messages (tenant_id, kind, phone, body, expires_at)
      values (${tenantId}, 'store_open', ${phone}, ${body}, now() + ${PROACTIVE_TTL}::interval)`;
    queued++;
  }
  await emitAdminTx(tx, tenantId, 'marketing');
  if (queued) await emitAdminTx(tx, tenantId, 'whatsapp', 'message');
  return queued;
}

// ── analytics beacon ─────────────────────────────────────────────────────────

const EVENT_NAME = /^(custom\.[a-z0-9_.]{1,48}|[a-z][a-z_]{2,31})$/;
export const PLATFORM_EVENTS = new Set([
  'page_view',
  'product_view',
  'add_to_cart',
  'cart_open',
  'checkout_start',
  'checkout_step',
  'payment_submit',
  'order_failed',
  'notice_shown',
  'notice_action',
  'notify_me',
  'slot_error',
  'section_unknown',
]);

/** Lossy by design — invalid events are dropped, never fail the batch. */
export async function ingestEventsTx(
  tx: Sql,
  tenantId: string,
  body: unknown,
  privateMode = false,
): Promise<number> {
  const b = body as { visitorId?: unknown; sessionId?: unknown; events?: unknown } | null;
  const sessionId = typeof b?.sessionId === 'string' ? b.sessionId : '';
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(sessionId))
    throw new HttpError(400, 'BAD_REQUEST', 'sessionId must be 8–64 url-safe chars');
  if (!Array.isArray(b?.events) || b.events.length > 50)
    throw new HttpError(400, 'BAD_REQUEST', 'events must be an array of ≤ 50');
  const visitorId =
    !privateMode && typeof b.visitorId === 'string' && UUID_RE.test(b.visitorId)
      ? b.visitorId
      : null;
  const now = Date.now();
  const rows: { name: string; at: Date; props: Record<string, unknown> }[] = [];
  for (const e of b.events as unknown[]) {
    const ev = e as { name?: unknown; at?: unknown; props?: unknown };
    if (typeof ev?.name !== 'string' || !EVENT_NAME.test(ev.name)) continue;
    // `order_placed` is Core's own, authoritative event — clients can't emit it
    if (!ev.name.startsWith('custom.') && !PLATFORM_EVENTS.has(ev.name)) continue;
    const at = typeof ev.at === 'number' && Math.abs(now - ev.at) < 86_400_000 ? ev.at : now;
    const props =
      ev.props && typeof ev.props === 'object' && !Array.isArray(ev.props)
        ? { ...(ev.props as Record<string, unknown>) }
        : {};
    if (ev.name === 'page_view') {
      const source = privateMode ? null : analyticsSource(props.attribution);
      delete props.attribution;
      if (source) props.attribution = source;
    }
    if (JSON.stringify(props).length > 2048) continue;
    rows.push({ name: ev.name, at: new Date(at), props: props as Record<string, unknown> });
  }
  // one statement for the whole beacon, not a round trip per event
  if (rows.length)
    await tx`
      insert into analytics_events (tenant_id, name, at, session_id, props, visitor_id)
      select ${tenantId}, r.name, r.at, ${sessionId}, r.props, ${visitorId}::uuid
      from jsonb_to_recordset(${tx.json(rows as never)}) as r(name text, at timestamptz, props jsonb)
    `;
  return rows.length;
}
