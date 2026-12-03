import type { McpPromptDefinition, McpResourceDefinition } from './types.ts';

const CRM_GUIDE_MARKDOWN = `# Venduá CRM MCP — Operational Guide

## Pipeline Stages
Leads move through four stages:
1. \`lead\` — Newly discovered or added prospect.
2. \`contacted\` — Outreach sent or inbound conversation active.
3. \`invited\` — Demo store built or merchant onboarding invite sent.
4. \`live\` — Active Venduá merchant store.

## Safety & Messaging Rules
- Always inspect a lead (\`crm_get_lead_dossier\`) or thread (\`crm_get_thread\`) before contacting them.
- Prefer \`crm_draft_message\` over \`crm_send_message\` unless the operator explicitly asks to send immediately.
- \`crm_send_message\` and \`crm_approve_message\` dispatch real external messages (WhatsApp, Instagram, Email).
- \`crm_delete_lead\` and \`crm_reset_or_delete_store\` are permanent and require \`crm:admin\` scope.

## Demo Store Creation Workflow
1. Inspect lead with \`crm_get_lead_dossier\` to get their business name, segment, and existing menu/catalog link.
2. Check available plans with \`crm_list_billing(includePlans: true)\` and check subdomain availability with \`crm_check_store_slug\`.
3. Create the demo store with \`crm_create_demo_store(slug, storeName, planId, leadId)\`.
4. If the lead has an existing catalog (iFood, Goomer, Cardápio Web, Anota AI, website, or PDF), import it with \`crm_start_catalog_import\`, poll \`crm_get_catalog_import\` until \`status === "ready"\`, and publish it with \`crm_apply_catalog_import\`.
5. Generate an admin sign-in link with \`crm_create_demo_login_link(provisioningId)\` to review or customize the store.
6. When the lead closes, transfer ownership to their real WhatsApp with \`crm_transfer_demo_store\`.

## Controlling the CRM AI Agent
- Use \`crm_get_agent_status\` to see autonomy level (\`off | copilot | supervised | autopilot\`), enabled jobs, guardrails, routines, runs, wakeups, and active campaigns.
- Use \`crm_update_agent_config\` to change autonomy, toggle jobs, edit instructions, or adjust schedules/voice.
- Use \`crm_trigger_agent\` to run \`triage\`, \`reply\`, \`outreach\`, \`discovery\`, or \`strategist\` on demand.
- Use \`crm_start_campaign\` and \`crm_control_campaign\` to run and steer autonomous goal-driven sales campaigns.
`;

export const crmResources: McpResourceDefinition[] = [
  {
    uri: 'crm://guide',
    name: 'Venduá CRM Operational Playbook',
    description:
      'Essential rules for operating the Venduá CRM: pipeline stages, messaging safety, demo store creation + catalog import workflow, and CRM AI agent control.',
    mimeType: 'text/markdown',
    scope: 'crm:read',
    read: async () => CRM_GUIDE_MARKDOWN,
  },
  {
    uri: 'crm://overview',
    name: 'Live CRM Pipeline Overview',
    description:
      'Live JSON snapshot of funnel stats, revenue forecast, pending draft approvals, open tasks, upcoming meetings, and AI agent config.',
    mimeType: 'application/json',
    scope: 'crm:read',
    read: async ({ control }) => {
      const [stats, approvals, tasks, meetings, agentConfig, campaigns] = await Promise.all([
        control.request('/stats'),
        control.request<{ drafts: unknown[] }>('/approvals'),
        control.request<{ tasks: unknown[] }>('/tasks', { query: { done: 'false' } }),
        control.request<{ meetings: unknown[] }>('/meetings', { query: { scope: 'upcoming' } }),
        control.request('/agent/config'),
        control.request('/agent/campaigns', { query: { status: 'open', limit: 10 } }),
      ]);
      return JSON.stringify(
        {
          asOf: new Date().toISOString(),
          stats,
          pendingApprovalsCount: approvals.drafts.length,
          openTasksCount: tasks.tasks.length,
          upcomingMeetingsCount: meetings.meetings.length,
          agentConfig,
          campaigns,
        },
        null,
        2,
      );
    },
  },
  {
    uri: 'crm://agent/status',
    name: 'Live CRM AI Agent Status',
    description:
      'Live JSON snapshot of the CRM AI agent config, guardrails, pitch, scheduler routines, recent runs, pending wakeups, and active campaigns.',
    mimeType: 'application/json',
    scope: 'crm:read',
    read: async ({ control }) => {
      const [config, settings, routines, runs, wakeups, campaigns] = await Promise.all([
        control.request('/agent/config'),
        control.request<{ settings: { key: string; value: unknown }[] }>('/settings'),
        control.request('/agent/routines'),
        control.request('/agent/runs', { query: { limit: 15 } }),
        control.request('/agent/wakeups', { query: { status: 'pending', limit: 25 } }),
        control.request('/agent/campaigns', { query: { status: 'open', limit: 10 } }),
      ]);
      const map = Object.fromEntries(settings.settings.map((s) => [s.key, s.value]));
      return JSON.stringify(
        {
          asOf: new Date().toISOString(),
          config,
          guardrails: map.guardrails ?? null,
          pitch: map.pitch ?? null,
          routines,
          runs,
          wakeups,
          campaigns,
        },
        null,
        2,
      );
    },
  },
  {
    uri: 'crm://channels/health',
    name: 'Live CRM Channels Health',
    description: 'Live JSON health status of WhatsApp, Instagram, Email, and Telegram channels.',
    mimeType: 'application/json',
    scope: 'crm:read',
    read: async ({ control }) => {
      const [channels, wa, ig, telegram] = await Promise.all([
        control.request('/channels/health'),
        control.request('/wa/qr').catch(() => null),
        control.request('/ig/status').catch(() => null),
        control.request('/telegram').catch(() => null),
      ]);
      return JSON.stringify(
        { asOf: new Date().toISOString(), channels, whatsapp: wa, instagram: ig, telegram },
        null,
        2,
      );
    },
  },
];

