import { createHmac, randomUUID } from 'node:crypto';
import { planHas } from './modules/billing/plans.ts';
import { signupReadiness, type SignupReadiness } from './modules/billing/signup-gate.ts';
import {
  agentSettingTx,
  automationAllowedTx,
  explainAutonomyTx,
  JOB_KINDS,
  patchAgentSetting,
  RESET_INSTRUCTION_SCOPES,
  resetAgentInstructions,
  type AgentSettingPatch,
  type ResetInstructionsScope,
} from './crm/policy.ts';
import type { JsonObject } from '@vendua/agent-runtime';
import {
  CRM_DISCOVERY_ID,
  CRM_STRATEGIST_ID,
  HUNT_SUBJECT,
  requestBoardTx,
  requestLeadTx,
  REVIEW_ID,
  REVIEW_SUBJECT,
} from './crm/dispatch.ts';
import { listRoutines } from './crm/scheduler.ts';
import { leadOverCostCapTx } from './crm/turns.ts';
import { cancelWakeup, dropLeadMailTx, listWakeups } from './crm/agenda.ts';
import { existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { cors } from 'hono/cors';
import type { Sql } from './platform/db.ts';
import { withTenant } from './platform/db.ts';
import { storeOrigin } from './platform/store-origin.ts';
import {
  HttpError,
  errorJson,
  idempotency,
  mintSessionToken,
  bodyJson,
  boundedText,
  parseJsonObject,
  rateLimit,
  sessionCartId,
  str,
  requestLogger,
  tenantMiddleware,
  uuidParam,
  UUID_RE,
  verifySessionToken,
  clientIp,
  constantTimeEqual,
  knownOrigin,
} from './platform/http.ts';
import { keyedGate } from './platform/keyed-gate.ts';
import { TenantResolver, type Tenant } from './platform/tenancy.ts';
import {
  CONTROL_SESSION_DAYS,
  createControlSession,
  revokeControlSession,
  touchControlSession,
} from './modules/control-sessions.ts';
import { getCatalogView, getProduct, getProductById } from './modules/catalog.ts';
import {
  deriveStatus,
  instagramHandle,
  pickupMinOrderCents,
  upcomingSpecialDays,
  whatsappDigits,
  type StoreSettingsRow,
} from './modules/store.ts';
import { parseCustomText, quoteCustomText } from './modules/customization.ts';
import { normalizeStaff } from './modules/staff-config.ts';
import { composeNotices, type PageMeta, type SurfacesEnvelope } from './modules/notices.ts';
import {
  addItem,
  assertCartOpen,
  loadCartView,
  loadStoreSettings,
  loadZoneRows,
  MAX_OPTION_PICKS,
  distancePricingOf,
  parseItemNote,
  priceLine,
  quoteInput,
  storeCoords,
} from './modules/cart.ts';
import {
  createCartTx,
  editLineTx,
  parseDeliveryInput,
  quoteDeliveryTx,
  removeLineTx,
  setDeliveryTx,
} from './modules/cart-ops.ts';
import { preordersWhileClosed, validateCheckoutShape } from './modules/checkout.ts';
import {
  loadOrderView,
  orderVersion,
  readStorefrontOrder,
  storefrontOrderAccess,
  TERMINAL_STATES,
} from './modules/orders.ts';
import { placeOrderTx } from './modules/place-order.ts';
import { checkoutAnalyticsHeader } from './modules/analytics-source.ts';
import { readTableToken, tableForToken } from './modules/pdv/qr.ts';
import { parseSelections } from './modules/combos.ts';
import {
  mintCustomerToken,
  normalizePhone,
  parseLoyalty,
  resolveCustomer,
  verifyCustomerToken,
} from './modules/customer.ts';
import {
  distanceFeeCents,
  validCoords,
  viaCep,
  zoneMinFeeCents,
  type CepLookup,
} from './modules/geo.ts';
import {
  mapTilesFromEnv,
  nominatimGeocoder,
  photonPlaces,
  type Geocoder,
  type MapTiles,
  type PlaceSearch,
} from './modules/geocode.ts';
import { orsRouter, routeQuoter, type Router } from './modules/routing.ts';
import { OrderHub } from './modules/order-live.ts';
import { pixPayload, type PixKeyType } from './modules/pix.ts';
import { bookableDates } from './modules/preorder.ts';
import { mountWebChat, webChatProfile } from './vendedor/web-chat.ts';
import { mediaProviders } from './vendedor/media.ts';
import { hostGateway } from './agent-host/models.ts';
import type { CopilotMediaDeps } from './admin/context.ts';
import { cartReminderOffered, mountCartReminder } from './modules/cart-reminder.ts';
import { mountUsualReminder, usualReminderOffered } from './modules/usual-reminder.ts';
import { mountParty } from './modules/party.ts';
import { mountShopperPlans } from './modules/shopper-plans.ts';
import { deliveryPaused } from './modules/freio.ts';
import { MAX_WATCHERS_PER_ORDER, mountCommerce } from './modules/commerce-routes.ts';
import {
  agentGoal,
  bulkLeadPatch,
  bulkUpdateLeads,
  deleteLead,
  exportLeadsCsv,
  findDuplicates,
  getLeadDetail,
  importLeads,
  insertLeadTx,
  leadInsert,
  leadPatch,
  leadSort,
  leadState,
  leadStats,
  listLeads,
  mountSavedViews,
  parseLeadsCsv,
  segmentStats,
  updateLead,
  type Lead,
  type LeadState,
} from './modules/leads.ts';
import {
  ACTIVITY_KINDS,
  addActivity,
  createTask,
  deleteTask,
  listActivities,
  listTasks,
  patchTask,
  taskDueAt,
  taskPatch,
  type ActivityKind,
} from './modules/activities.ts';
import {
  approveMessage,
  channel,
  composeMessage,
  getThread,
  listDrafts,
  listThreads,
  rejectMessage,
  setThreadAgent,
  threadsForLead,
  ensureThread,
  isSendChannel,
  type Channel,
} from './modules/threads.ts';
import {
  DEFAULT_GUARDRAILS,
  getGuardrails,
  getIntegration,
  getPitch,
  getSettingTx,
  integrationKind,
  listIntegrations,
  listSettings,
  putSetting,
  upsertIntegration,
  validateSetting,
  type Guardrails,
  type IntegrationKind,
} from './modules/integrations.ts';
import {
  createMemoryItem,
  deleteLeadFact,
  deleteMemoryItem,
  listLeadFacts,
  listMemoryItems,
  memoryScope,
  patchMemoryItem,
  putLeadFact,
} from './modules/agent-memory.ts';
import { claimControl, controlIdemKey, controlTx, inControlRoute } from './modules/control.ts';
import { controlSse } from './modules/control-sse.ts';
import { emitControlEvent } from './modules/control-events.ts';
import { pipelineForecast, snapshotPipelineTx } from './modules/forecast.ts';
import { channelHealth } from './modules/channel-health.ts';
import { agentMetrics } from './modules/agent-metrics.ts';
import {
  availableSlots,
  bookBusyWindows,
  bookMeeting,
  bookMeetingTx,
  bookingLink,
  cancelByLead,
  ensureMeetingEffects,
  listMeetings,
  meetingJson,
  meetingsStatus,
  nextMeetingForLead,
  parseBookInput,
  patchMeeting,
  verifyBookingToken,
  type MeetingRow,
} from './modules/meetings.ts';
import { BOOKING_PAGE } from './modules/booking-page.ts';
import * as rooms from './modules/rooms.ts';
import { ingestInbound } from './crm/inbound.ts';
import { ingestResendEvent, svixHeaders, svixVerified } from './crm/channels/email-inbound.ts';
import { LOADER_JS } from '@vendua/loader';
import { currentTemplatesTx, currentTokensTx, opsTx } from './modules/storefront-platform.ts';
import { mountStorefrontPlatform } from './modules/storefront-routes.ts';
import { log } from './platform/log.ts';
import { validAdminPhone, whatsappOtpSender, type OtpSender } from './admin/auth.ts';
import type { AdminApp } from './admin/context.ts';
import { AdminHub } from './admin/live.ts';
import { PresenceTracker } from './modules/presence.ts';
import {
  MAX_STOREFRONT_STREAMS,
  MAX_STREAMS_PER_IP,
  liveSlots,
  mountStorefrontEvents,
} from './modules/storefront-live.ts';
import { mountAdmin } from './admin/routes.ts';
import { clientFloor, mountBundleZip } from './admin/app-bundle.ts';
import { mountWellKnown } from './admin/well-known.ts';
import type { MerchantNotify } from './admin/context.ts';
import { platformNotify } from './admin/notify.ts';
import { fleetDeps, type FleetDeps } from './modules/fleet/deps.ts';
import { mountFleet } from './modules/fleet/routes.ts';
import { mountSiteBuilder } from './modules/site-builder/routes.ts';
import { domainProvidersFromEnv } from './modules/domains/config.ts';
import type { DomainProviders } from './modules/domains/providers.ts';
import { mountDomainRoutes } from './modules/domains/routes.ts';
import { mountImportsControl } from './modules/menu-import/routes-control.ts';
import { createPaymentProvider, type PaymentProvider } from './modules/payments/index.ts';
import { storePaymentsPublic } from './modules/payments/store-payments.ts';
import { isOnline, loadConnection } from './modules/payments/connections.ts';
import { StoreReadCache } from './platform/read-cache.ts';
import { isMethodId } from './modules/payment-adjustments.ts';
import { mountControlBilling } from './modules/control-billing.ts';
import { mountAgentRuntimeControl } from './agent-host/control-routes.ts';
import { mountAgentRuntimeAi } from './agent-host/control-ai.ts';
import { mountCampaignRoutes } from './crm/campaign-routes.ts';
import {
  archiveReviewedLeads,
  parseCleanupArchive,
  parseCleanupReview,
  reviewLeadsForCleanup,
} from './crm/lead-cleanup.ts';
import { mountControlCustomers } from './modules/control-customers.ts';
import { mountInstanceReset } from './modules/instance-reset.ts';
import { mountStoreReset } from './modules/store-reset.ts';
import { mountCrmReset } from './crm/reset.ts';
import { mountIncidentsControl } from './modules/incidents.ts';
import { mountWebAnalytics } from './modules/web-analytics.ts';
import { mountControlPartners } from './modules/control-partners.ts';
import { mountSiteLeads } from './modules/site-leads.ts';
import { mountSiteCatalog } from './modules/billing/routes-signup.ts';
import { mountTelegram } from './modules/telegram/routes.ts';
import { recordStaffEventTx } from './modules/staff-events.ts';
import type { TelegramFetch } from './modules/telegram/rest.ts';
import { mountCrmMcp } from './mcp/index.ts';

const agentLog = log.child({ mod: 'agent' });
const waLog = log.child({ mod: 'whatsapp' });

export interface AppDeps {
  sql: Sql;
  sessionSecret: string;
  /** distinct from sessionSecret so a staff key never doubles as the session signing key */
  controlSecret?: string | undefined;
  /** Optional static Bearer token for the CRM MCP server (/mcp) alongside OAuth 2.1 and DB PATs */
  mcpToken?: string | undefined;
  /** Public CRM host (VENDUA_CRM_HOST) used as canonical OAuth issuer / protected resource origin */
  crmHost?: string | undefined;
  /** Injectable fetch for OAuth Client ID Metadata Documents (CIMD) in tests */
  cimdFetch?: typeof fetch | undefined;
  /** CI's storefront publish key: registers releases (POST /control/v1/fleet/releases) and
   *  nothing else — never a staff login, so the repo's secrets don't hold the staff key */
  publishSecret?: string | undefined;
  /** CEP → address; tests inject a stub (default: ViaCEP) */
  cepLookup?: CepLookup | undefined;
  /** address → approximate point for the pin maps (default: Nominatim); tests inject a stub */
  geocoder?: Geocoder | undefined;
  /** street suggestions while an address is typed (default: Photon); tests inject a stub */
  places?: PlaceSearch | undefined;
  /** road distance for distance pricing (default: OpenRouteService when ORS_API_KEY is set;
   *  null = none, Core estimates) */
  router?: Router | null | undefined;
  /** raster tiles for the pin maps (default: MAP_TILE_URL or OpenStreetMap's) */
  mapTiles?: MapTiles | undefined;
  /** merchant admin sign-in codes; tests capture them (default: WhatsApp) */
  otpSender?: OtpSender | undefined;
  /** shared with the push worker in index.ts; tests let the app make its own */
  adminHub?: AdminHub | undefined;
  /** fallback store address `<slug>.<storeDomain>` when a store has no public domains row */
  storeDomain?: string | undefined;
  /** the admin's own domain (VENDUA_ADMIN_HOST); set, no other host serves /admin */
  adminHost?: string | undefined;
  /** Mercado Pago (default: from env — see modules/payments/index.ts); tests pass a FakeProvider */
  paymentProvider?: PaymentProvider | undefined;
  /** WhatsApp/email to store people (default: the platform's integrations); tests capture */
  notify?: MerchantNotify | undefined;
  /** may a visitor sign up now (default: the CRM switch + WhatsApp + email + billing) */
  signupReady?: (() => Promise<SignupReadiness>) | undefined;
  /** the Control Plane's network, clock and probe switch (default: from env); tests swap them */
  fleet?: FleetDeps | undefined;
  /** the edge's key for /edge/v1 (default VENDUA_EDGE_SECRET) */
  edgeSecret?: string | undefined;
  /** the registrar, DNS host, RDAP and TLS probe behind own domains (default: from env); tests
   *  pass fakes */
  domains?: DomainProviders | undefined;
  /** domains-sync's key for /sync/v1 (default VENDUA_SYNC_SECRET) */
  syncSecret?: string | undefined;
  /** Telegram's network for the bot's control routes (default: fetch); tests swap it */
  telegramFetch?: TelegramFetch | undefined;
  /** public storefront reads kept in memory (index.ts passes the notify-driven one); the
   *  default also waits out pending notifies on each read, so a write is seen right away */
  readCache?: StoreReadCache | undefined;
  /** voice transcription and photo reading for Duá (default: the staff-set routes); tests pass
   *  fakes */
  duaMedia?: CopilotMediaDeps | undefined;
  /** VENDUA_ALLOW_RESET=1: staff may wipe this instance from the CRM (test deploys only) */
  allowReset?: boolean | undefined;
  /** restarts Core once a reset is requested, so the entrypoint performs it */
  onResetRequested?: (() => void) | undefined;
}

// the tables each cached storefront read comes from — migration 0088 notifies on every one
const STORE_DEPS = [
  'store_settings',
  'payment_connections',
  'domains',
  'tenants',
  'plans',
  'subscriptions',
  'store_agent',
  'store_whatsapp',
];
const CATALOG_DEPS = [
  'store_settings',
  'categories',
  'products',
  'product_media',
  'modifier_groups',
  'modifiers',
  'addon_stock',
  'combo_slots',
  'combo_slot_items',
];
const PRODUCT_DEPS = [...CATALOG_DEPS, 'notify_requests'];
// publicUrl falls back to the slug when the store has no public domain
const SURFACES_DEPS = [
  'store_settings',
  'storefront_ops',
  'storefront_templates',
  'storefront_tokens',
  'domains',
  'tenants',
];
const STATE_DEPS = ['store_settings', 'storefront_ops', 'storefront_templates'];
const ZONES_DEPS = ['delivery_zones'];
const SETTINGS_DEPS = ['store_settings'];

/** a product's face only changes on a minute (its windows are HH:MM in the store's time) */
const nextMinute = () => (Math.floor(Date.now() / 60_000) + 1) * 60_000;

async function loadSettings(
  tx: Sql,
  tenantId: string,
  opts: { forUpdate?: boolean } = {},
): Promise<StoreSettingsRow | null> {
  const lock = opts.forUpdate ? tx`for update` : tx``;
  const rows = await tx<
    StoreSettingsRow[]
  >`select * from store_settings where tenant_id = ${tenantId} ${lock}`;
  return rows[0] ?? null;
}

const loadZones = loadZoneRows;

/** a cart line's qty as sent: a number, never null/""/true coerced (Number(null) is 0, a delete) */
function lineQty(v: unknown): number {
  if (typeof v !== 'number')
    throw new HttpError(422, 'INVALID_QTY', 'qty must be an integer between 0 and 99', {
      field: 'qty',
    });
  return v;
}

/** The store's Pix for the storefront page — key, beneficiary and an amount-less copia e cola. */
/** optional `paymentMethod` of the cart/quote previews */
function paymentMethodParam(v: unknown): string | null {
  // 'tab' (paid at the table, ADR 0036) has no discount or surcharge to preview
  if (v === undefined || v === null || v === '' || v === 'tab') return null;
  if (!isMethodId(v))
    throw new HttpError(422, 'INVALID_PAYMENT', 'paymentMethod is not a payment method', {
      field: 'paymentMethod',
    });
  return v;
}

function pixProfile(settings: StoreSettingsRow | null) {
  if (!settings?.pix_key || !settings.pix_key_type) return null;
  const profile = {
    key: settings.pix_key,
    keyType: settings.pix_key_type as PixKeyType,
    beneficiary: settings.pix_beneficiary ?? '',
    city: settings.pix_city ?? settings.city ?? '',
  };
  return {
    key: profile.key,
    keyType: profile.keyType,
    beneficiary: profile.beneficiary,
    copyPaste: pixPayload(profile),
  };
}

/** The store's head for the edge (`/surfaces?design=1`): title, description, image, canonical. */
function pageMeta(name: string, settings: StoreSettingsRow | null, publicUrl: string): PageMeta {
  const tagline = settings?.tagline || null;
  const logo = settings?.logo_url || null;
  return {
    title: tagline ? `${name} — ${tagline}` : name,
    description: settings?.description || tagline,
    // an upload is root-relative (/v1/media/…), served from the store's own host
    image: logo && logo.startsWith('/') && !logo.startsWith('//') ? `${publicUrl}${logo}` : logo,
    url: publicUrl,
    siteName: name,
  };
}

function currentStatus(
  settings: StoreSettingsRow | null,
  now = new Date(),
): ReturnType<typeof deriveStatus> {
  if (settings?.demo_mode) return { status: 'paused' as const };
  return deriveStatus(
    settings?.hours ?? { timezone: 'America/Sao_Paulo', windows: [] },
    settings?.status_override ?? null,
    settings?.resumes_at ?? null,
    now,
    settings?.special_days ?? [],
  );
}

// Bounds every external probe — a dead provider must not pin the route open.
const TEST_TIMEOUT_MS = 8_000;
function timed<T>(p: Promise<T>, what: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error(`${what}: sem resposta em ${TEST_TIMEOUT_MS / 1000}s`)),
        TEST_TIMEOUT_MS,
      ),
    ),
  ]);
}

