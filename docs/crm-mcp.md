# Venduá CRM MCP Server

Remote **Model Context Protocol (MCP)** server embedded in Venduá Core and exposed on the staff CRM host (`https://<VENDUA_CRM_HOST>/mcp`).

Designed specifically for cloud personal AI agents — **Meta Muse** and **OpenAI dots (ChatGPT)** — as well as Claude, Codex, Cursor, and MCP Inspector.

---

## Architecture & Protocol Support

| Capability                  | Details                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Endpoint**                | `https://<VENDUA_CRM_HOST>/mcp` (proxied by `apps/control/nginx.conf` → `core:8787`)                                                                                                                                                                                                                                                                                      |
| **Transport**               | Stateless **Streamable HTTP** (`POST /mcp`, JSON responses + `Accept: text/event-stream` SSE framing)                                                                                                                                                                                                                                                                     |
| **MCP Versions**            | `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`                                                                                                                                                                                                                                                                                                                    |
| **Auth — OAuth 2.1**        | Full OAuth 2.1 + PKCE (`S256`) + **Dynamic Client Registration** (`POST /oauth/register`) + **Client ID Metadata Documents (CIMD)** + Refresh Token Rotation + Revocation (`POST /oauth/revoke`) + RFC 9728 (`/.well-known/oauth-protected-resource`) + RFC 8414 (`/.well-known/oauth-authorization-server`) + RFC 9207 (`iss` parameter) + RFC 8707 (`resource` binding) |
| **Auth — Bearer / API Key** | Revocable DB-backed Personal Access Tokens (`vmcp_pat_...` via `/control/v1/mcp/tokens`) and optional static `CONTROL_MCP_TOKEN` env var (`Authorization: Bearer <token>` or `X-API-Key: <token>`)                                                                                                                                                                        |
| **Scopes**                  | `crm:read`, `crm:write`, `crm:admin` (selectable on the OAuth consent page or when minting PATs)                                                                                                                                                                                                                                                                          |
| **Safety Metadata**         | Every tool declares MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) so Muse's 3-tier permissions and OpenAI dots' Custom Rules / auto-review distinguish reads, drafts, live sends, and destructive admin actions                                                                                                                |
| **OpenAI Profile Tool**     | `crm_get_profile` (`_meta["openai/profile"]: true`) returns a stable opaque profile ID across token refresh and reconnection                                                                                                                                                                                                                                              |

---

## Connecting to Meta Muse

Meta Muse runs in a cloud VM and connects to remote Streamable HTTP MCP servers via **Custom Connectors** (initiated in chat or under **Settings → Connectors → Add custom connector**).

### Option A — Bearer Token (fastest, zero-friction path for Muse)

1. Mint a scoped Personal Access Token from the CRM API (or set `CONTROL_MCP_TOKEN` in your `.env`):

```bash
curl -X POST "https://<VENDUA_CRM_HOST>/control/v1/mcp/tokens" \
  -H "X-Vendua-Control: $CONTROL_SECRET" \
  -H "Idempotency-Key: muse-token-1" \
  -H "Content-Type: application/json" \
  -d '{"label": "Meta Muse", "scopes": ["crm:read", "crm:write", "crm:admin"]}'
```

2. In a new Meta Muse conversation, paste:

> Build a custom connector named "Venduá CRM" for a remote MCP server.
>
> - Transport: Streamable HTTP
> - URL: `https://<VENDUA_CRM_HOST>/mcp`
> - Authentication: Bearer token (`Authorization: Bearer <token>`) — ask me for the token through the secure credential prompt, never in this chat.
>
> Connect, list the tools you find, run a read-only check with `crm_get_pipeline_overview`, and save the connector as a reusable skill called "Venduá CRM". Do not modify any records or send messages yet.

3. Enter the `vmcp_pat_...` token **only** in Muse's Secure Credentials Store prompt (never in chat).

### Option B — OAuth 2.1 Sign-In (works directly in Meta Muse mobile & web)

