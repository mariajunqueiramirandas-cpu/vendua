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

export const agentTools: McpToolDefinition[] = [
  {
    name: 'crm_get_agent_status',
    title: 'Get complete CRM AI agent status and control panel',
    description:
      'Use this to inspect everything about the CRM AI sales agent in one call: autonomy level, enabled jobs, instructions, schedule, WhatsApp voice settings, pitch, guardrails, recurring routines, recent runs, pending wakeups, active autonomous campaigns, and segment stats.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        runsLimit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Recent runs to include (default 15).',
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
      const runsLimit = Math.min(Math.max(Math.trunc(optNum(args, 'runsLimit') ?? 15), 1), 50);
      const [config, settings, routines, runs, wakeups, campaigns, briefs, segments] =
        await Promise.all([
          control.request('/agent/config'),
          control.request<{ settings: { key: string; value: unknown }[] }>('/settings'),
          control.request<{ routines: unknown[] }>('/agent/routines'),
          control.request<{ runs: unknown[] }>('/agent/runs', { query: { limit: runsLimit } }),
          control.request<{ wakeups: unknown[] }>('/agent/wakeups', {
            query: { status: 'pending', limit: 30 },
          }),
          control.request<{ campaigns: unknown[]; preflight: unknown }>('/agent/campaigns', {
            query: { status: 'open', limit: 20 },
          }),
          control.request<{ briefs: unknown[] }>('/agent/briefs'),
          control.request<{ segments: unknown[] }>('/agent/segments'),
        ]);

      const settingsMap = Object.fromEntries(settings.settings.map((s) => [s.key, s.value]));
      return okResult({
        config,
        guardrails: settingsMap.guardrails ?? null,
        pitch: settingsMap.pitch ?? null,
        routines: routines.routines,
        recentRuns: runs.runs,
        pendingWakeups: wakeups.wakeups,
        activeCampaigns: campaigns.campaigns,
        campaignPreflight: campaigns.preflight,
        discoveryBriefs: briefs.briefs,
        segments: segments.segments,
      });
    },
  },

  {
    name: 'crm_update_agent_config',
    title: 'Configure CRM AI agent autonomy, jobs, instructions, schedule, and voice',
    description:
      'Use this to control the CRM AI sales agent globally: change autonomy level (off, copilot, supervised, autopilot), enable/disable automatic jobs (reply, outreach, discovery, strategist), edit custom instructions, set weeklyDiscoveryUsd budget, adjust schedule, set default newLeadMode, or configure WhatsApp voice notes.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        level: {
          type: 'string',
          enum: ['off', 'copilot', 'supervised', 'autopilot'],
          description: 'Workspace autonomy preset.',
        },
        jobs: {
          type: 'object',
          properties: {
            reply: { type: 'boolean' },
            outreach: { type: 'boolean' },
            discovery: { type: 'boolean' },
            strategist: { type: 'boolean' },
          },
          additionalProperties: false,
        },
        instructions: {
          type: 'string',
          description: 'Custom operating instructions for the sales agent (max 8000 chars).',
        },
        weeklyDiscoveryUsd: {
          type: 'number',
          minimum: 0,
          maximum: 50,
          description: 'Weekly strategist auto-discovery budget cap in USD (0–50).',
        },
        schedule: {
          type: 'object',
          properties: {
            discoveryHour: { type: 'integer', minimum: 0, maximum: 23 },
            weeklyDay: { type: 'integer', minimum: 0, maximum: 6 },
            weeklyHour: { type: 'integer', minimum: 0, maximum: 23 },
          },
          additionalProperties: false,
        },
        newLeadMode: {
          type: 'object',
          description: 'Default agent mode (off|draft|auto) for newly acquired leads by source.',
        },
        voice: {
          type: 'object',
          properties: {
            replies: { type: 'boolean' },
            proactive: { type: 'boolean' },
            speechVoice: { type: 'string' },
          },
          additionalProperties: false,
        },
        idempotencyKey: { type: 'string' },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const { idempotencyKey, ...patch } = args;
      return okResult(
        await control.request('/agent/config', {
          method: 'PATCH',
          body: pickDefined(patch),
          idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined,
        }),
      );
    },
  },

  {
    name: 'crm_reset_agent_instructions',
    title: 'Reset CRM AI agent instructions or pitch to defaults',
    description:
      'Use this to discard custom agent instructions and/or pitch overrides and restore built-in defaults without touching guardrails, memory, or leads.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['all', 'instructions', 'pitch'],
          description: 'Which override(s) to reset (default all).',
        },
        idempotencyKey: { type: 'string' },
      },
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
        await control.request('/agent/reset-instructions', {
          method: 'POST',
          body: { scope: optStr(args, 'scope', 20) ?? 'all' },
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  {
    name: 'crm_trigger_agent',
    title: 'Command the CRM AI agent to run a job now',
    description:
      'Use this to dispatch the CRM AI agent on demand: triage, reply, or outreach for one or more leads/threads, OR discovery / strategist for the board. Set draftOnly=true to force drafting instead of auto-sending.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['triage', 'reply', 'outreach', 'discovery', 'strategist'],
          description: 'Job kind to execute.',
        },
        leadId: { type: 'string', description: 'Single lead UUID (for triage/reply/outreach).' },
        leadIds: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 200,
          description: 'Multiple lead UUIDs (up to 200).',
        },
        threadId: { type: 'string', description: 'Optional thread UUID (single lead only).' },
        focus: {
          type: 'string',
          description: 'Specific direction/instructions for this run (max 2000 chars).',
        },
        channel: { type: 'string', enum: ['auto', 'whatsapp', 'instagram', 'email'] },
        draftOnly: {
          type: 'boolean',
          description: 'If true, force draft output instead of live send.',
        },
        goal: { type: 'string', enum: ['negotiation', 'meeting'] },
        params: {
          type: 'object',
          description:
            'Optional extra run parameters (e.g. query/city/segment/target for discovery, monidCapUsd).',
        },
        idempotencyKey: { type: 'string' },
      },
      required: ['kind'],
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
        await control.request('/agent/requests', {
          method: 'POST',
          body: pickDefined(body),
          idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined,
        }),
      );
    },
  },

  {
    name: 'crm_list_agent_runs',
    title: 'List CRM AI agent runs',
    description:
      'Use this to inspect recent, running, failed, or scheduled CRM AI agent executions.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['triage', 'reply', 'outreach', 'discovery', 'strategist', 'campaign'],
        },
        status: { type: 'string' },
        leadId: { type: 'string' },
        scheduled: { type: 'boolean', description: 'Only future scheduled runs.' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        cursor: { type: 'string' },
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
        await control.request('/agent/runs', {
          query: {
            kind: optStr(args, 'kind', 30),
            status: optStr(args, 'status', 30),
            lead_id: optStr(args, 'leadId', 64),
            scheduled: optBool(args, 'scheduled') ? '1' : undefined,
            limit: optNum(args, 'limit'),
            cursor: optStr(args, 'cursor', 300),
          },
        }),
      ),
  },

  {
    name: 'crm_get_agent_run',
    title: 'Inspect a single CRM AI agent run',
    description:
      'Use this to inspect full details, tool calls, reasoning steps, outcome, and USD cost of a specific agent run.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: { runId: { type: 'string', description: 'Run UUID.' } },
      required: ['runId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) =>
      okResult(await control.request(`/agent/runs/${enc(reqStr(args, 'runId', 64))}`)),
  },

  {
    name: 'crm_cancel_agent_run',
    title: 'Cancel a queued or scheduled agent run',
    description: 'Use this to cancel an agent run that has not started executing yet.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['runId'],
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
        await control.request(`/agent/runs/${enc(reqStr(args, 'runId', 64))}/cancel`, {
          method: 'POST',
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  {
    name: 'crm_get_agent_metrics',
    title: 'Get CRM AI agent performance metrics',
    description:
      'Use this to analyze CRM AI agent volume, reply rates, meetings booked, conversion metrics, and LLM spend over the last 7 or 30 days.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        days: {
          type: 'integer',
          enum: [7, 30],
          description: 'Lookback window: 7 or 30 days (default 7).',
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
    handler: async (args, { control }) =>
      okResult(
        await control.request('/agent/metrics', {
          query: { days: optNum(args, 'days') === 30 ? 30 : 7 },
        }),
      ),
  },

  {
    name: 'crm_list_agent_routines',
    title: 'List CRM scheduler routines',
    description:
      'Use this to inspect the CRM scheduler’s recurring background routines, cadence, next run time, and last recorded outcome.',
    scope: 'crm:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (_args, { control }) => okResult(await control.request('/agent/routines')),
  },

  {
    name: 'crm_list_agent_wakeups',
    title: 'List scheduled agent wakeups',
    description: 'Use this to see upcoming (or fired/canceled) timer wakeups scheduled for leads.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        leadId: { type: 'string' },
        status: { type: 'string', enum: ['pending', 'fired', 'canceled', 'all'] },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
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
        await control.request('/agent/wakeups', {
          query: {
            leadId: optStr(args, 'leadId', 64),
            status: optStr(args, 'status', 20) ?? 'pending',
            limit: optNum(args, 'limit'),
          },
        }),
      ),
  },

  {
    name: 'crm_cancel_agent_wakeup',
    title: 'Cancel a scheduled agent wakeup',
    description: 'Use this to cancel a pending follow-up or callback wakeup timer.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        wakeupId: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['wakeupId'],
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
        await control.request(`/agent/wakeups/${enc(reqStr(args, 'wakeupId', 64))}/cancel`, {
          method: 'POST',
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  {
    name: 'crm_explain_lead_autonomy',
    title: 'Explain AI agent autonomy verdict for a lead',
    description:
      'Use this to diagnose why the CRM AI agent will auto-send, force draft, or stay silent for a particular lead.',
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
      okResult(await control.request(`/leads/${enc(reqStr(args, 'leadId', 64))}/autonomy`)),
  },

  // ── Autonomous Sales Campaigns ───────────────────────────────────────────
  {
    name: 'crm_list_campaigns',
    title: 'List autonomous CRM sales campaigns',
    description:
      'Use this to view autonomous goal-driven sales campaigns and preflight readiness checks.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: [
            'open',
            'running',
            'paused',
            'completed',
            'stopped',
            'budget_exhausted',
            'expired',
          ],
        },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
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
        await control.request('/agent/campaigns', {
          query: {
            status: optStr(args, 'status', 30),
            limit: optNum(args, 'limit'),
          },
        }),
      ),
  },

  {
    name: 'crm_get_campaign',
    title: 'Get autonomous campaign details',
    description:
      'Use this to inspect a campaign’s progress toward goal, enrolled leads, discovery hunts, spend, and director decisions.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: { campaignId: { type: 'string' } },
      required: ['campaignId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) =>
      okResult(await control.request(`/agent/campaigns/${enc(reqStr(args, 'campaignId', 64))}`)),
  },

  {
    name: 'crm_start_campaign',
    title: 'Launch an autonomous sales campaign',
    description:
      'Use this to start a goal-driven autonomous CRM campaign where the Campaign Director hunts leads, runs outreach, and tracks progress toward signups, meetings, or replies within a USD budget.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short campaign name.' },
        objective: { type: 'string', description: 'Detailed objective & targeting strategy.' },
        goalKind: { type: 'string', enum: ['signup', 'meeting', 'reply'] },
        goalTarget: { type: 'integer', minimum: 1 },
        goalScope: { type: 'string', enum: ['any', 'campaign_only'] },
        budgetUsd: { type: 'number', minimum: 0.5 },
        maxDays: { type: 'integer', minimum: 1 },
        maxHuntsPerDay: { type: 'integer', minimum: 0 },
        targetWip: { type: 'integer', minimum: 1 },
        checkIntervalMin: { type: 'integer', minimum: 15 },
        focusSegment: { type: 'string' },
        focusCity: { type: 'string' },
        allowExistingLeads: { type: 'boolean' },
        enableAutopilot: {
          type: 'boolean',
          description: 'If true, switches workspace autonomy to autopilot when launching.',
        },
        by: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['title', 'objective'],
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
        await control.request('/agent/campaigns', {
          method: 'POST',
          body: pickDefined(body),
          idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined,
        }),
      );
    },
  },

  {
    name: 'crm_control_campaign',
    title: 'Pause, resume, stop, guide, or increase budget of a campaign',
    description:
      'Use this to control a running or paused autonomous sales campaign: pause, resume (optionally adding budget/days), permanently stop, send director steering guidance, or bump its USD budget.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        campaignId: { type: 'string' },
        action: { type: 'string', enum: ['pause', 'resume', 'stop', 'guide', 'budget'] },
        reason: { type: 'string', description: 'Optional reason (for pause/stop).' },
        guidance: {
          type: 'string',
          description:
            'Steering instruction for the campaign director (required for action=guide).',
        },
        addUsd: {
          type: 'number',
          description: 'Additional USD budget to add (required for action=budget).',
        },
        extraBudgetUsd: {
          type: 'number',
          description: 'Optional extra USD budget (for action=resume).',
        },
        extendDays: { type: 'integer', description: 'Optional extra days (for action=resume).' },
        by: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['campaignId', 'action'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    handler: async (args, { control }) => {
      const id = reqStr(args, 'campaignId', 64);
      const action = reqStr(args, 'action', 20);
      const idem = optIdem(args);
      const by = optStr(args, 'by', 80);

      if (action === 'pause') {
        return okResult(
          await control.request(`/agent/campaigns/${enc(id)}/pause`, {
            method: 'POST',
            body: pickDefined({ reason: optStr(args, 'reason', 500), by }),
            idempotencyKey: idem,
          }),
        );
      }
      if (action === 'resume') {
        return okResult(
          await control.request(`/agent/campaigns/${enc(id)}/resume`, {
            method: 'POST',
            body: pickDefined({
              extraBudgetUsd: optNum(args, 'extraBudgetUsd'),
              extendDays: optNum(args, 'extendDays'),
              by,
            }),
            idempotencyKey: idem,
          }),
        );
      }
      if (action === 'stop') {
        return okResult(
          await control.request(`/agent/campaigns/${enc(id)}/stop`, {
            method: 'POST',
            body: pickDefined({ reason: optStr(args, 'reason', 500), by }),
            idempotencyKey: idem,
          }),
        );
      }
      if (action === 'guide') {
        return okResult(
          await control.request(`/agent/campaigns/${enc(id)}/guide`, {
            method: 'POST',
            body: pickDefined({ guidance: reqStr(args, 'guidance', 2000), by }),
            idempotencyKey: idem,
          }),
        );
      }
      if (action === 'budget') {
        const addUsd = optNum(args, 'addUsd');
        if (addUsd === undefined)
          throw new McpToolError('BAD_REQUEST', 'addUsd is required for action=budget');
        return okResult(
          await control.request(`/agent/campaigns/${enc(id)}/budget`, {
            method: 'POST',
            body: pickDefined({ addUsd, by }),
            idempotencyKey: idem,
          }),
        );
      }
      throw new McpToolError('BAD_REQUEST', 'action must be pause, resume, stop, guide, or budget');
    },
  },

  // ── Discovery Briefs, Shared Memory & Segments ───────────────────────────
  {
    name: 'crm_list_discovery_briefs',
    title: 'List lead discovery briefs',
    description:
      'Use this to view all recurring daily lead-hunting discovery briefs and their last run status.',
    scope: 'crm:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (_args, { control }) => okResult(await control.request('/agent/briefs')),
  },

  {
    name: 'crm_create_discovery_brief',
    title: 'Create a lead discovery brief',
    description:
      'Use this to add a new recurring lead discovery search brief for the CRM discovery agent.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Brief display name (max 120 chars).' },
        query: { type: 'string', description: 'Search query / ICP description (max 500 chars).' },
        segment: { type: ['string', 'null'] },
        city: { type: ['string', 'null'] },
        target: { type: ['integer', 'null'], minimum: 1, maximum: 1000 },
        enabled: { type: 'boolean' },
        idempotencyKey: { type: 'string' },
      },
      required: ['name', 'query'],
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
        await control.request('/agent/briefs', {
          method: 'POST',
          body: pickDefined(body),
          idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined,
        }),
      );
    },
  },

  {
    name: 'crm_update_discovery_brief',
    title: 'Update or toggle a discovery brief',
    description:
      'Use this to edit a discovery brief’s query, segment, city, target, or enable/disable it.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        briefId: { type: 'string' },
        name: { type: 'string' },
        query: { type: 'string' },
        segment: { type: ['string', 'null'] },
        city: { type: ['string', 'null'] },
        target: { type: ['integer', 'null'] },
        enabled: { type: 'boolean' },
        idempotencyKey: { type: 'string' },
      },
      required: ['briefId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const briefId = reqStr(args, 'briefId', 64);
      const { briefId: _id, idempotencyKey, ...patch } = args;
      return okResult(
        await control.request(`/agent/briefs/${enc(briefId)}`, {
          method: 'PATCH',
          body: pickDefined(patch),
          idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : undefined,
        }),
      );
    },
  },

  {
    name: 'crm_delete_discovery_brief',
    title: 'Delete a discovery brief',
    description: 'Use this to permanently remove a lead discovery brief.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        briefId: { type: 'string' },
        idempotencyKey: { type: 'string' },
      },
      required: ['briefId'],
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
        await control.request(`/agent/briefs/${enc(reqStr(args, 'briefId', 64))}`, {
          method: 'DELETE',
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  {
    name: 'crm_list_agent_memory',
    title: 'List CRM AI agent shared memory items',
    description:
      'Use this to read the workspace-wide, segment-specific, or debrief learnings that shape the CRM AI agent’s behavior.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['workspace', 'segment', 'debrief'] },
        segment: { type: 'string' },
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
        await control.request('/agent/memory', {
          query: {
            scope: optStr(args, 'scope', 20),
            segment: optStr(args, 'segment', 120),
          },
        }),
      ),
  },

  {
    name: 'crm_manage_agent_memory',
    title: 'Create, edit, pin, or delete a CRM AI agent memory item',
    description:
      'Use this to teach the CRM AI agent a durable rule/learning, pin/unpin it, edit its text, or remove it.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'update', 'delete'] },
        memoryId: { type: 'string', description: 'Required for update and delete.' },
        scope: {
          type: 'string',
          enum: ['workspace', 'segment', 'debrief'],
          description: 'Required for create.',
        },
        segment: { type: ['string', 'null'], description: 'Segment name when scope=segment.' },
        content: { type: 'string', description: 'Memory text (max 500 chars).' },
        pinned: { type: 'boolean', description: 'Pin/unpin item (for update).' },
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
          await control.request('/agent/memory', {
            method: 'POST',
            body: pickDefined({
              scope: reqStr(args, 'scope', 20),
              segment: args.segment === null ? null : optStr(args, 'segment', 120),
              content: reqStr(args, 'content', 500),
            }),
            idempotencyKey: idem,
          }),
        );
      }
      const id = reqStr(args, 'memoryId', 64);
      if (action === 'update') {
        return okResult(
          await control.request(`/agent/memory/${enc(id)}`, {
            method: 'PATCH',
            body: pickDefined({
              content: optStr(args, 'content', 500),
              pinned: optBool(args, 'pinned'),
            }),
            idempotencyKey: idem,
          }),
        );
      }
      if (action === 'delete') {
        return okResult(
          await control.request(`/agent/memory/${enc(id)}`, {
            method: 'DELETE',
            idempotencyKey: idem,
          }),
        );
      }
      throw new McpToolError('BAD_REQUEST', 'action must be create, update, or delete');
    },
  },

  {
    name: 'crm_list_segments',
    title: 'Get lead performance stats by segment',
    description:
      'Use this to see lead counts, reply rates, and conversions grouped by business segment.',
    scope: 'crm:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (_args, { control }) => okResult(await control.request('/agent/segments')),
  },
];
