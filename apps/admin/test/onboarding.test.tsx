/// <reference types="bun" />
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_TOKENS, readableAccent } from '@vendua/templates';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from 'bun:test';
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import {
  lineOf,
  methodWords,
  statusOf,
  BLANK,
  type StoreLook,
} from '../src/features/onboarding/draft.ts';
import { startersOf } from '../src/features/onboarding/Cardapio.tsx';
import {
  CHAPTERS,
  resumeAt,
  SCREENS,
  screenOf,
  screensFor,
} from '../src/features/onboarding/flow.ts';
import { build, detect, shift } from '../src/features/onboarding/Horarios.tsx';
import Onboarding from '../src/features/onboarding/Onboarding.tsx';
import {
  forgetIfReset,
  hasLeft,
  markLeft,
  readStep,
  saveStep,
} from '../src/features/onboarding/progress.ts';
import { GENERIC, segmentOf, SEGMENTS } from '../src/features/onboarding/segments.ts';
import { SetupCard } from '../src/features/setup/SetupCard.tsx';
import { afterYou, stepFor } from '../src/features/signup/flow.ts';
import { momentsOf } from '../src/features/signup/PayStep.tsx';
import {
  afterCreate,
  awaitingCardReturn,
  clearDraft,
  dropStaleDraft,
  EMPTY,
  loadDraft,
  loadToken,
  MAX_AGE,
  saveDraft,
  saveToken,
  trialOf,
  type Draft as SignupDraft,
} from '../src/features/signup/progress.ts';
import { typedSlug } from '../src/features/signup/StoreStep.tsx';
import {
  api,
  ApiError,
  type Category,
  type ChecklistItem,
  type Onboarding as OnboardingData,
  type Payments,
  type Plan,
  type Role,
  type Session,
  type StoreView,
} from '../src/lib/api.ts';
import { SessionCtx } from '../src/lib/session.ts';
import { platform } from '../src/platform/index.ts';
import { MoneyField } from '../src/ui/fields.tsx';
import { clearToasts } from '../src/ui/Toast.tsx';

// Vite's base path (app/paths.ts reads it as it loads), so what needs it loads after
process.env.BASE_URL ??= '/admin/';
const { default: Signup } = await import('../src/features/signup/Signup.tsx');

const OWNER = screensFor(true);
const MANAGER = screensFor(false);

// ── the map ─────────────────────────────────────────────────────────────────

describe('flow', () => {
  test('five screens in four parts for an owner, four without the money for a manager', () => {
    expect(OWNER).toEqual(['cara', 'horarios', 'entrega', 'pagamento', 'cardapio', 'pronto']);
    expect(MANAGER).toEqual(['cara', 'horarios', 'entrega', 'cardapio', 'pronto']);
    expect(CHAPTERS.map((c) => c.id)).toEqual(['cara', 'atendimento', 'pagamento', 'cardapio']);
    for (const s of SCREENS) expect(CHAPTERS.some((c) => c.id === s.chapter)).toBe(true);
  });

  test('every step name Core accepts', () => {
    for (const s of [...OWNER, 'importar']) expect(s).toMatch(/^[a-z_]{2,24}$/);
  });

  test.each([
    ['oi', 'cara'],
    ['tipo', 'cara'],
    ['importar', 'cara'],
    ['nome', 'cara'],
    ['logo', 'cara'],
    ['cores', 'cara'],
    ['frase', 'cara'],
    ['whatsapp', 'horarios'],
    ['horarios', 'horarios'],
    ['atendimento', 'horarios'],
    ['endereco', 'entrega'],
    ['como', 'entrega'],
    ['retirada', 'entrega'],
    ['entrega', 'entrega'],
    ['formas', 'pagamento'],
    ['pix', 'pagamento'],
    ['mercadopago', 'pagamento'],
    ['produtos', 'cardapio'],
    ['cardapio', 'cardapio'],
    ['pronto', 'pronto'],
  ] as const)('?passo=%s opens %s', (from, to) => {
    expect(screenOf(from, OWNER)).toBe(to);
  });

  test('a manager is never sent to the payments screen', () => {
    for (const v of ['pagamento', 'pix', 'formas', 'mercadopago'])
      expect(screenOf(v, MANAGER)).toBe('pronto');
    // where the owner stopped isn't the end of a manager's setup
    expect(resumeAt('pagamento', MANAGER)).toBe('cardapio');
    expect(resumeAt('pagamento', OWNER)).toBe('pagamento');
    expect(resumeAt('pronto', MANAGER)).toBe('pronto');
  });

  test('anything else names no screen', () => {
    for (const v of [null, undefined, 3, '', 'nada', 'constructor', '__proto__'])
      expect(screenOf(v, OWNER)).toBeNull();
  });
});

// ── what the preview says ───────────────────────────────────────────────────

describe('the live store', () => {
  const look = (d: Partial<StoreLook['draft']>, more: Partial<StoreLook> = {}): StoreLook => ({
    draft: { ...BLANK, ...d },
    products: [],
    timeZone: 'America/Sao_Paulo',
    specialDays: [],
    url: 'pudim.vendua.com.br',
    examples: [],
    ...more,
  });

  test('the strip follows the open question and falls back to the address', () => {
    expect(lineOf(look({}), null)).toBe('pudim.vendua.com.br');
    expect(lineOf(look({ tagline: 'Feito com carinho' }), 'logo')).toBe('Feito com carinho');
    expect(lineOf(look({ tagline: 'Feito com carinho' }), 'how')).toBe('Feito com carinho');
    expect(lineOf(look({ pickup: true, delivery: true, prep: 30 }), 'how')).toBe(
      'Retirada e entrega, pronto em 30 min',
    );
    expect(lineOf(look({ methods: ['cash', 'pix'] }), 'pay')).toBe('Pix e dinheiro');
    expect(
      lineOf(look({ adding: { name: 'Pudim', priceCents: null, imageUrl: null } }), 'products'),
    ).toBe('Pudim');
  });

  test('hours read on the store’s clock', () => {
    expect(statusOf(BLANK.week, 'America/Sao_Paulo', [])).toBeNull();
    const always = build([0, 1, 2, 3, 4, 5, 6], '00:00', '23:59');
    expect(statusOf(always, 'America/Sao_Paulo', [])?.label).toMatch(/Aberto agora|Hoje/);
  });

  test('only the methods with a name of ours are listed', () => {
    expect(methodWords(['custom_abc', 'meal_voucher', 'pix'])).toEqual(['Pix', 'vale']);
  });

  test('a saved week is recognised as the preset it is', () => {
    expect(detect(build([1, 2, 3, 4, 5, 6], '10:00', '19:00'))).toEqual({
      preset: 'sab',
      open: '10:00',
      close: '19:00',
    });
    expect(detect(build([2, 4], '10:00', '19:00'))).toBeNull();
    expect(detect(BLANK.week)).toBeNull();
  });

  test('the time dial goes around midnight', () => {
    expect(shift('23:30', 30)).toBe('00:00');
    expect(shift('00:00', -30)).toBe('23:30');
    expect(shift('06:45', 30)).toBe('07:15');
  });

  test('starters skip what the menu already has, whatever the accents', () => {
    const acai = segmentOf('acai')!;
    expect(startersOf(acai, ['acai 300  ML'])).toEqual(['Açaí 500 ml', 'Milk-shake']);
    expect(startersOf(GENERIC, [])).toEqual([]);
    for (const s of SEGMENTS) expect(s.examples).toHaveLength(3);
  });
});