1. In a Meta Muse chat, type: `https://<VENDUA_CRM_HOST>/mcp - create a custom connector`.
2. When Muse opens **Secure credentials store / Armazenamento seguro de credenciais → Add custom connector**:
   - Keep `<VENDUA_CRM_HOST>` as the server.
   - Enter **`meta-muse`** in **Client ID / ID do cliente** (no client secret needed — PKCE `S256` is used).
   - Tap **Add / Adicionar**.
3. On the Venduá OAuth consent page, sign in with your CRM staff key (`CONTROL_SECRET`), choose the scopes (`crm:read`, `crm:write`, `crm:admin`), and approve.

### Recommended Muse Permission Tiers

- **Always allow**: all read-only tools (`crm_get_pipeline_overview`, `crm_list_leads`, `crm_get_lead_dossier`, `crm_list_threads`, `crm_get_agent_status`, etc.).
- **Ask on first use**: reversible writes (`crm_create_lead`, `crm_update_lead`, `crm_draft_message`, `crm_create_task`, `crm_create_demo_store`, `crm_start_catalog_import`).
- **Ask every time (sensitive)**: `crm_send_message`, `crm_approve_message`, `crm_transfer_demo_store`, `crm_bulk_update_leads`, `crm_delete_lead`, `crm_manage_store_billing`, `crm_reset_or_delete_store`.

---

## Connecting to OpenAI dots (ChatGPT Plugins)

OpenAI dots use custom MCP servers registered as ChatGPT Plugins over **Streamable HTTP** with **OAuth 2.1 + PKCE**.

1. In ChatGPT on desktop/web, open **Plugins** → **+** → **Add custom MCP server**.
2. Fill in:
   - **Name**: `Venduá CRM`
   - **Server URL**: `https://<VENDUA_CRM_HOST>/mcp`
   - **Authentication**: **OAuth** (ChatGPT automatically discovers `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`, supports both **CIMD** and **DCR**, and receives RFC 9207 `iss` so it uses its stable callback URI).
3. Select **Create as a plugin**, install it, and click **Connect**.
4. On the Venduá OAuth consent screen, choose the scopes you want your dot to have (for a read-only chief-of-staff, leave only `crm:read` checked; for full operations, keep `crm:read` + `crm:write` + `crm:admin`), authenticate with your CRM staff key (or existing CRM browser session), and click **Autorizar acesso**.
5. Test with a read-only message to your dot:

> Using the Venduá CRM plugin, call `crm_get_profile` and `crm_get_pipeline_overview`. Summarize our pipeline stages, pending draft approvals, and active campaigns. Do not modify anything or send messages.

### Recommended OpenAI dots Custom Rules (**Settings → Personalization → Custom rules**)

| CRM Action                                                                                                           | Recommended Rule                |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Reading pipeline, leads, dossiers, threads, metrics (`readOnlyHint: true`)                                           | **Take action without asking**  |
| Drafting messages (`crm_draft_message`), creating tasks/notes, creating demo stores (`crm_create_demo_store`)        | **Take action when you say so** |
| Sending live messages (`crm_send_message`, `crm_approve_message`), launching campaigns, transferring demo stores     | **Ask before taking action**    |
| Deleting leads/stores (`crm_delete_lead`, `crm_reset_or_delete_store`), billing changes (`crm_manage_store_billing`) | **Hand off to you**             |

> **Note:** OpenAI's help docs note that write tools on custom MCP servers may require ChatGPT Business/Enterprise plans (Pro plans can be restricted to read-only custom MCP access).

---

## Tool Catalog (96 Tools)

### 1. Identity & Pipeline Overview (4)

- `crm_get_profile` — Authenticated operator profile & scopes (`openai/profile`)
- `crm_get_pipeline_overview` — Full pipeline snapshot in one call (funnel stats, forecast, leads grouped by stage, pending approvals, open/overdue tasks, upcoming meetings, active campaigns, agent config, channel health)
- `crm_get_stats` — Detailed funnel metrics and revenue forecast
- `crm_snapshot_pipeline` — Capture/refresh today's pipeline snapshot

### 2. Leads, 360° Dossiers, Activities, Facts, Cleanup & Saved Views (19)

