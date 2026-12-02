import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { SlotProps } from '@vendua/kernel';
import {
  adjustmentKind,
  DEFAULT_VOCABULARY,
  digitsOf,
  formatCents,
  formatCentsParts,
  isValidCep,
  lineSummary,
  maskCep,
  maskPhone,
  ORDER_STATE_LABEL,
  PAYMENT_METHOD_LABEL,
  plural,
} from '@vendua/kernel/rules';

// checkout.* defaults. Validation and the step machine live in the Kernel's
// checkout page; these only render. Field names/labels follow the conformance
// conventions (name/phone/neighborhood/street/number, radios, "Continuar").

export function CheckoutLayout({ steps, current, onStep, children }: SlotProps['checkout.Layout']) {
  return (
    <div className="v-checkout" data-part="root">
      <ol className="v-steps" data-part="steps" aria-label="Etapas do pedido">
        {steps.map((s, i) => (
          <li
            key={s.id}
            className="v-step"
            data-part="step"
            data-state={s.id === current ? 'current' : s.done ? 'done' : 'todo'}
            aria-current={s.id === current ? 'step' : undefined}
          >
            {s.done && s.id !== current ? (
              <button type="button" className="v-step-btn" onClick={() => onStep(s.id)}>
                <span className="v-step-n">{i + 1}</span> {s.label}
              </button>
            ) : (
              <span className="v-step-btn">
                <span className="v-step-n">{i + 1}</span> {s.label}
              </span>
            )}
          </li>
        ))}
      </ol>
      <div className="v-checkout-body" data-part="body">
        {children}
      </div>
    </div>
  );
}

export function CheckoutSummary({
  cart,
  currency,
  paymentLabel,
  showMinOrder = true,
  vocabulary = DEFAULT_VOCABULARY,
}: SlotProps['checkout.Summary']) {
  const t = cart.totals;
  const adjustment = t.paymentAdjustmentCents ?? 0;
  const adjustKind = adjustmentKind({ fixedCents: adjustment });
  const count = cart.items.reduce((n, i) => n + i.qty, 0);
  const manualQuote =
    cart.delivery?.mode === 'delivery' && cart.deliveryPolicy === 'pickup_or_quote';
  return (
    <section
      className="v-summary"
      data-vendua="checkout-summary"
      data-part="root"
      aria-label="Resumo do pedido"
    >
      <header className="v-summary-head" data-part="head">
        <h2 className="v-summary-title">Seu pedido</h2>
        <span className="v-muted v-num">
          {count} {plural(count, vocabulary.itemSingular, vocabulary.itemPlural)}
        </span>
      </header>
      <ul className="v-summary-lines" data-part="lines">
        {cart.items.map((i) => (
          <li key={i.id} className="v-summary-line">
            <span>
              <span className="v-summary-qty v-num">{i.qty}×</span> {i.name}
              {i.modifiers.length || i.combo?.length ? (
                <span className="v-muted v-line-mods"> — {lineSummary(i, currency)}</span>
              ) : null}
              {i.note ? (
                <span className="v-line-note" data-part="item-note">
                  <span className="v-sr">Observação: </span>
                  {i.note}
                </span>
              ) : null}
            </span>
            <span className="v-num">{formatCents(i.lineTotalCents, currency)}</span>
          </li>
        ))}
      </ul>
      <dl className="v-summary-totals" data-part="totals">
        <div>
          <dt>Subtotal</dt>
          <dd className="v-num" data-vendua="subtotal">
            {formatCents(t.subtotalCents, currency)}
          </dd>
        </div>
        {cart.delivery?.mode === 'delivery' && cart.deliveryPolicy !== 'pickup_only' ? (
          <div>
            <dt>
              {cart.vehicle === 'car'
                ? 'Entrega de carro'
                : cart.vehicle === 'moto'
                  ? 'Entrega de moto'
                  : 'Entrega'}
              {cart.delivery.neighborhood ? ` · ${cart.delivery.neighborhood}` : ''}
            </dt>
            <dd className="v-num" data-vendua="delivery-fee">
              {manualQuote
                ? 'A cotar'
                : t.deliveryFeeCents > 0
                  ? formatCents(t.deliveryFeeCents, currency)
                  : 'grátis'}
            </dd>
          </div>
        ) : null}
        {t.discountCents ? (
          <div data-part="discount">
            <dt>Desconto{cart.coupon ? ` · ${cart.coupon.code}` : ''}</dt>
            <dd className="v-num" data-vendua="discount">
              −{formatCents(t.discountCents, currency)}
            </dd>
          </div>
        ) : null}
        {adjustKind ? (
          <div data-part="payment-adjustment" data-kind={adjustKind}>
            <dt>
              {adjustKind === 'discount' ? 'Desconto' : 'Acréscimo'}
              {paymentLabel ? ` · ${paymentLabel}` : ' do pagamento'}
            </dt>
            <dd className="v-num" data-vendua="payment-adjustment">
              {adjustKind === 'discount' ? '−' : '+'}
              {formatCents(Math.abs(adjustment), currency)}
            </dd>
          </div>
        ) : null}
        <div className="v-summary-total">
          <dt>{manualQuote ? 'Total sem frete' : 'Total'}</dt>
          <dd className="v-num" data-vendua="total">
            {formatCents(t.totalCents, currency)}
          </dd>
        </div>
      </dl>
      {cart.delivery?.mode === 'delivery' &&
      t.freeDeliveryRemainingCents != null &&
      t.freeDeliveryThresholdCents != null ? (
        t.freeDeliveryRemainingCents > 0 ? (
          <div className="v-progress" data-part="free-delivery" role="status">
            <p>
              Faltam {formatCents(t.freeDeliveryRemainingCents, currency)} para{' '}
              <strong>entrega grátis</strong>.
            </p>
            <progress
              max={t.freeDeliveryThresholdCents}
              value={t.freeDeliveryThresholdCents - t.freeDeliveryRemainingCents}
            />
          </div>
        ) : (
          <p className="v-note" data-part="free-delivery" role="status">
            Você ganhou entrega grátis!
          </p>
        )
      ) : null}
      {showMinOrder && t.belowMinOrder ? (
        <p className="v-alert" role="status" data-part="min-order">
          Faltam {formatCents(t.remainingMinOrderCents, currency)} para o pedido mínimo de{' '}
          {formatCents(t.minOrderCents, currency)}.
        </p>
      ) : null}
    </section>
  );
}

