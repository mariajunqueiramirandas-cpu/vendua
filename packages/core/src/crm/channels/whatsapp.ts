import type { Sql } from '../../platform/db.ts';
import { getIntegration, type IntegrationRow } from '../../modules/integrations.ts';
import { controlTx } from '../../modules/control.ts';
import { emitControlEvent } from '../../modules/control-events.ts';
import { recordChannelState } from '../../modules/system-events.ts';
import { log } from '../../platform/log.ts';
import { probeWhatsApp } from '../../platform-whatsapp/probe.ts';
import { cachedPlatformIdentity, cachedPlatformState } from '../../platform-whatsapp/session.ts';
import { platformTransport, VENDUA_SESSION } from '../../platform-whatsapp/transport.ts';
import { parseContent } from '../../store-whatsapp/content.ts';
import { baileysRuntime } from '../../store-whatsapp/runtime.ts';
import {
  outboundReceipts,
  type WaMessage,
  type WaRuntime,
  type WaSocket,
  type WaStatusUpdate,
} from '../../store-whatsapp/session.ts';
import { recordMessageSeen } from '../message-seen.ts';
import { recordOrderAlertReceiptsTx } from '../../admin/order-alerts.ts';

const waLog = log.child({ mod: 'whatsapp' });

// baileys v7 in-process; auth state persists in wa_auth_state (survives
// restarts/redeploys with no filesystem). 'log' is the zero-credential dev driver.

interface WaKey {
  remoteJid: string;
  id: string;
  fromMe: false;
}

/** a WhatsApp voice note (PTT): Ogg/Opus */
export interface VoiceNote {
  bytes: Uint8Array;
  mime: string;
  seconds: number;
}

type OutContent =
  { text: string } | { audio: Buffer; ptt: true; mimetype: string; seconds?: number };

interface BaileysSocket {
  sendMessage(jid: string, content: OutContent): Promise<{ key?: { id?: string } }>;
  /** blue ticks on the lead's phone for these inbound keys */
  readMessages?(keys: WaKey[]): Promise<unknown>;
  /** 'composing' shows "digitando…" in the lead's chat until the message lands */
  sendPresenceUpdate?(
    type: 'composing' | 'recording' | 'paused' | 'available',
    jid?: string,
  ): Promise<unknown>;
  /** free server-side existence probe — the autocontact gate verifies numbers through it */
  onWhatsApp(jid: string): Promise<{ jid: string; exists: boolean }[] | undefined>;
  end(err?: Error): void;
  /** QR-scan alternative — only valid while the socket is unregistered (pre-'open') */
  requestPairingCode(phone: string): Promise<string>;
  /** server-side unpair — the socket then closes with a 401 (no auto-reconnect) */
  logout(): Promise<unknown>;
  /** The account once `open` — id/phoneNumber are jids ('5511…:dev@s.whatsapp.net'). */
  user?: { id?: string; phoneNumber?: string; name?: string } | undefined;
  /** persisted LID↔PN store (wa_auth_state 'lid-mapping') baileys fills from every stanza/sync */
  signalRepository?: { lidMapping?: { getPNForLID(lid: string): Promise<string | null> } };
  ev: {
    on(
      event: 'connection.update',
      cb: (u: {
        connection?: string;
        qr?: string;
        /** QR pair confirmed server-side — whatsapp drops the stream with a 515 right after */
        isNewLogin?: boolean;
        lastDisconnect?: { error?: { output?: { statusCode?: number } } };
      }) => void,
    ): void;
    on(event: 'creds.update', cb: () => void): void;
    on(event: 'messages.update', cb: (u: WaStatusUpdate[]) => void): void;
    on(event: 'lid-mapping.update', cb: (m: { lid?: string; pn?: string }) => void): void;
    on(
      event: 'messages.upsert',
      cb: (m: {
        type: string;
        messages: {
          key?: {
            remoteJid?: string;
            remoteJidAlt?: string;
            id?: string;
            fromMe?: boolean;
          };
          message?: unknown;
          messageTimestamp?: number | string | { toNumber(): number };
          pushName?: string;
        }[];
      }) => void,
    ): void;
    on(
      event: 'messaging-history.set',
      cb: (m: {
        chats?: unknown[];
        contacts?: {
          id?: string;
          lid?: string;
          phoneNumber?: string;
          name?: string;
          notify?: string;
          verifiedName?: string;
        }[];
        messages?: {
          key?: {
            remoteJid?: string;
            remoteJidAlt?: string;
            id?: string;
            fromMe?: boolean;
          };
          message?: unknown;
          messageTimestamp?: number | string | { toNumber(): number };
          pushName?: string;
        }[];
        lidPnMappings?: { lid?: string; pn?: string }[];
        isLatest?: boolean;
        progress?: number;
        syncType?: number;
      }) => void,
    ): void;
  };
}

