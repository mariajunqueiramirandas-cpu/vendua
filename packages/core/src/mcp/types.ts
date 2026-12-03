export type McpScope = 'crm:read' | 'crm:write' | 'crm:admin';

export const MCP_SCOPES: readonly McpScope[] = ['crm:read', 'crm:write', 'crm:admin'];

export const SUPPORTED_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
] as const;

export type McpProtocolVersion = (typeof SUPPORTED_PROTOCOL_VERSIONS)[number];

export interface McpAuthContext {
  kind: 'oauth' | 'pat' | 'env';
  tokenId: string | null;
  label: string;
  clientId: string | null;
  profileId: string;
  scopes: McpScope[];
  resource: string | null;
}

export interface JsonSchemaObject {
  $schema?: string;
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface McpToolAnnotations {
  title?: string | undefined;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolResult {
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown> | undefined;
  isError?: boolean | undefined;
}

export interface ControlRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' | undefined;
  query?: Record<string, string | number | boolean | undefined | null> | undefined;
  body?: unknown;
  rawBody?: string | Uint8Array | undefined;
  contentType?: string | undefined;
  headers?: Record<string, string> | undefined;
  idempotencyKey?: string | undefined;
}

export interface ControlClient {
  /** Dispatches an authenticated in-process request to `/control/v1<path>`. */
  request<T = unknown>(path: string, opts?: ControlRequestOptions): Promise<T>;
}

export interface McpToolContext {
  control: ControlClient;
  auth: McpAuthContext;
}

export interface McpToolDefinition {
  name: string;
  title: string;
  description: string;
  scope: McpScope;
  inputSchema: JsonSchemaObject;
  outputSchema?: JsonSchemaObject;
  annotations: McpToolAnnotations;
  _meta?: Record<string, unknown>;
  handler: (args: Record<string, unknown>, ctx: McpToolContext) => Promise<McpToolResult>;
}

export interface McpResourceDefinition {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  scope: McpScope;
  read: (ctx: McpToolContext) => Promise<string>;
}

export interface McpPromptArgument {
  name: string;
  description: string;
  required?: boolean;
}

export interface McpPromptDefinition {
  name: string;
  title: string;
  description: string;
  arguments?: McpPromptArgument[];
  render: (
    args: Record<string, string>,
  ) => { role: 'user' | 'assistant'; content: { type: 'text'; text: string } }[];
}

export class McpToolError extends Error {
  constructor(
    public code: string,
    message: string,
    public status?: number,
    public details?: unknown,
  ) {
    super(message);
  }
}

export function okResult(data: unknown, summary?: string): McpToolResult {
  const structured =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : { result: data };
  const text = summary
    ? `${summary}\n\n${JSON.stringify(structured, null, 2)}`
    : JSON.stringify(structured, null, 2);
  return {
    content: [{ type: 'text', text }],
    structuredContent: structured,
    isError: false,
  };
}

export function errorResult(message: string, details?: Record<string, unknown>): McpToolResult {
  const payload = details ? { error: message, ...details } : { error: message };
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    isError: true,
  };
}

export function hasScope(auth: McpAuthContext, required: McpScope): boolean {
  if (auth.scopes.includes('crm:admin')) return true;
  if (required === 'crm:read') {
    return auth.scopes.includes('crm:read') || auth.scopes.includes('crm:write');
  }
  return auth.scopes.includes(required);
}

/** Ensures a non-empty string argument within max length. */
export function reqStr(args: Record<string, unknown>, key: string, max = 500): string {
  const v = args[key];
  if (typeof v !== 'string' || !v.trim()) {
    throw new McpToolError('BAD_REQUEST', `${key} is required and must be a non-empty string`);
  }
  if (v.length > max) {
    throw new McpToolError('BAD_REQUEST', `${key} exceeds maximum length of ${max}`);
  }
  return v.trim();
}

export function optStr(args: Record<string, unknown>, key: string, max = 500): string | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') {
    throw new McpToolError('BAD_REQUEST', `${key} must be a string`);
  }
  if (v.length > max) {
    throw new McpToolError('BAD_REQUEST', `${key} exceeds maximum length of ${max}`);
  }
  return v;
}

export function optBool(args: Record<string, unknown>, key: string): boolean | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'boolean') {
    throw new McpToolError('BAD_REQUEST', `${key} must be a boolean`);
  }
  return v;
}

export function optNum(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new McpToolError('BAD_REQUEST', `${key} must be a finite number`);
  }
  return v;
}

export function optIdem(args: Record<string, unknown>): string | undefined {
  return optStr(args, 'idempotencyKey', 180);
}

export function pickDefined(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}
