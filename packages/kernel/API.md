# @vendua/kernel — v1 API (frozen)

Kernel 1.x serves **Contract 2** (ADR 0018). Everything a storefront may touch is
listed here; the package `exports` map (`.`, `./config`, `./rules`, `./styles.css`, `./vite`,
`./sdk-catalog`) hides everything else, and `test/api-surface.test.ts`
fails on any unlisted runtime export. `./rules` (Kernel 1.14) is the pure half of the Kernel —
presentation rules over Core's fields, no React, no DOM — for `@vendua/ui-defaults` and the
merchant admin; a store imports the same names from `@vendua/kernel`. Within Contract 2, changes are additive:
new exports, optional props, new slots/sections/blocks — never removals, renames or
retypes (those need a Contract major, a codemod and an alias window).

## Config and required mounts

| Export             | What it is                                                                                                  |
| ------------------ | ----------------------------------------------------------------------------------------------------------- |
| `defineStorefront` | Types `vendua.config.ts` (`contract: 2`, tokens, overrides, paths, redirects, consent, images)              |
| `VenduaProvider`   | Tenant context, API client, cache, tokens → `--v-*`, beacon. Props: `config`, `storefront`                  |
| `SystemSurfaces`   | Server-driven surfaces: banner stack, blocking overlay, consent, store chat (1.18). Mount before the router |
| `StorefrontRoutes` | The route table: template pages + the Kernel's `(vendua)` pages, inside the layout template                 |
| `KERNEL_ROUTES`    | The reserved `(vendua)` group: `/sacola`, `/checkout`, `/pedido/:id`, `/pedidos`                            |
| `KERNEL_PATHS`     | Same paths by name                                                                                          |
| `SurfaceRegion`    | Inline notices targeted at a region name                                                                    |
| `ErrorBoundary`    | Fallback-on-throw wrapper for storefront code                                                               |
| `SLOT_KEYS`        | The slot registry (36 slots, each with a default in `@vendua/ui-defaults`)                                  |
| `SLOT_ALIASES`     | Deprecated slot keys → their replacement and the codemod that rewrites them                                 |

```tsx
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { StorefrontRoutes, SystemSurfaces, VenduaProvider } from '@vendua/kernel';
import storefront from 'virtual:vendua/storefront';
import '@vendua/kernel/styles.css';
import config from './vendua.config.ts';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <VenduaProvider config={config} storefront={storefront}>
      <SystemSurfaces />
      <BrowserRouter>
        <StorefrontRoutes />
      </BrowserRouter>
    </VenduaProvider>
  </StrictMode>,
);
```

`vite.config.ts` adds `vendua({ config })` from `@vendua/kernel/vite`. `vendua.config.ts`
imports `defineStorefront` from `@vendua/kernel/config` (Vite loads it in plain Node).
The `virtual:vendua/storefront` module is typed by the Kernel entry itself.

## Hooks

`useStore`, `useCatalog`, `useProduct`, `useNotices`, `useCart` (with `mutations`),
`useCheckout`, `useDeliveryZones`, `useDeliveryQuote`, `useOrder`, `useOrderHistory`,
`useCustomer` (guest profile remembered on opt-in; OTP accounts land behind the same
hook), `useAnalytics` (`track('custom.<name>')`, consent-gated), `useConsent`,
`useErrorSurface` (route a caught error to the default notice), `usePageContext`
(page id + route params for sections/blocks), and since Kernel 1.2 `useOrders`,
`useLoyalty`, `useCep`, `useWaitlist`, and since 1.9 `useStockLeft` (`useStockLeft(product)`: the product's
stock minus what the cart holds, kit picks included; `null` when stock isn't tracked — show it
instead of `stockQuantity` in store cards). `@vendua/ui-defaults` also exports `Calendar`
(the month grid behind `checkout.SchedulePicker`) for store sections that need one.

Since 1.14, hooks that bind the rules (below) to the store's live data: `useCardState`,
`useMenu`, `useStoreStatus`, `useStoreHours`, `useDeliverySummary`, `useMoney`, `useLinks`,
`useCopy`, `useCartCount`, `useCoupon`, `useCouponCheck`, `useLineQuote`, `usePixTimer`,
`useReducedMotion` and `useScrollSpy`; `useNotices` returns only notices inside their
`startsAt`/`endsAt` window and `blocking` follows `isBlocking`.

Since 1.18, `useStoreChat` — the store's assistant on the site (below, "The store's assistant on
the site"). Since 1.22, `useTable` — the table whose QR code opened the store (below, "Ordering
at the table").

Hooks never compute prices or eligibility; every read exposes `refetch`. Since 1.6 the
reads behind `useCatalog`, `useProduct`, `useStore`, `useDeliveryZones` and `useNotices` also refresh by
themselves when Core's live stream says they changed (no API change).

**Kernel 1.34 (delivery quotes)**

- `CatalogProduct.deliveryPolicy` and `Cart.deliveryPolicy` are `store_default`, `pickup_only` or
  `pickup_or_quote`. A cart uses the most restrictive policy among its products and kit picks.
- `CheckoutInput.delivery.quote` requests a manual fee for an eligible delivery.
  `StoreProfile.deliveryQuotePaymentMethods` lists the ways to pay once the fee is set.
- `Order.delivery.quoteStatus` and `OrderTracking.delivery.quoteStatus` show whether the fee is
  `pending` or `quoted`. Quoted orders show the fee and total on the order page and signed link.
- `api.payTracked` can request a card form for a quoted order using `{ cardForm: true }`.
  `api.payTrackedCard(id, input)` submits it using the same signed link and returns the tracking view.

**Kernel 1.2 (commerce completeness, roadmap Phase 2)** — all additive:

| Hook / change                | What it does                                                                                                                                                                                                                                                                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useOrder(id, { live? })`    | Live by default: a Kernel-owned **SSE** stream (1.3; `GET /orders/:id/events` over a header-authed fetch), with the long poll (`GET /orders/:id?since&wait`) as fallback. Pauses while the tab is hidden, stops at a terminal state, backs off on errors. Returns `live` and `transport`. `{ live: false }` = the plain read |
| `useOrders(phone?)`          | "Sem senha, sem cadastro": the phone's orders across devices (summaries, no address). `needsVerification` + `verify(orderNumber)`; the device that checked out with the phone is already trusted                                                                                                                             |
| `useLoyalty(phone?)`         | The stamp card (`stamps`, `stampsRequired`, minted `rewards` coupon codes) for a verified phone                                                                                                                                                                                                                              |
| `useCep()`                   | `lookup(cep)` → street/bairro/cidade + the delivery-zone answer, via Core                                                                                                                                                                                                                                                    |
| `useWaitlist(productId)`     | Join a sold-out product's restock waitlist; answers how many wait                                                                                                                                                                                                                                                            |
| `useCart().mutations`        | `add(…, comboSelections?)`, structured `setDelivery` (street/number/cep/lat/lng…), `applyCoupon`, `removeCoupon`, `importItems`, `share` (a `?cart=CODE` link), `reorder(orderId)`                                                                                                                                           |
| `useDeliveryQuote().quote`   | Also takes `{ lat, lng }` (distance-priced zones)                                                                                                                                                                                                                                                                            |
| `useCheckout().submit`       | `CheckoutInput` gains `notes`, `scheduledFor` and structured address fields                                                                                                                                                                                                                                                  |
| `?cart=CODE` / `?cupom=CODE` | Handled by `VenduaProvider`: the shared sacola is imported / the coupon applied, the param stripped                                                                                                                                                                                                                          |

## Primitives

| Primitive          | Stamps                          | Behaviour owned by the Kernel                                                                                                                                                                                     |
| ------------------ | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ProductLink`      | `data-vendua="product-link"`    | route resolution (`paths.product`), prefetch                                                                                                                                                                      |
| `AddToCart`        | `data-vendua="add-to-cart"`     | disabled on paused/sold-out, mutation, `add_to_cart` event; `comboSelections` (1.2); disabled with `data-state="limit"` when `qty` doesn't fit the stock the cart leaves (the product's and its kit picks') (1.9) |
| `QuantityStepper`  | `data-vendua="qty-stepper"`     | min/max (capped at the stock the cart leaves, 1.9), mutation                                                                                                                                                      |
| `CartTrigger`      | `data-vendua="cart-trigger"`    | badge count, opens `/sacola`, `cart_open` event                                                                                                                                                                   |
| `CheckoutButton`   | `data-vendua="checkout-button"` | starts the session, disabled states, `checkout_start`                                                                                                                                                             |
| `StoreStatusBadge` | `data-vendua="store-status"`    | live open/closed/paused; 1.14: optional `labels` (the store's word per status), part `label`, `data-hint` (`statusHint`'s kind), `title` = Core's moment ("Aberto até 18:00")                                     |
| `NotifyMeButton`   | `data-vendua="notify-me"`       | "avise-me" subscription, `notify_me` event                                                                                                                                                                        |
| `Img`              | —                               | CDN srcset (`images.cdn`; Core media `?w=` since 1.7), lazy/priority, blur-up                                                                                                                                     |

Every primitive accepts `asChild`. A primitive with no `onError` hands typed errors to
the default error surface.

