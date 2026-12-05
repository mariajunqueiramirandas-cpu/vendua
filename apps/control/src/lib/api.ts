// typed /control/v1 client — cookie session, x-vendua-staff CSRF marker, per-mutation Idempotency-Key

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    /** Core's `error.details` (e.g. `{ field }` on a 422) */
    public details?: Record<string, unknown> | undefined,
  ) {
    super(message);
  }
}

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/control/v1${path}`, {
    credentials: 'same-origin',
    ...init,
    headers: {
      'content-type': 'application/json',
      'x-vendua-staff': '1',
      ...(init.method && init.method !== 'GET' ? { 'idempotency-key': crypto.randomUUID() } : {}),
      ...init.headers,
    },
  });
  if (res.status === 404) {
    let code = 'NOT_FOUND';
    try {
      code = ((await res.json()) as { error?: { code?: string } }).error?.code ?? code;
    } catch {
      /* gate 404s are json too */
    }
    throw new ApiError(404, code, 'not found');
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as {
      error?: { code?: string; message?: string; details?: Record<string, unknown> };
    };
    throw new ApiError(
      res.status,
      data.error?.code ?? 'ERROR',
      data.error?.message ?? res.statusText,
      data.error?.details,
    );
  }
  const ct = res.headers.get('content-type') ?? '';
  return (ct.includes('json') ? res.json() : res.text()) as Promise<T>;
}

export interface AgentPlanStep {
  key?: 'situation' | 'need' | 'value' | 'next_step';
  step: string;
  status: 'todo' | 'done' | 'skip';
  note: string | null;
}
export interface Lead {
  id: string;
  name: string;
  /** the store this lead became (Control Plane provisioning) */
  tenantId: string | null;
  businessName: string | null;
  phone: string | null;
  whatsapp: string | null;
  /** proven evidence the number carries whatsapp (inbound/explicit write);
   *  false = discovery-derived from `phone` — send may not reach. */
  whatsappVerified: boolean;
  email: string | null;
  instagram: string | null;
  website: string | null;
  city: string | null;
  segment: string | null;
  source: string | null;
  owner: string | null;
  tags: string[];
  dealValueCents: number | null;
  state: 'lead' | 'contacted' | 'invited' | 'live';
  agentMode: 'off' | 'draft' | 'auto';
  agentGoal: 'negotiation' | 'meeting';
  agentPlan: AgentPlanStep[];
  fitScore: number | null;
  fitReason: string | null;
  intentScore: number | null;
  intentReason: string | null;
  emailBouncedAt: string | null;
  nextActionAt: string | null;
  lostReason: string | null;
  archivedAt: string | null;
  unsubscribedAt: string | null;
  agentPausedAt: string | null;
  discoveredVia: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface LeadListItem extends Lead {
  score: number;
  openTasks: number;
  /** open tasks past their due date */
  overdueTasks: number;
  pendingDrafts: number;
  lastActivityAt: string | null;
}
export interface Activity {
  id: string;
  leadId: string;
  kind: string;
  body: string | null;
  meta: Record<string, unknown>;
  createdBy: string;
  at: string;
}
export interface TaskPatch {
  title?: string;
  dueAt?: string | null;
  snooze?: '1d' | '1w';
  done?: boolean;
}
export interface BulkLeadPatch {
  ids: string[];
  state?: Lead['state'];
  archived?: boolean;
  addTags?: string[];
  removeTags?: string[];
}
export interface BulkLeadResult {
  id: string;
  state: Lead['state'];
  archivedAt: string | null;
  tags: string[];
}
/** a staff member's named pipeline filters (URL params of /pipeline) */
export interface SavedView {
  id: string;
  member: string;
  name: string;
  params: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}
export interface Task {
  id: string;
  leadId: string;
  title: string;
  dueAt: string | null;
  doneAt: string | null;
  createdBy: string;
  createdAt: string;
  leadName?: string;
  businessName?: string | null;
}
export interface ThreadItem {
  id: string;
  leadId: string;
  leadName: string;
  businessName: string | null;
  leadState: string;
  channel: 'email' | 'whatsapp' | 'instagram' | 'manual';
  subject: string | null;
  agentEnabled: boolean;
  lastMessageAt: string | null;
  messageCount: number;
  lastBody: string | null;
  lastDirection: 'in' | 'out' | null;
  pendingDrafts: number;
  needsReply: boolean;
}
export interface Message {
  id: string;
  threadId: string;
  direction: 'in' | 'out';
  author: string;
  body: string;
  status: string;
  providerMessageId: string | null;
  agentRunId: string | null;
  /** compose-time subject snapshot — what actually dispatches (email) */
  subject: string | null;
  /** failure/rejection reason — 'falhou'/'rejeitado' rows carry it */
  error: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  /** a WhatsApp voice note: in, the lead's (the body is its transcript); out, the agent's */
  audio?: boolean;
  /** the lead's machine answering our send (a WhatsApp greeting or away message), not a person */
  autoReply?: boolean;
  /** The channel confirmed that the recipient read this message. */
  seen?: boolean;
  createdAt: string;
}

export type LeadCleanupChannel = Exclude<ThreadItem['channel'], 'manual'>;

export interface LeadCleanupFilter {
  channel: LeadCleanupChannel | 'all';
  minDays: number;
  scheduledOnly: boolean;
}

export interface LeadCleanupRef {
  leadId: string;
  lastMessageId: string;
  version: string;
}

export interface LeadCleanupItem extends LeadCleanupRef {
  name: string;
  channel: LeadCleanupChannel;
  threadId: string;
  lastOutboundAt: string;
  lastOutboundBody: string;
  lastOutboundStatus: 'sent' | 'delivered';
  seen: boolean;
  nextActionAt: string | null;
  hadHumanReply: boolean;
  recommendation: { decision: 'archive' | 'keep'; reason: string } | null;
}
export interface ThreadView {
  thread: {
    id: string;
    leadId: string;
    channel: string;
    subject: string | null;
    agentEnabled: boolean;
    externalId: string | null;
    lastMessageAt: string | null;
    createdAt: string;
  };
  lead: Lead;
  messages: Message[];
}
export interface Draft {
  id: string;
  threadId: string;
  leadId: string;
  leadName: string;
  businessName: string | null;
  leadState: string;
  channel: string;
  body: string;
  /** compose-time subject snapshot — editing keeps the reviewed subject */
  subject: string | null;
  author: string;
  createdAt: string;
}
export interface Integration {
  id: string;
  kind: string;
  driver: string;
  enabled: boolean;
  config: Record<string, unknown>;
  secretRef: string | null;
  /** effective env var the driver reads — secretRef or its built-in default */
  secretName: string | null;
  secretPresent: boolean | null;
  createdAt: string;
  updatedAt: string;
}
export type TelegramLevel = 'off' | 'silent' | 'normal' | 'ping';
export interface TelegramKind {
  kind: string;
  category: string;
  level: TelegramLevel;
  label: string;
  hint: string | null;
  /** edits an earlier card; its level only governs the extra reply */
  follows: boolean;
}
export interface TelegramSetting {
  levels: Record<string, TelegramLevel>;
  digest: { enabled: boolean; hour: number };
  excerpts: boolean;
}
export interface TelegramOverview {
  catalog: {
    levels: TelegramLevel[];
    categories: { key: string; emoji: string; label: string; hint: string }[];
    kinds: TelegramKind[];
  };
  app: {
    ok: boolean;
    reason: string | null;
    enabled: boolean;
    botId: string | null;
    username: string | null;
    firstName: string | null;
    botUrl: string | null;
    tokenEnv: string;
    tokenPresent: boolean;
    webhookPath: string;
    webhookUrl: string;
  };
  setting: TelegramSetting;
  state: {
    mutes: Record<string, string>;
    commands: { hash: string; at: string } | null;
    commandsCurrent: boolean;
    commandsError: { at: string; message: string } | null;
    lastError: { at: string; message: string } | null;
  };
  queue: {
    pending: number;
    failed: number;
    skipped: number;
    sent: number;
    last: string | null;
    oldest: string | null;
  };
  failures: { kind: string; error: string | null; at: string }[];
  team: {
    members: number;
    linked: number;
    recipients: { chatId: string; name: string; username: string | null }[];
  };
}
export interface TelegramConnect {
  botId: string;
  username: string;
  firstName: string;
  botUrl: string;
  webhook: { url: string; ok: boolean; error: string | null };
}
export interface TelegramLink {
  url: string;
  expiresAt: string;
}
export interface AgentRun {
  id: string;
  kind: string;
  status: string;
  lead_id: string | null;
  thread_id: string | null;
  tokens_in: number;
  tokens_out: number;
  cost_cents: number;
  outcome?: string | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  /** queued rows only — the earliest-start the run is waiting on */
  run_at?: string | null;
  /** why the run exists (ADR 0016) */
  source?: TriggerSource;
  /** a promise to the lead or staff — the preset never parks it */
  promised?: boolean;
  lead_name?: string | null;
  /** thread-bound runs only — staff pause holds the run queued */
  thread_agent_enabled?: boolean | null;
  steps?: unknown[];
  params?: Record<string, unknown>;
}
/** Privacy-first page views; the site also measures identified browser sessions. */
export type WebProperty = 'site' | 'admin';
export type AnalyticsDays = 7 | 30 | 90;
export interface WebReport {
  property: WebProperty;
  days: AnalyticsDays;
  totals: { visitors: number; pageviews: number; prevVisitors: number; prevPageviews: number };
  audience: (BrowserCounts & { sessions: number }) | null;
  series: { day: string; visitors: number; pageviews: number }[];
  pages: { path: string; visitors: number; pageviews: number }[];
  referrers: { referrer: string; visitors: number }[];
  campaigns: {
    source: string;
    medium: string;
    campaign: string;
    visitors: number;
    signups: number;
    activated: number;
  }[];
  actions: { event: string; action: string; path: string; count: number }[];
  devices: { device: 'mobile' | 'tablet' | 'desktop'; visitors: number }[];
}
interface BrowserCounts {
  uniqueVisitors: number;
  returningVisitors: number;
  unlinkedViews: number;
}

export interface StoreFunnel extends BrowserCounts {
  sessions: number;
  pageviews: number;
  carts: number;
  checkouts: number;
  /** storefront checkouts that placed an order */
  ordered: number;
  paid: number;
  /** every channel's orders, cancelled and refunded left out */
  orders: number;
  revenueCents: number;
}
/** The storefront funnel across every store (Kernel beacon + Core's order_placed). */
export type PartnerKind = 'contador' | 'fornecedor' | 'agencia' | 'consultor' | 'outro';
export type PartnerStatus = 'pending' | 'active' | 'paused' | 'rejected';
export interface Partner {
  id: string;
  code: string;
  name: string;
  kind: PartnerKind;
  phone: string;
  email: string | null;
  city: string | null;
  pixKey: string | null;
  note: string | null;
  status: PartnerStatus;
  commissionBps: number;
  commissionMonths: number;
  approvedAt: string | null;
  createdAt: string;
  link: string | null;
  stores: number;
  dueCents: number;
  paidCents: number;
}
export interface StoreReferral {
  tenantId: string;
  name: string;
  slug: string;
  referrer: string | null;
  createdAt: string;
  rewardedAt: string | null;
}
export interface PartnerDetail {
  partner: Partner;
  stores: { tenantId: string; name: string; slug: string; createdAt: string }[];
  commissions: {
    id: string;
    store: string;
    invoiceNumber: number;
    paidCents: number;
    commissionCents: number;
    status: 'due' | 'paid' | 'void';
    createdAt: string;
  }[];
  payouts: {
    id: string;
    totalCents: number;
    commissions: number;
    paidAt: string;
    note: string | null;
  }[];
}
export type NewPartner = {
  name: string;
  kind: PartnerKind;
  phone: string;
  email?: string;
  city?: string;
  pixKey?: string;
  note?: string;
  code?: string;
};
export type PartnerPatch = {
  name?: string;
  kind?: PartnerKind;
  code?: string;
  status?: PartnerStatus;
  commissionBps?: number;
  commissionMonths?: number;
  email?: string | null;
  city?: string | null;
  pixKey?: string | null;
  note?: string | null;
};

export interface SignupReport {
  days: AnalyticsDays;
  siteVisitors: number;
  signup: { step: string; visitors: number }[];
  setup: { step: string; visitors: number }[];
  stores: {
    created: number;
    trialing: number;
    paid: number;
    firstOrder: number;
    medianDaysToFirstOrder: number | null;
  };
}

export interface StorefrontReport {
  days: AnalyticsDays;
  totals: StoreFunnel & { stores: number; avgTicketCents: number | null };
  series: { day: string; sessions: number; orders: number }[];
  stores: (StoreFunnel & { tenantId: string; slug: string; name: string })[];
  paidSources: { source: string; medium: string; campaign: string; paid: number }[];
}

export interface AgentMetrics {
  window: { from: string; to: string };
  byKind: {
    kind: string;
    runs: number;
    done: number;
    failed: number;
    canceled: number;
    /** share of done runs whose journal holds a clean action tool result */
    actedRate: number;
    avgSteps: number;
    costUsd: number;
    avgCostUsd: number;
  }[];
  outbound: { sent: number; drafted: number; approved: number; rejected: number };
  replies: { leadsContacted: number; leadsReplied: number; replyRate: number };
  sales?: {
    bySource: {
      source: string;
      leads: number;
      signups: number;
      activated: number;
      paid: number;
      optedOut: number;
    }[];
    inboundRequests: number;
    awaitingReply: number;
    medianResponseSeconds: number | null;
    handoffs: number;
  };
  /** null until the agent_wakeups migration deploys */
  wakeups: { pending: number; fired: number } | null;
}
export interface Stats {
  total: number;
  byState: Record<string, { count: number; valueCents: number }>;
  bySource: { key: string; count: number; valueCents: number }[];
  bySegment: { key: string; count: number; valueCents: number }[];
  everReached: Record<string, number>;
  medianDaysInState: Record<string, number>;
  /** leads that entered 'live' in the last 30d — the "won" read. */
  won30d: { count: number; valueCents: number };
  openTasks: number;
  overdueTasks: number;
  pendingDrafts: number;
  discoveredThisWeek: number;
  agent30d: { runs: number; tokens: number; costCents: number };
  forecast: {
    weightedCents: number;
    byState: Record<
      string,
      { count: number; valueCents: number; probability: number; weightedCents: number }
    >;
    trend: { takenOn: string; weightedCents: number; valueCents: number }[];
  };
}
export interface Snapshot {
  id: string;
  takenOn: string;
  byState: Record<string, { count: number; valueCents: number }>;
  weightedCents: number;
  agentCostCents: number;
  createdAt: string;
}
export interface DupeGroup {
  field: string;
  value: string;
  leads: { id: string; name: string; businessName: string | null; state: string }[];
}
export interface Brief {
  id: string;
  name: string;
  query: string;
  segment: string | null;
  city: string | null;
  target: number | null;
  enabled: boolean;
  last_run_at: string | null;
  created_at: string;
  /** Auto-pause reason or a strategist proposal's rationale — system-written. */
  note: string | null;
  /** 'strategist' = a proposed draft (starts disabled, staff approves). */
  created_by: 'staff' | 'strategist';
}
export interface SegmentStat {
  segment: string;
  leads: number;
  leads30d: number;
  contacted: number;
  replied: number;
  live: number;
  costCents: number;
  cplCents: number | null;
}
export interface IgAccount {
  username: string;
  name?: string;
  igid?: string;
  fbid?: string;
}
export interface IgCaptcha {
  iframeURL: string;
  instance: string;
}

export interface IgStep {
  type: 'input' | 'wait' | 'captcha' | 'complete';
  stepId: string;
  instructions: string;
  fields?: { id: string; name: string; type: string; options?: string[] }[];
  captcha?: IgCaptcha;
  /** the Android login's letters captcha (a data: URL) */
  image?: string;
  /** number to tap on the device approving the login */
  code?: string;
  /** a wait step that can go back to choosing another verification method */
  back?: boolean;
  account?: IgAccount;
}
export interface IgStatus {
  state: 'off' | 'connecting' | 'open' | 'error';
  error?: { code: string; message: string } | null;
  account?: IgAccount | null;
  /** a login the sidecar still holds open — the card resumes it */
  login?: IgStep | null;
}
/** POST /crm/reset (Core's crm/reset.ts): what zeroing the sales side takes */
export interface CrmResetCounts {
  leads: number;
  /** of those, the ones that became a store (the store stays) */
  storeLeads: number;
  conversations: number;
  meetings: number;
  memories: number;
  campaigns: number;
  briefs: number;
}

export interface ChannelHealth {
  channel: 'whatsapp' | 'instagram' | 'email';
  sent: number;
  failed: number;
  blocked: number;
  blockedByReason: Record<string, number>;
  bounced: number;
  failureRate: number | null;
  alert: boolean;
}
export interface Meeting {
  id: string;
  leadId: string | null;
  leadName: string | null;
  startsAt: string;
  endsAt: string;
  status: 'scheduled' | 'cancelled' | 'done' | 'no_show';
  roomUrl: string | null;
  bookerName: string | null;
  bookerContact: string | null;
  source: 'link' | 'staff' | 'agent';
  gcalEventId: string | null;
  reminder24hAt: string | null;
  reminder1hAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface MeetingStatus {
  cfg: {
    roomUrl: string | null;
    publicBaseUrl: string;
    tz: string;
    slotMinutes: number;
    bufferMinutes: number;
    horizonDays: number;
    weekly: Record<string, [string, string][]>;
    bookingUrl: string | null;
  };
  room: { provider: 'daily' | 'static'; lastError: string | null };
  gcal: {
    configured: boolean;
    calendarId: string | null;
    clientEmail: string | null;
    lastError: string | null;
  };
}

export type AutonomyLevel = 'off' | 'copilot' | 'supervised' | 'autopilot';
export interface AutonomyReason {
  code: string;
  message: string;
}
export interface AutonomyExplanation {
  level: AutonomyLevel;
  canRun: boolean;
  sendMode: 'auto' | 'draft' | 'blocked';
  /** ordered — the first reason is the decisive one */
  reasons: AutonomyReason[];
}
export type RunKind = 'triage' | 'reply' | 'outreach' | 'discovery' | 'strategist' | 'campaign';
export interface Wakeup {
  id: string;
  leadId: string | null;
  leadName: string | null;
  kind: RunKind;
  at: string;
  focus: string;
  status: 'pending' | 'fired' | 'canceled';
  requested: boolean;
  createdBy: 'agent' | 'staff';
  createdByRunId: string | null;
  firedRunId: string | null;
  cancelReason: string | null;
  createdAt: string;
}
export interface LeadFact {
  key: string;
  value: string;
  confidence: number;
  source: 'agent' | 'staff';
  sourceRunId: string | null;
  updatedAt: string;
}

const apiBase = {
  login: (key: string) =>
    req<{ ok: true }>('/login', { method: 'POST', body: JSON.stringify({ key }) }),
  logout: () => req<{ ok: true }>('/logout', { method: 'POST' }),
  session: () => req<{ ok: true }>('/session'),

  leads: (q: Record<string, string | undefined> = {}) => {
    const params = new URLSearchParams(
      Object.entries(q).filter(([, v]) => v) as [string, string][],
    );
    return req<{ leads: LeadListItem[]; nextCursor: string | null }>(
      `/leads${params.size ? `?${params}` : ''}`,
    );
  },
  createLead: (fields: Record<string, unknown>) =>
    req<{ lead: Lead; runId?: string }>('/leads', { method: 'POST', body: JSON.stringify(fields) }),
  lead: (id: string) => req<{ lead: LeadListItem }>(`/leads/${id}`),
  patchLead: (id: string, patch: Record<string, unknown>) =>
    req<{ lead: Lead }>(`/leads/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteLead: (id: string) => req<{ ok: true }>(`/leads/${id}`, { method: 'DELETE' }),
  unsubscribe: (id: string) => req<{ ok: true }>(`/leads/${id}/unsubscribe`, { method: 'POST' }),
  /** The one way to ask the agent for work (ADR 0016): the board (no leads), one lead, or many. */
  requestAgent: (r: AgentRequest) =>
    req<AgentRequestResult>('/agent/requests', {
      method: 'POST',
      body: JSON.stringify(r),
    }),
  stats: () => req<Stats>('/stats'),
  snapshotNow: () => req<{ snapshot: Snapshot }>('/stats/snapshot', { method: 'POST' }),
  duplicates: () => req<{ groups: DupeGroup[] }>('/leads/duplicates'),
  reviewLeadsForCleanup: (
    filter: LeadCleanupFilter & { cursor: string | null; criteria: string },
  ) =>
    req<{ leads: LeadCleanupItem[]; nextCursor: string | null }>('/leads/cleanup/review', {
      method: 'POST',
      body: JSON.stringify(filter),
    }),
  archiveReviewedLeads: (input: LeadCleanupFilter & { leads: LeadCleanupRef[] }) =>
    req<{ archived: string[]; skipped: string[] }>('/leads/cleanup/archive', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  importCsv: (csv: string) =>
    req<{ created: number; skipped: { reason: string; name?: string }[] }>('/leads/import', {
      method: 'POST',
      headers: { 'content-type': 'text/csv' },
      body: csv,
    }),

  activities: (leadId: string) => req<{ activities: Activity[] }>(`/leads/${leadId}/activities`),
  addActivity: (leadId: string, kind: string, body: string) =>
    req<{ activity: Activity }>(`/leads/${leadId}/activities`, {
      method: 'POST',
      body: JSON.stringify({ kind, body }),
    }),
  leadThreads: (leadId: string) =>
    req<{ threads: { id: string; channel: string; agentEnabled: boolean }[] }>(
      `/leads/${leadId}/threads`,
    ),
  newThread: (leadId: string, channel: string) =>
    req<{ thread: { id: string; channel: string; agentEnabled: boolean } }>(
      `/leads/${leadId}/threads`,
      { method: 'POST', body: JSON.stringify({ channel }) },
    ),
  tasks: (q: { leadId?: string; done?: string } = {}) => {
    const params = new URLSearchParams(
      Object.entries(q).filter(([, v]) => v) as [string, string][],
    );
    return req<{ tasks: Task[] }>(`/tasks${params.size ? `?${params}` : ''}`);
  },
  createTask: (leadId: string, title: string, dueAt?: string | null) =>
    req<{ task: Task }>(`/leads/${leadId}/tasks`, {
      method: 'POST',
      body: JSON.stringify({ title, dueAt: dueAt ?? null }),
    }),
  setTaskDone: (id: string, done: boolean) =>
    req<{ task: Task }>(`/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ done }) }),
  /** title / dueAt (null clears) / snooze pushes the due date from max(due, now) */
  patchTask: (id: string, patch: TaskPatch) =>
    req<{ task: Task }>(`/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteTask: (id: string) =>
    req<{ ok: true; leadId: string }>(`/tasks/${id}`, { method: 'DELETE' }),
  /** the pipeline's selection: same effects as one PATCH per lead, ≤ 200 ids, all or nothing */
  bulkLeads: (b: BulkLeadPatch) =>
    req<{ updated: number; leads: BulkLeadResult[] }>('/leads/bulk', {
      method: 'POST',
      body: JSON.stringify(b),
    }),
  views: (member: string) =>
    req<{ views: SavedView[] }>(`/views?member=${encodeURIComponent(member)}`),
  createView: (v: { member: string; name: string; params: Record<string, string> }) =>
    req<{ view: SavedView }>('/views', { method: 'POST', body: JSON.stringify(v) }),
  patchView: (id: string, v: { name?: string; params?: Record<string, string> }) =>
    req<{ view: SavedView }>(`/views/${id}`, { method: 'PATCH', body: JSON.stringify(v) }),
  deleteView: (id: string) => req<{ ok: true }>(`/views/${id}`, { method: 'DELETE' }),

  threads: (q: { channel?: string; q?: string } = {}) => {
    const params = new URLSearchParams(
      Object.entries(q).filter(([, v]) => v) as [string, string][],
    );
    return req<{ threads: ThreadItem[] }>(`/threads${params.size ? `?${params}` : ''}`);
  },
  thread: (id: string) => req<ThreadView>(`/threads/${id}`),
  setThreadAgent: (id: string, enabled: boolean) =>
    req(`/threads/${id}/agent`, { method: 'POST', body: JSON.stringify({ enabled }) }),
  sendThreadMessage: (id: string, body: string, send: boolean, subject?: string) =>
    req<{ message: Message; sent?: { ok: boolean; reason?: string } }>(`/threads/${id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ body, send, ...(subject ? { subject } : {}) }),
    }),

  approvals: () => req<{ drafts: Draft[] }>('/approvals'),
  approve: (id: string) =>
    req<{
      message: Message;
      /** set when the draft was stale — superseded + a regen run queued */
      stale?: boolean;
      runId?: string;
      sent?: { ok: boolean; reason?: string };
    }>(`/messages/${id}/approve`, { method: 'POST' }),
  reject: (id: string) => req<{ message: Message }>(`/messages/${id}/reject`, { method: 'POST' }),

  integrations: () => req<{ integrations: Integration[] }>('/integrations'),
  putIntegration: (kind: string, body: Record<string, unknown>) =>
    req<{ integration: Integration }>(`/integrations/${kind}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  settings: () => req<{ settings: { key: string; value: unknown }[] }>('/settings'),
  putSetting: (key: string, value: unknown) =>
    req<{ key: string; value: unknown }>(`/settings/${key}`, {
      method: 'PUT',
      body: JSON.stringify({ value }),
    }),
  /** whether this instance may be wiped from here (Core's VENDUA_ALLOW_RESET) */
  instance: () => req<{ resetEnabled: boolean; resetRequestedAt: string | null }>('/instance'),
  resetInstance: (confirm: string) =>
    req<{ requestedAt: string }>('/instance/reset', {
      method: 'POST',
      body: JSON.stringify({ confirm }),
    }),
  /** what zeroing the CRM would take now, and the word to type */
  crmReset: () => req<{ word: string; counts: CrmResetCounts }>('/crm/reset'),
  resetCrm: (confirm: string, key: string) =>
    req<CrmResetCounts & { resetAt: string; rows: number }>('/crm/reset', {
      method: 'POST',
      headers: { 'idempotency-key': key },
      body: JSON.stringify({ confirm }),
    }),
  /** `key` stays the same across retries of one confirmation, so a lost answer replays */
  resetStore: (id: string, confirm: string, key: string) =>
    req<{ resetAt: string; rows: number }>(`/stores/${id}/reset`, {
      method: 'POST',
      headers: { 'idempotency-key': key },
      body: JSON.stringify({ confirm }),
    }),
  deleteStore: (id: string, confirm: string, key: string) =>
    req<{ deleted: true; slug: string }>(`/stores/${id}/delete`, {
      method: 'POST',
      headers: { 'idempotency-key': key },
      body: JSON.stringify({ confirm }),
    }),
  waQr: () => req<WaQr>('/wa/qr'),
  waPairCode: (phone: string) =>
    req<{ code: string | null }>('/wa/pair-code', {
      method: 'POST',
      body: JSON.stringify({ phone }),
    }),
  waLogout: () => req<{ ok: true }>('/wa/logout', { method: 'POST' }),
  igStatus: () => req<IgStatus>('/ig/status'),
  /** the Android app's login unless `web` asks for the website's */
  igLoginStart: (mode?: 'web') =>
    req<{ step: IgStep }>('/ig/login/start', {
      method: 'POST',
      ...(mode ? { body: JSON.stringify({ mode }) } : {}),
    }),
  igLoginSubmit: (input: Record<string, string>) =>
    req<{ step: IgStep }>('/ig/login/submit', { method: 'POST', body: JSON.stringify({ input }) }),
  igLoginCookies: (cookies: string) =>
    req<{ step: IgStep }>('/ig/login/cookies', {
      method: 'POST',
      body: JSON.stringify({ cookies }),
    }),
  igLoginCancel: () => req<{ ok: true }>('/ig/login/cancel', { method: 'POST' }),
  igLogout: () => req<{ ok: true }>('/ig/logout', { method: 'POST' }),
  testIntegration: (kind: string) =>
    req<{ ok: boolean; detail: string }>(`/integrations/${kind}/test`, { method: 'POST' }),

  telegram: () => req<TelegramOverview>('/telegram'),
  telegramConnect: (secretRef?: string) =>
    req<TelegramConnect>('/telegram/connect', {
      method: 'POST',
      body: JSON.stringify(secretRef ? { secretRef } : {}),
    }),
  telegramDisconnect: () => req<{ ok: boolean }>('/telegram/disconnect', { method: 'POST' }),
  telegramLink: (memberIndex?: number) =>
    req<TelegramLink>('/telegram/link', {
      method: 'POST',
      body: JSON.stringify(memberIndex !== undefined ? { memberIndex } : {}),
    }),
  telegramTest: () =>
    req<{
      results: { chatId: string; name: string; ok: boolean; error?: string }[];
    }>('/telegram/test', { method: 'POST' }),
  telegramCommands: () =>
    req<{ ok: boolean; error: string | null; commands: number }>('/telegram/commands', {
      method: 'POST',
    }),
  telegramMute: (category: string, minutes: number) =>
    req<{ mutes: Record<string, string> }>(`/telegram/mutes/${category}`, {
      method: 'PUT',
      body: JSON.stringify({ minutes }),
    }),

  runs: (
    q: {
      kind?: string;
      status?: string;
      lead_id?: string;
      limit?: string;
      scheduled?: string;
      cursor?: string;
    } = {},
  ) => {
    const params = new URLSearchParams(
      Object.entries(q).filter(([, v]) => v) as [string, string][],
    );
    return req<{ runs: AgentRun[]; nextCursor?: string }>(
      `/agent/runs${params.size ? `?${params}` : ''}`,
    );
  },
  run: (id: string) => req<{ run: AgentRun }>(`/agent/runs/${id}`),
  cancelRun: (id: string) =>
    req<{ ok: true; status?: string }>(`/agent/runs/${id}/cancel`, { method: 'POST' }),

  agentMetrics: (days: 7 | 30 = 7) => req<AgentMetrics>(`/agent/metrics?days=${days}`),

  webAnalytics: (property: WebProperty, days: AnalyticsDays) =>
    req<WebReport>(`/analytics/web?property=${property}&days=${days}`),
  signupAnalytics: (days: AnalyticsDays) => req<SignupReport>(`/analytics/signup?days=${days}`),
  storefrontAnalytics: (days: AnalyticsDays) =>
    req<StorefrontReport>(`/analytics/storefronts?days=${days}`),

  briefs: () => req<{ briefs: Brief[] }>('/agent/briefs'),
  createBrief: (b: {
    name: string;
    query: string;
    segment?: string | null;
    city?: string | null;
    target?: number | null;
  }) => req<{ brief: Brief }>('/agent/briefs', { method: 'POST', body: JSON.stringify(b) }),
  patchBrief: (id: string, patch: Record<string, unknown>) =>
    req<{ brief: Brief }>(`/agent/briefs/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteBrief: (id: string) => req<{ ok: true }>(`/agent/briefs/${id}`, { method: 'DELETE' }),
  segments: () => req<{ segments: SegmentStat[] }>('/agent/segments'),
  channelHealth: () => req<{ channels: ChannelHealth[] }>('/channels/health'),

  meetings: (q: { scope?: string; leadId?: string; from?: string; to?: string } = {}) => {
    const params = new URLSearchParams(
      Object.entries({ ...q, ...(q.leadId ? { lead_id: q.leadId } : {}) }).filter(
        ([k, v]) => v && k !== 'leadId',
      ) as [string, string][],
    );
    return req<{ meetings: Meeting[] }>(`/meetings${params.size ? `?${params}` : ''}`);
  },
  meetingsStatus: () => req<MeetingStatus>('/meetings/status'),
  bookingLink: (leadId: string) =>
    req<{ url: string }>(`/meetings/link?lead_id=${encodeURIComponent(leadId)}`),
  patchMeeting: (id: string, patch: { status?: string; startsAt?: string; endsAt?: string }) =>
    req<{ meeting: Meeting }>(`/meetings/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),

  leadAutonomy: (id: string) => req<AutonomyExplanation>(`/leads/${id}/autonomy`),
  leadFacts: (id: string) => req<{ facts: LeadFact[] }>(`/leads/${id}/facts`),
  putLeadFact: (id: string, key: string, body: { value: string; confidence?: number }) =>
    req<{ fact: LeadFact }>(`/leads/${id}/facts/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteLeadFact: (id: string, key: string) =>
    req<{ ok: true }>(`/leads/${id}/facts/${encodeURIComponent(key)}`, { method: 'DELETE' }),
  wakeups: (q: { lead_id?: string; status?: string; limit?: string } = {}) => {
    const params = new URLSearchParams(
      Object.entries(q).filter(([, v]) => v) as [string, string][],
    );
    return req<{ wakeups: Wakeup[] }>(`/agent/wakeups${params.size ? `?${params}` : ''}`);
  },
  cancelWakeup: (id: string) =>
    req<{ wakeup: Wakeup }>(`/agent/wakeups/${id}/cancel`, { method: 'POST' }),
};

export const AUTONOMY_LEVELS = ['off', 'copilot', 'supervised', 'autopilot'] as const;

/** Jobs automation can start (triage is staff-only). */
export const AGENT_JOBS = ['reply', 'outreach', 'discovery', 'strategist'] as const;
export type AgentJob = (typeof AGENT_JOBS)[number];

/** Why a run exists (ADR 0016). */
export type TriggerSource =
  | 'inbound'
  | 'callback'
  | 'staff'
  | 'regenerate'
  | 'first_contact'
  | 'followup'
  | 'brief'
  | 'weekly';

export interface AgentRequest {
  kind: RunKind;
  /** none = a board-level run (discovery hunt, weekly review) */
  leadIds?: string[];
  threadId?: string;
  focus?: string;
  channel?: 'auto' | 'whatsapp' | 'instagram' | 'email';
  draftOnly?: boolean;
  goal?: 'negotiation' | 'meeting';
  params?: Record<string, unknown>;
}
export interface AgentRequestResult {
  runId?: string;
  runs: { leadId: string | null; runId: string; startAt: string | null }[];
  skipped: { leadId: string; code: string; reason: string }[];
}

/** One scheduler routine — GET /agent/routines. */
export interface Routine {
  name: string;
  label: string;
  cadence: string;
  enabled: boolean;
  nextAt: string | null;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastOk: boolean | null;
  lastError: string | null;
  lastResult: number | null;
  lastWorkAt: string | null;
  failingSince: string | null;
  runs: number;
  failures: number;
}

/** when the recurring jobs run, in the workspace timezone */
export interface AgentSchedule {
  discoveryHour: number;
  /** 0 = Sunday … 6 = Saturday */
  weeklyDay: number;
  weeklyHour: number;
}

/** The `agent` setting — the one agent config policy.ts reads (ADR 0015). */
export interface AgentConfig {
  level: AutonomyLevel;
  /** false = that job's automation parks; staff runs and lead-asked callbacks still run */
  jobs: Record<AgentJob, boolean>;
  /** ≤8000 chars — standing rules every run carries in its system prompt */
  instructions: string;
  /** strategist self-approves proposed briefs while trailing-7d discovery spend stays under this. 0 = never. */
  weeklyDiscoveryUsd: number;
  schedule: AgentSchedule;
  /** mode a lead starts in when staff didn't pick one: 'auto' follows the level, 'draft' holds every message */
  newLeadMode: { inbound: 'draft' | 'auto'; discovery: 'draft' | 'auto' };
  /** WhatsApp voice notes: answer one with one, send one now and then, in which voice ('' = the default) */
  voice: { replies: boolean; proactive: boolean; speechVoice: string };
}

export const AGENT_CONFIG_GROUPS = ['jobs', 'schedule', 'newLeadMode', 'voice'] as const;
type AgentConfigGroup = (typeof AGENT_CONFIG_GROUPS)[number];
export type AgentConfigPatch = Partial<Omit<AgentConfig, AgentConfigGroup>> & {
  [K in AgentConfigGroup]?: Partial<AgentConfig[K]>;
};

export interface AgentPitch {
  product: string;
  offer: string;
  audience: string;
  tone: string;
  offerRange: string;
  goal: string;
}

export type ResetInstructionsScope = 'all' | 'instructions' | 'pitch';

export type MemoryScope = 'workspace' | 'segment' | 'debrief';
export interface MemoryItem {
  id: string;
  scope: MemoryScope;
  segment: string | null;
  /** ≤500 */
  content: string;
  pinned: boolean;
  source: 'agent' | 'staff' | 'debrief';
  sourceRunId: string | null;
  uses: number;
  createdAt: string;
  updatedAt: string;
}

export type CampaignGoalKind = 'signup' | 'meeting' | 'reply';
export type CampaignScope = 'any' | 'campaign_only';
export type CampaignStatus = 'active' | 'paused' | 'won' | 'stopped' | 'exhausted';

export interface CampaignWip {
  enrolledTotal: number;
  uncontacted: number;
  awaitingReply: number;
  activeConversations: number;
  coldOrExhausted: number;
  pendingDrafts: number;
  openHandoffs: number;
  activeWip: number;
  conversions: number;
}

export interface CampaignSummary {
  id: string;
  title: string;
  objective: string;
  goalKind: CampaignGoalKind;
  goalTarget: number;
  goalProgress: number;
  goalScope: CampaignScope;
  status: CampaignStatus;
  stopReason: string | null;
  focusSegment: string | null;
  focusCity: string | null;
  playbook: string;
  budgetCents: number;
  spentCents: number;
  maxDays: number;
  expiresAt: string;
  maxHuntsPerDay: number;
  targetWip: number;
  checkIntervalMin: number;
  allowExistingLeads: boolean;
  createdBy: string;
  huntsLaunched: number;
  leadsEnrolled: number;
  lastTickAt: string | null;
  nextTickAt: string | null;
  wonAt: string | null;
  endedAt: string | null;
  createdAt: string;
  wip?: CampaignWip;
}

export interface CampaignPreflight {
  autonomyLevel: AutonomyLevel;
  signupOpen: boolean;
  channels: { whatsapp: boolean; instagram: boolean; email: boolean; any: boolean };
  researchReady: boolean;
  whatsappColdRemaining: number | null;
  whatsappColdCap: number;
  instagramColdRemaining: number;
  instagramColdCap: number;
  activeCampaigns: number;
  warnings: string[];
}

export interface CampaignListResponse {
  campaigns: CampaignSummary[];
  preflight: CampaignPreflight;
}

export interface CampaignHuntItem {
  id: string;
  query: string;
  segment: string | null;
  city: string | null;
  target: number | null;
  status: 'queued' | 'done' | 'failed';
  leadsCreated: number;
  costCents: number;
  createdAt: string;
  finishedAt: string | null;
}

export interface CampaignLeadItem {
  id: string;
  name: string;
  businessName: string | null;
  city: string | null;
  segment: string | null;
  state: string;
  origin: 'discovered' | 'revived' | 'matched';
  enrolledAt: string;
  convertedAt: string | null;
}

export interface CampaignTurnItem {
  id: string;
  kind: string;
  status: string;
  source: string;
  leadId: string | null;
  leadName: string | null;
  steps: number;
  leadsCreated: number;
  costCents: number;
  outcome: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface CampaignDetailResponse {
  campaign: CampaignSummary;
  scoreboard: {
    spentCents: number;
    remainingBudgetCents: number;
    hoursRemaining: number;
    huntsTotal: number;
    huntsLast24h: number;
    huntsQueued: number;
    wip: CampaignWip;
    untouchedCrmPool: number;
    health: {
      autonomyLevel: AutonomyLevel;
      signupOpen: boolean;
      whatsappReady: boolean;
      instagramReady: boolean;
      emailReady: boolean;
      researchReady: boolean;
      whatsappColdRemaining: number | null;
      whatsappColdNextSlotAt: string | null;
      instagramColdRemaining: number;
      instagramColdNextSlotAt: string | null;
      inQuietHours: boolean;
      nextSendWindowAt: string;
    };
  };
  hunts: CampaignHuntItem[];
  leads: CampaignLeadItem[];
  turns: CampaignTurnItem[];
}

export interface StartCampaignPayload {
  title: string;
  objective: string;
  goalKind?: CampaignGoalKind | undefined;
  goalTarget?: number | undefined;
  goalScope?: CampaignScope | undefined;
  budgetUsd?: number | undefined;
  maxDays?: number | undefined;
  maxHuntsPerDay?: number | undefined;
  targetWip?: number | undefined;
  focusSegment?: string | undefined;
  focusCity?: string | undefined;
  allowExistingLeads?: boolean | undefined;
  enableAutopilot?: boolean | undefined;
}

const agentV2 = {
  /** the `agent` setting with defaults applied; the Studio writes via putSetting. */
  agentConfig: (signal: AbortSignal) => req<AgentConfig>('/agent/config', { signal }),
  patchAgentConfig: (patch: AgentConfigPatch) =>
    req<AgentConfig>('/agent/config', { method: 'PATCH', body: JSON.stringify(patch) }),
  resetAgentInstructions: (scope: ResetInstructionsScope = 'all') =>
    req<{ scope: ResetInstructionsScope; config: AgentConfig; pitch: AgentPitch }>(
      '/agent/reset-instructions',
      { method: 'POST', body: JSON.stringify({ scope }) },
    ),
  routines: () => req<{ routines: Routine[] }>('/agent/routines'),

  campaigns: (q: { status?: CampaignStatus | 'open'; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (q.status) params.set('status', q.status);
    if (q.limit) params.set('limit', String(q.limit));
    return req<CampaignListResponse>(`/agent/campaigns${params.size ? `?${params}` : ''}`);
  },
  campaign: (id: string) => req<CampaignDetailResponse>(`/agent/campaigns/${id}`),
  startCampaign: (b: StartCampaignPayload) =>
    req<{ campaign: CampaignSummary; mailboxId: string | null }>('/agent/campaigns', {
      method: 'POST',
      body: JSON.stringify(b),
    }),
  pauseCampaign: (id: string, reason?: string) =>
    req<{ campaign: CampaignSummary }>(`/agent/campaigns/${id}/pause`, {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {}),
    }),
  resumeCampaign: (
    id: string,
    b: { extraBudgetUsd?: number | undefined; extendDays?: number | undefined } = {},
  ) =>
    req<{ campaign: CampaignSummary; mailboxId: string | null }>(`/agent/campaigns/${id}/resume`, {
      method: 'POST',
      body: JSON.stringify(b),
    }),
  stopCampaign: (id: string, reason?: string) =>
    req<{ campaign: CampaignSummary }>(`/agent/campaigns/${id}/stop`, {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {}),
    }),
  guideCampaign: (id: string, guidance: string) =>
    req<{ campaign: CampaignSummary; mailboxId: string | null }>(`/agent/campaigns/${id}/guide`, {
      method: 'POST',
      body: JSON.stringify({ guidance }),
    }),
  bumpCampaignBudget: (id: string, addUsd: number) =>
    req<{ campaign: CampaignSummary; resumed: boolean }>(`/agent/campaigns/${id}/budget`, {
      method: 'POST',
      body: JSON.stringify({ addUsd }),
    }),

  memory: (q: { scope?: MemoryScope; segment?: string } = {}) => {
    const params = new URLSearchParams(
      Object.entries(q).filter(([, v]) => v) as [string, string][],
    );
    return req<{ items: MemoryItem[] }>(`/agent/memory${params.size ? `?${params}` : ''}`);
  },
  createMemory: (b: { scope: MemoryScope; segment?: string; content: string }) =>
    req<{ item: MemoryItem }>('/agent/memory', { method: 'POST', body: JSON.stringify(b) }),
  patchMemory: (id: string, patch: { content?: string; pinned?: boolean }) =>
    req<{ item: MemoryItem }>(`/agent/memory/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteMemory: (id: string) => req<{ ok: true }>(`/agent/memory/${id}`, { method: 'DELETE' }),
};

// ── self-serve fleet: billing, plans, custom domains, site requests, incidents ──

export type SubscriptionStatus = 'pending' | 'trialing' | 'active' | 'past_due' | 'cancelled';
export type MpStatus = 'connected' | 'expiring' | 'disconnected' | 'restricted';
export type CustomDomainStatus =
  'ordering' | 'pending_dns' | 'dns_ok' | 'active' | 'repairing' | 'lapsed' | 'failed';
export type DomainOrderStatus =
  'awaiting_payment' | 'queued' | 'pending' | 'registered' | 'conflict' | 'failed' | 'cancelled';
export type SiteRequestStatus = 'requested' | 'in_progress' | 'delivered' | 'cancelled';
export type IncidentSeverity = 'info' | 'degraded' | 'outage';

export interface BillingStore {
  tenantId: string;
  slug: string;
  name: string;
  createdAt: string;
  /** the store's public origin (primary domain first), Core's */
  url: string;
  plan: { id: string; name: string };
  subscription: {
    status: SubscriptionStatus;
    method: 'card' | 'pix';
    currentPeriodEnd: string | null;
    /** set while trialing, kept after it converts (marks the trial used) */
    trialEndsAt: string | null;
    /** the plan ends at currentPeriodEnd (the owner or the team cancelled) */
    cancelAtPeriodEnd?: boolean | undefined;
    /** the owner's downgrade, waiting for the period end */
    pendingPlanId?: string | null | undefined;
    /** the owner's upgrade, waiting for its difference to be paid */
    upgradePlanId?: string | null | undefined;
  } | null;
  /** free months owed (a referral's or the team's), applied at the next charge */
  freeMonthsPending?: number | undefined;
  mercadoPago: MpStatus | null;
  customDomain: {
    id: string;
    host: string;
    status: CustomDomainStatus;
    /** included = registered by Venduá with the plan; connected = the merchant's own */
    source: 'connected' | 'included';
    /** ns = delegated to Venduá's nameservers; cname = records at the merchant's provider */
    method: 'cname' | 'ns';
  } | null;
  /** the latest registrar order for an included domain */
  domainOrder: {
    id: string;
    host: string;
    status: DomainOrderStatus;
    lastError: string | null;
  } | null;
  siteRequest: {
    id: string;
    status: SiteRequestStatus;
    brief: string | null;
    staffNote?: string | null | undefined;
  } | null;
  /** the site builder's task: the live one, else the latest */
  siteTask?: { id: string; status: SiteTaskStatus; dueAt: string } | null | undefined;
  /** the oldest plan invoice still to pay — "marcar como pago" settles it */
  openInvoice?: {
    id: string;
    number: number;
    amountCents: number;
    kind: 'period' | 'upgrade';
    periodStart: string;
    dueAt: string;
  } | null;
}
export interface StoreBillingBody {
  /** now, either way; nothing charged apart — the next charge is at the new price */
  plan: { planId: string; note?: string | undefined };
  /** a trial (or a store waiting for its first payment) becomes a paid plan, free for `months` */
  activate: { months: number; note?: string | undefined };
  'free-months': { months: number; note?: string | undefined };
  'ai-credits': { conversations: number; days: number; note?: string | undefined };
  cancel: Record<string, never>;
  resume: Record<string, never>;
}
export type StoreBillingAction = keyof StoreBillingBody;

export type PlanFeature =
  'customDomain' | 'customSite' | 'kds' | 'printing' | 'loyalty' | 'vendedor' | 'copilot';
export type PlanFeatures = Record<PlanFeature, boolean>;
export interface ControlPlan {
  id: string;
  name: string;
  priceCents: number | null;
  feeBps: number;
  features: PlanFeatures;
  public: boolean;
  sort: number;
  /** free days before the first charge for new stores; 0 = no trial */
  trialDays: number;
  /** the one plan signup and the site preselect */
  recommended: boolean;
  /** Duá conversations a paid month includes */
  aiConversations: number;
  /** Duá conversations the free trial includes */
  aiTrialConversations: number;
  /** stores can pick it; a closed plan shows on the site and in signup but can't be chosen */
  available: boolean;
}
export interface PlanPatch {
  name?: string;
  priceCents?: number;
  public?: boolean;
  trialDays?: number;
  /** true moves the mark here — Core clears it on the other plan */
  recommended?: boolean;
  aiConversations?: number;
  aiTrialConversations?: number;
  /** false closes it to new subscriptions (the recommended plan must stay open) */
  available?: boolean;
  /** merged into the plan's features by Core */
  features?: Partial<PlanFeatures>;
}
/** GET /control/v1/signup: the CRM switch and what self-serve signup waits on */
export interface SignupReadiness {
  on: boolean;
  whatsapp: boolean;
  email: boolean;
  billing: boolean;
  open: boolean;
  /** Core asked MP whether it takes Venduá's token; off = no token set */
  mercadoPago?: {
    state: 'off' | 'ok' | 'test' | 'failed';
    account: string | null;
    detail: string | null;
  };
}
export interface AiPack {
  id: string;
  name: string;
  priceCents: number;
  conversations: number;
  /** offered to stores in the admin */
  public: boolean;
  sort: number;
}
/** a coupon a new owner types on signup's last step (ADR 0042) */
export interface SignupCoupon {
  id: string;
  code: string;
  note: string | null;
  /** null = every plan */
  planIds: string[] | null;
  freeDays: number;
  /** percent: 1–99; amount: cents off each discounted month */
  discount: { kind: 'percent' | 'amount'; value: number; months: number } | null;
  /** Core's words for what it gives ("30 dias grátis e 50% de desconto…") */
  label: string;
  /** null = unlimited */
  maxUses: number | null;
  uses: number;
  expiresAt: string | null;
  active: boolean;
  createdAt: string;
  /** the latest stores that signed up with it */
  stores: { id: string; name: string; slug: string; at: string }[];
}
export interface NewSignupCoupon {
  /** typed; omitted = generated */
  code?: string;
  /** generated codes only: how many, each on these terms */
  quantity?: number;
  prefix?: string;
  note?: string;
  planIds?: string[] | null;
  freeDays?: number;
  discount?: SignupCoupon['discount'];
  maxUses?: number | null;
  expiresAt?: string | null;
}
export interface SignupCouponPatch {
  active?: boolean;
  note?: string | null;
  maxUses?: number | null;
  expiresAt?: string | null;
}
export interface AiPackPatch {
  name?: string;
  priceCents?: number;
  conversations?: number;
  public?: boolean;
}
export interface Incident {
  id: string;
  title: string;
  body: string | null;
  severity: IncidentSeverity;
  startedAt: string;
  resolvedAt: string | null;
}

const fleet = {
  billingStores: () => req<{ stores: BillingStore[] }>('/billing/stores'),
  billingStore: (tenantId: string) =>
    req<{ stores: BillingStore[] }>(`/billing/stores?tenant=${encodeURIComponent(tenantId)}`),
  controlPlans: () => req<{ plans: ControlPlan[] }>('/plans'),
  patchPlan: (id: string, patch: PlanPatch) =>
    req<{ plan: ControlPlan }>(`/plans/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  listAiPacks: () => req<{ packs: AiPack[] }>('/ai-packs'),
  /** may a visitor sign up now, and if not, what is missing (Core decides) */
  signupReadiness: () => req<SignupReadiness>('/signup'),
  patchAiPack: (id: string, patch: AiPackPatch) =>
    req<{ pack: AiPack }>(`/ai-packs/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  partners: () => req<{ partners: Partner[]; referrals: StoreReferral[] }>('/partners'),
  partner: (id: string) => req<PartnerDetail>(`/partners/${encodeURIComponent(id)}`),
  createPartner: (body: NewPartner) =>
    req<{ partner: Partner }>('/partners', { method: 'POST', body: JSON.stringify(body) }),
  patchPartner: (id: string, patch: PartnerPatch) =>
    req<{ partner: Partner }>(`/partners/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  payPartner: (id: string, note: string | null) =>
    req<{ payout: { id: string; totalCents: number; commissions: number } }>(
      `/partners/${encodeURIComponent(id)}/payouts`,
      { method: 'POST', body: JSON.stringify({ note }) },
    ),
  signupCoupons: () => req<{ coupons: SignupCoupon[] }>('/signup-coupons'),
  createSignupCoupons: (body: NewSignupCoupon) =>
    req<{ coupons: SignupCoupon[] }>('/signup-coupons', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  patchSignupCoupon: (id: string, patch: SignupCouponPatch) =>
    req<{ coupon: SignupCoupon }>(`/signup-coupons/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  markInvoicePaid: (id: string) =>
    req<{ ok: boolean }>(`/billing/invoices/${id}/mark-paid`, { method: 'POST' }),
  /** the team's plan actions on one store; `key` stays the same across retries of one confirm */
  storeBilling: <A extends StoreBillingAction>(
    tenantId: string,
    action: A,
    body: StoreBillingBody[A],
    key: string,
  ) =>
    req<{ ok: true; until?: string; expiresAt?: string }>(`/stores/${tenantId}/billing/${action}`, {
      method: 'POST',
      headers: { 'idempotency-key': key },
      body: JSON.stringify(body),
    }),
  activateDomain: (id: string) =>
    req<{ ok: boolean }>(`/custom-domains/${id}/activate`, { method: 'POST' }),
  /** conflict/failed → queued */
  retryDomainOrder: (id: string) =>
    req<{ ok: true }>(`/domain-orders/${id}/retry`, { method: 'POST' }),
  patchSiteRequest: (id: string, patch: { status: SiteRequestStatus; staffNote?: string }) =>
    req<{ ok: boolean }>(`/site-requests/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  incidents: () => req<{ incidents: Incident[] }>('/incidents'),
  createIncident: (b: { title: string; body?: string; severity: IncidentSeverity }) =>
    req<unknown>('/incidents', { method: 'POST', body: JSON.stringify(b) }),
  patchIncident: (
    id: string,
    patch: { title?: string; body?: string; severity?: IncidentSeverity; resolved?: true },
  ) => req<unknown>(`/incidents/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
};

// ── control plane (/fleet): releases on the pointer, probes, provisioner, ops incidents ──

export type ReleasePolicy = 'auto' | 'pinned';
export type ProbeStatus = 'unknown' | 'ok' | 'failing';
export type DeploymentKind = 'promote' | 'rollback' | 'auto' | 'provision';
export type DeploymentStatus = 'pending' | 'live' | 'failed' | 'rolled_back' | 'superseded';
export type ProvisionState = 'release' | 'verify' | 'invite' | 'live';
export type FleetSeverity = 'warning' | 'critical';

export interface FleetStatus {
  /** false = the prober is off in this environment */
  probes: boolean;
  stores: number;
  live: number;
  pinned: number;
  maintenance: number;
  pendingDeployments: number;
  probedHosts: number;
  failingHosts: number;
  provisioning: number;
  kernels: { version: string; stores: number }[];
  bundles: {
    bundle: string;
    latestRelease: string | null;
    kernelVersion: string | null;
    publishedAt: string | null;
    stores: number;
    behind: number;
  }[];
  openIncidents: { warning: number; critical: number };
}

export interface FleetStorefront {
  tenantId: string;
  slug: string;
  name: string;
  status: string;
  plan: string;
  createdAt: string;
  bundle: string;
  bundleLocked: boolean;
  ring: string;
  policy: ReleasePolicy;
  pinnedReason: string | null;
  maintenance: boolean;
  host: string | null;
  hosts: string[];
  live: { release: string; kernelVersion: string | null; since: string | null } | null;
  latestRelease: string | null;
  behind: boolean;
  probe: {
    status: ProbeStatus;
    checkedAt: string | null;
    error: string | null;
    latencyMs: number | null;
    release: string | null;
  } | null;
  deployment: {
    id: string;
    status: DeploymentStatus;
    kind: DeploymentKind;
    release: string;
    startedAt: string;
  } | null;
  provisioning: { id: string; state: ProvisionState; lastError: string | null } | null;
  openIncidents: number;
}

export interface FleetDeployment {
  id: string;
  tenantId: string;
  release: string;
  previousRelease: string | null;
  kind: DeploymentKind;
  status: DeploymentStatus;
  actor: string;
  reason: string | null;
  detail: string | null;
  startedAt: string;
  finishedAt: string | null;
  kernelVersion?: string | undefined;
}

export interface FleetRelease {
  id: string;
  bundle: string;
  kernelVersion: string;
  contract: string | null;
  commit: string | null;
  qaStatus: 'passed' | 'failed';
  qa: { id: string; ok: boolean; detail?: string }[] | null;
  budgets: Record<string, number> | null;
  fileCount: number | null;
  builtAt: string;
  publishedAt: string;
}

export interface ProbeCheck {
  id: 'page' | 'loader' | 'state' | 'checkout';
  ok: boolean;
  detail?: string | undefined;
}

export interface FleetIncident {
  id: string;
  tenantId: string | null;
  /** store slug */
  tenant: string | null;
  kind: string;
  severity: FleetSeverity;
  subject: string;
  summary: string;
  openedAt: string;
  ackedAt: string | null;
  resolvedAt: string | null;
}

export interface Provisioning {
  id: string;
  tenantId: string;
  /** store slug */
  tenant: string | null;
  /** the store's primary host */
  host: string | null;
  storeName: string | null;
  source: 'signup' | 'invite' | 'demo';
  demoTransferredAt: string | null;
  leadId: string | null;
  leadName: string | null;
  state: ProvisionState;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string | null;
  log: { at: string; state: string; note: string }[];
  createdBy: string | null;
  createdAt: string;
  liveAt: string | null;
}

export interface FleetStorefrontDetail extends FleetStorefront {
  deployments: FleetDeployment[];
  releases: FleetRelease[];
  probes: {
    host: string;
    status: ProbeStatus;
    failures: number;
    failingSince: string | null;
    checkedAt: string | null;
    okAt: string | null;
    error: string | null;
    release: string | null;
    latencyMs: number | null;
  }[];
  healthChecks: {
    id: string;
    host: string;
    at: string;
    ok: boolean;
    latencyMs: number | null;
    release: string | null;
    checks: ProbeCheck[] | null;
  }[];
  incidents: FleetIncident[];
  provisioningDetail: Provisioning | null;
}

export interface ProvisionInput {
  leadId?: string | undefined;
  slug: string;
  storeName: string;
  planId: string;
  ownerName: string;
  ownerPhone: string;
  ownerEmail: string;
  demo?: boolean;
}

const enc = encodeURIComponent;
const controlPlane = {
  fleetStatus: () => req<FleetStatus>('/fleet/status'),
  fleetStorefronts: () => req<{ storefronts: FleetStorefront[] }>('/fleet/storefronts'),
  fleetStorefront: (slug: string) =>
    req<{ storefront: FleetStorefrontDetail | null }>(`/fleet/storefronts/${enc(slug)}`),
  patchStorefront: (
    slug: string,
    patch: { policy?: ReleasePolicy; bundle?: string; reason?: string },
  ) =>
    req<{ deployment: FleetDeployment | null }>(`/fleet/storefronts/${enc(slug)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  promote: (slug: string, b: { release: string; reason?: string }) =>
    req<{ deployment: FleetDeployment | null; policy: ReleasePolicy }>(
      `/fleet/storefronts/${enc(slug)}/promote`,
      { method: 'POST', body: JSON.stringify(b) },
    ),
  rollback: (slug: string, b: { reason?: string }) =>
    req<{ deployment: FleetDeployment }>(`/fleet/storefronts/${enc(slug)}/rollback`, {
      method: 'POST',
      body: JSON.stringify(b),
    }),
  probe: (slug: string) =>
    req<{
      results: {
        host: string;
        result: { ok: boolean; latencyMs: number; release: string | null; checks: ProbeCheck[] };
      }[];
    }>(`/fleet/storefronts/${enc(slug)}/probe`, { method: 'POST' }),
  provisionings: (leadId?: string) =>
    req<{ provisionings: Provisioning[] }>(
      `/fleet/provisionings${leadId ? `?leadId=${enc(leadId)}` : ''}`,
    ),
  createProvisioning: (b: ProvisionInput) =>
    req<{ provisioning: Provisioning }>('/fleet/provisionings', {
      method: 'POST',
      body: JSON.stringify(b),
    }),
  demoStoreLogin: (id: string) =>
    req<{ url: string; expiresAt: string }>(`/fleet/provisionings/${enc(id)}/demo-login`, {
      method: 'POST',
    }),
  transferDemoStore: (
    id: string,
    owner: Pick<ProvisionInput, 'ownerName' | 'ownerPhone' | 'ownerEmail'>,
  ) =>
    req<{ provisioning: Provisioning }>(`/fleet/provisionings/${enc(id)}/transfer`, {
      method: 'POST',
      body: JSON.stringify(owner),
    }),
  retryProvisioning: (id: string) =>
    req<{ provisioning: Provisioning }>(`/fleet/provisionings/${id}/retry`, { method: 'POST' }),
  slugStatus: (slug: string) =>
    req<{
      slug: string;
      available: boolean;
      reason?: 'taken' | 'reserved' | 'invalid';
      suggestion?: string;
    }>(`/fleet/slug?slug=${enc(slug)}`),
  fleetIncidents: () => req<{ incidents: FleetIncident[] }>('/fleet/incidents'),
  patchFleetIncident: (id: string, patch: { ack: true } | { resolved: true }) =>
    req<{ incident: FleetIncident }>(`/fleet/incidents/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
};

// one client — the v2 section merges in so callers keep a single import

/** A menu import (docs/menu-import.md) — the subset the CRM shows. */
export interface MenuImport {
  id: string;
  platform: string | null;
  sourceUrl: string;
  status: 'reading' | 'ready' | 'failed' | 'applying' | 'applied' | 'expired';
  errorCode: 'NOT_FOUND' | 'BLOCKED' | 'UNREADABLE' | 'TOO_LARGE' | 'TIMEOUT' | null;
  createdAt: string;
  counts: {
    categories: number;
    products: number;
    hidden: number;
    photos: number;
    optionGroups: number;
    hours: number;
    zones: number;
    paymentMethods: number;
    pix: boolean;
    logo: boolean;
    cover: boolean;
    lost: number;
  } | null;
  preview: {
    store: {
      name?: string | undefined;
      brandColor?: string;
      logoPreview?: string;
      logoUrl?: string;
    };
    categories: {
      name: string;
      products: {
        name: string;
        priceCents: number;
        pricePending?: boolean;
        status: string;
        optionGroups: {
          name: string;
          min: number;
          max: number;
          options: number;
          shared?: boolean;
          choices?: { name: string; priceDeltaCents: number }[];
        }[];
      }[];
    }[];
  } | null;
  lost: {
    scope: 'store' | 'category' | 'product';
    subject?: string;
    code: string;
    detail?: string;
  }[];
  result: { products: number; hidden: number; archived: number; images: number } | null;
  images: { total: number; done: number; failed: number; finished: boolean };
}
export type ImportSection = 'profile' | 'hours' | 'delivery';

const menuImports = {
  storeImports: (slug: string) =>
    req<{ imports: MenuImport[] }>(`/stores/${encodeURIComponent(slug)}/imports`),
  startStoreImport: (slug: string, source: string | File) =>
    req<{ id: string; platform: string | null }>(`/stores/${encodeURIComponent(slug)}/imports`, {
      method: 'POST',
      ...(typeof source === 'string'
        ? { body: JSON.stringify({ url: source }) }
        : {
            body: source,
            headers: {
              'content-type': 'application/pdf',
              'x-catalog-filename': encodeURIComponent(source.name),
            },
          }),
    }),
  menuImport: (id: string) => req<MenuImport>(`/imports/${encodeURIComponent(id)}`),
  applyMenuImport: (id: string, body: { mode: 'add' | 'replace'; sections: ImportSection[] }) =>
    req<MenuImport>(`/imports/${encodeURIComponent(id)}/apply`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  discardMenuImport: (id: string) =>
    req<MenuImport>(`/imports/${encodeURIComponent(id)}/discard`, { method: 'POST' }),
};

// ── fleet console: the stores we serve, their revenue, activity and Duá ─────────

export type CustomerRisk =
  | 'cancelled'
  | 'suspended'
  | 'past_due'
  | 'payment_pending'
  | 'probe_failing'
  | 'incident_open'
  | 'whatsapp_down'
  | 'ai_exhausted'
  | 'trial_ending'
  | 'no_orders_14d'
  | 'admin_idle_14d';
export type StoreWhatsappState =
  'off' | 'connecting' | 'pairing' | 'open' | 'logged_out' | 'banned' | 'error';

export interface CustomerRow {
  id: string;
  slug: string;
  name: string;
  createdAt: string;
  status: 'active' | 'suspended';
  /** the store's public address */
  url: string;
  plan: { id: string; name: string; priceCents: number };
  subscription: {
    status: SubscriptionStatus;
    method: string | null;
    currentPeriodEnd: string | null;
    trialEndsAt: string | null;
  } | null;
  /** the plan's monthly price when the subscription is active or past due, else 0 */
  mrrCents: number;
  /** the oldest open invoice */
  openInvoice: {
    id: string;
    number: number;
    amountCents: number;
    kind: string;
    dueAt: string | null;
  } | null;
  /** orders not cancelled or refunded */
  orders: { count30d: number; gmv30dCents: number; lastAt: string | null };
  /** latest merchant_users.last_seen_at */
  adminLastSeenAt: string | null;
  ai: {
    /** the plan has the Vendedor and is paid for or trialing */
    included: boolean;
    period: 'month' | 'trial' | null;
    limit: number;
    used: number;
    packRemaining: number;
    remaining: number;
    /** USD, model.responded costs over 30 days */
    spend30dUsd: number;
  };
  whatsapp: { state: StoreWhatsappState; stateChangedAt: string } | null;
  printing: { devices: number; lastSeenAt: string | null } | null;
  storefront: { probe: 'ok' | 'failing' | 'unknown'; openIncidents: number };
  /** most severe first */
  risk: CustomerRisk[];
}

export interface CustomersOverview {
  asOf: string;
  revenue: {
    mrrCents: number;
    byPlan: { planId: string; name: string; stores: number; mrrCents: number }[];
    payingStores: number;
    trialing: number;
    pastDue: number;
    openInvoices: { count: number; amountCents: number };
    trialsEndingSoon: {
      id: string;
      slug: string;
      name: string;
      plan: string;
      trialEndsAt: string;
    }[];
    newStores30d: number;
    cancelled30d: number;
  };
  activity: {
    orders30d: number;
    gmv30dCents: number;
    /** stores with at least one order in 30 days */
    activeStores30d: number;
    /** oldest first, one entry per São Paulo day, 30 entries */
    daily: { day: string; orders: number; gmvCents: number }[];
  };
  ai: {
    conversationsThisMonth: number;
    spend30dUsd: number;
    byModel: { provider: string; model: string; calls: number; usd: number }[];
    exhaustedStores: number;
    top: {
      id: string;
      slug: string;
      name: string;
      used: number;
      limit: number;
      spend30dUsd: number;
    }[];
  };
  /** up to 20, most severe first */
  atRisk: { id: string; slug: string; name: string; risk: CustomerRisk[] }[];
  totals: { stores: number; active: number; suspended: number };
}

export interface StoreHit {
  id: string;
  slug: string;
  name: string;
  status: 'active' | 'suspended';
  host: string | null;
}
/** a staff event about one store (staff_events, pruned after 30 days) */
export interface StoreEvent {
  id: number;
  kind: string;
  label: string;
  category: string;
  severity: 'info' | 'success' | 'warning' | 'critical';
  data: Record<string, unknown>;
  createdAt: string;
}
export interface StoreEventsPage {
  events: StoreEvent[];
  /** pass as `before` for the next (older) page */
  nextBefore: number | null;
}

export interface CustomerDetail {
  store: CustomerRow;
  /** the store's first owner — whom staff call or write to */
  owner: { name: string | null; phone: string; email: string | null } | null;
  ai: {
    included: boolean;
    period: 'month' | 'trial' | null;
    limit: number;
    used: number;
    packRemaining: number;
    packExpiresAt: string | null;
    remaining: number;
    resetsAt: string | null;
  };
  /** oldest first, 30 São Paulo days */
  daily: { day: string; orders: number; gmvCents: number; aiUsd: number; conversations: number }[];
  /** latest 12 */
  invoices: {
    id: string;
    number: number;
    kind: string;
    status: 'open' | 'paid' | 'failed' | 'void';
    amountCents: number;
    createdAt: string;
    dueAt: string | null;
    paidAt: string | null;
  }[];
  users: { id: string; name: string | null; role: string; lastSeenAt: string | null }[];
  printers: { id: string; name: string; lastSeenAt: string | null }[];
  whatsapp: {
    state: StoreWhatsappState;
    connectedAt: string | null;
    stateChangedAt: string;
  } | null;
  storefront: {
    probe: 'ok' | 'failing' | 'unknown';
    lastProbeAt: string | null;
    openIncidents: number;
    kernel: string | null;
  };
}

export type ModelTier = 'fast' | 'strong';
export type ModelProviderId = 'anthropic' | 'openrouter' | 'openai' | 'gemini' | 'mistral';
export type ModelEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export interface ModelRouteSetting {
  provider: ModelProviderId;
  model: string;
  /** OpenRouter: only zero-retention providers; direct: staff's word on the account's contract */
  zdr: boolean;
  /** OpenRouter only: pin this endpoint's tag (`deepinfra/turbo`), no OpenRouter fallbacks;
   *  absent = OpenRouter's own routing */
  endpoint?: string;
  /** Anthropic only: how much the model reasons before answering; absent = medium */
  effort?: ModelEffort;
  /** not on Anthropic routes: Core prices them as the model it locks them to */
  pricing?: {
    inputPerMTok: number;
    outputPerMTok: number;
    cacheReadPerMTok?: number;
    cacheWritePerMTok?: number;
  };
  timeoutMs?: number;
}
export type TierRoutesSetting = Partial<Record<ModelTier, ModelRouteSetting[]>>;
/** control_settings `agent_runtime.routes` */
export interface ModelRoutesSetting {
  default?: TierRoutesSetting;
  agents?: Record<string, TierRoutesSetting>;
  tenants?: Record<string, TierRoutesSetting>;
}
/** control_settings `agent_runtime.budgets`: USD per day per budget key */
export interface AiBudgetsSetting {
  [budgetKey: string]: number | Record<string, Record<string, number>> | undefined;
  tenants?: Record<string, Record<string, number>>;
}
export interface AiModelsView {
  routes: ModelRoutesSetting;
  /** The server's primary model for both tiers, when its key is configured. */
  primaryRoute?: ModelRouteSetting | null;
  /** Where the editable route lists came from. */
  routesSource: 'settings' | 'env' | 'none';
  budgets: AiBudgetsSetting;
  providers: { id: ModelProviderId; configured: boolean; secretName: string }[];
  agents: {
    id: string;
    label: string;
    /** what the agent does, one plain line */
    hint: string | null;
    budgetKey: string | null;
    defaultTier: ModelTier;
  }[];
}
/** control_settings `agent_runtime.media_routes`: voice notes in (transcribe) and voice replies (speak) */
export type MediaProviderId = 'sidecar' | 'openai';
export interface MediaRouteSetting {
  provider: MediaProviderId;
  model: string;
  zdr: boolean;
  voice?: string;
}
export interface MediaRoutesSetting {
  transcribe?: MediaRouteSetting[];
  speak?: MediaRouteSetting[];
}
/** A voice of the TTS sidecar (fSpeech); `age` is young | young_adult | adult | middle_age | older */
export interface SpeechVoice {
  id: string;
  name: string;
  gender: 'female' | 'male' | null;
  age: string | null;
}
/** GET /ai/voice: the routes, the self-hosted STT sidecar's state and the cloud keys */
export interface AiVoiceView {
  routes: MediaRoutesSetting;
  /** false = no row yet: the sidecar is used when it's configured */
  saved: boolean;
  sidecar: { configured: boolean; reachable: boolean; model: string | null };
  /** fSpeech, the self-hosted TTS sidecar that speaks Duá's audio replies (ADR 0048) */
  tts: {
    configured: boolean;
    reachable: boolean;
    model: string | null;
    /** its default voice id */
    voice: string | null;
    /** the voices a store (or the sales agent) can pick */
    voices: SpeechVoice[];
  };
  providers: { id: Exclude<MediaProviderId, 'sidecar'>; configured: boolean; secretName: string }[];
}
export interface AiPricing {
  /** USD per 1M tokens */
  inputPerMTok: number;
  outputPerMTok: number;
  cacheReadPerMTok?: number;
  cacheWritePerMTok?: number;
}
export type DirectProviderId = Exclude<ModelProviderId, 'openrouter'>;
/** GET /ai/catalog: OpenRouter's tool-capable models, also the source for the direct providers */
export interface AiCatalogModel {
  /** OpenRouter id, e.g. "anthropic/claude-haiku-4.5" */
  id: string;
  name: string;
  contextLength: number | null;
  /** normal routing; for a model with `direct`, also that provider's list price */
  pricing: AiPricing;
  /** null: no zero-retention provider serves it on OpenRouter */
  zdr: null | { providers: number; pricing: AiPricing };
  /** the id on that provider's own API; `verified: false` = derived, the server couldn't check */
  direct: null | { provider: DirectProviderId; model: string; verified: boolean };
}
export interface AiCatalogView {
  fetchedAt: string;
  source: 'openrouter';
  models: AiCatalogModel[];
}
/** GET /ai/endpoints?model=: the providers (endpoints) that serve one OpenRouter model */
export interface AiEndpoint {
  /** what a pinned route stores as `endpoint` */
  tag: string;
  /** display name */
  provider: string;
  pricing: AiPricing;
  /** median output tokens/s, last 30 min; null = no samples */
  tps: number | null;
  latencyMs: number | null;
  /** 0–100 */
  uptime: number | null;
  zdr: boolean;
}
export interface AiEndpointsView {
  model: string;
  fetchedAt: string;
  endpoints: AiEndpoint[];
}
export interface AiUsageView {
  days: 7 | 30;
  totals: {
    calls: number;
    usd: number;
    conversations: number;
    inputTokens: number;
    outputTokens: number;
  };
  byModel: { provider: string; model: string; calls: number; usd: number }[];
  byStore: {
    id: string;
    slug: string;
    name: string;
    calls: number;
    usd: number;
    conversations: number;
    /** the allowance right now (not over the period) */
    used: number;
    limit: number;
    remaining: number;
    /** the store's daily USD limit for the Vendedor budget key, null = no cap */
    dailyLimitUsd: number | null;
  }[];
}

const fleetConsole = {
  customers: () => req<{ asOf: string; stores: CustomerRow[] }>('/customers'),
  customersOverview: () => req<CustomersOverview>('/customers/overview'),
  customer: (id: string) => req<CustomerDetail>(`/customers/${encodeURIComponent(id)}`),
  searchStores: (q: string) =>
    req<{ stores: StoreHit[] }>(`/customers/search?q=${encodeURIComponent(q)}&limit=6`),
  storeEvents: (id: string, q: { before?: number | undefined; category?: string | undefined }) => {
    const params = new URLSearchParams({ limit: '30' });
    if (q.before) params.set('before', String(q.before));
    if (q.category) params.set('category', q.category);
    return req<StoreEventsPage>(`/customers/${encodeURIComponent(id)}/events?${params}`);
  },
  aiModels: () => req<AiModelsView>('/ai/models'),
  aiVoice: () => req<AiVoiceView>('/ai/voice'),
  aiCatalog: () => req<AiCatalogView>('/ai/catalog'),
  aiEndpoints: (model: string) =>
    req<AiEndpointsView>(`/ai/endpoints?model=${encodeURIComponent(model)}`),
  aiUsage: (days: 7 | 30) => req<AiUsageView>(`/ai/usage?days=${days}`),
};

/** `GET /wa/qr`: the CRM's number. On the gateway (`transport: 'gateway'`) pairing is by code
 *  only, so `qr` is always null and the session row's state, detail and code come along. */
export type WaQr = {
  qr: string | null;
  status: string;
  /** the paired account, once the socket is open — null while unpaired */
  me: { phone: string | null; name: string | null } | null;
  transport?: 'socket' | 'gateway';
  state?: 'off' | 'connecting' | 'pairing' | 'open' | 'logged_out' | 'banned' | 'error';
  detail?: string | null;
  pairCode?: string | null;
  pairCodeExpiresAt?: string | null;
};

// ── site sob medida: the builder's tasks (/site-tasks) ──

export type SiteTaskStatus =
  | 'queued'
  | 'firing'
  | 'running'
  | 'pr_open'
  | 'approved'
  | 'merged'
  | 'delivered'
  | 'escalated'
  | 'cancelled';
export type SiteTaskKind = 'generate' | 'revision';
export type SiteMotion = 'none' | 'subtle' | 'expressive';

/** Duá's brief for the build (Core validates it; version 1) */
export interface DesignSpec {
  version: number;
  summary: string;
  brand: {
    personality: string[];
    palette: { primary: string | null; accents: string[]; notes: string | null };
    typography: string;
    references: { url: string; note: string }[];
  };
  experience: {
    mustHave: string[];
    differentials: string[];
    motion: SiteMotion;
    avoid: string[];
  };
  copy: { tone: string; language: string };
}

export interface SiteTask {
  id: string;
  tenantId: string;
  storeName: string;
  slug: string;
  kind: SiteTaskKind;
  status: SiteTaskStatus;
  runner: 'claude_routine' | 'human';
  attempt: number;
  branch: string;
  sessionUrl: string | null;
  prNumber: number | null;
  prUrl: string | null;
  ci: 'pending' | 'success' | 'failure' | null;
  /** failed CI runs on distinct shas; past 4 the task escalates */
  iterations: number;
  dueAt: string;
  /** why it escalated — or, once cancelled, the staff's reason */
  escalatedReason: string | null;
  approvedBy: string | null;
  createdAt: string;
  firedAt: string | null;
  mergedAt: string | null;
  deliveredAt: string | null;
  spec: DesignSpec;
  /** the owner's revision request (kind 'revision') */
  note: string | null;
}

export interface SiteTaskEvent {
  at: string;
  kind: string;
  detail: Record<string, unknown>;
}

const siteTasks = {
  siteTasks: (status: 'open' | 'all') => req<{ tasks: SiteTask[] }>(`/site-tasks?status=${status}`),
  siteTask: (id: string) =>
    req<{ task: SiteTask; events: SiteTaskEvent[] }>(`/site-tasks/${encodeURIComponent(id)}`),
  /** pr_open + ci success only; the merge job takes it from there */
  approveSiteTask: (id: string) =>
    req<{ task: SiteTask }>(`/site-tasks/${encodeURIComponent(id)}/approve`, { method: 'POST' }),
  retrySiteTask: (id: string) =>
    req<{ task: SiteTask }>(`/site-tasks/${encodeURIComponent(id)}/retry`, { method: 'POST' }),
  takeSiteTask: (id: string) =>
    req<{ task: SiteTask }>(`/site-tasks/${encodeURIComponent(id)}/human`, { method: 'POST' }),
  cancelSiteTask: (id: string, reason: string) =>
    req<{ task: SiteTask }>(`/site-tasks/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
};

export const api = Object.assign(apiBase, agentV2, fleet, {
  ...controlPlane,
  ...siteTasks,
  ...menuImports,
  ...fleetConsole,
});
