import { afterAll, describe, expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { createApp } from '../src/app.ts';
import { ALL_CRM_MCP_TOOLS } from '../src/mcp/index.ts';

const CONTROL_SECRET = 'test-control-secret-12345';
const STATIC_MCP_TOKEN = 'vmcp_env_test_token_1234567890abcdef';
const SESSION_SECRET = 'test-session-secret-12345';

const offlineApp = createApp({
  sql: postgres('postgres://localhost:1/vendua'),
  sessionSecret: SESSION_SECRET,
  controlSecret: CONTROL_SECRET,
  mcpToken: STATIC_MCP_TOKEN,
  crmHost: 'crm.vendua.test',
});

function pkcePair() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function mcpCall(
  app: ReturnType<typeof createApp>,
  token: string | null,
  body: unknown,
  extraHeaders: Record<string, string> = {},
) {
  return app.request('http://crm.vendua.test/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
}

describe('CRM MCP protocol, discovery & catalog contracts (offline)', () => {
  test('catalog has unique tool names, valid annotations, and stays under 128 tools', () => {
    const names = ALL_CRM_MCP_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBeGreaterThanOrEqual(80);
    expect(names.length).toBeLessThanOrEqual(128);

    for (const t of ALL_CRM_MCP_TOOLS) {
      expect(t.name).toMatch(/^crm_[a-z0-9_]+$/);
      expect(t.description.length).toBeGreaterThan(15);
      expect(t.inputSchema.type).toBe('object');
      expect(typeof t.annotations.readOnlyHint).toBe('boolean');
      expect(typeof t.annotations.destructiveHint).toBe('boolean');
      expect(typeof t.annotations.idempotentHint).toBe('boolean');
      expect(typeof t.annotations.openWorldHint).toBe('boolean');
    }

    const profileTool = ALL_CRM_MCP_TOOLS.find((t) => t.name === 'crm_get_profile');
    expect(profileTool).toBeDefined();
    expect(profileTool!._meta?.['openai/profile']).toBe(true);
    expect(profileTool!.annotations.readOnlyHint).toBe(true);
    expect(profileTool!.outputSchema).toBeDefined();

    // Draft and live send are distinct so Meta Muse / OpenAI dots Custom Rules can separate them
    const draft = ALL_CRM_MCP_TOOLS.find((t) => t.name === 'crm_draft_message')!;
    const send = ALL_CRM_MCP_TOOLS.find((t) => t.name === 'crm_send_message')!;
    expect(draft.annotations.destructiveHint).toBe(false);
    expect(draft.annotations.openWorldHint).toBe(false);
    expect(send.annotations.destructiveHint).toBe(true);
    expect(send.annotations.openWorldHint).toBe(true);
  });

  test('RFC 9728 protected resource & RFC 8414 authorization server metadata advertise OAuth 2.1 + PKCE + CIMD + DCR', async () => {
    for (const path of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
    ]) {
      const res = await offlineApp.request(`http://crm.vendua.test${path}`);
      expect(res.status).toBe(200);
      const doc = (await res.json()) as Record<string, unknown>;
      expect(doc.resource).toBe('https://crm.vendua.test/mcp');
      expect(doc.authorization_servers).toEqual(['https://crm.vendua.test']);
      expect(doc.scopes_supported).toEqual(['crm:read', 'crm:write', 'crm:admin']);
    }

    for (const path of [
      '/.well-known/oauth-authorization-server',
      '/.well-known/openid-configuration',
    ]) {
      const res = await offlineApp.request(`http://crm.vendua.test${path}`);
      expect(res.status).toBe(200);
      const doc = (await res.json()) as Record<string, unknown>;
      expect(doc.issuer).toBe('https://crm.vendua.test');
      expect(doc.authorization_endpoint).toBe('https://crm.vendua.test/oauth/authorize');
      expect(doc.token_endpoint).toBe('https://crm.vendua.test/oauth/token');
      expect(doc.registration_endpoint).toBe('https://crm.vendua.test/oauth/register');
      expect(doc.code_challenge_methods_supported).toEqual(['S256']);
      expect(doc.client_id_metadata_document_supported).toBe(true);
      expect(doc.authorization_response_iss_parameter_supported).toBe(true);
    }

    const card = await offlineApp.request(
      'http://crm.vendua.test/.well-known/mcp/server-card.json',
    );
    expect(card.status).toBe(200);
    const cardJson = (await card.json()) as { transport: { endpoint: string } };
    expect(cardJson.transport.endpoint).toBe('https://crm.vendua.test/mcp');
  });

  test('unauthenticated /mcp returns 401 with RFC 9728 WWW-Authenticate header', async () => {
    for (const method of ['POST', 'GET'] as const) {
      const res = await offlineApp.request('http://crm.vendua.test/mcp', {
        method,
        headers: method === 'POST' ? { 'content-type': 'application/json' } : {},
        ...(method === 'POST'
          ? { body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }) }
          : {}),
      });
      expect(res.status).toBe(401);
      const www = res.headers.get('www-authenticate') ?? '';
      expect(www).toContain('Bearer ');
      expect(www).toContain(
        'resource_metadata="https://crm.vendua.test/.well-known/oauth-protected-resource"',
      );
    }
  });

  test('static CONTROL_MCP_TOKEN supports Streamable HTTP initialize, ping, notifications, SSE framing, tools/list, and crm_get_profile', async () => {
    const init = await mcpCall(offlineApp, STATIC_MCP_TOKEN, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'muse', version: '1' },
      },
    });
    expect(init.status).toBe(200);
    expect(init.headers.get('mcp-protocol-version')).toBe('2025-11-25');
    const initJson = (await init.json()) as {
      result: { protocolVersion: string; serverInfo: { name: string }; instructions: string };
    };
    expect(initJson.result.protocolVersion).toBe('2025-11-25');
    expect(initJson.result.serverInfo.name).toBe('vendua-crm');
    expect(initJson.result.instructions.length).toBeGreaterThan(50);

    // Notification returns 202 with empty body
    const notif = await mcpCall(offlineApp, STATIC_MCP_TOKEN, {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    expect(notif.status).toBe(202);

    // X-API-Key header works identically (Meta Muse convenience)
    const ping = await offlineApp.request('http://crm.vendua.test/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': STATIC_MCP_TOKEN },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    });
    expect(ping.status).toBe(200);

    // Accept: text/event-stream only wraps JSON-RPC in SSE frame
    const sse = await mcpCall(
      offlineApp,
      STATIC_MCP_TOKEN,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'crm_get_profile', arguments: {} },
      },
      { accept: 'text/event-stream' },
    );
    expect(sse.status).toBe(200);
    expect(sse.headers.get('content-type')).toContain('text/event-stream');
    const sseBody = await sse.text();
    expect(sseBody).toContain('event: message\ndata: ');
    const parsed = JSON.parse(sseBody.replace(/^event: message\ndata: /, '').trim()) as {
      result: { structuredContent: { id: string; name: string } };
    };
    expect(parsed.result.structuredContent.id).toMatch(/^prf_/);
    expect(parsed.result.structuredContent.name).toBe('Venduá CRM Staff');

    // Prompts & guide resource work without touching DB
    const promptsRes = await mcpCall(offlineApp, STATIC_MCP_TOKEN, {
      jsonrpc: '2.0',
      id: 4,
      method: 'prompts/list',
    });
    const promptsJson = (await promptsRes.json()) as { result: { prompts: { name: string }[] } };
    expect(promptsJson.result.prompts.map((p) => p.name)).toContain('create_lead_demo_store');

    const guideRes = await mcpCall(offlineApp, STATIC_MCP_TOKEN, {
      jsonrpc: '2.0',
      id: 5,
      method: 'resources/read',
      params: { uri: 'crm://guide' },
    });
    const guideJson = (await guideRes.json()) as { result: { contents: { text: string }[] } };
    expect(guideJson.result.contents[0]!.text).toContain('crm_create_demo_store');
  });

  test('CIMD rejects SSRF private hosts on /oauth/authorize', async () => {
    const { challenge } = pkcePair();
    for (const badClient of [
      'https://127.0.0.1/client.json',
      'https://169.254.169.254/latest/meta-data',
      'https://localhost/client.json',
    ]) {
      const url = new URL('http://crm.vendua.test/oauth/authorize');
      url.searchParams.set('client_id', badClient);
      url.searchParams.set('redirect_uri', 'https://chatgpt.com/connector_platform_oauth_redirect');
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('code_challenge', challenge);
      url.searchParams.set('code_challenge_method', 'S256');
      const res = await offlineApp.request(url.toString());
      expect(res.status).toBe(400);
    }
  });

  test('built-in meta-muse client authorizes Meta Muse callbacks and rejects unknown redirect URIs', async () => {
    const { challenge } = pkcePair();
    for (const cb of [
      'https://muse.ai/api/hatch/oauth/callback',
      'https://agent.meta.ai/api/hatch/oauth/callback',
      'https://platform.muse.ai/oauth/credential-test/callback',
    ]) {
      const url = new URL('http://crm.vendua.test/oauth/authorize');
      url.searchParams.set('client_id', 'meta-muse');
      url.searchParams.set('redirect_uri', cb);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('code_challenge', challenge);
      url.searchParams.set('code_challenge_method', 'S256');
      const res = await offlineApp.request(url.toString());
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('Autorizar Meta Muse');
    }

    const bad = new URL('http://crm.vendua.test/oauth/authorize');
    bad.searchParams.set('client_id', 'meta-muse');
    bad.searchParams.set('redirect_uri', 'https://evil.example/callback');
    bad.searchParams.set('response_type', 'code');
    bad.searchParams.set('code_challenge', challenge);
    bad.searchParams.set('code_challenge_method', 'S256');
    expect((await offlineApp.request(bad.toString())).status).toBe(400);
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)('CRM MCP end-to-end (db)', () => {
  const sql = postgres(process.env.TEST_DATABASE_URL!, { onnotice: () => {} });
  const cimdFetch: typeof fetch = (async (input: string | URL | Request) => {
    const u =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (u === 'https://chatgpt.com/oauth/client.json') {
      return Response.json({
        client_id: 'https://chatgpt.com/oauth/client.json',
        client_name: 'ChatGPT Dots',
        redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
        token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
        token_endpoint_auth_method: 'private_key_jwt',
      });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  const app = createApp({
    sql,
    sessionSecret: SESSION_SECRET,
    controlSecret: CONTROL_SECRET,
    mcpToken: STATIC_MCP_TOKEN,
    crmHost: 'crm.vendua.test',
    cimdFetch,
  });

  afterAll(() => sql.end());

  async function callTool<T = Record<string, unknown>>(
    token: string,
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<{ isError: boolean; data: T }> {
    const res = await mcpCall(app, token, {
      jsonrpc: '2.0',
      id: crypto.randomUUID(),
      method: 'tools/call',
      params: { name, arguments: args },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      result?: { isError?: boolean; structuredContent?: T; content?: { text: string }[] };
      error?: { message: string };
    };
    if (json.error) throw new Error(`RPC error: ${json.error.message}`);
    const r = json.result!;
    const data =
      r.structuredContent ??
      (r.content?.[0]?.text ? (JSON.parse(r.content[0].text) as T) : ({} as T));
    return { isError: Boolean(r.isError), data };
  }

  test('full OAuth 2.1 + DCR + PKCE S256 + RFC 9207 iss + refresh rotation + revocation flow', async () => {
    // 1. Dynamic Client Registration
    const reg = await app.request('http://crm.vendua.test/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Meta Muse Test',
        redirect_uris: ['https://muse.meta.test/oauth/callback'],
        token_endpoint_auth_method: 'none',
      }),
    });
    expect(reg.status).toBe(201);
    const client = (await reg.json()) as { client_id: string };
    expect(client.client_id).toMatch(/^vmcp_cli_/);

    // 2. GET /oauth/authorize
    const { verifier, challenge } = pkcePair();
    const authUrl = new URL('http://crm.vendua.test/oauth/authorize');
    authUrl.searchParams.set('client_id', client.client_id);
    authUrl.searchParams.set('redirect_uri', 'https://muse.meta.test/oauth/callback');
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('state', 'xyz-state');
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('scope', 'crm:read crm:write');
    authUrl.searchParams.set('resource', 'https://crm.vendua.test/mcp');

    const consent = await app.request(authUrl.toString());
    expect(consent.status).toBe(200);
    const html = await consent.text();
    const txMatch = /name="tx" value="([^"]+)"/.exec(html);
    expect(txMatch?.[1]).toBeTruthy();
    const txToken = txMatch![1]!;

    // 3. Wrong staff key → 401
    const badForm = new URLSearchParams();
    badForm.set('tx', txToken);
    badForm.set('decision', 'approve');
    badForm.set('staff_key', 'wrong-key');
    badForm.append('scopes', 'crm:read');
    const badRes = await app.request('http://crm.vendua.test/oauth/authorize', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-forwarded-for': '10.9.0.1',
      },
      body: badForm.toString(),
    });
    expect(badRes.status).toBe(401);

    // 4. Deny decision → redirect with error=access_denied & iss (RFC 9207)
    const denyForm = new URLSearchParams();
    denyForm.set('tx', txToken);
    denyForm.set('decision', 'deny');
    const denyRes = await app.request('http://crm.vendua.test/oauth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: denyForm.toString(),
    });
    expect(denyRes.status).toBe(302);
    const denyLoc = new URL(denyRes.headers.get('location')!);
    expect(denyLoc.searchParams.get('error')).toBe('access_denied');
    expect(denyLoc.searchParams.get('state')).toBe('xyz-state');
    expect(denyLoc.searchParams.get('iss')).toBe('https://crm.vendua.test');

    // 5. Approve with valid staff key → redirect with code & iss
    const okForm = new URLSearchParams();
    okForm.set('tx', txToken);
    okForm.set('decision', 'approve');
    okForm.set('staff_key', CONTROL_SECRET);
    okForm.append('scopes', 'crm:read');
    okForm.append('scopes', 'crm:write');
    const okRes = await app.request('http://crm.vendua.test/oauth/authorize', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-forwarded-for': '10.9.0.2',
      },
      body: okForm.toString(),
    });
    expect(okRes.status).toBe(302);
    const okLoc = new URL(okRes.headers.get('location')!);
    const code = okLoc.searchParams.get('code')!;
    expect(code).toMatch(/^vmcp_code_/);
    expect(okLoc.searchParams.get('state')).toBe('xyz-state');
    expect(okLoc.searchParams.get('iss')).toBe('https://crm.vendua.test');

    // 6. Token exchange with valid PKCE verifier
    const tokenForm = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: client.client_id,
      redirect_uri: 'https://muse.meta.test/oauth/callback',
      resource: 'https://crm.vendua.test/mcp',
    });
    const tokenRes = await app.request('http://crm.vendua.test/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: tokenForm.toString(),
    });
    expect(tokenRes.status).toBe(200);
    const tokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token: string;
      scope: string;
    };
    expect(tokens.access_token).toMatch(/^vmcp_at_/);
    expect(tokens.refresh_token).toMatch(/^vmcp_rt_/);
    expect(tokens.scope).toBe('crm:read crm:write');

    // Replaying the same authorization code fails
    const replayRes = await app.request('http://crm.vendua.test/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: tokenForm.toString(),
    });
    expect(replayRes.status).toBe(400);

    // 7. Access token works on /mcp and preserves stable profile ID across refresh
    const p1 = await callTool<{ id: string }>(tokens.access_token, 'crm_get_profile');
    expect(p1.isError).toBe(false);
    expect(p1.data.id).toMatch(/^prf_/);

    // Admin-scoped tool is refused for crm:read+crm:write token
    const adminAttempt = await callTool<{ code: string }>(
      tokens.access_token,
      'crm_manage_mcp_tokens',
      {
        action: 'list',
      },
    );
    expect(adminAttempt.isError).toBe(true);
    expect(adminAttempt.data.code).toBe('INSUFFICIENT_SCOPE');

    // 8. Refresh token rotation
    const refRes = await app.request('http://crm.vendua.test/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: client.client_id,
      }).toString(),
    });
    expect(refRes.status).toBe(200);
    const rotated = (await refRes.json()) as { access_token: string; refresh_token: string };
    expect(rotated.access_token).not.toBe(tokens.access_token);

    const p2 = await callTool<{ id: string }>(rotated.access_token, 'crm_get_profile');
    expect(p2.data.id).toBe(p1.data.id); // Stable OpenAI profile ID!

    // 9. Revocation immediately invalidates the access token
    const rev = await app.request('http://crm.vendua.test/oauth/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: rotated.access_token }).toString(),
    });
    expect(rev.status).toBe(200);
    const afterRev = await mcpCall(app, rotated.access_token, {
      jsonrpc: '2.0',
      id: 99,
      method: 'ping',
    });
    expect(afterRev.status).toBe(401);
  });

  test('OpenAI CIMD client_id URL authorizes and exchanges tokens without DCR', async () => {
    const { verifier, challenge } = pkcePair();
    const authUrl = new URL('http://crm.vendua.test/oauth/authorize');
    authUrl.searchParams.set('client_id', 'https://chatgpt.com/oauth/client.json');
    authUrl.searchParams.set(
      'redirect_uri',
      'https://chatgpt.com/connector_platform_oauth_redirect',
    );
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('state', 'dots-state');
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('resource', 'https://crm.vendua.test/mcp');

    const consent = await app.request(authUrl.toString());
    expect(consent.status).toBe(200);
    const html = await consent.text();
    expect(html).toContain('ChatGPT Dots');
    const txToken = /name="tx" value="([^"]+)"/.exec(html)![1]!;

    const form = new URLSearchParams();
    form.set('tx', txToken);
    form.set('decision', 'approve');
    form.set('staff_key', CONTROL_SECRET);
    form.append('scopes', 'crm:read');
    const approved = await app.request('http://crm.vendua.test/oauth/authorize', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-forwarded-for': '10.9.0.3',
      },
      body: form.toString(),
    });
    expect(approved.status).toBe(302);
    const code = new URL(approved.headers.get('location')!).searchParams.get('code')!;

    const tokenRes = await app.request('http://crm.vendua.test/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        client_id: 'https://chatgpt.com/oauth/client.json',
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        resource: 'https://crm.vendua.test/mcp',
      }).toString(),
    });
    expect(tokenRes.status).toBe(200);
    const { access_token } = (await tokenRes.json()) as { access_token: string };

    // Read-only CIMD token lists only read tools
    const listRes = await mcpCall(app, access_token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    const listJson = (await listRes.json()) as {
      result: { tools: { name: string; annotations: { readOnlyHint: boolean } }[] };
    };
    expect(listJson.result.tools.length).toBeGreaterThan(20);
    expect(listJson.result.tools.every((t) => t.annotations.readOnlyHint)).toBe(true);
  });

  test('PAT lifecycle & end-to-end CRM operations: leads, pipeline, messages, AI agent, demo store', async () => {
    // 1. Mint a revocable PAT via /control/v1/mcp/tokens
    const patRes = await app.request('http://crm.vendua.test/control/v1/mcp/tokens', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-vendua-control': CONTROL_SECRET,
        'idempotency-key': `pat-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        label: 'Meta Muse E2E',
        scopes: ['crm:read', 'crm:write', 'crm:admin'],
      }),
    });
    expect(patRes.status).toBe(201);
    const { token: pat, record } = (await patRes.json()) as {
      token: string;
      record: { id: string };
    };
    expect(pat).toMatch(/^vmcp_pat_/);

    // 2. Create lead, enrich with activity, fact, task, thread & draft message
    const created = await callTool<{ lead: { id: string; name: string; state: string } }>(
      pat,
      'crm_create_lead',
      {
        name: 'Ana Confeiteira',
        businessName: 'Doces da Ana',
        whatsapp: '11988887777',
        city: 'São Paulo',
        segment: 'confeitaria',
        dealValueCents: 19900,
        automation: false,
      },
    );
    expect(created.isError).toBe(false);
    const leadId = created.data.lead.id;

    const updated = await callTool<{ lead: { state: string; tags: string[] } }>(
      pat,
      'crm_update_lead',
      { leadId, state: 'contacted', tags: ['quente', 'mcp-test'], fitScore: 9 },
    );
    expect(updated.isError).toBe(false);
    expect(updated.data.lead.state).toBe('contacted');

    expect(
      (
        await callTool(pat, 'crm_add_lead_activity', {
          leadId,
          kind: 'note',
          body: 'Interessada na demo',
        })
      ).isError,
    ).toBe(false);
    expect(
      (
        await callTool(pat, 'crm_upsert_lead_fact', {
          leadId,
          key: 'plataforma_atual',
          value: 'iFood',
        })
      ).isError,
    ).toBe(false);
    const taskRes = await callTool<{ task: { id: string } }>(pat, 'crm_create_task', {
      leadId,
      title: 'Enviar link da loja demo',
    });
    expect(taskRes.isError).toBe(false);

    // Ensure thread + draft message + list approvals + reject draft
    const thRes = await callTool<{ thread: { id: string } }>(pat, 'crm_ensure_lead_thread', {
      leadId,
      channel: 'whatsapp',
    });
    expect(thRes.isError).toBe(false);
    const threadId = thRes.data.thread.id;

    const draftRes = await callTool<{ message: { id: string; status: string } }>(
      pat,
      'crm_draft_message',
      { threadId, body: 'Oi Ana! Montei uma loja demo com seu cardápio.' },
    );
    expect(draftRes.isError).toBe(false);
    expect(draftRes.data.message.status).toBe('draft');

    const approvalsRes = await callTool<{ drafts: { id: string }[] }>(pat, 'crm_list_approvals');
    expect(approvalsRes.isError).toBe(false);
    expect(approvalsRes.data.drafts.some((d) => d.id === draftRes.data.message.id)).toBe(true);

    expect(
      (await callTool(pat, 'crm_reject_message', { messageId: draftRes.data.message.id })).isError,
    ).toBe(false);

    // 3. Complete Pipeline Overview & 360° Lead Dossier
    const overview = await callTool<{
      stats: unknown;
      pipelineByStage: { contacted: { leads: { id: string }[] } };
      agentConfig: { level: string };
    }>(pat, 'crm_get_pipeline_overview');
    expect(overview.isError).toBe(false);
    expect(overview.data.pipelineByStage.contacted.leads.some((l) => l.id === leadId)).toBe(true);
    expect(overview.data.agentConfig.level).toBeTruthy();

    const dossier = await callTool<{
      lead: { id: string };
      facts: { key: string }[];
      tasks: { id: string }[];
      threads: { id: string }[];
    }>(pat, 'crm_get_lead_dossier', { leadId });
    expect(dossier.isError).toBe(false);
    expect(dossier.data.facts.some((f) => f.key === 'plataforma_atual')).toBe(true);
    expect(dossier.data.tasks.some((t) => t.id === taskRes.data.task.id)).toBe(true);
    expect(dossier.data.threads.some((t) => t.id === threadId)).toBe(true);

    // 4. Control the CRM AI agent (config, discovery brief, shared memory, status)
    const cfgPatch = await callTool<{ level: string }>(pat, 'crm_update_agent_config', {
      level: 'supervised',
      jobs: { discovery: false },
    });
    expect(cfgPatch.isError).toBe(false);
    expect(cfgPatch.data.level).toBe('supervised');

    const briefRes = await callTool<{ brief: { id: string } }>(pat, 'crm_create_discovery_brief', {
      name: 'Confeitarias SP',
      query: 'confeitaria artesanal são paulo',
      city: 'São Paulo',
      segment: 'confeitaria',
      target: 20,
      enabled: false,
    });
    expect(briefRes.isError).toBe(false);

    const memRes = await callTool<{ item: { id: string } }>(pat, 'crm_manage_agent_memory', {
      action: 'create',
      scope: 'workspace',
      content: 'Destacar taxa zero por pedido em abordagens de confeitaria.',
    });
    expect(memRes.isError).toBe(false);

    const agentStatus = await callTool<{
      config: { level: string };
      discoveryBriefs: { id: string }[];
    }>(pat, 'crm_get_agent_status');
    expect(agentStatus.isError).toBe(false);
    expect(agentStatus.data.config.level).toBe('supervised');
    expect(agentStatus.data.discoveryBriefs.some((b) => b.id === briefRes.data.brief.id)).toBe(
      true,
    );

    // Clean up brief & memory
    expect(
      (await callTool(pat, 'crm_delete_discovery_brief', { briefId: briefRes.data.brief.id }))
        .isError,
    ).toBe(false);
    expect(
      (
        await callTool(pat, 'crm_manage_agent_memory', {
          action: 'delete',
          memoryId: memRes.data.item.id,
        })
      ).isError,
    ).toBe(false);

    // 5. Demo Store Creation + Demo Login Link + Catalog Imports list
    const billing = await callTool<{ plans: { id: string }[] }>(pat, 'crm_list_billing', {
      includePlans: true,
    });
    expect(billing.isError).toBe(false);
    const planId = billing.data.plans[0]!.id;

    const demoSlug = `demo-ana-${Date.now().toString(36).slice(-5)}`;
    const slugCheck = await callTool<{ available?: boolean; ok?: boolean }>(
      pat,
      'crm_check_store_slug',
      {
        slug: demoSlug,
      },
    );
    expect(slugCheck.isError).toBe(false);

    const demoStore = await callTool<{
      provisioning: { id: string; source: string; tenant: string };
    }>(pat, 'crm_create_demo_store', {
      slug: demoSlug,
      storeName: 'Doces da Ana Demo',
      planId,
      leadId,
    });
    expect(demoStore.isError).toBe(false);
    expect(demoStore.data.provisioning.source).toBe('demo');
    expect(demoStore.data.provisioning.tenant).toBe(demoSlug);

    const provList = await callTool<{ provisionings: { id: string }[] }>(
      pat,
      'crm_list_provisionings',
      { leadId },
    );
    expect(provList.isError).toBe(false);
    expect(provList.data.provisionings.some((p) => p.id === demoStore.data.provisioning.id)).toBe(
      true,
    );

    const importsList = await callTool<{ imports: unknown[] }>(pat, 'crm_list_catalog_imports', {
      slug: demoSlug,
    });
    expect(importsList.isError).toBe(false);

    // 6. Operational reads & live resources
    expect((await callTool(pat, 'crm_get_channels_health')).isError).toBe(false);
    expect((await callTool(pat, 'crm_get_settings')).isError).toBe(false);
    expect((await callTool(pat, 'crm_list_incidents')).isError).toBe(false);

    const overviewRes = await mcpCall(app, pat, {
      jsonrpc: '2.0',
      id: 77,
      method: 'resources/read',
      params: { uri: 'crm://overview' },
    });
    expect(overviewRes.status).toBe(200);

    // 7. Revoke PAT via crm_manage_mcp_tokens and verify it stops working
    const revoked = await callTool<{ ok: boolean }>(pat, 'crm_manage_mcp_tokens', {
      action: 'revoke',
      tokenId: record.id,
    });
    expect(revoked.isError).toBe(false);
    expect(revoked.data.ok).toBe(true);

    const afterRev = await mcpCall(app, pat, { jsonrpc: '2.0', id: 88, method: 'ping' });
    expect(afterRev.status).toBe(401);
  });
});