// ── memory on this device ───────────────────────────────────────────────────

describe('signup memory', () => {
  const draft: SignupDraft = { ...EMPTY, step: 'voce', storeName: 'Doces', document: '1' };
  const aged = (ms: number, d: object = draft) =>
    localStorage.setItem('vendua-signup', JSON.stringify({ ...d, at: Date.now() - ms }));

  test('a draft survives a reload, for half an hour', () => {
    saveDraft(draft);
    expect(loadDraft()).toEqual(draft);
    aged(MAX_AGE - 5000);
    expect(loadDraft().storeName).toBe('Doces');
    aged(MAX_AGE + 1);
    expect(loadDraft()).toBe(EMPTY);
    expect(localStorage.getItem('vendua-signup')).toBeNull();
  });

  test('a stale draft is dropped at boot, a fresh one stays', () => {
    aged(MAX_AGE + 1);
    dropStaleDraft();
    expect(localStorage.getItem('vendua-signup')).toBeNull();
    saveDraft(draft);
    dropStaleDraft();
    expect(loadDraft().step).toBe('voce');
  });

  test('steps of the longer signup land on the ones that replaced them', () => {
    for (const [from, to] of [
      ['plano', 'loja'],
      ['tipo', 'loja'],
      ['whatsapp', 'voce'],
    ] as const) {
      aged(0, { ...draft, step: from });
      expect(loadDraft().step).toBe(to);
    }
  });

  test('the CPF goes once the store exists, and a card trip is waited for', () => {
    const created = {
      store: { id: 's', slug: 'doces', name: 'Doces', role: 'owner' as const },
      next: { kind: 'card' as const, url: 'https://mp.test' },
    };
    saveDraft({ ...draft, step: 'cartao', created });
    expect(loadDraft().document).toBe('');
    expect(awaitingCardReturn()).toBe(true);
    saveDraft({ ...draft, step: 'pronto', created });
    expect(awaitingCardReturn()).toBe(false);
  });

  test('the token belongs to one phone, and clears with the draft', () => {
    const v = { token: 't', phone: '22999990000', existingStores: [] };
    saveToken(v);
    expect(loadToken('22999990000')).toEqual(v);
    expect(loadToken('22999990001')).toBeNull();
    clearDraft();
    expect(loadToken('22999990000')).toBeNull();
  });

  test('where a created store goes next', () => {
    expect(afterCreate({ kind: 'card', url: 'x' })).toBe('cartao');
    expect(afterCreate({ kind: 'pix', invoiceId: 'i' })).toBe('pix');
    expect(afterCreate({ kind: 'manual', invoiceId: 'i' })).toBe('pronto');
    expect(trialOf({ kind: 'trial', endsAt: '2027-01-16T00:00:00Z' })).toBe('2027-01-16T00:00:00Z');
    expect(trialOf(undefined)).toBeNull();
  });

  test('a confirmed WhatsApp isn’t asked for a second code', () => {
    const v = { token: 't', phone: '22999990000', existingStores: [] };
    expect(afterYou(null, '22999990000')).toBe('codigo');
    expect(afterYou(v, '22999990001')).toBe('codigo');
    expect(afterYou(v, '22999990000')).toBe('pagamento');
    expect(
      afterYou(
        { ...v, existingStores: [{ id: 's', slug: 's', name: 'S', role: 'owner' }] },
        '22999990000',
      ),
    ).toBe('existente');
  });

  test('a refusal goes back to the screen that can fix it', () => {
    expect(stepFor(new ApiError(409, 'SLUG_TAKEN', ''))?.step).toBe('loja');
    expect(stepFor(new ApiError(401, 'SIGNUP_EXPIRED', ''))?.step).toBe('voce');
    expect(stepFor(new ApiError(422, 'PLAN_UNAVAILABLE', ''))?.step).toBe('pagamento');
    expect(stepFor(new Error('x'))).toBeNull();
  });

  test('the trial’s reminder only when there is time for one', () => {
    const now = Date.parse('2027-01-02T12:00:00Z');
    const day = 86_400_000;
    expect(momentsOf(14, now)).toEqual({ nudge: now + 11 * day, end: now + 14 * day });
    expect(momentsOf(3, now).nudge).toBeNull();
  });

  test('an address takes only what it can hold', () => {
    expect(typedSlug('Doces da Maria!')).toBe('doces-da-maria');
  });
});

describe('setup memory', () => {
  test('the place and the leaving are per store, and a staff reset forgets both once', () => {
    saveStep('a', 'entrega');
    markLeft('a');
    saveStep('b', 'cara');
    expect(readStep('a')).toBe('entrega');
    expect(hasLeft('a')).toBe(true);
    forgetIfReset('a', null);
    expect(readStep('a')).toBe('entrega');
    forgetIfReset('a', '2027-01-01');
    expect(readStep('a')).toBeNull();
    expect(hasLeft('a')).toBe(false);
    expect(readStep('b')).toBe('cara');
    // the same reset, seen again, doesn't undo what came after it
    saveStep('a', 'cardapio');
    forgetIfReset('a', '2027-01-01');
    expect(readStep('a')).toBe('cardapio');
  });
});

