<script lang="ts">
  import { onMount } from 'svelte';
  import { plans } from './live.svelte';
  import {
    APP_DELIVERY_BPS,
    APP_OWN_DELIVERY_BPS,
    MAX_DIGITS,
    brl,
    cents,
    commission,
    group,
  } from './money';

  // Without JavaScript (and before hydration) it shows the R$ 8.000 example, still.
  const PRESETS = [3000, 8000, 20000];
  const { bandeira } = plans;
  const plan = $derived(cents(bandeira.price));

  let live = $state(false);
  let digits = $state('8000');
  onMount(() => (live = true));

  const sales = $derived(Number(digits || 0) * 100);
  const low = $derived(commission(sales, APP_OWN_DELIVERY_BPS));
  const high = $derived(commission(sales, APP_DELIVERY_BPS));
  const scale = $derived(Math.max(high, plan));

  // the money that stays, large; the line under it says what it is, or why there's none
  const gain = $derived(
    high <= plan
      ? null
      : low >= plan
        ? `${brl(low - plan)} a ${brl(high - plan)}`
        : `até ${brl(high - plan)}`,
  );
  const line = $derived(
    !sales
      ? 'Digite quanto a loja vende num mês.'
      : low >= plan
        ? `a mais por mês no seu bolso, com o ${bandeira.short} no lugar da comissão.`
        : high > plan
          ? `a mais por mês no seu bolso, se o app faz a entrega. Com entrega própria, a comissão (${brl(low)}) fica abaixo do ${bandeira.short}.`
          : `Vendendo ${brl(sales)} por mês, a comissão do app fica abaixo dos ${brl(plan)} do ${bandeira.short}.`,
  );
  const bars = $derived([
    { id: 'high', name: 'Comissão com entrega do app', note: '23% das vendas', c: high },
    { id: 'low', name: 'Comissão com entrega própria', note: '12% das vendas', c: low },
    { id: 'plan', name: bandeira.name, note: 'o plano do mês, e só', c: plan },
  ]);

  // keep the dots as you type, and the caret where it was among the digits
  function onInput(e: Event & { currentTarget: HTMLInputElement }) {
    const el = e.currentTarget;
    const right = el.value.slice(el.selectionStart ?? el.value.length).replace(/\D/g, '').length;
    digits = el.value.replace(/\D/g, '').replace(/^0+/, '').slice(0, MAX_DIGITS);
    const shown = digits ? group(Number(digits)) : '';
    el.value = shown;
    let pos = shown.length;
    for (let n = 0; pos > 0 && n < right; pos--) if (/\d/.test(shown[pos - 1]!)) n++;
    el.setSelectionRange(pos, pos);
  }
</script>

