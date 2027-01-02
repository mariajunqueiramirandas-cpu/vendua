<script lang="ts">
  import KindArt, { type Kind } from '$lib/components/KindArt.svelte';
  import Section from '$lib/components/Section.svelte';
  import { nicheFor, niches } from '$lib/pages';

  // The display case: four kitchens on the top shelf, each with how its orders work; the others on the
  // shelf below, drawing and name. Every kind of shop is linked once (the e2e counts them).
  const kinds: { art: Kind; name: string; how: string }[] = [
    {
      art: 'bolo',
      name: 'Doces e bolos',
      how: 'O cliente escolhe a data, e a encomenda entra no seu calendário com sabor, tamanho e pagamento.',
    },
    {
      art: 'marmita',
      name: 'Marmitas',
      how: 'O cardápio muda sozinho do almoço para a janta, e o estoque desconta a cada pedido.',
    },
    {
      art: 'burger',
      name: 'Hambúrgueres',
      how: 'Ponto da carne, bacon a mais, batata do combo: o pedido chega montado e já somado.',
    },
    {
      art: 'pao',
      name: 'Pães e fornadas',
      how: 'Acabou a fornada, quem queria entra na lista de espera. Saiu outra, a loja avisa.',
    },
  ];
  const more = niches.filter((n) => !kinds.some((k) => k.art === n.kind));
  const name = (label: string) => {
    const s = label.replace(/^Para /, '');
    return s[0]!.toUpperCase() + s.slice(1);
  };
</script>

<Section
  id="para-quem"
  tone="day"
  sky="linear-gradient(180deg, var(--sky-1), var(--sky-2))"
  labelledby="para-quem-t"
>
  <div class="head">
    <h2 id="para-quem-t" class="t-display">Feito pra quem faz.</h2>
    <p class="t-lede">
      Bolo tem data, marmita tem hora, hambúrguer tem adicional. A sua loja vende do jeito que a sua
      cozinha trabalha.
    </p>
  </div>

  <ul class="shelf top" role="list">
    {#each kinds as k (k.art)}
      <li>
        <div class="stand"><KindArt kind={k.art} /></div>
        <h3 class="t-title-2"><a href={nicheFor(k.art).path}>{k.name}</a></h3>
        <p>{k.how}</p>
      </li>
    {/each}
  </ul>

  {#if more.length}
    <ul class="shelf low" role="list" aria-label="Outras cozinhas">
      {#each more as n (n.path)}
        <li>
          <div class="stand"><KindArt kind={n.kind} /></div>
          <a href={n.path}>{name(n.label)}</a>
        </li>
      {/each}
    </ul>
  {/if}
</Section>

<style>
  .head {
    display: grid;
    gap: 14px;
  }
  @media (min-width: 900px) {
    .head {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      align-items: end;
      gap: 48px;
    }
  }

  .shelf {
    --board: color-mix(in srgb, var(--ink) 82%, var(--sky-1));
    list-style: none;
    display: grid;
    margin: 0;
    padding: 0;
  }
  .shelf li {
    position: relative;
  }
  /* a drawing standing on its stretch of board; neighbours touch, so the board runs on */
  .stand {
    display: grid;
    justify-items: start;
    border-bottom: 5px solid var(--board);
  }
  .stand :global(svg) {
    height: auto;
    /* the drawings leave ~6% of air under them */
    margin-bottom: -5px;
    transition: translate var(--duration-smooth) var(--ease-soft);
  }
  li:hover .stand :global(svg) {
    translate: 0 -4px;
  }
  a {
    text-decoration-line: underline;
    text-decoration-color: color-mix(in srgb, var(--ink) 30%, transparent);
    text-decoration-thickness: 2px;
    text-underline-offset: 5px;
    border-radius: 4px;
  }
  /* the whole stretch of shelf opens the page */
  a::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: var(--radius-sm);
  }
  li:hover a {
    text-decoration-color: currentColor;
  }

  .top {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    row-gap: 32px;
    margin-top: clamp(28px, 4vw, 52px);
  }
  .top .stand :global(svg) {
    width: min(78%, 190px);
  }
  .top h3 {
    margin-top: 16px;
    padding-right: 12px;
  }
  .top p {
    margin-top: 6px;
    padding-right: 14px;
    max-width: 30ch;
    font-size: 0.9375rem;
    line-height: 1.5;
    /* body copy at 7:1 on the morning sky; plain --ink-muted sits near 5.8:1 */
    color: color-mix(in srgb, var(--ink) 50%, var(--ink-muted));
  }

  .low {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    row-gap: 20px;
    margin-top: 40px;
  }
  .low .stand {
    border-bottom-width: 3px;
  }
  .low .stand :global(svg) {
    width: 76px;
    margin-bottom: -3px;
  }
  .low a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    padding-right: 8px;
    font-weight: 600;
  }

  @media (min-width: 900px) {
    .top {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
    .top p {
      font-size: 1rem;
      padding-right: 20px;
    }
    .low {
      grid-template-columns: repeat(5, minmax(0, 1fr));
      margin-top: 56px;
    }
    .low .stand :global(svg) {
      width: 92px;
    }
  }
</style>
