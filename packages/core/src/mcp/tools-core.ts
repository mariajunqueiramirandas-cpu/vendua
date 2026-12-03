import {
  McpToolError,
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

export const coreTools: McpToolDefinition[] = [
  // ── Identity & Complete Pipeline Overview ────────────────────────────────
  {
    name: 'crm_get_profile',
    title: 'Get authenticated CRM operator profile',
    description:
      'Use this to check who is authenticated and which CRM permissions (scopes) this MCP connection has. Returns a stable opaque profile ID.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    outputSchema: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: {
        id: {
          type: 'string',
          minLength: 1,
          pattern: '\\S',
          description:
            'Opaque profile identifier, unique within Venduá CRM and unchanged across token refresh and reconnection.',
        },
        name: { type: 'string', description: 'Display name for the authenticated staff profile.' },
        nickname: {
          type: 'string',
          description: 'Human-readable label describing this CRM connection and scopes.',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: { 'openai/profile': true },
    handler: async (_args, { auth }) => {
      const profile = {
        id: auth.profileId,
        name: 'Venduá CRM Staff',
        nickname: `Venduá CRM (${auth.label} · ${auth.scopes.join(', ')})`,
      };
      return {
        isError: false,
        structuredContent: profile,
        content: [{ type: 'text', text: JSON.stringify(profile) }],
      };
    },
  },

  {
    name: 'crm_get_pipeline_overview',
    title: 'Get complete CRM pipeline overview',
    description:
      'Use this when you want a complete bird’s-eye view of the entire CRM pipeline in a single call: funnel stats, revenue forecast, leads grouped by stage (lead, contacted, invited, live), pending AI message approvals, open/overdue tasks, upcoming meetings, active autonomous campaigns, AI agent autonomy config, and channel health.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        leadsPerStage: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Max leads to include per stage (default 25, max 100).',
        },
        includeArchived: {
          type: 'boolean',
          description: 'Whether to include archived leads in the stage lists (default false).',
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
      const limit = Math.min(Math.max(Math.trunc(optNum(args, 'leadsPerStage') ?? 25), 1), 100);
      const archived = optBool(args, 'includeArchived') ? 'all' : undefined;
      const stages = ['lead', 'contacted', 'invited', 'live'] as const;

      const [
        stats,
        approvals,
        openTasks,
        upcomingMeetings,
        agentConfig,
        campaigns,
        channels,
        ...stageLists
      ] = await Promise.all([
        control.request('/stats'),
        control.request<{ drafts: unknown[] }>('/approvals'),
        control.request<{ tasks: { dueAt?: string | null }[] }>('/tasks', {
          query: { done: 'false' },
        }),
        control.request<{ meetings: unknown[] }>('/meetings', { query: { scope: 'upcoming' } }),
        control.request('/agent/config'),
        control.request<{ campaigns: unknown[]; preflight: unknown }>('/agent/campaigns', {
          query: { status: 'open', limit: 20 },
        }),
        control.request<{ channels: unknown[] }>('/channels/health'),
        ...stages.map((state) =>
          control.request<{ leads: unknown[]; nextCursor?: string }>('/leads', {
            query: { state, limit, ...(archived ? { archived } : {}) },
          }),
        ),
      ]);

      const now = Date.now();
      const overdueTasks = openTasks.tasks.filter(
        (t) => t.dueAt && new Date(t.dueAt).getTime() < now,
      );
      const pipelineByStage = Object.fromEntries(
        stages.map((s, i) => [
          s,
          {
            count: stageLists[i]!.leads.length,
            hasMore: Boolean(stageLists[i]!.nextCursor),
            leads: stageLists[i]!.leads,
          },
        ]),
      );

      return okResult({
        asOf: new Date().toISOString(),
        stats,
        pipelineByStage,
        pendingApprovalsCount: approvals.drafts.length,
        pendingApprovals: approvals.drafts.slice(0, 20),
        openTasksCount: openTasks.tasks.length,
        overdueTasksCount: overdueTasks.length,
        upcomingMeetingsCount: upcomingMeetings.meetings.length,
        upcomingMeetings: upcomingMeetings.meetings.slice(0, 20),
        agentConfig,
        activeCampaigns: campaigns.campaigns,
        campaignPreflight: campaigns.preflight,
        channels: channels.channels,
      });
    },
  },

  {
    name: 'crm_get_stats',
    title: 'Get CRM funnel stats and revenue forecast',
    description:
      'Use this when you need pipeline counts by stage, conversion metrics, and weighted revenue forecast.',
    scope: 'crm:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (_args, { control }) => okResult(await control.request('/stats')),
  },

  {
    name: 'crm_snapshot_pipeline',
    title: 'Snapshot daily pipeline metrics',
    description: 'Use this to capture or refresh today’s historical pipeline stats snapshot.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        idempotencyKey: {
          type: 'string',
          description: 'Optional idempotency key for safe retries.',
        },
      },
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
        await control.request('/stats/snapshot', {
          method: 'POST',
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  // ── Leads & 360° Dossiers ────────────────────────────────────────────────
  {
    name: 'crm_list_leads',
    title: 'List and search CRM leads',
    description:
      'Use this to search, filter, sort, and paginate leads in the CRM pipeline by query text, stage, tag, segment, source, city, pending drafts, or overdue tasks.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        q: {
          type: 'string',
          description: 'Free-text search across name, business, contact, city.',
        },
        state: { type: 'string', enum: ['lead', 'contacted', 'invited', 'live'] },
        tag: { type: 'string' },
        archived: {
          type: 'string',
          enum: ['exclude', 'only', 'all'],
          description: 'Filter archived leads (default exclude).',
        },
        segment: { type: 'string' },
        source: { type: 'string' },
        city: { type: 'string' },
        hasDraft: { type: 'boolean', description: 'Only leads with pending AI draft messages.' },
        overdue: { type: 'boolean', description: 'Only leads with overdue open tasks.' },
        sort: {
          type: 'string',
          enum: ['score', 'recent', 'activity', 'next_action', 'value'],
          description: 'Sort order.',
        },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        cursor: { type: 'string', description: 'Pagination cursor from previous response.' },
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
      const archived = optStr(args, 'archived', 20);
      return okResult(
        await control.request('/leads', {
          query: {
            q: optStr(args, 'q', 200),
            state: optStr(args, 'state', 30),
            tag: optStr(args, 'tag', 60),
            archived: archived === 'only' || archived === 'all' ? archived : undefined,
            segment: optStr(args, 'segment', 80),
            source: optStr(args, 'source', 100),
            city: optStr(args, 'city', 120),
            draft: optBool(args, 'hasDraft') ? '1' : undefined,
            overdue: optBool(args, 'overdue') ? '1' : undefined,
            sort: optStr(args, 'sort', 30),
            limit: optNum(args, 'limit'),
            cursor: optStr(args, 'cursor', 300),
          },
        }),
      );
    },
  },

  {
    name: 'crm_get_lead_dossier',
    title: 'Get complete 360-degree lead dossier',
    description:
      'Use this to inspect everything about a single lead in one call: profile, scores, negotiation plan, facts, AI autonomy explanation, timeline activities, conversation threads, tasks, meetings, scheduled agent wakeups, and linked demo/real store provisionings.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        leadId: { type: 'string', description: 'Lead UUID.' },
      },
      required: ['leadId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const id = reqStr(args, 'leadId', 64);
      const [
        leadRes,
        factsRes,
        autonomy,
        activitiesRes,
        threadsRes,
        tasksRes,
        meetingsRes,
        wakeupsRes,
        provRes,
      ] = await Promise.all([
        control.request<{ lead: unknown }>(`/leads/${enc(id)}`),
        control.request<{ facts: unknown[] }>(`/leads/${enc(id)}/facts`),
        control.request(`/leads/${enc(id)}/autonomy`),
        control.request<{ activities: unknown[] }>(`/leads/${enc(id)}/activities`),
        control.request<{ threads: unknown[] }>(`/leads/${enc(id)}/threads`),
        control.request<{ tasks: unknown[] }>('/tasks', { query: { leadId: id } }),
        control.request<{ meetings: unknown[] }>('/meetings', {
          query: { scope: 'all', lead_id: id },
        }),
        control.request<{ wakeups: unknown[] }>('/agent/wakeups', {
          query: { leadId: id, status: 'pending', limit: 20 },
        }),
        control.request<{ provisionings: unknown[] }>('/fleet/provisionings', {
          query: { leadId: id },
        }),
      ]);

      return okResult({
        lead: leadRes.lead,
        facts: factsRes.facts,
        autonomy,
        activities: activitiesRes.activities,
        threads: threadsRes.threads,
        tasks: tasksRes.tasks,
        meetings: meetingsRes.meetings,
        pendingWakeups: wakeupsRes.wakeups,
        provisionings: provRes.provisionings,
      });
    },
  },

  {
    name: 'crm_create_lead',
    title: 'Create a new CRM lead',
    description:
      'Use this to add a new lead to the CRM pipeline. Set automation=false if you want to create the lead without automatically queueing an AI first-contact run.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Contact or owner name (required).' },
        businessName: { type: 'string' },
        phone: { type: 'string', description: 'Phone number (BR DDD or +E.164).' },
        whatsapp: { type: 'string', description: 'WhatsApp number (BR DDD or +E.164).' },
        email: { type: 'string' },
        instagram: { type: 'string', description: 'Instagram handle (with or without @).' },
        website: { type: 'string' },
        city: { type: 'string' },
        segment: { type: 'string' },
        source: { type: 'string' },
        owner: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        dealValueCents: { type: 'integer', minimum: 0 },
        state: { type: 'string', enum: ['lead', 'contacted', 'invited', 'live'] },
        agentMode: { type: 'string', enum: ['off', 'draft', 'auto'] },
        agentGoal: { type: 'string', enum: ['negotiation', 'meeting'] },
        fitScore: { type: 'integer', minimum: 0, maximum: 10 },
        fitReason: { type: 'string' },
        intentScore: { type: 'integer', minimum: 0, maximum: 10 },
        intentReason: { type: 'string' },
        nextActionAt: { type: 'string', description: 'ISO-8601 timestamp for next action.' },
        discoveredVia: { type: 'string' },
        automation: {
          type: 'boolean',
          description: 'If false, skips queuing automatic AI first-contact run (defaults to true).',
        },
        idempotencyKey: { type: 'string' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const { idempotencyKey, ...body } = args;
      return okResult(
        await control.request('/leads', {
          method: 'POST',
          body: pickDefined(body),
          idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined,
        }),
      );
    },
  },

  {
    name: 'crm_update_lead',
    title: 'Update a CRM lead',
    description:
      'Use this to edit a lead’s details, move its pipeline stage (state), toggle its AI agent mode/goal, pause or resume the agent (agentPaused), archive/unarchive, or update scores, tags, deal value, and nextActionAt.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        leadId: { type: 'string', description: 'Lead UUID.' },
        name: { type: 'string' },
        businessName: { type: ['string', 'null'] },
        phone: { type: ['string', 'null'] },
        whatsapp: { type: ['string', 'null'] },
        email: { type: ['string', 'null'] },
        instagram: { type: ['string', 'null'] },
        website: { type: ['string', 'null'] },
        city: { type: ['string', 'null'] },
        segment: { type: ['string', 'null'] },
        source: { type: ['string', 'null'] },
        owner: { type: ['string', 'null'] },
        lostReason: { type: ['string', 'null'] },
        tags: { type: 'array', items: { type: 'string' } },
        dealValueCents: { type: ['integer', 'null'] },
        state: { type: 'string', enum: ['lead', 'contacted', 'invited', 'live'] },
        agentMode: { type: 'string', enum: ['off', 'draft', 'auto'] },
        agentGoal: { type: 'string', enum: ['negotiation', 'meeting'] },
        fitScore: { type: ['integer', 'null'] },
        fitReason: { type: ['string', 'null'] },
        intentScore: { type: ['integer', 'null'] },
        intentReason: { type: ['string', 'null'] },
        nextActionAt: {
          type: ['string', 'null'],
          description: 'ISO-8601 timestamp or null to clear.',
        },
        archived: { type: 'boolean' },
        agentPaused: {
          type: 'boolean',
          description: 'Pause (true) or resume (false) the AI agent for this lead.',
        },
        idempotencyKey: { type: 'string' },
      },
      required: ['leadId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const leadId = reqStr(args, 'leadId', 64);
      const { leadId: _id, idempotencyKey, ...patch } = args;
      return okResult(
        await control.request(`/leads/${enc(leadId)}`, {
          method: 'PATCH',
          body: pickDefined(patch),
          idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined,
        }),
      );
    },
  },

  {
    name: 'crm_bulk_update_leads',
    title: 'Bulk update CRM leads',
    description:
      'Use this to update up to 200 leads in one atomic operation: change pipeline stage, archive/unarchive, add tags, or remove tags.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 200 },
        state: { type: 'string', enum: ['lead', 'contacted', 'invited', 'live'] },
        archived: { type: 'boolean' },
        addTags: { type: 'array', items: { type: 'string' } },
        removeTags: { type: 'array', items: { type: 'string' } },
        idempotencyKey: { type: 'string' },
      },
      required: ['ids'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const { idempotencyKey, ...body } = args;
      return okResult(
        await control.request('/leads/bulk', {
          method: 'POST',
          body: pickDefined(body),
          idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined,
        }),
      );
    },
  },

  {
    name: 'crm_delete_lead',
    title: 'Permanently delete a CRM lead',
    description:
      'Use this ONLY when the user explicitly wants to permanently delete a lead. Prefer archiving via crm_update_lead(archived: true) for reversible removal.',
    scope: 'crm:admin',
    inputSchema: {
      type: 'object',
      properties: {
        leadId: { type: 'string', description: 'Lead UUID.' },
        idempotencyKey: { type: 'string' },
      },
      required: ['leadId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const leadId = reqStr(args, 'leadId', 64);
      return okResult(
        await control.request(`/leads/${enc(leadId)}`, {
          method: 'DELETE',
          idempotencyKey: optIdem(args),
        }),
      );
    },
  },

  {
    name: 'crm_unsubscribe_lead',
    title: 'Unsubscribe (opt-out) a lead',
    description:
      'Use this when a lead asks not to be contacted again. Permanently opts the lead out, drops pending agent outreach, and logs the opt-out.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        leadId: { type: 'string', description: 'Lead UUID.' },
        idempotencyKey: { type: 'string' },
      },
      required: ['leadId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const leadId = reqStr(args, 'leadId', 64);
      return okResult(
        await control.request(`/leads/${enc(leadId)}/unsubscribe`, {
          method: 'POST',
          idempotencyKey: optIdem(args),
        }),
      );
    },
  },

  {
    name: 'crm_list_lead_activities',
    title: 'List lead timeline activities',
    description:
      'Use this to read the chronological notes, calls, state changes, and agent events on a lead.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: { leadId: { type: 'string' } },
      required: ['leadId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) =>
      okResult(await control.request(`/leads/${enc(reqStr(args, 'leadId', 64))}/activities`)),
  },

  {
    name: 'crm_add_lead_activity',
    title: 'Add a note or activity to a lead',
    description:
      'Use this to log a staff note, phone call summary, or meeting note on a lead’s timeline.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        leadId: { type: 'string' },
        kind: {
          type: 'string',
          enum: ['note', 'call', 'meeting'],
          description: 'Activity kind (default note).',
        },
        body: { type: 'string', description: 'Note or activity content (max 4000 chars).' },
        idempotencyKey: { type: 'string' },
      },
      required: ['leadId', 'body'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const leadId = reqStr(args, 'leadId', 64);
      return okResult(
        await control.request(`/leads/${enc(leadId)}/activities`, {
          method: 'POST',
          body: pickDefined({
            kind: optStr(args, 'kind', 30) ?? 'note',
            body: reqStr(args, 'body', 4000),
          }),
          idempotencyKey: optIdem(args),
        }),
      );
    },
  },

  {
    name: 'crm_list_lead_facts',
    title: 'List structured facts on a lead',
    description: 'Use this to view key/value facts the team or AI agent has recorded about a lead.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: { leadId: { type: 'string' } },
      required: ['leadId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) =>
      okResult(await control.request(`/leads/${enc(reqStr(args, 'leadId', 64))}/facts`)),
  },

  {
    name: 'crm_upsert_lead_fact',
    title: 'Set or update a fact on a lead',
    description:
      'Use this to save a structured key/value memory fact about a lead (shared with the CRM AI agent).',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        leadId: { type: 'string' },
        key: {
          type: 'string',
          description: 'Fact key (max 60 chars, e.g. current_platform, monthly_orders).',
        },
        value: { type: 'string', description: 'Fact value (max 500 chars).' },
        confidence: { type: 'number', minimum: 0, maximum: 1 },
        idempotencyKey: { type: 'string' },
      },
      required: ['leadId', 'key', 'value'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const leadId = reqStr(args, 'leadId', 64);
      const key = reqStr(args, 'key', 60);
      return okResult(
        await control.request(`/leads/${enc(leadId)}/facts/${enc(key)}`, {
          method: 'PUT',
          body: pickDefined({
            value: reqStr(args, 'value', 500),
            confidence: optNum(args, 'confidence'),
          }),
          idempotencyKey: optIdem(args),
        }),
      );
    },
  },

  {
    name: 'crm_delete_lead_fact',
    title: 'Delete a fact from a lead',
    description: 'Use this to remove an outdated or incorrect fact from a lead.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        leadId: { type: 'string' },
        key: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['leadId', 'key'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const leadId = reqStr(args, 'leadId', 64);
      const key = reqStr(args, 'key', 60);
      return okResult(
        await control.request(`/leads/${enc(leadId)}/facts/${enc(key)}`, {
          method: 'DELETE',
          idempotencyKey: optIdem(args),
        }),
      );
    },
  },

  {
    name: 'crm_find_duplicate_leads',
    title: 'Find duplicate leads',
    description:
      'Use this to detect groups of potentially duplicate leads across phone, WhatsApp, email, or Instagram.',
    scope: 'crm:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (_args, { control }) => okResult(await control.request('/leads/duplicates')),
  },

  {
    name: 'crm_export_leads_csv',
    title: 'Export leads as CSV',
    description: 'Use this to export CRM leads in CSV format for spreadsheet analysis or backup.',
    scope: 'crm:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (_args, { control }) => {
      const csv = await control.request<string>('/leads/export');
      return okResult({ csv, bytes: Buffer.byteLength(csv) });
    },
  },

  {
    name: 'crm_import_leads_csv',
    title: 'Import leads from CSV',
    description:
      'Use this to bulk-import leads from CSV text (columns like name, business_name, phone, whatsapp, email, instagram, city, segment, source, tags).',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        csv: { type: 'string', description: 'CSV text including header row.' },
        idempotencyKey: { type: 'string' },
      },
      required: ['csv'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const csv = reqStr(args, 'csv', 3_500_000);
      return okResult(
        await control.request('/leads/import', {
          method: 'POST',
          rawBody: csv,
          contentType: 'text/csv; charset=utf-8',
          idempotencyKey: optIdem(args),
        }),
      );
    },
  },

  {
    name: 'crm_review_leads_cleanup',
    title: 'Run AI lead cleanup review',
    description:
      'Use this to ask the CRM cleanup evaluator to review leads matching a filter and recommend which low-fit or stale leads should be archived (read-only preview).',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        state: { type: 'string', enum: ['lead', 'contacted', 'invited', 'live'] },
        segment: { type: 'string' },
        source: { type: 'string' },
        city: { type: 'string' },
        tag: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    handler: async (args, { control }) =>
      okResult(
        await control.request('/leads/cleanup/review', {
          method: 'POST',
          body: pickDefined(args),
        }),
      ),
  },

  {
    name: 'crm_archive_reviewed_leads',
    title: 'Archive reviewed cleanup leads',
    description:
      'Use this after crm_review_leads_cleanup to archive a selected list of lead IDs with a reason.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 200 },
        reason: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['ids'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const { idempotencyKey, ...body } = args;
      return okResult(
        await control.request('/leads/cleanup/archive', {
          method: 'POST',
          body: pickDefined(body),
          idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined,
        }),
      );
    },
  },

  {
    name: 'crm_list_saved_views',
    title: 'List saved pipeline views',
    description: 'Use this to list saved filter views for a CRM staff member.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        member: { type: 'string', description: 'Staff member name/identifier.' },
      },
      required: ['member'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) =>
      okResult(await control.request('/views', { query: { member: reqStr(args, 'member', 100) } })),
  },

  {
    name: 'crm_manage_saved_view',
    title: 'Create, update, or delete a saved pipeline view',
    description: 'Use this to create, update, or delete a saved CRM pipeline filter view.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'update', 'delete'] },
        viewId: { type: 'string', description: 'Required for update and delete.' },
        member: { type: 'string', description: 'Required for create.' },
        name: { type: 'string' },
        filters: { type: 'object', description: 'Saved filter object.' },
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
      if (action === 'create') {
        return okResult(
          await control.request('/views', {
            method: 'POST',
            body: pickDefined({
              member: reqStr(args, 'member', 100),
              name: reqStr(args, 'name', 120),
              filters: args.filters ?? {},
            }),
            idempotencyKey: idem,
          }),
        );
      }
      const viewId = reqStr(args, 'viewId', 64);
      if (action === 'update') {
        return okResult(
          await control.request(`/views/${enc(viewId)}`, {
            method: 'PATCH',
            body: pickDefined({ name: optStr(args, 'name', 120), filters: args.filters }),
            idempotencyKey: idem,
          }),
        );
      }
      if (action === 'delete') {
        return okResult(
          await control.request(`/views/${enc(viewId)}`, {
            method: 'DELETE',
            idempotencyKey: idem,
          }),
        );
      }
      throw new McpToolError('BAD_REQUEST', 'action must be create, update, or delete');
    },
  },

  // ── Tasks & Follow-ups ───────────────────────────────────────────────────
  {
    name: 'crm_list_tasks',
    title: 'List CRM tasks',
    description:
      'Use this to list open or completed follow-up tasks across the CRM or for a specific lead.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        leadId: { type: 'string', description: 'Optional lead UUID filter.' },
        done: {
          type: 'boolean',
          description: 'Filter by completion status (false = open, true = completed).',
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
      const done = optBool(args, 'done');
      return okResult(
        await control.request('/tasks', {
          query: {
            leadId: optStr(args, 'leadId', 64),
            done: done === undefined ? undefined : String(done),
          },
        }),
      );
    },
  },

  {
    name: 'crm_create_task',
    title: 'Create a task on a lead',
    description:
      'Use this to create a follow-up task attached to a lead, optionally with an ISO-8601 due date.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        leadId: { type: 'string' },
        title: { type: 'string', description: 'Task title (max 300 chars).' },
        dueAt: { type: ['string', 'null'], description: 'Optional ISO-8601 due timestamp.' },
        idempotencyKey: { type: 'string' },
      },
      required: ['leadId', 'title'],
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
        await control.request(`/leads/${enc(reqStr(args, 'leadId', 64))}/tasks`, {
          method: 'POST',
          body: pickDefined({
            title: reqStr(args, 'title', 300),
            dueAt: args.dueAt === null ? null : optStr(args, 'dueAt', 60),
          }),
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  {
    name: 'crm_update_task',
    title: 'Update, snooze, or complete a task',
    description:
      'Use this to edit a task’s title, dueAt, snooze it by 1d or 1w, or mark it done/undone.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        title: { type: 'string' },
        dueAt: { type: ['string', 'null'] },
        snooze: { type: 'string', enum: ['1d', '1w'] },
        done: { type: 'boolean' },
        idempotencyKey: { type: 'string' },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const taskId = reqStr(args, 'taskId', 64);
      const { taskId: _id, idempotencyKey, ...patch } = args;
      return okResult(
        await control.request(`/tasks/${enc(taskId)}`, {
          method: 'PATCH',
          body: pickDefined(patch),
          idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined,
        }),
      );
    },
  },

  {
    name: 'crm_delete_task',
    title: 'Delete a task',
    description: 'Use this to delete a CRM task.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['taskId'],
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
        await control.request(`/tasks/${enc(reqStr(args, 'taskId', 64))}`, {
          method: 'DELETE',
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  // ── Inbox, Threads, Messages & Approvals ─────────────────────────────────
  {
    name: 'crm_list_threads',
    title: 'List inbox conversation threads',
    description:
      'Use this to browse CRM inbox conversations across WhatsApp, Instagram, and Email, optionally filtering by channel or search query.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        channel: { type: 'string', enum: ['whatsapp', 'instagram', 'email'] },
        q: { type: 'string', description: 'Search by lead name, business, or message content.' },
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
        await control.request('/threads', {
          query: {
            channel: optStr(args, 'channel', 20),
            q: optStr(args, 'q', 200),
          },
        }),
      ),
  },

  {
    name: 'crm_get_thread',
    title: 'Read a conversation thread and its messages',
    description:
      'Use this to read the full message history, delivery status, drafts, and lead metadata for a specific thread.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: { threadId: { type: 'string', description: 'Thread UUID.' } },
      required: ['threadId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) =>
      okResult(await control.request(`/threads/${enc(reqStr(args, 'threadId', 64))}`)),
  },

  {
    name: 'crm_ensure_lead_thread',
    title: 'Get or create a channel thread for a lead',
    description:
      'Use this before drafting or sending a message when a lead does not yet have a thread on the desired channel (whatsapp, instagram, or email).',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        leadId: { type: 'string' },
        channel: { type: 'string', enum: ['whatsapp', 'instagram', 'email'] },
        idempotencyKey: { type: 'string' },
      },
      required: ['leadId', 'channel'],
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
        await control.request(`/leads/${enc(reqStr(args, 'leadId', 64))}/threads`, {
          method: 'POST',
          body: { channel: reqStr(args, 'channel', 20) },
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  {
    name: 'crm_set_thread_agent',
    title: 'Enable or pause CRM AI agent on a thread',
    description:
      'Use this to pause (enabled=false) or re-enable (enabled=true) the CRM AI agent for one specific conversation thread without pausing the entire lead.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string' },
        enabled: { type: 'boolean' },
        idempotencyKey: { type: 'string' },
      },
      required: ['threadId', 'enabled'],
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
        await control.request(`/threads/${enc(reqStr(args, 'threadId', 64))}/agent`, {
          method: 'POST',
          body: { enabled: args.enabled !== false },
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  {
    name: 'crm_draft_message',
    title: 'Save a draft message in a thread (does NOT send)',
    description:
      'Use this to compose and save a draft message in a lead’s thread without sending it externally. Safe for review before calling crm_approve_message or crm_send_message.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        threadId: {
          type: 'string',
          description: 'Thread UUID (use crm_ensure_lead_thread if needed).',
        },
        body: { type: 'string', description: 'Message text (max 8000 chars).' },
        subject: {
          type: 'string',
          description: 'Optional email subject override (for email threads).',
        },
        idempotencyKey: { type: 'string' },
      },
      required: ['threadId', 'body'],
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
        await control.request(`/threads/${enc(reqStr(args, 'threadId', 64))}/messages`, {
          method: 'POST',
          body: pickDefined({
            body: reqStr(args, 'body', 8000),
            subject: optStr(args, 'subject', 200),
            send: false,
          }),
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  {
    name: 'crm_send_message',
    title: 'Send a live message to a lead immediately',
    description:
      'SENSITIVE ACTION: Immediately dispatches a real message to an external lead via WhatsApp, Instagram, or Email. Always inspect the thread first with crm_get_thread, or use crm_draft_message if the user only asked for a draft.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string', description: 'Thread UUID.' },
        body: { type: 'string', description: 'Message text to send immediately (max 8000 chars).' },
        subject: {
          type: 'string',
          description: 'Optional email subject override (for email threads).',
        },
        idempotencyKey: { type: 'string' },
      },
      required: ['threadId', 'body'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    handler: async (args, { control }) =>
      okResult(
        await control.request(`/threads/${enc(reqStr(args, 'threadId', 64))}/messages`, {
          method: 'POST',
          body: pickDefined({
            body: reqStr(args, 'body', 8000),
            subject: optStr(args, 'subject', 200),
            send: true,
          }),
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  {
    name: 'crm_list_approvals',
    title: 'List pending AI message drafts awaiting approval',
    description:
      'Use this to view all draft messages prepared by the CRM AI agent (or staff) that are waiting for human approval before sending.',
    scope: 'crm:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (_args, { control }) => okResult(await control.request('/approvals')),
  },

  {
    name: 'crm_approve_message',
    title: 'Approve and send a pending draft message',
    description:
      'SENSITIVE ACTION: Approves a pending draft message and dispatches it immediately to the lead over WhatsApp, Instagram, or Email.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        messageId: { type: 'string', description: 'Draft message UUID from crm_list_approvals.' },
        idempotencyKey: { type: 'string' },
      },
      required: ['messageId'],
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
        await control.request(`/messages/${enc(reqStr(args, 'messageId', 64))}/approve`, {
          method: 'POST',
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  {
    name: 'crm_reject_message',
    title: 'Reject a pending draft message',
    description: 'Use this to reject and discard a pending AI-drafted message so it is not sent.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        messageId: { type: 'string', description: 'Draft message UUID.' },
        idempotencyKey: { type: 'string' },
      },
      required: ['messageId'],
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
        await control.request(`/messages/${enc(reqStr(args, 'messageId', 64))}/reject`, {
          method: 'POST',
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  // ── Meetings & Scheduling ────────────────────────────────────────────────
  {
    name: 'crm_get_meetings_status',
    title: 'Check meetings & Google Calendar status',
    description:
      'Use this to check whether booking links, video rooms, and Google Calendar sync are configured and healthy.',
    scope: 'crm:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (_args, { control }) => okResult(await control.request('/meetings/status')),
  },

  {
    name: 'crm_list_meetings',
    title: 'List CRM meetings',
    description:
      'Use this to list upcoming, past, or all scheduled sales meetings, optionally filtered by leadId or date range.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['upcoming', 'past', 'all'] },
        leadId: { type: 'string' },
        from: { type: 'string', description: 'ISO-8601 start filter.' },
        to: { type: 'string', description: 'ISO-8601 end filter.' },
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
        await control.request('/meetings', {
          query: {
            scope: optStr(args, 'scope', 20),
            lead_id: optStr(args, 'leadId', 64),
            from: optStr(args, 'from', 64),
            to: optStr(args, 'to', 64),
          },
        }),
      ),
  },

  {
    name: 'crm_get_booking_link',
    title: 'Generate a self-service meeting booking link for a lead',
    description: 'Use this to generate a signed /agendar scheduling link personalized for a lead.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: { leadId: { type: 'string' } },
      required: ['leadId'],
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
        await control.request('/meetings/link', {
          query: { lead_id: reqStr(args, 'leadId', 64) },
        }),
      ),
  },

  {
    name: 'crm_book_meeting',
    title: 'Book a sales meeting for a lead',
    description:
      'Use this to schedule a meeting for a lead at a specific ISO-8601 start time. Provisions the video room and Google Calendar event automatically.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        leadId: { type: 'string' },
        start: {
          type: 'string',
          description: 'ISO-8601 start timestamp (e.g. 2026-12-04T15:00:00-03:00).',
        },
        durationMin: { type: 'integer', minimum: 10, maximum: 180 },
        name: { type: 'string', description: 'Optional attendee display name.' },
        contact: { type: 'string', description: 'Optional attendee phone/email.' },
        idempotencyKey: { type: 'string' },
      },
      required: ['leadId', 'start'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    handler: async (args, { control }) => {
      const { idempotencyKey, ...body } = args;
      return okResult(
        await control.request('/meetings', {
          method: 'POST',
          body: pickDefined(body),
          idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined,
        }),
      );
    },
  },

  {
    name: 'crm_update_meeting',
    title: 'Reschedule or update meeting outcome',
    description:
      'Use this to reschedule a meeting (startsAt/endsAt) or mark it done, cancelled, or no_show.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        meetingId: { type: 'string' },
        status: { type: 'string', enum: ['done', 'cancelled', 'no_show'] },
        startsAt: { type: 'string', description: 'New ISO-8601 start time.' },
        endsAt: { type: 'string', description: 'New ISO-8601 end time.' },
        idempotencyKey: { type: 'string' },
      },
      required: ['meetingId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    handler: async (args, { control }) => {
      const meetingId = reqStr(args, 'meetingId', 64);
      const { meetingId: _id, idempotencyKey, ...patch } = args;
      return okResult(
        await control.request(`/meetings/${enc(meetingId)}`, {
          method: 'PATCH',
          body: pickDefined(patch),
          idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined,
        }),
      );
    },
  },
];
