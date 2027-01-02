<script lang="ts">
  import Section from '$lib/components/Section.svelte';
  import Start from '$lib/components/Start.svelte';
  import { onMount } from 'svelte';
  import { loadLivePlans, plans } from '$lib/plans/live.svelte';
  import Calculator from '$lib/plans/Calculator.svelte';
  import Cards from '$lib/plans/Cards.svelte';
  import Compare from '$lib/plans/Compare.svelte';

  // In the order people decide: what it costs to start (nothing), which plan, line by line for who
  // wants it, and what the commission they pay today would buy.
  const { mirim, bandeira } = plans;
  // the CRM's prices replace the built ones in place (cards, table, calculator, the night's FAQ)
  onMount(() => void loadLivePlans());
</script>

<Section id="preco" sky="linear-gradient(var(--sky-3), var(--sky-4))" labelledby="preco-t">
  <div class="head">
    <h2 id="preco-t" class="t-display">Venda 10 ou 1.000 pedidos, o preço é o mesmo.</h2>
    <p class="t-lede">
      Você paga só o plano do mês para a Venduá, no Pix ou no cartão, pelo Mercado Pago. Nenhuma
      comissão por pedido.
    </p>
  </div>

  {#if bandeira.trial && bandeira.available}
    <div class="trial">
      <p class="trial-t">
        {#if mirim.available && mirim.trial === bandeira.trial}
          Mirim e Bandeira começam com {bandeira.trial}, sem cartão.
        {:else}
          Comece pelo {bandeira.name}: {bandeira.trial}, sem cartão.
        {/if}
      </p>
      <Start tone="after" plano={bandeira.id} label="Criar loja no {bandeira.short}" />
    </div>
  {/if}

  <Cards />

  <div class="more">
    <Compare />
    <Calculator />
  </div>
</Section>

<style>
  .head {
    display: grid;
    gap: 14px;
  }
  @media (min-width: 1000px) {
    .head {
      grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
      align-items: end;
      gap: 56px;
    }
  }
  /* cut from the hero's counter: the first thing to read under the promise, and a way in */
  .trial {
    display: grid;
    justify-items: start;
    align-items: center;
    gap: 16px 32px;
    margin-block: clamp(24px, 4vw, 44px) clamp(28px, 5vw, 64px);
    padding: 22px clamp(20px, 3vw, 36px);
    border-radius: var(--radius-lg);
    background: var(--counter);
    color: var(--after-ink);
  }
  .trial-t {
    font: 600 clamp(1.25rem, 1.05rem + 1.1vw, 1.75rem) / 1.25 var(--font-display);
    letter-spacing: -0.02em;
    text-wrap: balance;
  }
  @media (min-width: 768px) {
    .trial {
      grid-template-columns: minmax(0, 1fr) auto;
    }
  }
  .more {
    display: grid;
    gap: 20px;
    margin-top: clamp(28px, 5vw, 64px);
  }
</style>
