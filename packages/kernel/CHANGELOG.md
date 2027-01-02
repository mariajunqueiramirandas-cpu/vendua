# @vendua/kernel changelog

Semver, per docs/architecture/11-backward-compatibility.md: minors and patches
never need a storefront edit; a major only ships with a Contract major.

## 1.37.0

Checkout, bag and tactile button rework — additive; no storefront edit, no new runtime export.

- `CheckoutStep` gains optional `recap?: { title: string; detail?: string }` so finished steps
  show a compact editable summary line above the active step.
- `DeliveryOption` gains optional `eta?: string` (shown on delivery/pickup cards);
  `checkout.AddressForm` gains optional `zoneOk?: boolean` (delivery-area confirmation state);
  `checkout.PaymentMethods` gains optional `totalCents?: number` (banknote change suggestions
  above the order total).
- Styling API gains `--v-btn-lip` and `--v-btn-lip-quiet` for the tactile button edge, plus
  `data-part` hooks for the collapsible mobile order summary (`peek`, `toggle`, `details`),
  confirmed-step recap (`recap`, `recap-step`), saved-address form toggle (`edit-address`,
  `address-fields`), banknote chips (`change-notes`), pinned bag footer (`foot`, `foot-total`),
  and modifier requirement pill (`group-state`).

## 1.36.0

Merchandising rails — additive; existing templates keep their automatic rail.

- `sdk:product-list` gains `source`: `auto` (everything, products tagged `destaque` first),
  `featured` (tag `destaque`), `new` (tag `novidade`) or `promo` (a live strike-through price).
  The tags match in any casing.
- A filtered rail without an explicit title reads "Destaques", "Novidades" or "Promoções".

## 1.35.0

- Online card checkout uses the store's `PaymentNext.maxInstallments` when Core supplies it.
  If the owner lowers the limit while the form is open, it reloads with the new options.

## 1.34.0

Products can be limited to pickup or offered for pickup and delivery by quote. Checkout
requests the quote, and the order page updates with the quoted fee and payment.

## 1.33.0

A store's own payment methods (a city's social currency, a local voucher) — additive, no
storefront edit, no new runtime export.

- `StoreProfile.customPaymentMethods` (`id` `custom_…`, `label`, `instructions`); the method
  lists name each by its id. `PaymentMethod.id` and `CheckoutInput.payment.method` gain
  `` `custom_${string}` ``.
- The default checkout lists them after the built-in methods (`detail` = the store's
  `instructions`, a wallet glyph); a saved draft keeps one until the store is read.
- `Order.payment.label` (optional): its name when the order was placed. The order page and the
  success screen read it before `PAYMENT_METHOD_LABEL`.

## 1.32.1

Cards pay again — a fix, no storefront edit, no new export.

- Mercado Pago's device id (`MP_DEVICE_SESSION_ID`) is now 231 characters, past the 200 Core and
  the Kernel took. `payCard` sent it anyway and Core answered 422 `INVALID_PAYMENT`, so every
  in-page card was refused as "Confira os dados do cartão"; `payOrder` left it out of the Pix.
  Both now take `[A-Za-z0-9_:.-]{1,512}`, and `payCard` sends anything else as `null` (Core drops
  it too, rather than refuse the card).

## 1.32.0

Encomendas past stock and delivery vehicles — additive, no storefront edit, no new export.

- `CatalogProduct.preorderWhenSoldOut` (optional): the product is sold from stock and by encomenda
  once it runs out. Core sends `stockQuantity: null` for it (the stock caps nothing: past it, the
  cart line is an encomenda) and `requiresPreorder: true` at zero stock, so cards, badges and the
  closed-store gate need no change.
- `Cart.vehicle` (optional, `'moto' | 'car' | null`): an item only travels by that vehicle, and a
  delivery goes by the biggest one. `CartTotals.vehicleFeeCents` is the store's extra for it,
  already inside `deliveryFeeCents` (free delivery waives the trip, not the extra). The default
  order summary says "Entrega de carro" / "Entrega de moto".

## 1.31.0

The store chat's replies to a voice message are said out loud (ADR 0048) — additive, no storefront
edit, no new runtime export.