let socket: BaileysSocket | null = null;
let starting: Promise<BaileysSocket> | null = null;
// config fingerprint + gen of the in-flight start — a mismatched ensureSocket
// bumps startGen so the stale start self-terminates before publishing globals
let startingFingerprint: string | null = null;
let startingGen = 0;
let startGen = 0;
// last state the socket reported — 'off' when none runs or the session dropped/logged out
let connState: 'off' | 'connecting' | 'qr' | 'open' = 'off';
// socket owning the live reg stream — pairCode binds to this identity so a
// dead predecessor's 'qr' can't arm a code on the connecting replacement
let qrSocket: BaileysSocket | null = null;
// one-shot waiters resolved on each connState transition — pairCode parks on them
const connWaiters = new Set<() => void>();
function notifyConnWaiters() {
  for (const w of connWaiters) w();
  connWaiters.clear();
}
function waitForConnChange(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      connWaiters.delete(onFire);
      resolve();
    }, ms);
    const onFire = () => {
      clearTimeout(t);
      resolve();
    };
    connWaiters.add(onFire);
  });
}
// paired account once the socket is 'open' — lets Config show WHO is connected
let waMe: { phone: string | null; name: string | null } | null = null;
// held while any logoutWa is queued or running: nothing may install a socket
// or commit an auth write that would resurrect the wiped session
let loggingOut = false;
// in-flight auth writes — logoutWa drains them before wiping (a late commit
// would resurrect the session)
const pendingAuthWrites = new Set<Promise<unknown>>();
function trackAuthWrite<T>(p: Promise<T>): Promise<T> {
  pendingAuthWrites.add(p);
  void p.then(
    () => pendingAuthWrites.delete(p),
    () => pendingAuthWrites.delete(p),
  );
  return p;
}
// after the cutover the number lives on the gateway: these readers answer from its session row
export function waStatus(): string {
  if (platformTransport() === 'gateway') {
    const st = cachedPlatformState();
    return st === 'open' ? 'open' : st === 'connecting' || st === 'pairing' ? 'connecting' : 'off';
  }
  return connState;
}

/** free existence probe — 'true' upgrades a derived number to verified;
 *  null = can't tell (never a negative). Never boots the socket. `sql` is needed on the gateway
 *  (a probe row it answers); without it the answer there is null. */
export async function whatsappRegistered(phone: string, sql?: Sql): Promise<boolean | null> {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return false;
  if (platformTransport() === 'gateway') {
    if (!sql || cachedPlatformState() !== 'open') return null;
    return probeWhatsApp(sql, digits).catch((e) => {
      waLog.warn({ err: e }, 'gateway probe failed');
      return null;
    });
  }
  const sock = socket;
  if (!sock || connState !== 'open') return null;
  try {
    // bounded wait — baileys's own ~60s timeout would hold discovery hostage
    const res = await Promise.race([
      sock.onWhatsApp(`${digits}@s.whatsapp.net`),
      new Promise<undefined>((r) => setTimeout(r, 8000)),
    ]);
    if (res === undefined) return null;
    return Boolean(res[0]?.exists);
  } catch (e) {
    waLog.warn({ err: e }, 'onWhatsApp probe failed');
    return null;
  }
}
export function waIdentity(): { phone: string | null; name: string | null } | null {
  if (platformTransport() === 'gateway') return cachedPlatformIdentity();
  return waMe;
}
// identity of the integration that opened `socket` — config changes must close it
let socketFingerprint: string | null = null;
let socketAccountId: string | null = null;
// generation bumped on each ownership transition — wa_qr is one global row and
// upserts drop strictly-older gens; wall-clock seeded + counter breaks same-ms ties
let waGen = 0;
function nextWaGen(): number {
  return (waGen = Math.max(Date.now(), waGen + 1));
}

function fingerprintOf(integration: IntegrationRow): string {
  return `${integration.id}:${(integration.config.accountId as string) ?? 'default'}:${integration.updated_at}`;
}

// a `me` only counts once pairing is server-confirmed (registered || account)
// — persisting an unconfirmed `me` forces the next start into a LOGIN → 401 dead-end
function pairingConfirmed(creds: { registered?: boolean; account?: unknown }): boolean {
  return !!creds.registered || !!creds.account;
}

/** A voice note or photo on an inbound message: fetched only when a handler asks for it. */
export interface InboundMedia {
  type: 'audio' | 'image';
  mime: string;
  seconds: number | null;
  size: number | null;
  /** the decrypted bytes, never more than `maxBytes`; throws on a failed or slow fetch */
  download(maxBytes: number): Promise<Uint8Array>;
}

type MessageHandler = (
  jid: string,
  text: string,
  providerId: string | null,
  pushName?: string,
  /** sender's complementary address (LID↔PN) so persistence converges a contact first seen under the other alias */
  altJid?: string,
  media?: InboundMedia,
  sentAt?: Date,
) => Promise<void>;

const DOWNLOAD_TIMEOUT_MS = 30_000;
// the wa-gateway's own downloader (WhatsApp's CDN only, capped, re-upload on an expired link)
let mediaRuntime: Promise<WaRuntime> | null = null;

const handlers: MessageHandler[] = [];
export function onInboundMessage(fn: MessageHandler) {
  handlers.push(fn);
}

// one message out of a messaging-history.set chunk — fromMe = the account's own echo, never answered
export interface HistoryMessage {
  jid: string;
  text: string;
  providerId: string;
  fromMe: boolean;
  pushName?: string;
  altJid?: string;
  sentAt?: Date;
}
type HistoryHandler = (m: HistoryMessage) => Promise<void>;
const historyHandlers: HistoryHandler[] = [];
// pairing-time sync is the only source of pre-socket messages; chunks dedupe by providerMessageId downstream
export function onHistoryMessage(fn: HistoryHandler) {
  historyHandlers.push(fn);
}

export interface LidMapping {
  lid: string;
  pn: string;
}
type LidMappingHandler = (pairs: LidMapping[]) => Promise<void>;
const lidMappingHandlers: LidMappingHandler[] = [];
/** LID↔PN pairs as the socket learns them (history sync, lid-mapping.update) — lets
 *  persistence re-key leads first seen under a LID onto the real number */
export function onLidMapping(fn: LidMappingHandler) {
  lidMappingHandlers.push(fn);
}
async function emitLidMappings(pairs: LidMapping[]) {
  if (pairs.length === 0) return;
  for (const fn of lidMappingHandlers) {
    try {
      await fn(pairs);
    } catch (e) {
      waLog.warn({ err: e, count: pairs.length }, 'lid mapping handler failed');
    }
  }
}