function Field({
  id,
  label,
  error,
  children,
}: {
  id: string;
  label: string;
  error: string | undefined;
  children: React.ReactNode;
}) {
  return (
    <div className="v-field" data-part="field" data-invalid={error ? true : undefined}>
      <label className="v-label" htmlFor={id}>
        {label}
      </label>
      {children}
      {error ? (
        <p className="v-field-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** "Rua" with the streets Core found for what is typed (Kernel 1.28): an ARIA 1.2 combobox */
function StreetInput({
  value,
  onChange,
  invalid,
  suggestions,
  onPick,
}: {
  value: string;
  onChange: (street: string) => void;
  invalid: Record<string, unknown>;
  suggestions: { id: string; label: string; detail?: string }[] | undefined;
  onPick: ((id: string) => void) | undefined;
}) {
  // open only once the shopper types: a form filled from a CEP or a saved address stays quiet
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const closing = useRef<ReturnType<typeof setTimeout>>(undefined);
  const list = onPick ? (suggestions ?? []) : [];
  const shown = open && list.length > 0;
  useEffect(() => setActive(-1), [suggestions]);
  useEffect(() => () => clearTimeout(closing.current), []);
  const pick = (id: string) => {
    setOpen(false);
    setActive(-1);
    onPick?.(id);
  };
  return (
    <>
      <input
        id="checkout-street"
        name="street"
        className="v-input"
        autoComplete="address-line1"
        maxLength={120}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        {...(onPick
          ? {
              role: 'combobox',
              'aria-autocomplete': 'list' as const,
              'aria-expanded': shown,
              'aria-controls': 'checkout-street-list',
              ...(shown && active >= 0
                ? { 'aria-activedescendant': `checkout-street-option-${active}` }
                : {}),
              // a tap on a row lands before the list goes away
              onBlur: () => {
                closing.current = setTimeout(() => setOpen(false), 150);
              },
              onFocus: () => clearTimeout(closing.current),
              onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
                if (!list.length) return;
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  setOpen(true);
                  const n = list.length;
                  setActive((i) => (e.key === 'ArrowDown' ? (i + 1) % n : i <= 0 ? n - 1 : i - 1));
                } else if (e.key === 'Enter' && shown && active >= 0) {
                  e.preventDefault();
                  pick(list[active]!.id);
                } else if (e.key === 'Escape' && shown) {
                  e.preventDefault();
                  setOpen(false);
                }
              },
            }
          : {})}
        {...invalid}
      />
      {onPick ? (
        <div className="v-suggest" data-part="street-suggestions" hidden={!shown}>
          <ul className="v-suggest-list" role="listbox" id="checkout-street-list" aria-label="Ruas">
            {list.map((s, i) => (
              <li
                key={s.id}
                id={`checkout-street-option-${i}`}
                className="v-suggest-option"
                data-part="street-suggestion"
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(s.id)}
              >
                <span className="v-suggest-label">{s.label}</span>
                {s.detail ? <span className="v-suggest-detail">{s.detail}</span> : null}
              </li>
            ))}
          </ul>
          <p className="v-suggest-credit" aria-hidden="true">
            © OpenStreetMap
          </p>
        </div>
      ) : null}
      {onPick ? (
        <span className="v-suggest-status" role="status">
          {shown
            ? list.length === 1
              ? '1 rua encontrada'
              : `${list.length} ruas encontradas`
            : ''}
        </span>
      ) : null}
    </>
  );
}

export function AddressForm({
  value,
  onChange,
  errors,
  part,
  neighborhoods,
  onCep,
  cepStatus,
  onLocate,
  locateStatus,
  zoneHint,
  savedAddresses,
  savedAddressId,
  onPickAddress,
  nameOnly,
  streetSuggestions,
  onPickStreet,
}: SlotProps['checkout.AddressForm']) {
  const err = (k: keyof typeof errors) => errors[k];
  const aria = (k: keyof typeof errors) =>
    errors[k] ? { 'aria-invalid': true as const, 'aria-describedby': `checkout-${k}-error` } : {};
  if (part === 'customer') {
    return (
      <fieldset className="v-fieldset" data-part="root">
        <legend className="v-legend">Seus dados</legend>
        <Field id="checkout-name" label={nameOnly ? 'Seu nome' : 'Nome'} error={err('name')}>
          <input
            id="checkout-name"
            name="name"
            className="v-input"
            autoComplete="name"
            maxLength={nameOnly ? 80 : 120}
            value={value.name}
            onChange={(e) => onChange({ name: e.target.value })}
            {...aria('name')}
          />
        </Field>
        {nameOnly ? (
          <p className="v-muted" data-part="name-note">
            A equipe chama você por esse nome.
          </p>
        ) : (
          <Field id="checkout-phone" label="WhatsApp" error={err('phone')}>
            <input
              id="checkout-phone"
              name="phone"
              type="tel"
              inputMode="tel"
              className="v-input"
              autoComplete="tel"
              maxLength={20}
              placeholder="(00) 00000-0000"
              value={maskPhone(value.phone)}
              onChange={(e) => onChange({ phone: maskPhone(e.target.value) })}
              {...aria('phone')}
            />
          </Field>
        )}
        <label className="v-check" data-part="remember">
          <input
            type="checkbox"
            checked={value.remember}
            onChange={(e) => onChange({ remember: e.target.checked })}
          />{' '}
          Lembrar meus dados neste aparelho
        </label>
      </fieldset>
    );
  }
  return (
    <fieldset className="v-fieldset" data-part="root">
      <legend className="v-legend">Endereço de entrega</legend>
      {savedAddresses?.length && onPickAddress ? (
        <div
          className="v-options v-saved-addresses"
          role="radiogroup"
          aria-label="Endereços salvos neste aparelho"
          data-part="saved-addresses"
        >
          {savedAddresses.map((a) => (
            <label
              key={a.id}
              className="v-option"
              data-part="saved-address"
              data-selected={savedAddressId === a.id || undefined}
            >
              <input
                type="radio"
                name="saved-address"
                value={a.id}
                checked={savedAddressId === a.id}
                onChange={() => onPickAddress(a.id)}
              />
              <span className="v-option-label">{a.label}</span>
              {a.detail ? <span className="v-option-detail v-muted">{a.detail}</span> : null}
            </label>
          ))}
          <label
            className="v-option"
            data-part="saved-address"
            data-selected={savedAddressId == null || undefined}
          >
            <input
              type="radio"
              name="saved-address"
              value=""
              checked={savedAddressId == null}
              onChange={() => onPickAddress(null)}
            />
            <span className="v-option-label">Outro endereço</span>
          </label>
        </div>
      ) : null}
      {onLocate ? (
        <div className="v-locate" data-part="locate">
          <button
            type="button"
            className="v-btn v-btn-ghost"
            onClick={onLocate}
            disabled={locateStatus === 'pending'}
          >
            {locateStatus === 'pending' ? 'Localizando…' : 'Usar minha localização'}
          </button>
          {locateStatus === 'denied' ? (
            <span className="v-muted" role="status">
              Sem acesso à localização — preencha o endereço.
            </span>
          ) : locateStatus === 'out_of_zone' ? (
            <span className="v-muted" role="status">
              Sua localização fica fora da área de entrega.
            </span>
          ) : locateStatus === 'located' ? (
            <span className="v-muted" role="status">
              Localização usada para calcular a entrega.
            </span>
          ) : null}
        </div>
      ) : null}
      {onCep ? (
        <Field id="checkout-cep" label="CEP" error={err('cep')}>
          <input
            id="checkout-cep"
            name="cep"
            className="v-input v-input-short"
            inputMode="numeric"
            autoComplete="postal-code"
            maxLength={9}
            placeholder="00000-000"
            value={value.cep ?? ''}
            onChange={(e) => {
              const cep = maskCep(e.target.value);
              onChange({ cep });
              if (isValidCep(cep)) onCep(digitsOf(cep));
            }}
            aria-describedby="checkout-cep-status"
          />
          <span id="checkout-cep-status" className="v-muted" role="status">
            {cepStatus === 'pending'
              ? 'Buscando endereço…'
              : cepStatus === 'not_found'
                ? 'CEP não encontrado — preencha à mão.'
                : cepStatus === 'unavailable'
                  ? 'Busca de CEP indisponível — preencha à mão.'
                  : ''}
          </span>
        </Field>
      ) : null}
      <Field id="checkout-neighborhood" label="Bairro" error={err('neighborhood')}>
        <input
          id="checkout-neighborhood"
          name="neighborhood"
          className="v-input"
          list="checkout-neighborhoods"
          maxLength={80}
          value={value.neighborhood}
          onChange={(e) => onChange({ neighborhood: e.target.value })}
          {...aria('neighborhood')}
        />
        <datalist id="checkout-neighborhoods">
          {neighborhoods.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
      </Field>
      <div className="v-field-row">
        <Field id="checkout-street" label="Rua" error={err('street')}>
          <StreetInput
            value={value.street}
            onChange={(street) => onChange({ street })}
            invalid={aria('street')}
            suggestions={streetSuggestions}
            onPick={onPickStreet}
          />
        </Field>
        <Field id="checkout-number" label="Número" error={err('number')}>
          <input
            id="checkout-number"
            name="number"
            className="v-input v-input-short"
            inputMode="numeric"
            maxLength={10}
            value={value.number}
            onChange={(e) => onChange({ number: e.target.value })}
            {...aria('number')}
          />
        </Field>
      </div>
      <Field id="checkout-complement" label="Complemento (opcional)" error={err('complement')}>
        <input
          id="checkout-complement"
          name="complement"
          className="v-input"
          autoComplete="address-line2"
          maxLength={80}
          value={value.complement}
          onChange={(e) => onChange({ complement: e.target.value })}
        />
      </Field>
      {value.reference !== undefined ? (
        <Field
          id="checkout-reference"
          label="Ponto de referência (opcional)"
          error={err('reference')}
        >
          <input
            id="checkout-reference"
            name="reference"
            className="v-input"
            maxLength={120}
            value={value.reference}
            onChange={(e) => onChange({ reference: e.target.value })}
          />
        </Field>
      ) : null}
      {zoneHint ? (
        <p className="v-note" data-part="zone" role="status">
          {zoneHint}
        </p>
      ) : null}
    </fieldset>
  );
}

export function DeliveryOptions({
  options,
  selected,
  onSelect,
}: SlotProps['checkout.DeliveryOptions']) {
  // Kernel 1.22 — at a table the order goes to the table: one option, already chosen
  const atTable = options.length > 0 && options.every((o) => o.mode === 'dine_in');
  return (
    <fieldset className="v-fieldset" data-part="root" data-mode={atTable ? 'dine_in' : undefined}>
      <legend className="v-legend">
        {atTable ? 'Seu pedido vai para' : 'Como você quer receber?'}
      </legend>
      <div
        className="v-options"
        role="radiogroup"
        aria-label={atTable ? 'Mesa' : 'Entrega ou retirada'}
      >
        {options.map((o) => (
          <label
            key={o.mode}
            className="v-option"
            data-part="option"
            data-mode={o.mode}
            data-selected={o.mode === selected || undefined}
          >
            <input
              type="radio"
              name="delivery-mode"
              value={o.mode}
              checked={o.mode === selected}
              disabled={o.disabled}
              onChange={() => onSelect(o.mode)}
            />
            <OptionIcon kind={o.mode} />
            <span className="v-option-label">{o.label}</span>
            {o.detail ? <span className="v-option-detail v-muted">{o.detail}</span> : null}
            {o.note && o.mode === selected ? (
              <span className="v-option-note" data-part="option-note">
                {o.note}
              </span>
            ) : null}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function PaymentMethods({
  methods,
  selected,
  onSelect,
  changeForCents,
  onChangeFor,
  changeForError,
  currency = 'BRL',
}: SlotProps['checkout.PaymentMethods']) {
  return (
    <fieldset className="v-fieldset" data-part="root">
      <legend className="v-legend">Pagamento</legend>
      <div className="v-options" role="radiogroup" aria-label="Forma de pagamento">
        {methods.map((m) => (
          <label
            key={m.id}
            className="v-option"
            data-part="option"
            data-method={m.id}
            data-selected={m.id === selected || undefined}
          >
            <input
              type="radio"
              name="payment-method"
              value={m.id}
              checked={m.id === selected}
              onChange={() => onSelect(m.id)}
            />
            <OptionIcon kind={m.id} />
            <span className="v-option-label">
              {m.label}
              {m.adjustment ? (
                <span
                  className="v-option-adjust v-num"
                  data-part="adjustment"
                  data-kind={m.adjustment.kind}
                >
                  <span className="v-sr">
                    {m.adjustment.kind === 'discount'
                      ? ' desconto de '
                      : m.adjustment.kind === 'surcharge'
                        ? ' acréscimo de '
                        : ' ajuste de '}
                  </span>
                  {m.adjustment.label}
                </span>
              ) : null}
            </span>
            {m.detail ? <span className="v-option-detail v-muted">{m.detail}</span> : null}
          </label>
        ))}
      </div>
      {selected === 'cash' && onChangeFor ? (
        <CashChange
          cents={changeForCents ?? null}
          onChange={onChangeFor}
          error={changeForError}
          currency={currency}
        />
      ) : null}
    </fieldset>
  );
}

// a line glyph per way to receive and to pay, drawn like the rest of the chrome; an id
// without one (a future method) shows none rather than a wrong one
const OPTION_GLYPHS: Record<string, ReactNode> = {
  delivery: (
    <>
      <circle cx="5.5" cy="17" r="3.2" />
      <circle cx="18.5" cy="17" r="3.2" />
      <path d="M5.5 17h5l3.5-7h3l1.5 7M14 10l-1.6-3H10M8.5 10.5h4" />
    </>
  ),
  pickup: (
    <>
      <path d="M5.2 8.5h13.6l-1 11a1.5 1.5 0 0 1-1.5 1.4H7.7a1.5 1.5 0 0 1-1.5-1.4Z" />
      <path d="M9 11V7a3 3 0 0 1 6 0v4" />
    </>
  ),
  dine_in: (
    <>
      <path d="M7 3v18M4.5 3v5a2.5 2.5 0 0 0 5 0V3" />
      <path d="M18 21V3c-2 0-3.5 2.5-3.5 6.5 0 2.5 1.2 3.5 3.5 3.5" />
    </>
  ),
  pix: (
    <>
      <rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.2" />
      <rect x="14" y="3.5" width="6.5" height="6.5" rx="1.2" />
      <rect x="3.5" y="14" width="6.5" height="6.5" rx="1.2" />
      <path d="M14 14h2.5v2.5H14ZM20.5 14v.01M14 20.5h.01M17.5 20.5h3v-3" />
    </>
  ),
  card: (
    <>
      <rect x="2.5" y="5.5" width="19" height="13" rx="2" />
      <path d="M2.5 10h19M6.5 14.5h4" />
    </>
  ),
  cash: (
    <>
      <rect x="2.5" y="6.5" width="19" height="11" rx="2" />
      <circle cx="12" cy="12" r="2.4" />
      <path d="M6 12h.01M18 12h.01" />
    </>
  ),
  tab: (
    <>
      <path d="M6 2.5h12v19l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4-2 1.4Z" />
      <path d="M9 8h6M9 12h6M9 16h3" />
    </>
  ),
  // a store's own method (Kernel 1.33): a social currency, a local voucher
  wallet: (
    <>
      <path d="M4.5 7.5V7a2.5 2.5 0 0 1 2.5-2.5h10.5v3" />
      <rect x="2.5" y="7.5" width="19" height="12" rx="2.2" />
      <path d="M21.5 11.5h-4a2 2 0 0 0 0 4h4" />
    </>
  ),
};
const GLYPH_OF: Record<string, string> = {
  card_online: 'card',
  card_on_delivery: 'card',
  meal_voucher: 'card',
};

function OptionIcon({ kind }: { kind: string }) {
  const glyph = OPTION_GLYPHS[GLYPH_OF[kind] ?? (kind.startsWith('custom_') ? 'wallet' : kind)];
  if (!glyph) return null;
  return (
    <span className="v-option-icon" data-part="option-icon" aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        width="22"
        height="22"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        focusable="false"
      >
        {glyph}
      </svg>
    </span>
  );
}

/** "50", "50,5", "1.000,00", "R$ 120" → cents; null when there's no number. A separator
 *  followed by one or two digits is the decimal one, any other groups thousands. */
function amountCents(text: string): number | null {
  const t = text.replace(/[^\d.,]/g, '');
  if (!/\d/.test(t)) return null;
  const sep = Math.max(t.lastIndexOf(','), t.lastIndexOf('.'));
  const decimal = sep >= 0 && t.length - sep - 1 <= 2;
  const whole = (decimal ? t.slice(0, sep) : t).replace(/\D/g, '') || '0';
  const frac = decimal ? t.slice(sep + 1).padEnd(2, '0') : '00';
  const cents = Number(whole) * 100 + Number(frac);
  return Number.isSafeInteger(cents) ? cents : null;
}

// Kernel 1.17 — whether it covers the total is Core's call (INVALID_CHANGE comes back as `error`)
function CashChange({
  cents,
  onChange,
  error,
  currency,
}: {
  cents: number | null;
  onChange: (cents: number | null) => void;
  error: string | undefined;
  currency: string;
}) {
  const [text, setText] = useState(() => (cents ? formatCentsParts(cents, currency).amount : ''));
  const [none, setNone] = useState(false);
  const { symbol, symbolFirst } = formatCentsParts(0, currency);
  const invalid = !!error && !none;
  return (
    <div className="v-change" data-part="change" role="group" aria-labelledby="v-change-title">
      <p className="v-change-title" id="v-change-title">
        Precisa de troco?
      </p>
      <div className="v-field" data-invalid={invalid || undefined}>
        <label className="v-label" htmlFor="v-change-for">
          Troco para
        </label>
        <div className="v-money" data-symbol={symbolFirst ? 'before' : 'after'}>
          <span className="v-money-symbol" aria-hidden="true">
            {symbol}
          </span>
          <input
            id="v-change-for"
            name="change-for"
            className="v-input v-num"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0,00"
            maxLength={12}
            value={text}
            disabled={none}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? 'v-change-error' : undefined}
            onChange={(e) => {
              const t = e.target.value.replace(/[^\d.,]/g, '');
              setText(t);
              onChange(amountCents(t));
            }}
            onBlur={() => {
              const c = amountCents(text);
              if (c !== null) setText(formatCentsParts(c, currency).amount);
            }}
          />
        </div>
        {invalid ? (
          <p className="v-field-error" id="v-change-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <label className="v-check" data-part="no-change">
        <input
          type="checkbox"
          name="no-change"
          checked={none}
          onChange={(e) => {
            setNone(e.target.checked);
            if (e.target.checked) {
              setText('');
              onChange(null);
            }
          }}
        />
        Não preciso de troco
      </label>
    </div>
  );
}

export function SuccessPage({ order, currency }: SlotProps['checkout.SuccessPage']) {
  // the Pix card right below carries the how-to; here only what's left to do
  const pay = order.payment;
  const pixDue =
    pay.method === 'pix' && pay.status === 'pending' && (!!pay.pix || pay.online === true);
  const cardDue =
    pay.method === 'card_online' && ['pending', 'failed', 'expired'].includes(pay.status);
  return (
    <section
      className="v-panel v-success"
      data-vendua="checkout-success"
      data-part="root"
      role="status"
    >
      {/* the number the counter calls out, as big as a bakery ticket's; the title says it too */}
      <p className="v-success-stub" data-part="stub" aria-hidden="true">
        <span>Pedido</span>
        <strong className="v-num">{order.number}</strong>
      </p>
      <svg
        className="v-success-icon"
        data-part="icon"
        viewBox="0 0 24 24"
        width="40"
        height="40"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="11" fill="currentColor" />
        <path
          d="m7 12.5 3.2 3.2L17 9"
          fill="none"
          stroke="var(--v-color-surface, #fff)"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <h1 className="v-page-title" data-part="title">
        Pedido <span className="v-success-n">#{order.number}</span> recebido!
      </h1>
      <p className="v-muted" data-part="body">
        {/* the title already says "recebido" — the state only earns a mention once it moves on */}
        {[
          order.state === 'placed' ? null : (ORDER_STATE_LABEL[order.state] ?? order.state),
          formatCents(order.totalCents, currency),
          order.payment.label ?? PAYMENT_METHOD_LABEL[order.payment.method] ?? order.payment.method,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {pixDue ? (
        <p className="v-success-next" data-part="next">
          {pay.online
            ? 'Falta só o Pix — a confirmação aparece aqui assim que o pagamento cair.'
            : 'Falta só o Pix — assim que o pagamento cair, o pedido vai para a loja.'}
        </p>
      ) : cardDue ? (
        <p className="v-success-next" data-part="next">
          Falta só o pagamento no cartão.
        </p>
      ) : order.delivery.mode === 'dine_in' ? (
        <p className="v-success-next" data-part="next">
          A equipe confirma o pedido e traz até a {order.delivery.table ?? 'mesa'}.
        </p>
      ) : order.payment.instructions ? (
        <p className="v-note" data-part="instructions">
          {order.payment.instructions}
        </p>
      ) : null}
    </section>
  );
}

export function EmptyCart({
  onBrowse,
  vocabulary = DEFAULT_VOCABULARY,
}: SlotProps['checkout.EmptyCart']) {
  return (
    <div className="v-panel v-empty" data-vendua="empty-cart" data-part="root">
      <BagIcon />
      <p className="v-panel-title" data-part="title">
        Nada {vocabulary.inBag} ainda.
      </p>
      <p className="v-muted" data-part="body">
        Escolha algo no cardápio — fica tudo guardado neste aparelho.
      </p>
      <button type="button" className="v-btn v-btn-accent" data-part="browse" onClick={onBrowse}>
        Ver cardápio
      </button>
    </div>
  );
}

function BagIcon() {
  return (
    <svg
      className="v-empty-icon"
      data-part="icon"
      viewBox="0 0 48 48"
      width="56"
      height="56"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M10 16h28l-2.2 22.4A4 4 0 0 1 31.8 42H16.2a4 4 0 0 1-4-3.6z" />
      <path d="M18 20v-6a6 6 0 0 1 12 0v6" />
    </svg>
  );
}
