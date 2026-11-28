import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import postgres from 'postgres';
import { createApp } from '../src/app.ts';
import {
  adjustmentFor,
  isCustomMethodId,
  methodsForMode,
  modeWithoutBuiltIn,
  newCustomMethodId,
  offeredMethods,
  readCustomMethods,
} from '../src/modules/payment-adjustments.ts';
import { FakeProvider } from '../src/modules/payments/fake.ts';
import { migrate } from '../src/platform/db.ts';

// A store's own ways to pay (0158): a city's social currency, a local voucher.

const A = 'custom_abcdefghij';
const B = 'custom_0123456789';

describe('custom payment methods (pure)', () => {
  test('ids are custom_ + 10 lowercase letters or digits', () => {
    const id = newCustomMethodId();
    expect(isCustomMethodId(id)).toBe(true);
    expect(newCustomMethodId()).not.toBe(id);
    for (const bad of [
      'custom_',
      'custom_ABCDEFGHIJ',
      'custom_abc',
      'pix',
      'custom_abcdefghijk',
      7,
    ])
      expect(isCustomMethodId(bad)).toBe(false);
  });

  test('stored lists are read defensively', () => {
    expect(
      readCustomMethods([
        { id: A, label: '  Mumbuca ', instructions: ' Pague pelo app ' },
        { id: A, label: 'twice' },
        { id: 'custom_bad', label: 'bad id' },
        { id: B, label: '   ' },
        { id: B, label: 'Arariboia', instructions: '' },
        null,
        'x',
      ]),
    ).toEqual([
      { id: A, label: 'Mumbuca', instructions: 'Pague pelo app' },
      { id: B, label: 'Arariboia', instructions: null },
    ]);
    expect(readCustomMethods(null)).toEqual([]);
    expect(readCustomMethods({})).toEqual([]);
  });

  test("a list names only the store's own ids; adjustments follow", () => {
    const s = {
      payment_methods: ['pix', A, B, 'cash'],
      custom_payment_methods: [{ id: A, label: 'Mumbuca' }],
      payment_adjustments: { [A]: { percentBps: -1000 }, [B]: { fixedCents: -100 } },
      payment_methods_off: { pickup: [A] },
    };
    // B was deleted: it drops out wherever it is still named
    expect(offeredMethods(s)).toEqual(['pix', A, 'cash']);
    expect(methodsForMode(s, 'delivery', false)).toEqual(['pix', A, 'cash']);
    expect(methodsForMode(s, 'pickup', false)).toEqual(['pix', 'cash']);
    expect(adjustmentFor(s, A)).toEqual({ percentBps: -1000 });
    expect(adjustmentFor(s, B)).toBeNull();
    expect(adjustmentFor({ ...s, payment_methods: ['pix'] }, A)).toBeNull();
  });

  test('each mode keeps a built-in method', () => {
    expect(modeWithoutBuiltIn(['pix', A], {})).toBeNull();
    expect(modeWithoutBuiltIn(['pix', A], { pickup: ['pix'] })).toBe('pickup');
    expect(modeWithoutBuiltIn([A], {})).toBe('delivery');
    expect(modeWithoutBuiltIn(['cash', A], { delivery: [A] })).toBeNull();
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)('custom payment methods (db)', () => {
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
    otpSender: async (phone, text) => void codes.set(phone, /(\d{6})/.exec(text)![1]!),
    paymentProvider: new FakeProvider(),
    notify: { whatsapp: async () => {}, email: async () => {} },
  });
  const nonce = crypto.randomUUID().slice(0, 8);
  const slug = `cpm-${nonce}`;
  const host = `${slug}.localhost`;
  const ownerPhone = `226${String(Date.now()).slice(-8)}`;
  const managerPhone = `225${String(Date.now()).slice(-8)}`;
  let tenantId = '';
  let productId = '';
  let idem = 0;

  const call = async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const h = headers.host ?? 'core.localhost';
    const res = await app.request(`http://${h}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        host: h,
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
    };
  };
  const login = async (phone: string) => {
    await call('POST', '/admin/v1/auth/otp/start', { phone });
    const res = await app.request('http://core.localhost/admin/v1/auth/otp/verify', {
      method: 'POST',
      headers: {
        host: 'core.localhost',
        'content-type': 'application/json',
        'idempotency-key': `${nonce}-${++idem}`,
        'x-vendua-admin': '1',
      },
      body: JSON.stringify({ phone, code: codes.get(phone) }),
    });
    const cookie = `vendua_admin=${/vendua_admin=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')![1]}`;
    return (m: string, p: string, b?: unknown) => call(m, `/admin/v1${p}`, b, { cookie });
  };
  let owner: Awaited<ReturnType<typeof login>>;
  let manager: Awaited<ReturnType<typeof login>>;

  const shopper = async (qty = 2) => {
    const s = await call('POST', '/checkout/v1/session', undefined, { host });
    expect(s.status).toBe(201);
    const auth = { host, authorization: `Bearer ${s.body.sessionToken}` };
    expect((await call('POST', '/checkout/v1/cart/items', { productId, qty }, auth)).status).toBe(
      200,
    );
    return auth;
  };
  const input = (method: string, delivery: Record<string, unknown> = { mode: 'pickup' }) => ({
    customer: { name: 'Joana Lima', phone: '(21) 98888-7777' },
    delivery,
    payment: { method },
  });
  const centro = { mode: 'delivery', neighborhood: 'Centro', street: 'Rua A', number: '10' };
  let mumbuca = '';
  let orderId = '';

  beforeAll(async () => {
    await migrate(sql, join(import.meta.dir, '../db/migrations'));
    tenantId = (
      await sql<{ id: string }[]>`
        insert into tenants (slug, name) values (${slug}, 'Padaria Maricá') returning id
      `
    )[0]!.id;
    await sql`insert into domains (host, tenant_id) values (${host}, ${tenantId})`;
    await sql`
      insert into store_settings (tenant_id, hours, prep_time_minutes, min_order_cents, currency, vocabulary, city)
      values (${tenantId}, ${sql.json({ timezone: 'America/Sao_Paulo', windows: [{ days: [0, 1, 2, 3, 4, 5, 6], open: '00:00', close: '00:00' }] })},
              25, 0, 'BRL', ${sql.json({})}, 'Maricá')
    `;
    await sql`
      insert into delivery_zones (tenant_id, name, neighborhoods, fee_cents, eta_min_minutes, eta_max_minutes)
      values (${tenantId}, 'Centro', ${sql.json(['Centro'])}, 500, 30, 50)
    `;
    const cat = (
      await sql<{ id: string }[]>`
        insert into categories (tenant_id, slug, name) values (${tenantId}, 'paes', 'Pães') returning id
      `
    )[0]!.id;
    productId = (
      await sql<{ id: string }[]>`
        insert into products (tenant_id, category_id, slug, name, base_price_cents)
        values (${tenantId}, ${cat}, 'broa', 'Broa', 1250) returning id
      `
    )[0]!.id;
    await sql`
      insert into merchant_users (tenant_id, name, phone, role) values
        (${tenantId}, 'Rita Alves', ${ownerPhone}, 'owner'),
        (${tenantId}, 'Ana Lima', ${managerPhone}, 'manager')
    `;
    owner = await login(ownerPhone);
    manager = await login(managerPhone);
  });

  afterAll(async () => {
    if (tenantId) await sql`delete from tenants where id = ${tenantId}`;
    if (appSql !== sql) await appSql.end();
    await sql.end();
  });

  test('the owner adds one; it is on at once; names are checked', async () => {
    const before = await owner('GET', '/payments');
    expect(before.body.custom).toEqual([]);
    expect(before.body.customBounds).toEqual({ max: 6, labelMax: 40, instructionsMax: 160 });
    const body = { label: '  Mumbuca ', instructions: 'Pague pelo app\nMumbuca na entrega.' };
    expect((await manager('POST', '/payments/custom', body)).status).toBe(403);
    const ok = await owner('POST', '/payments/custom', body);
    expect(ok.status).toBe(201);
    mumbuca = ok.body.id;
    expect(isCustomMethodId(mumbuca)).toBe(true);
    expect(ok.body.custom).toEqual([
      { id: mumbuca, label: 'Mumbuca', instructions: 'Pague pelo app Mumbuca na entrega.' },
    ]);
    expect(ok.body.methods).toEqual(['pix', 'card_on_delivery', 'cash', mumbuca]);

    for (const [b, status, code] of [
      [{ label: 'M' }, 422, 'BAD_REQUEST'],
      [{ label: 'x'.repeat(41) }, 422, 'BAD_REQUEST'],
      [{}, 422, 'BAD_REQUEST'],
      [{ label: 'Arariboia', instructions: 'x'.repeat(161) }, 422, 'BAD_REQUEST'],
      [{ label: 'pix' }, 409, 'PAYMENT_METHOD_EXISTS'],
      [{ label: 'Vale Refeição' }, 409, 'PAYMENT_METHOD_EXISTS'],
      [{ label: 'MUMBUCA' }, 409, 'PAYMENT_METHOD_EXISTS'],
    ] as const) {
      const r = await owner('POST', '/payments/custom', b);
      expect(r.status).toBe(status);
      expect(r.body.error.code).toBe(code);
    }
    const audit = await sql<{ summary: string }[]>`
      select summary from audit_log where tenant_id = ${tenantId} and action = 'payments.custom.create'
    `;
    expect(audit.map((a) => a.summary)).toEqual(['criou a forma de pagamento Mumbuca']);
  });

  test('the storefront lists it with its name and line', async () => {
    const store = await call('GET', '/storefront/v1/store', undefined, { host });
    expect(store.body.paymentMethods).toEqual(['pix', 'card_on_delivery', 'cash', mumbuca]);
    expect(store.body.paymentMethodsByMode).toEqual({
      delivery: ['pix', 'card_on_delivery', 'cash', mumbuca],
      pickup: ['pix', 'card_on_delivery', 'cash', mumbuca],
    });
    expect(store.body.customPaymentMethods).toEqual([
      { id: mumbuca, label: 'Mumbuca', instructions: 'Pague pelo app Mumbuca na entrega.' },
    ]);
  });

  test('a discount for paying with it is priced by Core, and the order keeps its name', async () => {
    const set = await owner('PATCH', '/payments', {
      adjustments: { [mumbuca]: { percentBps: -1000 } },
    });
    expect(set.status).toBe(200);
    expect(set.body.adjustments).toEqual({ [mumbuca]: { percentBps: -1000 } });
    const store = await call('GET', '/storefront/v1/store', undefined, { host });
    expect(store.body.paymentAdjustments).toEqual({ [mumbuca]: { percentBps: -1000 } });

    const auth = await shopper(2); // 2500
    const quote = await call(
      'POST',
      '/checkout/v1/quote',
      { neighborhood: 'Centro', paymentMethod: mumbuca },
      auth,
    );
    expect(quote.body.totals).toMatchObject({ paymentAdjustmentCents: -250, totalCents: 2750 });
    const cart = await call('GET', `/checkout/v1/cart?paymentMethod=${mumbuca}`, undefined, auth);
    expect(cart.body.cart.totals).toMatchObject({ paymentAdjustmentCents: -250, totalCents: 2250 });
    const o = await call(
      'POST',
      '/checkout/v1/checkout',
      { ...input(mumbuca, centro), expectedTotalCents: 2750 },
      auth,
    );
    expect(o.status).toBe(201);
    orderId = o.body.order.id;
    expect(o.body.order).toMatchObject({ paymentAdjustmentCents: -250, totalCents: 2750 });
    expect(o.body.order.payment).toMatchObject({
      method: mumbuca,
      label: 'Mumbuca',
      status: 'pending',
      online: false,
      instructions: 'Pague pelo app Mumbuca na entrega.',
      pix: null,
    });
  });

  test("an id that isn't this store's is refused", async () => {
    for (const [method, code] of [
      [B, 'PAYMENT_METHOD_UNAVAILABLE'],
      ['custom_x', 'INVALID_PAYMENT'],
    ] as const) {
      const r = await call('POST', '/checkout/v1/checkout', input(method), await shopper(1));
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe(code);
    }
    expect(
      (await owner('PATCH', '/payments', { methods: ['pix', B] })).body.error.details.field,
    ).toBe('methods');
    expect((await owner('PATCH', '/payments', { methodsOff: { pickup: [B] } })).status).toBe(422);
    const adj = await owner('PATCH', '/payments', { adjustments: { [B]: { fixedCents: -100 } } });
    expect(adj.body.error.code).toBe('INVALID_ADJUSTMENT');
    expect((await owner('PATCH', `/payments/custom/${B}`, { label: 'Outra' })).status).toBe(404);
    expect((await owner('DELETE', '/payments/custom/pix')).status).toBe(404);
  });

  test('each mode keeps a built-in method; the store may take its own at one mode only', async () => {
    const own = await owner('PATCH', '/payments', {
      methodsOff: { pickup: ['pix', 'card_on_delivery', 'cash'] },
    });
    expect(own.status).toBe(422);
    expect(own.body.error.details).toMatchObject({
      field: 'methodsOff',
      mode: 'pickup',
      builtIn: true,
    });
    const split = await owner('PATCH', '/payments', { methodsOff: { pickup: [mumbuca] } });
    expect(split.status).toBe(200);
    const store = await call('GET', '/storefront/v1/store', undefined, { host });
    expect(store.body.paymentMethodsByMode.pickup).toEqual(['pix', 'card_on_delivery', 'cash']);
    const r = await call('POST', '/checkout/v1/checkout', input(mumbuca), await shopper(1));
    expect(r.body.error.code).toBe('PAYMENT_METHOD_UNAVAILABLE');
    expect((await owner('PATCH', '/payments', { methodsOff: {} })).status).toBe(200);
  });

  test('turned off, it leaves the storefront and checkout', async () => {
    const off = await owner('PATCH', '/payments', { methods: ['pix', 'card_on_delivery', 'cash'] });
    expect(off.status).toBe(200);
    expect(off.body.custom.map((m: { id: string }) => m.id)).toEqual([mumbuca]);
    const store = await call('GET', '/storefront/v1/store', undefined, { host });
    expect(store.body.paymentMethods).not.toContain(mumbuca);
    expect(store.body.customPaymentMethods).toEqual([]);
    expect(store.body.paymentAdjustments).toEqual({});
    const r = await call('POST', '/checkout/v1/checkout', input(mumbuca), await shopper(1));
    expect(r.body.error.code).toBe('PAYMENT_METHOD_UNAVAILABLE');
    const on = await owner('PATCH', '/payments', {
      methods: ['pix', 'card_on_delivery', 'cash', mumbuca],
    });
    expect(on.status).toBe(200);
  });

  test('a rename reaches what comes next; a placed order keeps its name', async () => {
    const r = await owner('PATCH', `/payments/custom/${mumbuca}`, { label: 'Mumbuca digital' });
    expect(r.status).toBe(200);
    expect(r.body.custom[0]).toEqual({
      id: mumbuca,
      label: 'Mumbuca digital',
      instructions: 'Pague pelo app Mumbuca na entrega.',
    });
    const cleared = await owner('PATCH', `/payments/custom/${mumbuca}`, { instructions: null });
    expect(cleared.body.custom[0].instructions).toBeNull();
    expect((await owner('PATCH', `/payments/custom/${mumbuca}`, {})).status).toBe(422);
    const order = await owner('GET', `/orders/${orderId}`);
    expect(order.body.order.payment).toMatchObject({ label: 'Mumbuca' });
    const list = await owner('GET', `/orders?method=${mumbuca}`);
    expect(list.status).toBe(200);
    expect(list.body.orders.map((o: { id: string }) => o.id)).toEqual([orderId]);
    expect(list.body.orders[0]).toMatchObject({ paymentMethod: mumbuca, paymentLabel: 'Mumbuca' });
    // the next order says what the store calls it now
    const next = await call('POST', '/checkout/v1/checkout', input(mumbuca), await shopper(1));
    expect(next.status).toBe(201);
    expect(next.body.order.payment).toMatchObject({
      label: 'Mumbuca digital',
      instructions: 'Pagamento com Mumbuca digital na entrega ou retirada.',
    });
    const view = await owner('GET', '/payments');
    expect(view.body.last30ByMethod).toContainEqual({
      method: mumbuca,
      label: 'Mumbuca digital',
      cents: 2750 + 1125,
      orders: 2,
    });
  });

  test('delete: gone from every list; encomendas keep a way to pay', async () => {
    const pre = await owner('PATCH', '/store', { preorder: { paymentMethods: [mumbuca] } });
    expect(pre.status).toBe(200);
    expect(pre.body.customPaymentMethods).toEqual([{ id: mumbuca, label: 'Mumbuca digital' }]);
    const blocked = await owner('DELETE', `/payments/custom/${mumbuca}`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toMatchObject({
      code: 'PAYMENT_METHOD_IN_USE',
      details: { field: 'preorder' },
    });
    expect(
      (await owner('PATCH', '/store', { preorder: { paymentMethods: ['pix', mumbuca] } })).status,
    ).toBe(200);
    expect((await owner('PATCH', '/payments', { methodsOff: { delivery: ['cash'] } })).status).toBe(
      200,
    );
    const gone = await owner('DELETE', `/payments/custom/${mumbuca}`);
    expect(gone.status).toBe(200);
    expect(gone.body.custom).toEqual([]);
    expect(gone.body.methods).toEqual(['pix', 'card_on_delivery', 'cash']);
    expect(gone.body.adjustments).toEqual({});
    expect(gone.body.methodsOff).toEqual({ delivery: ['cash'], pickup: [] });
    expect(gone.body.encomendas.methods).toEqual(['pix']);
    // what it sold stays on the books under the name its orders kept
    expect(gone.body.last30ByMethod).toContainEqual(
      expect.objectContaining({ method: mumbuca, label: 'Mumbuca digital' }),
    );
    expect((await owner('DELETE', `/payments/custom/${mumbuca}`)).status).toBe(404);
    const r = await call('POST', '/checkout/v1/checkout', input(mumbuca), await shopper(1));
    expect(r.body.error.code).toBe('PAYMENT_METHOD_UNAVAILABLE');
  });

  test('at most six', async () => {
    for (let i = 0; i < 6; i++)
      expect((await owner('POST', '/payments/custom', { label: `Moeda ${i}` })).status).toBe(201);
    const seventh = await owner('POST', '/payments/custom', { label: 'Moeda 6' });
    expect(seventh.status).toBe(409);
    expect(seventh.body.error).toMatchObject({
      code: 'TOO_MANY_PAYMENT_METHODS',
      details: { max: 6 },
    });
  });
});
