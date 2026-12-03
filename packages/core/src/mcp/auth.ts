import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import type { Sql } from '../platform/db.ts';
import {
  HttpError,
  UUID_RE,
  bodyJson,
  clientIp,
  constantTimeEqual,
  str,
  uuidParam,
} from '../platform/http.ts';
import { isPrivateHost } from '../platform/net-guard.ts';
import { claimControl, controlTx } from '../modules/control.ts';
import { touchControlSession } from '../modules/control-sessions.ts';
import { MCP_SCOPES, type McpAuthContext, type McpScope } from './types.ts';

const CONTROL_COOKIE = 'vendua_control';
const AUTH_CODE_TTL_SEC = 5 * 60; // 5 minutes
const ACCESS_TOKEN_TTL_SEC = 60 * 60; // 1 hour
const REFRESH_TOKEN_TTL_DAYS = 90;
const TOUCH_EVERY_MS = 5 * 60_000;
const CSRF_TTL_MS = 15 * 60_000;
const CIMD_CACHE_TTL_MS = 10 * 60_000;
const CIMD_MAX_BYTES = 32_768;

const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');
const sha256B64Url = (value: string) => createHash('sha256').update(value).digest('base64url');
const randToken = (prefix: string, bytes = 32) =>
  `${prefix}${randomBytes(bytes).toString('base64url')}`;

function escHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeResource(raw: string): string {
  try {
    const u = new URL(raw);
    const path = u.pathname.replace(/\/+$/, '');
    return `${u.origin}${path}`;
  } catch {
    return raw.replace(/\/+$/, '');
  }
}

export function isValidRedirectUri(raw: string): boolean {
  if (!raw || raw.length > 1000) return false;
  try {
    const u = new URL(raw);
    if (u.hash) return false;
    if (u.protocol === 'https:') return Boolean(u.hostname);
    if (u.protocol === 'http:') {
      return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
    }
    return false;
  } catch {
    return false;
  }
}

export function parseScopes(raw: unknown, fallback: McpScope[] = [...MCP_SCOPES]): McpScope[] {
  let list: string[] = [];
  if (Array.isArray(raw)) {
    list = raw.filter((s): s is string => typeof s === 'string');
  } else if (typeof raw === 'string' && raw.trim()) {
    list = raw.trim().split(/\s+/);
  }
  const valid = [
    ...new Set(list.filter((s): s is McpScope => (MCP_SCOPES as readonly string[]).includes(s))),
  ];
  return valid.length ? valid : [...fallback];
}

function stableProfileId(seed: string, secret: string): string {
  const digest = createHmac('sha256', secret || 'vendua-mcp-profile')
    .update(seed)
    .digest('hex')
    .slice(0, 16);
  return `prf_${digest}`;
}

interface ResolvedClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: 'none' | 'client_secret_post' | 'client_secret_basic';
  clientSecretHash: string | null;
  isCimd: boolean;
}

export interface McpAuthDeps {
  sql: Sql;
  sessionSecret: string;
  staffSecret: string;
  mcpToken?: string | undefined;
  crmHost?: string | undefined;
  trustProxy: boolean;
  proxyHops: number;
  staffGuessGate: (c: Context) => () => void;
  controlGate: (c: Context) => void;
  requireIdemKey: (c: Context) => string;
  /** Injectable fetch for Client ID Metadata Document (CIMD) lookup in tests. */
  cimdFetch?: typeof fetch | undefined;
}