The commerce funnel (`add_to_cart`, `cart_open`, `checkout_start`, `notify_me`, …) is emitted
only by these primitives (and the Kernel's pages): a store UI that adds to the bag, opens it or
starts checkout must do it through `AddToCart`, `CartTrigger` and `CheckoutButton` (with
`asChild` for its own look), or the merchant's funnel loses those steps. `useAnalytics` only
takes `custom.*` events.

Since 1.14 the main entry also exports `Slot` (mount a slot — e.g. `store.HoursTable` — with
its override and default, as the Kernel does) and `haptic` (`haptic.tick()` / `haptic.commit()`:
Android vibration, a no-op elsewhere; `AddToCart` already ticks — don't buzz twice).

## Page composition

`defineSection`, `defineBlock` and the settings builders `text`, `richText`, `number`,
`boolean`, `select`, `image`, `url`, `product`, `category`, `list`. `BlockArea` renders
a section's area. Types: `SectionProps`, `BlockProps`, `SectionSchema`, `BlockSchema`,
`SettingsValues`, `AreaSpec`, the field types (`Field`, `TextField`, … `ListField`), `StorefrontBundle`, `StorefrontSnapshot`,
`PageContextValue`.

Store modules live in `sections/*.tsx`, export `schema` + a default component, and
may only use `store:` types.

### SDK sections and blocks (Kernel 1.0; additions marked)

| Type                   | Kind    | Variants / settings                                                       | Areas (accepts)                                                                                                                |
| ---------------------- | ------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `sdk:page-content`     | section | layout marker — where pages render                                        | —                                                                                                                              |
| `sdk:header`           | section | brand, logo, links, showStatus, cartLabel                                 | `actions` (badge, info)                                                                                                        |
| `sdk:footer`           | section | note, showHours, showContacts, links                                      | `extra` (info, social-proof, promo)                                                                                            |
| `sdk:announcement-bar` | section | text, href, linkLabel, tone `accent\|surface`                             | —                                                                                                                              |
| `sdk:header-cart`      | section | label, variant `pill\|text`                                               | —                                                                                                                              |
| `sdk:bag-bar`          | section | label — phones: sticky sacola bar (count + subtotal) — **Kernel 1.5**     | —                                                                                                                              |
| `sdk:purchase-panel`   | section | variant `split\|compact\|editorial`, product, labels, afterAdd            | `media` (media, badge), `after-price` (purchase-extras, badge, promo, info), `after-cta` (purchase-extras, info, social-proof) |
| `sdk:catalog-grid`     | section | variant `grid\|list`, search, category tabs, copy                         | `before-grid` (promo, info)                                                                                                    |
| `sdk:product-list`     | section | category, source `auto\|featured\|new\|promo` (1.36), limit, variant, cta | —                                                                                                                              |
| `sdk:store-status`     | section | status + hours, variant `card\|inline`                                    | —                                                                                                                              |
| `sdk:rich-text`        | section | eyebrow, title, body (plain paragraphs)                                   | —                                                                                                                              |
| `sdk:stock-counter`    | block   | category `purchase-extras`; showWhenPlenty (threshold: ignored, 1.14)     | —                                                                                                                              |
| `sdk:notify-me`        | block   | category `purchase-extras`; title, successText                            | —                                                                                                                              |
| `sdk:promo-badge`      | block   | category `badge`; text, tone                                              | —                                                                                                                              |
| `sdk:delivery-eta`     | block   | category `info`; showFee, showPickup — **Kernel 1.1**                     | —                                                                                                                              |
| `sdk:pix-info`         | block   | category `info`; title, showQr — **Kernel 1.2**                           | —                                                                                                                              |
| `sdk:loyalty-teaser`   | block   | category `promo`; text — **Kernel 1.2**                                   | —                                                                                                                              |
| `sdk:recent-order`     | block   | category `promo`; title — **Kernel 1.21**                                 | —                                                                                                                              |
| `sdk:party-cta`        | block   | category `promo`; title, text, cta — **Kernel 1.26**                      | —                                                                                                                              |
| `sdk:plans-cta`        | block   | category `promo`; title, text, cta — **Kernel 1.26**                      | —                                                                                                                              |

Kernel 1.36: `sdk:product-list`'s `source` is `auto` by default. `featured` lists only products
tagged `destaque` (any casing), `new` only products tagged `novidade` (any casing), and `promo` only products whose live
price carries a strike-through `compareAtPriceCents`; `auto` lists everything and puts `destaque`
first. A filtered rail without an explicit title falls back to "Destaques", "Novidades" or
"Promoções".

Kernel 1.5: `catalog.ProductCard` receives an optional `quickAdd(children)` render prop — the
Kernel's add-to-cart button, offered only for products that can be added as-is (active, not a
combo, no modifier groups, not an encomenda); `CatalogProduct.needsChoices` says so. Banner
notices render in the page flow above the header; transient errors and confirmations float in
`[data-vendua="toast-region"]` inside the banner stack.

Kernel 1.2 also teaches existing SDK pieces: `sdk:purchase-panel` renders the product
gallery (`catalog.Gallery`), the kit picker (`catalog.ComboPicker`) for `kind: 'combo'`
products, a "sob encomenda" note and caps quantity at tracked stock; `sdk:notify-me`
joins the restock waitlist and shows how many wait.

### Slots added in Kernel 1.2

`catalog.ComboPicker`, `catalog.Gallery`, `checkout.CouponField`, `checkout.SchedulePicker`,
`checkout.Notes`, `checkout.PixPayment`, `order.Items`, `customer.LoyaltyCard`,
`customer.PhoneVerify` — each with a default and a fixture in `@vendua/ui-defaults`.
`checkout.AddressForm` gains optional `onCep`/`cepStatus`, `onLocate`/`locateStatus` and
`zoneHint`; `CustomerDraft` gains optional `cep` and `reference`.

### Online payments (Kernel 1.7)

Checkout and `/pedido/:id` take payments through the store's Mercado Pago (Contract 2,
additive — no storefront edit). Since 1.19 the card is paid in the page: card number, expiry
and CVV live in Mercado Pago's own iframes (Secure Fields), the Kernel only handles the
single-use token they return, and Core charges the order's total (see Kernel 1.19).

- `StoreProfile` gains `onlinePayments { pix, card }` and `pickup { address, instructions }`;
  `paymentMethods` / `PaymentMethod.id` / `CheckoutInput.payment.method` may be
  `'card_online'` ("Cartão de crédito", offered only when the store lists it).
- `Order.payment` gains optional `online`, `paidAt`, `refundedCents`, `redirectUrl` and
  `pix.expiresAt`; `status` may be `pending | paid | failed | expired | refunded |
partially_refunded | charged_back | in_mediation`. New type `PaymentNext` (what
  `POST /checkout/v1/orders/:id/pay` asks for next: `pix`, `redirect` or `none`).
- New slot `checkout.PaymentStatus` (`PaymentStatusKind`: redirecting, confirming, due, paid,
  processing, failed, expired, refunded, unavailable) — the Kernel picks the state and the
  next step (`action`), the slot only renders it. `checkout.PixPayment` gains optional
  `online` and `expiresAt` (countdown); `order.StatusPage` gains optional `pickup`;
  `DeliveryOption` gains optional `note`.
- `CatalogProduct.availabilityLabel`: a `sold_out` product outside its schedule says when it's
  back ("Só sábados, 9h–13h"); the product card and `sdk:purchase-panel` show it, and
  `sdk:notify-me` / `sdk:stock-counter` stay out of the way.
- `Img` with no `images.cdn`: a `/v1/media/…` src gets a srcset from Core's own resized
  copies (`?w=`).
- `ERROR_CODES` adds `PAYMENT_NOT_REQUIRED`, `PAYMENT_UNAVAILABLE`, `PAYMENT_ONLINE`.

### Security hardening (Kernel 1.8)

Additive — no storefront edit, no new runtime export.

- `StateEnvelope` gains optional `adminOrigin` (sent with `templates`): the merchant admin's
  origin, the only parent the editor preview listens to.
- Customer tokens are anchored to an order: until that order is delivered, `customer.orders()`
  holds only it and the loyalty card carries no reward codes. `checkout()` sends the phone's
  customer token, which phone-bound coupons (loyalty rewards) require.
- `ERROR_CODES` adds `PRICES_CHANGED` (checkout moved cart lines to the live price; the cart
  refetches) and `IDEMPOTENCY_KEY_REUSED`.

### Live design at first paint (Kernel 1.10)

Additive — no storefront edit, no new runtime export.

- `SurfacesEnvelope` gains optional `templates` and `tokens`. The edge inlines Core's
  `GET /storefront/v1/surfaces?design=1` as `window.__VENDUA_STATE__` before `</head>`
  (docs/architecture/07-deployment-and-hosting.md); the Kernel's own `api.surfaces()` never
  asks for them.
- Tokens in force are the injected ones (validated like Core does) over the build's snapshot
  over `config.tokens`: a merchant's token edit is live at the next page load, with no rebuild.
  Templates: live `/state?templates=1` over the injected ones over the build's snapshot.

### Native feel (Kernel 1.11)

Additive — no storefront edit, no new runtime export. Stores stay a plain web app.

- **Page transitions.** Navigations inside `<StorefrontRoutes />` (Kernel links, store
  `<Link>`/`useNavigate()`, back/forward) run as View Transitions where supported:
  `html[data-vt]` is `push` (deeper: product, sacola, checkout), `pop`, `tab` (same depth) or
  `fade` (always on ≥ 768 px); reduced motion gets a 120 ms crossfade. A replace animates only
  when its `state.vt` names a type. Chrome (`.v-header`, notices, bag bar, chat launcher,
  consent, toasts) is pinned via `html[data-vt-pin]` only when it stays in the same place on
  both pages and no modal covers it. Never on top of the browser's own swipe animation.
- **Shared photo.** Put `data-vt-src="product:<slug>"` on the tappable photo and
  `data-vt-dst="product:<slug>"` on the next page's photo: on phones, the image itself morphs
  across (and returns to the exact card tapped on pop) whenever both ends are visible and clear
  of pinned bars; otherwise the page slides cleanly. The default product card and
  `sdk:purchase-panel` media already carry them.
- **The sacola as a sheet.** `CartTrigger` (and the bag bar) pushes `/sacola` with
  `state.vBackground` (the current location): the page stays rendered and the cart opens over
  it in a `<dialog data-vendua="cart-sheet">` through `cart.Drawer` with
  `presentation="drawer"`. A direct visit, a trigger on `/checkout` and `afterAdd: 'cart'` get
  the full page, as before. Store CSS styles it only through `--v-*` tokens and `[data-part]`
  hooks.
- **Checkout steps** are history entries (`state.vStep`); back returns to the previous step.
- `<meta name="theme-color">` follows the `bg` token; toasts live in the top layer.

### Delivery priced by distance (Kernel 1.15)

Additive — no storefront edit, no new runtime export. Money stays Core's (ADR 0024).

- `StoreProfile.distancePricing` (`DistancePricing`, null/absent = zones price every address):
  the store prices delivery by road distance from a pin the shopper confirms. Its numbers
  (`baseFeeCents`, `feePerKmCents`, `minFeeCents`, `maxKm`, `freeOverCents`, `fromFeeCents`)
  are for labels — "a partir de" is `fromFeeCents` — never for computing a fee; `center`
  (`LatLng`) is where the map opens when the address can't be placed and `tiles` (`MapTiles`)
  the raster XYZ tiles to draw.
