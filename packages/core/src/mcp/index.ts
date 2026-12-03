import type { Context, Hono } from 'hono';
import type { Sql } from '../platform/db.ts';
import { createMcpAuth } from './auth.ts';
import { createInternalControlClient, mountMcpTransport } from './server.ts';

export { ALL_CRM_MCP_TOOLS } from './server.ts';
export type { McpAuthContext, McpScope, McpToolDefinition } from './types.ts';

export interface MountCrmMcpDeps {
  app: Hono<any>;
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
  markInternalRequest: (req: Request) => void;
  cimdFetch?: typeof fetch | undefined;
}

/**
 * Mounts the full Venduá CRM MCP server:
 * - OAuth 2.1 + PKCE S256 + DCR + CIMD discovery and endpoints (`/.well-known/*`, `/oauth/*`)
 * - Revocable Personal Access Token management (`/control/v1/mcp/tokens`)
 * - Streamable HTTP MCP transport (`/mcp`) for Meta Muse, OpenAI dots, ChatGPT, Claude, Cursor, etc.
 */
export function mountCrmMcp(deps: MountCrmMcpDeps): void {
  const auth = createMcpAuth({
    sql: deps.sql,
    sessionSecret: deps.sessionSecret,
    staffSecret: deps.staffSecret,
    mcpToken: deps.mcpToken,
    crmHost: deps.crmHost,
    trustProxy: deps.trustProxy,
    proxyHops: deps.proxyHops,
    staffGuessGate: deps.staffGuessGate,
    controlGate: deps.controlGate,
    requireIdemKey: deps.requireIdemKey,
    cimdFetch: deps.cimdFetch,
  });

  const control = createInternalControlClient({
    app: deps.app,
    staffSecret: deps.staffSecret,
    markInternalRequest: deps.markInternalRequest,
  });

  auth.mountOAuthRoutes(deps.app);
  mountMcpTransport({
    app: deps.app,
    control,
    authenticateMcpRequest: auth.authenticateMcpRequest,
    wwwAuthenticate: auth.wwwAuthenticate,
  });
}