// one drain queue for every socket's history chunks — serializing keeps
// concurrent drains on the same unknown contact from minting duplicate leads
let historyTail: Promise<void> = Promise.resolve();
let liveTail: Promise<void> = Promise.resolve();

// DB-backed auth state — creds/signal keys round-trip through BufferJSON so Buffers survive jsonb
function dbAuthState(
  sql: Sql,
  accountId: string,
  bufferJSON: {
    replacer(k: string, v: unknown): unknown;
    reviver(k: string, v: unknown): unknown;
  },
) {
  return {
    read: async (category: string, name: string) => {
      const rows = await controlTx(
        sql,
        (tx) =>
          tx<
            { data: string }[]
          >`select data from wa_auth_state where account_id = ${accountId} and category = ${category} and name = ${name}`,
      );
      const raw = rows[0]?.data;
      if (raw == null) return null;
      return JSON.parse(JSON.stringify(raw), bufferJSON.reviver);
    },
    write: async (category: string, name: string, data: unknown) => {
      // during logoutWa the table delete must be the last write — writes no-op
      // in the window, in-flight ones get drained there
      if (loggingOut) return;
      const serialized = JSON.parse(JSON.stringify(data, bufferJSON.replacer));
      await trackAuthWrite(
        controlTx(
          sql,
          (tx) =>
            tx`insert into wa_auth_state (account_id, category, name, data)
               values (${accountId}, ${category}, ${name}, ${tx.json(serialized as never)})
               on conflict (account_id, category, name) do update set data = excluded.data`,
        ),
      );
    },
    delete: async (category: string, name: string) => {
      if (loggingOut) return;
      await trackAuthWrite(
        controlTx(
          sql,
          (tx) =>
            tx`delete from wa_auth_state where account_id = ${accountId} and category = ${category} and name = ${name}`,
        ),
      );
    },
  };
}

// Staff hear when the paired number stops working (ADR 0023): a logout at once, any other close
// only if the socket isn't open again within this — the 5 s reconnect after a blip is no outage.
const OUTAGE_AFTER_MS = 3 * 60_000;
let outageTimer: ReturnType<typeof setTimeout> | null = null;

function clearOutageTimer() {
  if (outageTimer) clearTimeout(outageTimer);
  outageTimer = null;
}

function watchOutage(sql: Sql, statusCode: number | undefined) {
  // the first close of an outage starts the clock; later ones (a reconnect loop) don't reset it
  if (outageTimer) return;
  outageTimer = setTimeout(() => {
    outageTimer = null;
    void checkWhatsAppOutage(sql, statusCode).catch((e) =>
      waLog.warn({ err: e }, 'outage check failed'),
    );
  }, OUTAGE_AFTER_MS);
  outageTimer.unref?.();
}

/** The outage clock ran out: still not open while the driver is meant to be on → channel.down.
 *  Exported for tests (the timer calls it). */
export async function checkWhatsAppOutage(sql: Sql, statusCode?: number): Promise<boolean> {
  const i = await getIntegration(sql, 'whatsapp');
  if (waStatus() === 'open' || loggingOut) return false;
  // a driver staff turned off is not an outage
  if (!i || i.driver !== 'baileys' || !i.enabled) return false;
  return recordChannelState(
    sql,
    'whatsapp',
    'down',
    `a conexão caiu${statusCode ? ` (código ${statusCode})` : ''} e não voltou em ${OUTAGE_AFTER_MS / 60_000} min`,
  );
}

