import {
  McpToolError,
  hasScope,
  okResult,
  optBool,
  optIdem,
  optNum,
  optStr,
  pickDefined,
  reqStr,
  type McpToolDefinition,
} from './types.ts';

const enc = encodeURIComponent;

export const storeTools: McpToolDefinition[] = [
  // ── Demo Store Creation & Store Provisioning ─────────────────────────────
  {
    name: 'crm_check_store_slug',
    title: 'Check store subdomain slug availability',
    description:
      'Use this before creating a demo store or merchant store to validate a slug and confirm whether `<slug>.vendua.com.br` is available.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        slug: {
          type: 'string',
          description: 'Candidate store subdomain slug (3–40 lowercase letters, numbers, hyphens).',
        },
      },
      required: ['slug'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) =>
      okResult(
        await control.request('/fleet/slug', {
          query: { slug: reqStr(args, 'slug', 60) },
        }),
      ),
  },

  {
    name: 'crm_list_provisionings',
    title: 'List demo and merchant store provisionings',
    description:
      'Use this to inspect store provisionings (both demo stores and merchant invites), optionally filtered to a single lead.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        leadId: { type: 'string', description: 'Optional lead UUID filter.' },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) =>
      okResult(
        await control.request('/fleet/provisionings', {
          query: { leadId: optStr(args, 'leadId', 64) },
        }),
      ),
  },

  {
    name: 'crm_create_demo_store',
    title: 'Create a demo store for a lead',
    description:
      'Use this to provision a ready-to-browse Venduá demo store (`demo: true`) that you can populate with a catalog import and share with a lead. Tip: call crm_check_store_slug and crm_list_billing(includePlans: true) first if unsure about slug or planId.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        slug: {
          type: 'string',
          description: 'Subdomain slug (3–40 chars, lowercase letters/numbers/hyphens).',
        },
        storeName: { type: 'string', description: 'Store display name (2–60 chars).' },
        planId: {
          type: 'string',
          description:
            'Plan identifier (e.g. starter, pro, scale — check crm_list_billing for current plan IDs).',
        },
        leadId: { type: 'string', description: 'Optional lead UUID to attach this demo store to.' },
        idempotencyKey: { type: 'string' },
      },
      required: ['slug', 'storeName', 'planId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    handler: async (args, { control }) =>
      okResult(
        await control.request('/fleet/provisionings', {
          method: 'POST',
          body: pickDefined({
            demo: true,
            slug: reqStr(args, 'slug', 60),
            storeName: reqStr(args, 'storeName', 60),
            planId: reqStr(args, 'planId', 30),
            leadId: optStr(args, 'leadId', 64),
          }),
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  {
    name: 'crm_provision_store',
    title: 'Provision a merchant store with owner invite',
    description:
      'Use this to provision a real merchant store (`demo: false`) and send the onboarding invite to the owner’s BR WhatsApp.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Subdomain slug (3–40 chars).' },
        storeName: { type: 'string', description: 'Store display name (2–60 chars).' },
        planId: { type: 'string', description: 'Plan ID.' },
        ownerName: { type: 'string', description: 'Merchant owner full name (2–80 chars).' },
        ownerPhone: { type: 'string', description: 'Merchant owner BR WhatsApp phone with DDD.' },
        ownerEmail: { type: 'string', description: 'Optional merchant owner email.' },
        leadId: { type: 'string', description: 'Optional lead UUID.' },
        idempotencyKey: { type: 'string' },
      },
      required: ['slug', 'storeName', 'planId', 'ownerName', 'ownerPhone'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    handler: async (args, { control }) =>
      okResult(
        await control.request('/fleet/provisionings', {
          method: 'POST',
          body: pickDefined({
            demo: false,
            slug: reqStr(args, 'slug', 60),
            storeName: reqStr(args, 'storeName', 60),
            planId: reqStr(args, 'planId', 30),
            ownerName: reqStr(args, 'ownerName', 80),
            ownerPhone: reqStr(args, 'ownerPhone', 40),
            ownerEmail: optStr(args, 'ownerEmail', 200),
            leadId: optStr(args, 'leadId', 64),
          }),
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  {
    name: 'crm_create_demo_login_link',
    title: 'Generate admin sign-in link for a demo store',
    description:
      'Use this to mint a short-lived merchant admin sign-in URL for a demo store provisioning so staff or the lead can open the demo admin panel.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        provisioningId: { type: 'string', description: 'Provisioning UUID.' },
      },
      required: ['provisioningId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    handler: async (args, { control }) =>
      okResult(
        await control.request(
          `/fleet/provisionings/${enc(reqStr(args, 'provisioningId', 64))}/demo-login`,
          { method: 'POST' },
        ),
      ),
  },

  {
    name: 'crm_transfer_demo_store',
    title: 'Transfer a demo store to its real merchant owner',
    description:
      'Use this when a lead converts and wants to keep their demo store: transfers ownership from the demo account to the merchant’s real name, WhatsApp phone, and optional email, triggering their invite.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        provisioningId: { type: 'string', description: 'Demo provisioning UUID.' },
        ownerName: { type: 'string' },
        ownerPhone: { type: 'string', description: 'Merchant BR WhatsApp phone with DDD.' },
        ownerEmail: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['provisioningId', 'ownerName', 'ownerPhone'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    handler: async (args, { control }) =>
      okResult(
        await control.request(
          `/fleet/provisionings/${enc(reqStr(args, 'provisioningId', 64))}/transfer`,
          {
            method: 'POST',
            body: pickDefined({
              ownerName: reqStr(args, 'ownerName', 80),
              ownerPhone: reqStr(args, 'ownerPhone', 40),
              ownerEmail: optStr(args, 'ownerEmail', 200),
            }),
            idempotencyKey: optIdem(args),
          },
        ),
      ),
  },

  {
    name: 'crm_retry_provisioning',
    title: 'Retry a failed store provisioning',
    description: 'Use this to retry a store provisioning that stalled or failed.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        provisioningId: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['provisioningId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    handler: async (args, { control }) =>
      okResult(
        await control.request(
          `/fleet/provisionings/${enc(reqStr(args, 'provisioningId', 64))}/retry`,
          { method: 'POST', idempotencyKey: optIdem(args) },
        ),
      ),
  },

  // ── Catalog / Menu Imports (for Demo & Real Stores) ──────────────────────
  {
    name: 'crm_list_catalog_imports',
    title: 'List catalog/menu imports for a store',
    description: 'Use this to list menu/catalog import jobs for a store identified by its slug.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: { slug: { type: 'string', description: 'Store slug.' } },
      required: ['slug'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) =>
      okResult(await control.request(`/stores/${enc(reqStr(args, 'slug', 60))}/imports`)),
  },

  {
    name: 'crm_start_catalog_import',
    title: 'Import a menu or catalog into a demo/real store',
    description:
      'Use this to populate a demo or real store from an existing catalog URL (iFood, Goomer, Cardápio Web, Anota AI, website, PDF link) OR from a base64-encoded PDF file. Poll crm_get_catalog_import until status="ready", then call crm_apply_catalog_import.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Target store slug.' },
        url: {
          type: 'string',
          description: 'Public catalog/menu URL (provide either url OR pdfBase64).',
        },
        pdfBase64: {
          type: 'string',
          description: 'Base64-encoded PDF file content (max ~10 MB raw).',
        },
        filename: {
          type: 'string',
          description: 'Optional PDF filename when uploading pdfBase64.',
        },
        idempotencyKey: { type: 'string' },
      },
      required: ['slug'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    handler: async (args, { control }) => {
      const slug = reqStr(args, 'slug', 60);
      const url = optStr(args, 'url', 500);
      const pdfBase64 = optStr(args, 'pdfBase64', 15_000_000);
      if (pdfBase64) {
        const bytes = Buffer.from(pdfBase64, 'base64');
        const filename = optStr(args, 'filename', 200) ?? 'Catalogo.pdf';
        return okResult(
          await control.request(`/stores/${enc(slug)}/imports`, {
            method: 'POST',
            rawBody: bytes,
            contentType: 'application/pdf',
            headers: { 'x-catalog-filename': encodeURIComponent(filename) },
            idempotencyKey: optIdem(args),
          }),
        );
      }
      if (!url) {
        throw new McpToolError('BAD_REQUEST', 'provide either url or pdfBase64');
      }
      return okResult(
        await control.request(`/stores/${enc(slug)}/imports`, {
          method: 'POST',
          body: { url },
          idempotencyKey: optIdem(args),
        }),
      );
    },
  },

  {
    name: 'crm_get_catalog_import',
    title: 'Inspect a catalog import job and extracted preview',
    description:
      'Use this to check a catalog import’s status (reading, ready, failed, applying, applied, expired), counts, extracted categories/products/options preview, lost items, and image re-hosting progress.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: { importId: { type: 'string', description: 'Import UUID.' } },
      required: ['importId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) =>
      okResult(await control.request(`/imports/${enc(reqStr(args, 'importId', 64))}`)),
  },

  {
    name: 'crm_apply_catalog_import',
    title: 'Apply a ready catalog import to the store',
    description:
      'Use this once crm_get_catalog_import shows status="ready" to publish the imported catalog, store info, hours, operations, and/or delivery zones to the store.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        importId: { type: 'string' },
        mode: {
          type: 'string',
          enum: ['add', 'replace'],
          description: 'Add alongside existing catalog or replace it (default add).',
        },
        sections: {
          type: 'array',
          items: { type: 'string', enum: ['store', 'hours', 'operations', 'zones', 'catalog'] },
          minItems: 1,
          description: 'Sections to apply (e.g. ["store", "hours", "catalog"]).',
        },
        idempotencyKey: { type: 'string' },
      },
      required: ['importId', 'sections'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) =>
      okResult(
        await control.request(`/imports/${enc(reqStr(args, 'importId', 64))}/apply`, {
          method: 'POST',
          body: {
            mode: optStr(args, 'mode', 20) ?? 'add',
            sections: args.sections,
          },
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  {
    name: 'crm_discard_catalog_import',
    title: 'Discard a catalog import',
    description: 'Use this to discard a pending or unwanted catalog import.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        importId: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['importId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) =>
      okResult(
        await control.request(`/imports/${enc(reqStr(args, 'importId', 64))}/discard`, {
          method: 'POST',
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  // ── Live Customers, Fleet, Storefronts & Site Builder ────────────────────
  {
    name: 'crm_list_customers',
    title: 'List live customer stores and portfolio overview',
    description:
      'Use this to view all live Venduá customer stores with orders, billing, health, and optionally the portfolio-wide overview metrics.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Optional quick search query to find matching stores.' },
        includeOverview: {
          type: 'boolean',
          description: 'Also return portfolio-wide customers overview metrics (default true).',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const q = optStr(args, 'q', 120);
      if (q) {
        return okResult(await control.request('/customers/search', { query: { q, limit: 20 } }));
      }
      const includeOverview = optBool(args, 'includeOverview') !== false;
      const [list, overview] = await Promise.all([
        control.request('/customers'),
        includeOverview ? control.request('/customers/overview') : Promise.resolve(null),
      ]);
      return okResult({ ...(list as object), ...(overview ? { overview } : {}) });
    },
  },

  {
    name: 'crm_get_customer',
    title: 'Inspect a customer store and its event log',
    description:
      'Use this to view detailed operational health, orders, domains, billing, and recent event timeline for a customer store.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        tenantId: { type: 'string', description: 'Store tenant UUID.' },
        eventsLimit: { type: 'integer', minimum: 1, maximum: 100 },
        eventsCursor: { type: 'string' },
      },
      required: ['tenantId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const id = reqStr(args, 'tenantId', 64);
      const [detail, events] = await Promise.all([
        control.request(`/customers/${enc(id)}`),
        control.request(`/customers/${enc(id)}/events`, {
          query: {
            limit: optNum(args, 'eventsLimit') ?? 30,
            cursor: optStr(args, 'eventsCursor', 200),
          },
        }),
      ]);
      return okResult({ customer: detail, events });
    },
  },

  {
    name: 'crm_get_fleet_status',
    title: 'Get storefront fleet health and releases overview',
    description:
      'Use this to inspect overall storefront fleet health, synthetic probe results, open fleet incidents, and recent releases.',
    scope: 'crm:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (_args, { control }) => {
      const [status, incidents, releases] = await Promise.all([
        control.request('/fleet/status'),
        control.request<{ incidents: unknown[] }>('/fleet/incidents'),
        control.request<{ releases: unknown[] }>('/fleet/releases', { query: { limit: 20 } }),
      ]);
      return okResult({
        status,
        openFleetIncidents: incidents.incidents,
        recentReleases: releases.releases,
      });
    },
  },

  {
    name: 'crm_list_storefronts',
    title: 'List fleet storefronts or inspect one storefront by slug',
    description:
      'Use this to list all storefronts in the fleet or get full deployment detail for one storefront slug.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Optional storefront slug for single-store detail.' },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const slug = optStr(args, 'slug', 60);
      if (slug) {
        const [detail, state] = await Promise.all([
          control.request(`/fleet/storefronts/${enc(slug)}`),
          control.request('/state', { query: { tenant: slug } }).catch(() => null),
        ]);
        return okResult({ ...(detail as object), ...(state ? { liveState: state } : {}) });
      }
      return okResult(await control.request('/fleet/storefronts'));
    },
  },

  {
    name: 'crm_manage_storefront',
    title: 'Update storefront deployment policy, promote, rollback, or probe',
    description:
      'Use this to run a live health probe (action=probe), update release policy/bundle/ring (action=update), promote a release (action=promote), or roll back a storefront (action=rollback).',
    scope: 'crm:admin',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string' },
        action: { type: 'string', enum: ['probe', 'update', 'promote', 'rollback'] },
        policy: { type: 'string', enum: ['auto', 'pinned'], description: 'For action=update.' },
        bundle: { type: 'string', description: 'For action=update.' },
        ring: { type: 'string', description: 'For action=update.' },
        release: {
          type: 'string',
          description: '20-hex release ID (required for action=promote).',
        },
        force: { type: 'boolean', description: 'For action=promote.' },
        reason: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['slug', 'action'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    handler: async (args, { control }) => {
      const slug = reqStr(args, 'slug', 60);
      const action = reqStr(args, 'action', 20);
      const idem = optIdem(args);
      if (action === 'probe') {
        return okResult(
          await control.request(`/fleet/storefronts/${enc(slug)}/probe`, {
            method: 'POST',
            idempotencyKey: idem,
          }),
        );
      }
      if (action === 'update') {
        return okResult(
          await control.request(`/fleet/storefronts/${enc(slug)}`, {
            method: 'PATCH',
            body: pickDefined({
              policy: optStr(args, 'policy', 20),
              bundle: optStr(args, 'bundle', 60),
              ring: optStr(args, 'ring', 30),
              reason: optStr(args, 'reason', 300),
            }),
            idempotencyKey: idem,
          }),
        );
      }
      if (action === 'promote') {
        return okResult(
          await control.request(`/fleet/storefronts/${enc(slug)}/promote`, {
            method: 'POST',
            body: pickDefined({
              release: reqStr(args, 'release', 40),
              reason: optStr(args, 'reason', 300),
              force: optBool(args, 'force'),
            }),
            idempotencyKey: idem,
          }),
        );
      }
      if (action === 'rollback') {
        return okResult(
          await control.request(`/fleet/storefronts/${enc(slug)}/rollback`, {
            method: 'POST',
            body: pickDefined({ reason: optStr(args, 'reason', 300) }),
            idempotencyKey: idem,
          }),
        );
      }
      throw new McpToolError('BAD_REQUEST', 'action must be probe, update, promote, or rollback');
    },
  },

  {
    name: 'crm_manage_merchant_users',
    title: 'List or create merchant admin users on a storefront',
    description:
      'Use this to inspect merchant admin users for a store or add a new owner/manager/attendant user.',
    scope: 'crm:admin',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create'] },
        slug: { type: 'string', description: 'Storefront slug.' },
        name: { type: 'string', description: 'Required for create.' },
        phone: { type: 'string', description: 'BR phone with DDD (required for create).' },
        role: {
          type: 'string',
          enum: ['owner', 'manager', 'attendant'],
          description: 'Default owner.',
        },
        idempotencyKey: { type: 'string' },
      },
      required: ['action', 'slug'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const slug = reqStr(args, 'slug', 60);
      const action = reqStr(args, 'action', 20);
      if (action === 'list') {
        return okResult(await control.request(`/storefronts/${enc(slug)}/merchant-users`));
      }
      if (action === 'create') {
        return okResult(
          await control.request(`/storefronts/${enc(slug)}/merchant-users`, {
            method: 'POST',
            body: {
              name: reqStr(args, 'name', 80),
              phone: reqStr(args, 'phone', 40),
              role: optStr(args, 'role', 20) ?? 'owner',
            },
            idempotencyKey: optIdem(args),
          }),
        );
      }
      throw new McpToolError('BAD_REQUEST', 'action must be list or create');
    },
  },

  {
    name: 'crm_list_site_tasks',
    title: 'List or inspect custom site-builder tasks',
    description:
      'Use this to list Pangolim custom storefront build/revision tasks (open or all) or inspect a single task and its event timeline.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: {
          type: 'string',
          description: 'Optional site task UUID for single-task detail + events.',
        },
        status: {
          type: 'string',
          enum: ['open', 'all'],
          description: 'Filter when listing (default open).',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const taskId = optStr(args, 'taskId', 64);
      if (taskId) return okResult(await control.request(`/site-tasks/${enc(taskId)}`));
      return okResult(
        await control.request('/site-tasks', {
          query: { status: optStr(args, 'status', 10) ?? 'open' },
        }),
      );
    },
  },

  {
    name: 'crm_manage_site_task',
    title: 'Approve, retry, take over as human, or cancel a site-builder task',
    description:
      'Use this to approve a green PR, retry a stuck task, switch runner to human, or cancel a site-builder task.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        action: { type: 'string', enum: ['approve', 'retry', 'human', 'cancel'] },
        by: { type: 'string', description: 'Approver name (for action=approve).' },
        reason: {
          type: 'string',
          description: 'Cancellation reason (required for action=cancel, 3–300 chars).',
        },
        idempotencyKey: { type: 'string' },
      },
      required: ['taskId', 'action'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    handler: async (args, { control }) => {
      const id = reqStr(args, 'taskId', 64);
      const action = reqStr(args, 'action', 20);
      if (!['approve', 'retry', 'human', 'cancel'].includes(action)) {
        throw new McpToolError('BAD_REQUEST', 'action must be approve, retry, human, or cancel');
      }
      const body =
        action === 'approve'
          ? pickDefined({ by: optStr(args, 'by', 80) })
          : action === 'cancel'
            ? { reason: reqStr(args, 'reason', 300) }
            : {};
      return okResult(
        await control.request(`/site-tasks/${enc(id)}/${action}`, {
          method: 'POST',
          body,
          idempotencyKey: optIdem(args),
        }),
      );
    },
  },

  // ── Billing, Plans, Partners, Coupons & Store Lifecycle ──────────────────
  {
    name: 'crm_list_billing',
    title: 'List store billing, plans, AI packs, and signup readiness',
    description:
      'Use this to inspect store subscriptions, unpaid invoices, custom domains, site requests, Venduá plan catalog, AI conversation packs, and signup readiness.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        tenantId: {
          type: 'string',
          description: 'Optional store tenant UUID to inspect one store.',
        },
        includePlans: {
          type: 'boolean',
          description: 'Include plans, AI packs, and signup readiness (default true).',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const tenantId = optStr(args, 'tenantId', 64);
      const includePlans = optBool(args, 'includePlans') !== false;
      const [stores, plans, aiPacks, signup] = await Promise.all([
        control.request('/billing/stores', { query: { tenant: tenantId } }),
        includePlans ? control.request('/plans') : Promise.resolve(null),
        includePlans ? control.request('/ai-packs') : Promise.resolve(null),
        includePlans ? control.request('/signup') : Promise.resolve(null),
      ]);
      return okResult({
        ...(stores as object),
        ...(plans ? { plans: (plans as { plans: unknown }).plans } : {}),
        ...(aiPacks ? { aiPacks: (aiPacks as { packs: unknown }).packs } : {}),
        ...(signup ? { signupReadiness: signup } : {}),
      });
    },
  },

  {
    name: 'crm_manage_store_billing',
    title: 'Manage store subscription, credits, invoices, custom domains, or site requests',
    description:
      'ADMIN ACTION: Change a store’s plan, activate free months, grant AI credits, cancel/resume subscription, mark an invoice paid, activate a custom domain, retry a domain order, or update a site request.',
    scope: 'crm:admin',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'plan',
            'activate',
            'free-months',
            'ai-credits',
            'cancel',
            'resume',
            'mark-invoice-paid',
            'activate-custom-domain',
            'retry-domain-order',
            'update-site-request',
          ],
        },
        tenantId: {
          type: 'string',
          description: 'Required for plan, activate, free-months, ai-credits, cancel, resume.',
        },
        targetId: {
          type: 'string',
          description: 'Invoice/custom-domain/domain-order/site-request UUID.',
        },
        planId: { type: 'string', description: 'For action=plan.' },
        months: { type: 'integer', description: 'For action=activate or free-months.' },
        conversations: { type: 'integer', description: 'For action=ai-credits.' },
        days: { type: 'integer', description: 'Credit validity days (for action=ai-credits).' },
        note: { type: 'string' },
        status: { type: 'string', description: 'For action=update-site-request.' },
        notes: { type: 'string', description: 'For action=update-site-request.' },
        idempotencyKey: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    handler: async (args, { control }) => {
      const action = reqStr(args, 'action', 40);
      const idem = optIdem(args);
      if (['plan', 'activate', 'free-months', 'ai-credits', 'cancel', 'resume'].includes(action)) {
        const tenantId = reqStr(args, 'tenantId', 64);
        const body = pickDefined({
          planId: optStr(args, 'planId', 30),
          months: optNum(args, 'months'),
          conversations: optNum(args, 'conversations'),
          days: optNum(args, 'days'),
          note: optStr(args, 'note', 500),
        });
        return okResult(
          await control.request(`/stores/${enc(tenantId)}/billing/${action}`, {
            method: 'POST',
            body,
            idempotencyKey: idem,
          }),
        );
      }
      const targetId = reqStr(args, 'targetId', 64);
      if (action === 'mark-invoice-paid') {
        return okResult(
          await control.request(`/billing/invoices/${enc(targetId)}/mark-paid`, {
            method: 'POST',
            idempotencyKey: idem,
          }),
        );
      }
      if (action === 'activate-custom-domain') {
        return okResult(
          await control.request(`/custom-domains/${enc(targetId)}/activate`, {
            method: 'POST',
            idempotencyKey: idem,
          }),
        );
      }
      if (action === 'retry-domain-order') {
        return okResult(
          await control.request(`/domain-orders/${enc(targetId)}/retry`, {
            method: 'POST',
            idempotencyKey: idem,
          }),
        );
      }
      if (action === 'update-site-request') {
        return okResult(
          await control.request(`/site-requests/${enc(targetId)}`, {
            method: 'PATCH',
            body: pickDefined({
              status: optStr(args, 'status', 40),
              notes: optStr(args, 'notes', 1000),
            }),
            idempotencyKey: idem,
          }),
        );
      }
      throw new McpToolError('BAD_REQUEST', `unsupported billing action: ${action}`);
    },
  },

  {
    name: 'crm_list_partners',
    title: 'List referral partners or inspect one partner',
    description: 'Use this to view referral partners, store referrals, commissions, and payouts.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        partnerId: { type: 'string', description: 'Optional partner UUID for detailed view.' },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const id = optStr(args, 'partnerId', 64);
      return okResult(await control.request(id ? `/partners/${enc(id)}` : '/partners'));
    },
  },

  {
    name: 'crm_manage_partner',
    title: 'Create, update, or pay out a referral partner',
    description:
      'Use this to add a new referral partner, update a partner’s status/commission/Pix key, or settle all due commissions with a payout (payout requires crm:admin scope).',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'update', 'payout'] },
        partnerId: { type: 'string', description: 'Required for update and payout.' },
        name: { type: 'string' },
        kind: { type: 'string' },
        phone: { type: 'string' },
        email: { type: 'string' },
        city: { type: 'string' },
        pixKey: { type: 'string' },
        code: { type: 'string' },
        status: { type: 'string', enum: ['pending', 'active', 'paused'] },
        commissionBps: { type: 'integer', minimum: 0, maximum: 5000 },
        commissionMonths: { type: 'integer', minimum: 1, maximum: 60 },
        note: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    handler: async (args, { control, auth }) => {
      const action = reqStr(args, 'action', 20);
      const idem = optIdem(args);
      const { action: _a, partnerId, idempotencyKey: _k, ...rest } = args;
      if (action === 'create') {
        return okResult(
          await control.request('/partners', {
            method: 'POST',
            body: pickDefined(rest),
            idempotencyKey: idem,
          }),
        );
      }
      const id = reqStr(args, 'partnerId', 64);
      if (action === 'update') {
        return okResult(
          await control.request(`/partners/${enc(id)}`, {
            method: 'PATCH',
            body: pickDefined(rest),
            idempotencyKey: idem,
          }),
        );
      }
      if (action === 'payout') {
        if (!hasScope(auth, 'crm:admin')) {
          throw new McpToolError('FORBIDDEN', 'partner payout requires crm:admin scope', 403);
        }
        return okResult(
          await control.request(`/partners/${enc(id)}/payouts`, {
            method: 'POST',
            body: pickDefined({ note: optStr(args, 'note', 300) }),
            idempotencyKey: idem,
          }),
        );
      }
      throw new McpToolError('BAD_REQUEST', 'action must be create, update, or payout');
    },
  },

  {
    name: 'crm_list_signup_coupons',
    title: 'List signup discount coupons',
    description:
      'Use this to view all signup coupons, discount rules, usage counts, and expiry dates.',
    scope: 'crm:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (_args, { control }) => okResult(await control.request('/signup-coupons')),
  },

  {
    name: 'crm_manage_signup_coupon',
    title: 'Create or update a signup coupon',
    description:
      'ADMIN ACTION: Create one or more signup coupons or activate/deactivate/edit an existing coupon.',
    scope: 'crm:admin',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'update'] },
        couponId: { type: 'string', description: 'Required for action=update.' },
        code: { type: 'string' },
        prefix: { type: 'string' },
        quantity: { type: 'integer', minimum: 1, maximum: 50 },
        note: { type: ['string', 'null'] },
        planIds: { type: ['array', 'null'], items: { type: 'string' } },
        freeDays: { type: 'integer', minimum: 0 },
        discountKind: { type: 'string', enum: ['percent', 'fixed_cents'] },
        discountValue: { type: 'integer', minimum: 0 },
        discountMonths: { type: 'integer', minimum: 0 },
        maxUses: { type: ['integer', 'null'] },
        expiresAt: { type: ['string', 'null'] },
        active: { type: 'boolean', description: 'For action=update.' },
        idempotencyKey: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const action = reqStr(args, 'action', 20);
      const idem = optIdem(args);
      const { action: _a, couponId, idempotencyKey: _k, ...rest } = args;
      if (action === 'create') {
        return okResult(
          await control.request('/signup-coupons', {
            method: 'POST',
            body: pickDefined(rest),
            idempotencyKey: idem,
          }),
        );
      }
      if (action === 'update') {
        return okResult(
          await control.request(`/signup-coupons/${enc(reqStr(args, 'couponId', 64))}`, {
            method: 'PATCH',
            body: pickDefined(rest),
            idempotencyKey: idem,
          }),
        );
      }
      throw new McpToolError('BAD_REQUEST', 'action must be create or update');
    },
  },

  {
    name: 'crm_reset_or_delete_store',
    title: 'Reset or permanently delete a store',
    description:
      'DESTRUCTIVE ADMIN ACTION: Reset a store’s operational data (action=reset) OR permanently delete the store and cancel its subscription/DNS (action=delete). Requires confirmSlug matching the exact store slug.',
    scope: 'crm:admin',
    inputSchema: {
      type: 'object',
      properties: {
        tenantId: { type: 'string', description: 'Store tenant UUID.' },
        action: { type: 'string', enum: ['reset', 'delete'] },
        confirmSlug: {
          type: 'string',
          description: 'Exact store slug to confirm destructive action.',
        },
        idempotencyKey: { type: 'string' },
      },
      required: ['tenantId', 'action', 'confirmSlug'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    handler: async (args, { control }) => {
      const tenantId = reqStr(args, 'tenantId', 64);
      const action = reqStr(args, 'action', 20);
      if (action !== 'reset' && action !== 'delete') {
        throw new McpToolError('BAD_REQUEST', 'action must be reset or delete');
      }
      return okResult(
        await control.request(`/stores/${enc(tenantId)}/${action}`, {
          method: 'POST',
          body: { confirm: reqStr(args, 'confirmSlug', 60) },
          idempotencyKey: optIdem(args),
        }),
      );
    },
  },
];