- `StoreChatMessage.audio` (optional): the reply answers a voice message and has a sound; the text
  stays the message. `api.chatAudio(id)` (`GET /checkout/v1/chat/messages/:id/audio`, the cart
  session's Bearer) fetches it as an MP3 blob, made by Core on the first ask. 404 for another
  session's, 503 `SPEECH_UNAVAILABLE` (new in `ERROR_CODES`, with `ERROR_COPY`), 429.
- `useStoreChat()` gains `loadAudio(id)` (a blob, or null when there's none right now; never
  throws), and slot `system.Chat` an optional `onLoadAudio`. The default shows "Ouvir" on such a
  reply (part `listen`, `data-state` idle | loading | playing | failed), one plays at a time,
  closing the chat stops it, and the answer to a voice message sent from this chat plays by itself
  once. A browser that only plays from a tap keeps the sound for the next tap.

## 1.30.0

Two more Core error codes in `ERROR_CODES` — additive, no storefront edit, no new export.

- `PLAN_PAUSED` (409): checkout's `subscribe: true` from a number whose plan with the store is
  paused. Nothing is placed; the default copy says to ask the store or order without the plan.
- `PAYMENT_LOCKED` (409): a cash sale cancelled or refunded while no caixa is open (admin and PDV,
  never a shopper's screen).

## 1.29.0

The editor preview's `vendua:preview-ready` also carries `templates`: what each page renders when
Core has no template for it (the build's own, the Kernel's defaults under them). A store that never
saved a page (every new store on the default bundle) used to open Aparência on `DEFAULT_TEMPLATES`,
so the preview lost the store's own sections and a first "publicar" replaced them. It also carries
`schemas`: the store's own section and block schemas by type (what the registry takes, as JSON), so
the editor shows every field of a store's own parts with its default, name and kind instead of
guessing from the values a template holds. Additive: no storefront edit, no new export.

## 1.28.0

Street suggestions in the checkout's address form — additive, no storefront edit, no new runtime
export.

- `api.places(q)` (`GET /storefront/v1/places`, Core asks OpenStreetMap through Photon, the
  store's area first) and type `PlaceSuggestion`.
- `checkout.AddressForm` gains optional `streetSuggestions` and `onPickStreet`; the checkout
  asks while the shopper types in "Rua" and a pick fills the street (and an empty bairro and
  number) and opens the pin map on it. The default is an ARIA combobox with parts
  `street-suggestions` / `street-suggestion`.

## 1.27.0

Delivery and pickup each with their own minimum order and payment methods — additive, no
storefront edit.

- `StoreProfile.pickupMinOrderCents` (0 = no minimum) and `StoreProfile.paymentMethodsByMode`
  (`{ delivery, pickup }`); checkout offers the chosen mode's methods.
- `CartTotals.belowEveryMinOrder`: `CheckoutButton` waits only while neither mode would take the
  cart; `belowMinOrder` / `minOrderCents` are the cart's mode's (delivery's before one is picked).

## 1.26.0

"O de sempre", Freio automático, Festa calculada, Plano semanal — additive, no storefront
edit. Two new sdk-catalog exports (`partyCta`, `plansCta`).

- `StoreProfile.usualReminder`; `api.usualReminder(orderId)` / `api.cancelUsualReminder(orderId)`
  (`/checkout/v1/usual-reminder`, the phone read from the order); `ERROR_CODES` gains
  `ORDER_REQUIRED`.
- Checkout: "Me lembre do meu pedido de sempre (no máximo 1 mensagem por semana)"
  (`[data-vendua="usual-reminder"]`), sent after the order is placed.
- `?ref=CODE` on a link is kept for the tab and sent with checkout (`ref`), so Core can tell
  which Status do dia post or bag card an order came from.
- `StoreProfile.fulfillment` (Freio automático): `deliverySummary` shows the kitchen's live
  pickup time and delivery ETAs, and `delivery.pausedUntil` while delivery is paused;
  `deliveryWords` gains `paused`, `sdk:delivery-eta` and checkout say when delivery returns
  (Entrega disabled until then, except an encomenda for a date); `ERROR_CODES` gains
  `DELIVERY_PAUSED`.
- Festa calculada: the `/festa` calculator page, block `sdk:party-cta`, `api.partyProfiles` /
  `partyQuote` / `buildPartyCart` (and `mutations.buildParty`), `Cart.party`, types
  `PartyProfile` / `PartyInput` / `PartyQuote`; `ERROR_CODES` gains `INVALID_PARTY`,
  `PARTY_TOO_BIG`, `DATE_FULL`. A full day leaves `schedule.dates`.
- Plano semanal: the `/planos` page, block `sdk:plans-cta`, `api.plans` / `buildPlanCart` (and
  `mutations.buildPlan`), `Cart.plan`, `CheckoutInput.subscribe` and its checkout tick
  (`[data-vendua="plan-subscribe"]`), type `ShopperPlan`; `ERROR_CODES` gains `PLAN_NOT_FOUND`,
  `PLAN_NOT_ALLOWED`. A plan cart takes only Pix (`schedule.paymentMethods: ['pix']`).
- Sinal: `Cart.sinal`, `CartTotals.depositCents` / `balanceCents`, `Order.payment.sinal` (type
  `OrderSinal`); checkout's sinal block (`[data-vendua="checkout-sinal"]`) and Pix-only payment
  for such an encomenda; the order page pays the part due and shows both
  (`[data-vendua="order-sinal"]`).
- A Pix order's WhatsApp link pays it: `OrderTracking.payment` (type `TrackingPayment`),
  `api.payTracked`, `[data-vendua="tracking-pay"]`.

## 1.25.0

Default UI refresh, part two — visual polish in `@vendua/ui-defaults`; additive, no storefront
edit, no new runtime export.

- New styling hooks: `--v-banner-bg` / `--v-banner-fg` (the strip of store notices over the
  header) and `--v-footer-bg` / `--v-footer-fg` (`sdk:footer`). Their defaults keep each surface
  close to its old paper tone; a store sets them to put either in its ink.
- Notice strip: a dot in the notice's tone, the title, then the body, centred on one line (no
  more "Título — texto"); actions and the pause button sit inline.
- Header: an empty bag reads "Sacola" (the count appears with the first item, as a paper chip
  on the ink pill); the frosted bar is a touch more opaque, so a page scrolling under it doesn't
  show through.
- Footer: its column lines up with the page's, the store's name signs the page off at display
  size, contacts are outlined chips, and the week's hours follow the footer's colours.
- Bag: the lines read as one receipt (a sheet of paper with hairlines between items), a larger
  thumbnail, quieter "Remover" / "Observação", and the total in the display face.
- Checkout: delivery and payment choices are cards with a glyph per way to receive and to pay
  (new part `option-icon`; each `option` carries `data-mode` or `data-method`), a drawn radio on
  the right and the chosen card outlined in the accent; steps behind you are ticked; legends
  are set in the display face. On phones the step's button rides the bottom edge with
  "Voltar" as an arrow beside it (`[data-part="back"]`), and lets go while a text field has
  the keyboard. Cash change puts the amount and "Não preciso de troco" side by side.
- Checkout: the coupon field waits behind "Tenho um cupom de desconto" (`[data-part="open"]`,
  the root `data-closed` until it opens; an error opens it). The notes counter shows once
  something is typed. `checkout.Summary` gains a head ("Seu pedido", the item count,
  `[data-part="head"]`, hidden in the bag) and, at checkout, a torn bottom edge.
- Order placed: `checkout.SuccessPage` is a ticket — the order number at bakery-ticket size on
  a stub in the accent (`[data-part="stub"]`, aria-hidden; the title still reads "Pedido #n
  recebido!"), notched from the rest. Right under it `order.StatusPage` drops its own eyebrow
  and state title, which the ticket already carries, and keeps the promise, progress and facts.
- `.v-eyebrow` ("Pague com Pix", "Erro 404", sections' `eyebrow`) and the order facts' labels
  are set in the sentence's own case, not tracked capitals. Empty states are a dashed outline
  with the glyph in a tinted disc instead of a card; `/pedidos` reads down a 44rem column; a
  missing product says why.

## 1.24.0

Voice messages and photos in the store chat — additive; no storefront edit, no new runtime
export.

- `StoreChat.media` / `StoreProfile.chat.media` (`{ voice, image }`, absent = text only) and
  `StoreChatMessage.kind` (`'text' | 'voice' | 'image'`, absent = text); types `StoreChatMedia`,
  `StoreChatMediaKinds`.
- `api.sendChatMedia(media, { idempotencyKey? })` → `POST /checkout/v1/chat` with
  `{ kind: 'voice', mime, data, seconds? }` or `{ kind: 'image', mime, data, text? }` (base64).
- `useStoreChat` gains `media`, `sendVoice(blob, seconds)` and `sendPhoto(blob, caption?)`:
  base64 in the Kernel, ≤ 2 MB checked before sending, the same never-throw and same-key retry
  as `send`, and failures worded for a voice message or a photo.
- `system.Chat` takes optional `media`, `onSendVoice`, `onSendPhoto` and `maxVoiceSeconds`; the
  default records (mic while the field is empty, 60 s cap) and attaches a photo shrunk to
  1600 px JPEG with the text as caption; new parts listed in API.md.
- `ERROR_CODES` gains `UNSUPPORTED_MEDIA`; `ERROR_COPY` gains it and `PAYLOAD_TOO_LARGE`.

## 1.23.0

Checkout and product-page fixes — additive; no storefront edit.

- `CheckoutInput.expectedTotalCents` (optional, integer cents): the Kernel checkout sends the
  total on the confirm button — Core's, priced for the chosen payment method — and Core answers
  409 `PRICES_CHANGED` when its total moved since. That 409 now also asks Core for the method's
  price again (not only the cart), so the shopper sees the new total before retrying. While
  Core's price for a method without a rule loads, the cart's total (the one shown) is sent. Not
  sent while the delivery didn't sync or while a method with a rule waits for Core's price.
- The checkout's Idempotency-Key is kept in sessionStorage (`vendua.checkoutKey`, a hash of the
  cart session + body, never the body) while an attempt's outcome is unknown: a reload after a
  lost response retries with the same key and gets Core's first order back. Cleared once the
  outcome is known.
- `NOTIFY_LIMIT` is a known error code (with copy): Core caps "avise-me quando abrir" sign-ups per
  store and per client network a day.
- `sdk:purchase-panel` starts fresh on each product: `/produto/a` → `/produto/b` no longer carries
  A's options, kit picks, qty or note into B's add (Core's 422 `INVALID_MODIFIER`).
- A pickup-only store opened cold at `/checkout` starts on "Retirada" once its profile loads.
- `api.product(slug)` encodes the slug as one path segment.
- A font source's `weight`/`style` that `validateTokens` would refuse is dropped from the
  `@font-face` rule, never written raw.
- `ERROR_CODES` and `ERROR_COPY` gain `CART_FULL` (a bag holds at most 50 lines) and
  `ORDER_TOO_LARGE` (an order over Core's ceiling).

## 1.22.1

Checkout retries — patch; no storefront edit, no new export.

- `checkout` keeps one Idempotency-Key per cart and request body while an attempt's outcome is
  unknown (network error, 5xx, `IDEMPOTENCY_IN_PROGRESS`), so a retry of an order Core already
  placed gets that order back instead of 409 `CART_NOT_OPEN` (or a second order). A definite
  refusal (`PRICES_CHANGED`, a validation error) or a placed order takes a new key.

## 1.22.0

Ordering at the table from its QR code (ADR 0036) — additive; no storefront edit. Checkout stays
the Kernel's; every total is still Core's.

- `?mesa=<token>` (the table's QR): `VenduaProvider` asks Core (`GET /storefront/v1/table`, api
  `table`), keeps the table for the browser session (sessionStorage), strips the param and says
  "Você está na Mesa 5" — or why ordering is off, closed or paused. A token Core doesn't know is
  dropped with a gentle message. New hook `useTable()` → `{ table: TableInfo | null, leave() }`
  (read-only; no token) and type `TableInfo`.
- `StoreProfile.dineIn?: { enabled }`. With a table and `dineIn.enabled`, checkout asks only the
  name (`checkout.AddressForm` `nameOnly`), the delivery step is a locked "Na Mesa 5" (mode
  `dine_in`, `setDelivery({ mode: 'dine_in' })`, "Não estou na mesa"), payment offers "Pagar na
  mesa" (`tab`) and the online Pix/card only, with no change field and no encomenda date; it
  submits `delivery: { mode: 'dine_in', table }`. Without a table checkout is unchanged.
- `ERROR_CODES` and `ERROR_COPY`: `TABLE_NOT_FOUND`, `TABLE_ORDERS_OFF`, `TABLE_ORDERS_PENDING`,
  `TABLE_BUSY` (the comanda changed in that instant: "A mesa acabou de mudar — tente de novo").
- The order page: the table on the status and tracking pages, "Servido" at the end
  (`orderStepLabel`, new rule `orderStateLabel`, `order.Timeline` optional `mode`), `tab` reads
  "Pagar na mesa" (`PAYMENT_METHOD_LABEL`, `PAYMENT_METHOD_DETAIL`).
- Widened unions (Contract 2: enums are open on the wire): delivery `mode` gains `'dine_in'`
  (`Cart`, `CheckoutInput`, `Order`, `OrderTracking`, `OrderSummary`, `setDelivery`,
  `DeliveryOption`), payment method `'tab'` (`CheckoutInput`, `PaymentMethod`);
  `Order.delivery.table` / `OrderTracking.delivery.table` optional; `CheckoutInput.customer.phone`
  optional. An override switching on `DeliveryOption['mode']` (or `PaymentMethod['id']`) sees the
  new value only at stores with QR ordering.

## 1.21.0

Shopper conveniences — additive; no storefront edit. Every figure shown is still Core's.

- The bag and past orders outlive the tab: the cart session and the order tokens (the newest 20)
  move from sessionStorage to localStorage, shared by the device's tabs, so a shopper reopens the
  full order page of a past order on a later visit. A tab's older sessionStorage copy is still
  read and moves over; a cart Core no longer knows reads as an empty bag (a fresh one starts on the
  next add), a refused order token is dropped quietly. Another tab's new cart rereads the bag;
  coming back online rereads everything in place.
- Allergen and diet tags: `CatalogProduct.dietary`; rules `DIETARY_LABEL`, `DIETARY_FILTERS`,
  `dietaryBadges` (`DietaryBadge`); `matchProduct`/`arrangeMenu`/`useMenu` take `dietary`, and a
  search finds a stated diet. Cards show the diets, the product page every tag (allergens
  marked), `sdk:catalog-grid` offers diet chips (`showDietFilter`).
- "Calcular entrega" in the sacola before the delivery step (`[data-vendua="delivery-estimate"]`):
  the remembered address or a CEP, quoted on the cart — `api.quote`/`useDeliveryQuote().quote`
  take `withCart` — showing Core's fee, total, minimum and free-delivery gap.
  `sdk:delivery-eta` adds the minimum order and "grátis acima de" (`showMinOrder`).
- `sdk:notify-me` also shows while the store is closed (`storeTitle`, when it opens); Core
  messages each subscriber once when the store opens.
- The checkout keeps its answers through a reload (this tab, this cart; cleared once the order
  is placed) and remembers the address's "ponto de referência".
- Up to three saved addresses on the device: `CustomerProfile.addresses`,
  `CustomerProfile.address.reference`; `checkout.AddressForm` gains optional `savedAddresses`,
  `savedAddressId`, `onPickAddress` (the default: radios plus "Outro endereço").
- New block `sdk:recent-order` (`recentOrder`): "Acompanhar pedido" / "Pedir de novo" for the
  device's last order; template migration `2026-10-recent-order-on-home`.
- Order page: "Falar com a loja" (WhatsApp) always there; the state in the tab title.
- The link in the store's WhatsApp updates (`/pedido/:id?t=…`): the provider keeps the
  status-only credential and strips it; `useOrder` answers `tracking` (`OrderTracking`) on a device
  without the order's own token; new slot `order.TrackingPage`; api `addTrackingToken`,
  `tracksOnly`, `orderStatus`, `orderStatusWait`, `orderStatusStream`.
- A note per line ("sem cebola", ≤ 140): `CartItem.note`, `OrderItem.note`, `ImportLine.note`;
  `add`/`addLine`/`AddToCart` take it, `mutations.setNote`; "Alguma observação?" on
  `sdk:purchase-panel` (`showNote`); `cart.LineItem` `onNote`/`noteMax`, edited in the bag.
- The bag reminder opt-in at checkout (`StoreProfile.cartReminder`, `api.cartReminder`,
  `api.cancelCartReminder`); `ERROR_CODES` gain `REMINDER_OFF` and `INVALID_PHONE`.
- `sdk:catalog-grid` `categoryNav: 'jump'` — sticky category links with scroll-spy (default
  `filter`; `DEFAULT_TEMPLATES` use `jump`).
- `sdk:purchase-panel` "Compartilhar" (`showShare`): the share sheet, else the copied link.
- Focus moves to the new page's heading and its title is announced on route change; an offline
  banner; bag and order pages load as skeletons.

## 1.20.0

Mercado Pago's device fingerprint on the online Pix — additive; no storefront edit.

- The order page asks Core for an online Pix with Mercado Pago's device id (its anti-fraud):
  it loads `https://www.mercadopago.com/v2/security.js` (`view="checkout"`) once and waits up
  to 1.5 s for `MP_DEVICE_SESSION_ID` — reusing the card form's when MercadoPago.js already set
  it. A blocked or slow script only means the Pix goes without one; card orders never wait.
- The checkout starts loading that script as soon as online Pix is picked on the payment step,
  so the fingerprint is usually there before the order page asks.
- `api.payOrder(id, { deviceId })` sends `{ "deviceId": "…" }` in the `/pay` body (with
  `card: "form"` when asked); anything but `[A-Za-z0-9_:.-]{1,200}` is left out.
- A store with its own CSP must allow `https://www.mercadopago.com` (scripts), as it already
  allows `sdk.mercadopago.com`.

## 1.19.0

The card in the page — additive; no storefront edit.

- `card_online` no longer redirects to Mercado Pago's hosted checkout: checkout goes to the order
  page, which mounts Mercado Pago's Card Payment Brick (Secure Fields — card data stays in its
  iframes) and posts the single-use token with `api.payCard` → `POST /checkout/v1/orders/:id/card`.
  Core charges the order's total; 3-D Secure runs in an iframe in the page.
- `api.payOrder(id, { cardForm: true })` asks for the form (`{ "card": "form" }`); a `redirect`
  answer from an older Core is still honoured.
- New slot `checkout.CardPayment`; `PaymentNext` gains `card`, `challenge`, `declined`; types
  `DeclineReason`, `CardPaymentInput`; `ERROR_CODES` adds `PAYMENT_IN_PROGRESS`.

## 1.18.0

The store's assistant on the site (ADR 0031 V4) — additive; no storefront edit.

- `StoreProfile.chat` (`{ name, intro } | null`): the store turned its Vendedor's chat on. Client
  `api.chat()` / `api.sendChat(text, { idempotencyKey? })` (`GET`/`POST /checkout/v1/chat`, on
  the cart session; `StoreChat`, `StoreChatMessage`); `CHAT_UNAVAILABLE` in `ERROR_CODES`, its
  copy in `ERROR_COPY`.
- New hook `useStoreChat({ live? })`: the conversation, `pending`, `send` (never throws; a send
  that may have landed retries with its Idempotency-Key). The Kernel polls every 2 s while a
  reply is pending and every 12 s while the chat is open, and rereads the cart when the
  Vendedor's turn lands, so the page's sacola shows what it changed.
- New slot `system.Chat`, rendered by `SystemSurfaces` while `StoreProfile.chat` is set. The
  default: a launcher in the bottom corner (above the bag bar and the buy row) and a modal
  dialog — a bottom sheet on phones, a corner panel from 768 px — with authorship per message,
  "digitando…", a polite announcement per reply, same-origin links only, and focus back on the
  launcher when it closes (`[data-vendua="chat"]` parts in API.md). On phones toasts rise above
  the launcher.
- Fix: `changeMessage(details, currency, changeForCents?)` reads Core's `details.maxCents`: change
  typed above Core's cap reads "O troco pode ser para até R$ 10.000,00." instead of asking for at
  least the total (which it already was). The checkout passes the amount it sent.

## 1.17.0

Cash change ("troco para") — additive; no storefront edit.

- `CheckoutInput.payment.changeForCents` (cash only, cents) and `Order.payment.changeForCents`;
  Core refuses change below the total with `INVALID_CHANGE` (`details.minCents`), now in
  `ERROR_CODES`.
- `checkout.PaymentMethods` gains optional `changeForCents`, `onChangeFor` and `changeForError`;
  the default asks "Precisa de troco?" while cash is chosen (`[data-part="change"]`,
  `no-change`), and Core's refusal shows at the field.
- New rule `changeMessage(details, currency)`. The order page's default shows "Troco para R$ …"
  for cash orders (`[data-part="change-for"]`).

## 1.16.0

Closed hours take only encomendas — additive; no storefront edit.

- Core answers a closed store's checkout with `STORE_CLOSED` unless every line is an encomenda
  and the store allows encomendas while closed (`StoreProfile.preorder.whileClosed`).
- New rule `takesOrders(status, store, items)`. `CheckoutButton` is blocked whenever it says no
  (it was blocked only while paused); the cart and checkout pages show why
  (`[data-part="closed-note"]`) and hold the confirm button.
- A `STORE_CLOSED`/`STORE_PAUSED` answer to `useCheckout().submit` rereads the store.

## 1.15.0

Delivery priced by road distance (ADR 0024) — additive; no storefront edit.

- New slot `checkout.LocationPicker` (default: a dependency-free tile map under a fixed pin). A
  store with `StoreProfile.distancePricing` asks the shopper to confirm the delivery pin; the
  checkout places the typed address first (`api.geocode` → `GET /storefront/v1/geocode`), quotes
  the confirmed point and sends it with the address. The pin is remembered with the address.
- Types: `DistancePricing`, `GeoPoint`, `LatLng`, `MapTiles`; `QuoteResult.distanceSource`,
  `Cart.delivery.distanceSource`; `DeliveryZone.kind` may be `'distance'` in a quote.

## 1.14.0

The Kernel owns its presentation rules — additive; no storefront edit. One implementation of
every rule over Core's fields, which the Kernel's defaults, `@vendua/ui-defaults`, stores and the
merchant admin share; Core still decides anything that needs the clock, the zones, the stock
ledger or money (API.md, "Rules and display helpers").

- New pure subpath `@vendua/kernel/rules` (no React, no DOM), every name also exported from
  `@vendua/kernel`: format (`LOCALE`, `formatCents` — moved, `formatCentsParts`,
  `formatDateTime`, `formatTime`, `formatDay`, `formatWhen`, `localNow`, `plural`, `foldText`,
  `interpolate`, `countdown`, `MEDIA_WIDTHS`, `mediaSrcSet`); price and card (`priceDisplay`,
  `priceWords`, `MAX_LINE_QTY`, `cardState`); menu (`arrangeMenu`, `matchProduct`); hours
  (`hoursRows`, `todayHours`, `statusHint`, `statusWords`); delivery (`zoneFeeFloor` — a per-km
  zone is never "grátis", `deliverySummary`, `deliveryWords`); links (`KERNEL_PATHS`,
  `DEFAULT_PATHS`, `resolvePaths`, `productHref`, `catalogHref`, `productAnchor`, `absoluteUrl`,
  `whatsappDigits`, `whatsappUrl`, `instagramHandle`, `instagramUrl`, `phoneDisplay`,
  `contactLinks`); phone (`digitsOf`, `isValidPhone`, `phoneKey`, `maskPhone`, `maskCep`,
  `isValidCep`); notices (`noticeSeverity`, `noticeLinks`, `isBlocking`, `visibleNotices`);
  orders (`ORDER_STATE_LABEL`, `TERMINAL_ORDER_STATES`, `orderPath`, `orderProgress`,
  `orderStepLabel`, `PAYMENT_METHOD_LABEL` + alias `PAYMENT_LABEL`, `PAYMENT_METHOD_ORDER`,
  `PAYMENT_METHOD_DETAIL`, `PAYMENT_STATUS_LABEL`, `PIX_KEY_LABEL`, `adjustmentKind`,
  `adjustmentShort`, `adjustmentText`, `lineSummary`); errors (`ERROR_COPY`, `errorCopy`,
  `couponMessage`, `COUPON_REASON`, `isCouponError`); QR (`qrMatrix`, `qrSvgPath`, `qrSvg`);
  copy (`DEFAULT_VOCABULARY`, `vocabularyOf`). `@vendua/ui-defaults`' `money`, `dateTime`,
  `time`, `dayLabel`, `ORDER_STATE_LABEL`, `PAYMENT_LABEL`, `COUPON_REASON`, `MEDIA_WIDTHS`,
  `mediaSrcSet`, `countdown`, `qrMatrix`, `qrSvgPath`, `noticeSeverity` and `noticeLinks` are now
  these (same names; it peer-depends on the Kernel). Its coupon reasons read the one table
  ("Esse cupom expirou").
- Hooks: `useCardState`, `useMenu`, `useStoreStatus`, `useStoreHours`, `useDeliverySummary`,
  `useMoney`, `useLinks`, `useCopy`, `useCartCount`, `useCoupon`, `useCouponCheck`,
  `useLineQuote` (Core's price for a configured line, debounced), `usePixTimer`,
  `useReducedMotion`, `useScrollSpy`. Components: `ProductPrice`, `ProductImage`, `QrCode`.
  Also exported: `haptic`, `Slot`.
- Fix: `useNotices` returns only notices inside their `startsAt`/`endsAt` window (re-reading at
  the next boundary), and `blocking` uses `isBlocking` (unknown severities read as info).
- Core fields (all optional for an older Core): `StoreProfile.closesAt`, `publicUrl`,
  `hours.specialDays` (`SpecialDay`); `closesAt` on the surfaces/state `store`;
  `SurfacesEnvelope.meta` (`StoreMeta`, the edge's head meta); `DeliveryZone.minFeeCents` (the
  least any address in the zone pays — Core's fee formula, so `zoneFeeFloor` reads it instead of
  recomputing `fee + perKm`; the flat fee without it). Client: `api.quoteLine` (`GET
/storefront/v1/products/:slug/quote`, `LinePicks` → `LineQuote`); `api.addLine` and
  `useCart().mutations.addLine` answer Core's `added` (`AddedLine`). `CartMutations.addLine` is
  optional in the exported type (a store's own `CartMutations` needn't add it); `useCart()`
  always has it.
- `@vendua/kernel/sdk-catalog`'s runtime exports are frozen and documented like the main
  entry's (`test/api-surface.test.ts`).
- Slot props (types now; the Kernel passes them next): optional `timeZone` (`StoreTime`),
  `currency` (`StoreMoney`) and `vocabulary` (`StoreWords`) on the slots whose defaults format
  times, money or the store's words.
- `@vendua/kernel/sdk-catalog` adds `DEFAULT_TEMPLATES`, `resolveSettings`,
  `PREVIEW_QUERY_PARAM`, `PREVIEW_MESSAGE`; section schemas take optional `title` and `addable`
  (filled for the SDK sections).
- API.md: commerce funnel events come only from the primitives — a store UI must add, open the
  bag and start checkout through them.
- Rules for options and kits (`rules/modifiers.ts`): `modifierUnits`, `groupMissing`,
  `groupFull`, `modifierMax`, `groupHint`, `slotUnits`, `slotMissing`, `slotFull`, `slotHint`;
  and `REFUNDED_PAYMENT_STATUSES`. `Vocabulary` gains `inBag`, `toBag`, `ofBag`, `yourBag` (the
  bag word with its gendered article, `no carrinho` / `na sacola`; the default `cta` follows the
  bag word). `StoreStatusBadge` takes optional `labels` (`StoreStatusBadgeProps`).
- The Kernel's own defaults stop re-deriving: sections, blocks, pages and primitives decide
  through the rules or Core. Behaviour changes (API.md, "The Kernel's own defaults…"):
  - Fix: the purchase panel's add button shows only Core's quote for the line as picked
    (`useLineQuote`), for options and kits too, and no amount while choices are missing, the
    quote is on its way or Core refused it — never one unit's price or `basePriceCents × qty`.
    A combo says "a partir de" only from Core's `fromPriceCents` (the
    invented "a paid slot item" rule is gone).
  - Fix: `add_to_cart` analytics `value` is Core's `added.lineTotalCents` (none from an older
    Core), no longer `basePriceCents × qty`.
  - Fix: `sdk:stock-counter` follows Core's low stock; its `threshold` setting is ignored.
  - Fix: `sdk:delivery-eta` and the checkout's delivery option never say "grátis" for a per-km
    zone (`deliverySummary`); the block reads "Entrega a partir de R$ 1,50 · 30–50 min".
  - Fix: the Kernel no longer overwrites a page's title with the bare store name: template
    pages `name — tagline`, product `<product> · <store>`, and `Sacola`, `Finalizar pedido`,
    `Pedido #<n>`, `Meus pedidos` `· <store>`; description and `og:*` follow when present.
  - Fix: `SurfaceRegion` keeps notices to their window; `SystemSurfaces` uses `visibleNotices`/
    `isBlocking`.
  - `StoreStatusBadge`: part `label`, `data-hint`, title = Core's moment ("Aberto até 18:00",
    "Abre amanhã às 09:00") instead of "retorna sáb., 09:00".
  - A catalog card whose every unit is in the bag offers no quick add (`cardState.canQuickAdd`).
  - A `#hash` scrolls smoothly (instantly with reduced motion) and marks its element with
    `data-target` for ~2 s.
  - The Kernel passes `timeZone`, `currency` and `vocabulary` to the slots that declare them;
    bag/item copy follows the store's vocabulary. Pix key types read from `PIX_KEY_LABEL`
    ("Chave aleatória:"), WhatsApp/Instagram links from `contactLinks` (country code 55 added),
    phones validate with `isValidPhone`.
- `dist/vendua-manifest.json` carries `paths` (the store's resolved routes) for the edge.
- Stores may import `@vendua/kernel/rules` (K07); an override must take its helpers from there and
  only types from `@vendua/kernel` — it loads with the store config, before the Kernel runtime (K08).

## 1.13.0

Timed promotions and "a partir de" — additive; no storefront edit, no new runtime export. Every
price shown is still Core's.

- `CatalogProduct.fromPriceCents`: the cheapest configured unit, set only when above
  `basePriceCents` (a product priced by a required list). The default `catalog.ProductCard` and
  the grid's link label read "a partir de R$ X" in its place (`data-part="from"`), with no "de"
  price beside it (that one is the base's, without the options). `sdk:purchase-panel` reads "a partir de" it
  too (combos keep theirs), and its add button leaves out base × qty while a required list
  sets the price.
- `CatalogProduct.promoLabel`: the product has a timed promotion (Core's copy of its days and
  hours). Inside a window Core already serves the promotion as `basePriceCents` and the regular
  price as `compareAtPriceCents`, so the "de/por" strike-through shows it; `sdk:purchase-panel`
  prints "Promoção: …" under the price (`data-part="promo"`).
- The catalog response may carry `nextChangeAt`: `useCatalog` reads the catalog (and evicts open
  product pages) again at that moment, armed again on every read, so a page left open sees a
  promotion or a product's hours start and end.
- `catalog.ModifierPicker`'s default gives a group with more than 12 options a filter ("Buscar
  sabor"/"Buscar opção", `data-part="option-search"`) — accents and case ignored, names and
  descriptions matched, picks kept while filtered out. A group now holds up to 100 options.

## 1.12.0

The catalog model gaps — additive; no storefront edit, no new runtime export. Every price
shown is still Core's.

- Promo price: `CatalogProduct.compareAtPriceCents`; the default product card and
  `sdk:purchase-panel` strike the "de" price through (with "de"/"por" for screen readers) only
  when it is above the price.
- Option quantity: modifiers get `maxQty`, `description`, `imageUrl`; groups get `pricingRule`
  (new type `ModifierPricingRule`). `catalog.ModifierPicker` gains optional `quantities` and
  `onQtyChange` (steppers in the default, clamped to `maxQty` and the group's `maxSelect`; old
  overrides keep `value`/`onChange`), plus the option's photo, description and a "vale o preço
  da opção mais cara" / "média" hint. Units ride the add as an optional 5th argument of
  `api.addItem` / `mutations.add` and `AddToCart`'s `modifierQty`; `CartItem`, `OrderItem` and
  `ImportLine` carry them. The add button drops its `base × qty` price once a picked option
  changes the price (Core prices the line).
- `CatalogCategory.description` under the category heading in `sdk:catalog-grid`.
- Payment: `meal_voucher` ("Vale-refeição"); `StoreProfile.paymentAdjustments` (new type
  `PaymentAdjustment`) labels each method ("−5%", "+R$ 1,50") via the new optional
  `PaymentMethod.adjustment`. The payment step reads the cart priced for the chosen method
  (`api.cart(paymentMethod)`), shows `CartTotals.paymentAdjustmentCents` as its own line
  (hidden at 0) and Core's total; `checkout.Summary` gains `paymentLabel`, `order.Items`
  gains `paymentAdjustmentCents` + `paymentLabel` (`Order.paymentAdjustmentCents`).
  `quote` takes `paymentMethod` (→ `totals`) and returns `zoneKind`.
- Delivery: `DeliveryZone.kind` `'polygon'` + `polygon`; the checkout asks for the shopper's
  location when any radius or polygon zone exists.
- New parts: `compare-at`, `category-description`, `pricing-rule`, `option-image`,
  `option-description`, `option-qty`, `adjustment`, `payment-adjustment`, `pricing-note`.
- Checkout: confirming is disabled while Core prices a payment method that has a discount or
  surcharge, so the total shown always matches what Core charges.

## 1.11.0

Native-app feel on phones — the store stays a plain web app (no manifest, no service worker).
Additive; no storefront edit, no new runtime export.

- Page changes are View Transitions where the browser has them: deeper pages slide in
  (`push`), shallower ones slide back (`pop`), siblings crossfade; ≥ 768 px and anything else
  crossfade; reduced motion is a 120 ms fade. Kernel navigation, store `<Link>`s and
  `useNavigate()` all go through it, and back/forward too — except when the browser animated
  the swipe itself (`hasUAVisualTransition`). `html[data-vt]` names the running type.
- Shared photo: a tapped element with `data-vt-src="product:<slug>"` morphs into the
  `data-vt-dst` with the same key on the next page (and back). The default product card and
  `sdk:purchase-panel` media carry them; stores may put them on their own markup.
- The sacola opens as a sheet over the page it was opened from (`CartTrigger`, the bag bar):
  `/sacola` is pushed with `state.vBackground` and the cart renders in a `<dialog>`
  (`cart.Drawer`, `presentation="drawer"`). Phones: a bottom sheet you drag down to close;
  ≥ 768 px: a side panel. Drag, ×, Esc, a tap outside and the back button all animate it away
  before the route pops. A direct visit to `/sacola`, a trigger on checkout and
  `afterAdd: 'cart'` still go to the full page. A blocking notice closes the sheet; the empty
  bag's "Ver cardápio" goes to the menu.
- `catalog.Gallery` (default): a swipe gallery with page dots on phones; `data-part="main"` is
  now the swiping strip (a list of `data-part="slide"`), thumbnails stay from 860 px.
- Checkout steps are history entries (`state.vStep`): back returns to the previous step; a
  new step slides in from its side, starts at the top with focus on its heading. Step entries
  that can't be shown (after a reload, or once the order is placed) are skipped back over,
  and a hash-only entry (the skip link) keeps its step. Changes inside one page (steps,
  filters) are never page transitions, which would swallow the next tap while they run.
- `<meta name="theme-color">` follows the live `bg` token (created when the page has none)
  and takes the scrim's tint while the sheet is open.
- Toasts sit in the top layer (above the header and the bag bar; inside the sheet while it is
  open, so they stay tappable and announced), enter and leave with motion, and swipe away
  sideways or down.
- Android haptics (`navigator.vibrate`): a tick on add-to-bag and steppers, a firmer one when a
  drag dismisses the sheet.
- `@vendua/kernel/styles.css` also pulls `@vendua/ui-defaults/native.css` (transitions, sheet,
  toasts — `@layer vendua`).

## 1.10.0

The store's live design at first paint (Phase 4 edge) — additive; no storefront edit, no new
runtime export.

- `SurfacesEnvelope` gains optional `templates` and `tokens`, present only in the
  edge-injected `window.__VENDUA_STATE__` (Core `GET /storefront/v1/surfaces?design=1`).
- Tokens in force: the injected ones (validated) over the build's snapshot over
  `config.tokens` — a merchant's token edit shows at the next page load without a rebuild, so a
  store served from the shared `_template` build gets its own look.
- Templates: the injected ones sit between the build's snapshot and the live
  `/state?templates=1` answer, so the first render is already the store's current page.

## 1.9.0

Stock the cart already holds — additive; no storefront edit needed.

- `AddToCart` counts what the cart already draws from the product and from each kit pick
  (direct lines, other modifier sets and kits, as Core's stock check does). When `qty` doesn't
  fit it is disabled with `data-state="limit"` instead of getting `OUT_OF_STOCK` from Core. The
  prop type accepts `stockQuantity` and `comboSlots`, so passing the catalog product or the
  product detail is enough.
- Product page: the quantity stops at what fits (a kit's picks included) and says when the
  sacola already has every unit; `catalog.ComboPicker` items get `stockLeft` (what one kit can
  still take at the chosen qty) and the default picker says "sem mais unidades".
- Cart: `QuantityStepper` and the `/sacola` lines cap a line at the stock the other lines leave;
  `cart.LineItem` gets that as the new optional `max` prop.
- `catalog.ProductCard` gets the new optional `stockLeft` (stock minus the cart;
  `product.stockQuantity` stays Core's number) and the `sdk:stock-counter` block shows it; the
  default card says "Tudo na sacola" when none is left.
- New `useStockLeft(product)`: a product's stock minus what the cart holds (`null` = not
  tracked), for store cards that show stock.
- `CartItem.combo[].stockQuantity`: each kit pick's stock (Core serves it with this release).

## 1.8.0

Security hardening — additive; no storefront edit, no new runtime export.

- Customer tokens are anchored to an order (`vcu2.`): a token from a checkout or an order number
  reads only that order and no loyalty reward codes until the order is delivered. Older tokens
  get `CUSTOMER_REQUIRED` once and re-verify through the usual flow.
- `checkout()` sends the phone's customer token, so loyalty rewards redeem only for a proven phone.
- The editor preview listens only to the merchant admin's origin, which Core now reports as
  `StateEnvelope.adminOrigin` (with `templates`); it stays inert until then and posts only there.
- New `ERROR_CODES`: `PRICES_CHANGED` (checkout moved cart lines to the live price; the cart
  refetches and the error copy asks to confirm again) and `IDEMPOTENCY_KEY_REUSED`.

## 1.7.0

Online payments — additive; no storefront edit, no new runtime export.

- Checkout offers "Cartão de crédito" (`card_online`, paid on Mercado Pago's hosted checkout)
  when the store lists it; placing the order calls `POST /checkout/v1/orders/:id/pay` and hands
  off to Mercado Pago behind a "Levando você ao Mercado Pago…" state. With online Pix the Pix
  option says the QR comes on the next screen and confirms na hora.
- `/pedido/:id`: an online Pix is generated when the order has none, shows its countdown and
  turns into "Pagamento confirmado" when the live stream says so; an expired one offers "Gerar
  novo Pix". A card return (`?pagamento=retorno`) syncs with Core and shows approved / em
  análise / não aprovado ("Tentar de novo"). Refunds show the amount returned; a provider
  outage offers a retry and the store's WhatsApp. Offline orders are unchanged.
- The Mercado Pago hand-off only follows an `https:` URL (plain `http:` on `*.localhost` in
  dev); anything else from Core is treated as `PAYMENT_UNAVAILABLE`.
- New slot `checkout.PaymentStatus` (default in `@vendua/ui-defaults`); optional props
  `checkout.PixPayment.online/expiresAt`, `order.StatusPage.pickup`, `DeliveryOption.note`.
- Pickup: checkout and the order page show the store's pickup address and instructions.
- Scheduled products: `availabilityLabel` replaces "Esgotado" on cards and the product page.
- `Img` (and the default card/product images) get a `?w=` srcset for Core media when no CDN
  is configured.
- Types: `StoreProfile.pickup/onlinePayments`, `Order.payment.online/paidAt/refundedCents/
redirectUrl/pix.expiresAt`, `CatalogProduct.availabilityLabel` (and on kit picks), `PaymentNext`,
  `PaymentStatusKind`; `ERROR_CODES` adds `PAYMENT_NOT_REQUIRED`, `PAYMENT_UNAVAILABLE`,
  `PAYMENT_ONLINE`.

## 1.6.1

Navigation scroll — patch; no storefront edit, no new export.

- `StorefrontRoutes` now manages scroll: a new page opens at the top, a `#hash` link scrolls to its
  element (waiting for async content), back/forward restores the previous position. Same-path
  changes (`?query`, filters) leave the page where it is.

## 1.6.0

Live storefront — additive; no storefront edit, no new export.

- `VenduaProvider` holds one Core change stream (`GET /storefront/v1/events`, payload-free
  `catalog` / `store` / `surfaces` hints). `useCatalog`, `useProduct`, `useStore`,
  `useDeliveryZones` and `useNotices` revalidate in place when the merchant changes stock, prices,
  hours, pause state or a banner, with no loading flash. Paused while the tab is hidden; a
  reconnect resyncs; without a stream (proxy, capacity) reads behave exactly as before.
- Relays `vendua:change` on `document` so `v.js` (which polls at 60 s) reacts instantly.

## 1.5.0

Storefront experience — additive; existing stores need no edit.

- `sdk:bag-bar`: a sticky "ver sacola" bar on phones (count + Core's subtotal), hidden on the
  product, sacola, checkout and order pages. Placed by the `2026-09-bag-bar-on-layout` template
  migration.
- Product cards get a one-tap add: `catalog.ProductCard` receives `quickAdd` for products that
  need no choices (`CatalogProduct.needsChoices`, served by Core), with a "na sacola" toast.
- Banner notices sit in the page flow above the header instead of floating over it; transient
  errors and confirmations move to a bottom toast region (`data-vendua="toast-region"`).

## 1.4.1

- The not-found route marks itself `noindex` while mounted, so typo URLs stay out of
  search results (the SPA answers 200 for every path). No storefront edit.

## 1.4.0

Merchant admin support — additive, no storefront edit.

- Checkout offers only the payment methods the store accepts (`StoreProfile.paymentMethods`,
  set from the merchant admin); Core answers `PAYMENT_METHOD_UNAVAILABLE` for any other.
- `StoreProfile.logoUrl`: the logo the merchant uploaded.
- Editor preview: a storefront framed by the admin with `?vendua-preview=1` renders the
  editor's draft templates (postMessage), outlines the selected section and reports taps
  on sections back to the editor. Preview sessions send no analytics.

## 1.3.1

Default UI refresh — visual and behavioural polish in the SDK sections and
`@vendua/ui-defaults`; no API change, no storefront edit.

- Header: one row on phones (nav becomes a scrollable strip), translucent sticky bar,
  current-page nav link (`aria-current`), bag glyph and a count that bumps on change.
- Catalog: search matches category names too, shows a result count, clears with × or
  Esc and spans every category; sold-out items sort last; category titles carry counts;
  tabs scroll in one row on phones; skeleton cards while loading.
- Product cards: monogram placeholder, hover lift, "Encomenda" / "Últimas N" badges.
  Product page: sticky buy bar on phones, sticky media on desktop, pill qty stepper,
  radio/checkbox indicators on modifiers. "Você também pode gostar" never lists the
  product being viewed.
- `store.HoursTable` folds days with the same hours ("Todos os dias", "Seg – Sex")
  and marks today in the store's timezone.
- Cart lines get a thumbnail and cap qty at stock; the cart page's summary no longer
  repeats the lines. Checkout steps are a segmented track; the order page shows a
  progress track and a dotted timeline. Buttons show a spinner while `aria-busy`.
- Typography: one scale (12 · 14 · 15 · 16 · 18 · 20 + fluid display sizes) applied by
  role, weights 400 text / 500 UI / 600 emphasis, tightened display tracking, balanced
  headings and orphan-free paragraphs, tabular lining numerals for money; monograms and
  count badges trimmed to cap height so they sit on the optical centre. Order history
  rows read title / meta / total + status instead of one mixed line.
- `checkout.PixPayment` is phone-first: amount up top, a full-width copy button, the code
  on one line, three steps for the bank app, and the QR as the "another device" path
  (QR leads from 720px). The success card stops repeating the Pix how-to and "recebido".
- Animations respect `prefers-reduced-motion`.

## 1.3.0

- Live orders over **SSE**: `useOrder` reads Core's `GET /checkout/v1/orders/:id/events`
  through a header-authed `fetch` (EventSource can't send the session token). One
  stream carries every change; it drops while the tab is hidden, reconnects with
  backoff and `Last-Event-ID`, and falls back to the 1.2 long poll when no event
  stream gets through (an older Core, a buffering proxy). `useOrder` also returns
  `transport: 'stream' | 'poll' | null`.
- `checkout.SchedulePicker`'s default is a month **calendar** (`Calendar` from
  `@vendua/ui-defaults`): only Core's bookable days select, bounded month
  navigation, roving-tabindex keyboard grid (arrows, Home/End, PageUp/PageDown).

## 1.2.0

Commerce completeness (roadmap Phase 2) — additive; no storefront edit needed.

- Hooks: `useOrders(phone?)` (cross-device history, verified by an order number),
  `useLoyalty`, `useCep`, `useWaitlist`. `useOrder` is live by default (a Kernel-owned
  long poll woken by Core's `pg_notify`; pauses on hidden tabs); `{ live: false }` opts out.
- Cart mutations: kit `comboSelections`, structured delivery address + coordinates,
  `applyCoupon`/`removeCoupon`, `importItems`, `share` (`?cart=CODE`), `reorder`.
  `VenduaProvider` handles `?cart=` and `?cupom=` links.
- Kernel pages: checkout gains CEP autofill, "usar minha localização" (distance-priced
  zones), reference point, notes, coupon field, encomenda date picker with Pix-only
  enforcement, free-delivery progress; `/pedido/:id` shows items, notes, the Pix copia e
  cola + QR and "pedir de novo"; `/pedidos` merges this device's orders with the phone's
  and shows the loyalty card; `/sacola` gets the coupon field and "mandar sacola por link".
- SDK: `sdk:pix-info`, `sdk:loyalty-teaser` (placed on existing stores by the template
  migration `2026-09-loyalty-teaser-on-product`); purchase panel gallery, kit picker,
  stock-capped quantity, encomenda note; waitlist count on `sdk:notify-me`.
- 9 new slots (see API.md); new Core error codes in `ERROR_CODES`.

## 1.1.1

- Build plugin: the manifest's section catalog carries each section's area
  declaration order (`order`). Core stores manifests as jsonb, which reorders
  object keys, so template migrations picked areas in the wrong order — found
  in the canary review of `2026-09-delivery-eta-on-product` (the block landed
  in `after-cta`), rolled back, fixed here, re-applied.

## 1.1.0

- New SDK block `sdk:delivery-eta` (category `info`): delivery window and fee
  from Core's zones, pickup time from the store's prep time. Placed on existing
  stores by the template migration `2026-09-delivery-eta-on-product`
  (requires Kernel ≥ 1.1.0).

## 1.0.0

- Contract 2 (ADR 0018): page templates, SDK and store sections, blocks in
  category-typed areas, Kernel pages, styling API. Every slot has a default
  (`@vendua/ui-defaults`). Public surface frozen (API.md).