async function startSocket(sql: Sql, integration: IntegrationRow): Promise<BaileysSocket> {
  const myGen = startGen;
  const baileys = (await import('baileys')) as unknown as {
    default: (opts: Record<string, unknown>) => BaileysSocket;
    Browsers: { ubuntu(browser: string): [string, string, string] };
    initAuthCreds(): unknown;
    fetchLatestWaWebVersion(opts?: RequestInit): Promise<{
      version: [number, number, number];
      isLatest: boolean;
      error?: unknown;
    }>;
    BufferJSON: {
      replacer(k: string, v: unknown): unknown;
      reviver(k: string, v: unknown): unknown;
    };
    /** unwraps ephemeral/viewOnce/edited/documentWithCaption envelopes to the inner content */
    normalizeMessageContent(content: unknown): unknown;
  };
  const accountId = (integration.config.accountId as string) ?? 'default';
  const auth = dbAuthState(sql, accountId, baileys.BufferJSON);

  // fetch the live WA Web version — whatsapp rejects stale clients at
  // link/login (405); bounded timeout, bundled default on failure
  let version: [number, number, number] | undefined;
  try {
    const res = await baileys.fetchLatestWaWebVersion({ signal: AbortSignal.timeout(8_000) });
    if (res.isLatest) {
      version = res.version;
    } else {
      waLog.warn({ err: res.error }, 'wa web version lookup failed — using bundled default');
    }
  } catch (e) {
    waLog.warn({ err: e }, 'wa web version fetch failed — using bundled default');
  }

  // strip unconfirmed creds.me at load and in the writes below — see
  // pairingConfirmed; a QR-confirmed me survives so the 515 restart comes back through LOGIN
  const creds = ((await auth.read('creds', 'main')) ?? baileys.initAuthCreds()) as {
    registered?: boolean;
    account?: unknown;
    me?: unknown;
    platform?: unknown;
    signalIdentities?: unknown;
  };
  // 'account' without 'me' is legacy residue — drop it or it falsely
  // confirms the next provisional claim into the same 401 loop
  if (!creds.registered && creds.account && !creds.me) {
    waLog.warn('dropping orphaned creds.account — legacy incomplete QR state');
    delete creds.account;
  }
  if (!pairingConfirmed(creds)) {
    if (creds.me) {
      waLog.warn('dropping unconfirmed creds.me — would force a 401 login');
    }
    delete creds.me;
  }
  waLog.info({ accountId, version: version?.join('.') ?? 'bundled' }, 'socket connecting');
  const sock = baileys.default({
    ...(version ? { version } : {}),
    auth: {
      creds,
      keys: {
        // SignalKeyStore contract: id → key map
        get: async (type: string, ids: string[]) => {
          const out: Record<string, unknown> = {};
          for (const id of ids) out[id] = await auth.read(type, id);
          return out;
        },
        set: (data: Record<string, Record<string, unknown | null>>) =>
          Promise.all(
            Object.entries(data).flatMap(([cat, items]) =>
              Object.entries(items).map(([name, v]) =>
                v == null ? auth.delete(cat, name) : auth.write(cat, name, v),
              ),
            ),
          ).then(() => undefined),
      },
    },
    printQRInTerminal: false,
    // canonical OS label — whatsapp validates it strictly in the pairing-code
    // iq (custom labels got dead codes); QR tolerates them
    browser: baileys.Browsers.ubuntu('Chrome'),
    logger: log.child({ mod: 'baileys' }, { level: process.env.BAILEYS_LOG_LEVEL ?? 'warn' }),
  });

  // superseded while awaiting — end rather than publish globals for a stale config
  if (myGen !== startGen) {
    sock.end();
    throw new Error('socket start superseded by newer config');
  }
  // claim globals synchronously — the first connection.update only fires after
  // this returns, so handlers can identity-check and a replaced socket's late
  // close can't erase them
  socket = sock;
  socketFingerprint = fingerprintOf(integration);
  socketAccountId = accountId;
  const gen = nextWaGen();

  sock.ev.on('creds.update', () => {
    if (socket !== sock) return; // stale socket — a replacement owns globals
    if (loggingOut) return; // logoutWa owns the wipe — nothing persists
    const snapshot = { ...creds };
    if (!pairingConfirmed(snapshot)) delete snapshot.me;
    void auth.write('creds', 'main', snapshot);
  });
  sock.ev.on('messages.update', (updates) => {
    if (socket !== sock) return;
    const ids = outboundReceipts(updates)
      .filter((r) => r.status === 'read')
      .map((r) => r.waId);
    if (ids.length) {
      void recordMessageSeen(sql, 'whatsapp', ids).catch((err) =>
        waLog.warn({ err }, 'read receipts not saved'),
      );
      void controlTx(sql, (tx) => recordOrderAlertReceiptsTx(tx, VENDUA_SESSION, ids)).catch(
        (err) => waLog.warn({ err }, 'order alert read receipts not saved'),
      );
    }
  });
  sock.ev.on('connection.update', (u) => {
    if (socket !== sock) return; // stale socket — a replacement owns globals
    if (u.qr) {
      if (connState !== 'qr') waLog.info('qr emitted — awaiting scan or pairing code');
      connState = 'qr';
      qrSocket = sock;
      notifyConnWaiters();
      // emit after the QR write lands — the refetch it triggers must read it
      void persistQr(sql, accountId, u.qr, gen).then(() => emitControlEvent('channel.health'));
    }
    if (u.isNewLogin) {
      // the 515 that follows is the expected post-pairing restart — drop the dead QR
      waLog.info('pairing confirmed — whatsapp will restart the socket (515)');
      void persistQr(sql, accountId, null, gen).then(() => emitControlEvent('channel.health'));
    }
    if (u.connection === 'open') {
      connState = 'open';
      qrSocket = null;
      notifyConnWaiters();
      waMe = readIdentity(sock);
      waLog.info({ phone: waMe?.phone, name: waMe?.name }, 'socket open — account linked');
      void persistQr(sql, accountId, null, gen).then(() => emitControlEvent('channel.health'));
      clearOutageTimer();
      void recordChannelState(
        sql,
        'whatsapp',
        'up',
        waMe?.phone ? `conectado como +${waMe.phone}` : 'conectado',
      );
    }
    if (u.connection === 'close') {
      connState = 'off';
      qrSocket = null;
      notifyConnWaiters();
      socket = null;
      starting = null;
      socketFingerprint = null;
      socketAccountId = null;
      waMe = null;
      emitControlEvent('channel.health');
      // 401 = logged out (nothing to reconnect to until re-paired); otherwise
      // restart inbound instead of staying offline until an outbound send reopens it
      const statusCode = u.lastDisconnect?.error?.output?.statusCode;
      // a socket never paired (a QR nobody scanned) has no number to lose; staff's own
      // logoutWa is not an outage
      const paired = pairingConfirmed(creds) && !loggingOut;
      if (paired && statusCode === 401) {
        clearOutageTimer();
        void recordChannelState(
          sql,
          'whatsapp',
          'down',
          'o whatsapp desvinculou o aparelho (logout) — pareie o número de novo em Config',
        );
      } else if (paired) watchOutage(sql, statusCode);
      if (statusCode === 401) {
        waLog.warn({ statusCode }, 'socket closed by whatsapp (logged out) — re-pair required');
        // drop the server-granted identity so the next start re-registers and
        // can offer a QR (else login → 401 loop); crypto keys stay. Skipped
        // during logoutWa — it deletes the whole table itself.
        if (!loggingOut) {
          const tombstone = { ...creds };
          delete tombstone.me;
          delete tombstone.registered;
          delete tombstone.account;
          delete tombstone.platform;
          delete tombstone.signalIdentities;
          void auth.write('creds', 'main', tombstone);
        }
      } else {
        waLog.info({ statusCode }, 'socket closed — reconnecting in 5s');
      }
      if (statusCode !== 401) {
        setTimeout(() => {
          // re-read the integration — a disabled/re-pointed driver must not
          // come back on the captured config
          void getIntegration(sql, 'whatsapp')
            .then((fresh) => ensureSocket(sql, fresh))
            .catch((e) => waLog.error({ err: e }, 'reconnect failed'));
        }, 5_000);
      }
    }
  });
  sock.ev.on('messages.upsert', ({ type, messages }) => {
    // a detached socket (replaced or post-logout) must not keep delivering — its creds may be wiped
    if (socket !== sock) return;
    // 'append' is real inbound too — stanzas delivered while offline/syncing;
    // providerMessageId dedupes retries downstream
    if (type !== 'notify' && type !== 'append') return;
    const lookup = lidLookup(sock);
    // serialized so one sender's burst keeps its order across the async LID lookup
    liveTail = liveTail
      .then(async () => {
        for (const m of messages) {
          const key = m.key;
          if (!key || key.fromMe || !key.id) continue;
          const content = baileys.normalizeMessageContent(m.message) ?? m.message;
          const text = extractText(content);
          if (!text) continue;
          // DMs only — group/broadcast JIDs would mint a lead per participant
          const dm = await resolveDmJid(key.remoteJid, key.remoteJidAlt, lookup);
          if (!dm) continue;
          waLog.info(
            { from: maskPhone(dm.jid), lid: dm.jid.endsWith('@lid'), type },
            'inbound message',
          );
          if (key.remoteJid)
            rememberUnread(dm, { remoteJid: key.remoteJid, id: key.id, fromMe: false });
          const id = key.id;
          const file = parseContent(content)?.media ?? null;
          const media: InboundMedia | undefined = file
            ? {
                ...file,
                download: async (maxBytes) => {
                  // a failed load is tried again on the next note, not remembered
                  const rt = await (mediaRuntime ??= baileysRuntime(waLog).catch((e) => {
                    mediaRuntime = null;
                    throw e;
                  }));
                  const ac = new AbortController();
                  const timer = setTimeout(() => ac.abort(), DOWNLOAD_TIMEOUT_MS);
                  try {
                    return await rt.download(
                      m as unknown as WaMessage,
                      sock as unknown as WaSocket,
                      waLog,
                      { maxBytes, signal: ac.signal },
                    );
                  } finally {
                    clearTimeout(timer);
                  }
                },
              }
            : undefined;
          for (const fn of handlers) {
            void (async () => {
              try {
                await fn(
                  dm.jid,
                  text,
                  id,
                  m.pushName,
                  dm.alias,
                  media,
                  messageTs(m.messageTimestamp),
                );
              } catch (e) {
                waLog.warn({ err: e, id }, 'inbound message ingest failed');
              }
            })();
          }
        }
      })
      .catch((e) => waLog.error({ err: e }, 'inbound processing failed'));
  });
  sock.ev.on('lid-mapping.update', ({ lid, pn }) => {
    if (socket !== sock || !lid || !pn) return;
    const pair = lidPnPair(lid, pn);
    if (pair) void emitLidMappings([pair]);
  });
  sock.ev.on(
    'messaging-history.set',
    ({ messages, contacts, lidPnMappings, progress, isLatest }) => {
      // a detached socket must not keep importing — its creds may be wiped
      if (socket !== sock) return;
      // contact map → fromName fallback when the stanza carries no pushName
      const names = new Map<string, string>();
      for (const c of contacts ?? []) {
        const n = c.name ?? c.notify ?? c.verifiedName;
        if (c.id && n) names.set(c.id, n);
      }
      // LID↔PN pairs from the sync itself (+ contacts carrying both forms) — resolve
      // LID-only stanzas before falling back to the persisted store
      const pairs = new Map<string, LidMapping>();
      const addPair = (a?: string, b?: string) => {
        const pair = a && b ? lidPnPair(a, b) : null;
        if (pair) pairs.set(pair.lid, pair);
      };
      for (const m of lidPnMappings ?? []) addPair(m.lid, m.pn);
      for (const c of contacts ?? []) {
        addPair(c.lid, c.phoneNumber);
        addPair(c.id, c.phoneNumber);
        addPair(c.id, c.lid);
        const n = c.name ?? c.notify ?? c.verifiedName;
        for (const j of [c.lid, c.phoneNumber]) if (j && n && !names.has(j)) names.set(j, n);
      }
      const chunkPn = new Map([...pairs.values()].map((p) => [p.lid, p.pn]));
      const storeLookup = lidLookup(sock);
      const lookup = async (lid: string) => chunkPn.get(lid) ?? storeLookup(lid);
      // identity comes off the live socket — history can arrive before 'open' populates waMe
      const ownDigits = readIdentity(sock).phone;
      waLog.info(
        { msgs: messages?.length ?? 0, progress, isLatest },
        'history sync chunk received',
      );
      // accepted chunks always drain — ingest is jid-attributed CRM writes
      // needing no creds; teardown can lose it, not corrupt it
      historyTail = historyTail
        .then(async () => {
          // re-key LID leads first so this chunk's messages match them by number
          await emitLidMappings([...pairs.values()]);
          for (const m of messages ?? []) {
            try {
              const key = m.key;
              const dm = key ? await resolveDmJid(key.remoteJid, key.remoteJidAlt, lookup) : null;
              if (!key?.id || !dm) continue;
              // self-chat = the account's own number — never a lead
              if (ownDigits && dm.jid.replace(/\D/g, '') === ownDigits) continue;
              const text = extractText(baileys.normalizeMessageContent(m.message) ?? m.message);
              if (!text) continue;
              // pushName on a fromMe stanza is OUR account name — use the contact map instead
              const contactName = names.get(key.remoteJid ?? '') ?? names.get(dm.jid);
              const pushName = key.fromMe ? contactName : (m.pushName ?? contactName);
              const altJid = dm.alias;
              const sentAt = messageTs(m.messageTimestamp);
              const entry: HistoryMessage = {
                jid: dm.jid,
                text,
                providerId: key.id,
                fromMe: !!key.fromMe,
                ...(pushName ? { pushName } : {}),
                ...(altJid ? { altJid } : {}),
                ...(sentAt ? { sentAt } : {}),
              };
              for (const fn of historyHandlers) {
                // isolate per subscriber — one rejecting consumer must not skip the rest
                try {
                  await fn(entry);
                } catch (e) {
                  waLog.warn({ err: e, id: m.key?.id }, 'history message ingest failed');
                }
              }
            } catch (e) {
              waLog.warn({ err: e, id: m.key?.id }, 'history message ingest failed');
            }
          }
          waLog.info({ progress, isLatest }, 'history sync chunk ingested');
        })
        .catch((e) => waLog.error({ err: e }, 'history sync processing failed'));
    },
  );
  return sock;
}

