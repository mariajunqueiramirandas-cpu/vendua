import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { useCart } from '../src/index.ts';
import { PRODUCT, STORE, flush, mockCore, mount, type Mounted } from './harness.tsx';

// checkout_step telemetry (15-analytics): only a real, open cart is a checkout — a loading,
// empty or completed cart emits nothing, and a refetch of the same cart never re-emits the
// step the shopper is on.

let m: Mounted | null = null;
beforeEach(() => {
  delete (globalThis as { __VENDUA_EVENTS__?: unknown }).__VENDUA_EVENTS__;
});
afterEach(() => {
  m?.unmount();
  m = null;
  window.history.replaceState(null, '', '/');
});
afterAll(() => {
  delete (globalThis as { __VENDUA_EVENTS__?: unknown }).__VENDUA_EVENTS__;
});

const $ = (s: string) => document.querySelector(s);
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const steps = () =>
  (
    (globalThis as { __VENDUA_EVENTS__?: { name: string; props: Record<string, unknown> }[] })
      .__VENDUA_EVENTS__ ?? []
  )
    .filter((e) => e.name === 'checkout_step')
    .map((e) => e.props.step);

type Route = (url: URL, init?: RequestInit) => Response | null;
function core(over: Record<string, unknown | Route> = {}) {
  const c = mockCore();
  const base = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://shop.test');
    const r = over[url.pathname];
    if (r !== undefined) {
      c.calls.push({
        method: init?.method ?? 'GET',
        path: url.pathname + url.search,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      if (typeof r === 'function') {
        const res = (r as Route)(url, init);
        if (res) return res;
      } else return json(200, r);
    }
    return base(input, init);
  }) as typeof fetch;
  return c;
}

const OPEN_CART = {
  id: 'cart',
  status: 'open',
  items: [
    {
      id: 'line-1',
      productId: PRODUCT.id,
      slug: 'pudim',
      name: 'Pudim',
      qty: 1,
      unitPriceCents: 1800,
      productStatus: 'active',
      modifiers: [],
      lineTotalCents: 1800,
    },
  ],
  totals: {
    subtotalCents: 1800,
    deliveryFeeCents: 0,
    discountCents: 0,
    totalCents: 1800,
    itemCount: 1,
    minOrderCents: 0,
    remainingMinOrderCents: 0,
    belowMinOrder: false,
  },
  delivery: null,
};

const setValue = (sel: string, v: string) => {
  const el = $(sel) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const submitForm = () =>
  act(async () =>
    ($('form[data-step]') as HTMLFormElement).dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    ),
  );

describe('checkout_step telemetry', () => {
  test('an empty cart emits no checkout step', async () => {
    core(); // the harness's own cart is open but empty
    m = await mount({ path: '/checkout', session: 'tok' });
    await flush();
    expect($('form[data-step]')).toBeNull();
    expect(steps()).toEqual([]);
  });

  test('a completed cart emits no checkout step', async () => {
    core({ '/checkout/v1/cart': { cart: { ...OPEN_CART, status: 'completed' } } });
    m = await mount({ path: '/checkout', session: 'tok' });
    await flush();
    expect($('form[data-step]')).toBeNull();
    expect(steps()).toEqual([]);
  });

  test('an open cart emits once per step, and a refetch does not re-emit', async () => {
    core({
      // a fresh object per read: a refetch lands as new state with the same cart id
      '/checkout/v1/cart': () => json(200, { cart: { ...OPEN_CART } }),
      '/checkout/v1/cart/delivery': () => json(200, { cart: { ...OPEN_CART } }),
    });
    let cart!: ReturnType<typeof useCart>;
    function Grab() {
      cart = useCart();
      return null;
    }
    m = await mount({ path: '/checkout', session: 'tok', children: <Grab /> });
    await flush();
    expect(steps()).toEqual(['dados']);

    // the cart refetches (new object, same id, still open with items): no second event
    await act(async () => cart.refetch());
    await flush();
    expect(steps()).toEqual(['dados']);

    // each active step transition emits exactly once
    await act(async () => {
      setValue('#checkout-name', 'Ana');
      setValue('#checkout-phone', '(22) 99999-0001');
    });
    await submitForm();
    await flush();
    expect(steps()).toEqual(['dados', 'entrega']);

    await act(async () => {
      ($('input[name="delivery-mode"][value="pickup"]') as HTMLInputElement).click();
    });
    await submitForm();
    await flush();
    expect(steps()).toEqual(['dados', 'entrega', 'pagamento']);
  });
});