export const crmPrompts: McpPromptDefinition[] = [
  {
    name: 'daily_pipeline_briefing',
    title: 'Daily CRM Pipeline Briefing',
    description:
      'Produces a concise executive morning briefing covering pipeline forecast, hot leads, pending approvals, overdue tasks, today’s meetings, AI agent performance, and channel health.',
    render: () => [
      {
        role: 'user',
        content: {
          type: 'text',
          text:
            'Run a read-only daily CRM briefing using crm_get_pipeline_overview and crm_get_agent_metrics(days: 7). ' +
            'Summarize: (1) funnel counts and weighted revenue forecast, (2) pending AI draft approvals that need review, ' +
            '(3) overdue tasks and upcoming meetings, (4) active campaigns and 7-day AI spend/results, and (5) any channel health issues. ' +
            'Do not modify any records or send any messages.',
        },
      },
    ],
  },
  {
    name: 'create_lead_demo_store',
    title: 'Create Demo Store & Import Catalog for a Lead',
    description:
      'Step-by-step workflow to build a personalized Venduá demo store for a lead, import their existing menu/catalog, and generate a demo admin link.',
    arguments: [
      { name: 'leadId', description: 'UUID of the target lead.', required: true },
      {
        name: 'catalogUrl',
        description:
          'Optional URL of the lead’s existing menu/catalog (iFood, Goomer, website, PDF).',
        required: false,
      },
    ],
    render: (args) => [
      {
        role: 'user',
        content: {
          type: 'text',
          text:
            `Prepare a personalized Venduá demo store for lead ${args.leadId ?? '<leadId>'}. ` +
            '1) Call crm_get_lead_dossier to inspect the lead’s business name, segment, website, and existing provisionings. ' +
            '2) Call crm_list_billing(includePlans: true) to verify valid plan IDs and crm_check_store_slug to verify a clean subdomain slug. ' +
            '3) Call crm_create_demo_store(slug, storeName, planId, leadId) to create the demo store. ' +
            (args.catalogUrl
              ? `4) Import the catalog from ${args.catalogUrl} via crm_start_catalog_import, check progress with crm_get_catalog_import, and apply once ready. `
              : '4) If the lead has a menu/catalog URL in their dossier, ask before importing or start crm_start_catalog_import. ') +
            '5) Generate a demo admin login link with crm_create_demo_login_link and summarize the live demo store URL and next step. Do not message the lead without confirmation.',
        },
      },
    ],
  },
  {
    name: 'triage_inbox_and_approvals',
    title: 'Triage Inbox & Pending Draft Approvals',
    description:
      'Reviews pending AI-drafted messages and recent inbox threads, cross-referencing each lead’s dossier before recommending approvals, edits, or rejections.',
    render: () => [
      {
        role: 'user',
        content: {
          type: 'text',
          text:
            'Call crm_list_approvals and crm_list_threads. For each pending draft, inspect the thread with crm_get_thread ' +
            'and the lead with crm_get_lead_dossier. Present a concise review table with lead name, channel, draft text, ' +
            'and your recommendation (approve, edit, or reject). Wait for my explicit confirmation before calling crm_approve_message or crm_send_message.',
        },
      },
    ],
  },
  {
    name: 'audit_crm_agent',
    title: 'Audit CRM AI Agent Health & Autonomy',
    description:
      'Audits the CRM AI agent’s autonomy settings, guardrails, discovery briefs, active campaigns, recent runs, errors, and spend.',
    render: () => [
      {
        role: 'user',
        content: {
          type: 'text',
          text:
            'Perform a read-only audit of the CRM AI agent using crm_get_agent_status, crm_get_agent_metrics(days: 30), and crm_get_ai_observability(days: 7). ' +
            'Highlight: autonomy level & enabled jobs, active campaigns and budget utilization, recent failed/blocked runs, pending wakeups, and specific recommendations to improve conversion or reduce waste.',
        },
      },
    ],
  },
  {
    name: 'lead_full_review',
    title: 'Full 360° Lead Dossier Review',
    description:
      'Deep analysis of a lead’s complete CRM history, messages, AI autonomy status, and recommended next action.',
    arguments: [{ name: 'leadId', description: 'UUID of the lead to review.', required: true }],
    render: (args) => [
      {
        role: 'user',
        content: {
          type: 'text',
          text:
            `Call crm_get_lead_dossier(leadId: "${args.leadId ?? '<leadId>'}") and read the most recent thread(s) with crm_get_thread. ` +
            'Summarize: who the lead is, current stage & scores, negotiation plan progress, whether the AI agent is active or blocked (and why), ' +
            'any demo stores/meetings/tasks, and the single best next action to advance them.',
        },
      },
    ],
  },
];