// proto uint64 seconds → Date; tolerates Long-ish objects and stray ms (>1e12)
function messageTs(ts: number | string | { toNumber(): number } | undefined): Date | undefined {
  const n =
    typeof ts === 'number' ? ts : typeof ts === 'string' ? Number(ts) : (ts?.toNumber?.() ?? NaN);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return new Date(n > 1e12 ? n : n * 1000);
}

// jid user part without the device suffix — '5511…:12@s.whatsapp.net' → '5511…@s.whatsapp.net'
function userJid(j: string): string {
  const at = j.indexOf('@');
  if (at < 0) return j;
  return `${j.slice(0, at).split(':')[0]}${j.slice(at)}`;
}

/** order-insensitive LID↔PN pair at user level; null unless exactly one of each */
export function lidPnPair(a: string, b: string): LidMapping | null {
  const x = userJid(a);
  const y = userJid(b);
  if (x.endsWith('@lid') && y.endsWith('@s.whatsapp.net')) return { lid: x, pn: y };
  if (y.endsWith('@lid') && x.endsWith('@s.whatsapp.net')) return { lid: y, pn: x };
  return null;
}

// persisted store lookup — null on miss or failure (never blocks ingest)
function lidLookup(sock: BaileysSocket): (lid: string) => Promise<string | null> {
  return async (lid) => {
    const store = sock.signalRepository?.lidMapping;
    if (!store) return null;
    try {
      return await store.getPNForLID(lid);
    } catch (e) {
      waLog.warn({ err: e }, 'lid→pn lookup failed');
      return null;
    }
  };
}