<div class="calc">
  <div class="ask">
    <h3 class="t-title-1" id="calc-t">
      {#if live}<label for="vendas">Quanto você vende por mês num app?</label>{:else}Quanto você
        vende por mês num app?{/if}
    </h3>
    {#if live}
      <div class="field">
        <span class="cur" aria-hidden="true">R$</span>
        <input
          id="vendas"
          type="text"
          inputmode="numeric"
          autocomplete="off"
          maxlength="11"
          value={digits ? group(Number(digits)) : ''}
          oninput={onInput}
          aria-describedby="calc-fonte"
        />
      </div>
      <div class="presets" role="group" aria-label="Exemplos de vendas por mês">
        {#each PRESETS as p (p)}
          <button
            type="button"
            aria-pressed={digits === String(p)}
            onclick={() => (digits = String(p))}>R$ {group(p)}</button
          >
        {/each}
      </div>
    {:else}
      <p class="static tnum">Um exemplo: R$ {group(Number(digits))} por mês.</p>
    {/if}
  </div>

  <div class="gain tnum" aria-live="polite">
    {#if gain}<p class="big">{gain}</p>{/if}
    <p class="line">{line}</p>
  </div>

  <!-- one scale for the three: the plan's bar is as short as it really is next to the commission -->
  <ul class="bars tnum" role="list">
    {#each bars as b (b.id)}
      <li>
        <span class="who"><b>{b.name}</b> <small>{b.note}</small></span>
        <span class="track">
          <span class="bar" aria-hidden="true"
            ><i class={b.id} style="--p: {(b.c / scale).toFixed(4)}"></i></span
          >
          <strong>{brl(b.c)}</strong>
        </span>
      </li>
    {/each}
  </ul>

  <p class="fonte" id="calc-fonte">
    Comissões do iFood publicadas em blog-parceiros.ifood.com.br/taxas-ifood (atualizado em
    15/09/2026): 12% no Plano Básico e 23% no Plano Entrega, sem contar a taxa de pagamento online
    de 3,2% e a mensalidade. No Venduá, o Mercado Pago cobra a tarifa dele em cada pagamento online.
  </p>
</div>

<style>
  p {
    margin: 0;
  }
  .calc {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 24px;
    padding: 24px 20px;
    border-radius: var(--radius-xl);
    background: var(--surface);
    box-shadow: var(--shadow-e2), var(--highlight);
  }
  .ask {
    display: grid;
    align-content: start;
    gap: 16px;
    min-width: 0;
  }
  h3 {
    max-width: 18ch;
  }
  label {
    cursor: pointer;
  }
  .field {
    display: flex;
    align-items: baseline;
    gap: 8px;
    max-width: 340px;
    padding: 10px 16px;
    border-radius: var(--radius-md);
    background: var(--surface-sunken);
    box-shadow: inset 0 0 0 1.5px var(--line-strong);
  }
  .field:focus-within {
    box-shadow: inset 0 0 0 2px var(--primary);
  }
  .cur {
    font: 600 1.375rem/1 var(--font-display);
    color: color-mix(in srgb, var(--ink) 50%, var(--ink-muted));
  }
  input {
    flex: 1;
    min-width: 0;
    width: 100%;
    padding: 0;
    border: 0;
    background: none;
    color: var(--ink);
    font: 600 2rem/1.2 var(--font-display);
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    outline: none;
  }
  /* the ring goes on the whole field, R$ included */
  input:focus-visible {
    outline: none;
    box-shadow: none;
  }
  .field:has(input:focus-visible) {
    outline: 2px solid var(--spark);
    outline-offset: 2px;
  }
  .presets {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .presets button {
    min-height: 44px;
    padding: 0 14px;
    border: 0;
    border-radius: 999px;
    background: var(--hover);
    box-shadow: inset 0 0 0 1.5px var(--line-strong);
    font: 600 0.9375rem/1 var(--font-sans);
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }
  .presets button:hover {
    background: var(--press);
  }
  .presets button[aria-pressed='true'] {
    background: var(--primary);
    color: var(--on-primary);
    box-shadow: none;
  }
  .static {
    font: 600 1.25rem/1.3 var(--font-display);
  }

  .gain {
    display: grid;
    align-content: end;
    gap: 10px;
    min-width: 0;
  }
  .big {
    font: 700 clamp(2rem, 1.1rem + 4vw, 3.75rem) / 1 var(--font-display);
    letter-spacing: -0.05em;
    text-wrap: balance;
  }
  .line {
    max-width: 44ch;
    font-size: 1.0625rem;
    line-height: 1.5;
    color: color-mix(in srgb, var(--ink) 50%, var(--ink-muted));
  }

  /* the values share one column as wide as the longest, so every bar is drawn on the same scale and no
     value leaves the card */
  .bars {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 16px 10px;
    margin: 0;
    padding: 20px 0 0;
    border-top: 1px solid var(--line-strong);
    list-style: none;
  }
  .bars li {
    grid-column: 1 / -1;
    display: grid;
    grid-template-columns: subgrid;
    align-items: center;
    row-gap: 6px;
  }
  .who {
    grid-column: 1 / -1;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0 8px;
    line-height: 1.35;
  }
  .who b {
    font-weight: 650;
  }
  .who small {
    font-size: 0.875rem;
    color: color-mix(in srgb, var(--ink) 50%, var(--ink-muted));
  }
  .track {
    display: contents;
  }
  .bar {
    min-width: 0;
  }
  .bar i {
    display: block;
    width: max(6px, calc(100% * var(--p)));
    height: 30px;
    border-radius: 0 5px 5px 0;
    background: var(--warning);
    transition: width var(--duration-smooth) var(--ease-soft);
  }
  .bar .plan {
    background: var(--success);
  }
  .track strong {
    font: 700 1.1875rem/1 var(--font-display);
    letter-spacing: -0.02em;
    text-align: right;
    white-space: nowrap;
  }

  .fonte {
    max-width: 92ch;
    font-size: 0.8125rem;
    line-height: 1.5;
    color: var(--ink-muted);
  }
  @media (min-width: 900px) {
    .calc {
      grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
      gap: 36px 56px;
      padding: 44px;
    }
    .bars,
    .fonte {
      grid-column: 1 / -1;
    }
    .bars {
      grid-template-columns: 17rem minmax(0, 1fr) auto;
      gap: 12px 24px;
      padding-top: 32px;
    }
    .who {
      grid-column: auto;
      display: grid;
    }
    .bar i {
      height: 44px;
    }
    .track strong {
      font-size: 1.5rem;
    }
  }
</style>
