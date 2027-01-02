import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import postgres from 'postgres';
import { createApp } from '../src/app.ts';
import { networkAddress } from '../src/admin/routes-print.ts';
import { migrate, withTenant } from '../src/platform/db.ts';
import { normalizeUserCode } from '../src/modules/printing/devices.ts';
import { Receipt, encodeText, wrap } from '../src/modules/printing/escpos.ts';
import {
  claimDueJobsTx,
  enqueueOrderPrintTx,
  printTroubleTx,
} from '../src/modules/printing/jobs.ts';
import { streamStateTx } from '../src/modules/printing/agent-routes.ts';
import {
  LATE_AFTER_MS,
  renderBillTicket,
  renderCaixaTicket,
  renderOrderTicket,
} from '../src/modules/printing/ticket.ts';
import type { OrderView } from '../src/modules/orders.ts';
import type { CaixaDetail, TabDetail } from '../src/modules/pdv/ledger.ts';

const bytes = (s: string) => [...s].map((c) => c.charCodeAt(0));
const has = (hay: Uint8Array | number[], needle: number[]) => {
  const h = [...hay];
  outer: for (let i = 0; i <= h.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (h[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
};
const count = (hay: Uint8Array | number[], needle: number[]) => {
  let n = 0;
  const h = [...hay];
  for (let i = 0; i <= h.length - needle.length; i++)
    if (needle.every((b, j) => h[i + j] === b)) n++;
  return n;
};
const CUT = [0x1d, 0x56, 0x42, 0x03];

describe('ESC/POS', () => {
  test('text goes out in the printer code page, the rest folds to ASCII', () => {
    expect(encodeText('Ação', 'cp850')).toEqual([0x41, 0x87, 0xc6, 0x6f]);
    expect(encodeText('Ação', 'cp860')).toEqual([0x41, 0x87, 0x84, 0x6f]);
    expect(encodeText('Ação', 'ascii')).toEqual(bytes('Acao'));
    expect(encodeText('Õ É ô', 'cp850')).toEqual([0xe5, 0x20, 0x90, 0x20, 0x93]);
    expect(encodeText('pudim 🍮 – já', 'ascii')).toEqual(bytes('pudim  - ja'));
    expect(encodeText('a\tb\u0007c', 'cp850')).toEqual(bytes('abc'));
  });

  test('wrap keeps words whole and splits only what never fits', () => {
    expect(wrap('Pudim de leite condensado', 10)).toEqual(['Pudim de', 'leite', 'condensado']);
    expect(wrap('abcdefghijkl', 5)).toEqual(['abcde', 'fghij', 'kl']);
    expect(wrap('a\nb', 5)).toEqual(['a', 'b']);
  });

  test('a receipt starts by resetting and picking the code page', () => {
    const r = new Receipt(58, 'cp850').text('oi').done();
    expect([...r.slice(0, 5)]).toEqual([0x1b, 0x40, 0x1b, 0x74, 2]);
    expect(new Receipt(80, 'ascii').columns).toBe(48);
    expect([...new Receipt(80, 'ascii').done()]).toEqual([0x1b, 0x40]);
  });

  const order: OrderView = {
    id: crypto.randomUUID(),
    number: 42,
    state: 'confirmed',
    customer: { name: 'Joana Lima', phone: '22988887777' },
    delivery: { mode: 'delivery', address: 'Rua das Flores, 12', neighborhood: 'Centro' },
    payment: { provider: 'sandbox', method: 'pix', status: 'paid' },
    items: [
      {
        productId: null,
        slug: 'pudim',
        name: 'Pudim de Leite',
        qty: 2,
        unitPriceCents: 1250,
        modifiers: [{ name: 'Calda extra', priceDeltaCents: 200, qty: 1 }],
        combo: [],
        lineTotalCents: 2900,
      },
    ],
    notes: 'Sem açúcar',
    scheduledFor: null,
    subtotalCents: 2900,
    deliveryFeeCents: 500,
    discountCents: 0,
    paymentAdjustmentCents: 0,
    coupon: null,
    totalCents: 123456,
    placedAt: '2026-10-02T15:30:00.000Z',
    updatedAt: '2026-10-02T15:30:00.000Z',
    version: 1,
    timeline: [],
  };
  const store = { name: 'Quero Pudim', timezone: 'America/Sao_Paulo' };

  test('the kitchen ticket: number, mode, items, notes, total; copies each cut', () => {
    const now = new Date('2026-10-02T15:31:00Z');
    const t = renderOrderTicket(
      order,
      store,
      { paper: 80, codepage: 'cp850', copies: 2, cut: true },
      now,
      now,
    );
    expect(has(t, bytes('#42'))).toBe(true);
    expect(has(t, bytes('ENTREGA'))).toBe(true);
    expect(has(t, bytes('2x Pudim de Leite'))).toBe(true);
    expect(has(t, bytes('TOTAL DE ITENS'))).toBe(true);
    expect(has(t, bytes('2 itens'))).toBe(true);
    expect(has(t, bytes('+ Calda extra'))).toBe(true);
    expect(has(t, encodeText('Sem açúcar', 'cp850'))).toBe(true);
    expect(has(t, bytes('R$ 1.234,56'))).toBe(true);
    expect(has(t, bytes('Pedido 02/10 '))).toBe(true);
    expect(has(t, bytes('12:30'))).toBe(true);
    expect(count(t, CUT)).toBe(2);
    expect(has(t, bytes('ATRASADA'))).toBe(false);

    const sevenItemsOrder: OrderView = {
      ...order,
      items: [
        { ...order.items[0]!, name: 'Pudim', qty: 1 },
        { ...order.items[0]!, name: 'Bolo', qty: 2, modifiers: [] },
        { ...order.items[0]!, name: 'Doce', qty: 4, modifiers: [] },
      ],
    };
    for (const paper of [80, 58] as const) {
      const multi = renderOrderTicket(
        sevenItemsOrder,
        store,
        { paper, codepage: 'cp850', copies: 1, cut: false },
        now,
        now,
      );
      expect(has(multi, bytes('TOTAL DE ITENS'))).toBe(true);
      expect(has(multi, bytes('7 itens'))).toBe(true);
    }
    const singleItem = renderOrderTicket(
      { ...order, items: [{ ...order.items[0]!, qty: 1 }] },
      store,
      { paper: 80, codepage: 'cp850', copies: 1, cut: false },
      now,
      now,
    );
    expect(has(singleItem, bytes('TOTAL DE ITENS'))).toBe(true);
    expect(has(singleItem, bytes('1 item'))).toBe(true);
    expect(has(singleItem, bytes('1 itens'))).toBe(false);

    const tab: TabDetail = {
      id: crypto.randomUUID(),
      label: 'Mesa 4',
      tableId: null,
      openedAt: '2026-10-02T15:00:00.000Z',
      openedBy: 'Ana',
      customerName: 'Joana',
      rounds: 3,
      subtotalCents: 7000,
      totalCents: 7000,
      paidCents: 0,
      status: 'open',
      closedAt: null,
      serviceBps: 0,
      serviceFee: false,
      discount: null,
      discountCents: 0,
      serviceCents: 0,
      remainingCents: 7000,
      payments: [],
      split: null,
      roundsList: [
        {
          orderId: crypto.randomUUID(),
          number: 1,
          state: 'confirmed',
          source: 'pdv',
          paidOnline: false,
          onlinePending: false,
          placedAt: '2026-10-02T15:00:00.000Z',
          totalCents: 3000,
          items: [
            { name: 'Pudim', qty: 1, lineTotalCents: 1000, modifiers: [], note: null },
            { name: 'Bolo', qty: 2, lineTotalCents: 2000, modifiers: [], note: null },
          ],
        },
        {
          orderId: crypto.randomUUID(),
          number: 2,
          state: 'cancelled',
          source: 'pdv',
          paidOnline: false,
          onlinePending: false,
          placedAt: '2026-10-02T15:05:00.000Z',
          totalCents: 5000,
          items: [{ name: 'Cancelado', qty: 5, lineTotalCents: 5000, modifiers: [], note: null }],
        },
        {
          orderId: crypto.randomUUID(),
          number: 3,
          state: 'delivered',
          source: 'pdv',
          paidOnline: false,
          onlinePending: false,
          placedAt: '2026-10-02T15:10:00.000Z',
          totalCents: 4000,
          items: [{ name: 'Doce', qty: 4, lineTotalCents: 4000, modifiers: [], note: null }],
        },
      ],
    };
    const bill = renderBillTicket(
      tab,
      store,
      { paper: 80, codepage: 'cp850', copies: 1, cut: false },
      now,
    );
    expect(has(bill, bytes('Total de itens'))).toBe(true);
    expect(has(bill, bytes('7 itens'))).toBe(true);

    const uncut = renderOrderTicket(
      order,
      store,
      { paper: 58, codepage: 'ascii', copies: 1, cut: false },
      new Date(now.getTime() - LATE_AFTER_MS - 1000),
      now,
    );
    expect(count(uncut, CUT)).toBe(0);
    expect(has(uncut, bytes('*** IMPRESSAO ATRASADA ***'))).toBe(true);

    // a partial refund leaves the rest captured: the door must not charge again
    const refunded = renderOrderTicket(
      { ...order, payment: { ...order.payment, status: 'partially_refunded' } },
      store,
      { paper: 80, codepage: 'cp850', copies: 1, cut: true },
      now,
      now,
    );
    expect(has(refunded, bytes('Pix - PAGO'))).toBe(true);
    expect(has(refunded, bytes('cobrar'))).toBe(false);

    // only an offline method on a live order is collected at the door
    const line = (o: Partial<OrderView>, payment: Partial<OrderView['payment']>) =>
      renderOrderTicket(
        { ...order, ...o, payment: { ...order.payment, ...payment } },
        store,
        { paper: 80, codepage: 'ascii', copies: 1, cut: false },
        now,
        now,
      );
    expect(has(line({}, { status: 'pending', online: true }), bytes('nao cobrar'))).toBe(true);
    expect(has(line({}, { status: 'pending', online: true }), bytes('cobrar na'))).toBe(false);
    expect(has(line({}, { status: 'refunded' }), bytes('ESTORNADO'))).toBe(true);
    expect(has(line({ state: 'cancelled' }, { status: 'pending' }), bytes('cobrar na'))).toBe(
      false,
    );
    expect(
      has(
        line({}, { method: 'cash', status: 'pending', online: false }),
        bytes('cobrar na entrega'),
      ),
    ).toBe(true);
  });

  test('inputs from the merchant and the agent are bounded', () => {
    expect(networkAddress('192.168.0.50')).toBe('192.168.0.50:9100');
    expect(networkAddress(' Impressora.local:9101 ')).toBe('impressora.local:9101');
    expect(() => networkAddress('http://x')).toThrow();
    expect(() => networkAddress('1.2.3.4:70000')).toThrow();
    expect(normalizeUserCode('k7qd-4mxa')).toBe('K7QD4MXA');
    expect(normalizeUserCode('K7QD4MX')).toBeNull();
    expect(normalizeUserCode(12345678)).toBeNull();
  });

  test('the caixa ticket prints custom method labels, frozen or current', () => {
    const CUSTOM = 'custom_abcdefghij';
    const base: CaixaDetail = {
      id: crypto.randomUUID(),
      openedAt: '2026-10-02T15:00:00.000Z',
      openedBy: 'Ana',
      openingCents: 10000,
      movements: [],
      byMethod: {
        cash: { count: 2, cents: 5000 },
        pix: { count: 0, cents: 0 },
        credit: { count: 0, cents: 0 },
        debit: { count: 0, cents: 0 },
        voucher: { count: 0, cents: 0 },
        [CUSTOM]: { count: 1, cents: 3000 },
      },
      methodLabels: { [CUSTOM]: 'Mumbuca' },
      salesCount: 3,
      changeCents: 0,
      serviceCents: 0,
      expected: { cash: 15000, pix: 0, credit: 0, debit: 0, voucher: 0, [CUSTOM]: 3000 },
    };
    const now = new Date('2026-10-02T18:00:00Z');
    const opts = { paper: 80, codepage: 'cp850', copies: 1, cut: false } as const;

    // open caixa (partial): the custom method shows with its label
    const partial = renderCaixaTicket(base, store, opts, now);
    expect(has(partial, encodeText('Mumbuca (1)', 'cp850'))).toBe(true);
    expect(has(partial, encodeText('R$ 30,00', 'cp850'))).toBe(true);
    expect(has(partial, bytes('ESPERADO'))).toBe(true);

    // closed caixa: the conference section shows the custom method with its frozen label
    const closed = renderCaixaTicket(
      {
        ...base,
        closedAt: '2026-10-02T18:00:00.000Z',
        closedBy: 'Ana',
        counted: { cash: 15000, pix: 0, credit: 0, debit: 0, voucher: 0, [CUSTOM]: 2900 },
        differences: { cash: 0, pix: 0, credit: 0, debit: 0, voucher: 0, [CUSTOM]: -100 },
      },
      store,
      opts,
      now,
    );
    expect(has(closed, encodeText('Mumbuca', 'cp850'))).toBe(true);
    expect(has(closed, bytes('FECHAMENTO DE CAIXA'))).toBe(true);
    expect(has(closed, encodeText('diferença', 'cp850'))).toBe(true);

    // a custom method with no label falls back to its id
    const noLabel = renderCaixaTicket({ ...base, methodLabels: {} }, store, opts, now);
    expect(has(noLabel, bytes(CUSTOM))).toBe(true);
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)('printing (db)', () => {
  const sql = postgres(process.env.TEST_DATABASE_URL!, { onnotice: () => {} });
  const appSql = process.env.TEST_APP_DATABASE_URL
    ? postgres(process.env.TEST_APP_DATABASE_URL, { onnotice: () => {} })
    : sql;
  const codes = new Map<string, string>();
  const app = createApp({
    sql: appSql,
    sessionSecret: 's',
    controlSecret: 'ctl',
    cepLookup: async () => null,
    storeDomain: 'vendua.test',
    otpSender: async (phone, text) => {
      codes.set(phone, /(\d{6})/.exec(text)![1]!);
    },
  });
  const nonce = crypto.randomUUID().slice(0, 8);
  const slug = `pr-${nonce}`;
  const host = `${slug}.localhost`;
  const ownerPhone = `218${String(Date.now()).slice(-8)}`;
  const otherPhone = `218${String(Date.now() + 3).slice(-8)}`;
  let tenantId = '';
  let tenant2 = '';
  let productId = '';
  let idem = 0;

  const call = async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const res = await app.request(`http://core.localhost${path}`, {
      method,
      headers: {
        host: 'core.localhost',
        'content-type': 'application/json',
        ...(method === 'GET'
          ? {}
          : { 'idempotency-key': `${nonce}-${++idem}`, 'x-vendua-admin': '1' }),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const ct = res.headers.get('content-type') ?? '';
    return {
      status: res.status,
      body: (ct.includes('json') ? await res.json() : await res.text()) as any,
      cookie: res.headers.get('set-cookie'),
    };
  };

  const signIn = async (phone: string) => {
    expect((await call('POST', '/admin/v1/auth/otp/start', { phone })).status).toBe(200);
    const r = await call('POST', '/admin/v1/auth/otp/verify', { phone, code: codes.get(phone) });
    expect(r.body.signedIn).toBe(true);
    const value = /vendua_admin=([^;]+)/.exec(r.cookie ?? '')![1]!;
    return (method: string, path: string, body?: unknown, h: Record<string, string> = {}) =>
      call(method, `/admin/v1${path}`, body, { cookie: `vendua_admin=${value}`, ...h });
  };

  /** an agent's side of the wire: token auth, its own idempotency keys */
  const agent = (token: string) => (method: string, path: string, body?: unknown) =>
    call(method, `/admin/v1/agent${path}`, body, {
      authorization: `Bearer ${token}`,
      'x-agent-version': '0.1.0',
      'x-agent-platform': 'windows',
    });

  const openStream = async (token: string) => {
    // a dropped connection reaches Core as the request's abort signal
    const ctl = new AbortController();
    const res = await app.request('http://core.localhost/admin/v1/agent/stream', {
      signal: ctl.signal,
      headers: {
        host: 'core.localhost',
        authorization: `Bearer ${token}`,
        'x-agent-version': '0.1.0',
      },
    });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    const events: { event: string; data: any }[] = [];
    let buf = '';
    let ended = false;
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const raw = buf.slice(0, i);
            buf = buf.slice(i + 2);
            let event = 'message';
            let data = '';
            for (const line of raw.split('\n')) {
              if (line.startsWith('event:')) event = line.slice(6).trim();
              else if (line.startsWith('data:')) data += line.slice(5).trim();
            }
            events.push({ event, data: data ? JSON.parse(data) : null });
          }
        }
      } catch {
        /* cancelled */
      }
      ended = true;
    })();
    const next = async (name: string, ms = 5000) => {
      const deadline = Date.now() + ms;
      for (;;) {
        const i = events.findIndex((e) => e.event === name);
        if (i >= 0) return events.splice(i, 1)[0]!.data;
        if (Date.now() > deadline) throw new Error(`no ${name} event`);
        await new Promise((r) => setTimeout(r, 25));
      }
    };
    return {
      next,
      events,
      ended: () => ended,
      close: async () => {
        ctl.abort();
        await reader.cancel().catch(() => undefined);
      },
    };
  };

  const placeOrder = async () => {
    const s = await call('POST', '/checkout/v1/session', undefined, { host });
    const auth = { host, authorization: `Bearer ${s.body.sessionToken}` };
    expect(
      (await call('POST', '/checkout/v1/cart/items', { productId, qty: 2 }, auth)).status,
    ).toBe(200);
    const placed = await call(
      'POST',
      '/checkout/v1/checkout',
      {
        customer: { name: 'Joana Lima', phone: '(22) 98888-7777' },
        delivery: { mode: 'pickup' },
        payment: { method: 'pix' },
      },
      auth,
    );
    expect(placed.status).toBe(201);
    return placed.body.order as { id: string; number: number };
  };

  let owner: Awaited<ReturnType<typeof signIn>>;
  let other: Awaited<ReturnType<typeof signIn>>;

  beforeAll(async () => {
    await migrate(sql, join(import.meta.dir, '../db/migrations'));
    const mk = async (s: string) =>
      (
        await sql<
          { id: string }[]
        >`insert into tenants (slug, name) values (${s}, ${'Loja ' + s}) returning id`
      )[0]!.id;
    tenantId = await mk(slug);
    tenant2 = await mk(`${slug}-b`);
    await sql`insert into domains (host, tenant_id) values (${host}, ${tenantId})`;
    await sql`
      insert into store_settings (tenant_id, hours, prep_time_minutes, min_order_cents, currency, vocabulary, city)
      values (${tenantId}, ${sql.json({ timezone: 'America/Sao_Paulo', windows: [{ days: [0, 1, 2, 3, 4, 5, 6], open: '00:00', close: '00:00' }] })},
              25, 0, 'BRL', ${sql.json({})}, 'Saquarema')`;
    await sql`insert into merchant_users (tenant_id, name, phone, role) values (${tenantId}, 'Maria Souza', ${ownerPhone}, 'owner')`;
    await sql`insert into merchant_users (tenant_id, name, phone, role) values (${tenant2}, 'Outra Dona', ${otherPhone}, 'owner')`;
    owner = await signIn(ownerPhone);
    other = await signIn(otherPhone);
    const catId = (
      await sql<
        { id: string }[]
      >`insert into categories (tenant_id, slug, name) values (${tenantId}, 'doces', 'Doces') returning id`
    )[0]!.id;
    const p = await owner('POST', '/products', {
      name: 'Pudim de Leite',
      categoryId: catId,
      priceCents: 1250,
    });
    expect(p.status).toBe(201);
    productId = p.body.product.id;
  });

  afterAll(async () => {
    if (tenantId) await sql`delete from tenants where id in (${tenantId}, ${tenant2})`;
    await sql`delete from print_pairings where device_name like ${`%${nonce}%`}`;
    if (appSql !== sql) await appSql.end();
    await sql.end();
  });

  let token = '';
  let deviceId = '';
  let printerId = '';

  test('pairing: the agent asks, the merchant approves, the agent collects its token once', async () => {
    const pair = await call('POST', '/admin/v1/agent/pair', {
      platform: 'windows',
      name: `CAIXA-${nonce}`,
      version: '0.1.0',
    });
    expect(pair.status).toBe(200);
    expect(pair.body.userCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(pair.body.approveUrl).toContain(`/admin/impressoras/parear?code=${pair.body.userCode}`);
    const poll = () =>
      call('POST', '/admin/v1/agent/pair/poll', { deviceCode: pair.body.deviceCode });
    expect((await poll()).body).toEqual({ status: 'pending' });
    expect((await call('POST', '/admin/v1/agent/pair/poll', { deviceCode: 'x' })).status).toBe(404);

    const code = pair.body.userCode.toLowerCase();
    const seen = await owner('GET', `/printers/pairing/${code}`);
    expect(seen.body).toMatchObject({ status: 'pending', platform: 'windows' });
    expect((await owner('GET', '/printers/pairing/nope')).status).toBe(404);

    const ok = await owner('POST', '/printers/pairing', { code });
    expect(ok.status).toBe(200);
    deviceId = ok.body.deviceId;
    expect(ok.body.devices[0]).toMatchObject({ id: deviceId, ready: false, online: false });
    // approving again is the same device; another store can't take the code
    expect((await owner('POST', '/printers/pairing', { code })).body.deviceId).toBe(deviceId);
    expect((await other('POST', '/printers/pairing', { code })).body.error.code).toBe(
      'PAIRING_TAKEN',
    );
    expect((await other('GET', `/printers/pairing/${code}`)).body.status).toBe('taken');

    const first = await poll();
    expect(first.body.status).toBe('approved');
    expect(first.body.store.name).toBe(`Loja ${slug}`);
    // a lost answer is recoverable: polling again rotates, and only the latest token works
    const second = await poll();
    expect((await agent(first.body.token)('PUT', '/printers', { printers: [] })).status).toBe(401);
    token = second.body.token;
    expect((await owner('GET', '/printers')).body.devices[0].ready).toBe(true);
    expect((await owner('GET', '/printers')).body.downloads).toEqual({
      windows:
        'https://github.com/mariajunqueiramirandas-cpu/vendua/releases/latest/download/vendua-impressora.exe',
      android:
        'https://github.com/mariajunqueiramirandas-cpu/vendua/releases/latest/download/vendua-impressora.apk',
      linux:
        'https://github.com/mariajunqueiramirandas-cpu/vendua/releases/latest/download/vendua-impressora-x86_64.pkg.tar.zst',
    });

    expect((await agent('nope')('PUT', '/printers', { printers: [] })).status).toBe(401);
    const forged = `${tenantId}.${deviceId}.${'A'.repeat(43)}`;
    expect((await agent(forged)('PUT', '/printers', { printers: [] })).body.error.code).toBe(
      'UNAUTHENTICATED',
    );
  });

  test('the agent reports printers; the merchant configures them; bad input is a 4xx', async () => {
    const a = agent(token);
    const rep = await a('PUT', '/printers', {
      printers: [
        {
          key: 'spooler:EPSON TM-T20',
          kind: 'spooler',
          name: 'EPSON TM-T20',
          address: 'EPSON TM-T20',
        },
        { key: 'serial:COM3', kind: 'serial', name: 'COM3', address: 'COM3' },
      ],
    });
    expect(rep.status).toBe(200);
    expect(rep.body.printers.length).toBe(2);
    printerId = rep.body.printers.find((p: any) => p.kind === 'spooler').id;
    expect((await a('PUT', '/printers', { printers: [{ kind: 'laser' }] })).status).toBe(422);
    expect((await a('PUT', '/printers', { printers: 'x' })).status).toBe(422);

    // COM3 vanished: still listed, marked absent
    await a('PUT', '/printers', {
      printers: [
        {
          key: 'spooler:EPSON TM-T20',
          kind: 'spooler',
          name: 'EPSON TM-T20',
          address: 'EPSON TM-T20',
        },
      ],
    });
    const list = (await owner('GET', '/printers')).body.devices[0].printers;
    expect(list.map((p: any) => [p.reportedName, p.present])).toEqual([
      ['COM3', false],
      ['EPSON TM-T20', true],
    ]);

    const patched = await owner('PATCH', `/printers/${printerId}`, {
      auto: true,
      paper: 58,
      copies: 2,
      label: 'Cozinha',
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ name: 'Cozinha', auto: true, paper: 58, copies: 2 });
    expect((await owner('PATCH', `/printers/${printerId}`, { copies: 9 })).status).toBe(422);
    expect((await owner('PATCH', `/printers/${printerId}`, {})).status).toBe(422);
    expect((await owner('PATCH', '/printers/not-a-uuid', { auto: true })).status).toBe(400);

    const net = await owner('POST', `/printers/devices/${deviceId}/printers`, {
      address: '192.168.0.77',
    });
    expect(net.status).toBe(201);
    expect(net.body).toMatchObject({ kind: 'tcp', address: '192.168.0.77:9100', source: 'manual' });
    expect(
      (await owner('POST', `/printers/devices/${deviceId}/printers`, { address: 'x y' })).status,
    ).toBe(422);
    expect((await owner('DELETE', `/printers/${net.body.id}`)).status).toBe(200);

    // a network printer the agent found in a scan, added by hand: it becomes the merchant's and
    // stays present when the next scan misses it
    const a2 = agent(token);
    await a2('PUT', '/printers', {
      printers: [
        {
          key: 'spooler:EPSON TM-T20',
          kind: 'spooler',
          name: 'EPSON TM-T20',
          address: 'EPSON TM-T20',
        },
        {
          key: 'tcp:192.168.0.88:9100',
          kind: 'tcp',
          name: 'Rede 192.168.0.88',
          address: '192.168.0.88:9100',
        },
      ],
    });
    const claimed = await owner('POST', `/printers/devices/${deviceId}/printers`, {
      address: '192.168.0.88',
      label: 'Bar',
    });
    expect(claimed.body).toMatchObject({ source: 'manual', name: 'Bar', present: true });
    await a2('PUT', '/printers', {
      printers: [
        {
          key: 'spooler:EPSON TM-T20',
          kind: 'spooler',
          name: 'EPSON TM-T20',
          address: 'EPSON TM-T20',
        },
      ],
    });
    const after88 = (await owner('GET', '/printers')).body.devices[0].printers.find(
      (p: any) => p.id === claimed.body.id,
    );
    expect(after88.present).toBe(true);
    expect((await owner('DELETE', `/printers/${claimed.body.id}`)).status).toBe(200);

    // another store sees none of it and can't touch it
    expect((await other('GET', '/printers')).body.devices).toEqual([]);
    expect((await other('PATCH', `/printers/${printerId}`, { auto: false })).status).toBe(404);
    expect((await other('POST', `/printers/${printerId}/test`)).status).toBe(404);
  });

  test('stream: hello, order tickets on accept, results, manual and test prints', async () => {
    const s = await openStream(token);
    try {
      const hello = await s.next('hello');
      expect(hello.device.id).toBe(deviceId);
      expect(hello.printers.find((p: any) => p.id === printerId)).toMatchObject({
        name: 'Cozinha',
        kind: 'spooler',
        address: 'EPSON TM-T20',
      });
      expect((await owner('GET', '/printers')).body.devices[0]).toMatchObject({
        online: true,
        version: '0.1.0',
      });

      // prints at "aceitar" by default: placing queues nothing
      const order = await placeOrder();
      const queued = await sql<{ n: number }[]>`
        select count(*)::int as n from print_jobs where order_id = ${order.id}`;
      expect(queued[0]!.n).toBe(0);
      expect(
        (
          await owner('POST', `/orders/${order.id}/transition`, {
            to: 'confirmed',
            prepMinutes: 15,
          })
        ).status,
      ).toBe(200);
      const job = await s.next('job');
      expect(job.printerId).toBe(printerId);
      const data = Buffer.from(job.data, 'base64');
      expect(has(data, bytes(`#${order.number}`))).toBe(true);
      expect(has(data, bytes('RETIRADA'))).toBe(true);
      expect(count(data, CUT)).toBe(2);

      // a replayed step never prints twice
      expect(
        await withTenant(appSql, tenantId, (tx) =>
          enqueueOrderPrintTx(tx, tenantId, order.id, 'confirmed'),
        ),
      ).toBe(0);

      const a = agent(token);
      const res = await call(
        'POST',
        `/admin/v1/agent/jobs/${job.id}/result`,
        { ok: true },
        {
          authorization: `Bearer ${token}`,
          'idempotency-key': `job-result-${job.id}`,
        },
      );
      expect(res.status).toBe(200);
      const replay = await call(
        'POST',
        `/admin/v1/agent/jobs/${job.id}/result`,
        { ok: true },
        {
          authorization: `Bearer ${token}`,
          'idempotency-key': `job-result-${job.id}`,
        },
      );
      expect(replay.status).toBe(200);
      expect((await a('POST', `/jobs/${crypto.randomUUID()}/result`, { ok: true })).status).toBe(
        404,
      );
      const after = (await owner('GET', '/printers')).body.devices[0].printers.find(
        (p: any) => p.id === printerId,
      );
      expect(after.lastOkAt).not.toBeNull();

      // "imprimir comanda" on demand, then a failure the merchant can see
      const manual = await owner('POST', `/orders/${order.id}/print`, {});
      expect(manual.status).toBe(202);
      expect(manual.body).toEqual({ jobs: 1, printers: ['Cozinha'] });
      const again = await s.next('job');
      expect(
        (await a('POST', `/jobs/${again.id}/result`, { ok: false, error: 'Sem papel' })).status,
      ).toBe(200);
      const failed = (await owner('GET', '/printers')).body.devices[0].printers.find(
        (p: any) => p.id === printerId,
      );
      expect(failed.lastError).toBe('Sem papel');

      expect((await owner('POST', `/printers/${printerId}/test`)).status).toBe(202);
      const testJob = await s.next('job');
      expect(has(Buffer.from(testJob.data, 'base64'), bytes('Teste de impress'))).toBe(true);
      expect((await a('POST', `/printers/${printerId}/test`)).status).toBe(202);
      await s.next('job');

      // print as soon as orders arrive
      expect((await owner('PATCH', '/printers/settings', { printOn: 'placed' })).body.printOn).toBe(
        'placed',
      );
      const fresh = await placeOrder();
      const placedJob = await s.next('job');
      expect(has(Buffer.from(placedJob.data, 'base64'), bytes(`#${fresh.number}`))).toBe(true);

      // switching when the store prints, mid-order, keeps exactly one automatic ticket per order:
      // printed on arrival → not again on accept; arrived before the switch → printed on accept
      const autoJobs = async (orderId: string) =>
        (
          await sql<{ n: number }[]>`
            select count(*)::int as n from print_jobs
            where order_id = ${orderId} and trigger in ('placed', 'confirmed')`
        )[0]!.n;
      await owner('PATCH', '/printers/settings', { printOn: 'confirmed' });
      expect(
        (
          await owner('POST', `/orders/${fresh.id}/transition`, {
            to: 'confirmed',
            prepMinutes: 15,
          })
        ).status,
      ).toBe(200);
      expect(await autoJobs(fresh.id)).toBe(1);
      const before = await placeOrder();
      await owner('PATCH', '/printers/settings', { printOn: 'placed' });
      expect(await autoJobs(before.id)).toBe(0);
      expect(
        (
          await owner('POST', `/orders/${before.id}/transition`, {
            to: 'confirmed',
            prepMinutes: 15,
          })
        ).status,
      ).toBe(200);
      const late = await s.next('job');
      expect(has(Buffer.from(late.data, 'base64'), bytes(`#${before.number}`))).toBe(true);
      expect(await autoJobs(before.id)).toBe(1);

      // a ticket still waiting when its order is cancelled never reaches the kitchen
      const doomed = await placeOrder();
      const queued2 = await sql<{ id: string }[]>`
        select id from print_jobs where order_id = ${doomed.id}`;
      expect(queued2.length).toBe(1);
      // the stream handed it over at once; pretend the device was off and never got it
      expect((await s.next('job')).id).toBe(queued2[0]!.id);
      await sql`update print_jobs set status = 'pending', sent_at = null where id = ${queued2[0]!.id}`;
      expect(
        (
          await owner('POST', `/orders/${doomed.id}/transition`, {
            to: 'cancelled',
            reason: 'Acabou um item do pedido',
          })
        ).status,
      ).toBe(200);
      const claimed = await withTenant(appSql, tenantId, (tx) =>
        claimDueJobsTx(tx, tenantId, deviceId),
      );
      expect(claimed.map((j) => j.id)).not.toContain(queued2[0]!.id);
      const [gone] = await sql<{ status: string; error: string }[]>`
        select status, error from print_jobs where id = ${queued2[0]!.id}`;
      expect(gone).toEqual({ status: 'expired', error: 'Pedido cancelado' });
      // asked for by hand, it prints, marked as cancelled
      expect((await owner('POST', `/orders/${doomed.id}/print`, {})).status).toBe(202);
      const reprint = await s.next('job');
      expect(has(Buffer.from(reprint.data, 'base64'), bytes('CANCELADO'))).toBe(true);

      // an unanswered job is handed over again after a minute; config edits reach the agent
      await sql`update print_jobs set sent_at = now() - interval '2 minutes' where id = ${placedJob.id}`;
      const resent = await withTenant(appSql, tenantId, (tx) =>
        claimDueJobsTx(tx, tenantId, deviceId),
      );
      expect(resent.map((j) => j.id)).toContain(placedJob.id);
      await owner('PATCH', `/printers/${printerId}`, { label: 'Balcão' });
      const cfg = await s.next('config');
      expect(cfg.printers.find((p: any) => p.id === printerId).name).toBe('Balcão');

      // a closed stream is offline at once, not when its last beat goes stale
      await s.close();
      const online = async () => (await owner('GET', '/printers')).body.devices[0].online;
      for (let i = 0; i < 40 && (await online()); i++) await new Promise((r) => setTimeout(r, 50));
      expect(await online()).toBe(false);
      const again2 = await openStream(token);
      await again2.next('hello');
      expect(await online()).toBe(true);

      // removing the device closes its stream and its token
      expect((await owner('DELETE', `/printers/devices/${deviceId}`)).status).toBe(200);
      await again2.next('revoked');
      await again2.close();
      expect((await a('PUT', '/printers', { printers: [] })).body.error.code).toBe(
        'DEVICE_REVOKED',
      );
      expect((await owner('POST', `/orders/${order.id}/print`, {})).body.error.code).toBe(
        'NO_PRINTERS',
      );
    } finally {
      await s.close();
    }
  });
  /** a fresh device of the store with one reported printer */
  const pairDevice = async (name: string) => {
    const pair = await call('POST', '/admin/v1/agent/pair', {
      platform: 'windows',
      name: `${name}-${nonce}`,
      version: '0.1.0',
    });
    const ok = await owner('POST', '/printers/pairing', { code: pair.body.userCode });
    expect(ok.status).toBe(200);
    const got = await call('POST', '/admin/v1/agent/pair/poll', {
      deviceCode: pair.body.deviceCode,
    });
    const tok = got.body.token as string;
    const rep = await agent(tok)('PUT', '/printers', {
      printers: [{ key: `spooler:${name}`, kind: 'spooler', name, address: name }],
    });
    expect(rep.status).toBe(200);
    return { token: tok, deviceId: ok.body.deviceId as string, printerId: rep.body.printers[0].id };
  };
  const until = async (what: string, cond: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 100 && !(await cond()); i++) await new Promise((r) => setTimeout(r, 25));
    if (!(await cond())) throw new Error(`timed out: ${what}`);
  };

  test('a newer stream replaces the old one: only the newest claims jobs', async () => {
    const dev = await pairDevice('ZOMBIE');
    const old = await openStream(dev.token);
    await old.next('hello');
    const cur = await openStream(dev.token);
    const later: Awaited<ReturnType<typeof openStream>>[] = [];
    try {
      await cur.next('hello');
      // same process: the hub ends the old one as soon as the new one is up
      await until('old stream closed', () => old.ended());
      expect((await owner('POST', `/printers/${dev.printerId}/test`)).status).toBe(202);
      expect((await cur.next('job')).printerId).toBe(dev.printerId);
      expect(old.events.some((e) => e.event === 'job')).toBe(false);

      // a newer stream on another Core process (only the row says so): the next delivery here
      // ends this stream instead of handing the job into it
      await sql`
        update print_devices set connected_at = clock_timestamp() where id = ${dev.deviceId}`;
      const t = await owner('POST', `/printers/${dev.printerId}/test`);
      expect(t.status).toBe(202);
      await until('superseded stream closed', () => cur.ended());
      const [job] = await sql<{ status: string }[]>`
        select status from print_jobs where id = ${t.body.jobId}`;
      expect(job!.status).toBe('pending');

      // reconnects never pile up into TOO_MANY_STREAMS
      for (let i = 0; i < 4; i++) {
        const s = await openStream(dev.token);
        later.push(s);
        await s.next('hello');
      }
      // the first reconnect picked up the job the superseded stream left pending
      expect((await later[0]!.next('job')).id).toBe(t.body.jobId);
      await until('older reconnects closed', () => later.slice(0, 3).every((s) => s.ended()));
      expect(later[3]!.ended()).toBe(false);
    } finally {
      for (const s of [old, cur, ...later]) await s.close();
    }
  });

  test('a beat ends a stream: revoked only when the credential is gone, not when the store is suspended', async () => {
    const dev = await pairDevice('BEAT');
    const s = await openStream(dev.token);
    try {
      await s.next('hello');
      const [row] = await sql<{ token_hash: string; at: string }[]>`
        select token_hash, connected_at::text as at from print_devices where id = ${dev.deviceId}`;
      const state = (deviceId: string, hash: string, at: string) =>
        withTenant(appSql, tenantId, (tx) => streamStateTx(tx, tenantId, deviceId, hash, at));
      expect(await state(dev.deviceId, row!.token_hash, row!.at)).toBe('ok');
      expect(await state(dev.deviceId, 'x'.repeat(64), row!.at)).toBe('revoked');
      expect(await state(crypto.randomUUID(), row!.token_hash, row!.at)).toBe('revoked');
      expect(await state(dev.deviceId, row!.token_hash, '2020-01-01 00:00:00+00')).toBe(
        'superseded',
      );
      await sql`update tenants set status = 'suspended' where id = ${tenantId}`;
      try {
        expect(await state(dev.deviceId, row!.token_hash, row!.at)).toBe('inactive');
      } finally {
        await sql`update tenants set status = 'active' where id = ${tenantId}`;
      }
    } finally {
      await s.close();
    }
  });

  test('an automatic printer the last report missed still gets tickets; give-up is by age', async () => {
    const dev = await pairDevice('MISSED');
    expect((await owner('PATCH', `/printers/${dev.printerId}`, { auto: true })).status).toBe(200);
    expect((await owner('PATCH', '/printers/settings', { printOn: 'confirmed' })).status).toBe(200);
    // the agent reported before it found it (a scan not done, a USB permission after reboot)
    expect((await agent(dev.token)('PUT', '/printers', { printers: [] })).status).toBe(200);
    const [p] = await sql<{ present: boolean }[]>`
      select present from printers where id = ${dev.printerId}`;
    expect(p!.present).toBe(false);
    const order = await placeOrder();
    expect(
      await withTenant(appSql, tenantId, (tx) =>
        enqueueOrderPrintTx(tx, tenantId, order.id, 'confirmed'),
      ),
    ).toBe(1);
    const [job] = await sql<{ id: string }[]>`
      select id from print_jobs where order_id = ${order.id} and printer_id = ${dev.printerId}`;

    const claim = () =>
      withTenant(appSql, tenantId, (tx) => claimDueJobsTx(tx, tenantId, dev.deviceId));
    expect((await claim()).map((j) => j.id)).toEqual([job!.id]);
    // resent many times but first sent minutes ago: the agent may hold it behind a slow
    // printer, so it is handed over again, not given up
    await sql`
      update print_jobs set attempts = 9, sent_at = now() - interval '2 minutes'
      where id = ${job!.id}`;
    expect((await claim()).map((j) => j.id)).toEqual([job!.id]);
    const [kept] = await sql<{ status: string; attempts: number }[]>`
      select status, attempts from print_jobs where id = ${job!.id}`;
    expect(kept).toEqual({ status: 'sent', attempts: 10 });
    // handed once into a stream that died, the agent back 20 minutes later: it gets it again
    await sql`
      update print_jobs set attempts = 1, first_sent_at = now() - interval '20 minutes',
                            sent_at = now() - interval '20 minutes'
      where id = ${job!.id}`;
    expect((await claim()).map((j) => j.id)).toEqual([job!.id]);
    // the same, but the device reconnected after the last send: it gets it once more
    await sql`
      update print_jobs set attempts = 9, first_sent_at = now() - interval '16 minutes',
                            sent_at = now() - interval '2 minutes'
      where id = ${job!.id}`;
    await sql`
      update print_devices set connected_at = now() - interval '1 minute'
      where id = ${dev.deviceId}`;
    expect((await claim()).map((j) => j.id)).toEqual([job!.id]);
    await sql`update print_devices set connected_at = null where id = ${dev.deviceId}`;
    // resent many times and unanswered a quarter of an hour after it first went out: given up
    await sql`
      update print_jobs set attempts = 9, first_sent_at = now() - interval '16 minutes',
                            sent_at = now() - interval '2 minutes'
      where id = ${job!.id}`;
    expect(await claim()).toEqual([]);
    const [gone] = await sql<{ status: string; error: string }[]>`
      select status, error from print_jobs where id = ${job!.id}`;
    expect(gone).toEqual({ status: 'failed', error: 'O aparelho não confirmou a impressão' });
  });

  test('excluding an agent printer hides it across rescans, expires open jobs, and allows restore', async () => {
    const dev = await pairDevice('EXCL');
    const a = agent(dev.token);
    const rep = await a('PUT', '/printers', {
      printers: [
        { key: 'spooler:EPSON', kind: 'spooler', name: 'EPSON', address: 'EPSON' },
        { key: 'spooler:HP Office', kind: 'spooler', name: 'HP Office', address: 'HP Office' },
      ],
    });
    expect(rep.status).toBe(200);
    const epsonId = rep.body.printers.find((p: any) => p.name === 'EPSON').id as string;
    const hpId = rep.body.printers.find((p: any) => p.name === 'HP Office').id as string;

    expect((await owner('PATCH', '/printers/settings', { printOn: 'confirmed' })).status).toBe(200);
    expect((await owner('PATCH', `/printers/${hpId}`, { auto: true })).status).toBe(200);
    // Keep other devices from earlier tests out of default auto-target checks
    await sql`update printers set auto = false where tenant_id = ${tenantId} and id <> ${hpId}`;

    const order = await placeOrder();
    expect(
      (
        await owner('POST', `/orders/${order.id}/transition`, {
          to: 'confirmed',
          prepMinutes: 20,
        })
      ).status,
    ).toBe(200);
    const [hpJob] = await sql<{ id: string }[]>`
      select id from print_jobs where order_id = ${order.id} and printer_id = ${hpId}`;
    expect(hpJob).toBeDefined();
    await sql`
      update print_jobs set created_at = now() - interval '5 minutes' where id = ${hpJob!.id}`;
    const troubleBefore = await withTenant(appSql, tenantId, (tx) => printTroubleTx(tx, tenantId));
    expect(troubleBefore.some((t) => t.orderId === order.id)).toBe(true);

    const s = await openStream(dev.token);
    try {
      const hello = await s.next('hello');
      expect(hello.printers.map((p: any) => p.id)).toContain(hpId);

      const del = await owner('DELETE', `/printers/${hpId}`);
      expect(del.status).toBe(200);
      const devView = del.body.devices.find((d: any) => d.id === dev.deviceId);
      expect(devView.printers.map((p: any) => p.id)).not.toContain(hpId);
      expect(devView.printers.map((p: any) => p.id)).toContain(epsonId);
      expect(devView.excludedPrinters).toEqual([
        expect.objectContaining({ id: hpId, auto: false, present: true }),
      ]);

      const [expiredJob] = await sql<{ status: string; error: string }[]>`
        select status, error from print_jobs where id = ${hpJob!.id}`;
      expect(expiredJob).toEqual({ status: 'expired', error: 'Impressora excluída' });
      const troubleAfter = await withTenant(appSql, tenantId, (tx) => printTroubleTx(tx, tenantId));
      expect(troubleAfter.some((t) => t.orderId === order.id)).toBe(false);

      const cfgAfterDel = await s.next('config');
      expect(cfgAfterDel.printers.map((p: any) => p.id)).not.toContain(hpId);
      expect(cfgAfterDel.printers.map((p: any) => p.id)).toContain(epsonId);

      const printDefault = await owner('POST', `/orders/${order.id}/print`, {});
      expect(printDefault.status).toBe(202);
      expect(printDefault.body.printers).not.toContain('HP Office');
      expect((await owner('POST', `/orders/${order.id}/print`, { printerId: hpId })).status).toBe(
        404,
      );
      expect((await owner('POST', `/printers/${hpId}/test`)).status).toBe(404);
      expect((await a('POST', `/printers/${hpId}/test`)).status).toBe(404);

      // Rescan still sees HP Office: it stays excluded and out of the agent's list
      const rescan = await a('PUT', '/printers', {
        printers: [
          { key: 'spooler:EPSON', kind: 'spooler', name: 'EPSON', address: 'EPSON' },
          { key: 'spooler:HP Office', kind: 'spooler', name: 'HP Office', address: 'HP Office' },
        ],
      });
      expect(rescan.status).toBe(200);
      expect(rescan.body.printers.map((p: any) => p.id)).not.toContain(hpId);
      await s.next('config');
      const afterRescan = (await owner('GET', '/printers')).body.devices.find(
        (d: any) => d.id === dev.deviceId,
      );
      expect(afterRescan.printers.map((p: any) => p.id)).not.toContain(hpId);
      expect(afterRescan.excludedPrinters.map((p: any) => p.id)).toContain(hpId);

      // Absent in scan: hidden from excludedPrinters, yet still restorable (undo support)
      const absent = await a('PUT', '/printers', {
        printers: [{ key: 'spooler:EPSON', kind: 'spooler', name: 'EPSON', address: 'EPSON' }],
      });
      expect(absent.status).toBe(200);
      await s.next('config');
      const afterAbsent = (await owner('GET', '/printers')).body.devices.find(
        (d: any) => d.id === dev.deviceId,
      );
      expect(afterAbsent.excludedPrinters).toEqual([]);

      expect((await other('POST', `/printers/${hpId}/restore`)).status).toBe(404);

      const restored = await owner('POST', `/printers/${hpId}/restore`);
      expect(restored.status).toBe(200);
      const devRestored = restored.body.devices.find((d: any) => d.id === dev.deviceId);
      expect(devRestored.printers).toContainEqual(
        expect.objectContaining({ id: hpId, auto: false }),
      );
      expect(devRestored.excludedPrinters).toEqual([]);
      const cfgAfterRestore = await s.next('config');
      expect(cfgAfterRestore.printers.map((p: any) => p.id)).toContain(hpId);
    } finally {
      await s.close();
    }
  });
});