// ── the screens ─────────────────────────────────────────────────────────────

let root: Root | undefined;
let box: HTMLDivElement;
let at = '';
const spies: { mockRestore: () => void }[] = [];
const on = <K extends keyof typeof api>(key: K, impl: (...a: never[]) => unknown) => {
  const s = spyOn(api, key as never).mockImplementation(impl as never);
  spies.push(s);
  return s;
};
const onSignup = (key: keyof typeof api.signup, impl: (...a: never[]) => unknown) => {
  const s = spyOn(api.signup, key as never).mockImplementation(impl as never);
  spies.push(s);
  return s;
};

// a query settles on a timer of its own, which may fire between two `act`s
beforeAll(() => notifyManager.setNotifyFunction((fn) => void act(() => fn())));
afterAll(() => notifyManager.setNotifyFunction((fn) => fn()));
// React only prints these: here they fail the test they happen in
const unwrapped: string[] = [];
const print = console.error;

beforeEach(() => {
  console.error = (...a: unknown[]) => {
    if (String(a[0]).includes('not wrapped in act')) unwrapped.push(String(a[1]));
    print(...a);
  };
  localStorage.clear();
  sessionStorage.clear();
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  // Mercado Pago's script stays out of the tests, and the page views go nowhere
  spies.push(spyOn(document.head, 'appendChild').mockImplementation(((n: Node) => n) as never));
  Object.defineProperty(navigator, 'sendBeacon', { value: () => true, configurable: true });
});
afterEach(() => {
  act(() => clearToasts());
  act(() => root?.unmount());
  root = undefined;
  box?.remove();
  for (const s of spies.splice(0)) s.mockRestore();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  console.error = print;
  expect(unwrapped.splice(0)).toEqual([]);
});

const wait = (ms = 0) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
/** until the screen says so (queries and mutations settle on their own time) */
async function until(ok: () => boolean) {
  for (let i = 0; i < 100 && !ok(); i++) await wait(10);
  expect(ok()).toBe(true);
}
const h1 = () => box.querySelector('h1')?.textContent ?? '';
const titled = (t: string) => until(() => h1().includes(t));
const named = (el: Element) =>
  `${el.getAttribute('aria-label') ?? ''} ${el.textContent ?? ''}`.replace(/\s+/g, ' ').trim();
