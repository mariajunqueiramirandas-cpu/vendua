import { afterAll, describe, expect, test } from 'bun:test';
import postgres from 'postgres';
import { createApp } from '../src/app.ts';
import { parseCatalog } from '../src/modules/menu-import/ai-catalog.ts';
import { refineRosary } from '../src/modules/menu-import/rosary.ts';
import { runImages, runReads } from '../src/modules/menu-import/jobs.ts';
import { migrate } from '../src/platform/db.ts';

const ownerUrl = process.env.TEST_DATABASE_URL;
const synthetic = {
  brandColor: '#173B5F',
  logoRef: 'img-logo.png',
  sharedGroups: [
    { id: 'santos', name: 'Entremeio', min: 1, max: 1, options: [{ name: 'São José' }] },
    { id: 'fio', name: 'Cor do fio', min: 0, max: 1, options: [{ name: 'Azul' }] },
    { id: 'cruz', name: 'Crucifixo', min: 0, max: 1, options: [{ name: 'Clássico' }] },
  ],
  categories: [
    {
      name: 'Terços',
      products: [
        {
          name: 'Terço',
          shared: ['santos', 'fio', 'cruz'],
          variants: [
            {
              name: 'Terço de madeira',
              groups: [{ name: 'Cor da Ave-Maria', min: 1, max: 1, options: [{ name: 'Azul' }] }],
            },
            {
              name: 'Terço de resina',
              groups: [
                { name: 'Cor da Ave-Maria', min: 1, max: 1, options: [{ name: 'Vermelho' }] },
              ],
            },
          ],
        },
      ],
    },
  ],
};

test('structured catalog creates base variants with local colors and shared components', () => {
  const doc = parseCatalog(JSON.stringify(synthetic), {
    platform: 'pdf',
    url: 'tercos.pdf',
    ref: 'upload',
    readAt: '2026-12-03',
  });
  const [wood, resin] = doc.categories[0]!.products;
  expect(wood?.name).toBe('Terço de madeira');
  expect(resin?.name).toBe('Terço de resina');
  expect(wood?.pricePending).toBe(true);
  expect(wood?.optionGroups[0]?.options[0]?.name).toBe('Azul');
  expect(resin?.optionGroups[0]?.options[0]?.name).toBe('Vermelho');
  expect(wood?.optionGroups[1]?.sharedRef).toBe('santos');
  expect(resin?.optionGroups[1]).toEqual(wood?.optionGroups[1]);
});

test('rosary catalogs retain crucifix choices when the photos have no labels', () => {
  const input = structuredClone(synthetic);
  input.categories[0]!.products[0]!.shared = ['santos', 'fio'];
  const doc = parseCatalog(JSON.stringify(input), {
    platform: 'pdf',
    url: 'artesanal.pdf',
    ref: 'upload',
    readAt: '2026-12-03',
  });
  const refined = refineRosary(
    doc,
    [
      { text: 'ESCOLHA A COR E O ESTILO DAS CONTAS (AVE MARIA E PAI NOSSO)', photos: [] },
      {
        text: 'Entremeio e Crucifixo — Terço Infantil',
        photos: ['img-1.jpeg', 'img-2.jpeg', 'img-3.jpeg'],
      },
    ],
    '',
  );
  const choices = refined.categories[0]!.products.map((p) =>
    p.optionGroups.find((g) => g.name === 'Cartela do crucifixo'),
  );
  expect(refined.store.segment).toBe('artesanato');
  expect(choices).toHaveLength(2);
  expect(choices[0]?.options.map((o) => o.photoRef)).toEqual(['img-2.jpeg', 'img-3.jpeg']);
  expect(choices[1]?.sharedRef).toBe(choices[0]?.sharedRef);
});