export function resolvePublicOrigin(
  c: Context,
  opts: { crmHost?: string | undefined; trustProxy: boolean },
): string {
  if (opts.crmHost?.trim()) {
    const host = opts.crmHost
      .trim()
      .replace(/^https?:\/\//i, '')
      .replace(/\/+$/, '');
    return `https://${host}`;
  }
  const proto =
    (opts.trustProxy ? c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() : undefined) ||
    new URL(c.req.url).protocol.replace(':', '');
  const host =
    (opts.trustProxy ? c.req.header('x-forwarded-host')?.split(',')[0]?.trim() : undefined) ||
    c.req.header('host') ||
    new URL(c.req.url).host;
  return `${proto}://${host}`;
}

export function createMcpAuth(deps: McpAuthDeps) {
  const {
    sql,
    sessionSecret,
    staffSecret,
    mcpToken,
    crmHost,
    trustProxy,
    proxyHops,
    staffGuessGate,
  } = deps;
  const fetchImpl = deps.cimdFetch ?? fetch;
  const ipFlags = {
    trustForwardedFor: trustProxy,
    proxyHops: Number.isInteger(proxyHops) && proxyHops >= 0 ? proxyHops : 0,
  };

  // Dedicated per-IP bucket for invalid Bearer attempts on /mcp (30 misses/min).
  const bearerMisses = new Map<string, { count: number; resetAt: number }>();
  const checkBearerRate = (c: Context) => {
    const ip = clientIp(c, ipFlags);
    const now = Date.now();
    for (const [k, v] of bearerMisses) if (v.resetAt <= now) bearerMisses.delete(k);
    const b = bearerMisses.get(ip);
    if (b && b.count >= 30) {
      throw new HttpError(429, 'RATE_LIMITED', 'too many failed authentication attempts');
    }
    return () => {
      const cur = bearerMisses.get(ip);
      if (cur && cur.resetAt > Date.now()) cur.count++;
      else bearerMisses.set(ip, { count: 1, resetAt: Date.now() + 60_000 });
    };
  };

  // Short-lived cache for Client ID Metadata Documents (CIMD, e.g. OpenAI ChatGPT/dots).
  const cimdCache = new Map<string, { client: ResolvedClient; expiresAt: number }>();

  async function resolveCimdClient(clientId: string): Promise<ResolvedClient | null> {
    let url: URL;
    try {
      url = new URL(clientId);
    } catch {
      return null;
    }
    if (
      url.protocol !== 'https:' ||
      !url.pathname ||
      url.pathname === '/' ||
      url.username ||
      url.password ||
      url.hash
    ) {
      return null;
    }
    if (isPrivateHost(url.hostname)) return null;

    const cached = cimdCache.get(clientId);
    if (cached && cached.expiresAt > Date.now()) return cached.client;

    let res: Response;
    try {
      res = await fetchImpl(url.toString(), {
        headers: { accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      return null;
    }
    if (!res.ok) return null;
    const text = await res.text().catch(() => '');
    if (!text || Buffer.byteLength(text) > CIMD_MAX_BYTES) return null;

    let doc: Record<string, unknown>;
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      doc = parsed as Record<string, unknown>;
    } catch {
      return null;
    }
    if (doc.client_id !== clientId) return null;
    const rawUris = doc.redirect_uris;
    if (!Array.isArray(rawUris) || !rawUris.length || rawUris.length > 20) return null;
    const redirectUris = rawUris.filter(
      (u): u is string => typeof u === 'string' && isValidRedirectUri(u),
    );
    if (redirectUris.length !== rawUris.length) return null;

    // CIMD clients (such as ChatGPT/dots) advertise supported auth methods; accept `none` (PKCE).
    const methods = Array.isArray(doc.token_endpoint_auth_methods_supported)
      ? doc.token_endpoint_auth_methods_supported
      : typeof doc.token_endpoint_auth_method === 'string'
        ? [doc.token_endpoint_auth_method]
        : ['none'];
    if (!methods.includes('none')) return null;

    const clientName =
      typeof doc.client_name === 'string' && doc.client_name.trim()
        ? doc.client_name.trim().slice(0, 200)
        : url.hostname;

    const client: ResolvedClient = {
      clientId,
      clientName,
      redirectUris,
      tokenEndpointAuthMethod: 'none',
      clientSecretHash: null,
      isCimd: true,
    };
    if (cimdCache.size > 200) cimdCache.clear();
    cimdCache.set(clientId, { client, expiresAt: Date.now() + CIMD_CACHE_TTL_MS });
    return client;
  }

  const BUILTIN_PUBLIC_CLIENTS: Record<string, ResolvedClient> = {
    'meta-muse': {
      clientId: 'meta-muse',
      clientName: 'Meta Muse',
      redirectUris: [
        'https://muse.ai/api/hatch/oauth/callback',
        'https://agent.meta.ai/api/hatch/oauth/callback',
        'https://platform.muse.ai/oauth/credential-test/callback',
      ],
      tokenEndpointAuthMethod: 'none',
      clientSecretHash: null,
      isCimd: true,
    },
  };

  async function resolveOAuthClient(clientId: string): Promise<ResolvedClient | null> {
    if (!clientId || clientId.length > 500) return null;
    if (Object.hasOwn(BUILTIN_PUBLIC_CLIENTS, clientId)) {
      return BUILTIN_PUBLIC_CLIENTS[clientId]!;
    }
    if (clientId.startsWith('https://')) {
      return resolveCimdClient(clientId);
    }
    const row = await controlTx(sql, async (tx) => {
      const rows = await tx<
        {
          client_id: string;
          client_secret_hash: string | null;
          client_name: string;
          redirect_uris: string[];
          token_endpoint_auth_method: 'none' | 'client_secret_post' | 'client_secret_basic';
        }[]
      >`
        select client_id, client_secret_hash, client_name, redirect_uris, token_endpoint_auth_method
        from mcp_oauth_clients where client_id = ${clientId}
      `;
      return rows[0] ?? null;
    });
    if (!row) return null;
    return {
      clientId: row.client_id,
      clientName: row.client_name,
      redirectUris: row.redirect_uris,
      tokenEndpointAuthMethod: row.token_endpoint_auth_method,
      clientSecretHash: row.client_secret_hash,
      isCimd: false,
    };
  }

  function signConsentPayload(payload: Record<string, unknown>): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = createHmac('sha256', sessionSecret || staffSecret || 'vendua-mcp')
      .update(`mcp-consent:${encoded}`)
      .digest('base64url');
    return `${encoded}.${sig}`;
  }

  function verifyConsentPayload(token: string): Record<string, unknown> | null {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts as [string, string];
    const expected = createHmac('sha256', sessionSecret || staffSecret || 'vendua-mcp')
      .update(`mcp-consent:${encoded}`)
      .digest('base64url');
    if (!constantTimeEqual(sig, expected)) return null;
    try {
      const data = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<
        string,
        unknown
      >;
      if (typeof data.exp !== 'number' || data.exp < Date.now()) return null;
      return data;
    } catch {
      return null;
    }
  }

  function wwwAuthenticate(c: Context, scope = 'crm:read crm:write', error?: string): string {
    const origin = resolvePublicOrigin(c, { crmHost, trustProxy });
    const parts = [
      `resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
      `scope="${scope}"`,
    ];
    if (error) parts.push(`error="${error}"`);
    return `Bearer ${parts.join(', ')}`;
  }

  function extractBearerToken(c: Context): string | null {
    const auth = c.req.header('authorization');
    if (auth) {
      const m = /^Bearer\s+(\S+)$/i.exec(auth.trim());
      if (m?.[1]) return m[1];
    }
    const apiKey = c.req.header('x-api-key')?.trim();
    if (apiKey) return apiKey;
    return null;
  }

  /** Verifies Bearer / X-API-Key token on `/mcp`. Returns auth context or null. */
  async function authenticateMcpRequest(c: Context): Promise<McpAuthContext | null> {
    const token = extractBearerToken(c);
    if (!token || token.length < 16 || token.length > 512) return null;

    const miss = checkBearerRate(c);

    // 1. Optional static env token (CONTROL_MCP_TOKEN) for quick Meta Muse / headless setups.
    if (mcpToken && mcpToken.length >= 16 && constantTimeEqual(token, mcpToken)) {
      return {
        kind: 'env',
        tokenId: null,
        label: 'CONTROL_MCP_TOKEN',
        clientId: null,
        profileId: stableProfileId('env:control_mcp_token', staffSecret || sessionSecret),
        scopes: [...MCP_SCOPES],
        resource: null,
      };
    }

    // 2. DB-backed OAuth access token or revocable Personal Access Token.
    const hash = sha256Hex(token);
    const row = await controlTx(sql, async (tx) => {
      const rows = await tx<
        {
          id: string;
          kind: 'pat' | 'oauth';
          label: string;
          client_id: string | null;
          scopes: string[];
          resource: string | null;
          profile_id: string;
          last_used_at: Date | null;
          expires_at: Date | null;
          revoked_at: Date | null;
        }[]
      >`
        select id, kind, label, client_id, scopes, resource, profile_id, last_used_at, expires_at, revoked_at
        from mcp_tokens
        where token_hash = ${hash}
      `;
      const hit = rows[0];
      if (!hit) return null;
      if (hit.revoked_at) return null;
      if (hit.expires_at && hit.expires_at.getTime() <= Date.now()) return null;

      if (!hit.last_used_at || Date.now() - hit.last_used_at.getTime() > TOUCH_EVERY_MS) {
        await tx`update mcp_tokens set last_used_at = now() where id = ${hit.id}`;
      }
      return hit;
    });

    if (!row) {
      miss();
      return null;
    }

    // Resource binding check (RFC 8707) when the token was minted for a specific resource.
    if (row.resource) {
      const origin = resolvePublicOrigin(c, { crmHost, trustProxy });
      const expectedRoot = normalizeResource(origin);
      const expectedMcp = normalizeResource(`${origin}/mcp`);
      const actual = normalizeResource(row.resource);
      if (actual !== expectedRoot && actual !== expectedMcp) {
        miss();
        return null;
      }
    }

    return {
      kind: row.kind,
      tokenId: row.id,
      label: row.label,
      clientId: row.client_id,
      profileId: row.profile_id,
      scopes: parseScopes(row.scopes, ['crm:read']),
      resource: row.resource,
    };
  }

  /** Mounts OAuth 2.1 discovery, DCR, consent, token, revocation, and /control/v1/mcp/tokens routes. */
  function mountOAuthRoutes(app: Hono<any>): void {
    // ── RFC 9728 Protected Resource Metadata ────────────────────────────────
    const protectedResource = (c: Context) => {
      const origin = resolvePublicOrigin(c, { crmHost, trustProxy });
      c.header('cache-control', 'public, max-age=300');
      c.header('access-control-allow-origin', '*');
      return c.json({
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        scopes_supported: [...MCP_SCOPES],
        bearer_methods_supported: ['header'],
        resource_name: 'Venduá CRM MCP',
        resource_documentation: `${origin}/control/`,
      });
    };
    app.get('/.well-known/oauth-protected-resource', protectedResource);
    app.get('/.well-known/oauth-protected-resource/mcp', protectedResource);

    // ── RFC 8414 Authorization Server Metadata (+ OIDC alias) ───────────────
    const authServerMetadata = (c: Context) => {
      const origin = resolvePublicOrigin(c, { crmHost, trustProxy });
      c.header('cache-control', 'public, max-age=300');
      c.header('access-control-allow-origin', '*');
      return c.json({
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        revocation_endpoint: `${origin}/oauth/revoke`,
        response_types_supported: ['code'],
        response_modes_supported: ['query'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: [
          'none',
          'client_secret_post',
          'client_secret_basic',
        ],
        code_challenge_methods_supported: ['S256'],
        scopes_supported: [...MCP_SCOPES],
        client_id_metadata_document_supported: true,
        authorization_response_iss_parameter_supported: true,
      });
    };
    app.get('/.well-known/oauth-authorization-server', authServerMetadata);
    app.get('/.well-known/openid-configuration', authServerMetadata);

    // ── MCP Server Card (discovery helper) ──────────────────────────────────
    app.get('/.well-known/mcp/server-card.json', (c) => {
      const origin = resolvePublicOrigin(c, { crmHost, trustProxy });
      c.header('cache-control', 'public, max-age=300');
      c.header('access-control-allow-origin', '*');
      return c.json({
        serverInfo: { name: 'vendua-crm', version: '1.0.0' },
        transport: { type: 'streamable-http', endpoint: `${origin}/mcp` },
        authentication: {
          methods: ['oauth2', 'bearer'],
          oauthProtectedResource: `${origin}/.well-known/oauth-protected-resource`,
          scopes: [...MCP_SCOPES],
        },
      });
    });

    // ── CORS preflight for OAuth endpoints ──────────────────────────────────
    app.options('/oauth/*', (c) => {
      c.header('access-control-allow-origin', '*');
      c.header('access-control-allow-methods', 'GET, POST, OPTIONS');
      c.header('access-control-allow-headers', 'Content-Type, Authorization');
      return c.body(null, 204);
    });

    // ── RFC 7591 Dynamic Client Registration ────────────────────────────────
    app.post('/oauth/register', async (c) => {
      c.header('access-control-allow-origin', '*');
      c.header('cache-control', 'no-store');
      const body = await bodyJson(c, 16_384);
      const rawUris = body.redirect_uris;
      if (!Array.isArray(rawUris) || rawUris.length === 0 || rawUris.length > 20) {
        return c.json(
          {
            error: 'invalid_redirect_uri',
            error_description: 'redirect_uris must be a non-empty array (max 20)',
          },
          400,
        );
      }
      const redirectUris: string[] = [];
      for (const u of rawUris) {
        if (typeof u !== 'string' || !isValidRedirectUri(u)) {
          return c.json(
            {
              error: 'invalid_redirect_uri',
              error_description:
                'each redirect_uri must be a valid https:// (or localhost) URI without fragment',
            },
            400,
          );
        }
        redirectUris.push(u);
      }

      const clientName =
        typeof body.client_name === 'string' && body.client_name.trim()
          ? body.client_name.trim().slice(0, 200)
          : 'MCP Client';

      const requestedAuthMethod = body.token_endpoint_auth_method;
      const authMethod: 'none' | 'client_secret_post' | 'client_secret_basic' =
        requestedAuthMethod === 'client_secret_post' ||
        requestedAuthMethod === 'client_secret_basic'
          ? requestedAuthMethod
          : 'none';

      const clientId = `vmcp_cli_${randomBytes(16).toString('hex')}`;
      const clientSecret =
        authMethod === 'none' ? null : `vmcp_sec_${randomBytes(24).toString('base64url')}`;
      const secretHash = clientSecret ? sha256Hex(clientSecret) : null;

      await controlTx(sql, async (tx) => {
        await tx`
          insert into mcp_oauth_clients (client_id, client_secret_hash, client_name, redirect_uris, token_endpoint_auth_method)
          values (${clientId}, ${secretHash}, ${clientName}, ${redirectUris}, ${authMethod})
        `;
      });

      const issuedAt = Math.floor(Date.now() / 1000);
      return c.json(
        {
          client_id: clientId,
          ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
          client_id_issued_at: issuedAt,
          client_name: clientName,
          redirect_uris: redirectUris,
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: authMethod,
        },
        201,
      );
    });

    // ── OAuth 2.1 Authorization Endpoint (Consent Screen) ───────────────────
    const renderAuthorizePage = (params: {
      clientName: string;
      redirectHost: string;
      scopes: McpScope[];
      signedState: string;
      hasSession: boolean;
      error?: string;
    }) => {
      const scopeLabels: Record<McpScope, { title: string; desc: string }> = {
        'crm:read': {
          title: 'Leitura do CRM (crm:read)',
          desc: 'Ver pipeline, leads, dossiês, conversas, rascunhos, reuniões, campanhas, lojas e métricas.',
        },
        'crm:write': {
          title: 'Operação do CRM (crm:write)',
          desc: 'Criar/editar leads, enviar ou rascunhar mensagens, criar lojas demo, importar cardápios e controlar o agente IA.',
        },
        'crm:admin': {
          title: 'Administração avançada (crm:admin)',
          desc: 'Faturamento de lojas, cupons, deploys/rollbacks da frota, exclusão/reset e tokens MCP.',
        },
      };
      const checkboxes = MCP_SCOPES.map((s) => {
        const checked = params.scopes.includes(s) ? 'checked' : '';
        return `<label class="scope">
          <input type="checkbox" name="scopes" value="${s}" ${checked} />
          <div>
            <strong>${escHtml(scopeLabels[s].title)}</strong>
            <span>${escHtml(scopeLabels[s].desc)}</span>
          </div>
        </label>`;
      }).join('');

      return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Autorizar acesso MCP — Venduá CRM</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #0f1115; color: #f3f4f6; }
    .card { width: 100%; max-width: 460px; background: #181b22; border: 1px solid #2b303c; border-radius: 16px; padding: 28px; box-shadow: 0 20px 60px rgba(0,0,0,.45); }
    .badge { display: inline-block; font-size: 12px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: #a5b4fc; background: rgba(99,102,241,.16); padding: 4px 10px; border-radius: 999px; margin-bottom: 12px; }
    h1 { margin: 0 0 8px; font-size: 20px; }
    p.sub { margin: 0 0 20px; color: #9ca3af; font-size: 14px; line-height: 1.5; }
    .scopes { display: flex; flex-direction: column; gap: 10px; margin: 16px 0 20px; }
    .scope { display: flex; gap: 10px; align-items: flex-start; padding: 12px; border: 1px solid #2b303c; border-radius: 10px; cursor: pointer; background: #13161c; }
    .scope input { margin-top: 3px; }
    .scope strong { display: block; font-size: 14px; margin-bottom: 2px; }
    .scope span { display: block; font-size: 12px; color: #9ca3af; line-height: 1.4; }
    .field { margin-bottom: 18px; }
    .field label { display: block; font-size: 13px; color: #d1d5db; margin-bottom: 6px; font-weight: 500; }
    .field input { width: 100%; box-sizing: border-box; padding: 11px 12px; border-radius: 10px; border: 1px solid #374151; background: #0f1115; color: #f9fafb; font-size: 14px; }
    .err { background: rgba(239,68,68,.15); border: 1px solid rgba(239,68,68,.4); color: #fca5a5; padding: 10px 12px; border-radius: 10px; font-size: 13px; margin-bottom: 16px; }
    .ok { background: rgba(16,185,129,.12); border: 1px solid rgba(16,185,129,.35); color: #6ee7b7; padding: 10px 12px; border-radius: 10px; font-size: 13px; margin-bottom: 16px; }
    .actions { display: flex; gap: 10px; margin-top: 20px; }
    button { flex: 1; padding: 11px 16px; border-radius: 10px; font-size: 14px; font-weight: 600; cursor: pointer; border: 0; }
    button.primary { background: #6366f1; color: #fff; }
    button.secondary { background: #262b36; color: #e5e7eb; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">Venduá CRM · MCP OAuth 2.1</div>
    <h1>Autorizar ${escHtml(params.clientName)}</h1>
    <p class="sub">O cliente em <strong>${escHtml(params.redirectHost)}</strong> solicita acesso ao servidor MCP do CRM da Venduá.</p>
    ${params.error ? `<div class="err">${escHtml(params.error)}</div>` : ''}
    ${params.hasSession ? `<div class="ok">Sessão da equipe Venduá já autenticada neste navegador.</div>` : ''}
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="tx" value="${escHtml(params.signedState)}" />
      <div class="scopes">${checkboxes}</div>
      ${
        params.hasSession
          ? ''
          : `<div class="field">
              <label for="staff_key">Chave de acesso da equipe (CRM)</label>
              <input id="staff_key" name="staff_key" type="password" autocomplete="current-password" required autofocus placeholder="Digite a chave do CRM" />
            </div>`
      }
      <div class="actions">
        <button type="submit" name="decision" value="deny" class="secondary" formnovalidate>Recusar</button>
        <button type="submit" name="decision" value="approve" class="primary">Autorizar acesso</button>
      </div>
    </form>
  </div>
</body>
</html>`;
    };

    const redirectError = (
      c: Context,
      redirectUri: string,
      error: string,
      description: string,
      state: string | undefined,
    ) => {
      const origin = resolvePublicOrigin(c, { crmHost, trustProxy });
      const u = new URL(redirectUri);
      u.searchParams.set('error', error);
      u.searchParams.set('error_description', description);
      if (state) u.searchParams.set('state', state);
      u.searchParams.set('iss', origin);
      return c.redirect(u.toString(), 302);
    };

    app.get('/oauth/authorize', async (c) => {
      c.header('cache-control', 'no-store');
      const clientId = c.req.query('client_id') ?? '';
      const redirectUri = c.req.query('redirect_uri') ?? '';
      const responseType = c.req.query('response_type') ?? '';
      const state = c.req.query('state') ?? undefined;
      const codeChallenge = c.req.query('code_challenge') ?? '';
      const codeChallengeMethod = c.req.query('code_challenge_method') ?? '';
      const rawScope = c.req.query('scope') ?? '';
      const resource = c.req.query('resource') ?? null;

      const client = await resolveOAuthClient(clientId);
      if (!client) {
        return c.json(
          { error: 'invalid_client', error_description: 'unknown or invalid client_id' },
          400,
        );
      }
      if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
        return c.json(
          {
            error: 'invalid_redirect_uri',
            error_description: 'redirect_uri not registered for client',
          },
          400,
        );
      }
      if (responseType !== 'code') {
        return redirectError(
          c,
          redirectUri,
          'unsupported_response_type',
          'response_type must be code',
          state,
        );
      }
      if (
        !codeChallenge ||
        codeChallenge.length < 43 ||
        codeChallenge.length > 128 ||
        codeChallengeMethod !== 'S256'
      ) {
        return redirectError(
          c,
          redirectUri,
          'invalid_request',
          'PKCE S256 code_challenge is required',
          state,
        );
      }
      if (resource && resource.length > 500) {
        return redirectError(
          c,
          redirectUri,
          'invalid_target',
          'resource parameter too long',
          state,
        );
      }

      const scopes = parseScopes(rawScope, [...MCP_SCOPES]);
      const cookie = getCookie(c, CONTROL_COOKIE);
      const hasSession = Boolean(
        cookie && cookie.length <= 100 && (await touchControlSession(sql, cookie)),
      );
      const signedState = signConsentPayload({
        clientId: client.clientId,
        clientName: client.clientName,
        redirectUri,
        state: state ?? null,
        codeChallenge,
        resource,
        scopes,
        exp: Date.now() + CSRF_TTL_MS,
      });

      return c.html(
        renderAuthorizePage({
          clientName: client.clientName,
          redirectHost: new URL(redirectUri).host,
          scopes,
          signedState,
          hasSession,
        }),
      );
    });

    app.post('/oauth/authorize', async (c) => {
      c.header('cache-control', 'no-store');
      const form = await c.req.parseBody({ all: true });
      const txToken = typeof form.tx === 'string' ? form.tx : '';
      const payload = verifyConsentPayload(txToken);
      if (!payload) {
        return c.json(
          {
            error: 'invalid_request',
            error_description: 'authorization request expired — retry from client',
          },
          400,
        );
      }

      const clientId = String(payload.clientId);
      const clientName = String(payload.clientName);
      const redirectUri = String(payload.redirectUri);
      const state = typeof payload.state === 'string' ? payload.state : undefined;
      const codeChallenge = String(payload.codeChallenge);
      const resource = typeof payload.resource === 'string' ? payload.resource : null;
      const requestedScopes = parseScopes(payload.scopes, [...MCP_SCOPES]);

      const decision = typeof form.decision === 'string' ? form.decision : 'deny';
      if (decision !== 'approve') {
        return redirectError(
          c,
          redirectUri,
          'access_denied',
          'the operator denied the request',
          state,
        );
      }

      const rawSelected = form.scopes;
      const selectedScopes = parseScopes(
        Array.isArray(rawSelected)
          ? rawSelected
          : typeof rawSelected === 'string'
            ? [rawSelected]
            : [],
        [],
      );
      const cookie = getCookie(c, CONTROL_COOKIE);
      const hasSession = Boolean(
        cookie && cookie.length <= 100 && (await touchControlSession(sql, cookie)),
      );

      if (!selectedScopes.length) {
        return c.html(
          renderAuthorizePage({
            clientName,
            redirectHost: new URL(redirectUri).host,
            scopes: requestedScopes,
            signedState: txToken,
            hasSession,
            error: 'Selecione ao menos uma permissão para autorizar.',
          }),
          400,
        );
      }

      if (!hasSession) {
        const miss = staffGuessGate(c);
        const key = typeof form.staff_key === 'string' ? form.staff_key : '';
        if (!key || !staffSecret || !constantTimeEqual(key, staffSecret)) {
          miss();
          return c.html(
            renderAuthorizePage({
              clientName,
              redirectHost: new URL(redirectUri).host,
              scopes: selectedScopes,
              signedState: txToken,
              hasSession: false,
              error: 'Chave de acesso incorreta. Tente novamente.',
            }),
            401,
          );
        }
      }

      const code = randToken('vmcp_code_', 32);
      const profileId = stableProfileId(`oauth:${clientId}`, staffSecret || sessionSecret);
      await controlTx(sql, async (tx) => {
        await tx`
          insert into mcp_oauth_codes (
            code_hash, client_id, client_name, redirect_uri, code_challenge,
            code_challenge_method, resource, scopes, profile_id, expires_at
          ) values (
            ${sha256Hex(code)}, ${clientId}, ${clientName}, ${redirectUri}, ${codeChallenge},
            'S256', ${resource}, ${selectedScopes}, ${profileId},
            now() + make_interval(secs => ${AUTH_CODE_TTL_SEC})
          )
        `;
        if (Math.random() < 0.1) {
          await tx`delete from mcp_oauth_codes where expires_at < now() - interval '1 hour'`;
        }
      });

      const origin = resolvePublicOrigin(c, { crmHost, trustProxy });
      const redirect = new URL(redirectUri);
      redirect.searchParams.set('code', code);
      if (state) redirect.searchParams.set('state', state);
      redirect.searchParams.set('iss', origin);
      return c.redirect(redirect.toString(), 302);
    });

    // ── OAuth 2.1 Token Endpoint (authorization_code + refresh_token) ───────
    async function readTokenParams(c: Context): Promise<Record<string, string>> {
      const ct = (c.req.header('content-type') ?? '').toLowerCase();
      if (ct.includes('application/json')) {
        const obj = await bodyJson(c, 16_384);
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(obj)) {
          if (typeof v === 'string') out[k] = v;
        }
        return out;
      }
      const raw = await c.req.text();
      if (Buffer.byteLength(raw) > 16_384)
        throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'body too large');
      const sp = new URLSearchParams(raw);
      const out: Record<string, string> = {};
      for (const [k, v] of sp.entries()) out[k] = v;
      return out;
    }

    function extractClientCredentials(
      c: Context,
      params: Record<string, string>,
    ): {
      clientId: string;
      clientSecret: string | null;
      viaBasic: boolean;
    } {
      const auth = c.req.header('authorization');
      if (auth?.toLowerCase().startsWith('basic ')) {
        const decoded = Buffer.from(auth.slice(6).trim(), 'base64').toString('utf8');
        const idx = decoded.indexOf(':');
        if (idx > 0) {
          return {
            clientId: decodeURIComponent(decoded.slice(0, idx)),
            clientSecret: decodeURIComponent(decoded.slice(idx + 1)),
            viaBasic: true,
          };
        }
      }
      return {
        clientId: params.client_id ?? '',
        clientSecret: params.client_secret ?? null,
        viaBasic: false,
      };
    }

    function verifyClientSecret(
      client: ResolvedClient,
      creds: { clientSecret: string | null; viaBasic: boolean },
    ): boolean {
      if (client.tokenEndpointAuthMethod === 'none') return true;
      if (!client.clientSecretHash || !creds.clientSecret) return false;
      return constantTimeEqual(sha256Hex(creds.clientSecret), client.clientSecretHash);
    }

    app.post('/oauth/token', async (c) => {
      c.header('access-control-allow-origin', '*');
      c.header('cache-control', 'no-store');
      c.header('pragma', 'no-cache');

      const params = await readTokenParams(c);
      const grantType = params.grant_type;
      const creds = extractClientCredentials(c, params);

      if (grantType === 'authorization_code') {
        const code = params.code ?? '';
        const codeVerifier = params.code_verifier ?? '';
        const redirectUri = params.redirect_uri ?? '';
        const resourceParam = params.resource ?? null;

        if (!code || !codeVerifier || !redirectUri) {
          return c.json(
            {
              error: 'invalid_request',
              error_description: 'code, code_verifier, and redirect_uri are required',
            },
            400,
          );
        }

        const codeHash = sha256Hex(code);
        const codeRow = await controlTx(sql, async (tx) => {
          const rows = await tx<
            {
              client_id: string;
              client_name: string;
              redirect_uri: string;
              code_challenge: string;
              resource: string | null;
              scopes: string[];
              profile_id: string;
            }[]
          >`
            update mcp_oauth_codes
            set used_at = now()
            where code_hash = ${codeHash} and used_at is null and expires_at > now()
            returning client_id, client_name, redirect_uri, code_challenge, resource, scopes, profile_id
          `;
          return rows[0] ?? null;
        });

        if (!codeRow) {
          return c.json(
            {
              error: 'invalid_grant',
              error_description: 'authorization code is invalid or expired',
            },
            400,
          );
        }

        const effectiveClientId = creds.clientId || codeRow.client_id;
        if (effectiveClientId !== codeRow.client_id || redirectUri !== codeRow.redirect_uri) {
          return c.json(
            { error: 'invalid_grant', error_description: 'client_id or redirect_uri mismatch' },
            400,
          );
        }

        const client = await resolveOAuthClient(codeRow.client_id);
        if (!client || !verifyClientSecret(client, creds)) {
          return c.json(
            { error: 'invalid_client', error_description: 'client authentication failed' },
            401,
          );
        }

        // Verify PKCE S256
        const computedChallenge = sha256B64Url(codeVerifier);
        if (!constantTimeEqual(computedChallenge, codeRow.code_challenge)) {
          return c.json(
            { error: 'invalid_grant', error_description: 'PKCE code_verifier verification failed' },
            400,
          );
        }

        if (
          resourceParam &&
          codeRow.resource &&
          normalizeResource(resourceParam) !== normalizeResource(codeRow.resource)
        ) {
          return c.json(
            { error: 'invalid_target', error_description: 'resource parameter mismatch' },
            400,
          );
        }

        const accessToken = randToken('vmcp_at_', 32);
        const refreshToken = randToken('vmcp_rt_', 32);
        const finalResource = codeRow.resource ?? resourceParam;
        const scopes = parseScopes(codeRow.scopes, ['crm:read']);

        await controlTx(sql, async (tx) => {
          await tx`
            insert into mcp_tokens (
              kind, label, client_id, token_hash, token_prefix, refresh_hash,
              scopes, resource, profile_id, expires_at, refresh_expires_at
            ) values (
              'oauth', ${codeRow.client_name}, ${codeRow.client_id},
              ${sha256Hex(accessToken)}, ${accessToken.slice(0, 14)}, ${sha256Hex(refreshToken)},
              ${scopes}, ${finalResource}, ${codeRow.profile_id},
              now() + make_interval(secs => ${ACCESS_TOKEN_TTL_SEC}),
              now() + make_interval(days => ${REFRESH_TOKEN_TTL_DAYS})
            )
          `;
          if (!client.isCimd) {
            await tx`update mcp_oauth_clients set last_used_at = now() where client_id = ${client.clientId}`;
          }
        });

        return c.json({
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: ACCESS_TOKEN_TTL_SEC,
          refresh_token: refreshToken,
          scope: scopes.join(' '),
        });
      }

      if (grantType === 'refresh_token') {
        const refreshToken = params.refresh_token ?? '';
        if (!refreshToken) {
          return c.json(
            { error: 'invalid_request', error_description: 'refresh_token is required' },
            400,
          );
        }
        const refreshHash = sha256Hex(refreshToken);
        const nextAccess = randToken('vmcp_at_', 32);
        const nextRefresh = randToken('vmcp_rt_', 32);

        const existing = await controlTx(sql, async (tx) => {
          const rows = await tx<
            {
              id: string;
              client_id: string | null;
              scopes: string[];
              resource: string | null;
              profile_id: string;
            }[]
          >`
            select id, client_id, scopes, resource, profile_id
            from mcp_tokens
            where refresh_hash = ${refreshHash}
              and kind = 'oauth'
              and revoked_at is null
              and (refresh_expires_at is null or refresh_expires_at > now())
          `;
          return rows[0] ?? null;
        });

        if (!existing) {
          return c.json(
            { error: 'invalid_grant', error_description: 'refresh_token is invalid or expired' },
            400,
          );
        }
        if (creds.clientId && existing.client_id && creds.clientId !== existing.client_id) {
          return c.json({ error: 'invalid_grant', error_description: 'client_id mismatch' }, 400);
        }
        if (existing.client_id) {
          const client = await resolveOAuthClient(existing.client_id);
          if (client && !verifyClientSecret(client, creds)) {
            return c.json(
              { error: 'invalid_client', error_description: 'client authentication failed' },
              401,
            );
          }
        }

        const rotated = await controlTx(sql, async (tx) => {
          const rows = await tx<{ id: string }[]>`
            update mcp_tokens
            set token_hash = ${sha256Hex(nextAccess)},
                token_prefix = ${nextAccess.slice(0, 14)},
                refresh_hash = ${sha256Hex(nextRefresh)},
                expires_at = now() + make_interval(secs => ${ACCESS_TOKEN_TTL_SEC}),
                refresh_expires_at = now() + make_interval(days => ${REFRESH_TOKEN_TTL_DAYS}),
                last_used_at = now()
            where id = ${existing.id} and refresh_hash = ${refreshHash} and revoked_at is null
            returning id
          `;
          return Boolean(rows[0]);
        });

        if (!rotated) {
          return c.json(
            { error: 'invalid_grant', error_description: 'refresh_token already rotated' },
            400,
          );
        }

        return c.json({
          access_token: nextAccess,
          token_type: 'Bearer',
          expires_in: ACCESS_TOKEN_TTL_SEC,
          refresh_token: nextRefresh,
          scope: existing.scopes.join(' '),
        });
      }

      return c.json(
        {
          error: 'unsupported_grant_type',
          error_description: 'use authorization_code or refresh_token',
        },
        400,
      );
    });

    // ── RFC 7009 Token Revocation ───────────────────────────────────────────
    app.post('/oauth/revoke', async (c) => {
      c.header('access-control-allow-origin', '*');
      c.header('cache-control', 'no-store');
      const params = await readTokenParams(c);
      const token = params.token ?? '';
      if (token && token.length <= 512) {
        const hash = sha256Hex(token);
        await controlTx(sql, async (tx) => {
          await tx`
            update mcp_tokens
            set revoked_at = now()
            where (token_hash = ${hash} or refresh_hash = ${hash}) and revoked_at is null
          `;
        });
      }
      return c.json({ ok: true });
    });

    // ── Staff Control API for MCP Personal Access Tokens & OAuth sessions ───
    app.get('/control/v1/mcp/tokens', async (c) => {
      deps.controlGate(c);
      c.header('cache-control', 'no-store');
      const includeRevoked = c.req.query('includeRevoked') === '1';
      const rows = await controlTx(
        sql,
        (tx) =>
          tx<
            {
              id: string;
              kind: 'pat' | 'oauth';
              label: string;
              client_id: string | null;
              token_prefix: string;
              scopes: string[];
              resource: string | null;
              profile_id: string;
              created_at: Date;
              last_used_at: Date | null;
              expires_at: Date | null;
              refresh_expires_at: Date | null;
              revoked_at: Date | null;
            }[]
          >`
          select id, kind, label, client_id, token_prefix, scopes, resource, profile_id,
                 created_at, last_used_at, expires_at, refresh_expires_at, revoked_at
          from mcp_tokens
          ${includeRevoked ? tx`` : tx`where revoked_at is null`}
          order by created_at desc
          limit 200
        `,
      );
      return c.json({
        envTokenConfigured: Boolean(mcpToken && mcpToken.length >= 16),
        tokens: rows.map((r) => ({
          id: r.id,
          kind: r.kind,
          label: r.label,
          clientId: r.client_id,
          tokenPrefix: r.token_prefix,
          scopes: r.scopes,
          resource: r.resource,
          profileId: r.profile_id,
          createdAt: r.created_at.toISOString(),
          lastUsedAt: r.last_used_at?.toISOString() ?? null,
          expiresAt: r.expires_at?.toISOString() ?? null,
          refreshExpiresAt: r.refresh_expires_at?.toISOString() ?? null,
          revokedAt: r.revoked_at?.toISOString() ?? null,
        })),
      });
    });

    app.post('/control/v1/mcp/tokens', async (c) => {
      deps.controlGate(c);
      const key = deps.requireIdemKey(c);
      const body = await bodyJson(c, 4_096);
      const label = str(body.label, 'label', 200).trim();
      if (!label) throw new HttpError(422, 'BAD_REQUEST', 'label is required', { field: 'label' });
      const scopes = parseScopes(body.scopes, [...MCP_SCOPES]);
      let expiresInDays: number | null = null;
      if (body.expiresInDays !== undefined && body.expiresInDays !== null) {
        const n = Number(body.expiresInDays);
        if (!Number.isInteger(n) || n < 1 || n > 3650) {
          throw new HttpError(422, 'BAD_REQUEST', 'expiresInDays must be an integer in [1, 3650]', {
            field: 'expiresInDays',
          });
        }
        expiresInDays = n;
      }

      const res = await claimControl(sql, `mcp-token:create:${key}`, async (tx) => {
        const rawToken = randToken('vmcp_pat_', 32);
        const id = crypto.randomUUID();
        const profileId = stableProfileId(`pat:${id}`, staffSecret || sessionSecret);
        const rows = await tx<{ created_at: Date; expires_at: Date | null }[]>`
          insert into mcp_tokens (
            id, kind, label, token_hash, token_prefix, scopes, profile_id, expires_at
          ) values (
            ${id}, 'pat', ${label}, ${sha256Hex(rawToken)}, ${rawToken.slice(0, 14)},
            ${scopes}, ${profileId},
            ${expiresInDays ? tx`now() + make_interval(days => ${expiresInDays})` : null}
          )
          returning created_at, expires_at
        `;
        return {
          status: 201,
          body: {
            token: rawToken,
            record: {
              id,
              kind: 'pat' as const,
              label,
              tokenPrefix: rawToken.slice(0, 14),
              scopes,
              profileId,
              createdAt: rows[0]!.created_at.toISOString(),
              expiresAt: rows[0]!.expires_at?.toISOString() ?? null,
            },
          },
        };
      });
      if (res.replayed) c.header('x-idempotent-replay', 'true');
      c.header('cache-control', 'no-store');
      return c.json(res.body, res.status as 201);
    });

    app.delete('/control/v1/mcp/tokens/:id', async (c) => {
      deps.controlGate(c);
      const id = uuidParam(c, 'id');
      const key = deps.requireIdemKey(c);
      const res = await claimControl(sql, `mcp-token:revoke:${id}:${key}`, async (tx) => {
        const rows = await tx<{ id: string }[]>`
          update mcp_tokens set revoked_at = now()
          where id = ${id} and revoked_at is null
          returning id
        `;
        if (!rows[0]) {
          const exists = await tx<{ id: string }[]>`select id from mcp_tokens where id = ${id}`;
          if (!exists[0]) throw new HttpError(404, 'TOKEN_NOT_FOUND', 'mcp token not found');
        }
        return { status: 200, body: { ok: true, id } };
      });
      if (res.replayed) c.header('x-idempotent-replay', 'true');
      return c.json(res.body);
    });
  }

  return {
    authenticateMcpRequest,
    wwwAuthenticate,
    mountOAuthRoutes,
    isUuid: (v: string) => UUID_RE.test(v),
  };
}