const button = (text: string) => {
  const hit = [...document.querySelectorAll('button')].find((b) => named(b).includes(text));
  if (!hit) throw new Error(`no button "${text}"`);
  return hit;
};
const click = (text: string) => act(async () => button(text).click());
const submit = () =>
  act(async () =>
    box
      .querySelector('main form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
const field = (id: string) => document.getElementById(id) as HTMLTextAreaElement;
async function type(id: string, value: string) {
  await act(async () => {
    const el = field(id);
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!;
    el.focus();
    set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const blur = (id: string) => act(async () => field(id).blur());
const enter = (id: string) =>
  act(async () => {
    field(id).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
  });
/** the map of steps beside the question */
const jump = (label: string) =>
  act(async () =>
    [...box.querySelectorAll<HTMLElement>('nav[aria-label="passos"] button')]
      .find((b) => b.textContent?.includes(label))!
      .click(),
  );
const strip = () => button('Ver a loja ao vivo');
const close = () => {
  act(() => root!.unmount());
  box.remove();
};

function Where() {
  const l = useLocation();
  at = l.pathname + l.search;
  return null;
}

const CHECKLIST: ChecklistItem[] = [
  { id: 'profile', label: 'Logo e WhatsApp da loja', done: false, href: '/loja/perfil' },
  { id: 'hours', label: 'Horário de funcionamento', done: false, href: '/loja/horarios' },
  { id: 'delivery', label: 'Entrega ou retirada', done: false, href: '/loja/entrega' },
  { id: 'pix', label: 'Chave Pix para receber', done: false, href: '/loja/pagamentos' },
  { id: 'menu', label: '3 produtos com foto', done: false, href: '/cardapio' },
  { id: 'first_order', label: 'Primeiro pedido', done: false, href: '/marketing/divulgar' },
];

const storeView = (patch: Partial<StoreView['profile']> = {}): StoreView =>
  ({
    url: 'https://pudim.vendua.com.br',
    profile: {
      name: 'Quero Pudim',
      tagline: null,
      description: null,
      whatsapp: null,
      instagram: null,
      email: null,
      city: null,
      address: null,
      cep: null,
      logoUrl: null,
      ...patch,
    },
    status: { status: 'open', billingHold: false },
    hours: { timezone: 'America/Sao_Paulo', windows: [] },
    specialDays: [],
    operations: {
      prepTimeMinutes: 0,
      minOrderCents: 0,
      pickupEnabled: false,
      deliveryEnabled: false,
      pickupAddress: null,
    },
    location: null,
    distancePricing: { enabled: false, baseFeeCents: 0, feePerKmCents: 0, maxKm: 0 },
    zones: [],
  }) as unknown as StoreView;

const PAY = {
  methods: ['pix', 'cash'],
  pix: null,
  mercadoPago: { available: false, status: 'disconnected' },
} as unknown as Payments;

const onboarding = (patch: Partial<OnboardingData> = {}): OnboardingData => ({
  segment: 'doces',
  from: 'signup',
  step: null,
  skipped: [],
  finishedAt: null,
  dismissedAt: null,
  resetAt: null,
  checklist: CHECKLIST,
  ...patch,
});

const session = (role: Role): Session =>
  ({
    user: {
      id: 'u',
      name: 'Maria Souza',
      phone: '5522999990000',
      role,
      email: null,
      prefs: {},
    },
    store: {
      id: 'store-1',
      slug: 'pudim',
      name: 'Quero Pudim',
      url: 'https://pudim.vendua.com.br',
    },
    stores: [],
    push: { publicKey: null },
  }) as unknown as Session;

const menu = (products: object[]): Category[] =>
  products.length ? ([{ id: 'c1', name: 'Doces', products }] as unknown as Category[]) : [];

/** /bem-vindo over a fake Core that keeps what it's told. */
async function openSetup({
  role = 'owner',
  path = '/bem-vindo',
  ob = {},
  store = {},
  products = [],
  pay = {},
  hold = false,
}: {
  role?: Role;
  path?: string;
  ob?: Partial<OnboardingData>;
  store?: Partial<StoreView['profile']>;
  products?: object[];
  pay?: Partial<Payments>;
  hold?: boolean;
} = {}) {
  let s = storeView(store);
  s.status.billingHold = hold;
  let tokens = DEFAULT_TOKENS;
  let o = onboarding(ob);
  let p = { ...PAY, ...pay };
  const core = {
    steps: [] as object[],
    stores: [] as Record<string, unknown>[],
    payments: [] as object[],
    products: [] as object[],
  };
  on('store', async () => s);
  on('catalog', async () => ({ categories: menu(products) }));
  on('payments', async () => p);
  on('onboarding', async () => o);
  on('appearance', async () => ({ tokens: { version: 1, tokens } }));
  on('saveTokens', async (t: typeof tokens) => {
    tokens = t;
    return { version: 2 };
  });
  on('whatsapp', async () => ({ available: false, state: 'close' }));
  on('account', async () => ({ subscription: null, invoices: [], billing: { available: false } }));
  on('updateOnboarding', async (b: Partial<OnboardingData> & { finished?: true }) => {
    core.steps.push(b);
    o = { ...o, step: b.step ?? o.step, ...(b.finished ? { finishedAt: '2027-01-02' } : {}) };
    return o;
  });
  on('updateStore', async (b: Record<string, Record<string, unknown>>) => {
    core.stores.push(b);
    s = {
      ...s,
      profile: { ...s.profile, ...b.profile },
      operations: { ...s.operations, ...b.operations },
      ...(Array.isArray(b.hours)
        ? { hours: { ...s.hours, windows: b.hours as StoreView['hours']['windows'] } }
        : {}),
    } as StoreView;
    return s;
  });
  on('updatePayments', async (b: { methods?: Payments['methods'] }) => {
    core.payments.push(b);
    p = { ...p, ...(b.methods ? { methods: b.methods } : {}) };
    return p;
  });
  on('createCategory', async () => ({ category: { id: 'c1' } }));
  on('createProduct', async (b: { name: string }) => {
    core.products.push(b);
    products = [...products, { id: `p${products.length}`, imageUrl: null, ...b }];
    return { product: { id: `p${products.length - 1}`, ...b } };
  });
  const client = await mount(
    <SessionCtx.Provider value={session(role)}>
      <Where />
      <Onboarding />
    </SessionCtx.Provider>,
    path,
  );
  return { ...core, client };
}

async function mount(child: ReactNode, path: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
  await act(async () =>
    root!.render(
      <QueryClientProvider client={client}>
        <MemoryRouter
          initialEntries={[path]}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          {child}
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  return client;
}

describe('the setup', () => {
  test('an attendant is told who sets the store up, and nothing is fetched', async () => {
    const store = on('store', async () => storeView());
    await mount(
      <SessionCtx.Provider value={session('attendant')}>
        <Onboarding />
      </SessionCtx.Provider>,
      '/bem-vindo',
    );
    expect(h1()).toContain('dono ou um gerente');
    expect(store).not.toHaveBeenCalled();
  });

  test('a store from signup isn’t asked its name or what it sells again', async () => {
    await openSetup();
    await titled('A cara da loja');
    expect(field('ob-name')).toBeNull();
    expect(box.textContent).not.toContain('O que a loja vende?');
    expect(box.textContent).toContain('1 de 5');
    // one born elsewhere is
    act(() => root!.unmount());
    box.remove();
    await openSetup({ ob: { from: null, segment: null } });
    await titled('A cara da loja');
    expect(field('ob-name')).not.toBeNull();
    expect(box.textContent).toContain('O que a loja vende?');
  });

  test('walks the owner’s screens, saving each, with good answers already in', async () => {
    const core = await openSetup();
    await titled('A cara da loja');
    await type('ob-tag', 'Sobremesa de vó');
    // the strip follows the typing, before anything is saved
    expect(button('Ver a loja ao vivo').textContent).toContain('Sobremesa de vó');
    await submit();
    await titled('WhatsApp e horários');
    expect(core.stores[0]).toEqual({ profile: { tagline: 'Sobremesa de vó' } });

    // the verified WhatsApp and the usual week of a store that sells sweets
    expect(field('ob-wa').value.replace(/\s/g, ' ')).toBe('(22) 99999-0000');
    await submit();
    await titled('Retirada e entrega');
    expect(core.stores.slice(1)).toEqual([
      { profile: { whatsapp: '5522999990000' } },
      { hours: [{ days: [1, 2, 3, 4, 5, 6], open: '10:00', close: '19:00' }] },
    ]);

    // pickup is on, and needs to know where
    expect(button('Busca com você').getAttribute('aria-checked')).toBe('true');
    await submit();
    expect(box.textContent).toContain('Escreva o endereço onde o cliente busca.');
    await type('ob-addr', 'Rua das Flores, 120');
    await submit();
    await titled('Como você recebe');
    expect(core.stores.at(-1)).toEqual({
      operations: {
        pickupEnabled: true,
        deliveryEnabled: false,
        prepTimeMinutes: 30,
        pickupAddress: 'Rua das Flores, 120',
      },
    });

    // the owner's phone and name are the likeliest Pix key
    expect(field('ob-pix').value).toBe('(22) 99999-0000');
    await submit();
    await titled('Seu cardápio');
    expect(core.payments).toEqual([
      {
        pix: {
          keyType: 'phone',
          key: '(22) 99999-0000',
          beneficiary: 'Maria Souza',
          city: null,
        },
      },
    ]);

    await click('deixar para depois');
    await titled('Sua loja está no ar!');
    expect(core.steps.at(-1)).toEqual({ step: 'pronto', finished: true });
  });

  test('a manager goes from delivery to the menu', async () => {
    await openSetup({
      role: 'manager',
      ob: { step: 'entrega' },
      store: { address: 'Rua das Flores, 120' },
    });
    await titled('Retirada e entrega');
    expect(box.textContent).toContain('3 de 4');
    await submit();
    await titled('Seu cardápio');
  });

  test('a key left for later doesn’t hold the owner back', async () => {
    const core = await openSetup({ ob: { step: 'pagamento' } });
    await titled('Como você recebe');
    await type('ob-pix', '');
    await submit();
    expect(h1()).toContain('Como você recebe');
    await click('deixar a chave para depois');
    await click('Dinheiro');
    await submit();
    await titled('Seu cardápio');
    expect(core.payments).toEqual([{ methods: ['pix'] }]);
  });

  test('a starter fills the name and goes to the price, and the product is added once', async () => {
    const core = await openSetup({ ob: { step: 'cardapio' } });
    await titled('Seu cardápio');
    await click('Bolo de cenoura');
    expect(field('ob-p').value).toBe('Bolo de cenoura');
    expect(document.activeElement?.id).toBe('ob-price');
    await type('ob-price', '25');
    await submit();
    await until(() => core.products.length === 1);
    expect(core.products).toEqual([
      { name: 'Bolo de cenoura', priceCents: 2500, categoryId: 'c1' },
    ]);
    await until(() => field('ob-p').value === '');
    await until(() => box.textContent!.includes('falta a foto'));
    // on the menu already: it isn't offered again
    expect(() => button('Bolo de cenoura')).not.toThrow(); // its photo slot
    expect(box.querySelector('[aria-labelledby="ob-starters"]')?.textContent).not.toContain(
      'Bolo de cenoura',
    );
    await submit();
    await titled('Sua loja está no ar!');
  });

  test('the map jumps to any screen, and the import returns to the one it left', async () => {
    await openSetup({ ob: { step: 'cardapio' } });
    on('imports', async () => ({ imports: [] }));
    await titled('Seu cardápio');
    await click('Trazer de outro app');
    await titled('Trazer de outro app');
    await click('começar do zero');
    await titled('Seu cardápio');
    const rail = box.querySelector('nav[aria-label="passos"]')!;
    await act(async () =>
      [...rail.querySelectorAll('button')]
        .find((b) => b.textContent?.includes('Retirada e entrega'))!
        .click(),
    );
    await titled('Retirada e entrega');
  });

  test('?passo= opens one screen on its own, old names included, and then lets go', async () => {
    const core = await openSetup({
      path: '/bem-vindo?passo=atendimento',
      ob: { step: 'cardapio' },
      store: { whatsapp: '5522999990000' },
    });
    await titled('WhatsApp e horários');
    expect(at).toBe('/bem-vindo');
    // on its own: no count, no map, no way "back" inside the wizard
    expect(box.textContent).not.toContain('de 5');
    expect(box.querySelector('nav[aria-label="passos"]')).toBeNull();
    expect(core.steps).toEqual([]);
    await submit();
    await titled('Sua loja está no ar!');
  });

  test('the finale’s own list opens a screen and comes back to the finale', async () => {
    const core = await openSetup({
      ob: { step: 'pronto', finishedAt: '2027-01-01' },
      store: { whatsapp: '5522999990000' },
    });
    await titled('Sua loja está no ar!');
    const link = await act(async () => {
      const a = [...box.querySelectorAll('a')].find((x) =>
        x.textContent?.includes('Horário de funcionamento'),
      )!;
      a.click();
      return a;
    });
    expect(link.getAttribute('href')).toBe('/bem-vindo?passo=horarios');
    await titled('WhatsApp e horários');
    await submit();
    await titled('Sua loja está no ar!');
    expect(core.stores.some((b) => 'hours' in b)).toBe(true);
  });

  test('Mercado Pago’s return lands on the payments screen and says how it went', async () => {
    await openSetup({ path: '/bem-vindo?mp=connected', ob: { step: 'cara' } });
    await titled('Como você recebe');
    expect(at).toBe('/bem-vindo');
    await until(() => document.body.textContent!.includes('Mercado Pago conectado!'));
  });

  test('what was typed and not saved goes with its screen; what was saved stays', async () => {
    await openSetup();
    await titled('A cara da loja');
    const swatch = (n: string) => button(`cor ${n}`).getAttribute('aria-checked');
    const awning = () => strip().style.getPropertyValue('--awning');
    await type('ob-tag', 'Sobremesa de vó');
    await click('cor vinho');
    await submit();
    await titled('WhatsApp e horários');
    expect(box.textContent).toContain('Sobremesa de vó');
    expect(awning()).toBe(readableAccent('#8E2C48'));

    // hours changed, then "voltar": neither the week nor anything else is kept
    await click('Fim de semana');
    await click('voltar');
    await titled('A cara da loja');
    expect(field('ob-tag').value).toBe('Sobremesa de vó');
    expect(swatch('vinho')).toBe('true');
    await type('ob-tag', 'Outra coisa');
    await click('cor azul');
    expect(awning()).toBe(readableAccent('#2456B0'));

    // out by the map this time
    await jump('WhatsApp e horários');
    await titled('WhatsApp e horários');
    expect(box.textContent).toContain('Sobremesa de vó');
    expect(awning()).toBe(readableAccent('#8E2C48'));
    // still a first visit, with the usual week of a store like this
    expect(box.textContent).toContain('Já deixei o que costuma funcionar');
    expect(button('Segunda a sábado').getAttribute('aria-checked')).toBe('true');
    await click('voltar');
    await titled('A cara da loja');
    expect(field('ob-tag').value).toBe('Sobremesa de vó');
    expect(swatch('vinho')).toBe('true');

    // saved hours do stay
    await jump('WhatsApp e horários');
    await click('Fim de semana');
    await submit();
    await titled('Retirada e entrega');
    await click('Você leva');
    await click('voltar');
    await titled('WhatsApp e horários');
    expect(button('Fim de semana').getAttribute('aria-checked')).toBe('true');
    await jump('Retirada e entrega');
    await titled('Retirada e entrega');
    expect(button('Você leva').getAttribute('aria-checked')).toBe('false');
  });

  const MP = { mercadoPago: { available: true, status: 'disconnected' } } as Partial<Payments>;

  test('a screen open on its own is still on its own after Mercado Pago', async () => {
    const order: string[] = [];
    const go = spyOn(platform, 'openExternal').mockImplementation((u) => void order.push(u));
    spies.push(go);
    on('mpConnect', async () => {
      order.push('connect');
      return { url: 'https://mp.test' };
    });
    const ob = { step: 'pronto', finishedAt: '2027-01-01' };
    const core = await openSetup({ path: '/bem-vindo?passo=pagamento', ob, pay: MP });
    await titled('Como você recebe');
    // no key yet: what the store takes is saved all the same, before the tab goes
    await type('ob-pix', '');
    await click('Na maquininha');
    await click('conectar o Mercado Pago');
    await until(() => order.length === 2);
    expect(core.payments).toEqual([{ methods: ['pix', 'cash', 'card_on_delivery'] }]);
    expect(order).toEqual(['connect', 'https://mp.test']);
    close();

    await openSetup({ path: '/bem-vindo?mp=connected', ob, pay: MP });
    await titled('Como você recebe');
    expect(box.textContent).not.toContain('de 5');
    await click('deixar a chave para depois');
    await submit();
    await titled('Sua loja está no ar!');
  });

  test('methods Core refuses keep the merchant here', async () => {
    const connect = on('mpConnect', async () => ({ url: 'https://mp.test' }));
    await openSetup({ ob: { step: 'pagamento' }, pay: MP });
    on('updatePayments', async () => {
      throw new ApiError(500, 'INTERNAL', 'x');
    });
    await titled('Como você recebe');
    await type('ob-pix', '');
    await click('Dinheiro');
    await click('conectar o Mercado Pago');
    await until(() => document.body.textContent!.includes('Algo deu errado do nosso lado'));
    expect(connect).not.toHaveBeenCalled();
  });

  test('without a note of the trip, only a finished store comes back on its own', async () => {
    await openSetup({ path: '/bem-vindo?mp=connected', ob: { finishedAt: '2027-01-01' } });
    await titled('Como você recebe');
    expect(box.textContent).not.toContain('de 5');
    await click('voltar');
    await titled('Sua loja está no ar!');
    close();
    await openSetup({ path: '/bem-vindo?mp=connected', ob: { step: 'pagamento' } });
    await titled('Como você recebe');
    expect(box.textContent).toContain('4 de 5');
  });

  test('the plan’s payment is announced once', async () => {
    const core = await openSetup({ hold: true });
    let status = 'pending';
    on('account', async () => ({
      subscription: { status, method: 'pix' },
      invoices: [],
      billing: { available: false },
    }));
    const refetch = () => act(() => core.client.invalidateQueries({ queryKey: ['account'] }));
    await refetch();
    await until(() => box.textContent!.includes('A loja abre para pedidos quando'));
    status = 'active';
    await refetch();
    const said = () => document.body.textContent!.split('Pagamento confirmado!').length - 1;
    await until(() => said() > 0);
    await wait(20);
    expect(said()).toBe(1);
  });

  test('the map marks the screens before the one this device remembers', async () => {
    saveStep('store-1', 'entrega');
    await openSetup();
    await titled('Retirada e entrega');
    const done = [...box.querySelectorAll('nav[aria-label="passos"] button')].filter((b) =>
      b.textContent?.includes(', pronto'),
    );
    expect(done.map((b) => b.textContent)).toEqual([
      'A cara da loja, pronto',
      'WhatsApp e horários, pronto',
    ]);
  });

  test('the pin is looked up with the CEP on the screen, not the saved one', async () => {
    const geocode = on('geocode', async () => ({ point: null }));
    on('cep', async () => ({ address: { street: null, city: null, state: null } }));
    await openSetup({
      ob: { step: 'entrega' },
      store: { cep: '11111111', address: 'Rua das Flores, 120', city: 'Saquarema' },
    });
    await titled('Retirada e entrega');
    await type('ob-cep', '28990-000');
    await click('Você leva');
    await click('por distância');
    await click('achar');
    await until(() => geocode.mock.calls.length === 1);
    expect(geocode.mock.calls[0]).toEqual(['Rua das Flores, 120, Saquarema', '28990000'] as never);
  });

  test('a delivery area whose answer was lost isn’t made twice', async () => {
    await openSetup({ ob: { step: 'entrega' }, store: { address: 'Rua das Flores, 120' } });
    const keys: (string | null)[] = [];
    spies.push(
      spyOn(globalThis, 'fetch').mockImplementation((async (_: string, init: RequestInit) => {
        keys.push(new Headers(init.headers).get('idempotency-key'));
        if (keys.length === 1) throw new TypeError('Failed to fetch');
        return Response.json({ zones: [{ id: 'z', active: true }] });
      }) as never),
    );
    await titled('Retirada e entrega');
    await click('Você leva');
    await type('ob-places', 'Centro');
    await type('ob-fee', '5');
    await submit();
    await until(() => keys.length === 1);
    await until(() => !button('continuar').disabled);
    await submit();
    await titled('Como você recebe');
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]!);
  });

  test('a minimum order that isn’t a value doesn’t pass for no minimum', async () => {
    await openSetup({ ob: { step: 'entrega' }, store: { address: 'Rua das Flores, 120' } });
    await titled('Retirada e entrega');
    await click('Você leva');
    await type('ob-places', 'Centro');
    await type('ob-fee', '0');
    await type('ob-min', '5000');
    await submit();
    expect(box.textContent).toContain('Confira o pedido mínimo.');
  });

  test('the price shows as it’s typed, and Enter adds the product', async () => {
    const core = await openSetup({ ob: { step: 'cardapio' } });
    await titled('Seu cardápio');
    await type('ob-p', 'Pudim');
    expect(box.textContent).toContain('preço…');
    await type('ob-price', '12,');
    expect(field('ob-price').value).toBe('12,');
    await type('ob-price', '12,5');
    expect(field('ob-price').value).toBe('12,5');
    expect(box.textContent!.replace(/\s/g, ' ')).toContain('R$ 12,50');
    expect(box.textContent).not.toContain('preço…');
    await enter('ob-price');
    await until(() => core.products.length === 1);
    expect(core.products[0]).toMatchObject({ name: 'Pudim', priceCents: 1250 });
    await until(() => field('ob-price').value === '');
  });

  test('a save Core refuses stays on the screen and says why', async () => {
    await openSetup();
    on('updateStore', async () => {
      throw new ApiError(500, 'INTERNAL', 'x');
    });
    await titled('A cara da loja');
    await type('ob-tag', 'Feito com carinho');
    await submit();
    await until(() => document.body.textContent!.includes('Algo deu errado do nosso lado'));
    expect(h1()).toContain('A cara da loja');
  });
});

describe('MoneyField', () => {
  test('without `live` it still saves only on blur or Enter', async () => {
    const saved: (number | null)[] = [];
    function Autosave() {
      const [cents, setCents] = useState<number | null>(500);
      return (
        <form onSubmit={() => saved.push(-1)}>
          <MoneyField
            id="m"
            cents={cents}
            onCommit={(v) => {
              saved.push(v);
              setCents(v);
            }}
          />
        </form>
      );
    }
    await mount(<Autosave />, '/');
    await type('m', '12');
    expect(saved).toEqual([]);
    await blur('m');
    expect(saved).toEqual([1200]);
    expect(field('m').value).toBe('12,00');
    await type('m', '15');
    await enter('m');
    expect(saved).toEqual([1200, 1500]);
  });
});

// ── the list of what's left ─────────────────────────────────────────────────

describe('SetupCard', () => {
  const show = async (role: Role, checklist: ChecklistItem[], profile = {}) => {
    on('store', async () => storeView(profile));
    on('payments', async () => PAY);
    on('whatsapp', async () => ({ available: false, state: 'close' }));
    await mount(
      <SessionCtx.Provider value={session(role)}>
        <SetupCard checklist={checklist} />
      </SessionCtx.Provider>,
      '/',
    );
    await wait(10);
  };
  const hrefs = () =>
    Object.fromEntries(
      [...box.querySelectorAll('a')].map((a) => [
        a.querySelector('.font-semibold')?.textContent,
        a.getAttribute('href'),
      ]),
    );

  test('each item links to the screen that answers it', async () => {
    await show('owner', CHECKLIST);
    expect(hrefs()).toMatchObject({
      'Logo e WhatsApp da loja': '/bem-vindo?passo=cara',
      'Horário de funcionamento': '/bem-vindo?passo=horarios',
      'Entrega ou retirada': '/bem-vindo?passo=entrega',
      'Chave Pix para receber': '/bem-vindo?passo=pagamento',
      '3 produtos com foto': '/cardapio',
      'Primeiro pedido': '/marketing/divulgar',
    });
  });

  test('with the logo in, what’s missing is the WhatsApp', async () => {
    await show('owner', CHECKLIST, { logoUrl: '/v1/media/a.jpg' });
    await until(() => box.textContent!.includes('WhatsApp da loja'));
    expect(hrefs()['WhatsApp da loja']).toBe('/bem-vindo?passo=horarios');
  });

  test('a manager doesn’t see the Pix key, and a finished group folds into a line', async () => {
    await show(
      'manager',
      CHECKLIST.map((c) => ({ ...c, done: c.id !== 'first_order' })),
    );
    expect(box.textContent).not.toContain('Chave Pix');
    expect(box.textContent).toContain('Para abrir a loja: tudo certo');
    expect(box.querySelector('[role="img"]')?.getAttribute('aria-label')).toMatch(/de \d+ prontos/);
  });
});

// ── signup ──────────────────────────────────────────────────────────────────

const PLAN = (id: string, patch: Partial<Plan> = {}): Plan =>
  ({
    id,
    name: `Venduá ${id}`,
    priceCents: 6990,
    feeBps: 0,
    features: {},
    trialDays: 14,
    recommended: id === 'flor',
    aiConversations: 0,
    aiTrialConversations: 0,
    available: true,
    ...patch,
  }) as unknown as Plan;

describe('the signup', () => {
  const PHONE = '22999990000';
  async function openSignup(
    opts: {
      billing?: object;
      stores?: object[];
      trialEligible?: boolean;
      query?: string;
      plans?: Plan[];
    } = {},
  ) {
    // the links' parameters are read from the page's own address
    window.history.replaceState(null, '', `/comecar${opts.query ?? ''}`);
    onSignup('plans', async () => ({
      plans: opts.plans ?? [PLAN('broto', { recommended: false }), PLAN('flor')],
      billing: { available: true, accessCode: true, publicKey: null, ...opts.billing },
      signup: { open: true },
      storeDomain: 'vendua.com.br',
    }));
    onSignup('slug', async (slug: string) => ({
      slug: slug
        .toLowerCase()
        .normalize('NFD')
        .replace(/[^a-z ]/g, '')
        .replace(/ /g, '-'),
      available: !/ocupado/i.test(slug),
      ...(/ocupado/i.test(slug) ? { reason: 'taken', suggestion: 'outro-livre' } : {}),
    }));
    const otp = onSignup('otpStart', async () => ({
      sent: true,
      devCode: '123456',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    }));
    onSignup('otpVerify', async () => ({
      signupToken: 'tok',
      existingStores: opts.stores ?? [],
      trialEligible: opts.trialEligible ?? true,
    }));
    const create = onSignup('create', async () => ({
      signedIn: true,
      store: { id: 's', slug: 'doces-da-maria', name: 'Doces da Maria', role: 'owner' },
      next: { kind: 'trial', endsAt: new Date(Date.now() + 14 * 86_400_000).toISOString() },
    }));
    await mount(
      <>
        <Where />
        <Signup />
      </>,
      '/comecar',
    );
    await titled('Como se chama a sua loja?');
    return { otp, create };
  }
  async function fillStore(name = 'Doces da Maria') {
    await type('su-name', name);
    await click('Doces e bolos');
    await until(() => box.textContent!.includes('Livre!'));
    await submit();
    await titled('E você, como se chama?');
  }
  async function fillYou() {
    await type('su-owner', 'Maria Souza');
    await type('su-phone', '(22) 99999-0000');
    await type('su-email', 'maria@gmail.com');
    await type('su-doc', '529.982.247-25');
    await submit();
  }
  async function confirm() {
    await titled('Digite o código');
    await act(async () => {
      const el = document.querySelector<HTMLInputElement>('[aria-label="número 1"]')!;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!;
      set.call(el, '123456');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  test('the store needs a name, a free address and what it sells', async () => {
    await openSignup();
    await submit();
    expect(box.textContent).toContain('Escreva o nome da loja.');
    await type('su-name', 'Ocupado');
    await until(() => box.textContent!.includes('Esse endereço já tem dono.'));
    expect(field('su-slug')).not.toBeNull();
    await click('usar outro-livre');
    await until(() => box.textContent!.includes('Livre!'));
    await submit();
    expect(box.textContent).toContain('Toque no que a loja vende.');
    await click('Pizzaria');
    // the preview lays out what a pizzaria sells
    expect(box.textContent).toContain('Pizza calabresa');
    await submit();
    await titled('E você, como se chama?');
  });

  test('from the name to a store on its trial', async () => {
    const { create } = await openSignup({ query: '?lead=abc' });
    await fillStore();
    await type('su-owner', 'Maria Souza');
    await submit();
    expect(box.textContent).toContain('Digite o celular com DDD');
    expect(box.textContent).toContain('Confira os números do CPF ou do CNPJ.');
    await fillYou();
    await titled('Digite o código');
    expect(box.textContent).toContain('o código é 123456');
    await confirm();
    await titled('Comece com 14 dias grátis');
    expect(box.textContent).toContain('Sem cartão e sem cobrança agora');
    expect(box.textContent).toContain('3 dias antes');
    await submit();
    await titled('Loja criada!');
    expect(create.mock.calls[0]).toEqual([
      {
        signupToken: 'tok',
        salesLead: 'abc',
        planId: 'flor',
        trial: true,
        storeName: 'Doces da Maria',
        slug: 'doces-da-maria',
        ownerName: 'Maria Souza',
        email: 'maria@gmail.com',
        document: '529.982.247-25',
        segment: 'doces',
      },
    ] as never);
    await click('montar minha loja');
    expect(at).toBe('/bem-vindo');
    expect(loadDraft()).toBe(EMPTY);
  });

  test('going back after the code doesn’t cost another one', async () => {
    const { otp } = await openSignup();
    await fillStore();
    await fillYou();
    await confirm();
    await titled('Comece com 14 dias grátis');
    await click('voltar');
    await titled('E você, como se chama?');
    await submit();
    await titled('Comece com 14 dias grátis');
    expect(otp).toHaveBeenCalledTimes(1);
  });

  test('a WhatsApp that has a store is asked what it wants', async () => {
    await openSignup({
      stores: [{ id: 'x', slug: 'x', name: 'Pudim Antigo', role: 'owner' }],
      trialEligible: false,
    });
    await fillStore();
    await fillYou();
    await confirm();
    await titled('Você já tem uma loja aqui');
    expect(box.textContent).toContain('Pudim Antigo');
    await submit();
    // its one trial is spent: Pix or card, and no promise of free days
    await titled('Como prefere pagar o plano?');
    expect(button('Pix todo mês').getAttribute('aria-checked')).toBe('true');
    expect(box.textContent).not.toContain('Sem cartão e sem cobrança agora');
  });

  test('the site’s plan and a confirmation that lapsed', async () => {
    const { otp, create } = await openSignup({ query: '?plano=broto' });
    create.mockImplementation((async () => {
      throw new ApiError(401, 'SIGNUP_EXPIRED', 'x');
    }) as never);
    await fillStore();
    await fillYou();
    await confirm();
    await titled('Comece com 14 dias grátis');
    expect(loadDraft().planId).toBe('broto');
    await submit();
    await titled('E você, como se chama?');
    expect(box.textContent).toContain('Passou tempo demais desde o código');
    expect(loadToken(PHONE)).toBeNull();
    await submit();
    await titled('Digite o código');
    expect(otp).toHaveBeenCalledTimes(2);
  });

  test.each([
    ['email', 'su-email', 'Confira o e-mail, como maria@gmail.com.', 'maria@outro.com'],
    ['document', 'su-doc', 'Confira os números do CPF ou do CNPJ.', '111.444.777-35'],
  ])('a refused %s is marked, and the note goes once it’s edited', async (at, id, note, fixed) => {
    const { create } = await openSignup();
    create.mockImplementation((async () => {
      throw new ApiError(422, 'INVALID_INPUT', 'x', { field: at });
    }) as never);
    await fillStore();
    await fillYou();
    await confirm();
    await titled('Comece com 14 dias grátis');
    await submit();
    await titled('E você, como se chama?');
    expect(box.textContent).toContain(note);
    expect(field(id).getAttribute('aria-invalid')).toBe('true');
    await type(id, fixed);
    expect(box.textContent).not.toContain(note);
    expect(field(id).getAttribute('aria-invalid')).toBeNull();
  });

  test('a taken address comes back to be changed, whatever the earlier check said', async () => {
    const { create } = await openSignup();
    create.mockImplementation((async () => {
      throw new ApiError(409, 'SLUG_TAKEN', 'x');
    }) as never);
    await fillStore();
    await fillYou();
    await confirm();
    await titled('Comece com 14 dias grátis');
    await submit();
    await titled('Como se chama a sua loja?');
    expect(box.textContent).toContain('acabou de ficar indisponível');
    await submit();
    expect(h1()).toContain('Como se chama a sua loja?');
  });

  test('inside the app the plan is never paid: the finale only waits', async () => {
    const was = platform.canPay;
    platform.canPay = false;
    try {
      const s = storeView();
      s.status.billingHold = true;
      await openSetup({ ob: { step: 'pronto', finishedAt: '2027-01-01' } });
      on('store', async () => s);
      act(() => root!.unmount());
      box.remove();
      on('payments', async () => PAY);
      await mount(
        <SessionCtx.Provider value={session('owner')}>
          <Onboarding />
        </SessionCtx.Provider>,
        '/bem-vindo',
      );
      await titled('Sua loja está pronta!');
      expect(box.textContent).toContain('assim que o pagamento do plano for confirmado');
      expect(box.textContent).not.toContain('copiar código Pix');
    } finally {
      platform.canPay = was;
    }
  });
});