describe.skipIf(!ownerUrl)('CRM demo lifecycle', () => {
  const db = postgres(ownerUrl ?? 'postgres://unused', { onnotice: () => {} });
  const sql = postgres(
    process.env.TEST_APP_DATABASE_URL ??
      ownerUrl?.replace(/\/\/[^@]+@/, '//vendua_app:vendua_app@') ??
      'postgres://unused',
    { onnotice: () => {} },
  );
  const slug = `demo-${crypto.randomUUID().slice(0, 8)}`;
  const codes = new Map<string, string>();
  const phone = `3199${String(Date.now()).slice(-7)}`;
  const app = createApp({
    sql,
    storeDomain: 'vendua.test',
    sessionSecret: 's',
    controlSecret: 'ctl',
    notify: { whatsapp: async () => undefined, email: async () => undefined },
    otpSender: async (to, text) => {
      codes.set(to, /\d{6}/.exec(text)![0]);
    },
  });
  const call = (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.request(`http://${slug}.vendua.test${path}`, {
      method,
      headers: {
        host: `${slug}.vendua.test`,
        'content-type': 'application/json',
        'x-vendua-admin': '1',
        'idempotency-key': crypto.randomUUID(),
        ...headers,
      },
      ...(body === undefined
        ? {}
        : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
  const staff = (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => call(method, '/control/v1' + path, body, { 'x-vendua-control': 'ctl', ...headers });
  afterAll(async () => {
    await db`delete from tenants where slug = ${slug}`;
    await Promise.all([sql.end(), db.end()]);
  });
  test('provision, upload, apply, open demo once, hand off and revoke access', async () => {
    await migrate(db, new URL('../db/migrations', import.meta.url).pathname);
    const [plan] = await db<{ id: string }[]>`select id from plans order by sort limit 1`;
    const create = await staff('POST', '/fleet/provisionings', {
      slug,
      storeName: 'Flor de teste',
      planId: plan!.id,
      demo: true,
    });
    expect(create.status, await create.clone().text()).toBe(201);
    const { provisioning } = (await create.json()) as {
      provisioning: { id: string; tenantId: string };
    };
    const id: string = provisioning.id;
    const surfaces = (await (await call('GET', '/storefront/v1/surfaces')).json()) as {
      store: { status: string };
      notices: { kind: string; severity: string }[];
    };
    expect(surfaces.store.status).toBe('paused');
    expect(surfaces.notices).toContainEqual(
      expect.objectContaining({ kind: 'store_demo', severity: 'info' }),
    );
    expect(surfaces.notices.some((notice) => notice.severity === 'blocking')).toBe(false);
    const upload = await staff('POST', `/stores/${slug}/imports`, '%PDF-test-fixture', {
      'content-type': 'application/pdf',
    });
    expect(upload.status, await upload.clone().text()).toBe(202);
    const { id: importId } = (await upload.json()) as { id: string };
    await runReads({
      sql,
      catalog: {
        pdf: async (bytes, source) => {
          expect(bytes.toString()).toBe('%PDF-test-fixture');
          const parsed = parseCatalog(JSON.stringify(synthetic), source);
          return {
            ...parsed,
            store: { ...parsed.store, segment: 'artesanato' },
            embeddedAssets: {
              'img-logo.png':
                'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            },
          };
        },
        text: async () => {
          throw new Error('expected PDF');
        },
      },
    });
    const preview = await staff('GET', `/imports/${importId}`);
    expect(((await preview.json()) as { counts: { products: number } }).counts.products).toBe(2);
    const applied = await staff('POST', `/imports/${importId}/apply`, {
      mode: 'add',
      sections: ['profile'],
    });
    expect(applied.status, await applied.clone().text()).toBe(200);
    await runImages({ sql });
    const [branding] = await db<{ logo_url: string | null }[]>`
      select logo_url from store_settings where tenant_id = ${provisioning.tenantId}
    `;
    expect(branding?.logo_url).toContain('/v1/media/');
    const designed = (await (await call('GET', '/storefront/v1/surfaces?design=1')).json()) as {
      tokens: { color: { accent: string } } | null;
    };
    expect(designed.tokens?.color.accent).toBeDefined();
    const modifiers = await db<{ name: string; stock_key: string }[]>`
      select m.name, m.stock_key from modifiers m where m.tenant_id = ${provisioning.tenantId} and m.name = 'Azul'
    `;
    expect(new Set(modifiers.map((m) => m.stock_key)).size).toBe(2);

    const token = async () => {
      const login = await staff('POST', `/fleet/provisionings/${id}/demo-login`);
      expect(login.status).toBe(200);
      return new URLSearchParams(
        new URL(((await login.json()) as { url: string }).url).hash.slice(1),
      ).get('demo');
    };
    const link = await token();
    const demo = await call('POST', '/admin/v1/auth/demo', { token: link });
    expect(demo.status, await demo.clone().text()).toBe(200);
    const demoCookie = demo.headers.get('set-cookie')!.split(';')[0]!;
    const expired = await call('POST', '/admin/v1/auth/demo', { token: link });
    expect(expired.status).toBe(401);
    expect((await call('GET', '/admin/v1/session', undefined, { cookie: demoCookie })).status).toBe(
      200,
    );

    const pending = await token();
    const transfer = await staff('POST', `/fleet/provisionings/${id}/transfer`, {
      ownerName: 'Dona',
      ownerPhone: phone,
    });
    expect(transfer.status, await transfer.clone().text()).toBe(200);
    expect((await call('GET', '/admin/v1/session', undefined, { cookie: demoCookie })).status).toBe(
      401,
    );
    expect((await call('POST', '/admin/v1/auth/demo', { token: pending })).status).toBe(401);
    const transferred = (await (await call('GET', '/storefront/v1/store')).json()) as {
      segment?: string;
      demoMode?: boolean;
    };
    expect(transferred.segment).toBe('artesanato');
    expect(transferred.demoMode).toBeUndefined();

    await call('POST', '/admin/v1/auth/otp/start', { phone });
    const signedIn = await call('POST', '/admin/v1/auth/otp/verify', {
      phone,
      code: codes.get(phone),
    });
    expect(((await signedIn.clone().json()) as { signedIn: boolean }).signedIn).toBe(true);
    const cookie = signedIn.headers.get('set-cookie')!.split(';')[0]!;
    const products = await db<{ id: string }[]>`
      select id from products where tenant_id = ${provisioning.tenantId} order by sort
    `;
    const first = await call('GET', `/admin/v1/products/${products[0]!.id}`, undefined, { cookie });
    type Group = { name: string; options: { id: string; priceDeltaCents: number }[] };
    const groups = ((await first.json()) as { product: { groups: Group[] } }).product.groups;
    const option = groups.find((g) => g.name === 'Entremeio')!.options[0]!;
    option.priceDeltaCents = 125;
    const edit = await call(
      'PUT',
      `/admin/v1/products/${products[0]!.id}/options`,
      { groups },
      { cookie },
    );
    expect(edit.status, await edit.clone().text()).toBe(200);
    const second = await call('GET', `/admin/v1/products/${products[1]!.id}`, undefined, {
      cookie,
    });
    const shared = ((await second.json()) as { product: { groups: Group[] } }).product.groups.find(
      (g) => g.name === 'Entremeio',
    )!;
    expect(shared.options[0]!.priceDeltaCents).toBe(125);
    expect(shared.options[0]!.id).not.toBe(option.id);

    const productId = products[0]!.id;
    const [row] = await db<{ slug: string }[]>`select slug from products where id = ${productId}`;
    const productSlug = row!.slug;
    const noPrice = await call('GET', `/storefront/v1/products/${productSlug}/quote`);
    expect(noPrice.status).toBe(409);
    const customization = Object.fromEntries(groups.map((g) => [g.name, g.options[0]!.id]));
    const color = customization['Cor da Ave-Maria']!;
    const center = customization.Entremeio!;
    const cross = customization.Crucifixo!;
    const field = crypto.randomUUID();
    const priceConfig = await call(
      'PATCH',
      `/admin/v1/products/${productId}`,
      {
        priceCents: 2100,
        customization: {
          textFields: [
            {
              id: field,
              label: 'Nome na peça',
              maxLength: 25,
              required: true,
              centsPerLetter: 100,
            },
          ],
          conditions: [{ optionId: cross, requiresId: color }],
          prices: [{ a: color, b: cross, deltaCents: 250 }],
        },
      },
      { cookie },
    );
    expect(priceConfig.status, await priceConfig.clone().text()).toBe(200);
    const quote = (modifiers: string, custom = '') =>
      call(
        'GET',
        `/storefront/v1/products/${productSlug}/quote?qty=2&modifiers=${modifiers}&custom=${custom}`,
      );
    expect((await quote(`${color},${center},${cross}`)).status).toBe(422);
    expect((await quote(`${center},${cross}`, `${field}:8:7`)).status).toBe(422);
    const valid = await quote(`${color},${center},${cross}`, `${field}:8:7`);
    expect(valid.status, await valid.clone().text()).toBe(200);
    expect(await valid.json()).toMatchObject({ unitPriceCents: 3175, lineTotalCents: 6350 });
  });
});
