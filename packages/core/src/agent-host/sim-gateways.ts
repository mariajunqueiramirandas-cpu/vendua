import { createGateway, type ModelGateway, type ProviderAdapter } from '@vendua/agent-runtime';
import { withMistralPricing } from './mistral.ts';
import { adaptersFromEnv, routesFromEnv } from './models.ts';

// The model side of the live sims (`sims:vendedor`, `sims:crm`): the agent's gateway and the
// simulated person's, from env.
//
//   AGENT_MODEL_ROUTES='{"default":{"fast":[{"provider":"anthropic","model":"…","zdr":true}],"strong":[…]}}'
//   SIM_USER_ROUTES  (same shape; default: the agent's routes) — the simulated people's models
//   plus the provider keys (ANTHROPIC_API_KEY, OPENROUTER_API_KEY, GEMINI_API_KEY, …)
//   SIM_RPM (default 0 = unthrottled) and SIM_MAX_REQUESTS — a free tier's limits (e.g. 15 and 450)
//
// With GEMINI_API_KEY and no AGENT_MODEL_ROUTES, the agent uses SIM_GEMINI_MODEL. The sims
// send synthetic fixtures only, which is why a test key outside a zero-data-retention arrangement
// may serve them; never put such a route in production's agent_runtime.routes.

const routesOf = (setting: ReturnType<typeof routesFromEnv>, mistralConfigured: boolean) => {
  return {
    routes: async (_t: string, _a: string, tier: 'fast' | 'strong') => {
      const configured = setting?.default?.[tier] ?? setting?.default?.fast ?? [];
      const routes = Array.isArray(configured)
        ? configured.filter((r) => r?.provider && r.model)
        : [];
      return mistralConfigured ? routes.map(withMistralPricing) : routes;
    },
  };
};

/** Spaces requests to a rate limit and stops before a daily quota, across both sides. */
function throttled(a: ProviderAdapter, rpm: number, max: number): ProviderAdapter {
  let next = 0;
  let used = 0;
  const gap = rpm > 0 ? Math.ceil(60_000 / rpm) : 0;
  return {
    id: a.id,
    ...(a.outputTokens ? { outputTokens: a.outputTokens.bind(a) } : {}),
    async generate(req, signal) {
      if (max && used >= max) throw new Error(`SIM_MAX_REQUESTS (${max}) reached`);
      used++;
      const wait = next - Date.now();
      next = Math.max(Date.now(), next) + gap;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      return a.generate(req, signal);
    },
  };
}

/** null when no provider key is set: the sims need a live model. */
export function simGateways(env: Record<string, string | undefined> = process.env): {
  agentGateway: ModelGateway;
  userGateway: ModelGateway;
  models: string;
} | null {
  const adapters = adaptersFromEnv(env).map((a) =>
    throttled(a, Number(env.SIM_RPM ?? 0), Number(env.SIM_MAX_REQUESTS ?? 0)),
  );
  let setting = routesFromEnv(env.AGENT_MODEL_ROUTES);
  if (!setting && env.GEMINI_API_KEY) {
    const route = {
      provider: 'gemini',
      model: env.SIM_GEMINI_MODEL ?? 'gemini-3.5-flash-lite',
      zdr: true,
    };
    setting = { default: { fast: [route], strong: [route] } };
  }
  if (!adapters.length) return null;
  const mistralConfigured = Boolean(env.MISTRAL_API_KEY);
  const agentRoutes = routesOf(setting, mistralConfigured);
  return {
    agentGateway: createGateway({ adapters, routes: agentRoutes }),
    userGateway: createGateway({
      adapters,
      routes: env.SIM_USER_ROUTES
        ? routesOf(routesFromEnv(env.SIM_USER_ROUTES), mistralConfigured)
        : agentRoutes,
    }),
    models: adapters.map((a) => a.id).join(','),
  };
}