/** DM jid pair with LIDs upgraded to the real number: remoteJidAlt first, then
 *  `lookup` (sync mappings / baileys' persisted LID store). An unresolvable LID
 *  stays the jid — it still identifies the chat and re-keys once a mapping lands. */
export async function resolveDmJid(
  remoteJid: string | undefined,
  remoteJidAlt: string | undefined,
  lookup: (lid: string) => Promise<string | null | undefined>,
): Promise<{ jid: string; alias?: string } | null> {
  const dm = dmJid(remoteJid && userJid(remoteJid), remoteJidAlt && userJid(remoteJidAlt));
  if (!dm || !dm.jid.endsWith('@lid')) return dm;
  const pn = await lookup(dm.jid);
  const pair = pn ? lidPnPair(dm.jid, pn) : null;
  return pair ? { jid: pair.pn, alias: pair.lid } : dm;
}

// DM jid pair — jid prefers the PN form (@s.whatsapp.net, what lead
// digit-matching wants), alias is the LID↔PN complement; group/broadcast reject
function dmJid(remoteJid?: string, remoteJidAlt?: string): { jid: string; alias?: string } | null {
  const dm = (j?: string) =>
    j && (j.endsWith('@s.whatsapp.net') || j.endsWith('@lid')) ? j : null;
  const a = dm(remoteJid);
  const b = dm(remoteJidAlt);
  const jid = a?.endsWith('@s.whatsapp.net') ? a : (b ?? a);
  if (!jid) return null;
  const alias = jid === a ? b : a;
  return alias && alias !== jid ? { jid, alias } : { jid };
}

// phone digits → '55…9988' for logs — correlatable without full PII
function maskPhone(digits: string): string {
  const d = digits.replace(/\D/g, '');
  return d.length > 6 ? `${d.slice(0, 2)}…${d.slice(-4)}` : '…';
}

// '5511…:dev@s.whatsapp.net' / lid jids → bare digits for display
function readIdentity(sock: BaileysSocket): {
  phone: string | null;
  name: string | null;
} {
  const u = sock.user;
  const raw = u?.phoneNumber ?? u?.id;
  const digits = raw?.split('@')[0]?.split(':')[0]?.replace(/\D/g, '');
  return { phone: digits || null, name: u?.name ?? null };
}

// Media the agent can't read still reaches it as a tagged line — a dropped áudio leaves the
// lead talking to nobody; the tag lets the reply say so. Stickers/reactions need no answer.
export function extractText(message: unknown): string | null {
  if (!message || typeof message !== 'object') return null;
  const m = message as Record<string, unknown>;
  const conv = m.conversation;
  if (typeof conv === 'string') return conv;
  const ext = m.extendedTextMessage as { text?: string } | undefined;
  if (ext?.text) return ext.text;
  const media = (k: string) =>
    m[k] && typeof m[k] === 'object' ? (m[k] as { caption?: string; fileName?: string }) : null;
  const tagged = (tag: string, caption?: string) =>
    caption?.trim() ? `[${tag}] ${caption.trim()}` : `[${tag}]`;
  if (media('audioMessage')) return '[áudio]';
  const img = media('imageMessage');
  if (img) return tagged('imagem', img.caption);
  const vid = media('videoMessage');
  if (vid) return tagged('vídeo', vid.caption);
  const doc = media('documentMessage');
  if (doc) return tagged(doc.fileName ? `documento: ${doc.fileName}` : 'documento', doc.caption);
  return null;
}