- `crm_list_leads`, `crm_get_lead_dossier`, `crm_create_lead`, `crm_update_lead`, `crm_bulk_update_leads`, `crm_delete_lead`, `crm_unsubscribe_lead`
- `crm_list_lead_activities`, `crm_add_lead_activity`
- `crm_list_lead_facts`, `crm_upsert_lead_fact`, `crm_delete_lead_fact`
- `crm_find_duplicate_leads`, `crm_export_leads_csv`, `crm_import_leads_csv`
- `crm_review_leads_cleanup`, `crm_archive_reviewed_leads`
- `crm_list_saved_views`, `crm_manage_saved_view`

### 3. Tasks & Follow-ups (4)

- `crm_list_tasks`, `crm_create_task`, `crm_update_task`, `crm_delete_task`

### 4. Inbox, Threads, Messages & Approval Queue (9)

- `crm_list_threads`, `crm_get_thread`, `crm_ensure_lead_thread`, `crm_set_thread_agent`
- `crm_draft_message` (safe non-sending draft), `crm_send_message` (live immediate send)
- `crm_list_approvals`, `crm_approve_message`, `crm_reject_message`

### 5. Meetings & Scheduling (5)

- `crm_get_meetings_status`, `crm_list_meetings`, `crm_get_booking_link`, `crm_book_meeting`, `crm_update_meeting`

### 6. Controlling the CRM AI Agent (23)

- `crm_get_agent_status`, `crm_update_agent_config`, `crm_reset_agent_instructions`
- `crm_trigger_agent`, `crm_list_agent_runs`, `crm_get_agent_run`, `crm_cancel_agent_run`
- `crm_get_agent_metrics`, `crm_list_agent_routines`, `crm_list_agent_wakeups`, `crm_cancel_agent_wakeup`, `crm_explain_lead_autonomy`
- `crm_list_campaigns`, `crm_get_campaign`, `crm_start_campaign`, `crm_control_campaign` (pause / resume / stop / guide / budget)
- `crm_list_discovery_briefs`, `crm_create_discovery_brief`, `crm_update_discovery_brief`, `crm_delete_discovery_brief`
- `crm_list_agent_memory`, `crm_manage_agent_memory`, `crm_list_segments`

### 7. Demo Store Creation, Provisioning & Catalog Imports (12)

- `crm_check_store_slug`, `crm_list_provisionings`, `crm_create_demo_store`, `crm_provision_store`
- `crm_create_demo_login_link`, `crm_transfer_demo_store`, `crm_retry_provisioning`
- `crm_list_catalog_imports`, `crm_start_catalog_import` (URL or base64 PDF), `crm_get_catalog_import`, `crm_apply_catalog_import`, `crm_discard_catalog_import`

### 8. Customers, Fleet, Storefronts & Site Builder (9)

- `crm_list_customers`, `crm_get_customer`, `crm_get_fleet_status`, `crm_list_storefronts`, `crm_manage_storefront` (probe / update / promote / rollback)
- `crm_manage_merchant_users`, `crm_list_site_tasks`, `crm_manage_site_task` (approve / retry / human / cancel)

### 9. Billing, Plans, Partners, Coupons & Store Lifecycle (7)

- `crm_list_billing`, `crm_manage_store_billing`, `crm_list_partners`, `crm_manage_partner`, `crm_list_signup_coupons`, `crm_manage_signup_coupon`, `crm_reset_or_delete_store`

### 10. Channels, Integrations, Settings, Incidents, Analytics, AI & MCP Tokens (11)

- `crm_get_channels_health`, `crm_list_integrations`, `crm_test_integration`
- `crm_get_settings`, `crm_update_setting`
- `crm_list_incidents`, `crm_manage_incident`
- `crm_get_analytics`, `crm_get_ai_observability`, `crm_manage_telegram`, `crm_manage_mcp_tokens`

---

## Resources & Prompts

- **Resources**: `crm://guide`, `crm://overview`, `crm://agent/status`, `crm://channels/health`
- **Prompts**: `daily_pipeline_briefing`, `create_lead_demo_store`, `triage_inbox_and_approvals`, `audit_crm_agent`, `lead_full_review`
