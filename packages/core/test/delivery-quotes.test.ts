import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import postgres from 'postgres';
import { createApp } from '../src/app.ts';
import { orderTrackToken } from '../src/modules/orders.ts';
import type { CheckoutInput } from '../src/modules/checkout.ts';
import { upsertConnection } from '../src/modules/payments/connections.ts';
import { FakeProvider } from '../src/modules/payments/fake.ts';
import { withTenant } from '../src/platform/db.ts';
import { configureOrderLinks } from '../src/store-whatsapp/messages.ts';

describe.skipIf(!process.env.TEST_DATABASE_URL)('delivery quotes (db)', () => {
  const sql = postgres(process.env.TEST_DATABASE_URL!, { onnotice: () => {} });
  const appSql = process.env.TEST_APP_DATABASE_URL
    ? postgres(process.env.TEST_APP_DATABASE_URL, { onnotice: () => {} })
    : sql;
  const nonce = crypto.randomUUID().slice(0, 8);
  const slug = `quote-${nonce}`;
  const host = `${slug}.localhost`;
  const secret = `test-${nonce}`;
  const fake = new FakeProvider();
  const phone = `229${String(Date.now()).slice(-8)}`;
  let code = '';
  let tenantId = '';
  let standard = '';
  let pickupOnly = '';
  let quotedProduct = '';
  let cookie = '';
  const app = createApp({
    sql: appSql,
    sessionSecret: secret,
    storeDomain: 'vendua.test',
    paymentProvider: fake,
    otpSender: async (_phone, text) => {
      code = /\d{6}/.exec(text)![0];
    },
  });

  async function request(
    path: string,
    body?: unknown,
    token?: string,
    method = body === undefined ? 'GET' : 'POST',
  ) {
    const admin = path.startsWith('/admin/');
    const requestHost = admin ? 'core.localhost' : host;
    const res = await app.request(`http://${requestHost}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        host: requestHost,
        'idempotency-key': crypto.randomUUID(),
        ...(admin ? { 'x-vendua-admin': '1', cookie } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as any, headers: res.headers };
  }

  async function cart(...productIds: string[]) {
    const session = await request('/checkout/v1/session', {});
    expect(session.status).toBe(201);
    const token: string = session.body.sessionToken;
    for (const productId of productIds)
      expect((await request('/checkout/v1/cart/items', { productId, qty: 1 }, token)).status).toBe(
        200,
      );
    return token;
  }

  const delivery = {
    mode: 'delivery' as const,
    street: 'Rua das Flores',
    number: '12',
    neighborhood: 'Jardim',
  };
  const checkout = (token: string, handoff: CheckoutInput['delivery'] = delivery, method = 'pix') =>
    request(
      '/checkout/v1/checkout',
      {
        customer: { name: 'Ana Silva', phone: '22988887777' },
        delivery: handoff,
        payment: { method },
      },
      token,
    );

  beforeAll(async () => {
    const [tenant] = await sql<
      { id: string }[]
    >`insert into tenants (slug, name) values (${slug}, 'Doces Cotação') returning id`;
    tenantId = tenant!.id;
    await sql`insert into domains (host, tenant_id) values (${host}, ${tenantId})`;
    await sql`
      insert into store_settings (tenant_id, hours, delivery_enabled, payment_methods,
                                  pix_key, pix_key_type, pix_beneficiary, pix_city)
      values (${tenantId}, '{"timezone":"America/Sao_Paulo","windows":[{"days":[0,1,2,3,4,5,6],"open":"00:00","close":"00:00"}]}'::jsonb, false, '["pix", "card_online"]'::jsonb,
              'loja@example.com', 'email', 'Doces Cotacao', 'Saquarema')
    `;
    const [category] = await sql<{ id: string }[]>`
      insert into categories (tenant_id, slug, name) values (${tenantId}, 'doces', 'Doces') returning id
    `;
    await sql`insert into merchant_users (tenant_id, name, phone, role) values (${tenantId}, 'Maria', ${phone}, 'owner')`;
    await sql`insert into store_whatsapp (tenant_id, wanted, state) values (${tenantId}, true, 'open')`;
    configureOrderLinks({
      storeDomain: 'vendua.test',
      token: (t, id, at) => orderTrackToken(secret, t, id, at),
    });
    expect((await request('/admin/v1/auth/otp/start', { phone })).status).toBe(200);
    const session = await request('/admin/v1/auth/otp/verify', { phone, code });
    expect(session.status).toBe(200);
    cookie = /vendua_admin=[^;]+/.exec(session.headers.get('set-cookie') ?? '')![0];
    const create = async (name: string) => {
      const res = await request('/admin/v1/products', {
        name,
        categoryId: category!.id,
        priceCents: 2000,
      });
      expect(res.status).toBe(201);
      expect(res.body.product.deliveryPolicy).toBe('store_default');
      return res.body.product.id as string;
    };
    [standard, pickupOnly, quotedProduct] = [
      await create('Bolo'),
      await create('Torta'),
      await create('Doces'),
    ];
    for (const [id, deliveryPolicy] of [
      [pickupOnly, 'pickup_only'],
      [quotedProduct, 'pickup_or_quote'],
    ]) {
      const res = await request(`/admin/v1/products/${id}`, { deliveryPolicy }, undefined, 'PATCH');
      expect(res.status).toBe(200);
      expect(res.body.product.deliveryPolicy).toBe(deliveryPolicy);
    }
  });

  afterAll(async () => {
    configureOrderLinks(null);
    if (tenantId) await sql`delete from tenants where id = ${tenantId}`;
    if (appSql !== sql) await appSql.end();
    await sql.end();
  });

  test('the most restrictive product controls delivery, and pickup still works', async () => {
    const token = await cart(standard, quotedProduct, pickupOnly);
    const preview = await request('/checkout/v1/cart', undefined, token);
    expect(preview.body.cart.deliveryPolicy).toBe('pickup_only');
    expect((await checkout(token, { ...delivery, quote: true })).body.error.code).toBe(
      'PICKUP_ONLY',
    );
    const pickup = await checkout(token, { mode: 'pickup' });
    expect(pickup.status).toBe(201);
    expect(pickup.body.order.delivery.mode).toBe('pickup');
    expect(pickup.body.order.payment.pix.copyPaste).toContain('540560.00');
  });

  test('one quote releases the exact Pix amount and notifies the shopper with the fee', async () => {
    const token = await cart(standard, quotedProduct);
    const addressQuote = await request('/checkout/v1/quote', { neighborhood: 'Jardim' }, token);
    expect(addressQuote.body).toEqual({ eligible: false, reason: 'DELIVERY_QUOTE_REQUIRED' });
    expect((await checkout(token)).body.error.code).toBe('DELIVERY_QUOTE_REQUIRED');
    await sql`insert into coupons (tenant_id, code, kind, max_discount_cents) values (${tenantId}, 'FRETE', 'free_delivery', 225)`;
    expect((await request('/checkout/v1/cart/coupon', { code: 'FRETE' }, token)).status).toBe(200);
    const placed = await checkout(token, { ...delivery, quote: true });
    expect(placed.status).toBe(201);
    const { id, version } = placed.body.order;
    const path = `/checkout/v1/orders/${id}`;
    expect(placed.body.order.delivery.quoteStatus).toBe('pending');
    expect(placed.body.order.payment.pix).toBeUndefined();
    expect((await request(`${path}/pay`, {}, token)).body.error.code).toBe(
      'DELIVERY_QUOTE_PENDING',
    );
    expect(
      (await request(`/admin/v1/orders/${id}/payment`, { status: 'paid' })).body.error.code,
    ).toBe('DELIVERY_QUOTE_PENDING');
    const accept = () => request(`/admin/v1/orders/${id}/transition`, { to: 'confirmed' });
    expect((await accept()).body.error.code).toBe('DELIVERY_QUOTE_PENDING');

    // The new WhatsApp link stays usable when the store quotes an older request.
    await sql`update orders set placed_at = now() - interval '31 days' where id = ${id}`;
    const quote = () => request(`/admin/v1/orders/${id}/delivery-quote`, { feeCents: 725 });
    const attempts = await Promise.all([quote(), quote()]);
    expect(attempts.map((p) => p.status).sort()).toEqual([200, 409]);
    expect((await accept()).body.error.code).toBe('DELIVERY_QUOTE_UNPAID');
    const read = await request(`${path}?since=${version}&wait=1`, undefined, token);
    expect(read.body.changed).toBe(true);
    expect(read.body.order).toMatchObject({
      totalCents: 4500,
      deliveryFeeCents: 725,
      discountCents: 225,
      payment: { status: 'pending' },
    });
    expect(read.body.order.payment.pix.copyPaste).toContain('540545.00');
    const [message] = await sql<{ body: string }[]>`
      select body from store_wa_messages where order_id = ${id} and event = 'delivery_quote'
    `;
    expect(message?.body).toMatch(/R\$\s7,25/);
    const tracked = /\?t=(vot\.[\w.-]+)/.exec(message?.body ?? '')![1];
    const status = (await request(path, undefined, tracked)).body.order;
    expect(status).toMatchObject({
      statusOnly: true,
      delivery: { quoteStatus: 'quoted', feeCents: 725 },
      totalCents: 4500,
    });
    expect(status.customer).toBeUndefined();
    expect(status.delivery.address).toBeUndefined();

    expect((await request(`/admin/v1/orders/${id}/payment`, { status: 'paid' })).status).toBe(200);
    expect((await accept()).status).toBe(200);
  });

  test('the signed link pays the quoted card amount from a different device', async () => {
    await withTenant(sql, tenantId, (tx) =>
      upsertConnection(tx, tenantId, 'fake', fake.tokens('424242'), secret, null),
    );
    const token = await cart(quotedProduct);
    const placed = await checkout(token, { ...delivery, quote: true }, 'card_online');
    expect(placed.status).toBe(201);
    const { id, placedAt } = placed.body.order;
    const path = `/checkout/v1/orders/${id}`;
    const tracked = orderTrackToken(secret, tenantId, id, placedAt);
    expect((await request(`${path}/card`, {}, tracked)).status).toBe(401);
    expect((await request(`/admin/v1/orders/${id}/delivery-quote`, { feeCents: 500 })).status).toBe(
      200,
    );
    const form = await request(`${path}/pay`, { card: 'form', cardInstallments: true }, tracked);
    expect(form.body.next).toMatchObject({ kind: 'card', amountCents: 2500, maxInstallments: 1 });
    expect(form.body.order.customer).toBeUndefined();
    const paid = await request(
      `${path}/card`,
      {
        token: `fake-card-approved.${nonce}`,
        paymentMethodId: 'visa',
        issuerId: null,
        installments: 1,
        payer: {
          email: 'ana@example.com',
          identification: { type: 'CPF', number: '123.456.789-09' },
        },
      },
      tracked,
    );
    expect(paid.status).toBe(200);
    expect(paid.body.order).toMatchObject({ statusOnly: true, payment: { status: 'paid' } });
    const [charge] = await sql<{ amount_cents: number; status: string }[]>`
      select amount_cents, status from payments where order_id = ${id}
    `;
    expect(charge).toEqual({ amount_cents: 2500, status: 'approved' });
  });
});