async function persistQr(sql: Sql, accountId: string, qr: string | null, gen: number) {
  await controlTx(
    sql,
    (tx) =>
      tx`insert into control_settings (key, value) values (${'wa_qr'}, ${tx.json({ accountId, qr, gen } as never)})
         on conflict (key) do update set value = excluded.value
         where coalesce((control_settings.value ->> 'gen')::bigint, -1) <= ${gen}`,
  );
}

export async function ensureSocket(
  sql: Sql,
  integration: IntegrationRow | null,
): Promise<BaileysSocket | null> {
  // the gateway holds the login: a second socket here would fight it for the same device
  if (platformTransport() === 'gateway') return null;
  const wanted =
    integration && integration.driver === 'baileys' && integration.enabled
      ? fingerprintOf(integration)
      : null;
  // config changed or driver disabled — close rather than keep sending through the stale account
  if (socket && socketFingerprint !== wanted) {
    waLog.info(
      { accountId: socketAccountId },
      'socket stopped — config changed or driver disabled',
    );
    try {
      socket.end();
    } catch {
      /* closing a dead socket */
    }
    socket = null;
    socketFingerprint = null;
    waMe = null;
    // the detached socket's own close early-returns — reset state here or
    // waStatus()/wa_qr keep reporting a dead socket
    connState = 'off';
    qrSocket = null;
    notifyConnWaiters();
    if (socketAccountId) void persistQr(sql, socketAccountId, null, nextWaGen());
    socketAccountId = null;
    emitControlEvent('channel.health');
  }
  // a pending start for a different config (or a superseded gen — e.g.
  // disable→re-enable mid-start) can't serve this request — bump the gen so
  // startSocket self-terminates, then reconcile once it settles
  const startUsable =
    starting !== null && startingFingerprint === wanted && startingGen === startGen;
  if (starting !== null && !startUsable) {
    startGen++;
    return starting.then(
      () => ensureSocket(sql, integration),
      () => ensureSocket(sql, integration),
    );
  }
  if (!wanted) return null;
  if (loggingOut) throw new Error('whatsapp logout em andamento');
  if (socket) return socket;
  if (!starting) {
    connState = 'connecting';
    qrSocket = null;
    notifyConnWaiters();
    startingFingerprint = wanted;
    startingGen = startGen;
    starting = startSocket(sql, integration!).then(
      (s) => {
        // globals were assigned inside startSocket — only the flag clears here
        starting = null;
        startingFingerprint = null;
        return s;
      },
      (err) => {
        // a failed start must not poison the flag — clear so the next attempt retries
        starting = null;
        startingFingerprint = null;
        connState = 'off';
        qrSocket = null;
        notifyConnWaiters();
        waLog.error({ err }, 'socket start failed');
        throw err;
      },
    );
  }
  return starting;
}

// same-number pair requests share one in-flight call — an overlapping
// requestPairingCode would silently kill the code the first caller is typing
const pairInFlight = new Map<string, Promise<string>>();

// pairing-code alternative to the QR scan — staff types the code in WhatsApp
// (aparelhos conectados → 'conectar com número'); only while unregistered
export async function pairCode(sql: Sql, phone: string): Promise<string> {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) {
    throw new Error('número inválido — DDI+DDD+número, só dígitos');
  }
  const pending = pairInFlight.get(digits);
  if (pending) return pending;
  const p = (async () => {
    if (platformTransport() === 'gateway') return gatewayPairCode(sql, digits);
    const deadline = Date.now() + 20_000;
    for (;;) {
      // re-read config + socket every pass — settings can change mid-wait
      const integration = await getIntegration(sql, 'whatsapp');
      const sock = await ensureSocket(sql, integration);
      if (!sock) throw new Error('driver baileys não está ativo');
      if (connState === 'open') throw new Error('whatsapp já está conectado');
      // the link_code iq registers only while the reg stream is live on THIS
      // socket (signaled by its first qr) — earlier sends race the handshake and die
      if (qrSocket === sock) {
        const code = await sock.requestPairingCode(digits);
        // short-lived bearer credential — never log it
        waLog.info({ phone: maskPhone(digits) }, 'pairing code issued');
        return code;
      }
      if (Date.now() >= deadline) {
        throw new Error('whatsapp ainda conectando — tente de novo em alguns segundos');
      }
      await waitForConnChange(Math.max(1, deadline - Date.now()));
    }
  })().finally(() => {
    if (pairInFlight.get(digits) === p) pairInFlight.delete(digits);
  });
  pairInFlight.set(digits, p);
  return p;
}

// The gateway answers a pair request on the session row: the code shows up there once its
// socket's registration stream is live. Clearing the old code first is what makes a code fresh.
async function gatewayPairCode(sql: Sql, digits: string): Promise<string> {
  const [row] = await controlTx(
    sql,
    (tx) => tx<{ state: string }[]>`
      update platform_wa_sessions set wanted = true, pair_phone = ${digits},
        pair_requested_at = now(), pair_code = null, pair_code_expires_at = null,
        updated_at = now()
      where name = ${VENDUA_SESSION} and state <> 'open'
      returning state`,
  );
  if (!row) throw new Error('whatsapp já está conectado');
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
    const [s] = await controlTx(
      sql,
      (tx) => tx<{ state: string; pair_code: string | null; pair_phone: string | null }[]>`
        select state, pair_code, pair_phone from platform_wa_sessions
        where name = ${VENDUA_SESSION}
          and (pair_code_expires_at is null or pair_code_expires_at > now())`,
    );
    if (s?.state === 'open') throw new Error('whatsapp já está conectado');
    if (s?.pair_code && s.pair_phone === digits) {
      waLog.info({ phone: maskPhone(digits) }, 'pairing code issued by the gateway');
      return s.pair_code;
    }
  }
  throw new Error('whatsapp ainda conectando — tente de novo em alguns segundos');
}

