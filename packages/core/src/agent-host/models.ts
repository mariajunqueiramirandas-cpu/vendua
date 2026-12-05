import {
  createGateway,
  openAiCompatibleAdapter,
  type ModelGateway,
  type ModelRoute,
  type ProviderAdapter,
  type RouteResolver,
  type Tier,
} from '@vendua/agent-runtime';
import { controlTx } from '../modules/control.ts';
import { ANTHROPIC_MODEL, ANTHROPIC_PRICING, isEffort } from '../platform/anthropic.ts';
import type { Sql } from '../platform/db.ts';
import { anthropicAdapter } from './anthropic.ts';
import { mistralAdapter, withMistralPricing } from './mistral.ts';

/**
 * Model routes, set by staff in `control_settings` key `agent_runtime.routes`:
 *   { "default": { "fast": [route…], "strong": [route…] },
 *     "agents":  { "<agentId>": { "fast": […] } },
 *     "tenants": { "<tenantId>": { "strong": […] } } }
 * The most specific list supplies the routes in fallback order.
 * A route is { provider, model, zdr, endpoint?, effort?, pricing?, timeoutMs? }. `zdr`
 * (zero data retention) is staff's per-route choice since 2026-10-05 (default on in the CRM):
 * OpenRouter enforces it per request when on; on a direct provider it's the account's contract.
 * With no setting, `AGENT_MODEL_ROUTES` (same JSON) is the fallback.
 */
type TierRoutes = Partial<Record<Tier, ModelRoute[]>>;
interface RoutesSetting {
  default?: TierRoutes;
  agents?: Record<string, TierRoutes>;
  tenants?: Record<string, TierRoutes>;
}

const CACHE_MS = 30_000;

export function routesFrom(
  setting: RoutesSetting,
  tenantId: string,
  agentId: string,
  tier: Tier,
  mistralConfigured = false,
): ModelRoute[] {
  const list =
    setting.tenants?.[tenantId]?.[tier] ??
    setting.agents?.[agentId]?.[tier] ??
    setting.default?.[tier];
  return (Array.isArray(list) ? list : [])
    .filter(
      (r) =>
        r &&
        typeof r.provider === 'string' &&
        typeof r.model === 'string' &&
        // AGENT_MODEL_ROUTES never goes through validateSetting: a route that doesn't say whether
        // it wants zero retention isn't guessed at
        typeof r.zdr === 'boolean' &&
        (r.endpoint === undefined || typeof r.endpoint === 'string'),
    )
    .map((r) => {
      const { effort, ...rest } = r;
      if (r.provider !== 'anthropic') return mistralConfigured ? withMistralPricing(rest) : rest;
      // the adapter runs ANTHROPIC_MODEL whatever the route says: price the estimate by it too
      return {
        ...rest,
        model: ANTHROPIC_MODEL,
        pricing: ANTHROPIC_PRICING,
        ...(isEffort(effort) ? { effort } : {}),
      };
    });
}

export function routesFromEnv(raw: string | undefined): RoutesSetting | null {
  try {
    const value = JSON.parse(raw ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length
      ? (value as RoutesSetting)
      : null;
  } catch {
    return null;
  }
}

export function settingRoutes(
  sql: Sql,
  env: Record<string, string | undefined> = process.env,
): RouteResolver {
  let cached: { at: number; value: RoutesSetting } | null = null;
  return {
    async routes(tenantId, agentId, tier) {
      if (!cached || Date.now() - cached.at > CACHE_MS) {
        const rows = await controlTx(
          sql,
          (tx) => tx<{ value: RoutesSetting }[]>`
          select value from control_settings where key = 'agent_runtime.routes'`,
        );
        cached = {
          at: Date.now(),
          value: rows[0]?.value ?? routesFromEnv(env.AGENT_MODEL_ROUTES) ?? {},
        };
      }
      return routesFrom(cached.value, tenantId, agentId, tier, Boolean(env.MISTRAL_API_KEY));
    },
  };
}

/** Provider adapters for the keys this process has. ZDR is per route, not per adapter. */
export function adaptersFromEnv(
  env: Record<string, string | undefined> = process.env,
): ProviderAdapter[] {
  const out: ProviderAdapter[] = [];
  if (env.ANTHROPIC_API_KEY) out.push(anthropicAdapter({ apiKey: env.ANTHROPIC_API_KEY }));
  if (env.OPENROUTER_API_KEY)
    out.push(
      openAiCompatibleAdapter({
        id: 'openrouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: env.OPENROUTER_API_KEY,
        // never a provider that trains on what Duá sends; a `zdr` route also only endpoints with a
        // zero-data-retention policy
        extraBody: { provider: { data_collection: 'deny' } },
        zdrBody: { provider: { zdr: true, data_collection: 'deny' } },
        // a pinned route means that endpoint: the route list is the fallback chain, not OpenRouter's
        endpointBody: (tag) => ({ provider: { order: [tag], allow_fallbacks: false } }),
        cacheMarkers: true,
      }),
    );
  if (env.OPENAI_API_KEY)
    out.push(
      openAiCompatibleAdapter({
        id: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: env.OPENAI_API_KEY,
        maxTokensField: 'max_completion_tokens',
      }),
    );
  if (env.GEMINI_API_KEY)
    out.push(
      openAiCompatibleAdapter({
        id: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        apiKey: env.GEMINI_API_KEY,
      }),
    );
  if (env.MISTRAL_API_KEY) out.push(mistralAdapter(env.MISTRAL_API_KEY));
  return out;
}

export function hostGateway(
  sql: Sql,
  adapters: ProviderAdapter[] = adaptersFromEnv(),
): ModelGateway {
  return createGateway({ adapters, routes: settingRoutes(sql) });
}
