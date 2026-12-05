<script lang="ts">
  import Section from '$lib/components/Section.svelte';
  import Start from '$lib/components/Start.svelte';
  import { onMount } from 'svelte';
  import { loadLivePlans, plans } from '$lib/plans/live.svelte';
  import Calculator from '$lib/plans/Calculator.svelte';
  import Cards from '$lib/plans/Cards.svelte';
  import Compare from '$lib/plans/Compare.svelte';

  const { mirim, bandeira } = plans;
  // the CRM's prices replace the built ones in place (cards, table, calculator, the night's FAQ)
  onMount(() => void loadLivePlans());
</script>

<Section id="preco" sky="linear-gradient(var(--sky-3), var(--sky-4))" labelledby="preco-t">
  <div class="top">
    <header class="head">
      <h2 id="preco-t" class="t-display">Seu delivery sem comissão por pedido.</h2>
      <p class="t-lede">
        Você paga só o plano do mês para a Venduá. Pix todo mês ou cartão, pelo Mercado Pago.
      </p>
    </header>

    {#if bandeira.trial && bandeira.available}
      <div class="trial">
        <p class="trial-t">
          {#if mirim.available && mirim.trial === bandeira.trial}
            Mirim e Bandeira começam com {bandeira.trial}, sem cartão.
          {:else}
            Comece pelo {bandeira.name}: {bandeira.trial}, sem cartão.
          {/if}
        </p>
        <Start plano={bandeira.id} placement="plan" label="Criar loja no {bandeira.short}" />
      </div>
    {/if}
  </div>

  <Cards />

  <div class="more">
    <Compare />
    <Calculator />
  </div>
</Section>

<style>
  .top {
    display: grid;
    gap: 28px 56px;
    align-items: end;
    margin-bottom: clamp(52px, 7vw, 80px);
  }
  @media (min-width: 1024px) {
    /* the strip hugs its words at the right, a sticker rather than a band of empty lime */
    .top {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .trial {
      justify-self: end;
      max-width: 30rem;
    }
  }
  .head {
    display: grid;
    gap: 16px;
  }
  .trial {
    display: grid;
    justify-items: start;
    gap: 14px;
    padding: 20px 20px 22px;
    border-radius: var(--radius-lg);
    background: var(--spark);
    color: var(--on-spark);
    rotate: -0.6deg;
  }
  .trial-t {
    font: 600 1.375rem/1.25 var(--font-display);
    letter-spacing: -0.015em;
    max-width: 26ch;
    text-wrap: balance;
  }
  .trial :global(.start) {
    margin: 0;
  }
  @media (max-width: 559px) {
    .top {
      gap: 16px;
      margin-bottom: 36px;
    }
    .head {
      gap: 10px;
    }
    .trial {
      gap: 10px;
      padding: 14px 16px 16px;
    }
    .trial-t {
      font-size: 1.1875rem;
    }
  }
  @media (min-width: 1024px) {
    .trial {
      padding: 26px 30px 28px;
    }
  }
  @media (prefers-color-scheme: dark) {
    .trial {
      background: var(--spark-soft);
      color: var(--ink);
      box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--spark) 40%, transparent);
    }
  }

  .more {
    display: grid;
    gap: 16px;
    margin-top: clamp(24px, 5vw, 56px);
  }
</style>
