import { afterEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { PRODUCT, STORE, flush, mockCore, mount, type Mounted } from './harness.tsx';

// Kernel 1.32 — a store's own payment methods (a city's social currency, a local voucher).

let m: Mounted | null = null;
afterEach(() => {
  m?.unmount();
  m = null;
  window.history.replaceState(null, '', '/');
});
const $ = (s: string) => document.querySelector(s);
const $$ = (s: string) => [...document.querySelectorAll(s)];
const text = (s: string) => $(s)?.textContent ?? '';
const click = (el: Element | null) => act(async () => (el as HTMLElement).click());

type Handler = (url: URL, init: RequestInit | undefined) => Response | Promise<Response> | null;
function core(extra: Handler) {
  const base = mockCore();
  const fallback = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://shop.test');
    const hit = await extra(url, init);
    if (hit) {
      base.calls.push({
        method: init?.method ?? 'GET',
        path: url.pathname + url.search,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return hit;
    }
    return fallback(input, init);
  }) as typeof fetch;
  return base;
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function setValue(sel: string, v: string) {
  const el = $(sel) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
const submitForm = () =>
  act(async () =>
    ($('form[data-step]') as HTMLFormElement).dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    ),
  );

const OWN = 'custom_mumbuca001';
const OWN_STORE = {
  ...STORE,
  paymentMethods: ['pix', 'cash', OWN],
  paymentMethodsByMode: { delivery: ['pix', 'cash', OWN], pickup: ['pix', 'cash', OWN] },
  paymentAdjustments: { [OWN]: { percentBps: -1000 } },
  customPaymentMethods: [{ id: OWN, label: 'Mumbuca', instructions: 'Pague pelo app na entrega' }],
};
const cart = (adjustment = 0) => ({
  id: 'cart',
  status: 'open',
  items: [
    {
      id: 'line',
      productId: PRODUCT.id,
      slug: 'pudim',
      name: 'Pudim',
      qty: 1,
      unitPriceCents: 4700,
      productStatus: 'active',
      modifiers: [],
      lineTotalCents: 4700,
    },
  ],
  totals: {
    subtotalCents: 4700,
    deliveryFeeCents: 0,
    discountCents: 0,
    paymentAdjustmentCents: adjustment,
    totalCents: 4700 + adjustment,
    itemCount: 1,
    minOrderCents: 0,
    remainingMinOrderCents: 0,
    belowMinOrder: false,
  },
  delivery: { mode: 'pickup' },
});
const PLACED = {
  id: '77777777-7777-4777-8777-777777777777',
  number: 9,
  state: 'placed',
  customer: { name: 'Ana', phone: '22999990001' },
  delivery: {
    mode: 'pickup',
    etaMin: null,
    etaMax: null,
    address: null,
    feeCents: 0,
    neighborhood: null,
  },
  payment: {
    method: OWN,
    label: 'Mumbuca',
    status: 'pending',
    provider: 'sandbox',
    instructions: 'Pague pelo app na entrega',
  },
  subtotalCents: 4700,
  deliveryFeeCents: 0,
  paymentAdjustmentCents: -470,
  totalCents: 4230,
  placedAt: '2026-10-01T12:00:00Z',
  timeline: [],
};

async function toPayment() {
  m = await mount({ path: '/checkout', session: 'tok' });
  await act(async () => {
    setValue('#checkout-name', 'Ana');
    setValue('#checkout-phone', '(22) 99999-0001');
  });
  await submitForm();
  await click($('input[value="pickup"]'));
  await submitForm();
  await flush();
}

describe("checkout — the store's own payment methods", () => {
  test('listed by name, with its line and rule; the order keeps the name', async () => {
    const c = core((url) => {
      if (url.pathname === '/storefront/v1/store') return json(200, OWN_STORE);
      if (url.pathname === '/checkout/v1/cart') {
        const method = url.searchParams.get('paymentMethod');
        return json(200, { cart: cart(method === OWN ? -470 : 0) });
      }
      if (url.pathname === '/checkout/v1/cart/delivery') return json(200, { cart: cart() });
      if (url.pathname === '/checkout/v1/checkout') return json(201, { order: PLACED });
      if (url.pathname === `/checkout/v1/orders/${PLACED.id}`) return json(200, { order: PLACED });
      return null;
    });
    await toPayment();

    const option = $(`input[value="${OWN}"]`)?.closest('label');
    expect(option?.textContent).toContain('Mumbuca');
    expect(option?.textContent).toContain('Pague pelo app na entrega');
    expect(option?.querySelector('[data-part="adjustment"]')?.textContent).toContain('−10%');
    expect(option?.querySelector('[data-part="option-icon"]')).not.toBeNull();
    // after the built-in ones
    const values = $$('input[type="radio"]')
      .map((i) => (i as HTMLInputElement).value)
      .filter((v) => ['pix', 'cash', OWN].includes(v));
    expect(values).toEqual(['pix', 'cash', OWN]);

    await click($(`input[value="${OWN}"]`));
    await flush();
    expect(c.calls.some((x) => x.path === `/checkout/v1/cart?paymentMethod=${OWN}`)).toBe(true);
    expect(text('[data-vendua="total"]')).toMatch(/R\$\s42,30/);
    await submitForm();
    await flush();
    expect(c.calls.find((x) => x.path === '/checkout/v1/checkout')?.body).toMatchObject({
      payment: { method: OWN },
      expectedTotalCents: 4230,
    });
    await flush();
    expect(document.body.textContent).toContain('Mumbuca');
    expect(document.body.textContent).toContain('Pague pelo app na entrega');
    expect(document.body.textContent).not.toContain(OWN);
  });

  test('one the store no longer takes is never offered', async () => {
    core((url) => {
      if (url.pathname === '/storefront/v1/store')
        return json(200, {
          ...OWN_STORE,
          paymentMethods: ['pix', 'cash'],
          paymentMethodsByMode: undefined,
        });
      if (url.pathname === '/checkout/v1/cart') return json(200, { cart: cart() });
      if (url.pathname === '/checkout/v1/cart/delivery') return json(200, { cart: cart() });
      return null;
    });
    await toPayment();
    expect($('input[value="pix"]')).not.toBeNull();
    expect($(`input[value="${OWN}"]`)).toBeNull();
  });
});
