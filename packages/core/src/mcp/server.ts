import type { Context, Hono } from 'hono';
import {
  McpToolError,
  SUPPORTED_PROTOCOL_VERSIONS,
  errorResult,
  hasScope,
  type ControlClient,
  type ControlRequestOptions,
  type McpAuthContext,
  type McpProtocolVersion,
  type McpToolDefinition,
} from './types.ts';
import { coreTools } from './tools-core.ts';
import { agentTools } from './tools-agent.ts';
import { storeTools } from './tools-stores.ts';
import { opsTools } from './tools-ops.ts';
import { crmPrompts, crmResources } from './resources.ts';

const SERVER_NAME = 'vendua-crm';
const SERVER_VERSION = '1.0.0';
const MAX_MCP_BODY_BYTES = 16 * 1024 * 1024; // allows base64 PDF catalog uploads

// First 512 chars are self-contained per OpenAI MCP best practices.
const SERVER_INSTRUCTIONS =
  'Venduá CRM MCP server. Start read-only: inspect leads with crm_get_lead_dossier, the full funnel with crm_get_pipeline_overview, and the sales AI with crm_get_agent_status before mutating state. ' +
  'Prefer crm_draft_message over crm_send_message unless the user explicitly asks to send live; crm_send_message and crm_approve_message contact external leads immediately. ' +
  'For demo stores: verify slug (crm_check_store_slug) and plan (crm_list_billing), create with crm_create_demo_store, then optionally import/apply a menu via crm_start_catalog_import.';

export const ALL_CRM_MCP_TOOLS: readonly McpToolDefinition[] = [
  ...coreTools,
  ...agentTools,
  ...storeTools,
  ...opsTools,
];

const TOOL_BY_NAME = new Map<string, McpToolDefinition>(ALL_CRM_MCP_TOOLS.map((t) => [t.name, t]));

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

function rpcOk(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

function rpcErr(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message, ...(data !== undefined ? { data } : {}) } };
}