// logouts serialize on a chain; loggingOut stays held while ANY call is
// queued or running — a socket or auth write in the gap would be wiped mid-flight
let logoutDepth = 0;
let logoutChain: Promise<unknown> = Promise.resolve();

// unpair the linked device + wipe auth state so a different number can pair;
// logout()'s close is a 401 the reconnect logic leaves dead
export function logoutWa(sql: Sql, accountId: string): Promise<void> {
  logoutDepth += 1;
  loggingOut = true;
  const run = logoutChain.then(() => logoutOnce(sql, accountId));
  // swallow for the chain — the caller keeps their `run` result; a failed
  // logout must not poison serialization
  logoutChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run.finally(() => {
    logoutDepth -= 1;
    if (logoutDepth === 0) loggingOut = false;
  });
}

async function logoutOnce(sql: Sql, accountId: string): Promise<void> {
  clearOutageTimer();
  const s = socket;
  // unlink while the socket is still tracked — a rejected logout() leaves it
  // owned for retry; its close clears globals mid-await under the held flag
  if (s) {
    await s.logout();
  }
  // clear only what s still owns — its close may already have (idempotent)
  if (socket === s) {
    socket = null;
    socketFingerprint = null;
    socketAccountId = null;
    connState = 'off';
    qrSocket = null;
    notifyConnWaiters();
    waMe = null;
  }
  starting = null;
  try {
    s?.end();
  } catch {
    /* already closed */
  }
  // drain pre-flag writes so none commits after the wipe
  await Promise.allSettled([...pendingAuthWrites]);
  await controlTx(sql, async (tx) => {
    await tx`delete from wa_auth_state where account_id = ${accountId}`;
  });
  // gen-guarded clear — a plain delete could race a stale in-flight QR write
  await persistQr(sql, accountId, null, nextWaGen());
  waLog.info({ accountId }, 'logged out — auth state wiped');
}

// Inbound keys not yet marked read, by phone digits (and LID alias) — flushed as read receipts
// right before our next message to that chat, the way a person reads and then answers.
// In-memory: a restart just means those few messages keep grey ticks.
const unread = new Map<string, WaKey[]>();
const UNREAD_PER_CHAT = 20;

function rememberUnread(dm: { jid: string; alias?: string }, k: WaKey): void {
  for (const j of [dm.jid, dm.alias]) {
    const d = j?.replace(/@.*$/, '').replace(/\D/g, '');
    if (!d) continue;
    const list = unread.get(d) ?? [];
    if (!list.some((x) => x.id === k.id)) list.push(k);
    unread.set(d, list.slice(-UNREAD_PER_CHAT));
  }
}

function takeUnread(jid: string): WaKey[] {
  const d = jid.replace(/@.*$/, '').replace(/\D/g, '');
  const keys = unread.get(d) ?? [];
  // the same keys may sit under the alias too — drop every entry that holds them
  for (const [k, v] of unread) if (v.some((x) => keys.some((y) => y.id === x.id))) unread.delete(k);
  return keys;
}

// "digitando…" long enough to register, short enough not to stall the dispatch
const typingMs = (text: string) => Math.min(2_000, 400 + text.length * 15);

// a stalled socket never settles its promises — bound every awaited socket call
const SEND_TIMEOUT_MS = 30_000;
const COSMETIC_TIMEOUT_MS = 5_000;

async function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function sendWhatsApp(
  sql: Sql,
  integration: IntegrationRow,
  to: string,
  text: string,
  /** sent in place of the text when given (the text is what it says) */
  voice?: VoiceNote | null,
): Promise<string | null> {
  const driver = integration.driver;
  if (driver === 'log') {
    waLog.info({ to, text, voice: voice ? voice.seconds : undefined }, 'log-driver send');
    return `log:${crypto.randomUUID()}`;
  }
  if (driver === 'baileys') {
    const sock = await ensureSocket(sql, integration);
    if (!sock) throw new Error('baileys socket not started');
    const jid = to.includes('@') ? to : `${to.replace(/\D/g, '')}@s.whatsapp.net`;
    // receipts and presence are cosmetic — never let them fail the send
    const keys = takeUnread(jid);
    if (keys.length && sock.readMessages) {
      await withTimeout(
        sock.readMessages(keys),
        COSMETIC_TIMEOUT_MS,
        'whatsapp read receipt',
      ).catch((e) => waLog.warn({ err: e }, 'read receipt failed'));
    }
    if (sock.sendPresenceUpdate) {
      await withTimeout(
        sock.sendPresenceUpdate(voice ? 'recording' : 'composing', jid),
        COSMETIC_TIMEOUT_MS,
        'whatsapp presence',
      ).catch(() => undefined);
      await new Promise((r) => setTimeout(r, typingMs(text)));
    }
    const content: OutContent = voice
      ? {
          audio: Buffer.from(voice.bytes),
          ptt: true,
          mimetype: voice.mime,
          ...(voice.seconds ? { seconds: voice.seconds } : {}),
        }
      : { text };
    const res = await withTimeout(sock.sendMessage(jid, content), SEND_TIMEOUT_MS, 'whatsapp send');
    if (sock.sendPresenceUpdate)
      await withTimeout(
        sock.sendPresenceUpdate('paused', jid),
        COSMETIC_TIMEOUT_MS,
        'whatsapp presence',
      ).catch(() => undefined);
    waLog.info({ to: maskPhone(jid), id: res?.key?.id ?? null }, 'message sent');
    return res?.key?.id ?? null;
  }
  throw new Error(`unknown whatsapp driver: ${driver}`);
}
