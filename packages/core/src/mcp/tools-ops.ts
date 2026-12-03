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

export const opsTools: McpToolDefinition[] = [
  // ── Channels, Integrations & Settings ────────────────────────────────────
  {
    name: 'crm_get_channels_health',
    title: 'Check health of WhatsApp, Instagram, Email, and Telegram channels',
    description:
      'Use this to inspect live channel health, WhatsApp socket/pairing state, Instagram sidecar status, and Telegram bot connection.',
    scope: 'crm:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (_args, { control }) => {
      const [channels, wa, ig, telegram] = await Promise.all([
        control.request<{ channels: unknown[] }>('/channels/health'),
        control.request('/wa/qr').catch(() => null),
        control.request('/ig/status').catch(() => null),
        control.request('/telegram').catch(() => null),
      ]);
      return okResult({
        channels: channels.channels,
        whatsapp: wa,
        instagram: ig,
        telegram,
      });
    },
  },

  {
    name: 'crm_list_integrations',
    title: 'List configured CRM integrations',
    description:
      'Use this to view configured drivers, enabled states, and non-secret config for LLM, Email, WhatsApp, Instagram, Discovery, and Telegram integrations.',
    scope: 'crm:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (_args, { control }) => okResult(await control.request('/integrations')),
  },

  {
    name: 'crm_test_integration',
    title: 'Test a CRM integration live',
    description:
      'Use this to run a live connectivity test against an active integration (llm, email, whatsapp, instagram, discovery, telegram).',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['llm', 'email', 'whatsapp', 'instagram', 'discovery', 'telegram'],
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
    handler: async (args, { control }) =>
      okResult(
        await control.request(`/integrations/${enc(reqStr(args, 'kind', 30))}/test`, {
          method: 'POST',
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  {
    name: 'crm_get_settings',
    title: 'Get all CRM workspace settings',
    description:
      'Use this to inspect all CRM settings, including effective guardrails (daily send limits, quiet hours, timezone, cost caps), sales pitch, staff roster, and model routing.',
    scope: 'crm:read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (_args, { control }) => okResult(await control.request('/settings')),
  },

  {
    name: 'crm_update_setting',
    title: 'Update a CRM workspace setting',
    description:
      'ADMIN ACTION: Update a CRM setting key such as guardrails, pitch, or staff. Always call crm_get_settings first so you preserve existing fields when writing an object setting.',
    scope: 'crm:admin',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Setting key (e.g. guardrails, pitch, staff).' },
        value: { description: 'New setting value.' },
        idempotencyKey: { type: 'string' },
      },
      required: ['key', 'value'],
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
        await control.request(`/settings/${enc(reqStr(args, 'key', 80))}`, {
          method: 'PUT',
          body: { value: args.value },
          idempotencyKey: optIdem(args),
        }),
      ),
  },

  // ── Incidents ────────────────────────────────────────────────────────────
  {
    name: 'crm_list_incidents',
    title: 'List platform status and fleet incidents',
    description:
      'Use this to view active (or all historical) platform status incidents and storefront fleet incidents.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        includeResolvedFleet: {
          type: 'boolean',
          description: 'Include resolved fleet incidents (default false).',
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
      const [status, fleet] = await Promise.all([
        control.request<{ incidents: unknown[] }>('/incidents'),
        control.request<{ incidents: unknown[] }>('/fleet/incidents', {
          query: { all: optBool(args, 'includeResolvedFleet') ? '1' : undefined },
        }),
      ]);
      return okResult({
        statusIncidents: status.incidents,
        fleetIncidents: fleet.incidents,
      });
    },
  },

  {
    name: 'crm_manage_incident',
    title: 'Create, update, acknowledge, or resolve an incident',
    description:
      'Use this to open or update/resolve a public status incident (kind=status) or acknowledge/resolve a storefront fleet incident (kind=fleet).',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['status', 'fleet'] },
        action: { type: 'string', enum: ['create', 'update'] },
        incidentId: { type: 'string', description: 'Required for action=update.' },
        title: { type: 'string', description: 'Required for kind=status, action=create.' },
        body: { type: ['string', 'null'] },
        severity: { type: 'string', enum: ['degraded', 'outage', 'maintenance'] },
        ack: { type: 'boolean', description: 'For kind=fleet, action=update.' },
        resolved: { type: 'boolean' },
        idempotencyKey: { type: 'string' },
      },
      required: ['kind', 'action'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const kind = reqStr(args, 'kind', 20);
      const action = reqStr(args, 'action', 20);
      const idem = optIdem(args);
      if (kind === 'status' && action === 'create') {
        return okResult(
          await control.request('/incidents', {
            method: 'POST',
            body: pickDefined({
              title: reqStr(args, 'title', 120),
              body: args.body === null ? null : optStr(args, 'body', 1000),
              severity: optStr(args, 'severity', 30),
            }),
            idempotencyKey: idem,
          }),
        );
      }
      const id = reqStr(args, 'incidentId', 64);
      if (kind === 'status' && action === 'update') {
        return okResult(
          await control.request(`/incidents/${enc(id)}`, {
            method: 'PATCH',
            body: pickDefined({
              title: optStr(args, 'title', 120),
              body: args.body === null ? null : optStr(args, 'body', 1000),
              severity: optStr(args, 'severity', 30),
              resolved: optBool(args, 'resolved'),
            }),
            idempotencyKey: idem,
          }),
        );
      }
      if (kind === 'fleet' && action === 'update') {
        return okResult(
          await control.request(`/fleet/incidents/${enc(id)}`, {
            method: 'PATCH',
            body: pickDefined({
              ack: optBool(args, 'ack'),
              resolved: optBool(args, 'resolved'),
            }),
            idempotencyKey: idem,
          }),
        );
      }
      throw new McpToolError('BAD_REQUEST', 'unsupported kind/action combination');
    },
  },

  // ── Analytics & AI Observability ─────────────────────────────────────────
  {
    name: 'crm_get_analytics',
    title: 'Get web, signup funnel, and storefront traffic analytics',
    description:
      'Use this to inspect privacy-first web traffic (marketing site or merchant admin), signup funnel conversion, and storefront traffic reports.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        days: {
          type: 'integer',
          enum: [7, 14, 30, 90],
          description: 'Lookback period in days (default 30).',
        },
        property: {
          type: 'string',
          enum: ['site', 'admin'],
          description: 'Web property (default site).',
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
      const days = optNum(args, 'days') ?? 30;
      const property = optStr(args, 'property', 20) ?? 'site';
      const [web, signup, storefronts] = await Promise.all([
        control.request('/analytics/web', { query: { property, days } }),
        control.request('/analytics/signup', { query: { days } }),
        control.request('/analytics/storefronts', { query: { days } }),
      ]);
      return okResult({ days, property, web, signup, storefronts });
    },
  },

  {
    name: 'crm_get_ai_observability',
    title: 'Get AI models, voice, token spend, and Agent Runtime v3 actors',
    description:
      'Use this to inspect configured LLM & voice models, AI cost/usage over 7 or 30 days, and Agent Runtime v3 versions or live actors.',
    scope: 'crm:read',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', enum: [7, 30], description: 'AI usage window (default 7).' },
        actorId: {
          type: 'string',
          description: 'Optional Agent Runtime v3 actor UUID to inspect in detail.',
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
      const actorId = optStr(args, 'actorId', 64);
      if (actorId) {
        return okResult(await control.request(`/agent-runtime/actors/${enc(actorId)}`));
      }
      const days = optNum(args, 'days') === 30 ? 30 : 7;
      const [models, voice, usage, versions, actors] = await Promise.all([
        control.request('/ai/models'),
        control.request('/ai/voice'),
        control.request('/ai/usage', { query: { days } }),
        control.request('/agent-runtime/versions'),
        control.request('/agent-runtime/actors'),
      ]);
      return okResult({
        days,
        models,
        voice,
        usage,
        runtimeVersions: versions,
        runtimeActors: actors,
      });
    },
  },

  // ── Telegram Notifications ───────────────────────────────────────────────
  {
    name: 'crm_manage_telegram',
    title: 'Inspect or control staff Telegram notifications',
    description:
      'Use this to check Telegram bot status/mutes, send a test alert to staff, refresh bot commands, or mute/unmute an event category.',
    scope: 'crm:write',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'test', 'refresh-commands', 'mute'] },
        category: {
          type: 'string',
          description: 'Event category to mute/unmute (required for action=mute).',
        },
        minutes: {
          type: ['integer', 'null'],
          description: 'Mute duration in minutes, or null/0 to unmute (for action=mute).',
        },
        idempotencyKey: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    handler: async (args, { control }) => {
      const action = reqStr(args, 'action', 30);
      const idem = optIdem(args);
      if (action === 'status') return okResult(await control.request('/telegram'));
      if (action === 'test') {
        return okResult(
          await control.request('/telegram/test', { method: 'POST', idempotencyKey: idem }),
        );
      }
      if (action === 'refresh-commands') {
        return okResult(
          await control.request('/telegram/commands', { method: 'POST', idempotencyKey: idem }),
        );
      }
      if (action === 'mute') {
        const category = reqStr(args, 'category', 60);
        return okResult(
          await control.request(`/telegram/mutes/${enc(category)}`, {
            method: 'PUT',
            body: { minutes: args.minutes ?? null },
            idempotencyKey: idem,
          }),
        );
      }
      throw new McpToolError(
        'BAD_REQUEST',
        'action must be status, test, refresh-commands, or mute',
      );
    },
  },

  // ── MCP Access Tokens Management ─────────────────────────────────────────
  {
    name: 'crm_manage_mcp_tokens',
    title: 'List, create, or revoke CRM MCP tokens and OAuth sessions',
    description:
      'ADMIN ACTION: List active MCP Personal Access Tokens & OAuth connections, mint a new scoped Bearer token (e.g. for Meta Muse Secure Credentials Store), or revoke a compromised/unused token.',
    scope: 'crm:admin',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'revoke'] },
        tokenId: { type: 'string', description: 'Token UUID (required for action=revoke).' },
        label: {
          type: 'string',
          description: 'Human-readable token label (required for action=create, e.g. "Meta Muse").',
        },
        scopes: {
          type: 'array',
          items: { type: 'string', enum: ['crm:read', 'crm:write', 'crm:admin'] },
          description: 'Granted scopes for new token (default all three).',
        },
        expiresInDays: { type: 'integer', minimum: 1, maximum: 3650 },
        includeRevoked: { type: 'boolean', description: 'For action=list.' },
        idempotencyKey: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    handler: async (args, { control }) => {
      const action = reqStr(args, 'action', 20);
      const idem = optIdem(args);
      if (action === 'list') {
        return okResult(
          await control.request('/mcp/tokens', {
            query: { includeRevoked: optBool(args, 'includeRevoked') ? '1' : undefined },
          }),
        );
      }
      if (action === 'create') {
        return okResult(
          await control.request('/mcp/tokens', {
            method: 'POST',
            body: pickDefined({
              label: reqStr(args, 'label', 200),
              scopes: args.scopes,
              expiresInDays: optNum(args, 'expiresInDays'),
            }),
            idempotencyKey: idem,
          }),
        );
      }
      if (action === 'revoke') {
        return okResult(
          await control.request(`/mcp/tokens/${enc(reqStr(args, 'tokenId', 64))}`, {
            method: 'DELETE',
            idempotencyKey: idem,
          }),
        );
      }
      throw new McpToolError('BAD_REQUEST', 'action must be list, create, or revoke');
    },
  },
];
