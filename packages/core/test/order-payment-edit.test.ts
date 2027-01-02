import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import postgres from 'postgres';
import { createApp } from '../src/app.ts';
import { FakeProvider } from '../src/modules/payments/fake.ts';
import { migrate } from '../src/platform/db.ts';

// Post-order payment edits: switching method on offline/online/PDV orders, marking unpaid online
// orders paid offline or at the caixa, flagging late webhooks as paid_twice, and guard errors.
describe.skipIf(!process.env.TEST_DATABASE_URL)('order payment edits (db)', () => {
  const sql = postgres(process.env.TEST_DATABASE_URL!, { onnotice: () => {} });
  const appSql = process.env.TEST_APP_DATABASE_URL
    ? postgres(process.env.TEST_APP_DATABASE_URL, { onnotice: () => {} })
    : sql;
  const fake = new FakeProvider();
  const codes = new Map<string, string>();
  const app = createApp({
    sql: appSql,
    sessionSecret: 's',
    controlSecret: 'ctl',
    cepLookup: async () => null,
    storeDomain: 'vendua.test',
    otpSender: async (phone, text) => void codes.set(phone, /(\d{6})/.exec(text)![1]!),
    paymentProvider: fake,
  });

  const nonce = crypto.randomUUID().slice(0, 8);
  const slug = `payedit-${nonce}`;
  const host = `${slug}.localhost`;
  const ownerPhone = `227${String(Date.now()).slice(-8)}`;
  const customId = 'custom_moeda12345';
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
      ...(body !== undefined
        ? { body: typeof body === 'string' ? body : JSON.stringify(body) }
        : {}),
    });
    const ct = res.headers.get('content-type') ?? '';
    return {
      status: res.status,
      body: (ct.includes('json') ? await res.json() : await res.text()) as any,
      headers: res.headers,
    };
  };

  let owner: (
    m: string,
    p: string,
    b?: unknown,
    h?: Record<string, string>,
  ) => ReturnType<typeof call>;

  const place = async (method: string, extra: Record<string, unknown> = {}) => {
    const s = await call('POST', '/checkout/v1/session', undefined, { host });
    expect(s.status).toBe(201);
    const auth = { host, authorization: `Bearer ${s.body.sessionToken}` };
    expect(
      (await call('POST', '/checkout/v1/cart/items', { productId, qty: 1 }, auth)).status,
    ).toBe(200);
    const r = await call(
      'POST',
      '/checkout/v1/checkout',
      {
        customer: { name: 'Joana Lima', phone: '(22) 98888-7777' },
        delivery: { mode: 'pickup' },
        payment: { method, ...extra },
      },
      auth,
    );
    expect([r.status, r.body.error]).toEqual([201, undefined]);
    return { id: r.body.order.id as string, order: r.body.order, auth };
  };

  const hook = (providerId: string) => {
    const w = fake.webhook('payment', providerId);
    return call(
      'POST',
      `/admin/v1/hooks/mercadopago?t=${tenantId}&data.id=${providerId}&type=payment`,
      w.body,
      { ...w.headers, 'x-vendua-admin': '' },
    );
  };

  beforeAll(async () => {
    await migrate(sql, join(import.meta.dir, '../db/migrations'));
    tenantId = (
      await sql<{ id: string }[]>`
        insert into tenants (slug, name) values (${slug}, 'Loja Pay Edit') returning id
      `
    )[0]!.id;
    await sql`insert into domains (host, tenant_id) values (${host}, ${tenantId})`;
    await sql`
      insert into store_settings (
        tenant_id, hours, prep_time_minutes, min_order_cents, currency, vocabulary, city,
        pix_key, pix_key_type, pix_beneficiary, pix_city,
        payment_methods, custom_payment_methods
      )
      values (
        ${tenantId},
        ${sql.json({ timezone: 'America/Sao_Paulo', windows: [{ days: [0, 1, 2, 3, 4, 5, 6], open: '00:00', close: '00:00' }] })},
        20, 0, 'BRL', ${sql.json({})}, 'Niteroi',
        'loja@exemplo.com', 'email', 'Loja Pay Edit', 'Niteroi',
        ${sql.json(['pix', 'cash', 'card_on_delivery', 'meal_voucher', customId])},
        ${sql.json([{ id: customId, label: 'Moeda Local', instructions: 'Pague na moeda da cidade.' }])}
      )
    `;
    const cat = (
      await sql<{ id: string }[]>`
        insert into categories (tenant_id, slug, name) values (${tenantId}, 'lanches', 'Lanches') returning id
      `
    )[0]!.id;
    productId = (
      await sql<{ id: string }[]>`
        insert into products (tenant_id, category_id, slug, name, base_price_cents)
        values (${tenantId}, ${cat}, 'bolo', 'Bolo', 2500) returning id
      `
    )[0]!.id;
    await sql`insert into merchant_users (tenant_id, name, phone, role) values (${tenantId}, 'Maria Souza', ${ownerPhone}, 'owner')`;
    await call('POST', '/admin/v1/auth/otp/start', { phone: ownerPhone });
    const v = await call('POST', '/admin/v1/auth/otp/verify', {
      phone: ownerPhone,
      code: codes.get(ownerPhone),
    });
    const cookie = `vendua_admin=${/vendua_admin=([^;]+)/.exec(v.headers.get('set-cookie') ?? '')![1]}`;
    owner = (m, p, b, h = {}) => call(m, `/admin/v1${p}`, b, { cookie, ...h });
  });

  afterAll(async () => {
    if (tenantId) await sql`delete from tenants where id = ${tenantId}`;
    if (appSql !== sql) await appSql.end();
    await sql.end();
  });

  test('offline unpaid order: switch method, change validation, custom label, and atomic mark paid', async () => {
    const o = await place('cash');
    // cash -> pix generates static QR
    const toPix = await owner('PATCH', `/orders/${o.id}/payment`, { method: 'pix' });
    expect(toPix.status).toBe(200);
    expect(toPix.body.order.payment).toMatchObject({
      method: 'pix',
      status: 'pending',
      online: false,
      changeForCents: null,
    });
    expect(toPix.body.order.payment.pix.copyPaste).toContain('br.gov.bcb.pix');

    // pix -> cash validates change >= total
    const shortChange = await owner('PATCH', `/orders/${o.id}/payment`, {
      method: 'cash',
      changeForCents: 1000,
    });
    expect(shortChange.status).toBe(422);
    expect(shortChange.body.error.code).toBe('INVALID_CHANGE');

    const toCash = await owner('PATCH', `/orders/${o.id}/payment`, {
      method: 'cash',
      changeForCents: 5000,
    });
    expect(toCash.status).toBe(200);
    expect(toCash.body.order.payment).toMatchObject({
      method: 'cash',
      status: 'pending',
      changeForCents: 5000,
      pix: null,
    });

    // custom method stores label; switching back removes label
    const toCustom = await owner('PATCH', `/orders/${o.id}/payment`, { method: customId });
    expect(toCustom.status).toBe(200);
    expect(toCustom.body.order.payment).toMatchObject({
      method: customId,
      label: 'Moeda Local',
      status: 'pending',
    });
    const backPix = await owner('PATCH', `/orders/${o.id}/payment`, { method: 'pix' });
    expect(backPix.status).toBe(200);
    expect(backPix.body.order.payment.label ?? null).toBeNull();

    // atomic method + status: 'paid' clears pix and instructions
    const paid = await owner('PATCH', `/orders/${o.id}/payment`, {
      method: 'pix',
      status: 'paid',
    });
    expect(paid.status).toBe(200);
    expect(paid.body.order.payment).toMatchObject({
      method: 'pix',
      status: 'paid',
      confirmedBy: 'Maria Souza',
      pix: null,
    });
    expect(paid.body.order.payment.paidAt).toBeTruthy();
    const [row] = await sql<{ payment: Record<string, unknown> }[]>`
      select payment from orders where id = ${o.id}`;
    expect(row!.payment.instructions ?? null).toBeNull();
  });

  test('offline already paid order: switch method preserving paidAt/confirmedBy and updating reports', async () => {
    const o = await place('cash');
    const marked = await owner('POST', `/orders/${o.id}/payment`, { status: 'paid' });
    expect(marked.status).toBe(200);
    const { paidAt, confirmedBy } = marked.body.order.payment;

    const swapped = await owner('PATCH', `/orders/${o.id}/payment`, { method: 'meal_voucher' });
    expect(swapped.status).toBe(200);
    expect(swapped.body.order.payment).toMatchObject({
      method: 'meal_voucher',
      status: 'paid',
      paidAt,
      confirmedBy,
    });

    const day = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
    const rep = await owner('GET', `/reports?from=${day(-1)}&to=${day(1)}`);
    expect(rep.status).toBe(200);
    const mv = rep.body.payments.find((p: any) => p.method === 'meal_voucher');
    expect(mv).toMatchObject({ orders: 1, revenueCents: 2500 });

    const unmarked = await owner('POST', `/orders/${o.id}/payment`, { status: 'pending' });
    expect(unmarked.status).toBe(200);
    expect(unmarked.body.order.payment.status).toBe('pending');
  });

  test('online unpaid orders: mark paid offline, switch via PATCH, receive at caixa, flag late webhook, and guard settled', async () => {
    // connect fake Mercado Pago
    const conn = await owner('POST', '/payments/mercadopago/connect');
    expect(conn.status).toBe(200);
    const u = new URL(conn.body.url);
    const cb = await owner('GET', `${u.pathname.replace('/admin/v1', '')}${u.search}`);
    expect(cb.status).toBe(302);
    expect(
      (
        await owner('PATCH', '/payments', {
          methods: ['pix', 'card_online', 'cash', 'card_on_delivery'],
        })
      ).status,
    ).toBe(200);

    // 1. card_online unpaid -> POST /orders/:id/payment converts to card_on_delivery paid offline
    const cardOrder = await place('card_online');
    const cardPay = await call(
      'POST',
      `/checkout/v1/orders/${cardOrder.id}/pay`,
      undefined,
      cardOrder.auth,
    );
    expect(cardPay.status).toBe(200);
    const cardManual = await owner('POST', `/orders/${cardOrder.id}/payment`, { status: 'paid' });
    expect(cardManual.status).toBe(200);
    expect(cardManual.body.order.payment).toMatchObject({
      provider: 'sandbox',
      online: false,
      method: 'card_on_delivery',
      status: 'paid',
    });

    // 2. pending online Pix -> PATCH switches offline and cancels attempt; late webhook flags paid_twice
    const pixOrder = await place('pix');
    const pixPay = await call(
      'POST',
      `/checkout/v1/orders/${pixOrder.id}/pay`,
      undefined,
      pixOrder.auth,
    );
    expect(pixPay.status).toBe(200);
    const [lateRow] = await sql<{ provider_payment_id: string }[]>`
      select provider_payment_id from payments where order_id = ${pixOrder.id} limit 1`;
    const lateProviderId = lateRow!.provider_payment_id;
    const pixManual = await owner('PATCH', `/orders/${pixOrder.id}/payment`, {
      method: 'cash',
      status: 'paid',
    });
    expect(pixManual.status).toBe(200);
    expect(pixManual.body.order.payment).toMatchObject({
      provider: 'sandbox',
      online: false,
      method: 'cash',
      status: 'paid',
    });
    const [cancelledAttempt] = await sql<{ status: string }[]>`
      select status from payments where order_id = ${pixOrder.id}`;
    expect(cancelledAttempt!.status).toBe('cancelled');

    // late MP settlement flags review = 'paid_twice'
    fake.settle(lateProviderId, 'approved');
    const wh = await hook(lateProviderId);
    expect(wh.status).toBe(200);
    const [flagged] = await sql<{ review: string | null }[]>`
      select review from payments where provider_payment_id = ${lateProviderId}`;
    expect(flagged!.review).toBe('paid_twice');

    // 3. failed online attempt -> PATCH switches to offline unpaid without error
    const failedOrder = await place('pix');
    await call('POST', `/checkout/v1/orders/${failedOrder.id}/pay`, undefined, failedOrder.auth);
    await sql`update payments set status = 'rejected' where order_id = ${failedOrder.id}`;
    await sql`
      update orders set payment = payment || '{"status":"failed"}'::jsonb where id = ${failedOrder.id}`;
    const switchedFailed = await owner('PATCH', `/orders/${failedOrder.id}/payment`, {
      method: 'pix',
    });
    expect(switchedFailed.status).toBe(200);
    expect(switchedFailed.body.order.payment).toMatchObject({
      provider: 'sandbox',
      online: false,
      method: 'pix',
      status: 'pending',
    });

    // 4. unpaid online Pix received at PDV caixa cancels open attempt and records caixa payment
    expect((await owner('POST', '/pdv/caixa/open', { openingCents: 0 })).status).toBe(201);
    const caixaOnline = await place('pix');
    await call('POST', `/checkout/v1/orders/${caixaOnline.id}/pay`, undefined, caixaOnline.auth);
    const gotCaixa = await owner('POST', `/pdv/orders/${caixaOnline.id}/payments`, {
      payments: [{ method: 'cash', amountCents: 2500 }],
    });
    expect([gotCaixa.status, gotCaixa.body.error]).toEqual([200, undefined]);
    expect(gotCaixa.body.order.payment).toMatchObject({
      provider: 'pdv',
      online: false,
      method: 'cash',
      status: 'paid',
    });
    const [cancelledCaixaAttempt] = await sql<{ status: string }[]>`
      select status from payments where order_id = ${caixaOnline.id}`;
    expect(cancelledCaixaAttempt!.status).toBe('cancelled');

    // 5. settled online order rejects both POST and PATCH with PAYMENT_ONLINE
    const settledOrder = await place('pix');
    await call('POST', `/checkout/v1/orders/${settledOrder.id}/pay`, undefined, settledOrder.auth);
    const [settledRow] = await sql<{ provider_payment_id: string }[]>`
      select provider_payment_id from payments where order_id = ${settledOrder.id} limit 1`;
    const settledPid = settledRow!.provider_payment_id;
    fake.settle(settledPid, 'approved');
    expect((await hook(settledPid)).status).toBe(200);
    for (const [m, body] of [
      ['POST', { status: 'paid' }],
      ['PATCH', { method: 'cash' }],
    ] as const) {
      const r = await owner(m, `/orders/${settledOrder.id}/payment`, body);
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('PAYMENT_ONLINE');
    }
  });

  test('guards: ORDER_CLOSED, DELIVERY_QUOTE_PENDING, ORDER_ON_TAB, and INVALID_PAYMENT_METHOD', async () => {
    const o = await place('cash');
    // unknown custom method & bad method
    for (const bad of ['custom_nope00000', 'bitcoin']) {
      const r = await owner('PATCH', `/orders/${o.id}/payment`, { method: bad });
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('INVALID_PAYMENT_METHOD');
    }

    // awaiting_delivery_quote
    const quoteOrder = await place('cash');
    await sql`
      update orders set payment = payment || '{"status":"awaiting_delivery_quote"}'::jsonb
      where id = ${quoteOrder.id}`;
    for (const [m, body] of [
      ['POST', { status: 'paid' }],
      ['PATCH', { method: 'pix' }],
    ] as const) {
      const r = await owner(m, `/orders/${quoteOrder.id}/payment`, body);
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('DELIVERY_QUOTE_PENDING');
    }

    // order on tab
    const tabOrder = await place('cash');
    await sql`
      update orders set payment = payment || '{"method":"tab"}'::jsonb where id = ${tabOrder.id}`;
    for (const [m, body] of [
      ['POST', { status: 'paid' }],
      ['PATCH', { method: 'pix' }],
    ] as const) {
      const r = await owner(m, `/orders/${tabOrder.id}/payment`, body);
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('ORDER_ON_TAB');
    }

    // cancelled order
    await owner('POST', `/orders/${o.id}/transition`, { to: 'cancelled', reason: 'desistiu' });
    for (const [m, body] of [
      ['POST', { status: 'paid' }],
      ['PATCH', { method: 'pix' }],
    ] as const) {
      const r = await owner(m, `/orders/${o.id}/payment`, body);
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('ORDER_CLOSED');
    }
  });

  test('a paid caixa order switches to a custom method and back, setting then clearing the label', async () => {
    // close any caixa left open by an earlier test so this test starts clean
    const existing = await owner('GET', '/pdv/caixa');
    if (existing.body.caixa) {
      expect(
        (await owner('POST', '/pdv/caixa/close', { counted: existing.body.caixa.expected })).status,
      ).toBe(200);
    }
    // open a caixa and take a cash sale at the counter
    expect((await owner('POST', '/pdv/caixa/open', { openingCents: 0 })).status).toBe(201);
    const sale = await owner('POST', '/pdv/sales', {
      lines: [{ productId, qty: 1 }],
      mode: 'here',
      quotedTotalCents: 2500,
      payments: [{ method: 'cash', amountCents: 2500 }],
      serveNow: true,
    });
    expect([sale.status, sale.body.error]).toEqual([201, undefined]);
    const orderId = sale.body.order.id as string;

    // switch the paid caixa order to the store's custom method
    const toCustom = await owner('PATCH', `/orders/${orderId}/payment`, { method: customId });
    expect(toCustom.status).toBe(200);
    expect(toCustom.body.order.payment).toMatchObject({
      provider: 'pdv',
      method: customId,
      label: 'Moeda Local',
      status: 'paid',
    });
    expect(toCustom.body.order.payment.pdv).toEqual([
      { method: customId, cents: 2500, label: 'Moeda Local' },
    ]);
    // the pdv_payments row carries the label
    const [row] = await sql<{ method: string; label: string | null }[]>`
      select method, label from pdv_payments where order_id = ${orderId} and voided_at is null
    `;
    expect(row).toEqual({ method: customId, label: 'Moeda Local' });

    // switch back to a built-in method: the label is cleared everywhere
    const toCash = await owner('PATCH', `/orders/${orderId}/payment`, { method: 'cash' });
    expect(toCash.status).toBe(200);
    expect(toCash.body.order.payment).toMatchObject({
      provider: 'pdv',
      method: 'cash',
      status: 'paid',
    });
    expect(toCash.body.order.payment.label ?? null).toBeNull();
    expect(toCash.body.order.payment.pdv).toEqual([{ method: 'cash', cents: 2500 }]);
    const [row2] = await sql<{ method: string; label: string | null }[]>`
      select method, label from pdv_payments where order_id = ${orderId} and voided_at is null
    `;
    expect(row2).toEqual({ method: 'cash', label: null });

    // an unknown custom id is refused on a caixa order too
    const unknown = await owner('PATCH', `/orders/${orderId}/payment`, {
      method: 'custom_nope00000',
    });
    expect(unknown.status).toBe(422);
    expect(unknown.body.error.code).toBe('INVALID_PAYMENT_METHOD');

    // close the caixa to clean up
    await owner('POST', '/pdv/caixa/close', {
      counted: { cash: 2500, pix: 0, credit: 0, debit: 0, voucher: 0 },
    });
  });
});