function negotiateVersion(requested: unknown): McpProtocolVersion {
  if (
    typeof requested === 'string' &&
    (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
  ) {
    return requested as McpProtocolVersion;
  }
  return SUPPORTED_PROTOCOL_VERSIONS[0];
}

/** Creates an in-process ControlClient that dispatches directly to Hono's `/control/v1/*` routes. */
export function createInternalControlClient(opts: {
  app: Hono<any>;
  staffSecret: string;
  markInternalRequest: (req: Request) => void;
}): ControlClient {
  return {
    async request<T = unknown>(path: string, reqOpts: ControlRequestOptions = {}): Promise<T> {
      const method = reqOpts.method ?? 'GET';
      const normalizedPath = path.startsWith('/') ? path : `/${path}`;
      const url = new URL(`http://internal.vendua/control/v1${normalizedPath}`);
      if (reqOpts.query) {
        for (const [k, v] of Object.entries(reqOpts.query)) {
          if (v !== undefined && v !== null && v !== '') {
            url.searchParams.set(k, String(v));
          }
        }
      }

      const headers = new Headers(reqOpts.headers);
      headers.set('x-vendua-control', opts.staffSecret);
      if (method !== 'GET') {
        headers.set('idempotency-key', reqOpts.idempotencyKey ?? `mcp:${crypto.randomUUID()}`);
      }

      let body: string | Uint8Array | undefined;
      if (reqOpts.rawBody !== undefined) {
        body = reqOpts.rawBody;
        headers.set('content-type', reqOpts.contentType ?? 'application/octet-stream');
      } else if (reqOpts.body !== undefined) {
        body = JSON.stringify(reqOpts.body);
        headers.set('content-type', reqOpts.contentType ?? 'application/json');
      } else if (method !== 'GET' && method !== 'DELETE') {
        body = '{}';
        headers.set('content-type', 'application/json');
      }

      const request = new Request(url.toString(), {
        method,
        headers,
        ...(body !== undefined ? { body: body as string } : {}),
      });
      opts.markInternalRequest(request);

      const res = await opts.app.request(request);
      const ct = (res.headers.get('content-type') ?? '').toLowerCase();
      const parsed = ct.includes('application/json')
        ? await res.json().catch(() => ({}))
        : await res.text();

      if (!res.ok) {
        const errObj =
          parsed && typeof parsed === 'object'
            ? (parsed as { error?: { code?: string; message?: string; details?: unknown } }).error
            : undefined;
        throw new McpToolError(
          errObj?.code ?? `HTTP_${res.status}`,
          errObj?.message ?? (typeof parsed === 'string' && parsed ? parsed : res.statusText),
          res.status,
          errObj?.details,
        );
      }

      return parsed as T;
    },
  };
}

export function mountMcpTransport(opts: {
  app: Hono<any>;
  control: ControlClient;
  authenticateMcpRequest: (c: Context) => Promise<McpAuthContext | null>;
  wwwAuthenticate: (c: Context, scope?: string, error?: string) => string;
}): void {
  const { app, control, authenticateMcpRequest, wwwAuthenticate } = opts;

  const setCors = (c: Context) => {
    c.header('access-control-allow-origin', '*');
    c.header(
      'access-control-expose-headers',
      'Mcp-Session-Id, MCP-Protocol-Version, WWW-Authenticate',
    );
  };

  app.options('/mcp', (c) => {
    setCors(c);
    c.header('access-control-allow-methods', 'POST, GET, DELETE, OPTIONS');
    c.header(
      'access-control-allow-headers',
      'Content-Type, Accept, Authorization, X-API-Key, Mcp-Session-Id, MCP-Protocol-Version',
    );
    return c.body(null, 204);
  });

  app.get('/mcp', async (c) => {
    setCors(c);
    const auth = await authenticateMcpRequest(c);
    if (!auth) {
      c.header('www-authenticate', wwwAuthenticate(c));
      return c.json(
        { error: 'unauthorized', message: 'Bearer token or OAuth 2.1 access token required' },
        401,
      );
    }
    // Stateless Streamable HTTP server does not keep unsolicited server-to-client SSE streams open.
    c.header('allow', 'POST, DELETE, OPTIONS');
    return c.json(
      {
        error: 'method_not_allowed',
        message: 'Use POST /mcp for JSON-RPC Streamable HTTP requests.',
      },
      405,
    );
  });

  app.delete('/mcp', (c) => {
    setCors(c);
    return c.body(null, 204);
  });

  async function handleRpcMessage(
    msg: JsonRpcRequest,
    auth: McpAuthContext,
  ): Promise<JsonRpcResponse | null> {
    const isNotification = msg.id === undefined;
    const id = msg.id ?? null;

    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return isNotification ? null : rpcErr(id, -32600, 'Invalid Request');
    }

    const params =
      msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
        ? (msg.params as Record<string, unknown>)
        : {};

    switch (msg.method) {
      case 'initialize': {
        const protocolVersion = negotiateVersion(params.protocolVersion);
        return rpcOk(id, {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: {
            name: SERVER_NAME,
            version: SERVER_VERSION,
          },
          instructions: SERVER_INSTRUCTIONS,
        });
      }

      case 'notifications/initialized':
      case 'notifications/cancelled':
      case 'notifications/roots/list_changed':
        return null;

      case 'ping':
        return rpcOk(id, {});

      case 'tools/list': {
        const tools = ALL_CRM_MCP_TOOLS.filter((t) => hasScope(auth, t.scope)).map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
          ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}),
          annotations: { title: t.title, ...t.annotations },
          securitySchemes: [{ type: 'oauth2', scopes: [t.scope] }],
          ...(t._meta ? { _meta: t._meta } : {}),
        }));
        return rpcOk(id, { tools });
      }

      case 'tools/call': {
        const name = typeof params.name === 'string' ? params.name : '';
        const tool = TOOL_BY_NAME.get(name);
        if (!tool) {
          return rpcErr(id, -32602, `Unknown tool: ${name}`);
        }
        if (!hasScope(auth, tool.scope)) {
          return rpcOk(
            id,
            errorResult(`Insufficient scope: tool '${tool.name}' requires '${tool.scope}'.`, {
              code: 'INSUFFICIENT_SCOPE',
              requiredScope: tool.scope,
              grantedScopes: auth.scopes,
            }),
          );
        }
        const toolArgs =
          params.arguments &&
          typeof params.arguments === 'object' &&
          !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {};
        try {
          const result = await tool.handler(toolArgs, { control, auth });
          return rpcOk(id, result);
        } catch (err) {
          if (err instanceof McpToolError) {
            return rpcOk(
              id,
              errorResult(err.message, {
                code: err.code,
                ...(err.status !== undefined ? { status: err.status } : {}),
                ...(err.details !== undefined ? { details: err.details } : {}),
              }),
            );
          }
          const message = err instanceof Error ? err.message : 'Unexpected tool error';
          return rpcOk(id, errorResult(message, { code: 'INTERNAL_ERROR' }));
        }
      }

      case 'resources/list': {
        const resources = crmResources
          .filter((r) => hasScope(auth, r.scope))
          .map((r) => ({
            uri: r.uri,
            name: r.name,
            description: r.description,
            mimeType: r.mimeType,
          }));
        return rpcOk(id, { resources });
      }

      case 'resources/templates/list':
        return rpcOk(id, { resourceTemplates: [] });

      case 'resources/read': {
        const uri = typeof params.uri === 'string' ? params.uri : '';
        const resource = crmResources.find((r) => r.uri === uri);
        if (!resource) {
          return rpcErr(id, -32002, `Resource not found: ${uri}`);
        }
        if (!hasScope(auth, resource.scope)) {
          return rpcErr(
            id,
            -32001,
            `Insufficient scope for resource ${uri} (requires ${resource.scope})`,
          );
        }
        const text = await resource.read({ control, auth });
        return rpcOk(id, {
          contents: [{ uri: resource.uri, mimeType: resource.mimeType, text }],
        });
      }

      case 'prompts/list': {
        const prompts = crmPrompts.map((p) => ({
          name: p.name,
          title: p.title,
          description: p.description,
          ...(p.arguments ? { arguments: p.arguments } : {}),
        }));
        return rpcOk(id, { prompts });
      }

      case 'prompts/get': {
        const name = typeof params.name === 'string' ? params.name : '';
        const prompt = crmPrompts.find((p) => p.name === name);
        if (!prompt) {
          return rpcErr(id, -32602, `Unknown prompt: ${name}`);
        }
        const rawArgs =
          params.arguments &&
          typeof params.arguments === 'object' &&
          !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {};
        const stringArgs: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawArgs)) {
          if (typeof v === 'string') stringArgs[k] = v;
        }
        for (const arg of prompt.arguments ?? []) {
          if (arg.required && !stringArgs[arg.name]?.trim()) {
            return rpcErr(id, -32602, `Missing required prompt argument: ${arg.name}`);
          }
        }
        return rpcOk(id, {
          description: prompt.description,
          messages: prompt.render(stringArgs),
        });
      }

      default:
        return isNotification ? null : rpcErr(id, -32601, `Method not found: ${msg.method}`);
    }
  }

  app.post('/mcp', async (c) => {
    setCors(c);
    c.header('cache-control', 'no-store');

    const auth = await authenticateMcpRequest(c);
    if (!auth) {
      c.header('www-authenticate', wwwAuthenticate(c));
      return c.json(
        {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32001,
            message: 'Unauthorized — authenticate via OAuth 2.1 or Authorization: Bearer <token>',
          },
        },
        401,
      );
    }

    const contentLength = Number(c.req.header('content-length') ?? 0);
    if (contentLength > MAX_MCP_BODY_BYTES) {
      return c.json(rpcErr(null, -32600, 'Request payload too large'), 413);
    }
    const raw = await c.req.text();
    if (Buffer.byteLength(raw) > MAX_MCP_BODY_BYTES) {
      return c.json(rpcErr(null, -32600, 'Request payload too large'), 413);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return c.json(rpcErr(null, -32700, 'Parse error: invalid JSON'), 400);
    }

    const protocolHeader = negotiateVersion(c.req.header('mcp-protocol-version'));
    c.header('mcp-protocol-version', protocolHeader);

    const isBatch = Array.isArray(parsed);
    const messages: unknown[] = isBatch ? (parsed as unknown[]) : [parsed];
    if (!messages.length || messages.length > 50) {
      return c.json(rpcErr(null, -32600, 'Invalid Request batch size'), 400);
    }

    const responses: JsonRpcResponse[] = [];
    for (const item of messages) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        responses.push(rpcErr(null, -32600, 'Invalid Request'));
        continue;
      }
      const res = await handleRpcMessage(item as JsonRpcRequest, auth);
      if (res) responses.push(res);
    }

    // Pure notifications return 202 Accepted with no body per MCP Streamable HTTP spec.
    if (responses.length === 0) {
      return c.body(null, 202);
    }

    const payload = isBatch ? responses : responses[0]!;
    const accept = (c.req.header('accept') ?? '').toLowerCase();
    const wantsSseOnly =
      accept.includes('text/event-stream') &&
      !accept.includes('application/json') &&
      !accept.includes('*/*');

    if (wantsSseOnly) {
      const sse = `event: message\ndata: ${JSON.stringify(payload)}\n\n`;
      return new Response(sse, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          'mcp-protocol-version': protocolHeader,
          'access-control-allow-origin': '*',
          'access-control-expose-headers': 'Mcp-Session-Id, MCP-Protocol-Version, WWW-Authenticate',
        },
      });
    }

    return c.json(payload, 200);
  });
}