- New slot `checkout.LocationPicker`, rendered on the delivery step under the address form when
  the store prices by distance: `center` + `precision` (where to open the map and how close),
  `value` (the confirmed `LatLng`, or null), `tiles`, `status` (idle, finding, quoting,
  confirmed, out_of_zone, error), optional `hint` (Core's price line for the confirmed point),
  `error`, `onConfirm(point)`, `onLocate`/`locateStatus` (the device's location). The default
  is a dependency-free tile map under a fixed pin (drag, tap, pinch, + / −, arrow keys).
- The checkout places the typed address with `api.geocode({ cep?, street?, number?, city?,
state? })` → `GET /storefront/v1/geocode` (`{ point: GeoPoint | null }`), quotes a confirmed
  pin (`api.quote({ lat, lng, paymentMethod })`) and won't leave the delivery step without
  one. A new street, number or CEP drops the pin. "Lembrar meus dados" keeps the pin
  (`CustomerProfile.address.lat/lng`), so a returning shopper confirms nothing.
- `QuoteResult.distanceSource` and `Cart.delivery.distanceSource`: `'route'` (a road route) or
  `'estimate'` (straight line × 1.5, while no route could be had); `zoneKind`/`DeliveryZone.kind`
  may be `'distance'` (a quote only — never in the zone list).

### Closed hours take only encomendas (Kernel 1.16)

Additive — no storefront edit. Core stops a closed store's checkout with `STORE_CLOSED` (423;
`details.resumesAt`, `details.preordersOnly`) unless every line is an encomenda and the merchant
lets encomendas in while closed.

- `StoreProfile.preorder.whileClosed` (optional): a closed store still takes a cart made only of
  encomendas; `false` = no orders while closed.
- `takesOrders(status, store, items)` (rules) is that gate; `CheckoutButton` is blocked
  (`data-state="blocked"`) whenever it says no, and the Kernel's cart and checkout pages say why
  (`[data-part="closed-note"]`) and hold the confirm button. A `STORE_CLOSED` or `STORE_PAUSED`
  answer to checkout rereads the store.

### Cash change (Kernel 1.17)

Additive — no storefront edit. Core decides whether the change covers the total; the Kernel
sends what the shopper typed and compares nothing.

- `CheckoutInput.payment.changeForCents` (optional, cash only, integer cents): the note the
  shopper pays with. Core answers `INVALID_CHANGE` (422, `details.minCents` — the least it
  takes, the order's total) when it's below the total or above Core's cap; `ERROR_CODES` adds
  `INVALID_CHANGE`. `Order.payment.changeForCents` (optional, null = no change) comes back.
- `checkout.PaymentMethods` gains three optional props: `changeForCents` (cents, or null for
  no change), `onChangeFor` (called with the typed cents, or null) and `changeForError` (Core's
  refusal in words). The Kernel passes the first two when the store takes cash and sends
  `changeForCents` only with `method: 'cash'` and a positive whole number of cents. The default
  shows "Precisa de troco?" under the options while cash is chosen: a "Troco para" money field
  in the store's currency and "Não preciso de troco".
- `changeMessage(details?, currency?)` (rules) is the refusal in words, e.g. "O troco precisa
  ser para um valor igual ou maior que o total, R$ 47,00."
- `order.StatusPage`'s default shows "Troco para R$ 100,00" under a cash order's payment.

### The store's assistant on the site (Kernel 1.18)

Additive — no storefront edit. The Vendedor (ADR 0031, `docs/features/sales-agent.md` §8 V4)
chats on the store's own site and works this tab's cart session; the shopper still closes the
order on the page's checkout. Server-driven: Core says whether the store turned it on.

- `StoreProfile.chat` (`{ name, intro } | null`, absent on an older Core): the assistant's
  name and how it introduces itself, in Core's words (they follow the merchant's disclosure
  switch). null = no chat; the Kernel renders nothing.
- Client: `api.chat()` → `GET /checkout/v1/chat` and `api.sendChat(text, { idempotencyKey? })`
  → `POST /checkout/v1/chat` (Bearer cart session, like the cart; sending starts the session
  when there is none), both answering `StoreChat` (`available`, `name`, `intro`, `messages:
StoreChatMessage[]` — `id`, `author` shopper | agent | core | merchant, `body`, `at`, `card`
  — and `pending`, a reply on its way). Core refuses with `CHAT_UNAVAILABLE` (404, now in
  `ERROR_CODES`), `CART_NOT_OPEN` (409), `RATE_LIMITED` (429) or `BAD_REQUEST` (422, 1–1000
  characters).
- `useStoreChat({ live? })` → `{ available, name, intro, messages, pending, send(text),
sending, error, message, loading, refetch }`. `send` resolves true once Core took the message
  and never throws (`error` is the code, `message` the words); a send that may have landed (no
  connection, a 5xx) is retried with the same Idempotency-Key. The Kernel reads the chat every
  2 s while a reply is pending (open or not) and every 12 s while `live`, pauses while the tab is
  hidden, and rereads the cart when the Vendedor's turn lands — `useCart()` and the page's
  sacola show what it changed. One feed per page: every reader shares it.
- New slot `system.Chat`, rendered by `SystemSurfaces` while `StoreProfile.chat` is set (not
  under a blocking notice): `assistant` (`{ name, intro }`), `messages`, `pending`, `open`,
  `onOpen`, `onClose`, `onSend(text)` (a promise of whether Core took it), `sending`, and
  optional `error` (words), `unread` (replies since it was last open), `maxLength` (1000),
  `resolveLink(url)` (a URL in a message → an href on this page's origin — the store's public
  origin maps onto it — or null: show it as text), `storeName`, `timeZone`, `vocabulary`. The
  default is a launcher in the bottom corner (above the bag bar, the buy row and the safe area;
  toasts rise above it on phones) and, while open, a modal `<dialog>` (a bottom sheet on phones,
  a corner panel from 768 px): Escape, × and the backdrop close it and focus returns to the
  launcher; replies are announced politely; "<name> está digitando…" while pending; a line that
  it's the store's assistant and the order only goes out when the shopper finishes it. Same-origin
  links in a message (Core's link card to `/sacola`) are tappable; any other URL stays text.

### The card in the page (Kernel 1.19)

Additive — no storefront edit, no new runtime export. No more redirect to Mercado Pago's hosted
checkout: the order page takes the card itself, through Mercado Pago's Card Payment Brick. Card
number, expiry and CVV are typed into Mercado Pago's own iframes (Secure Fields); the Brick hands
the Kernel a single-use token, the Kernel posts it to Core, and Core charges the order's total —
no amount ever leaves the page. The Kernel loads `https://sdk.mercadopago.com/js/v2` itself, once,
only on an order page that shows the form (a store's CSP needs `sdk.mercadopago.com` and Mercado
Pago's frame origins).

- A `card_online` checkout goes straight to `/pedido/:id`, which asks Core for the form:
  `api.payOrder(id, opts?)` — new optional `{ cardForm?: boolean; challengeDone?: boolean }` sends
  `{ "card": "form" }`, and Core answers `next.kind === 'card'` instead of a hosted checkout.
  After the bank's 3DS frame says COMPLETE the page shows `processing` and asks again with
  `challengeDone` (`{ "challenge": "complete" }`) for about a minute: MP settles a finished
  challenge a few moments later, and a still-pending one must not come back as a new form. A Core that still answers
  `redirect` is honoured (`checkout.PaymentStatus` `due` → the hosted page).
- Kernel 1.20 — `payOrder`'s opts also take `deviceId?: string | null`: Mercado Pago's device
  fingerprint, sent as `{ "deviceId": "…" }` (beside `card`/`challenge`) only when it matches
  `[A-Za-z0-9_:.-]{1,512}` (1.32.1; 200 before); Core passes it to Mercado Pago with the Pix it creates in that call.
  The order page sends it for an online Pix: it loads Mercado Pago's keyless
  `https://www.mercadopago.com/v2/security.js` (`view="checkout"`) once and waits up to 1.5 s
  for `MP_DEVICE_SESSION_ID` (the card form's, when MercadoPago.js already set it); no id in
  time, or a blocked script, and the Pix is asked for without one. Card orders don't wait — the
  card's own `deviceId` rides on `payCard`. A store with its own CSP must allow
  `https://www.mercadopago.com` in `script-src`, as it already must allow `sdk.mercadopago.com`.
- New `api.payCard(id, input: CardPaymentInput)` → `POST /checkout/v1/orders/:id/card` (fresh
  Idempotency-Key, the order's credential): `{ token, paymentMethodId, issuerId, installments,
payer: { email, identification }, deviceId }` (since 1.32.1 a `deviceId` that doesn't match
  `[A-Za-z0-9_:.-]{1,512}` goes as `null`). 409 `PAYMENT_IN_PROGRESS`, 409
  `PAYMENT_NOT_REQUIRED`, 422 `INVALID_PAYMENT`, 503 `PAYMENT_UNAVAILABLE`.
- `PaymentNext` gains `card` (`provider: 'mercadopago' | 'fake'`, `publicKey`, `amountCents`,
  `declined: DeclineReason | null`), `challenge` (`url`, `creq` — the bank's 3-D Secure, posted
  into an iframe in the page; https only, a relative URL is Core's own) and `declined`
  (`reason`). `none` after a card answer = approved, or in review (`payment.status` `pending`,
  shown as `processing` until the live order settles it).
- Kernel 1.35 sends `cardInstallments: true` with `{ card: 'form' }`. A `card` response can
  include `maxInstallments` for the store (the Kernel uses 12 if absent). Core rejects a card
  submission above the current limit with `INVALID_PAYMENT` and `details.maxInstallments`.
- New type `DeclineReason`: `card_data`, `insufficient_funds`, `call_for_authorize`,
  `card_disabled`, `duplicated`, `high_risk`, `max_attempts`, `installments`, `challenge_failed`,
  `other` (an unknown one reads as `other`). A refusal shows why above a fresh form (tokens are
  single-use: the Brick is created again for every attempt).
- New slot `checkout.CardPayment` — the chrome around the Kernel-owned fields: `amountCents`,
  `currency`, `phase` (`loading`, `ready`, `challenge`, `unavailable`), `declined`
  (`{ title, body? }` or null), `fields` (the Brick container or the challenge frame — render it
  exactly once, never inspect or restyle it), optional `whatsappHref` and `onRetry` (while
  unavailable). The Brick wears the store's tokens (`--v-color-*`, `--v-radius-*`, read at mount;
  `theme` dark on a dark surface).
- `ERROR_CODES` adds `PAYMENT_IN_PROGRESS`. `checkout.PaymentStatus`'s card copy no longer
  mentions leaving the page; `redirecting` stays for a Core that still redirects.

### Shopper conveniences (Kernel 1.21)

Additive — no storefront edit. Money stays Core's: every fee, total and minimum shown is a figure
Core sent; the Kernel only words and arranges them.

- **The bag and past orders outlive the tab.** The cart session (`vendua.session`) and the order
  tokens (`vendua.orderTokens`, the newest 20) live in localStorage, shared by the device's tabs,
  so an Instagram-to-Safari handoff or a next-day visit finds the bag and reopens past orders
  (`/pedido/:id`, and a phone's order on `/pedidos` when this device holds its token). A token
  written by an older Kernel in the tab's sessionStorage is still read and moves over on the next
  write. A cart Core no longer knows (401, `CART_NOT_FOUND`) reads as an empty bag and the next
  add starts a fresh one; a completed cart rotates as before; an order token Core refuses (400,
  401, 403, 404) is dropped. Another tab starting or closing the cart rereads this one's bag;
  back online, every read asks Core again in place. The store chat (1.18) works the same
  device-wide cart session.
- **Allergen and diet tags.** `CatalogProduct.dietary` (optional, Core's tags — `vegano`,
  `vegetariano`, `sem_gluten`, `sem_lactose`, `apimentado`, `contem_gluten`, `contem_lactose`,
  `contem_ovo`, `contem_amendoim`, `contem_castanhas`, `contem_frutos_do_mar`; skip unknown
  ones). Rules: `DIETARY_LABEL` (tag → "Sem glúten"), `DIETARY_FILTERS` (the diets a shopper
  narrows the menu to — never the absence of an allergen warning) and `dietaryBadges(product)`
  (`DietaryBadge[]`: `{ tag, label, kind: 'diet' | 'allergen' | 'spicy' }`, diets first).
  `matchProduct(product, categoryName, query, dietary?)` and `arrangeMenu(categories, { query?,
dietary? })` keep only products stating every tag in `dietary`, and a search matches a stated
  diet ("vegano", "sem gluten"); `useMenu({ query?, dietary? })` too. The default
  `catalog.ProductCard` shows the diets (≤ 3, `[data-part="dietary"]`); `sdk:purchase-panel`
  lists every tag, allergens marked; `sdk:catalog-grid` offers diet chips (setting
  `showDietFilter`, default on; only diets some product states) and the card link's label names
  the diets.
- **The delivery fee in the sacola.** Before the delivery step the bag (`/sacola` and the sheet)
  shows "Calcular entrega" (`[data-vendua="delivery-estimate"]`): the remembered address (pin,
  else bairro) or a typed CEP (`useCep`) quoted on this cart — `api.quote` /
  `useDeliveryQuote().quote` take `withCart: true` (the cart session rides without a payment
  method; `withCart` itself never reaches Core) and Core answers `totals` with that delivery:
  the fee, "Total com entrega", the zone's minimum ("faltam …") and the free-delivery gap, all
  Core's. A store priced by distance says "a partir de" (`fromFeeCents`) until the pin. Hidden
  once the cart carries a delivery (the summary shows the fee) or when the store doesn't deliver.
  `sdk:delivery-eta` adds a line with `deliveryWords`' `minOrder` and `freeOver` ("Pedido
  mínimo R$ 20,00 · grátis acima de R$ 80,00"; setting `showMinOrder`, default on).
- **"Avise-me quando abrir".** `sdk:notify-me` also shows while the store is closed (not only
  paused): subject `store`, its own title (setting `storeTitle`) and when it opens. Core wakes
  each subscriber once when the store next opens (its hours, or a resume) and clears them.
- **The checkout survives a reload.** The answers typed so far — the data, the address and its
  "ponto de referência", delivery or pickup, payment, change, notes, the encomenda date, the
  confirmed pin and the steps done — stay in this tab's sessionStorage for this cart session and
  come back on a reload (on the step it was on); placing the order clears them. A new tab starts
  from the remembered profile, as before.
- **Saved addresses.** `CustomerProfile.addresses` (optional): up to three delivery addresses on
  this device, most recent first (`address` is the first); `CustomerProfile.address.reference`
  (optional). `useCustomer().remember` puts the one it's given first (a pickup — no street —
  keeps them); "Lembrar meus dados" off still forgets everything. `checkout.AddressForm` gains
  optional `savedAddresses` (`{ id, label, detail? }[]`), `savedAddressId` (the one the form
  holds; null = another) and `onPickAddress(id | null)`; the default lists them as radios with
  "Outro endereço" (`[data-part="saved-addresses"]`, `input[name="saved-address"]`).
- **The returning shopper.** New block `sdk:recent-order` (category `promo`; setting `title`,
  default "Seu último pedido"; schema `recentOrder` in `@vendua/kernel/sdk-catalog`): the
  device's last order — "Acompanhar pedido" while it runs, "Pedir de novo" (the same reorder as
  `/pedidos`) once done, and "Meus pedidos". It reads one order and renders nothing on a device
  with no order. Template migration `2026-10-recent-order-on-home` places it in the home page's
  first area accepting `promo` blocks.
- **The order page** always offers "Falar com a loja" (`[data-vendua="order-whatsapp"]`, the
  store's WhatsApp with the order number) when the store has one, and the tab title carries the
  state, live: `Pedido #12 · Em preparo · <store>`.
- **The order through the store's WhatsApp link.** Each order update the store's WhatsApp sends
  ends with `https://<store>/pedido/<id>?t=vot.…`, a credential that reads that order's status
  and nothing else (30 days from the order). `VenduaProvider` takes `?t=` on `/pedido/:id` before
  the page's first read, keeps it on the device (`vendua.trackTokens`, the newest 20) and strips it
  from the address bar. On a device holding no order token of its own, `useOrder(id)` answers
  `tracking: OrderTracking` (and `order` stays undefined): `statusOnly: true`, `id`, `number`,
  `state`, `storeName`, `delivery` (`mode`, `promisedFrom`/`To`, `etaMin`/`Max`),
  `scheduledFor`, `placedAt`, `updatedAt`, `version` (live, like an order), `timeline` (`at`,
  `to`) and `items` (`name`, `qty`, `modifiers`, `combo`, `note`) — no customer, address,
  payment, money or order notes (Kernel 1.26: a Pix order adds `payment`, below). The device
  that placed the order keeps its full view. The page
  renders the new slot `order.TrackingPage` (`order`, `timeline` — the `order.Timeline` slot,
  rendered — `pickup?`, `timeZone?`, `vocabulary?`), "Falar com a loja" and the menu; never a
  payment, "pedir de novo" or the shopper's data. Core refuses the link on pay, card and reorder.
  Api client: `addTrackingToken(orderId, token)`, `tracksOnly(orderId)`, `orderStatus(id)`,
  `orderStatusWait(…)` and `orderStatusStream(…)` (the arguments of `orderWait` and
  `orderStream`); a link Core refuses (400, 401, 403, 404) is dropped.
- **A note on one line** ("sem cebola", ≤ 140, one line of text). `CartItem.note`,
  `OrderItem.note`, `ImportLine.note` (optional, null/absent = none) — part of the line: the same
  product and options with another note is another line, the same note adds to it. `useCart()`
  mutations: `add`/`addLine` take an optional sixth `note`; `setNote(itemId, note)` ('' clears;
  a line that then matches another folds into it — optional on the `CartMutations` type, always
  on the Kernel's). `AddToCart` takes `note`. `sdk:purchase-panel` shows "Alguma observação?"
  (`[data-part="note"]`, a counter; setting `showNote`, default on) and sends it with the add.
  `cart.LineItem` gains optional `onNote(note)` and `noteMax`: the default shows the note
  (`[data-part="note"]`) and edits it in place ("Observação" / "Editar observação"). The
  checkout summary, `order.Items` and `order.TrackingPage` show each line's note
  (`[data-part="item-note"]`). Core carries it to the order, the kitchen display, the printed
  ticket, a shared bag and "pedir de novo"; `INVALID_NOTES` (`details.field: 'note'`) past 140.
- **The bag reminder.** `StoreProfile.cartReminder` (optional; true only when the store sends
  one WhatsApp reminder about a bag left full). At checkout's "Seus dados", with a valid phone,
  an unticked "Me lembre pelo WhatsApp se eu não terminar o pedido"
  (`[data-vendua="cart-reminder"]`): ticking asks Core (`api.cartReminder({ phone, name? })` →
  `POST /checkout/v1/cart/reminder`), unticking withdraws (`api.cancelCartReminder()` →
  `DELETE`), a number fixed after ticking follows; a refusal unticks quietly. New
  `ERROR_CODES`: `REMINDER_OFF` (409, the store doesn't offer it), `INVALID_PHONE` (422).
- **Jump navigation.** `sdk:catalog-grid` setting `categoryNav`: `filter` (default — one
  category at a time, as before) or `jump` (every category stays on the page, the tabs are links
  that scroll to `#categoria-<slug>`, pinned under the header, the one being read lit with
  `aria-current`). The Kernel's `DEFAULT_TEMPLATES` (a store with no template, and the admin's
  first edit) use `jump`; saved templates keep their setting.
- **Share a product.** `sdk:purchase-panel` setting `showShare` (default on): "Compartilhar"
  opens the system share sheet with the product's own link (`publicUrl` + its route), else copies
  it (`[data-part="share"]`).
- **Accessibility and loading.** A new page moves focus to its main heading (`#main h1`, else
  `#main`) and announces its title (`[data-vendua="route-announcer"]`, polite); the first load,
  same-page changes, a `#hash` and the bag sheet leave focus alone. `SystemSurfaces` shows "Você
  está sem internet" (notice kind `offline`, through `system.Notice`) while the device is
  offline. The bag and order pages load with their shape (`[data-vendua="cart-skeleton"]`,
  `[data-vendua="order-skeleton"]`) instead of a blank box.

### Ordering at the table (Kernel 1.22)

Additive — no storefront edit (ADR 0036). Checkout stays the Kernel's; store code only reads.

- **The QR code.** A table's QR opens the store with `?mesa=<token>`. `VenduaProvider` reads it
  once, asks Core (`GET /storefront/v1/table?t=` → `{ table: TableInfo }`), keeps the table for
  the browser session (sessionStorage `vendua.table`; a new visit is not at the table), strips
  the param and says "Você está na Mesa 5" — or why the table can't order now. A token Core
  doesn't know (404 `TABLE_NOT_FOUND`: replaced or removed) is dropped with a gentle message; a
  table kept earlier is asked again quietly on the next load. Api client: `table(token)`.
- **`useTable()`** → `{ table: TableInfo | null, leave() }`. `TableInfo`: `label` (the store's
  name for it, "Mesa 5"), `ordering` (false = the menu can be browsed, checkout refuses) and
  `reason` (`off` | `closed` | `paused` | null; new reasons may appear). `leave()` is "não estou
  na mesa". The token never reaches store code.
- **`StoreProfile.dineIn`** (optional) — `{ enabled }`: the store takes table orders (its plan
  and its switch). Absent = no.
- **Checkout at a table** (a table set and `dineIn.enabled`): "Seus dados" asks only the name
  (`checkout.AddressForm` gains optional `nameOnly`; no phone, no bag reminder); the delivery
  step ("Mesa") offers one `DeliveryOption` with the new mode `dine_in` ("Na Mesa 5", already
  chosen; the default shows it under "Seu pedido vai para") and "Não estou na mesa"
  (`[data-vendua="table-leave"]`), and syncs `setDelivery({ mode: 'dine_in' })` — no fee, no
  minimum, no address or pin; payment offers `tab` ("Pagar na mesa", on the table's comanda) and
  the store's online methods only (Pix and card when Mercado Pago takes them now) — never cash,
  card on delivery or meal voucher, so no change field — and no encomenda date. The order goes
  as `delivery: { mode: 'dine_in', table: <token> }` with `customer: { name }`. `ERROR_CODES`
  gain `TABLE_NOT_FOUND` (the table is dropped and checkout starts over), `TABLE_ORDERS_OFF`,
  `TABLE_ORDERS_PENDING` (five of the table's orders still wait for the staff) and
  `TABLE_BUSY` (409: the table's comanda changed in that instant — try again), each in
  `ERROR_COPY`; `STORE_CLOSED` / `STORE_PAUSED` read as the table's. With a table kept but QR
  orders off, checkout is the usual one with a note (`[data-vendua="table-note"]`); the sacola
  hides "Calcular entrega" at a table. Without a table nothing changes.
- **Types.** `Cart.delivery.mode`, `CheckoutInput.delivery.mode`, `Order.delivery.mode`,
  `OrderTracking.delivery.mode`, `OrderSummary.mode`, `DeliveryOption.mode` and the
  `setDelivery` argument gain `'dine_in'`; `Order.delivery.table` and
  `OrderTracking.delivery.table` (optional, the table's label); `CheckoutInput.payment.method`
  and `PaymentMethod.id` gain `'tab'`; `CheckoutInput.customer.phone` is optional (left out at a
  table). An override switching on `DeliveryOption['mode']` or `PaymentMethod['id']` meets the
  new values only at a store taking table orders.
- **The order page.** A `dine_in` order walks placed → confirmed → preparing → ready →
  delivered and reads "Servido" at the end (`orderStepLabel`, the new rule `orderStateLabel`;
  `order.Timeline` gains optional `mode`); the default status and tracking pages show the table
  (`[data-part="table"]`, "Na mesa · Mesa 5"), and `tab` reads "Pagar na mesa"
  (`PAYMENT_METHOD_LABEL.tab`).

### The total the shopper saw (Kernel 1.23)

Additive — no storefront edit. The number is Core's; the Kernel only echoes it.

- `CheckoutInput.expectedTotalCents` (optional, integer cents): the total the shopper was shown,
  as Core priced it for the chosen payment method (`GET /cart?paymentMethod=`), never a client
  sum. Core answers 409 `PRICES_CHANGED` (`details.totalCents`) when its total differs; the
  Kernel checkout then re-reads the cart and the method's price before the shopper retries.

### Voice messages and photos in the store chat (Kernel 1.24)

Additive — no storefront edit, no new runtime export. The shopper records a voice message or
sends a photo to the store's assistant (1.18) as on WhatsApp; Core transcribes and reads them
(the Vendedor gets the transcript and the reading). The Kernel only encodes and sends.

- `StoreChat.media` (`{ voice, image }`, absent on an older Core = text only) says what this Core
  takes; `StoreProfile.chat.media` (same shape, optional) answers before the cart session exists
  (the chat isn't read without one). `StoreChatMessage.kind` (`'text' | 'voice' | 'image'`,
  absent = text): a voice message's `body` is its transcript, '' until Core heard it; a photo's
  is its caption ('' when none) — the photo itself isn't served back.
- Client: `api.sendChatMedia(media, { idempotencyKey? })` → `POST /checkout/v1/chat` like
  `sendChat` (starts the cart session when there is none), `media: StoreChatMedia` =
  `{ kind: 'voice', mime, data, seconds? }` | `{ kind: 'image', mime: 'image/jpeg' | 'image/png'
| 'image/webp', data, text? }`, `data` the bytes as base64 (no `data:` prefix), at most 2 MB
  decoded. Core refuses with 413 `PAYLOAD_TOO_LARGE` and 415 `UNSUPPORTED_MEDIA` (now in
  `ERROR_CODES`, both with `ERROR_COPY`) besides the text errors.
- `useStoreChat()` gains `media` (Core's word; text only until it says), `sendVoice(blob,
seconds)` (a `MediaRecorder` blob; its type is the mime) and `sendPhoto(blob, caption?)`.
  Same semantics as `send`: never throws, resolves whether Core took it, and a send that may
  have landed retries with the same Idempotency-Key when called again with the same blob. Over
  2 MB, or a photo that isn't JPEG/PNG/WebP, is refused before sending; `message` words a media
  failure as such ("Foto grande demais. Escolha outra.").
- Slot `system.Chat` gains optional `media`, `onSendVoice(blob, seconds)`, `onSendPhoto(blob,
caption?)` (promises like `onSend`) and `maxVoiceSeconds` (60); a custom slot that ignores
  them stays text-only. The default: a photo button and, while the field is empty and no photo
  is attached, a mic in place of send (only where `MediaRecorder` exists and Core takes voice).
  Recording shows a pulsing dot, the time against the 60 s cap (it sends itself there), discard
  and send; a take under 0.7 s is dropped, and one whose send failed stays to retry. A photo is
  shrunk in the browser (≤ 1600 px, JPEG — which also drops its metadata) and waits as a chip
  with ×; the typed text goes as its caption. A denied mic or an unreadable photo is a short line
  in the error row. Sent messages show "Mensagem de voz" / "Foto" over the transcript or caption.

### The store's own payment methods (Kernel 1.33)

Additive — no storefront edit, no new runtime export. A store may take its own ways to pay
besides the built-in ones: a city's social currency, a local voucher. They are paid on delivery
or at the counter and confirmed by the store, like cash, at par with the real (a discount for
paying with one is a `paymentAdjustments` rule, as for any method).

- `StoreProfile.customPaymentMethods`: `{ id: \`custom_${string}\`, label, instructions }[]`, the
ones the store takes now. `paymentMethods`, `paymentMethodsByMode`, `paymentAdjustments`and`preorder.paymentMethods`name each by its`id`.
- `PaymentMethod.id` and `CheckoutInput.payment.method` gain `` `custom_${string}` ``. The default
  checkout lists the store's own after the built-in ones, `label` its name and `detail` its
  `instructions`; `checkout.PaymentMethods` shows a wallet glyph for them.
- `Order.payment.label`: the name the method had when the order was placed (absent for the
  built-in ones); `payment.instructions` is the store's line. The order page and the success
  screen read `label` before `PAYMENT_METHOD_LABEL`.
- A Kernel before 1.33 never lists them: Core keeps a built-in method on for delivery and for
  pickup, so such a storefront always has one to offer.

### Encomendas past stock and delivery vehicles (Kernel 1.32)

Additive — no storefront edit, no new runtime export.

- `CatalogProduct.preorderWhenSoldOut?: boolean` — sold from stock, by encomenda once it runs out.
  Core sends `stockQuantity: null` for it (no cap: past the stock the cart line is an encomenda,
  `CartItem.requiresPreorder`) and `requiresPreorder: true` at zero stock. A dated order makes it
  an encomenda too, so its `preorderLeadDays` bound `Cart.schedule.dates`.
- `Cart.vehicle?: 'moto' | 'car' | null` — an item only travels by that vehicle; a delivery goes
  by the biggest one (a car carries what a moto does). `CartTotals.vehicleFeeCents?` is the
  store's extra for it, already in `deliveryFeeCents`; free delivery and a free-delivery coupon
  waive the trip, not the extra. The default summary (`checkout.Summary`) says "Entrega de carro"
  / "Entrega de moto".

### Replies said out loud in the store chat (Kernel 1.31)

Additive — no storefront edit, no new runtime export. When the shopper sends a voice message and
the merchant has voice replies on, the Vendedor's answer (its text, never a card) also has a sound,
made by Core's voice (ADR 0048) the first time it's played and kept with the message.

- `StoreChatMessage.audio?: boolean` — the reply has a sound; `body` is still its text. Absent =
  text only (an older Core, a typed message, voice replies off, or no voice on this Core).
- Client: `api.chatAudio(messageId)` → `GET /checkout/v1/chat/messages/:id/audio` with the cart
  session's Bearer, an MP3 `Blob`. 404 `NOT_FOUND` (not one said out loud, or another session's),
  503 `SPEECH_UNAVAILABLE` (in `ERROR_CODES`, with `ERROR_COPY`), 429 `RATE_LIMITED`.
- `useStoreChat()` gains `loadAudio(messageId)`: the blob, or null when there's none right now;
  never throws.
- Slot `system.Chat` gains optional `onLoadAudio(messageId)`; a custom slot that ignores it stays
  text. The default: "Ouvir" under such a reply, fetched on the first tap ("Carregando…"),
  "Pausar" while playing, "Áudio indisponível" when there's none (a tap tries again); one plays at
  a time, closing the chat stops it, and the answer to a voice message just sent from this chat
  plays by itself once. A browser that only plays from a tap keeps the sound: the next tap plays it.

### Street suggestions while the address is typed (Kernel 1.28)

Additive — no storefront edit, no new runtime export. As the shopper types in "Rua", the checkout
asks `api.places(q)` → `GET /storefront/v1/places?q=` (`{ places: PlaceSuggestion[] }`; under 3
characters asks nothing) after a 300 ms pause, and only for typing: a street filled from a CEP or
a saved address asks nothing. Core searches OpenStreetMap through Photon, the store's own area
first, at most 5. `checkout.AddressForm` gains optional `streetSuggestions` (`id`, `label`
"Rua Barão de Jaguara", `detail` "Ponte Preta, Campinas – SP") and `onPickStreet(id)`. Picking
fills the street, and the bairro and number only when empty (the CEP is left as typed: OSM's can
be the whole city's), and under distance pricing opens the map on that street; the geocoder then
moves it only to a closer answer. The shopper still confirms the door. The default is an ARIA 1.2
combobox (arrows, Enter, Escape; a tap) with "© OpenStreetMap" under the list.

### Minimum order and payment methods per mode (Kernel 1.27)

Additive — no storefront edit. A store sets pickup's minimum apart from delivery's (none at all,
say) and turns a payment method off for delivery or for pickup (Loja › Entrega e retirada,
Pagamentos). Core enforces both at checkout (`ORDER_MIN_NOT_MET`, `PAYMENT_METHOD_UNAVAILABLE`).

- `StoreProfile.minOrderCents` is delivery's (a zone may ask more); `pickupMinOrderCents`
  (optional, 0 = none) is pickup's. Absent on an older Core: pickup's is `minOrderCents`.
- `StoreProfile.paymentMethodsByMode` (`{ delivery: string[]; pickup: string[] }`, optional):
  `paymentMethods` less the ones off for that mode, never empty. Checkout offers the chosen
  mode's and moves the choice when it isn't among them; a table keeps its own list.
- `CartTotals.minOrderCents` / `belowMinOrder` are the cart's mode's, delivery's before one is
  picked. `CartTotals.belowEveryMinOrder` (optional) indicates that neither mode meets its
  minimum (absent = `belowMinOrder`). With a shared minimum, `CheckoutButton` uses this flag
  to decide whether to block. With separate minimums, checkout shows and checks the selected
  mode's minimum on Entrega. `checkout.Summary` receives `showMinOrder: false` in that case.

### "O de sempre" (Kernel 1.26)

Additive — no storefront edit, no new runtime export. A store may remind a shopper who asked of
their usual order from its own WhatsApp: at most once a week, a week or more after their last
order, under a daily ceiling the merchant sets, and SAIR stops it.

- `StoreProfile.usualReminder` (optional; true only while the store sends it and its WhatsApp is
  linked).
- Client: `api.usualReminder(orderId)` → `POST /checkout/v1/usual-reminder` with the order's own
  credential (the session that placed it), after the order exists; Core takes the phone and name
  from that order, never from the call. `api.cancelUsualReminder(orderId)` → `DELETE`. Both
  resolve `{ on }`. New `ERROR_CODES` entry: `ORDER_REQUIRED` (409, no order placed by that
  session); `REMINDER_OFF` (409) and `INVALID_PHONE` (422) as for the bag reminder.
- Checkout's "Seus dados", with a valid phone and the profile flag, adds an unticked "Me lembre
  do meu pedido de sempre (no máximo 1 mensagem por semana)" (`[data-vendua="usual-reminder"]`,
  the same `.v-check.v-reminder` look). Ticked, the consent is sent once the order is placed; a
  refusal is quiet and never touches the order.
- The reminder itself is a link to the store with the usual bag ready (`?cart=CODE`, the shared
  bag of 1.21): re-added at today's prices, unavailable lines reported as for any shared bag.

### The kitchen right now: `StoreProfile.fulfillment` (Kernel 1.26)

Additive — no storefront edit, no new runtime export. Core's Freio automático keeps a queue of the
kitchen; the storefront shows its times instead of the configured ones.

- `StoreProfile.fulfillment` (optional): `{ pickupMinutes, deliveryExtraMinutes, level,
deliveryPausedUntil }`. `level` is `normal | busy | full | pickup_only` (new values may appear);
  `deliveryPausedUntil` is an ISO time while delivery is paused, else null.
- `deliverySummary` `(store, zones, now?)` uses it: `pickup.prepMinutes` is `pickupMinutes`, each
  zone ETA gains `deliveryExtraMinutes`, and `delivery.pausedUntil` is set while the pause lasts
  (null once it's past `now`). `deliveryWords` `(summary, currency?, timeZone?)` adds `paused`
  ("entregas voltam às ~19:40"). `useDeliverySummary` re-renders when a pause ends.
- `sdk:delivery-eta` says "Entregas voltam às ~19:40" while paused. Checkout disables Entrega
  then (detail "voltam às ~19:40") unless the order is an encomenda for a date. New
  `ERROR_CODES` entry: `DELIVERY_PAUSED` (409, `details.until`), for a checkout that raced it.

### Festa calculada (Kernel 1.26)

Additive — no storefront edit. A store whose owner set up party kinds in the admin (Cardápio ›
Festa) gets a party calculator: guests and picks in, Core's quantities out, an ordinary cart.

- `/festa` — the calculator page (`data-vendua-page="party"`): the store's party kinds, adults and
  children, a choice per group (up to the group's `maxChoices`), then Core's quote, one line per
  product with its reason ("300 de 600 salgados · 3 × 100"), and "Colocar na sacola". A store's
  own `page:festa` keeps the path, and this page isn't mounted.
- New block `sdk:party-cta` (category `promo`; settings `title`, `text`, `cta`; schema `partyCta`
  in `@vendua/kernel/sdk-catalog`): a card to `/festa`, nothing while the store has no party kind.
  Template migration `2026-10-party-cta-on-home` places it in the home page's first area
  accepting `promo` blocks.
- Client: `api.partyProfiles()` → `GET /storefront/v1/party` (`{ profiles: PartyProfile[] }`);
  `api.partyQuote(input)` → `POST /checkout/v1/party/quote` (`{ quote: PartyQuote }`, nothing
  written); `api.buildPartyCart(input)` → `POST /checkout/v1/cart/party` (`{ cart, quote, report }`:
  the cart's lines give way to the party's; `report.skipped` as for a shared bag), also
  `useCart().mutations.buildParty` (optional on `CartMutations`). New types `PartyProfile`,
  `PartyInput`, `PartyQuote`.
- `Cart.party` (`{ profileId, adults, children }`, optional): a party cart is an encomenda,
  `schedule.required` is true. A day at the store's ceiling leaves `schedule.dates`.
- New `ERROR_CODES`: `INVALID_PARTY` (422, `details.field`, `details.groupId`), `PARTY_TOO_BIG`
  (422, a line past 99 sales, `details.productId`), `DATE_FULL` (409 at checkout, the date or a
  group's pieces a day are full; `details.date`, `details.groupId`).

### Plano semanal (Kernel 1.26)

Additive — no storefront edit. A store with its WhatsApp connected and weekly plans set up in the
admin (Cardápio › Planos) offers them: a shopper picks a basket, says yes at checkout, the store's
WhatsApp confirms the number (ASSINAR), and Core places each week's order itself, `lead_days`
before its date, priced then. PULAR skips a week, CANCELAR PLANO ends it.

- `/planos` — the plans page (`data-vendua-page="plans"`): each plan's lines, its day and Core's
  sum at today's prices, and "Quero este plano" (the bag becomes the plan, then the cart). A
  store's own `page:planos` keeps the path, and this page isn't mounted.
- New block `sdk:plans-cta` (category `promo`; settings `title`, `text`, `cta`; schema `plansCta`
  in `@vendua/kernel/sdk-catalog`): a card to `/planos`, nothing while the store offers no plan.
  No template migration places it: the merchant adds it, or shares the link.
- Client: `api.plans()` → `GET /storefront/v1/plans` (`{ plans: ShopperPlan[] }`; `[]` when the
  store can't text its shoppers or take Pix); `api.buildPlanCart(planId)` → `POST /checkout/v1/cart/plan`
  (`{ cart, report }`), also `useCart().mutations.buildPlan` (optional on `CartMutations`). New
  type `ShopperPlan`.
- `Cart.plan` (`{ id, name, weekday }`, optional): the plan's first week is an encomenda,
  `schedule.required` is true, and a plan with a `weekday` offers only that weekday's dates. A
  plan is paid by Pix, week by week: `schedule.paymentMethods` is `['pix']`, and checkout refuses
  another method with `PAYMENT_NOT_ALLOWED` (422, `details.allowed`). Each week's Pix code goes
  out in the store's WhatsApp with the order (or the order page, with Mercado Pago).
- `CheckoutInput.subscribe` (optional boolean): the shopper's yes to `Cart.plan`. Checkout shows
  it ticked (`[data-vendua="plan-subscribe"]`) on the payment step; unticked, the order is just an
  order.
- New `ERROR_CODES`: `PLAN_NOT_FOUND` (404, the plan left or the store can't text),
  `PLAN_NOT_ALLOWED` (422, a table order, `details.field`).

### Sinal: an encomenda's date locked by Pix (Kernel 1.26)

Additive — no storefront edit. A store that asks for a sinal (Loja › Encomendas: a share from 5
to 90%, for every party and optionally for encomendas from an amount) splits such an order in
two parts: the sinal, paid by Pix to lock the date, and the rest, paid by Pix before the date or
at the door. Core computes both, and they always add up to the total.

- `Cart.sinal` (`{ percent, policy }`, optional): the store asks this cart for a sinal once it is
  an encomenda (a date picked, or required). `CartTotals.depositCents` / `balanceCents` are the
  two parts of this total (`api.cart(method)` prices them too). With a date, checkout takes only
  Pix: another method is `PAYMENT_NOT_ALLOWED` (422, `details.allowed`), and
  `schedule.paymentMethods` is `['pix']` when the date is required. `policy` is the store's own
  cancellation words, shown as the store's (Venduá states no rule).
- Checkout's payment step shows the parts and the store's words (`[data-vendua="checkout-sinal"]`)
  and the button reads "Confirmar · sinal de R$ X".
- `Order.payment.sinal` (`OrderSinal`: `depositCents`, `balanceCents`, `depositPaidAt`,
  `depositVia`, `balancePaidAt`, `balanceVia`, `policy`): `payment.status` stays `pending` until
  both parts are paid, and `payment.pix` is the part due now. With Mercado Pago, `api.payOrder`
  makes the sinal's Pix first, then the rest's; the order page doesn't make the rest's Pix by
  itself, the shopper asks for it ("Pagar o restante por Pix"). The page shows both parts
  (`[data-vendua="order-sinal"]`), and the `checkout.PixPayment` / `checkout.PaymentStatus`
  amounts are the part due.

### A Pix order paid from the store's WhatsApp link (Kernel 1.26)

- `OrderTracking.payment` (`TrackingPayment`, optional; null for other methods): `status`,
  `online`, `dueCents` (what is due now, 0 once paid), `pix` (`copyPaste`, `expiresAt`) and a
  sinal's parts (`depositCents`, `balanceCents`, `depositPaid`, `balancePaid`). Nothing about the
  shopper: the copia e cola carries the store's key and the amount.
- `api.payTracked(id, { deviceId? })` → `POST /checkout/v1/orders/:id/pay` with the link's
  credential: the online Pix Core makes (or the live one), `{ order: OrderTracking, next }`. A
  card order answers 401 `SESSION_REQUIRED`; a paid order, a closed one or a store's own Pix,
  409 `PAYMENT_NOT_REQUIRED`.
- The tracking page shows the code (`checkout.PixPayment`) or "Pagar com Pix"
  (`[data-vendua="tracking-pay"]`), and a sinal's parts.

### Where an order came from: `?ref=` (Kernel 1.26)

Additive — no storefront edit, no new export. A link with `?ref=CODE` (`^[a-z0-9]{6,12}$`: a
Status do dia post, the bag card) is remembered for the tab (sessionStorage `vendua.ref`) on
first load and sent as `ref` with `api.checkout`; Core keeps it on the order and counts each
post's orders. Anything else in `ref` is ignored, never an error, and the address is left as it is.

### Timed promotions and "a partir de" (Kernel 1.13)

Additive — no storefront edit, no new runtime export. Money stays Core's.

- `CatalogProduct.fromPriceCents` (display-only): the cheapest configured unit, set only when
  above `basePriceCents`. Show "a partir de" it instead of the base price; never compute it.
- `CatalogProduct.promoLabel`: the product has a timed promotion, e.g. "Seg a sex, 18h–20h".
  Inside a window `basePriceCents` is already the promotion's price and `compareAtPriceCents`
  the regular one; outside, the regular price and no "de" price.
- The catalog response's optional `nextChangeAt` (ISO instant): when a promotion or a
  product's hours next start or end. `useCatalog` re-reads the catalog and open product pages
  then; a custom catalog reader should do the same.

### Catalog model gaps (Kernel 1.12)

Additive — no storefront edit, no new runtime export. Money stays Core's: the Kernel shows
Core's numbers and labels Core's rules, it never prices options or payment methods itself.

- Promo price: `CatalogProduct.compareAtPriceCents` (display-only; `basePriceCents` is what the
  shopper pays). The default `catalog.ProductCard` and `sdk:purchase-panel` strike it through
  (`<s>` with visually hidden "de"/"por") only when it is above the price; the card link's
  label reads "de … por …".
- Option quantity: modifiers carry `maxQty` (1 = a toggle), `description` and `imageUrl`;
  groups carry `pricingRule` (`ModifierPricingRule`: `sum`, `average`, `most_expensive`).
  `catalog.ModifierPicker` gains optional `quantities` (units per picked option) and
  `onQtyChange(groupId, modifierId, qty)`; old overrides keep `value`/`onChange` and still
  work. A group's min/max count units. `sdk:purchase-panel` clamps each option to its `maxQty`
  and to what the group's `maxSelect` leaves, and sends the units with the add:
  `api.addItem(…, comboSelections?, modifierQty?)`, `useCart().mutations.add(…,
comboSelections?, modifierQty?)` and `AddToCart`'s `modifierQty` prop (only units above 1 go to
  Core, as `modifiers: [{ id, qty }]`). The add button shows its `base × qty` price only while no
  picked option changes the price — Core prices the line (rule × units) and the sacola shows it.
  `CartItem.modifiers[].qty`, `CartItem.modifierQty`, `OrderItem.modifiers[].qty` and
  `ImportLine.modifiers` carry the units; cart and order lines read "2× Calda".
- `CatalogCategory.description`: `sdk:catalog-grid` shows it under the category heading.
- Payment methods: `'meal_voucher'` ("Vale-refeição", paid on delivery) joins
  `PaymentMethod.id` / `CheckoutInput.payment.method`. `StoreProfile.paymentAdjustments`
  (`PaymentAdjustment`: signed `percentBps` / `fixedCents`) labels each method in
  `checkout.PaymentMethods` through the new optional `PaymentMethod.adjustment` (`label` like
  "−5%" or "+R$ 1,50", `kind` discount | surcharge | mixed). On the payment step the checkout
  asks Core for the cart priced with the chosen method (`api.cart(paymentMethod?)` →
  `GET /checkout/v1/cart?paymentMethod=`); `CartTotals.paymentAdjustmentCents` is its own
  summary line (hidden at 0) and the confirm button carries Core's total (none while a method
  with a rule is being priced). `checkout.Summary` gains optional `paymentLabel`;
  `order.Items` gains optional `paymentAdjustmentCents` and `paymentLabel`
  (`Order.paymentAdjustmentCents`). `api.quote` / `useDeliveryQuote().quote` accept
  `paymentMethod` (then `QuoteResult.totals`) and answer `zoneKind`.
- Delivery zones: `DeliveryZone.kind` may be `'polygon'` with `polygon: [lat, lng][]`; the
  checkout offers "Usar minha localização" when any radius or polygon zone exists.

## Rules and display helpers (Kernel 1.14)

One implementation of every presentation rule over Core's fields, in `@vendua/kernel/rules`
(pure) and re-exported from `@vendua/kernel`. Core still decides anything that needs the clock,
the zones, the stock ledger or money; a rule returns the _decision_, and the pt-BR words are a
separate function a store may skip for its own voice. Additive — no storefront edit.

**Format** (`rules/format.ts`)

- `LOCALE` — `'pt-BR'`, the default locale of every formatter.
- `formatCents` `(cents, currency?, locale?)` — money (moved here; same function as before).
- `formatCentsParts` `(cents, currency?)` — `{ symbol, amount, symbolFirst }` for a split price.
- `formatDateTime` `(iso, timeZone?)` — `sáb., 26 set., 18:00` (ui-defaults' `dateTime`).
- `formatTime` `(iso, timeZone?)` — `18:00` (ui-defaults' `time`).
- `formatDay` `(date)` — `sáb., 26 set.` for a store-local `YYYY-MM-DD` (ui-defaults' `dayLabel`).
- `formatWhen` `(iso, timeZone, now?)` — the next-instant phrase: `hoje às 18:00`, `amanhã às 09:00`, `sáb às 09:00`, `12/10 às 09:00`.
- `localNow` `(timeZone, now?)` — the store's wall clock: `{ date, weekday, minutes }`.
- `plural` `(n, one, many)` — the word for `n` (only 1 is singular).
- `foldText` `(s)` — accent- and case-blind text for matching.
- `interpolate` `(text, vars)` — `{key}` placeholders filled; a missing value reads as nothing.
- `countdown` `(to, now)` — `29:41` until a deadline.
- `MEDIA_WIDTHS` / `mediaSrcSet` `(src, widths?)` — Core's resized copies of an upload, as a srcset.

**Price and card** (`rules/price.ts`, `rules/card.ts`)

- `priceDisplay` `(product)` — `{ form: 'plain' | 'from' | 'promo', cents, struckCents, promoLabel }`: from-price above the base wins and is never struck; else a "de" price above the base.
- `priceWords` `(display, currency?)` — `a partir de R$ 22,90` / `de R$ 24,00 por R$ 18,00` / `R$ 18,00`.
- `MAX_LINE_QTY` — 99, the most units one line takes.
- `cardState` `(product, stockLeft)` — `{ soldOut, scheduleLabel, stockLeft, allInBag, lowStock, canQuickAdd, maxQty, badge }`; low stock is Core's (`lowStock`, or `lowStockThreshold` on the stock the bag leaves); badge priority sold-out > all-in-bag > low-stock > preorder.

**Menu** (`rules/menu.ts`)

- `arrangeMenu` `(categories, { query?, dietary? })` — search, empty categories dropped, sold out last within a category; 1.21: `dietary` keeps products stating every tag.
- `matchProduct` `(product, categoryName, query, dietary?)` — the search rule: name, description or category name, accents ignored; 1.21: or a stated diet, and every `dietary` tag.

**Diet and allergens** (`rules/dietary.ts`, Kernel 1.21)

- `DIETARY_LABEL` — Core's tags in words, in badge order (`sem_gluten` → `Sem glúten`).
- `DIETARY_FILTERS` — the diets a shopper narrows the menu to (`vegano`, `vegetariano`, `sem_gluten`, `sem_lactose`).
- `dietaryBadges` `(product)` — `{ tag, label, kind }[]` for the known tags: diets, then spicy, then allergens.

**Hours and status** (`rules/hours.ts`)

- `hoursRows` `(hours, now?)` — the weekly table, Monday first, same-hours days folded (`Seg – Sex`, `Todos os dias`), closed days included, `today` in the store's zone.
- `todayHours` `(hours, now?)` — today's windows, a special day (`hours.specialDays`) first.
- `statusHint` `({ status, closesAt?, resumesAt? })` — `open-until` / `opens` / `paused-until` / `open` / `closed` / `paused`; a time only when Core served one.
- `statusWords` `(hint, timeZone, now?)` — `Aberto até 18:00`, `Abre amanhã às 09:00`, `Pausado até 14:30`, `Fechado`.
- `takesOrders` `(status, store, items)` — 1.16: Core's checkout gate. Open takes any cart, paused none; closed takes a cart only when every line `requiresPreorder` and `store.preorder.whileClosed` is on (a Core without the flag takes any cart while closed).

**Delivery** (`rules/delivery.ts`)

- `zoneFeeFloor` `(zone)` — the least a zone charges: Core's `minFeeCents` (a per-km zone costs at least one km), else the zone's flat fee.
- `deliverySummary` `(store, zones, now?)` — `{ delivery: { etaMin, etaMax, fee: { form, cents }, freeOverCents, minOrderCents, minOrderVaries, pausedUntil } | null, pickup: { prepMinutes } | null }` (1.26: the live kitchen when `store.fulfillment` is set).
- `deliveryWords` `(summary, currency?, timeZone?)` — `{ fee, eta, minOrder, freeOver, paused }`: `entrega a partir de R$ 5,00`, `30–50 min`, `entregas voltam às ~19:40`.

**Links** (`rules/links.ts`)

- `KERNEL_PATHS` — also here (pure), unchanged.
- `DEFAULT_PATHS` — every route with no `paths` in the config (`/cardapio`, `/produto/:slug`, the Kernel's pages).
- `resolvePaths` `(config)` / `productHref` `(config, slug)` / `catalogHref` `(config)` — the store's routes.
- `productAnchor` `(slug)` — `produto-<slug>`, the catalog's deep-link id (the Kernel scrolls to `#produto-<slug>`).
- `absoluteUrl` `(base, path)` — an absolute link (share, QR, JSON-LD) from `StoreProfile.publicUrl`.
- `whatsappDigits` `(raw)` / `whatsappUrl` `(raw, text?)` — Core's normalisation (country code 55) and the `wa.me` link.
- `instagramHandle` `(raw)` / `instagramUrl` `(raw)` — the bare handle from any form, and the profile link.
- `phoneDisplay` `(digits)` — `(22) 98179-5040` (no-break space after the area code).
- `contactLinks` `(store, text?)` — `{ whatsapp: { href, display } | null, instagram: { href, handle } | null }`; open them in a new tab.

**Phone and CEP** (`rules/phone.ts`)

- `digitsOf` `(s)` / `phoneKey` `(s)` — digits; national digits (Core's phone key).
- `isValidPhone` `(s)` — 10–11 digits, or 12–13 starting with 55.
- `maskPhone` `(s)` / `maskCep` `(s)` — progressive input masks `(22) 98179-5040`, `00000-000`.
- `isValidCep` `(s)` — 8 digits.

**Notices** (`rules/notices.ts`)

- `noticeSeverity` `(notice)` / `noticeLinks` `(notice)` — the forward-compatible severity and links (moved from ui-defaults).
- `isBlocking` `(notice)` — blocks the page (blocking severity or an emergency).
- `visibleNotices` `(notices, now?)` — the ones inside their window.

**Orders and payment** (`rules/orders.ts`)

- `ORDER_STATE_LABEL` / `TERMINAL_ORDER_STATES` — order states in words; the ones that end it.
- `orderPath` `(mode)` — `placed → confirmed → preparing → ready → [out_for_delivery →] delivered`.
- `orderProgress` `(order)` — `{ steps, current, terminal, outcome }` along the order's path.
- `orderStepLabel` `(state, mode)` — a step's short name (`Preparo`, `A caminho`, `Retirado`; 1.22: `Servido` for `dine_in`).
- `orderStateLabel` `(state, mode?)` — 1.22: `ORDER_STATE_LABEL` for the order's mode (a `dine_in` order `delivered` reads `Servido`).
- `PAYMENT_METHOD_LABEL` (alias `PAYMENT_LABEL`), `PAYMENT_METHOD_ORDER`, `PAYMENT_METHOD_DETAIL` — methods in the shopper's words, in checkout order.
- `PAYMENT_STATUS_LABEL` — an online payment's status in words.
- `REFUNDED_PAYMENT_STATUSES` — the payment statuses where money went back (`refunded`, `partially_refunded`).
- `PIX_KEY_LABEL` — a Pix key's type in words (`chave aleatória`).
- `adjustmentKind` `(a)` / `adjustmentShort` `(a, currency?)` / `adjustmentText` `(a, currency?)` — a method's discount/surcharge: `discount`, `−5%`, `5% de desconto`.
- `lineSummary` `(item, currency?)` — a line's options and kit picks: `2× Calda (+R$ 2,00), Granulado`.

**Errors and coupons** (`rules/errors.ts`)

- `ERROR_COPY` / `errorCopy` `(code)` — default pt-BR `{ title, body? }` per Core error code.
- `couponMessage` `(code, details?, currency?)` — a coupon's refusal in words (`Faltam R$ 12,00 para usar este cupom.`).
- `COUPON_REASON` — coupon code → message (ui-defaults' name); `isCouponError` `(code)` — the code is about the coupon.
- `changeMessage` `(details?, currency?, changeForCents?)` — Kernel 1.17: Core's `INVALID_CHANGE` in words, with `details.minCents` (`O troco precisa ser para um valor igual ou maior que o total, R$ 47,00.`); Kernel 1.18: with `details.maxCents` (Core's cap) and a typed amount above it, `O troco pode ser para até R$ 10.000,00.` (both bounds named when the amount isn't passed).

**Options and kits** (`rules/modifiers.ts`) — Core counts a group's min/max in units and
refuses an add that breaks them; these say the same before the add.

- `modifierUnits` `(group, picks)` — units picked in an option group (`picks`: units per picked option id; a toggle is 1).
- `groupMissing` `(group, units)` — a required group short of `max(1, minSelect)`.
- `groupFull` `(group, units)` — the group takes no more (`maxSelect` reached).
- `modifierMax` `(group, modifierId, picks)` — the most units of one option now: its `maxQty` and what `maxSelect` leaves.
- `groupHint` `(group)` — `obrigatório`, `escolha 1–3`, `opcional`, `até 3`.
- `slotUnits` `(slot, selections)` / `slotMissing` `(slot, units)` / `slotFull` `(slot, units)` — a kit slot's picked units, units still needed (0 = complete), and whether it takes more.
- `slotHint` `(slot)` — `escolha 2`, `escolha de 1 a 3`.

**QR and copy** (`rules/qr.ts`, `rules/copy.ts`)

- `qrMatrix` `(text)` / `qrSvgPath` `(matrix, quiet?)` / `qrSvg` `(text, opts?)` — the dependency-free QR encoder; `qrSvg` is a standalone SVG document.
- `DEFAULT_VOCABULARY` / `vocabularyOf` `(store)` — `itemSingular`, `itemPlural`, `bag`, `cta`: the store's words over the defaults.

**Hooks** (main entry only)

- `useCardState` `(product)` — `cardState` with the stock the bag leaves.
- `useMenu` `({ query? })` — `arrangeMenu` over `useCatalog` `()`, plus `count`.
- `useStoreStatus` `()` — `{ status, closesAt, resumesAt, hint, label, timeZone, loading }`; reads the store again when Core's moment passes.
- `useStoreHours` `()` — `{ rows, today, timeZone }`.
- `useDeliverySummary` `()` — `deliverySummary` over the store and its zones, plus `loading`.
- `useMoney` `()` — `(cents) => string` in the store's currency.
- `useLinks` `()` — `{ product(slug), catalog, anchor(slug), absolute(path), contacts }` (`absolute` uses `publicUrl`, else this page's origin).
- `useCopy` `()` — `{ vocabulary, interpolate(text) }` with `{store}` and `{city}`.
- `useCartCount` `()` — units in the open bag.
- `useCoupon` `()` — `{ coupon, discountCents, apply, remove, pending, message, error, reason }`; never throws.
- `useCouponCheck` `()` — `{ check(code), result, pending, message, error }` (Core validates without applying).
- `useLineQuote` `(product, picks, qty)` — Core's price for a configured line, debounced: `{ quote, pending, error }` (`error` is the code, never thrown).
- `usePixTimer` `(expiresAt)` — `{ expired, msLeft, label }` on the shopper's clock.
- `useReducedMotion` `()` — the system's reduced-motion setting, live.
- `useScrollSpy` `(ids, { offset?, rootMargin? })` — which id is being read (IntersectionObserver).

**Components** (main entry only; parts are Contract surface)

- `ProductPrice` — `{ product, className? }`: Core's price as decided by `priceDisplay`; `[data-vendua="product-price"]` with `data-form`, parts `price`, `struck`, `amount`, `from`, `promo`.
- `ProductImage` — `{ product, sizes?, priority?, fallback?, width?, height?, alt?, className? }`: `Img` with Core's srcset, `data-vt-src="product:<slug>"`, `fallback` with no photo or on error.
- `QrCode` — `{ value, size?, dark?, light?, title? }`: an inline SVG (`[data-vendua="qr-code"]`).

**Core fields and client** — `StoreProfile` gains optional `closesAt`, `publicUrl` and
`hours.specialDays` (`SpecialDay`); `SurfacesEnvelope`/`StateEnvelope` `store` gain `closesAt`
and the edge's `SurfacesEnvelope` gains `meta` (`StoreMeta`). `DeliveryZone` gains optional
`minFeeCents` — the least any address in the zone pays before free-delivery thresholds, from
Core's fee formula (a per-km zone: its fee plus the first km); clients read it, never recompute
it. `useCart().mutations.addLine` (and `api.addLine`) answer Core's `added` (`AddedLine`: the
units added and their price) — what analytics should count; `CartMutations.addLine` is optional
in the exported type, so a store's own `CartMutations` needn't implement it;
`api.quoteLine(slug, { qty, modifiers?, comboSelections? })` (`LinePicks`
→ `LineQuote`) is `useLineQuote`'s read.

**Slot props** — `StoreTime` (`timeZone?`) on `system.PauseNotice`, `system.StoreClosedNotice`,
`order.StatusPage`, `order.Timeline`, `checkout.SuccessPage`, `checkout.PixPayment`,
`customer.LoyaltyCard`; `StoreMoney` (`currency?`) on `checkout.DeliveryOptions`,
`checkout.PaymentMethods`; `StoreWords` (`vocabulary?`) on `cart.Drawer`, `cart.LineItem`,
`checkout.Summary`, `checkout.EmptyCart`, `catalog.ProductCard`, `order.Items`. Optional: a
default formats with them when given. The Kernel passes them: the store's zone, its currency and
`vocabularyOf(store)`.

**Vocabulary phrases** — `Vocabulary` (from `vocabularyOf` / `useCopy`) also carries the bag
word with its article, since pt-BR nouns have a gender: `inBag` (`na sacola` / `no carrinho`),
`toBag` (`à sacola` / `ao carrinho`), `ofBag` (`da sacola` / `do carrinho`), `yourBag`
(`Sua sacola` / `Seu carrinho`). They follow the store's `bag` (feminine when it ends in "a")
unless `store.vocabulary` sets them; the default `cta` follows too (`Adicionar ao carrinho`).

**The Kernel's own defaults decide through these rules** (behaviour changes, no API change):

- `sdk:purchase-panel`'s add button shows Core's price for the configured line
  (`useLineQuote` → `lineTotalCents`, `[data-part="add-price"][data-state="quote"]`) — for
  options, kits and quantities alike — and only once Core priced exactly the current picks and
  quantity: while the quote is on its way the part is empty with `data-state="pending"`, and
  with choices missing or the line refused it is empty with `data-state="none"`. It never shows
  one unit's price for the line nor multiplies `basePriceCents`. A combo says "a partir de"
  only from Core's `fromPriceCents`.
- `AddToCart`'s `add_to_cart` event carries `value` = Core's `added.lineTotalCents` (absent when
  Core doesn't send `added`) — no longer `basePriceCents × qty`.
- `sdk:stock-counter` reads low stock as Core does (`cardState`: `lowStock`, or
  `lowStockThreshold` on what the bag leaves); its `threshold` setting is kept for saved
  templates and ignored. `sdk:delivery-eta` words `deliverySummary` ("Entrega a partir de
  R$ 1,50 · 30–50 min"): a per-km zone is never "grátis". The checkout's delivery option uses
  the same summary.
- Catalog cards: `quickAdd` follows `cardState.canQuickAdd` — absent when every unit is already
  in the bag (it was a locked button); search, empty categories and sold-out ordering are
  `arrangeMenu`.
- Document title and meta per page: template pages `name — tagline` (or the name), the product
  page `<product> · <store>` with the product's description, the Kernel's pages `Sacola · <store>`
  (the store's bag word), `Finalizar pedido · <store>`, `Pedido #<n> · <store>`,
  `Meus pedidos · <store>`. `<meta name="description">`, `og:title` and `og:description` are
  updated when the page has them (never added). A page whose title isn't known yet keeps the
  current one.
- Notices: `SystemSurfaces` and `SurfaceRegion` show only notices inside their
  `startsAt`/`endsAt` window (`SurfaceRegion` showed expired ones), blocking by `isBlocking`.
- A `#hash` (e.g. `#produto-<slug>`) scrolls smoothly unless the shopper asked for reduced
  motion, and its element carries `data-target` for ~2 s (style the highlight with
  `[data-target]`).
- Copy that named the bag or items (`CartTrigger`'s label, toasts, the share sheet, reorder
  notes) uses the store's vocabulary.

**`@vendua/kernel/sdk-catalog`** (pure data, no React) serves the SDK sections and blocks
above as schemas: `SDK_SCHEMAS` (all of them, in the table's order) and each by name —
`pageContent`, `header`, `footer`, `announcementBar`, `headerCart`, `bagBar`, `purchasePanel`,
`catalogGrid`, `productList`, `storeStatus`, `richTextSection`, `stockCounter`, `notifyMe`,
`promoBadge`, `deliveryEta`, `pixInfo`, `loyaltyTeaser`, `recentOrder` (1.21) — and `catalogOf` `(schemas)` (the
catalog the artifact manifest publishes). Since 1.14 it also exports `DEFAULT_TEMPLATES` (what a
page renders with no template), `resolveSettings` `(schema, raw)` (the settings coercion the
Kernel renders with), `PREVIEW_QUERY_PARAM` and `PREVIEW_MESSAGE` (the editor-preview protocol
below), and SDK section schemas carry `title` (the merchant's name for it) and `addable`. Its
runtime exports are frozen like the main entry's.

### Editor preview (Kernel 1.4)

Not an export: a storefront loaded inside a frame with `?vendua-preview=1` listens for
`{ type: 'vendua:preview', templates?, tokens?, selected? }` from its parent — since Kernel 1.8
only when the parent's origin is `StateEnvelope.adminOrigin`, and it stays inert until Core
reports one — renders those
draft templates and tokens over the live ones (each validated like Core does), outlines
`selected`'s section and posts `{ type: 'vendua:preview-select', id }` when a section is
tapped. It announces itself with `{ type: 'vendua:preview-ready', tokens, paths, templates,
schemas }` (the tokens in force, the store's routes and, since 1.29, what each page renders when
Core has no template for it — the build's own over `DEFAULT_TEMPLATES` — and the store's own
`store:*` section and block schemas by type, as JSON; posted only to that origin) and sends no
analytics. The merchant admin's Aparência editor is the only caller.

## Styling API (Contract surface)

Three layers, in order of preference (17 — styling API):

1. **Tokens** — `--v-color-*`, `--v-font-*`, `--v-radius-*`, `--v-space-*`,
   `--v-motion-*` from `tokens` (store data in Core; since 1.10 live at the next page load
   through the edge-injected state, with no rebuild).
2. **Variants** — the `variant` setting on each SDK section.
3. **Parts** — `[data-part="…"]` inside `[data-section="sdk:…"]`, `[data-block="sdk:…"]`
   or a `[data-vendua="…"]` root, plus these custom properties:
   `--v-notice-radius`, `--v-btn-radius`, `--v-btn-padding`, `--v-card-radius`,
   `--v-card-media-ratio`, `--v-card-gap`, `--v-grid-min`, `--v-grid-gap`,
   `--v-section-pad`, `--v-page-max`, `--v-purchase-panel-gap`,
   `--v-purchase-panel-media-ratio`, `--v-announcement-bg`, `--v-announcement-fg`,
   `--v-header-height`, `--v-focus`; since 1.25 `--v-banner-bg` / `--v-banner-fg` (the notice
   strip over the header) and `--v-footer-bg` / `--v-footer-fg` (`sdk:footer`); since 1.37
   `--v-btn-lip` and `--v-btn-lip-quiet` (the tactile lower edge of primary and secondary buttons).

Parts added in Kernel 1.12: `compare-at` (the struck "de" price, in the product card's and
`sdk:purchase-panel`'s `price`), `category-description` (`sdk:catalog-grid`), and inside
`[data-vendua="modifier-picker"]` `pricing-rule`, `option-image`, `option-description` and
`option-qty` (a `modifier` with units is `data-kind="qty"`); in the checkout
`[data-part="adjustment"]` (a payment option's rule, `data-kind` discount | surcharge | mixed)
and `payment-adjustment` (the summary line; also in `[data-vendua="order-items"]`), and `pricing-note` (the "calculando o total" line under the confirm button while Core prices a method with a rule; confirm stays disabled until it answers).

Parts added in Kernel 1.17: in the checkout's payment options `[data-part="change"]` (the
"Precisa de troco?" group shown while cash is chosen; its field is `input[name="change-for"]`)
and `no-change` (the "Não preciso de troco" checkbox), and in `[data-vendua="order-status"]`
`change-for` (the "Troco para R$ …" line under a cash order's payment).

Parts added in Kernel 1.18, inside `[data-vendua="chat"]` (root `data-state` open | closed):
`launcher` (the corner button), `launcher-label`, `unread` (the count of new replies),
`announce` (the polite live region), `dialog`, `panel`, `head`, `avatar`, `title`, `subtitle`,
`close`, `messages` (the list), `intro` (the assistant's greeting), `message` (`data-author`
shopper | agent | core | merchant, `data-card` = Core's card kind, `data-run` start | end of a
run by one author), `author`, `body`, `link` (a same-origin URL in a message), `time`,
`typing` (the "digitando…" row), `error`, `composer`, `send`, `count` (characters left, near
the limit) and `note`; the field is `textarea[name="chat-message"]`.

Parts added in Kernel 1.24, inside `[data-vendua="chat"]`: `media` (the "Mensagem de voz" /
"Foto" tag in a message's body, `data-kind` voice | image; the `message` carries the same
`data-kind`), `photo` (the composer's photo button; its file field is
`input[name="chat-photo"]`), `mic` (record, in place of `send` while the field is empty),
`attachment` (the photo waiting to go, `data-kind="image"`) and `attachment-remove`,
`recording` (`data-state` recording | held — a take whose send failed), `recording-dot`,
`recording-time`, `recording-cancel` and `recording-send`; the `composer` has `data-state`
voice | photo while one is in it.

Parts added in Kernel 1.31, inside `[data-vendua="chat"]`: `listen` (the "Ouvir" button in a
reply's body, `data-state` idle | loading | playing | failed, `aria-pressed` while playing).

Parts added in Kernel 1.21: `dietary` (the tag list in `catalog.ProductCard` and
`sdk:purchase-panel`; each `li` has `data-kind` diet | spicy | allergen and `data-tag`), `share`
(`sdk:purchase-panel`), in `sdk:catalog-grid` `diet-filter` (chips: `button[aria-pressed]` with
`data-tag`) and `tabs[data-mode="jump"]` (links with `aria-current`; each `category` then has
the id `categoria-<slug>`), `terms` (`sdk:delivery-eta`), `when` (`sdk:notify-me`, root
`data-subject="store"`), in `sdk:recent-order` `root`, `title`, `summary`, `items`, `actions`,
`reorder`, `orders`, in `checkout.AddressForm` `saved-addresses` and `saved-address`, and inside
`[data-vendua="delivery-estimate"]` (`data-state` idle | pending | ok | out | later | error |
distance) `form` (field `input[name="estimate-cep"]`), `submit`, `result`, `fee`, `total`,
`min-order`, `free-delivery`, `out`, `later`, `error` and `change`.

Parts added in Kernel 1.25: in the checkout's delivery and payment options `option-icon` (the
glyph tile; each `option` carries `data-mode` delivery | pickup | dine_in or `data-method` = the
method id), `back` (the form's "Voltar"), in `[data-vendua="coupon"]` `open` (the "Tenho um
cupom de desconto" link; the root has `data-closed` until it opens), in
`[data-vendua="checkout-summary"]` `head` (the "Seu pedido" line with the item count), and in
`[data-vendua="checkout-success"]` `stub` (the ticket stub with the order number, aria-hidden).

Parts added in Kernel 1.28: in `checkout.AddressForm` `street-suggestions` (the list under
"Rua", `hidden` while closed) and `street-suggestion` (each row, `role="option"` with
`aria-selected`).

Parts added in Kernel 1.37: in `checkout.Layout` `recap` / `recap-step` (finished steps with
`CheckoutStep.recap`); in `[data-vendua="checkout-summary"]` `peek`, `toggle` and `details`
(collapsible mobile receipt header); in `checkout.AddressForm` `trust`, `edit-address` and
`address-fields` (`zoneOk` indicates an in-area quote); in `checkout.DeliveryOptions`
`option-eta` (`DeliveryOption.eta`); in `checkout.PaymentMethods` `change-notes` (banknote
suggestions from `totalCents`); in `cart.Drawer` `extras`, `continue`, `foot` and `foot-total`
(pinned bag footer); and in `[data-vendua="modifier-picker"]` `group-state`.

`vendua check` (`no-v-namespace`) allows exactly those; any other `.v-*` or
`[data-vendua]` selector in store CSS fails. Slot overrides stay available but are
the last resort — each one is counted in the artifact manifest.

An override module loads with `vendua.config.ts` (in Node, at build time), before the Kernel's
React runtime exists: import helpers from `@vendua/kernel/rules` and only types from
`@vendua/kernel` (`import type`). `vendua check` (K08) fails a runtime `@vendua/kernel` import in
an override, and K07 allows `@vendua/kernel/rules` in store code.

## Core types and helpers

`ApiError`, `ERROR_CODES` (the exhaustive set storefronts may switch on),
`formatCents`, and the Core DTO types (`StoreProfile`, `CatalogProduct`, `Cart`,
`Order`, `Notice`, `StateEnvelope`, …). Kernel 1.2 types: `ComboSlot`, `ComboSelection`,
`CartCoupon`, `CartSchedule`, `CouponCheck`, `DeliveryAddress`, `CepResult`, `ImportLine`,
`ImportReport`, `OrderItem`, `OrderSummary`, `LoyaltyCard`, `PixInfo` (Kernel 1.7: `PaymentNext`;
Kernel 1.12: `PaymentAdjustment`, `ModifierPricingRule`; Kernel 1.15: `DistancePricing`,
`GeoPoint`, `LatLng`, `MapTiles`; Kernel 1.18: `StoreChat`, `StoreChatMessage`; Kernel 1.24: `StoreChatMedia`, `StoreChatMediaKinds`; Kernel 1.21: `DietaryBadge`, from the rules; Kernel 1.22: `TableInfo`; Kernel 1.28: `PlaceSuggestion`); every new DTO field
is optional so a Kernel 1.2 storefront still runs against an older Core. Slot prop types: `SlotProps`, `CheckoutStep`,
`CustomerDraft`, `DeliveryOption`, `PaymentMethod`, `ModifierGroup`, `PaymentStatusKind` (1.7).

## Build (`@vendua/kernel/vite`)

`vendua({ config })` pulls the store's templates + tokens from Core when
`VENDUA_CORE_ORIGIN` is set (repo `templates/` otherwise), blocks tokens that fail WCAG
AA on default surfaces, and writes `dist/vendua-manifest.json` (Kernel × Contract ×
Core API majors, template/token source + hash, section catalog, override list, and since 1.14
`paths` — the store's resolved routes, which the edge matches product pages by).