/** One cheap live call against the kind's ACTIVE driver; never throws — failures are the result. */
async function testIntegration(
  sql: Sql,
  kind: IntegrationKind,
  telegramFetch?: TelegramFetch,
): Promise<{ status: number; body: { ok: boolean; detail: string } }> {
  const integration = await getIntegration(sql, kind);
  const probe = async (): Promise<{ ok: boolean; detail: string }> => {
    if (!integration) return { ok: false, detail: 'nenhum driver ativo para este tipo' };
    // the CRM's agents run on Agent Runtime v3 and its model routes (agent_runtime.routes)
    if (kind === 'llm')
      return { ok: false, detail: 'aposentada: o agente usa as rotas de modelo do runtime v3' };
    if (kind === 'email') {
      if (integration.driver === 'log') {
        return { ok: true, detail: 'driver log — imprime no console' };
      }
      const key =
        (integration.secret_ref && process.env[integration.secret_ref]) ??
        process.env.RESEND_API_KEY;
      if (!key) {
        return { ok: false, detail: `env ${integration.secret_ref ?? 'RESEND_API_KEY'} ausente` };
      }
      // SDK calls can't be aborted from here, so they keep the race bound.
      const res = await timed(
        fetch('https://api.resend.com/domains', {
          headers: { authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
        }),
        'resend',
      );
      return res.ok
        ? { ok: true, detail: 'resend autenticado' }
        : { ok: false, detail: `resend respondeu ${res.status}` };
    }
    if (kind === 'whatsapp') {
      if (integration.driver === 'log') {
        return { ok: true, detail: 'driver log — imprime no console' };
      }
      const { platformTransport } = await import('./platform-whatsapp/transport.ts');
      if (platformTransport() === 'gateway') {
        const { readPlatformSession } = await import('./platform-whatsapp/session.ts');
        const row = await timed(readPlatformSession(sql), 'sessão do gateway');
        if (!row) return { ok: false, detail: 'sessão do gateway não existe' };
        if (row.state === 'open') return { ok: true, detail: 'gateway pareado' };
        if (row.state === 'pairing')
          return { ok: true, detail: 'aguardando o código de pareamento' };
        return { ok: false, detail: `gateway ${row.state}${row.detail ? ` (${row.detail})` : ''}` };
      }
      const { ensureSocket, waStatus } = await import('./crm/channels/whatsapp.ts');
      const s = await timed(ensureSocket(sql, integration), 'socket baileys');
      if (!s) return { ok: false, detail: 'socket não subiu' };
      const st = waStatus();
      if (st === 'open') return { ok: true, detail: 'socket pareado' };
      if (st === 'qr') return { ok: true, detail: 'aguardando escanear o QR' };
      return { ok: false, detail: `socket ${st}` };
    }
    if (kind === 'instagram') {
      const { testInstagram } = await import('./crm/channels/instagram.ts');
      return await timed(testInstagram(integration), 'ig-sidecar');
    }
    if (kind === 'discovery') {
      if (integration.driver === 'mock') {
        return { ok: true, detail: 'driver mock — prospects enlatados' };
      }
      const { discoveryFor } = await import('./crm/channels/discovery.ts');
      const d = await discoveryFor(sql);
      const r = await timed(d.search('padaria', 'teste de conectividade'), 'tinyfish');
      return { ok: true, detail: `tinyfish respondeu — ${r.results.length} resultados` };
    }
    if (kind === 'telegram') {
      const { telegramAppOf } = await import('./modules/telegram/config.ts');
      const { telegramClient } = await import('./modules/telegram/rest.ts');
      const st = telegramAppOf(integration);
      if (!st.ok) return { ok: false, detail: st.reason };
      const client = telegramClient(st.app.token, telegramFetch);
      const me = await timed(client.call<{ username?: string }>('getMe'), 'telegram');
      const hook = await timed(
        client.call<{ url?: string; last_error_message?: string }>('getWebhookInfo'),
        'telegram',
      ).catch(() => null);
      if (hook && !hook.url) {
        return {
          ok: false,
          detail: `bot @${me.username ?? st.app.username} autenticado, mas o webhook não está ativo — clique em conectar`,
        };
      }
      return hook?.last_error_message
        ? {
            ok: false,
            detail: `bot @${me.username ?? st.app.username} · webhook falhou: ${hook.last_error_message}`,
          }
        : { ok: true, detail: `bot @${me.username ?? st.app.username} ativo` };
    }
    return { ok: false, detail: `tipo desconhecido: ${kind}` };
  };
  try {
    return { status: 200, body: await timed(probe(), kind) };
  } catch (e) {
    return { status: 200, body: { ok: false, detail: e instanceof Error ? e.message : String(e) } };
  }
}

export function createApp({
  sql,
  sessionSecret,
  controlSecret,
  mcpToken,
  crmHost,
  cimdFetch,
  publishSecret,
  cepLookup,
  geocoder,
  places: placeSearch,
  router,
  mapTiles,
  otpSender,
  adminHub,
  storeDomain,
  adminHost,
  paymentProvider,
  notify,
  signupReady,
  fleet,
  edgeSecret,
  telegramFetch,
  readCache,
  domains,
  syncSecret,
  duaMedia,
  allowReset,
  onResetRequested,
}: AppDeps) {
  const domainProviders = domains ?? domainProvidersFromEnv();
  const ears = duaMedia ?? { media: mediaProviders(sql), gateway: hostGateway(sql) };
  const cache = readCache ?? new StoreReadCache(sql, { strict: true });
  const provider = paymentProvider ?? createPaymentProvider();
  const geocode = geocoder ?? nominatimGeocoder(process.env, fetch, cepLookup ?? viaCep);
  const places = placeSearch ?? photonPlaces();
  const tiles = mapTiles ?? mapTilesFromEnv();
  const routeQuote = routeQuoter(router === undefined ? orsRouter() : router);
  /** The road leg store → this pin, fetched before the request's tx (an HTTP call never holds
   *  one open); null when the store doesn't price by distance or no route could be had. */
  const routeFor = async (c: Context, tenantId: string, lat: unknown, lng: unknown) => {
    const to = validCoords(lat, lng);
    if (!to) return null;
    // the free quota is shared: only a shopper's own cart session spends it
    const key = c.req.header('idempotency-key');
    if (!key || key.length > 200) return null;
    if (!(await sessionCartId(c, sessionSecret).catch(() => null))) return null;
    const settings = await cache.read(
      tenantId,
      'settings',
      () => withTenant(sql, tenantId, (tx) => loadSettings(tx, tenantId)),
      { deps: SETTINGS_DEPS },
    );
    const from = storeCoords(settings);
    return from && distancePricingOf(settings) ? routeQuote(from, to) : null;
  };
  /** the pre-tx read of a JSON body (Hono caches it for the handler's own read) */
  const peekBody = (c: Context) => bodyJson(c).catch(() => null);
  const merchantNotify = notify ?? platformNotify(sql);
  const orderHub = new OrderHub(sql);
  const liveHub = adminHub ?? new AdminHub(sql);
  const presence = new PresenceTracker(sql);
  const publicStoreDomain = storeDomain ?? process.env.VENDUA_STORE_DOMAIN ?? 'vendua.com.br';
  const adminDomain = (adminHost ?? process.env.VENDUA_ADMIN_HOST)?.trim().toLowerCase();
  const resolver = new TenantResolver(
    sql,
    undefined,
    publicStoreDomain,
    adminDomain ? [adminDomain] : [],
  );
  const app = new Hono<{ Variables: { tenant: Tenant } }>();
  // where Mercado Pago sends shoppers/owners back and posts webhooks: the admin's own domain
  // (it proxies /admin to Core); without one (dev, tests) the request's own origin, but only
  // for a host we know — a spoofed Host would otherwise poison MP back_urls and email links
  const adminOrigin = (c: Context) =>
    knownOrigin(c, {
      adminDomain,
      storeDomain: publicStoreDomain,
      trustProxy: process.env.VENDUA_TRUST_PROXY === '1',
      isStoreHost: (h) => resolver.peek(h) !== null,
    });

  // the only parent the storefront's editor preview listens to (Kernel preview.ts)
  const previewParent = (c: Context) =>
    adminDomain
      ? `https://${adminDomain}`
      : process.env.NODE_ENV === 'production'
        ? adminOrigin(c)
        : (process.env.VENDUA_ADMIN_DEV_ORIGIN ?? 'http://localhost:5196');

  app.onError((err, c) => errorJson(err, c));
  app.use('*', requestLogger());
  // Only trust X-Forwarded-* behind the Venduá edge (tenant spoofing otherwise).
  const trustProxy = process.env.VENDUA_TRUST_PROXY === '1';
  // The merchant admin app (ADR 0044 §3): its WebView's own origin calls the admin API and the
  // analytics collector with a bearer token and never a cookie, so no credentials. Every other
  // origin keeps the same-host rule below. (Public media answers `*` itself.)
  const appOrigins = new Set([
    'capacitor://localhost',
    'https://localhost',
    // dev and the CI's cross-origin smoke serve the app's bundle from another port
    ...(process.env.NODE_ENV === 'production'
      ? []
      : (process.env.VENDUA_ADMIN_APP_ORIGINS ?? '').split(',')
    )
      .map((o) => o.trim())
      .filter(Boolean),
  ]);
  const appCorsPath = (p: string) => p.startsWith('/admin/v1/') || p === '/analytics/v1/collect';
  // Same-origin only — other tenant origins would enable credentialed cross-tenant reads.
  const sameHostCors = cors({
    origin: (o, c) => {
      if (!o) return undefined;
      let originHost: string;
      try {
        originHost = new URL(o).host;
      } catch {
        return null;
      }
      const reqHost =
        (trustProxy ? c.req.header('x-forwarded-host') : undefined) ?? c.req.header('host') ?? '';
      return originHost === reqHost ? o : null;
    },
    allowHeaders: [
      'Content-Type',
      'Authorization',
      'Idempotency-Key',
      'X-Vendua-Customer',
      'X-Vendua-Analytics',
    ],
    credentials: true,
  });
  app.use('*', async (c, next) => {
    const origin = c.req.header('origin');
    if (!origin || !appOrigins.has(origin) || !appCorsPath(c.req.path))
      return sameHostCors(c, next);
    if (c.req.method === 'OPTIONS') {
      c.header('access-control-allow-origin', origin);
      c.header('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE');
      c.header(
        'access-control-allow-headers',
        'Authorization, Content-Type, Idempotency-Key, X-Vendua-Admin, X-Vendua-Client, X-Vendua-Device',
      );
      c.header('access-control-max-age', '600');
      c.header('vary', 'Origin');
      return c.body(null, 204);
    }
    await next();
    c.res.headers.set('access-control-allow-origin', origin);
    c.res.headers.set('access-control-expose-headers', 'X-Idempotent-Replay, X-Request-Id');
    c.res.headers.append('vary', 'Origin');
  });

  app.get('/healthz', (c) => c.json({ ok: true }));

  // CDN serves this in prod; dev serves it here so the contract script tag is real.
  app.get('/v1/v.js', (c) => {
    c.header('content-type', 'application/javascript');
    c.header('cache-control', 'no-store');
    return c.body(LOADER_JS);
  });

  const storefront = new Hono<{ Variables: { tenant: Tenant } }>();
  storefront.use('*', tenantMiddleware(resolver, { trustForwardedHost: trustProxy }));

  // what a table's QR names, and whether it takes orders now (ADR 0036)
  storefront.get('/table', async (c) => {
    const tenant = c.get('tenant');
    const token = (c.req.query('t') ?? '').slice(0, 200);
    if (!readTableToken(sessionSecret, tenant.id, token))
      throw new HttpError(404, 'TABLE_NOT_FOUND', 'this table QR is not valid anymore');
    const out = await withTenant(sql, tenant.id, async (tx) => {
      const [table, settings, plan] = await Promise.all([
        tableForToken(tx, tenant.id, sessionSecret, token),
        loadSettings(tx, tenant.id),
        planHas(tx, tenant.id, 'pdv'),
      ]);
      const status = currentStatus(settings, new Date()).status;
      const reason =
        !plan || !(settings?.pdv_qr_orders ?? true)
          ? ('off' as const)
          : status === 'paused' || status === 'closed'
            ? status
            : null;
      return { table: { label: table.label, ordering: reason === null, reason } };
    });
    c.header('cache-control', 'no-store');
    return c.json(out);
  });

  storefront.get('/store', async (c) => {
    const tenant = c.get('tenant');
    const { settings, online, publicUrl, loyaltyOn, chat, cartReminder, usualReminder, dineIn } =
      await cache.read(
        tenant.id,
        'store',
        () =>
          withTenant(sql, tenant.id, async (tx) => {
            const [
              settings,
              conn,
              publicUrl,
              loyaltyPlan,
              chat,
              cartReminder,
              pdvPlan,
              usualReminder,
            ] = await Promise.all([
              loadSettings(tx, tenant.id),
              loadConnection(tx, tenant.id),
              storeOrigin(tx, tenant, publicStoreDomain),
              planHas(tx, tenant.id, 'loyalty'),
              webChatProfile(tx, tenant.id, ears.media),
              cartReminderOffered(tx, tenant.id),
              planHas(tx, tenant.id, 'pdv'),
              usualReminderOffered(tx, tenant.id),
            ]);
            return {
              settings,
              // orders from the tables' QR codes (ADR 0036)
              dineIn: pdvPlan && (settings?.pdv_qr_orders ?? true),
              online: storePaymentsPublic(conn, provider, settings),
              // online payments switch off by themselves when the token expires
              onlineUntil: isOnline(conn, provider) ? new Date(conn!.expires_at).getTime() : null,
              publicUrl,
              loyaltyOn: !!settings?.loyalty && loyaltyPlan,
              chat,
              cartReminder,
              usualReminder,
            };
          }),
        { deps: STORE_DEPS, until: (v) => v.onlineUntil },
      );
    const now = new Date();
    const status = currentStatus(settings, now);
    const hours = settings?.hours ?? { timezone: 'America/Sao_Paulo', windows: [] };
    return c.json({
      slug: tenant.slug,
      name: tenant.name,
      tagline: settings?.tagline ?? null,
      description: settings?.description ?? null,
      // stored normalised (migration 0072); read through the same rule so a stray row can't leak
      whatsapp: whatsappDigits(settings?.whatsapp) ?? null,
      instagram: instagramHandle(settings?.instagram) ?? null,
      city: settings?.city ?? null,
      address: settings?.address ?? null,
      status: status.status,
      ...(settings?.demo_mode ? { demoMode: true } : {}),
      ...(settings?.segment === 'artesanato' ? { segment: settings.segment } : {}),
      ...(status.resumesAt ? { resumesAt: status.resumesAt } : {}),
      ...(status.closesAt ? { closesAt: status.closesAt } : {}),
      publicUrl,
      hours: {
        ...hours,
        specialDays: upcomingSpecialDays(settings?.special_days, hours.timezone, now),
      },
      prepTimeMinutes: settings?.prep_time_minutes ?? 30,
      minOrderCents: settings?.min_order_cents ?? 0,
      // Kernel 1.27 (0133): pickup's own minimum; minOrderCents is delivery's (with the zone's)
      pickupMinOrderCents: pickupMinOrderCents(settings),
      pickupEnabled: settings?.pickup_enabled ?? true,
      dineIn: { enabled: dineIn },
      deliveryEnabled: settings?.delivery_enabled ?? true,
      // ADR 0024: on only with the store's own pin — without it every address prices by zone
      distancePricing: (() => {
        const p = distancePricingOf(settings);
        const at = storeCoords(settings);
        if (!p || !at) return null;
        const r3 = (n: number) => Math.round(n * 1000) / 1000;
        return {
          ...p,
          // the "a partir de" label: what an address next door pays
          fromFeeCents: distanceFeeCents(p, 0),
          // where the pin map opens when the address can't be placed (~100 m off the door)
          center: { lat: r3(at.lat), lng: r3(at.lng) },
          tiles,
        };
      })(),
      currency: settings?.currency ?? 'BRL',
      vocabulary: settings?.vocabulary ?? {},
      pix: pixProfile(settings),
      loyalty: (() => {
        const l = loyaltyOn ? parseLoyalty(settings?.loyalty) : null;
        return l
          ? {
              stampsRequired: l.stampsRequired,
              minOrderCents: l.minOrderCents,
              rewardLabel: l.reward.label,
            }
          : null;
      })(),
      preorder: {
        paymentMethods: settings?.preorder_payment_methods ?? ['pix'],
        maxDays: settings?.preorder_max_days ?? 30,
        whileClosed: preordersWhileClosed(settings),
      },
      ...online,
      pickup: {
        address: settings?.pickup_address ?? null,
        instructions: settings?.pickup_instructions ?? null,
      },
      logoUrl: settings?.logo_url ?? null,
      // Kernel 1.18: the Vendedor's chat on the site, when the merchant turned it on
      chat,
      // Kernel 1.21: checkout may offer "me lembre pelo WhatsApp" (modules/cart-reminder.ts)
      cartReminder,
      // Kernel 1.26: checkout may offer "me lembre do pedido de sempre" (modules/usual-reminder.ts)
      usualReminder,
      // Kernel 1.26 (Freio, 0125): the promise from the kitchen's queue, and the brake
      fulfillment: {
        pickupMinutes: (settings?.prep_time_minutes ?? 30) + (settings?.freio_backlog_minutes ?? 0),
        deliveryExtraMinutes: settings?.freio_backlog_minutes ?? 0,
        level: settings?.freio_level ?? 'normal',
        deliveryPausedUntil: deliveryPaused(settings, now)?.toISOString() ?? null,
      },
    });
  });

  storefront.get('/catalog', async (c) => {
    const tenant = c.get('tenant');
    // kept as its JSON until nextChangeAt: a promotion or a product's hours turning (an open
    // page fetches the catalog again then)
    const view = await cache.read(
      tenant.id,
      'catalog',
      async () => {
        const { categories, nextChangeAt } = await withTenant(sql, tenant.id, (tx) =>
          getCatalogView(tx, tenant.id),
        );
        return {
          json: JSON.stringify({
            categories,
            ...(nextChangeAt ? { nextChangeAt: nextChangeAt.toISOString() } : {}),
          }),
          until: nextChangeAt?.getTime() ?? null,
        };
      },
      { deps: CATALOG_DEPS, until: (v) => v.until },
    );
    return c.body(view.json, 200, { 'content-type': 'application/json' });
  });

  storefront.get('/products/:slug', async (c) => {
    const tenant = c.get('tenant');
    const slug = str(c.req.param('slug'), 'slug', 200);
    const { product, settings } = await cache.read(
      tenant.id,
      `product:${slug}`,
      () =>
        withTenant(sql, tenant.id, async (tx) => {
          const [product, settings] = await Promise.all([
            getProduct(tx, tenant.id, slug),
            loadSettings(tx, tenant.id),
          ]);
          return { product, settings };
        }),
      { deps: PRODUCT_DEPS, until: nextMinute, keep: (v) => v.product !== null },
    );
    if (!product) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'product not found');
    const earliest = product.requiresPreorder
      ? (bookableDates(
          settings?.hours ?? { timezone: 'America/Sao_Paulo', windows: [] },
          product.preorderLeadDays,
          settings?.preorder_max_days ?? 30,
          new Date(),
          settings?.special_days ?? [],
          settings?.blocked_dates ?? [],
        )[0] ?? null)
      : null;
    return c.json({ product: { ...product, preorderEarliestDate: earliest } });
  });

  // what a configured line costs before it's added — add-to-cart's own pricing path (priceLine),
  // so the product page never sums options itself; stock is checked at add
  storefront.use(
    '/products/:slug/quote',
    rateLimit(
      { windowMs: 60_000, max: 240 },
      {
        trustForwardedFor: trustProxy,
        proxyHops: Number(process.env.VENDUA_PROXY_HOPS ?? '0') || 0,
      },
    ),
  );
  storefront.get('/products/:slug/quote', async (c) => {
    const tenant = c.get('tenant');
    const slug = str(c.req.param('slug'), 'slug', 200);
    const q = quoteInput({
      qty: c.req.query('qty'),
      modifiers: c.req.query('modifiers'),
      combo: c.req.query('combo'),
    });
    // kit picks a schedule hides stay known, so a stale pick gets add's SOLD_OUT, not "unknown"
    const product = await cache.read(
      tenant.id,
      `quote:${slug}`,
      () => withTenant(sql, tenant.id, (tx) => getProduct(tx, tenant.id, slug, {})),
      { deps: PRODUCT_DEPS, until: nextMinute, keep: (p) => p !== null },
    );
    if (!product) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'product not found');
    const line = priceLine(product, {
      modifiers: q.modifiers,
      comboSelections: q.comboSelections,
      customText: quoteCustomText(c.req.query('custom')),
    });
    return c.json({
      qty: q.qty,
      unitPriceCents: line.unitPriceCents,
      lineTotalCents: line.unitPriceCents * q.qty,
    });
  });

  storefront.get('/surfaces', async (c) => {
    const tenant = c.get('tenant');
    const zoneMatched =
      c.req.query('zoneMatched') === undefined ? undefined : c.req.query('zoneMatched') === 'true';
    // ?design=1 is the edge's read (Kernel 1.10): the page's live templates and tokens ride
    // along in the injected state, so first paint is the store's current look
    const design = c.req.query('design') === '1';
    // the design (templates, tokens) is kept as its JSON: only the live parts encode per request
    const { settings, templatesJson, tokensJson, publicUrl } = await cache.read(
      tenant.id,
      design ? 'surfaces:design' : 'surfaces',
      () =>
        withTenant(sql, tenant.id, async (tx) => {
          const [settings, templates, tokens, publicUrl] = await Promise.all([
            loadSettings(tx, tenant.id),
            design ? currentTemplatesTx(tx, tenant.id) : undefined,
            design ? currentTokensTx(tx, tenant.id).then((t) => t?.tokens ?? null) : undefined,
            design ? storeOrigin(tx, tenant, publicStoreDomain) : undefined,
          ]);
          return {
            settings,
            templatesJson: design ? JSON.stringify(templates ?? {}) : null,
            tokensJson: design ? JSON.stringify(tokens ?? null) : null,
            publicUrl,
          };
        }),
      { deps: design ? SURFACES_DEPS : SETTINGS_DEPS },
    );
    const status = currentStatus(settings);
    const notices = composeNotices(tenant.slug, settings, status, {
      ...(zoneMatched !== undefined ? { zoneMatched } : {}),
    });
    const envelope: SurfacesEnvelope = {
      version: 1,
      store: {
        status: status.status,
        ...(status.resumesAt ? { resumesAt: status.resumesAt } : {}),
        ...(status.closesAt ? { closesAt: status.closesAt } : {}),
      },
      notices,
    };
    if (!design) return c.json(envelope);
    // SurfacesEnvelope's templates, tokens and meta, spliced in as JSON
    const meta = JSON.stringify(pageMeta(tenant.name, settings, publicUrl!));
    return c.body(
      `${JSON.stringify(envelope).slice(0, -1)},"templates":${templatesJson},"tokens":${tokensJson},"meta":${meta}}`,
      200,
      { 'content-type': 'application/json' },
    );
  });

  // Public — storefronts need zones for address/zone UX.
  storefront.get('/zones', async (c) => {
    const tenant = c.get('tenant');
    const zones = await cache.read(
      tenant.id,
      'zones',
      () => withTenant(sql, tenant.id, (tx) => loadZones(tx, tenant.id)),
      { deps: ZONES_DEPS },
    );
    return c.json({
      zones: zones.map((z) => ({
        id: z.id,
        name: z.name,
        neighborhoods: z.neighborhoods,
        feeCents: z.fee_cents,
        minFeeCents: zoneMinFeeCents(z, zones),
        minOrderCents: z.min_order_cents,
        etaMin: z.eta_min_minutes,
        etaMax: z.eta_max_minutes,
        kind: z.kind,
        maxDistanceKm: z.max_distance_km == null ? null : Number(z.max_distance_km),
        feePerKmCents: z.fee_per_km_cents,
        freeDeliveryOverCents: z.free_delivery_over_cents,
        polygon: z.polygon ?? null,
      })),
    });
  });

  mountStorefrontEvents(storefront, liveHub, presence, {
    trustForwardedFor: trustProxy,
    proxyHops: Number(process.env.VENDUA_PROXY_HOPS ?? '0') || 0,
  });

  // Loader-facing snapshot per 05-system-surfaces; `?templates=1` (the Kernel's
  // read) adds the page composition so v.js's 30s poll stays small.
  storefront.get('/state', async (c) => {
    const tenant = c.get('tenant');
    const withTemplates = c.req.query('templates') === '1';
    const { settings, ops, templatesJson } = await cache.read(
      tenant.id,
      withTemplates ? 'state:templates' : 'state',
      () =>
        withTenant(sql, tenant.id, async (tx) => {
          const [settings, ops, templates] = await Promise.all([
            loadSettings(tx, tenant.id),
            opsTx(tx, tenant.id),
            withTemplates ? currentTemplatesTx(tx, tenant.id) : undefined,
          ]);
          // kept as JSON: v.js polls this, and the composition is most of the bytes
          return { settings, ops, templatesJson: templates ? JSON.stringify(templates) : null };
        }),
      { deps: STATE_DEPS },
    );
    const status = currentStatus(settings);
    const notices = composeNotices(tenant.slug, settings, status);
    const state = {
      version: 1,
      store: {
        status: status.status,
        ...(status.resumesAt ? { resumesAt: status.resumesAt } : {}),
        ...(status.closesAt ? { closesAt: status.closesAt } : {}),
      },
      notices: notices.filter((n) => n.severity === 'blocking' || n.kind === 'emergency'),
      loader: ops.loader,
    };
    if (!templatesJson) return c.json(state);
    const primary = previewParent(c);
    const adminOrigin = JSON.stringify(primary);
    const adminOrigins = JSON.stringify([...new Set([primary, ...appOrigins])]);
    return c.body(
      `${JSON.stringify(state).slice(0, -1)},"templates":${templatesJson},"adminOrigin":${adminOrigin},"adminOrigins":${adminOrigins}}`,
      200,
      { 'content-type': 'application/json' },
    );
  });

  const checkout = new Hono<{ Variables: { tenant: Tenant } }>();
  checkout.use('*', tenantMiddleware(resolver, { trustForwardedHost: trustProxy }));
  // Unauthenticated mutation surface — bounded (edge replaces this in prod).
  // VENDUA_PROXY_HOPS = trusted proxies beyond the client's own XFF entry.
  const proxyHops = Number(process.env.VENDUA_PROXY_HOPS ?? '0');
  checkout.use(
    '*',
    rateLimit(
      { windowMs: 60_000, max: 240 },
      {
        trustForwardedFor: trustProxy,
        proxyHops: Number.isInteger(proxyHops) && proxyHops >= 0 ? proxyHops : 0,
      },
    ),
  );

  const checkoutIpFlags = {
    trustForwardedFor: trustProxy,
    proxyHops: Number.isInteger(proxyHops) && proxyHops >= 0 ? proxyHops : 0,
  };
  // order SSE streams and long-polls share these; one order's watchers are a shopper's tabs
  const orderWatch = liveSlots({
    max: MAX_STOREFRONT_STREAMS,
    perIp: MAX_STREAMS_PER_IP,
    perKey: MAX_WATCHERS_PER_ORDER,
  });

  checkout.post('/session', async (c) => {
    const tenant = c.get('tenant');
    // Re-attach a Bearer token whose cart is still open; a spent one mints fresh.
    const bearer = c.req.header('authorization')?.replace(/^bearer\s+/i, '');
    if (bearer) {
      const existing = await withTenant(sql, tenant.id, async (tx) => {
        const cartId = await verifySessionToken(bearer, tenant.id, sessionSecret);
        if (!cartId) return null;
        const rows = await tx<{ status: string }[]>`
          select status from carts where tenant_id = ${tenant.id} and id = ${cartId}
        `;
        return rows[0]?.status === 'open' ? cartId : null;
      });
      if (existing) {
        const cart = await withTenant(sql, tenant.id, (tx) =>
          loadCartView(tx, tenant.id, existing),
        );
        return c.json({ sessionToken: bearer, cart });
      }
    }
    return idempotency(sql, async (_c, tx) => {
      const [created, settings] = await Promise.all([
        createCartTx(tx, tenant.id, sessionSecret),
        loadStoreSettings(tx, tenant.id),
      ]);
      // a cart just created holds no lines: its view needs only the store's settings
      const cart = await loadCartView(tx, tenant.id, created.cartId, new Date(), {
        have: { cart: created.cart, lines: [], settings },
      });
      return { status: 201, body: { sessionToken: created.sessionToken, cart } };
    })(c);
  });

  checkout.get('/cart', async (c) => {
    const tenant = c.get('tenant');
    const cartId = await sessionCartId(c, sessionSecret);
    const paymentMethod = paymentMethodParam(c.req.query('paymentMethod'));
    const cart = await withTenant(sql, tenant.id, (tx) =>
      loadCartView(tx, tenant.id, cartId, new Date(), { paymentMethod }),
    );
    return c.json({ cart });
  });

  checkout.post('/cart/items', async (c) => {
    const tenant = c.get('tenant');
    return idempotency(sql, async (c, tx) => {
      const cartId = await sessionCartId(c, sessionSecret);
      const body = await bodyJson(c);
      // the view's settings (and the product's time zone) ride along with the cart's lock
      const [locked, settings] = await Promise.all([
        assertCartOpen(tx, tenant.id, cartId),
        loadStoreSettings(tx, tenant.id),
      ]);
      // A malformed uuid would raise 22P02 (500, not a contract 4xx) — validate first.
      const productId = str(body.productId, 'productId', 64);
      if (!UUID_RE.test(productId)) {
        throw new HttpError(422, 'BAD_REQUEST', 'productId must be a uuid');
      }
      const qty = lineQty(body.qty ?? 1);
      if (Array.isArray(body.modifierIds) && body.modifierIds.length > MAX_OPTION_PICKS) {
        throw new HttpError(
          422,
          'BAD_REQUEST',
          `modifierIds accepts at most ${MAX_OPTION_PICKS} entries`,
        );
      }
      const modifierIds = Array.isArray(body.modifierIds)
        ? body.modifierIds.map((m) => str(m, 'modifierId', 64))
        : [];
      if (Array.isArray(body.modifiers) && body.modifiers.length > MAX_OPTION_PICKS) {
        throw new HttpError(
          422,
          'BAD_REQUEST',
          `modifiers accepts at most ${MAX_OPTION_PICKS} entries`,
        );
      }
      const modifiers = Array.isArray(body.modifiers)
        ? body.modifiers.map((m) => {
            const o = (m ?? {}) as Record<string, unknown>;
            return {
              id: str(o.id, 'modifiers.id', 64),
              qty: o.qty === undefined ? 1 : Number(o.qty),
            };
          })
        : [];
      const comboSelections = parseSelections(body.comboSelections);
      const note = parseItemNote(body.note);
      const customText = parseCustomText(body.customText);
      const tz = settings?.hours?.timezone || 'America/Sao_Paulo';
      const { cart, added } = await addItem(
        tx,
        tenant.id,
        cartId,
        { productId, qty, modifierIds, modifiers, comboSelections, note, customText },
        (t, tid, id) => getProductById(t, tid, id, { tz }),
        { cart: locked, settings },
      );
      return { status: 200, body: { cart, added } };
    })(c);
  });

  checkout.patch('/cart/items/:itemId', async (c) => {
    const tenant = c.get('tenant');
    return idempotency(sql, async (c, tx) => {
      const cartId = await sessionCartId(c, sessionSecret);
      const body = await bodyJson(c);
      const cart = await editLineTx(tx, tenant.id, cartId, c.req.param('itemId') ?? '', {
        ...(body.qty !== undefined ? { qty: lineQty(body.qty) } : {}),
        ...(body.note !== undefined ? { note: body.note } : {}),
      });
      return { status: 200, body: { cart } };
    })(c);
  });

  checkout.delete('/cart/items/:itemId', async (c) => {
    const tenant = c.get('tenant');
    return idempotency(sql, async (c, tx) => {
      const cartId = await sessionCartId(c, sessionSecret);
      const cart = await removeLineTx(tx, tenant.id, cartId, c.req.param('itemId') ?? '');
      return { status: 200, body: { cart } };
    })(c);
  });

  checkout.post('/cart/delivery', async (c) => {
    const tenant = c.get('tenant');
    const peek = await peekBody(c);
    const route =
      peek?.mode === 'delivery' ? await routeFor(c, tenant.id, peek.lat, peek.lng) : null;
    return idempotency(sql, async (c, tx) => {
      const cartId = await sessionCartId(c, sessionSecret);
      const delivery = parseDeliveryInput(await bodyJson(c));
      const cart = await setDeliveryTx(tx, tenant.id, cartId, delivery, route);
      return { status: 200, body: { cart } };
    })(c);
  });

  checkout.post('/quote', async (c) => {
    const tenant = c.get('tenant');
    const peek = await peekBody(c);
    const route = peek ? await routeFor(c, tenant.id, peek.lat, peek.lng) : null;
    return idempotency(sql, async (c, tx) => {
      const body = await bodyJson(c);
      const neighborhood =
        body.neighborhood === undefined || body.neighborhood === null
          ? ''
          : str(body.neighborhood, 'neighborhood', 200);
      const hasCoords = body.lat !== undefined && body.lat !== null;
      const coords = hasCoords ? validCoords(body.lat, body.lng) : null;
      if (hasCoords && !coords)
        throw new HttpError(422, 'INVALID_DELIVERY', 'lat/lng must be coordinates');
      const paymentMethod = paymentMethodParam(body.paymentMethod);
      const cartId = await sessionCartId(c, sessionSecret).catch(() => null);
      const quote = await quoteDeliveryTx(
        tx,
        tenant.id,
        { neighborhood, lat: coords?.lat ?? null, lng: coords?.lng ?? null },
        { cartId, route, paymentMethod },
      );
      return { status: 200, body: quote };
    })(c);
  });

  // a store's checkouts wait their turn here, not holding a pooled connection behind its
  // advisory lock (keyed-gate.ts); two at once lets one prepare while the other holds the lock
  const checkoutGate = keyedGate({ concurrency: 2, maxQueued: 200 });
  checkout.post('/checkout', async (c) => {
    const tenant = c.get('tenant');
    const peek = await peekBody(c);
    const d = peek?.delivery as Record<string, unknown> | undefined;
    // usually a cache hit: the quote and the address step already fetched this leg
    const route =
      d?.mode === 'delivery' && d.quote !== true
        ? await routeFor(c, tenant.id, d.lat, d.lng)
        : null;
    const placeOrder = idempotency(sql, async (c, tx) => {
      const cartId = await sessionCartId(c, sessionSecret);
      const body = await bodyJson(c);
      validateCheckoutShape(body);
      const header = c.req.header('x-vendua-customer');
      const known = await resolveCustomer(
        tx,
        tenant.id,
        header ? verifyCustomerToken(sessionSecret, tenant.id, header) : null,
      );
      // a table's comanda is locked ahead of checkout's own locks, as the PDV locks it (ADR 0036)
      const table =
        body.delivery.mode === 'dine_in'
          ? await tableForToken(tx, tenant.id, sessionSecret, body.delivery.table, {
              lockTab: true,
            })
          : null;
      let order: string;
      try {
        order = await placeOrderTx(tx, tenant.id, cartId, body, new Date(), provider, {
          provenPhone: known?.proven ? known.phone : null,
          route,
          table,
          analytics:
            c.req.header('sec-gpc') !== '1' && c.req.header('dnt') !== '1'
              ? checkoutAnalyticsHeader(
                  c.req.header('x-vendua-analytics'),
                  new URL(c.req.url).hostname,
                )
              : null,
        });
      } catch (err) {
        // the repriced lines must commit with the refusal (a thrown error rolls them back)
        if (err instanceof HttpError && err.code === 'PRICES_CHANGED')
          return {
            status: err.status,
            body: { error: { code: err.code, message: err.message, details: err.details } },
          };
        throw err;
      }
      const view = await loadOrderView(tx, tenant.id, order, cartId);
      // Typing a phone proves nothing: the new token sees only this order until it is
      // delivered. A proven token for the same phone keeps its (delivered) anchor.
      const phone = body.customer.phone ? normalizePhone(body.customer.phone) : '';
      // a table order asks no phone: nothing to remember the customer by
      if (!phone)
        return {
          status: 201,
          body: { order: view, customerToken: null, customerTokenExpiresAt: null },
        };
      const customer = mintCustomerToken(
        sessionSecret,
        tenant.id,
        phone,
        known?.proven && known.phone === phone ? known.anchorOrderId : order,
      );
      return {
        status: 201,
        body: {
          order: view,
          customerToken: customer.token,
          customerTokenExpiresAt: customer.expiresAt,
        },
      };
    });
    return checkoutGate(tenant.id, () => placeOrder(c), c.req.raw.signal);
  });

  // `?since=<version>&wait=<s>` holds the request (≤25s) until the order moves past
  // `since` — the Kernel's live useOrder; without `wait` it's a plain read
  checkout.get('/orders/:id', async (c) => {
    const tenant = c.get('tenant');
    // the cart session that placed it reads it all; a tracking link (vot.…), only its status
    const access = await storefrontOrderAccess(
      c.req.header('authorization'),
      tenant.id,
      c.req.param('id'),
      sessionSecret,
    );
    const orderId = uuidParam(c, 'id');
    const read = () =>
      withTenant(sql, tenant.id, (tx) => readStorefrontOrder(tx, tenant.id, orderId, access));
    const waitRaw = c.req.query('wait');
    const sinceRaw = c.req.query('since');
    if (waitRaw === undefined || sinceRaw === undefined) return c.json({ order: await read() });
    const waitS = Number(waitRaw);
    const since = Number(sinceRaw);
    if (
      !Number.isInteger(waitS) ||
      waitS < 1 ||
      waitS > 25 ||
      !Number.isInteger(since) ||
      since < 0
    )
      throw new HttpError(400, 'BAD_REQUEST', 'wait must be 1–25 and since a version');
    let order = await read();
    const release = orderWatch.take(clientIp(c, checkoutIpFlags), orderId);
    try {
      const deadline = Date.now() + waitS * 1000;
      while (order.version <= since && !TERMINAL_STATES.has(order.state) && Date.now() < deadline) {
        // 5s slices: a NOTIFY landing between the read and the subscribe costs ≤5s, not the whole wait
        await orderHub.wait(orderId, Math.min(5000, deadline - Date.now()), c.req.raw.signal);
        if (c.req.raw.signal.aborted) break;
        const v = await withTenant(sql, tenant.id, (tx) => orderVersion(tx, tenant.id, orderId));
        if (v > since) order = await read();
      }
    } finally {
      release();
    }
    c.header('cache-control', 'no-store');
    return c.json({ order, changed: order.version > since });
  });

  // /control/v1: staff-gated internal surface — X-Vendua-Control key or
  // vendua_control cookie; 404 (not 401) keeps it invisible to scans.
  const CONTROL_COOKIE = 'vendua_control';
  const staffSecret = controlSecret || sessionSecret;
  const controlIpFlags = {
    trustForwardedFor: trustProxy,
    proxyHops: Number.isInteger(proxyHops) && proxyHops >= 0 ? proxyHops : 0,
  };
  // Every staff-key guess (POST /login or a wrong x-vendua-control header) spends from one
  // per-IP bucket: 10 misses/min. A blocked IP gets 429 before any compare, right key or not.
  const staffMisses = new Map<string, { count: number; resetAt: number }>();
  const staffGuessGate = (c: Context) => {
    const ip = clientIp(c, controlIpFlags);
    const now = Date.now();
    // Evict expired buckets or rotating IPs grow the map forever.
    for (const [k, v] of staffMisses) if (v.resetAt <= now) staffMisses.delete(k);
    const bucket = staffMisses.get(ip);
    if (bucket && bucket.count >= 10) {
      throw new HttpError(429, 'RATE_LIMITED', 'too many attempts — retry in a minute');
    }
    return () => {
      const b = staffMisses.get(ip);
      if (b && b.resetAt > Date.now()) b.count++;
      else staffMisses.set(ip, { count: 1, resetAt: Date.now() + 60_000 });
    };
  };
  // Resolved once per request by the middleware below; controlGate stays synchronous.
  const internalMcpRequests = new WeakSet<Request>();
  const staffAuth = new WeakMap<
    Request,
    { viaHeader: boolean; viaPublishKey: boolean; sessionToken: string | null }
  >();
  app.use('/control/v1/*', async (c, next) => {
    const isInternalMcp = internalMcpRequests.has(c.req.raw);
    const header = c.req.header('x-vendua-control');
    let viaHeader = false;
    let viaPublishKey = false;
    if (isInternalMcp) {
      viaHeader = true;
    } else if (header !== undefined) {
      const miss = staffGuessGate(c);
      viaHeader = constantTimeEqual(header, staffSecret);
      if (!viaHeader) viaPublishKey = constantTimeEqual(header, publishSecret ?? '');
      if (!viaHeader && !viaPublishKey) miss();
    }
    const cookie = viaHeader || viaPublishKey ? undefined : getCookie(c, CONTROL_COOKIE);
    const sessionToken =
      cookie && cookie.length <= 100 && (await touchControlSession(sql, cookie)) ? cookie : null;
    staffAuth.set(c.req.raw, { viaHeader, viaPublishKey, sessionToken });
    await inControlRoute(c, next);
  });
  const controlAuth = (c: Context) =>
    staffAuth.get(c.req.raw) ?? { viaHeader: false, viaPublishKey: false, sessionToken: null };
  const controlGate = (c: Context) => {
    const { viaHeader, viaPublishKey, sessionToken } = controlAuth(c);
    if (viaPublishKey) {
      // every staff route passes through here, so the publish key opens exactly one of them
      if (c.req.method === 'POST' && c.req.path === '/control/v1/fleet/releases') return;
      throw new HttpError(404, 'NOT_FOUND', 'not found');
    }
    if (!viaHeader && !sessionToken) throw new HttpError(404, 'NOT_FOUND', 'not found');
    // CSRF: cookie-authed mutations need the custom x-vendua-staff marker + same-host Origin.
    if (!viaHeader && c.req.method !== 'GET') {
      if (!c.req.header('x-vendua-staff')) throw new HttpError(404, 'NOT_FOUND', 'not found');
      const origin = c.req.header('origin');
      const reqHost =
        (trustProxy ? c.req.header('x-forwarded-host') : undefined) ?? c.req.header('host');
      let originHost: string | null = null;
      try {
        originHost = origin ? new URL(origin).host : null;
      } catch {
        originHost = null;
      }
      if (origin && reqHost && originHost !== reqHost) {
        throw new HttpError(404, 'NOT_FOUND', 'not found');
      }
    }
  };
  // The CRM is an installed PWA: one random, DB-backed session per device. It slides 30 days
  // on use (/session re-issues the cookie on every app open); logout revokes the row.
  const setControlCookie = (c: Context, token: string) =>
    setCookie(c, CONTROL_COOKIE, token, {
      httpOnly: true,
      sameSite: 'Lax',
      // TLS directly, or via trusted X-Forwarded-Proto.
      secure:
        c.req.url.startsWith('https://') ||
        (trustProxy && c.req.header('x-forwarded-proto') === 'https'),
      maxAge: 60 * 60 * 24 * CONTROL_SESSION_DAYS,
      path: '/control',
    });
  const requireIdemKey = controlIdemKey;

  app.get('/control/v1/state', async (c) => {
    controlGate(c);
    const slug = str(c.req.query('tenant'), 'tenant', 200);
    const tenant = await resolver.resolveBySlug(slug);
    if (!tenant) throw new HttpError(404, 'TENANT_NOT_FOUND', 'tenant not found');
    const settings = await withTenant(sql, tenant.id, (tx) => loadSettings(tx, tenant.id));
    const status = currentStatus(settings);
    const notices = composeNotices(tenant.slug, settings, status);
    return c.json({
      tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name },
      store: {
        status: status.status,
        ...(status.resumesAt ? { resumesAt: status.resumesAt } : {}),
      },
      notices: notices.filter((n) => n.severity === 'blocking'),
    });
  });

  // Platform data, no tenant context; all mutations take Idempotency-Key.
  app.post('/control/v1/login', async (c) => {
    // Shares the staff-key bucket so the endpoint isn't a weak-secret oracle.
    const miss = staffGuessGate(c);
    const body = (await bodyJson(c).catch(() => ({}))) as { key?: unknown };
    if (typeof body.key !== 'string' || !constantTimeEqual(body.key, staffSecret)) {
      miss();
      throw new HttpError(404, 'NOT_FOUND', 'not found');
    }
    setControlCookie(c, await createControlSession(sql, c.req.header('user-agent')));
    return c.json({ ok: true });
  });

  app.post('/control/v1/logout', async (c) => {
    const cookie = getCookie(c, CONTROL_COOKIE);
    if (cookie && cookie.length <= 100) await revokeControlSession(sql, cookie);
    deleteCookie(c, CONTROL_COOKIE, { path: '/control' });
    return c.json({ ok: true });
  });

  app.get('/control/v1/session', (c) => {
    controlGate(c);
    const { sessionToken } = controlAuth(c);
    if (sessionToken) setControlCookie(c, sessionToken);
    return c.json({ ok: true });
  });

  // SSE triggers; the connect-time 'sync' covers events missed while reconnecting.
  app.get('/control/v1/events', (c) => {
    controlGate(c);
    return controlSse(c);
  });

  app.get('/control/v1/leads', async (c) => {
    controlGate(c);
    const state = c.req.query('state');
    const tag = c.req.query('tag');
    const archived = c.req.query('archived');
    const limit = c.req.query('limit');
    const q = c.req.query('q');
    const cursor = c.req.query('cursor');
    const sort = c.req.query('sort');
    const segment = c.req.query('segment');
    const source = c.req.query('source');
    const city = c.req.query('city');
    const { leads, nextCursor } = await listLeads(sql, {
      ...(q ? { q } : {}),
      ...(state ? { state: leadState(state) } : {}),
      ...(tag ? { tag: str(tag, 'tag', 60) } : {}),
      ...(archived === 'only' || archived === 'all' ? { archived } : {}),
      ...(segment ? { segment: str(segment, 'segment', 80) } : {}),
      ...(source ? { source: str(source, 'source', 100) } : {}),
      ...(city ? { city: str(city, 'city', 120) } : {}),
      ...(c.req.query('draft') === '1' ? { hasDraft: true } : {}),
      ...(c.req.query('overdue') === '1' ? { overdue: true } : {}),
      ...(limit ? { limit: Math.min(Math.max(Number(limit) || 50, 1), 200) } : {}),
      ...(cursor ? { cursor } : {}),
      ...(sort ? { sort: leadSort(sort) } : {}),
    });
    return c.json({ leads, nextCursor });
  });

  app.post('/control/v1/leads', async (c) => {
    controlGate(c);
    const body = await bodyJson(c);
    if (body.automation !== undefined && typeof body.automation !== 'boolean') {
      throw new HttpError(422, 'BAD_REQUEST', 'automation must be a boolean', {
        field: 'automation',
      });
    }
    // automation:false skips the run — the staff-managed equivalent of a CSV import.
    const res = await claimControl<{ lead: Lead; runId?: string }>(
      sql,
      requireIdemKey(c),
      async (tx) => {
        // Lead + first contact share one claim — a retry replays instead of duplicating.
        const created = await insertLeadTx(tx, {
          agent_mode: body.automation === false ? 'draft' : 'auto',
          ...leadInsert(body),
        });
        if (created.body.lead.agentMode !== 'off' && body.automation !== false) {
          // Send policy is read live at send time, not stamped here — a change between create and the turn must take effect.
          const g = await getSettingTx<Partial<Guardrails>>(tx, 'guardrails', {});
          const delay = g.firstContactDelayMin ?? DEFAULT_GUARDRAILS.firstContactDelayMin;
          // the producer files it only while the policy allows outreach
          const d = await requestLeadTx(tx, {
            leadId: created.body.lead.id,
            kind: 'lead.first_contact',
            source: 'first_contact',
            dedupeKey: `crm:first_contact:${created.body.lead.id}`,
            payload: { focus: 'primeiro contato — lead recém-criado pela equipe' },
            ...(delay > 0 ? { at: new Date(Date.now() + delay * 60_000) } : {}),
          });
          return {
            status: created.status,
            body: { ...created.body, ...(d.mailboxId ? { runId: d.mailboxId } : {}) },
          };
        }
        return created;
      },
    );
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    if (!res.replayed) {
      emitControlEvent('lead.change', res.body.lead.id);
      if (res.body.runId) emitControlEvent('run.update', res.body.runId);
    }
    return c.json(res.body, res.status as 200);
  });

  app.get('/control/v1/leads/export', async (c) => {
    controlGate(c);
    const csv = await exportLeadsCsv(sql);
    c.header('content-type', 'text/csv; charset=utf-8');
    c.header('content-disposition', 'attachment; filename="leads.csv"');
    return c.body(csv);
  });

  app.post('/control/v1/leads/import', async (c) => {
    controlGate(c);
    // Raw text/csv body so bulk imports aren't capped at the JSON size cap.
    if (!(c.req.header('content-type') ?? '').includes('text/csv')) {
      throw new HttpError(415, 'BAD_REQUEST', 'content-type must be text/csv');
    }
    const len = Number(c.req.header('content-length') ?? 0);
    if (len > 4_000_000) throw new HttpError(413, 'BAD_REQUEST', 'csv too large');
    const text = await c.req.text();
    if (text.length > 4_000_000) throw new HttpError(413, 'BAD_REQUEST', 'csv too large');
    const { rows, skipped } = parseLeadsCsv(text);
    const res = await importLeads(sql, rows, requireIdemKey(c));
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json({
      ...res.body,
      skipped: [...skipped, ...res.body.skipped],
    });
  });

  app.get('/control/v1/leads/duplicates', async (c) => {
    controlGate(c);
    return c.json({ groups: await findDuplicates(sql) });
  });

  app.post('/control/v1/leads/cleanup/review', async (c) => {
    controlGate(c);
    const filter = parseCleanupReview(await bodyJson(c));
    return c.json(await reviewLeadsForCleanup(sql, ears.gateway, filter, c.req.raw.signal));
  });

  app.post('/control/v1/leads/cleanup/archive', async (c) => {
    controlGate(c);
    const res = await archiveReviewedLeads(
      sql,
      parseCleanupArchive(await bodyJson(c)),
      requireIdemKey(c),
    );
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body);
  });

  app.get('/control/v1/stats', async (c) => {
    controlGate(c);
    const stats = await leadStats(sql);
    // Composed here so leads.ts stays free of control-settings deps.
    const forecast = await pipelineForecast(sql, stats.byState);
    return c.json({ ...stats, forecast });
  });

  // taken_on upsert makes a same-day re-shot a refresh, not a duplicate.
  app.post('/control/v1/stats/snapshot', async (c) => {
    controlGate(c);
    const res = await claimControl(sql, requireIdemKey(c), async (tx) => ({
      status: 201,
      body: { snapshot: await snapshotPipelineTx(tx) },
    }));
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    if (!res.replayed) emitControlEvent('lead.change');
    return c.json(res.body, 201);
  });

  app.get('/control/v1/leads/:id', async (c) => {
    controlGate(c);
    const lead = await getLeadDetail(sql, uuidParam(c, 'id'));
    if (!lead) throw new HttpError(404, 'LEAD_NOT_FOUND', 'lead not found');
    return c.json({ lead });
  });

  app.patch('/control/v1/leads/:id', async (c) => {
    controlGate(c);
    const res = await updateLead(
      sql,
      uuidParam(c, 'id'),
      leadPatch(await bodyJson(c)),
      requireIdemKey(c),
      'staff',
    );
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body);
  });

  // the pipeline's selection bar: one claim, each lead through the single PATCH's updateLeadTx
  app.post('/control/v1/leads/bulk', async (c) => {
    controlGate(c);
    const res = await bulkUpdateLeads(sql, bulkLeadPatch(await bodyJson(c)), requireIdemKey(c));
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body);
  });

  app.delete('/control/v1/leads/:id', async (c) => {
    controlGate(c);
    const res = await deleteLead(sql, uuidParam(c, 'id'), requireIdemKey(c));
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body);
  });

  app.post('/control/v1/leads/:id/unsubscribe', async (c) => {
    controlGate(c);
    const id = uuidParam(c, 'id');
    let transitioned = false;
    const res = await claimControl(sql, requireIdemKey(c), async (tx) => {
      const rows = await tx<{ id: string; name: string; business_name: string | null }[]>`
        update leads set unsubscribed_at = now(), updated_at = now()
        where id = ${id} and unsubscribed_at is null returning id, name, business_name
      `;
      const exists = rows[0] ?? (await tx`select id from leads where id = ${id}`)[0];
      if (!exists) throw new HttpError(404, 'LEAD_NOT_FOUND', 'lead not found');
      if (rows[0]) {
        transitioned = true;
        // opt-out never lifts: what still waits for this lead's agent goes
        await dropLeadMailTx(tx, id);
        await tx`
          insert into lead_activities (lead_id, kind, body, created_by)
          values (${id}, 'system', 'Descadastrado pela equipe', 'staff')
        `;
        await recordStaffEventTx(tx, 'lead.unsubscribed', {
          leadId: id,
          leadName: rows[0].name,
          business: rows[0].business_name,
          by: 'staff',
          reason: null,
        });
      }
      return { status: 200, body: { ok: true } };
    });
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    if (!res.replayed && transitioned) emitControlEvent('lead.change', id);
    return c.json(res.body);
  });

  app.get('/control/v1/leads/:id/activities', async (c) => {
    controlGate(c);
    return c.json({ activities: await listActivities(sql, uuidParam(c, 'id')) });
  });

  app.post('/control/v1/leads/:id/activities', async (c) => {
    controlGate(c);
    const body = await bodyJson(c);
    const kind =
      typeof body.kind === 'string' && (ACTIVITY_KINDS as readonly string[]).includes(body.kind)
        ? (body.kind as ActivityKind)
        : 'note';
    const res = await addActivity(
      sql,
      uuidParam(c, 'id'),
      { kind, body: str(body.body, 'body', 4000), createdBy: 'staff' },
      requireIdemKey(c),
    );
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body, res.status as 200);
  });

  app.get('/control/v1/leads/:id/threads', async (c) => {
    controlGate(c);
    return c.json({ threads: await threadsForLead(sql, uuidParam(c, 'id')) });
  });

  app.post('/control/v1/leads/:id/threads', async (c) => {
    controlGate(c);
    const body = await bodyJson(c);
    const leadId = uuidParam(c, 'id');
    const chan = channel(str(body.channel, 'channel', 20));
    const res = await claimControl(sql, requireIdemKey(c), async (tx) => {
      const lead = await tx`select 1 from leads where id = ${leadId}`;
      if (!lead[0]) throw new HttpError(404, 'LEAD_NOT_FOUND', 'lead not found');
      const thread = await ensureThread(tx, leadId, chan);
      return { status: 200, body: { thread } };
    });
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    if (!res.replayed) emitControlEvent('thread.message', res.body.thread.id);
    return c.json(res.body, res.status as 200);
  });

  app.post('/control/v1/leads/:id/tasks', async (c) => {
    controlGate(c);
    const body = await bodyJson(c);
    const res = await createTask(
      sql,
      uuidParam(c, 'id'),
      {
        title: str(body.title, 'title', 300),
        dueAt: taskDueAt(body.dueAt),
        createdBy: 'staff',
      },
      requireIdemKey(c),
    );
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body, res.status as 200);
  });

  app.get('/control/v1/tasks', async (c) => {
    controlGate(c);
    const done = c.req.query('done');
    const leadId = c.req.query('leadId');
    if (leadId && !UUID_RE.test(leadId)) {
      throw new HttpError(400, 'BAD_REQUEST', 'leadId must be a uuid');
    }
    return c.json({
      tasks: await listTasks(sql, {
        ...(leadId ? { leadId } : {}),
        ...(done === 'true' || done === 'false' ? { done: done === 'true' } : {}),
      }),
    });
  });

  app.patch('/control/v1/tasks/:id', async (c) => {
    controlGate(c);
    const id = uuidParam(c, 'id');
    const res = await patchTask(sql, id, taskPatch(await bodyJson(c)), requireIdemKey(c), 'staff');
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body);
  });

  app.delete('/control/v1/tasks/:id', async (c) => {
    controlGate(c);
    const res = await deleteTask(sql, uuidParam(c, 'id'), requireIdemKey(c));
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body);
  });

  app.get('/control/v1/threads', async (c) => {
    controlGate(c);
    const chan = c.req.query('channel');
    const q = c.req.query('q');
    return c.json({
      threads: await listThreads(sql, {
        ...(chan ? { channel: channel(chan) as Channel } : {}),
        ...(q ? { q } : {}),
      }),
    });
  });

  app.get('/control/v1/threads/:id', async (c) => {
    controlGate(c);
    const t = await getThread(sql, uuidParam(c, 'id'));
    if (!t) throw new HttpError(404, 'THREAD_NOT_FOUND', 'thread not found');
    return c.json(t);
  });

  app.post('/control/v1/threads/:id/agent', async (c) => {
    controlGate(c);
    const body = await bodyJson(c);
    const res = await setThreadAgent(
      sql,
      uuidParam(c, 'id'),
      body.enabled !== false,
      requireIdemKey(c),
    );
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body);
  });

  app.post('/control/v1/threads/:id/messages', async (c) => {
    controlGate(c);
    const id = uuidParam(c, 'id');
    const body = await bodyJson(c);
    const t = await controlTx(
      sql,
      (tx) =>
        tx<
          { lead_id: string; channel: Channel }[]
        >`select lead_id, channel from lead_threads where id = ${id}`,
    );
    if (!t[0]) throw new HttpError(404, 'THREAD_NOT_FOUND', 'thread not found');
    const wantSend = body.send === true;
    // Applied inside composeMessage's claim tx so a failed compose can't leave it.
    const subject = typeof body.subject === 'string' ? str(body.subject, 'subject', 200) : null;
    const res = await composeMessage(
      sql,
      {
        leadId: t[0].lead_id,
        channel: t[0].channel,
        body: str(body.body, 'body', 8000),
        author: 'staff',
        status: wantSend ? 'queued' : 'draft',
        ...(subject ? { subjectOverride: subject } : {}),
      },
      requireIdemKey(c),
    );
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    if (wantSend) {
      // dispatchMessage no-ops unless the row is still 'queued' — safe on replay.
      const { dispatchMessage } = await import('./crm/send.ts');
      const sent = await dispatchMessage(sql, res.body.message.id);
      return c.json({ ...res.body, sent });
    }
    return c.json(res.body, res.status as 200);
  });

  app.get('/control/v1/approvals', async (c) => {
    controlGate(c);
    return c.json({ drafts: await listDrafts(sql) });
  });

  app.post('/control/v1/messages/:id/approve', async (c) => {
    controlGate(c);
    const res = await approveMessage(sql, uuidParam(c, 'id'), 'staff', requireIdemKey(c));
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    // A refusal's message stayed 'draft' — dispatching would hide it behind a fake success.
    if (res.status !== 200) return c.json(res.body, res.status as 422);
    // stale draft superseded in-claim: its regen is already in the lead's mailbox
    if (res.body.stale) return c.json(res.body);
    const { dispatchMessage } = await import('./crm/send.ts');
    const sent = await dispatchMessage(sql, res.body.message.id);
    return c.json({ ...res.body, sent });
  });

  app.post('/control/v1/messages/:id/reject', async (c) => {
    controlGate(c);
    const res = await rejectMessage(sql, uuidParam(c, 'id'), requireIdemKey(c), 'staff');
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body);
  });

  app.get('/control/v1/integrations', async (c) => {
    controlGate(c);
    return c.json({ integrations: await listIntegrations(sql) });
  });

  app.put('/control/v1/integrations/:kind', async (c) => {
    controlGate(c);
    const body = await bodyJson(c);
    const kind = integrationKind(c.req.param('kind'));
    const res = await upsertIntegration(
      sql,
      {
        kind,
        driver: str(body.driver, 'driver', 60),
        ...(body.enabled !== undefined ? { enabled: body.enabled === true } : {}),
        ...(body.config !== undefined ? { config: body.config as Record<string, unknown> } : {}),
        ...(body.secretRef !== undefined ? { secretRef: body.secretRef as string | null } : {}),
      },
      requireIdemKey(c),
    );
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    if (kind === 'instagram') {
      // a disable/switch stops the sidecar session now; an enable pushes the stored one
      const { reconcileInstagram } = await import('./crm/channels/instagram.ts');
      void getIntegration(sql, 'instagram').then((i) => reconcileInstagram(sql, i));
    }
    const { platformTransport, VENDUA_SESSION } = await import('./platform-whatsapp/transport.ts');
    if (kind === 'whatsapp' && platformTransport() === 'gateway') {
      // on the gateway the number is the session row's: a disable lets go of the socket there
      const wa = await getIntegration(sql, 'whatsapp');
      await controlTx(
        sql,
        (tx) => tx`
          update platform_wa_sessions set wanted = ${wa?.driver === 'baileys'}, updated_at = now()
          where name = ${VENDUA_SESSION}`,
      );
    }
    if (kind === 'whatsapp' && platformTransport() === 'socket') {
      // A disable/switch must close the old Baileys session now, not lazily.
      const { ensureSocket } = await import('./crm/channels/whatsapp.ts');
      void getIntegration(sql, 'whatsapp')
        .then((i) => ensureSocket(sql, i))
        .catch((e) => waLog.error({ err: e }, 'socket reconcile failed'));
    }
    return c.json(res.body);
  });

  // Exercises the ACTIVE provider for real; claimed so a retry replays instead of spending another call.
  app.post('/control/v1/integrations/:kind/test', async (c) => {
    controlGate(c);
    const kind = integrationKind(c.req.param('kind'));
    const res = await claimControl(sql, requireIdemKey(c), () =>
      testIntegration(sql, kind, telegramFetch),
    );
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body, res.status as 200);
  });

  app.get('/control/v1/settings', async (c) => {
    controlGate(c);
    c.header('cache-control', 'no-store');
    const rows = await listSettings(sql);
    // guardrails/pitch return effective objects (defaults merged), not the sparse override.
    return c.json({
      settings: [
        ...rows.filter(
          (r) =>
            r.key !== 'guardrails' &&
            r.key !== 'pitch' &&
            r.key !== 'telegram_state' &&
            r.key !== 'discord_state',
        ),
        { key: 'guardrails', value: await getGuardrails(sql) },
        { key: 'pitch', value: await getPitch(sql) },
      ],
    });
  });

  app.put('/control/v1/settings/:key', async (c) => {
    controlGate(c);
    const body = await bodyJson(c);
    const key = str(c.req.param('key'), 'key', 80);
    validateSetting(key, body.value);
    const value = key === 'staff' ? normalizeStaff(body.value) : body.value;
    const res = await putSetting(sql, key, value, requireIdemKey(c));
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body);
  });

  // Staff write surface for the same memory tables the agent writes via rememberTx/upsertLeadFactTx.

  app.get('/control/v1/agent/memory', async (c) => {
    controlGate(c);
    const scopeQ = c.req.query('scope');
    const segment = c.req.query('segment');
    const items = await listMemoryItems(sql, {
      ...(scopeQ !== undefined ? { scope: memoryScope(scopeQ) } : {}),
      ...(segment !== undefined ? { segment: str(segment, 'segment', 120) } : {}),
    });
    return c.json({ items });
  });

  app.post('/control/v1/agent/memory', async (c) => {
    controlGate(c);
    const body = await bodyJson(c);
    const res = await createMemoryItem(
      sql,
      {
        scope: memoryScope(body.scope),
        ...(body.segment !== undefined && body.segment !== null
          ? { segment: str(body.segment, 'segment', 120) }
          : {}),
        content: str(body.content, 'content', 500),
      },
      requireIdemKey(c),
    );
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body);
  });

  app.patch('/control/v1/agent/memory/:id', async (c) => {
    controlGate(c);
    const id = uuidParam(c, 'id');
    const body = await bodyJson(c);
    const patch: { content?: string; pinned?: boolean } = {};
    if ('content' in body) patch.content = str(body.content, 'content', 500);
    if ('pinned' in body) {
      if (typeof body.pinned !== 'boolean') {
        throw new HttpError(422, 'BAD_REQUEST', 'pinned must be a boolean', { field: 'pinned' });
      }
      patch.pinned = body.pinned;
    }
    if (!Object.keys(patch).length) {
      throw new HttpError(422, 'BAD_REQUEST', 'no updatable fields in body');
    }
    const res = await patchMemoryItem(sql, id, patch, requireIdemKey(c));
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body);
  });

  app.delete('/control/v1/agent/memory/:id', async (c) => {
    controlGate(c);
    const res = await deleteMemoryItem(sql, uuidParam(c, 'id'), requireIdemKey(c));
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body);
  });

  app.get('/control/v1/leads/:id/facts', async (c) => {
    controlGate(c);
    return c.json({ facts: await listLeadFacts(sql, uuidParam(c, 'id')) });
  });

  app.put('/control/v1/leads/:id/facts/:key', async (c) => {
    controlGate(c);
    const body = await bodyJson(c);
    const res = await putLeadFact(
      sql,
      uuidParam(c, 'id'),
      str(c.req.param('key'), 'key', 60),
      {
        value: str(body.value, 'value', 500),
        ...(body.confidence !== undefined ? { confidence: body.confidence as number } : {}),
      },
      requireIdemKey(c),
    );
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body);
  });

  app.delete('/control/v1/leads/:id/facts/:key', async (c) => {
    controlGate(c);
    const res = await deleteLeadFact(
      sql,
      uuidParam(c, 'id'),
      str(c.req.param('key'), 'key', 60),
      requireIdemKey(c),
    );
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body);
  });

  app.get('/control/v1/meetings/status', async (c) => {
    controlGate(c);
    return c.json(await meetingsStatus(sql));
  });

  app.get('/control/v1/meetings', async (c) => {
    controlGate(c);
    const scope = c.req.query('scope');
    const leadId = c.req.query('lead_id');
    const dateQ = (name: string): Date | undefined => {
      const raw = c.req.query(name);
      if (!raw) return undefined;
      const d = new Date(raw);
      if (Number.isNaN(d.getTime())) {
        throw new HttpError(422, 'BAD_REQUEST', `${name} must be an ISO-8601 timestamp`);
      }
      return d;
    };
    const from = dateQ('from');
    const to = dateQ('to');
    if (leadId && !UUID_RE.test(leadId)) {
      throw new HttpError(400, 'BAD_REQUEST', 'lead_id must be a uuid');
    }
    const meetings = await listMeetings(sql, {
      ...(scope === 'upcoming' || scope === 'past' || scope === 'all' ? { scope } : {}),
      ...(leadId ? { leadId } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    });
    return c.json({ meetings });
  });

  // Same token format as the agent's links — both resolve identically.
  app.get('/control/v1/meetings/link', async (c) => {
    controlGate(c);
    const leadId = str(c.req.query('lead_id'), 'lead_id', 64);
    if (!UUID_RE.test(leadId)) {
      throw new HttpError(400, 'BAD_REQUEST', 'lead_id must be a uuid');
    }
    const lead = await controlTx(
      sql,
      async (tx) => (await tx`select id from leads where id = ${leadId}`)[0],
    );
    if (!lead) throw new HttpError(404, 'LEAD_NOT_FOUND', 'lead not found');
    return c.json({ url: await bookingLink(sql, leadId, staffSecret) });
  });

  // Same pipeline as the public booking endpoint.
  app.post('/control/v1/meetings', async (c) => {
    controlGate(c);
    const key = requireIdemKey(c);
    const body = await bodyJson(c);
    // bookMeetingTx must run INSIDE the claim tx — a nested controlTx grabs a second
    // pooled conn and ~10 concurrent bookings deadlock the pool; gcal read stays outside (no network in-tx).
    const input = parseBookInput({
      leadId: str(body.leadId, 'leadId', 64),
      start: str(body.start, 'start', 64),
      bookerName: body.name ? str(body.name, 'name', 200) : null,
      bookerContact: body.contact ? str(body.contact, 'contact', 300) : null,
      source: 'staff',
      ...(typeof body.durationMin === 'number' ? { durationMin: body.durationMin } : {}),
    });
    const gcalBusy = await bookBusyWindows(input.start);
    const res = await claimControl(sql, key, async (tx) => {
      const out = await bookMeetingTx(tx, input, new Date(), gcalBusy);
      return { status: 201, body: { meeting: meetingJson(out.meeting), created: out.created } };
    });
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    if (!res.replayed && res.body.created) {
      emitControlEvent('meeting.change', res.body.meeting.id);
      if (res.body.meeting.leadId) emitControlEvent('lead.change', res.body.meeting.leadId);
    }
    // Effects run on fresh claims AND replays — a crash leaves replay as the retry point;
    // re-read so the response carries the provisioned roomUrl/gcalEventId.
    await ensureMeetingEffects(sql, res.body.meeting.id);
    const fresh = await controlTx(
      sql,
      async (tx) =>
        (await tx<MeetingRow[]>`select * from meetings where id = ${res.body.meeting.id}`)[0],
    );
    return c.json({ meeting: fresh ? meetingJson(fresh) : res.body.meeting }, res.status as 201);
  });

  app.patch('/control/v1/meetings/:id', async (c) => {
    controlGate(c);
    const body = await bodyJson(c);
    const res = await patchMeeting(
      sql,
      uuidParam(c, 'id'),
      {
        ...(body.status !== undefined
          ? {
              status: (() => {
                const s = str(body.status, 'status', 20);
                if (!['cancelled', 'done', 'no_show'].includes(s)) {
                  throw new HttpError(422, 'BAD_REQUEST', `unknown status '${s}'`);
                }
                return s as 'cancelled' | 'done' | 'no_show';
              })(),
            }
          : {}),
        ...(body.startsAt !== undefined ? { startsAt: str(body.startsAt, 'startsAt', 64) } : {}),
        ...(body.endsAt !== undefined ? { endsAt: str(body.endsAt, 'endsAt', 64) } : {}),
      },
      requireIdemKey(c),
    );
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body, res.status as 200);
  });

  app.get('/control/v1/agent/runs', async (c) => {
    controlGate(c);
    const { listRuns } = await import('./crm/runs.ts');
    return c.json(
      await listRuns(sql, {
        kind: c.req.query('kind'),
        status: c.req.query('status'),
        leadId: c.req.query('lead_id'),
        limit: Number(c.req.query('limit') ?? 50) || 50,
        scheduled: c.req.query('scheduled') === '1',
        cursor: c.req.query('cursor'),
      }),
    );
  });

  app.get('/control/v1/agent/runs/:id', async (c) => {
    controlGate(c);
    const { getRun } = await import('./crm/runs.ts');
    return c.json({ run: await getRun(sql, uuidParam(c, 'id')) });
  });

  // Work that hasn't started leaves the lead's mailbox; a turn in progress runs to its end.
  app.post('/control/v1/agent/runs/:id/cancel', async (c) => {
    controlGate(c);
    const id = uuidParam(c, 'id');
    const { cancelRun } = await import('./crm/runs.ts');
    const res = await claimControl(sql, requireIdemKey(c), async (tx) => {
      const out = await cancelRun(tx, id);
      return { status: 200, body: { ok: true as const, status: out.status, leadId: out.leadId } };
    });
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    if (!res.replayed && res.body.status === 'canceled') {
      emitControlEvent('run.update', id);
      if (res.body.leadId) emitControlEvent('lead.change', res.body.leadId);
    }
    return c.json({ ok: true, status: res.body.status });
  });

  // The one staff entry point (ADR 0016): "agent, do <kind> for these leads / the board".
  // Single-lead asks fail loudly (404/422); bulk asks report what they skipped and why.
  app.post('/control/v1/agent/requests', async (c) => {
    controlGate(c);
    const body = await bodyJson(c);
    const kind = str(body.kind, 'kind', 40);
    if (!(JOB_KINDS as readonly string[]).includes(kind)) {
      throw new HttpError(422, 'BAD_REQUEST', `kind must be ${JOB_KINDS.join('|')}`);
    }
    const rawIds =
      body.leadIds !== undefined ? body.leadIds : body.leadId !== undefined ? [body.leadId] : [];
    if (
      !Array.isArray(rawIds) ||
      rawIds.length > 200 ||
      rawIds.some((id) => typeof id !== 'string' || !UUID_RE.test(id))
    ) {
      throw new HttpError(422, 'BAD_REQUEST', 'leadIds must be an array of ≤200 uuids');
    }
    const threadId = body.threadId != null ? str(body.threadId, 'threadId', 64) : null;
    if (threadId && !UUID_RE.test(threadId)) {
      throw new HttpError(400, 'BAD_REQUEST', 'threadId must be a uuid');
    }
    if (threadId && rawIds.length > 1) {
      throw new HttpError(422, 'BAD_REQUEST', 'threadId takes a single lead');
    }
    // strategist reviews the whole board — a lead-bound row would eat the weekly slot
    if (kind === 'strategist' && (rawIds.length || threadId)) {
      throw new HttpError(422, 'BAD_REQUEST', 'strategist requests take no leads');
    }
    if (body.focus != null) str(body.focus, 'focus', 2000);
    const wantChannel = isSendChannel(body.channel) ? body.channel : null;
    if (body.channel != null && body.channel !== 'auto' && !wantChannel) {
      throw new HttpError(422, 'BAD_REQUEST', 'channel must be auto|whatsapp|instagram|email');
    }
    if (body.draftOnly != null && typeof body.draftOnly !== 'boolean') {
      throw new HttpError(422, 'BAD_REQUEST', 'draftOnly must be a boolean');
    }
    const goal = body.goal != null ? agentGoal(body.goal) : null;
    if (body.params != null && (typeof body.params !== 'object' || Array.isArray(body.params))) {
      throw new HttpError(422, 'BAD_REQUEST', 'params must be an object');
    }
    // ids and provenance in params are the server's to set: a stray one would reach a uuid cast
    const {
      threadId: _t,
      messageId: _m,
      briefId: _b,
      briefName: _bn,
      kind: _k,
      text: _x,
      by: _by,
      src: _s,
      ...staffParams
    } = (body.params as Record<string, unknown>) ?? {};
    const cap = staffParams.monidCapUsd;
    if (cap !== undefined && (typeof cap !== 'number' || !(cap >= 0 && cap <= 5)))
      throw new HttpError(422, 'BAD_REQUEST', 'params.monidCapUsd must be a number in 0–5');
    const params: Record<string, unknown> = {
      ...staffParams,
      ...(typeof body.focus === 'string' && body.focus.trim() ? { focus: body.focus.trim() } : {}),
      ...(wantChannel ? { channel: wantChannel } : {}),
      ...(body.draftOnly === true ? { draftOnly: true } : {}),
      ...(goal ? { goal } : {}),
    };
    // params lands verbatim in the mailbox payload (≤32 KB) and crm_turns.params — bound it.
    if (Buffer.byteLength(JSON.stringify(params)) > 6_000)
      throw new HttpError(422, 'PARAMS_TOO_LARGE', 'run params exceed 6 KB');
    const text = goal ? `a equipe definiu a meta '${goal}'` : null;
    type Out = {
      runId?: string;
      runs: { leadId: string | null; runId: string; startAt: string | null }[];
      skipped: { leadId: string; code: string; reason: string }[];
    };
    let capFlagged = false;
    const res = await claimControl<Out>(sql, requireIdemKey(c), async (tx) => {
      const out: Out = { runs: [], skipped: [] };
      let leadIds = [...new Set(rawIds as string[])];
      if (threadId) {
        // A thread-only ask adopts the thread's owner — null lead_id would skip the suppression gate.
        const th = (
          await tx<{ lead_id: string; agent_enabled: boolean }[]>`
            select lead_id, agent_enabled from lead_threads where id = ${threadId}
          `
        )[0];
        if (!th) throw new HttpError(404, 'THREAD_NOT_FOUND', 'thread not found');
        if (leadIds[0] && th.lead_id.toLowerCase() !== leadIds[0].toLowerCase()) {
          throw new HttpError(422, 'BAD_REQUEST', 'threadId does not belong to leadId');
        }
        if (!th.agent_enabled) throw new HttpError(422, 'THREAD_PAUSED', 'thread paused for agent');
        leadIds = [th.lead_id];
      }
      const single = leadIds.length === 1;
      const payload = { ...params, kind, ...(text ? { text } : {}) } as JsonObject;
      if (!leadIds.length) {
        // the board: a hunt is its own discovery actor; the review is the strategist's one actor
        if (kind !== 'discovery' && kind !== 'strategist')
          throw new HttpError(422, 'BAD_REQUEST', `${kind} requests take leads`);
        const d = await requestBoardTx(tx, {
          agent: kind === 'discovery' ? CRM_DISCOVERY_ID : CRM_STRATEGIST_ID,
          subject:
            kind === 'discovery'
              ? { kind: HUNT_SUBJECT, id: randomUUID() }
              : { kind: REVIEW_SUBJECT, id: REVIEW_ID },
          kind: 'staff.request',
          source: 'staff',
          dedupeKey: `crm:staff:${randomUUID()}`,
          payload,
        });
        if (d.mailboxId) out.runs.push({ leadId: null, runId: d.mailboxId, startAt: null });
      }
      for (const id of leadIds) {
        const lead = (
          await tx<
            {
              agent_mode: string;
              archived_at: string | null;
              unsubscribed_at: string | null;
              agent_paused_at: string | null;
            }[]
          >`
            select agent_mode, archived_at, unsubscribed_at, agent_paused_at from leads
            where id = ${id} for update
          `
        )[0];
        // a suppressed lead's turn would stay silent: say so instead of filing it
        const suppressed = !lead
          ? null
          : lead.archived_at
            ? 'lead archived'
            : lead.unsubscribed_at
              ? 'lead unsubscribed'
              : lead.agent_paused_at
                ? 'agent paused'
                : lead.agent_mode === 'off'
                  ? 'agent off'
                  : null;
        if (single && !lead) throw new HttpError(404, 'LEAD_NOT_FOUND', 'lead not found');
        if (single && suppressed) throw new HttpError(422, 'LEAD_SUPPRESSED', suppressed);
        if (!lead || suppressed) {
          out.skipped.push({
            leadId: id,
            code: lead ? 'LEAD_SUPPRESSED' : 'LEAD_NOT_FOUND',
            reason: suppressed ?? 'lead not found',
          });
          continue;
        }
        if (await leadOverCostCapTx(tx, id)) {
          // the cap flag (and its [humano] task) is the explanation
          capFlagged = true;
          out.skipped.push({
            leadId: id,
            code: 'LEAD_COST_CAP',
            reason: 'lead over its agent cost cap',
          });
          continue;
        }
        const d = await requestLeadTx(tx, {
          leadId: id,
          kind: 'staff.request',
          source: 'staff',
          dedupeKey: `crm:staff:${randomUUID()}`,
          payload: { ...payload, ...(threadId ? { threadId } : {}) },
        });
        // the goal sticks only once the lead is actually served
        if (goal)
          await tx`update leads set agent_goal = ${goal}, updated_at = now() where id = ${id}`;
        if (d.mailboxId)
          out.runs.push({
            leadId: id,
            runId: d.mailboxId,
            startAt: d.deliverAt?.toISOString() ?? null,
          });
      }
      if (out.runs[0]) out.runId = out.runs[0].runId;
      // Return 422, don't throw — the committed claim keeps the cap flag and replays idempotently.
      if (single && !out.runs.length) {
        return {
          status: 422,
          body: {
            error: {
              code: 'LEAD_COST_CAP',
              message:
                'lead over its agent cost cap — raise guardrails.leadLifetimeCostCapUsd or retire the lead',
            },
          } as never,
        };
      }
      return { status: out.runs.length ? 201 : 200, body: out };
    });
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    if (!res.replayed) {
      for (const r of res.body.runs ?? []) emitControlEvent('run.update', r.runId);
      // cap refusals wrote flag+task; goals changed the card — lead.change refreshes both
      if (capFlagged || res.status === 422 || (goal && res.body.runs?.length))
        emitControlEvent('lead.change');
    }
    return c.json(res.body, res.status as 201);
  });

  app.get('/control/v1/agent/metrics', async (c) => {
    controlGate(c);
    const days = c.req.query('days') ?? '7';
    if (days !== '7' && days !== '30') {
      throw new HttpError(422, 'BAD_REQUEST', 'days must be 7 or 30');
    }
    return c.json(await agentMetrics(sql, Number(days) as 7 | 30));
  });

  // the scheduler's routines: cadence, next run, last recorded outcome (ADR 0016)
  app.get('/control/v1/agent/routines', async (c) => {
    controlGate(c);
    return c.json({ routines: await listRoutines(sql) });
  });

  // the `agent` setting with defaults applied — what the runner actually reads
  app.get('/control/v1/agent/config', async (c) => {
    controlGate(c);
    c.header('cache-control', 'no-store');
    return c.json(await controlTx(sql, agentSettingTx));
  });

  app.patch('/control/v1/agent/config', async (c) => {
    controlGate(c);
    const patch = (await bodyJson(c)) as AgentSettingPatch;
    const res = await patchAgentSetting(sql, patch, requireIdemKey(c));
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body);
  });

  app.post('/control/v1/agent/reset-instructions', async (c) => {
    controlGate(c);
    const raw = (await boundedText(c)).trim();
    const body = raw ? parseJsonObject(raw) : {};
    const rawScope = body.scope ?? 'all';
    if (
      typeof rawScope !== 'string' ||
      !(RESET_INSTRUCTION_SCOPES as readonly string[]).includes(rawScope)
    ) {
      throw new HttpError(
        422,
        'BAD_REQUEST',
        `scope must be ${RESET_INSTRUCTION_SCOPES.join(' | ')}`,
        { field: 'scope' },
      );
    }
    const res = await resetAgentInstructions(
      sql,
      rawScope as ResetInstructionsScope,
      requireIdemKey(c),
    );
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body);
  });

  app.get('/control/v1/leads/:id/autonomy', async (c) => {
    controlGate(c);
    const id = uuidParam(c, 'id');
    const out = await controlTx(sql, (tx) => explainAutonomyTx(tx, id));
    if (!out) throw new HttpError(404, 'LEAD_NOT_FOUND', 'lead not found');
    return c.json(out);
  });

  app.get('/control/v1/agent/wakeups', async (c) => {
    controlGate(c);
    // ADR spells the param `leadId`; `lead_id` stays accepted for callers
    // that already emit snake_case.
    const leadId = c.req.query('leadId') ?? c.req.query('lead_id') ?? null;
    if (leadId && !UUID_RE.test(leadId)) {
      throw new HttpError(400, 'BAD_REQUEST', 'leadId must be a uuid');
    }
    const status = c.req.query('status') ?? 'pending';
    if (!['pending', 'fired', 'canceled', 'all'].includes(status)) {
      throw new HttpError(400, 'BAD_REQUEST', 'status must be pending|fired|canceled|all');
    }
    const rawLimit = c.req.query('limit');
    const limit = rawLimit === undefined ? 100 : Number(rawLimit);
    if (!Number.isInteger(limit)) {
      throw new HttpError(400, 'BAD_REQUEST', 'limit must be an integer');
    }
    const wakeups = await listWakeups(sql, {
      leadId,
      status: status === 'all' ? null : (status as 'pending' | 'fired' | 'canceled'),
      limit,
    });
    return c.json({ wakeups });
  });

  app.post('/control/v1/agent/wakeups/:id/cancel', async (c) => {
    controlGate(c);
    const id = uuidParam(c, 'id');
    const res = await cancelWakeup(sql, id, requireIdemKey(c));
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    if (!res.replayed && res.body.wakeup.leadId)
      emitControlEvent('lead.change', res.body.wakeup.leadId);
    return c.json(res.body);
  });

  app.get('/control/v1/agent/briefs', async (c) => {
    controlGate(c);
    const rows = await controlTx(
      sql,
      (tx) =>
        tx`select id, name, query, segment, city, target, enabled, last_run_at, created_at,
                  note, created_by
           from discovery_briefs order by created_at desc`,
    );
    return c.json({ briefs: rows });
  });

  app.post('/control/v1/agent/briefs', async (c) => {
    controlGate(c);
    const body = await bodyJson(c);
    // A blank definition would schedule a useless daily run.
    const name = str(body.name, 'name', 120).trim();
    const query = str(body.query, 'query', 500).trim();
    if (!name) throw new HttpError(422, 'BAD_REQUEST', 'name must be non-empty', { field: 'name' });
    if (!query)
      throw new HttpError(422, 'BAD_REQUEST', 'query must be non-empty', { field: 'query' });
    const segment = body.segment == null ? null : str(body.segment, 'segment', 80);
    const city = body.city == null ? null : str(body.city, 'city', 120);
    let enabled = true;
    if (body.enabled !== undefined && body.enabled !== null) {
      if (typeof body.enabled !== 'boolean')
        throw new HttpError(422, 'BAD_REQUEST', 'enabled must be a boolean', { field: 'enabled' });
      enabled = body.enabled;
    }
    let target: number | null = null;
    if (body.target !== undefined && body.target !== null && body.target !== '') {
      const n = Number(body.target);
      if (!Number.isInteger(n) || n < 1 || n > 1000)
        throw new HttpError(422, 'BAD_REQUEST', 'target must be an integer in [1, 1000]');
      target = n;
    }
    const res = await claimControl(sql, requireIdemKey(c), async (tx) => {
      const row = (
        await tx`
          insert into discovery_briefs (name, query, segment, city, target, enabled)
          values (${name}, ${query}, ${segment}, ${city}, ${target}, ${enabled})
          returning id, name, query, segment, city, target, enabled, last_run_at, created_at,
                    note, created_by
        `
      )[0]!;
      return { status: 201, body: { brief: row } };
    });
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    if (!res.replayed) emitControlEvent('run.update', res.body.brief.id);
    return c.json(res.body, res.status as 201);
  });

  app.patch('/control/v1/agent/briefs/:id', async (c) => {
    controlGate(c);
    const id = uuidParam(c, 'id');
    const body = await bodyJson(c);
    // Partial patch — absent keys untouched, explicit null clears
    // segment/city/target.
    const set: Record<string, unknown> = {};
    // Same contract as POST — a blank name/query would schedule a useless run.
    if ('name' in body) {
      const v = str(body.name, 'name', 120).trim();
      if (!v) throw new HttpError(422, 'BAD_REQUEST', 'name must be non-empty', { field: 'name' });
      set.name = v;
    }
    if ('query' in body) {
      const v = str(body.query, 'query', 500).trim();
      if (!v)
        throw new HttpError(422, 'BAD_REQUEST', 'query must be non-empty', { field: 'query' });
      set.query = v;
    }
    if ('segment' in body)
      set.segment = body.segment == null ? null : str(body.segment, 'segment', 80);
    if ('city' in body) set.city = body.city == null ? null : str(body.city, 'city', 120);
    if ('enabled' in body) {
      if (typeof body.enabled !== 'boolean')
        throw new HttpError(422, 'BAD_REQUEST', 'enabled must be a boolean', { field: 'enabled' });
      set.enabled = body.enabled;
    }
    if ('target' in body) {
      if (body.target === null) set.target = null;
      else {
        const n = Number(body.target);
        if (!Number.isInteger(n) || n < 1 || n > 1000)
          throw new HttpError(422, 'BAD_REQUEST', 'target must be an integer in [1, 1000]');
        set.target = n;
      }
    }
    if (!Object.keys(set).length)
      throw new HttpError(422, 'BAD_REQUEST', 'no updatable fields in body');
    const res = await claimControl(sql, requireIdemKey(c), async (tx) => {
      const cur = (
        await tx<
          { enabled: boolean }[]
        >`select enabled from discovery_briefs where id = ${id} for update`
      )[0];
      if (!cur) throw new HttpError(404, 'BRIEF_NOT_FOUND', 'brief not found');
      // Refire promptly on definition change/re-enable; rearmed_at restarts
      // the dead-streak window so old zero-yield history can't instantly re-pause.
      if (
        'query' in set ||
        'segment' in set ||
        'city' in set ||
        'target' in set ||
        (set.enabled === true && !cur.enabled)
      ) {
        set.last_run_at = null;
        set.note = null;
        set.rearmed_at = new Date();
      }
      const row = (
        await tx`
          update discovery_briefs set ${tx(set)} where id = ${id}
          returning id, name, query, segment, city, target, enabled, last_run_at, created_at,
                    note, created_by
        `
      )[0]!;
      return { status: 200, body: { brief: row } };
    });
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    if (!res.replayed) emitControlEvent('run.update', res.body.brief.id);
    return c.json(res.body);
  });

  app.delete('/control/v1/agent/briefs/:id', async (c) => {
    controlGate(c);
    const res = await claimControl(sql, requireIdemKey(c), async (tx) => {
      const row = (
        await tx`delete from discovery_briefs where id = ${uuidParam(c, 'id')} returning id`
      )[0];
      if (!row) throw new HttpError(404, 'BRIEF_NOT_FOUND', 'brief not found');
      return { status: 200, body: { ok: true } };
    });
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    if (!res.replayed) emitControlEvent('run.update', uuidParam(c, 'id'));
    return c.json(res.body);
  });

  app.get('/control/v1/agent/segments', async (c) => {
    controlGate(c);
    return c.json({ segments: await segmentStats(sql) });
  });

  app.get('/control/v1/channels/health', async (c) => {
    controlGate(c);
    return c.json({ channels: await channelHealth(sql) });
  });

  // status = live socket state so the UI doesn't guess from QR presence. On the gateway it is the
  // session row's, and pairing is by code only.
  app.get('/control/v1/wa/qr', async (c) => {
    controlGate(c);
    const { platformTransport } = await import('./platform-whatsapp/transport.ts');
    if (platformTransport() === 'gateway') {
      const { readPlatformSession } = await import('./platform-whatsapp/session.ts');
      const row = await readPlatformSession(sql);
      const state = row?.state ?? 'off';
      const pairing =
        state === 'pairing' &&
        !!row?.pair_code &&
        (!row.pair_code_expires_at || row.pair_code_expires_at > new Date());
      return c.json({
        qr: null,
        status:
          state === 'open'
            ? 'open'
            : state === 'connecting' || state === 'pairing'
              ? 'connecting'
              : 'off',
        me: state === 'open' && row?.phone ? { phone: row.phone, name: row.account_name } : null,
        transport: 'gateway',
        state,
        detail: row?.detail ?? null,
        pairCode: pairing ? row!.pair_code : null,
        pairCodeExpiresAt: pairing ? (row!.pair_code_expires_at?.toISOString() ?? null) : null,
      });
    }
    const rows = await controlTx(
      sql,
      (tx) =>
        tx<
          { value: { qr: string | null } | null }[]
        >`select value from control_settings where key = 'wa_qr'`,
    );
    const { waStatus, waIdentity } = await import('./crm/channels/whatsapp.ts');
    return c.json({
      qr: rows[0]?.value?.qr ?? null,
      status: waStatus(),
      me: waIdentity(),
      transport: 'socket',
    });
  });

  // WhatsApp "conectar com número" flow — staff sends digits, Baileys returns the code.
  app.post('/control/v1/wa/pair-code', async (c) => {
    controlGate(c);
    const body = await bodyJson(c);
    const phone = str(body.phone, 'phone', 40);
    // Claimed so a retry replays the issued code; failures throw for a genuinely fresh retry.
    const res = await claimControl(sql, requireIdemKey(c), async () => {
      // on the gateway, pairCode asks the session row for a code and waits for it
      const { pairCode } = await import('./crm/channels/whatsapp.ts');
      try {
        return { status: 200, body: { code: await pairCode(sql, phone) } };
      } catch (e) {
        throw new HttpError(422, 'BAD_REQUEST', e instanceof Error ? e.message : String(e));
      }
    });
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    if (!res.replayed) emitControlEvent('channel.health', 'whatsapp');
    return c.json(res.body, res.status as 200);
  });

  // Unpair + restart the socket so a fresh QR emits; claimed so a retried logout can't race re-pairing.
  app.post('/control/v1/wa/logout', async (c) => {
    controlGate(c);
    const res = await claimControl(sql, requireIdemKey(c), async (tx) => {
      const { platformTransport, VENDUA_SESSION } =
        await import('./platform-whatsapp/transport.ts');
      if (platformTransport() === 'gateway') {
        // the gateway logs out on WhatsApp's side and wipes the login
        await tx`
          update platform_wa_sessions set wipe_requested_at = now(), pair_requested_at = null,
            pair_code = null, pair_code_expires_at = null, updated_at = now()
          where name = ${VENDUA_SESSION}`;
        return { status: 200, body: { ok: true } };
      }
      const { logoutWa, ensureSocket } = await import('./crm/channels/whatsapp.ts');
      const integration = await getIntegration(sql, 'whatsapp');
      const accountId = (integration?.config.accountId as string) ?? 'default';
      await logoutWa(sql, accountId);
      void ensureSocket(sql, integration).catch((e) =>
        waLog.error({ err: e }, 'post-logout restart failed'),
      );
      return { status: 200, body: { ok: true } };
    });
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    if (!res.replayed) emitControlEvent('channel.health', 'whatsapp');
    return c.json(res.body, res.status as 200);
  });

  // Instagram login wizard — the sidecar runs Instagram's steps; Core relays them and
  // stores the resulting credential. Claimed so a retried submit replays instead of
  // re-sending a one-time code; only responses are stored, never the password.
  app.get('/control/v1/ig/status', async (c) => {
    controlGate(c);
    const { igStatus, reconcileInstagram } = await import('./crm/channels/instagram.ts');
    await reconcileInstagram(sql, await getIntegration(sql, 'instagram'), false);
    return c.json(igStatus());
  });

  const igClaim = (c: Context, work: () => Promise<unknown>) =>
    claimControl(sql, requireIdemKey(c), async () => ({ status: 200, body: await work() })).then(
      (res) => {
        if (res.replayed) c.header('x-idempotent-replay', 'true');
        else emitControlEvent('channel.health', 'instagram');
        return c.json(res.body as never, res.status as 200);
      },
    );

  app.post('/control/v1/ig/login/start', async (c) => {
    controlGate(c);
    // an empty body is the default (Android app) login; older CRMs send none
    const raw = (await boundedText(c, 1024)).trim();
    const mode = raw ? parseJsonObject(raw).mode : undefined;
    if (mode !== undefined && mode !== 'app' && mode !== 'web') {
      throw new HttpError(422, 'BAD_REQUEST', 'mode must be app or web', { field: 'mode' });
    }
    const { igLoginStart } = await import('./crm/channels/instagram.ts');
    return igClaim(c, async () => ({ step: await igLoginStart(sql, mode) }));
  });

  app.post('/control/v1/ig/login/submit', async (c) => {
    controlGate(c);
    const body = await bodyJson(c);
    const raw = body.input ?? {};
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new HttpError(422, 'BAD_REQUEST', 'input must be an object', { field: 'input' });
    }
    const entries = Object.entries(raw as Record<string, unknown>);
    if (entries.length > 10) {
      throw new HttpError(422, 'BAD_REQUEST', 'input has too many fields', { field: 'input' });
    }
    const input: Record<string, string> = {};
    for (const [k, v] of entries) {
      const limit = k === 'captcha_token' ? 16_384 : 500;
      if (k.length > 60 || typeof v !== 'string' || v.length > limit) {
        throw new HttpError(422, 'BAD_REQUEST', 'invalid login input field or value length', {
          field: 'input',
        });
      }
      input[k] = v;
    }
    const { igLoginSubmit } = await import('./crm/channels/instagram.ts');
    return igClaim(c, async () => ({ step: await igLoginSubmit(sql, input) }));
  });

  app.post('/control/v1/ig/login/cookies', async (c) => {
    controlGate(c);
    const body = await bodyJson(c);
    const cookies = str(body.cookies, 'cookies', 64_000);
    const { igLoginCookies } = await import('./crm/channels/instagram.ts');
    return igClaim(c, async () => ({ step: await igLoginCookies(sql, cookies) }));
  });

  app.post('/control/v1/ig/login/cancel', async (c) => {
    controlGate(c);
    const { igLoginCancel } = await import('./crm/channels/instagram.ts');
    return igClaim(c, async () => {
      await igLoginCancel(sql);
      return { ok: true };
    });
  });

  app.post('/control/v1/ig/logout', async (c) => {
    controlGate(c);
    const { igLogout } = await import('./crm/channels/instagram.ts');
    return igClaim(c, async () => {
      await igLogout(sql);
      return { ok: true };
    });
  });

  // Sidecar → Core events (inbound DMs, read receipts, connection state, rotated cookies), HMAC-signed
  // with the sidecar secret; a uniform 404 for anything unsigned hides the route.
  let igEventBucket = { count: 0, resetAt: 0 };
  app.post('/control/v1/ig/events', async (c) => {
    const ig = await import('./crm/channels/instagram.ts');
    const integration = await getIntegration(sql, 'instagram');
    // getIntegration only returns the enabled row — spelled out so a disabled driver
    // visibly drops even correctly signed events
    const secret =
      integration?.enabled && integration.driver === 'sidecar' ? ig.igSecretFor(integration) : null;
    const raw = await boundedText(c);
    if (
      !secret ||
      !ig.igEventSignatureOk(
        secret,
        c.req.header('x-ig-timestamp'),
        c.req.header('x-ig-signature'),
        raw,
      )
    ) {
      throw new HttpError(404, 'NOT_FOUND', 'not found');
    }
    const nowMs = Date.now();
    if (igEventBucket.resetAt <= nowMs) igEventBucket = { count: 0, resetAt: nowMs + 60_000 };
    if (++igEventBucket.count > 600) {
      throw new HttpError(429, 'RATE_LIMITED', 'event rate exceeded — retry in a minute');
    }
    const evt = ig.parseIgEvent(parseJsonObject(raw));
    const msg = await ig.applyIgEvent(sql, evt, secret);
    if (!msg) return c.json({ ok: true });
    const res = await ingestInbound(sql, {
      channel: 'instagram',
      from: msg.username ? `@${msg.username}` : `ig:${msg.fromFbid}`,
      ...(msg.name ? { fromName: msg.name } : {}),
      body: msg.text,
      providerMessageId: msg.id,
      externalThreadId: msg.fromFbid,
      ...(msg.sentAt ? { sentAt: msg.sentAt } : {}),
    });
    return c.json(res, 'ignored' in res ? 200 : 201);
  });

  // Shared webhook secret gates inbound posts — channels can't carry the staff cookie.
  const webhookSecret =
    process.env.VENDUA_WEBHOOK_SECRET ||
    createHmac('sha256', staffSecret).update('vendua.webhook').digest('hex');
  // Constant-time compare of digests: no timing delta, no length leak, and a multi-byte header
  // of the right character count can't make timingSafeEqual throw (a 500)
  const webhookSecretOk = (h: string | undefined) => constantTimeEqual(h, webhookSecret);
  // Cap inbound — an accepted message writes rows and launches an LLM run.
  let webhookBucket = { count: 0, resetAt: 0 };
  app.post('/control/v1/webhooks/:channel', async (c) => {
    // Shared secret or Resend svix signature (Resend can't set custom headers).
    const sharedOk = webhookSecretOk(c.req.header('x-vendua-webhook'));
    const svix = svixHeaders(c);
    // Verify svix before charging the bucket — forged headers must not spend quota.
    let raw: string | undefined;
    let svixOk = false;
    if (
      !sharedOk &&
      svix &&
      process.env.RESEND_WEBHOOK_SECRET &&
      // raw param compare — channel() would 422 and reveal the route exists
      c.req.param('channel') === 'email'
    ) {
      raw = await boundedText(c);
      svixOk = svixVerified(raw, svix, process.env.RESEND_WEBHOOK_SECRET);
    }
    if (!sharedOk && !svixOk) {
      throw new HttpError(404, 'NOT_FOUND', 'not found');
    }
    const nowMs = Date.now();
    if (webhookBucket.resetAt <= nowMs) {
      webhookBucket = { count: 0, resetAt: nowMs + 60_000 };
    }
    if (++webhookBucket.count > 240) {
      throw new HttpError(429, 'RATE_LIMITED', 'webhook rate exceeded — retry in a minute');
    }
    // 'manual' threads are staff notes — no webhook mints inbound activity under them.
    const chan = channel(c.req.param('channel'));
    if (chan !== 'email' && chan !== 'whatsapp') {
      throw new HttpError(422, 'BAD_REQUEST', 'channel must be email|whatsapp');
    }
    if (!sharedOk) {
      const res = await ingestResendEvent(sql, raw!, svix!);
      return c.json(res, 'ignored' in res ? 200 : 201);
    }
    const body = parseJsonObject(raw ?? (await boundedText(c)));
    // At-least-once delivery — a stable id or retries mint duplicates.
    const rawMsgId = body.messageId ?? body.message_id;
    if (rawMsgId == null || String(rawMsgId).trim() === '') {
      throw new HttpError(422, 'BAD_REQUEST', 'messageId is required for webhook dedupe', {
        field: 'messageId',
      });
    }
    const res = await ingestInbound(sql, {
      channel: chan,
      from: str(body.from ?? body.sender, 'from', 200),
      ...(body.fromName || body.from_name
        ? { fromName: str(body.fromName ?? body.from_name, 'fromName', 200) }
        : {}),
      ...(body.subject ? { subject: str(body.subject, 'subject', 300) } : {}),
      body: str(body.text ?? body.body ?? body.html, 'body', 8000),
      providerMessageId: str(rawMsgId, 'messageId', 200),
    });
    return c.json(res, 'ignored' in res ? 200 : 201);
  });

  // Unauthenticated — the token IS the credential; uniform 404, rate-limited per IP.
  const bookHits = new Map<string, { count: number; resetAt: number }>();
  const bookRate = (c: Context) => {
    const ip = clientIp(c, controlIpFlags);
    const now = Date.now();
    for (const [k, v] of bookHits) if (v.resetAt <= now) bookHits.delete(k);
    const bucket = bookHits.get(ip);
    if (!bucket || bucket.resetAt <= now) {
      bookHits.set(ip, { count: 1, resetAt: now + 60_000 });
    } else if (++bucket.count > 60) {
      throw new HttpError(429, 'RATE_LIMITED', 'too many requests — retry in a minute');
    }
  };
  // A foreign Origin is never the page we served — same same-origin rule as controlGate.
  const bookSameOrigin = (c: Context) => {
    const origin = c.req.header('origin');
    if (!origin) return;
    const reqHost =
      (trustProxy ? c.req.header('x-forwarded-host') : undefined) ?? c.req.header('host');
    let originHost: string | null = null;
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = null;
    }
    if (!originHost || (reqHost && originHost !== reqHost)) {
      throw new HttpError(403, 'BAD_ORIGIN', 'cross-origin booking request');
    }
  };

  app.get('/agendar', (c) => {
    c.header('cache-control', 'no-store');
    // no-referrer — the ?t= token must not leak via Referer.
    c.header('referrer-policy', 'no-referrer');
    return c.html(BOOKING_PAGE);
  });

  app.get('/book/v1/slots', async (c) => {
    bookRate(c);
    const leadId = verifyBookingToken(str(c.req.query('t') ?? '', 't', 500), staffSecret);
    if (!leadId) throw new HttpError(404, 'NOT_FOUND', 'not found');
    const lead = await controlTx(
      sql,
      async (tx) =>
        (
          await tx<{ name: string; whatsapp: string | null; phone: string | null }[]>`
            select name, whatsapp, phone from leads where id = ${leadId} and archived_at is null
          `
        )[0],
    );
    if (!lead) throw new HttpError(404, 'NOT_FOUND', 'not found');
    const [{ cfg, slots }, existing] = await Promise.all([
      availableSlots(sql, new Date()),
      nextMeetingForLead(sql, leadId),
    ]);
    return c.json({
      leadName: lead.name,
      leadWhats: lead.whatsapp ?? lead.phone ?? null,
      // roomConfigured drives the page's copy.
      roomConfigured: Boolean(cfg.roomUrl) || rooms.dailyConfigured(),
      slotMinutes: cfg.slotMinutes,
      tz: cfg.tz,
      existing,
      slots: slots.map((s) => ({ start: s.start.toISOString(), end: s.end.toISOString() })),
    });
  });

  app.post('/book/v1/book', async (c) => {
    bookRate(c);
    bookSameOrigin(c);
    const body = await bodyJson(c);
    const leadId = verifyBookingToken(str(body.t ?? '', 't', 500), staffSecret);
    if (!leadId) throw new HttpError(404, 'NOT_FOUND', 'not found');
    const out = await bookMeeting(sql, {
      leadId,
      start: str(body.start, 'start', 64),
      bookerName: body.name ? str(body.name, 'name', 200) : null,
      bookerContact: body.contact ? str(body.contact, 'contact', 300) : null,
      source: 'link',
    });
    // created=false is the idempotent replay — same meeting, no side effects.
    return c.json({ meeting: out.meeting }, out.created ? 201 : 200);
  });

  app.post('/book/v1/cancel', async (c) => {
    bookRate(c);
    bookSameOrigin(c);
    const body = await bodyJson(c);
    const leadId = verifyBookingToken(str(body.t ?? '', 't', 500), staffSecret);
    if (!leadId) throw new HttpError(404, 'NOT_FOUND', 'not found');
    // `m` pins which meeting to cancel — without it a retry with multiple
    // scheduled meetings could walk to the next one.
    const m = body.m !== undefined && body.m !== null ? str(body.m, 'm', 64) : undefined;
    if (m && !UUID_RE.test(m)) throw new HttpError(400, 'BAD_REQUEST', 'm must be a uuid');
    return c.json({ meeting: await cancelByLead(sql, leadId, m) });
  });

  // Prod serves the built app; dev hits vite :5195 (proxies /control/v1 here).
  const CONTROL_DIST = join(import.meta.dir, '../../../apps/control/dist');
  const ADMIN_DIST = join(import.meta.dir, '../../../apps/admin/dist');
  const SPA_MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.webmanifest': 'application/manifest+json',
    '.json': 'application/json',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.map': 'application/json',
    '.txt': 'text/plain; charset=utf-8',
  };
  // before the SPA catch-all below, or its GET /control/* shadows the staff API
  mountCommerce({
    app,
    storefront,
    checkout,
    sql,
    sessionSecret,
    controlGate,
    requireIdemKey,
    idempotency,
    trustProxy,
    proxyHops: Number.isInteger(proxyHops) && proxyHops >= 0 ? proxyHops : 0,
    cepLookup: cepLookup ?? viaCep,
    geocode,
    places,
    orderHub,
    orderWatch,
    provider,
    publicOrigin: (c) => adminOrigin(c),
    storeDomain: publicStoreDomain,
  });
  mountWebChat({ checkout, sql, sessionSecret, idempotency, media: ears.media });
  mountCartReminder({ checkout, sql, sessionSecret, idempotency });
  mountUsualReminder({ checkout, sql, sessionSecret, idempotency });
  mountParty({ storefront, checkout, sql, sessionSecret, idempotency });
  mountShopperPlans({ storefront, checkout, sql, sessionSecret, idempotency });

  mountControlBilling({
    app,
    sql,
    controlGate,
    provider,
    notify: merchantNotify,
    storeDomain: publicStoreDomain,
    signupReady: signupReady ?? (() => signupReadiness(sql, provider)),
  });
  mountControlCustomers({ app, sql, controlGate, storeDomain: publicStoreDomain });
  mountInstanceReset({
    app,
    sql,
    controlGate,
    requireIdemKey,
    enabled: allowReset ?? false,
    onRequested: onResetRequested,
  });
  mountStoreReset({ app, sql, controlGate, requireIdemKey, provider, domains: domainProviders });
  mountCrmReset({ app, sql, controlGate, requireIdemKey });
  mountSavedViews({ app, sql, controlGate, requireIdemKey });
  mountIncidentsControl({ app, sql, controlGate });
  mountAgentRuntimeControl({ app, sql, controlGate });
  mountAgentRuntimeAi({ app, sql, controlGate, storeDomain: publicStoreDomain });
  mountCampaignRoutes({ app, sql, controlGate });
  mountSiteCatalog(app, sql);
  mountWebAnalytics({
    app,
    sql,
    controlGate,
    trustProxy,
    proxyHops: Number.isInteger(proxyHops) && proxyHops >= 0 ? proxyHops : 0,
  });
  mountControlPartners({
    app,
    sql,
    controlGate,
    idemKey: controlIdemKey,
    trustProxy,
    proxyHops: Number.isInteger(proxyHops) && proxyHops >= 0 ? proxyHops : 0,
  });
  mountSiteLeads({
    app,
    sql,
    trustProxy,
    proxyHops: Number.isInteger(proxyHops) && proxyHops >= 0 ? proxyHops : 0,
  });
  mountImportsControl({ app, sql, controlGate });
  mountTelegram({
    app,
    sql,
    controlGate,
    fetch: telegramFetch,
    ...(duaMedia !== undefined ? { media: duaMedia.media } : {}),
  });
  const fleetD =
    fleet ??
    fleetDeps(sql, {
      storeDomain: publicStoreDomain,
      adminHost: adminDomain ?? null,
      notify: merchantNotify,
    });
  mountFleet({ app, sql, controlGate, deps: fleetD, edgeSecret });
  // site sob medida: the CRM's queue and GitHub's webhook (signed, so no controlGate)
  mountSiteBuilder({ app, sql, controlGate, deps: fleetD.site });
  mountDomainRoutes({ app, sql, controlGate, syncSecret });
  mountCrmMcp({
    app,
    sql,
    sessionSecret,
    staffSecret,
    mcpToken,
    crmHost: crmHost ?? process.env.VENDUA_CRM_HOST,
    trustProxy,
    proxyHops: Number.isInteger(proxyHops) && proxyHops >= 0 ? proxyHops : 0,
    staffGuessGate,
    controlGate,
    requireIdemKey,
    markInternalRequest: (req) => internalMcpRequests.add(req),
    cimdFetch,
  });

  mountStorefrontPlatform({
    app,
    storefront,
    checkout,
    sql,
    controlGate,
    requireIdemKey,
    idempotency,
    trustProxy,
    proxyHops: Number.isInteger(proxyHops) && proxyHops >= 0 ? proxyHops : 0,
  });

  // Staff hand a store to its owner: the first merchant user (then Equipe in the admin takes over).
  app.get('/control/v1/storefronts/:slug/merchant-users', async (c) => {
    controlGate(c);
    const t = await resolver.resolveBySlug(str(c.req.param('slug'), 'slug', 60));
    if (!t) throw new HttpError(404, 'TENANT_NOT_FOUND', 'no such storefront');
    const users = await withTenant(
      sql,
      t.id,
      (tx) => tx`
        select id, name, phone, role, status, last_seen_at as "lastSeenAt" from merchant_users
        where tenant_id = ${t.id} order by created_at
      `,
    );
    return c.json({ users });
  });
  app.post('/control/v1/storefronts/:slug/merchant-users', async (c) => {
    controlGate(c);
    const t = await resolver.resolveBySlug(str(c.req.param('slug'), 'slug', 60));
    if (!t) throw new HttpError(404, 'TENANT_NOT_FOUND', 'no such storefront');
    const body = await bodyJson(c);
    const name = str(body.name, 'name', 80).trim();
    const phone = validAdminPhone(body.phone);
    const role = body.role ?? 'owner';
    if (name.length < 2 || !phone || !['owner', 'manager', 'attendant'].includes(role as string))
      throw new HttpError(400, 'BAD_REQUEST', 'name, phone (DDD + number) and role are required');
    const res = await claimControl(sql, requireIdemKey(c), async (tx) => {
      await tx`select set_config('vendua.tenant_id', ${t.id}, true)`;
      const row = (
        await tx`
          insert into merchant_users (tenant_id, name, phone, role) values (${t.id}, ${name}, ${phone}, ${role as string})
          on conflict (tenant_id, phone) do update set name = excluded.name, role = excluded.role, status = 'active'
          returning id, name, phone, role, status
        `
      )[0];
      return { status: 201, body: { user: row } };
    });
    if (res.replayed) c.header('x-idempotent-replay', 'true');
    return c.json(res.body as object, res.status as 201);
  });

  // Serves a built SPA under `prefix`; unmatched `<prefix>/v1/*` GETs 404 as JSON.
  const serveSpa =
    (prefix: '/control' | '/admin', dist: string, hint: string) => async (c: Context) => {
      const path = new URL(c.req.url).pathname;
      if (path.startsWith(`${prefix}/v1`)) {
        return c.json({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404);
      }
      if (!existsSync(dist)) {
        return c.html(
          `<!doctype html><title>venduá</title><p style="font-family:monospace">${hint}</p>`,
        );
      }
      const rel = normalize(path.slice(prefix.length)).replace(/^[/\\]+/, '');
      let file = join(dist, rel);
      if (!file.startsWith(dist)) {
        throw new HttpError(404, 'NOT_FOUND', 'not found');
      }
      if (!rel || !existsSync(file) || statSync(file).isDirectory()) {
        file = join(dist, 'index.html');
      }
      const ext = extname(file);
      c.header('content-type', SPA_MIME[ext] ?? 'application/octet-stream');
      // Only assets/ is content-hashed by vite — root files (sw.js, manifest,
      // icons) must revalidate or PWA updates never roll out.
      const hashed = rel.startsWith('assets/');
      c.header(
        'cache-control',
        ext === '.html' ? 'no-store' : hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
      );
      // Cloudflare keeps "no-cache" files at the edge and can hand out a stale copy while it
      // revalidates: an old sw.js reads as a new version to the app. Keep them off the CDN.
      if (!hashed) c.header('cdn-cache-control', 'no-store');
      return c.body(await Bun.file(file).arrayBuffer());
    };

  app.get('/control', (c) => c.redirect('/control/'));
  app.get(
    '/control/*',
    serveSpa(
      '/control',
      CONTROL_DIST,
      'control app not built — <code>cd apps/control && bun run dev</code> (vite :5195) or <code>bun run build</code> for prod.',
    ),
  );

  // Merchant admin (docs/merchant-admin.md): API at /admin/v1, the app at /admin/.
  // With its own domain, store hosts stop serving it: a storefront's third-party scripts
  // share the store's origin and could call /admin/v1 with the merchant's cookie.
  if (adminDomain) {
    const onAdminHost = async (c: Context, next: () => Promise<void>) => {
      const host = (c.req.header('host') ?? new URL(c.req.url).host).toLowerCase();
      if (host === adminDomain) return next();
      const url = new URL(c.req.url);
      if (c.req.method === 'GET' && !url.pathname.startsWith('/admin/v1'))
        return c.redirect(`https://${adminDomain}${url.pathname}${url.search}`, 301);
      return c.json({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404);
    };
    app.use('/admin', onAdminHost);
    app.use('/admin/*', onAdminHost);
  }
  const admin: AdminApp = new Hono();
  // an app shell older than Core's floor gets one answer: update in the store (ADR 0044 §2)
  admin.use('*', clientFloor());
  mountAdmin({
    app,
    admin,
    sql,
    sessionSecret,
    hub: liveHub,
    presence,
    trustProxy,
    proxyHops: Number.isInteger(proxyHops) && proxyHops >= 0 ? proxyHops : 0,
    otpSender: otpSender ?? whatsappOtpSender(sql),
    idempotency,
    storeDomain: publicStoreDomain,
    provider,
    notify: merchantNotify,
    signupReady: signupReady ?? (() => signupReadiness(sql, provider)),
    publicOrigin: adminOrigin,
    geocode,
    places,
    cepLookup: cepLookup ?? viaCep,
    domains: domainProviders,
    fleet: fleetD,
    copilotMedia: ears,
  });
  app.route('/admin/v1', admin);
  // the app's over-the-air bundle and its links (ADR 0044): before the SPA's catch-all
  mountBundleZip(app);
  mountWellKnown(app);
  app.get('/admin', (c) => c.redirect('/admin/'));
  app.get(
    '/admin/*',
    serveSpa(
      '/admin',
      ADMIN_DIST,
      'admin app not built — <code>cd apps/admin && bun run dev</code> (vite :5196) or <code>bun run build</code> for prod.',
    ),
  );

  app.route('/storefront/v1', storefront);
  app.route('/checkout/v1', checkout);

  app.notFound((c) => c.json({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404));
  return app;
}
