<script lang="ts">
  import Section from '$lib/components/Section.svelte';
  import { testimonials } from '$lib/content';

  // One real store, said large and left alone: the owner's words, who they are, and what anyone can
  // check by opening the address. No card, no stars, no numbers we don't have.
  const proof = testimonials[0];
</script>

{#if proof}
  <Section id="quem-usa" sky="linear-gradient(var(--sky-3), var(--sky-3))" labelledby="quem-usa-t">
    <h2 id="quem-usa-t" class="t-title-1">Uma loja de verdade já vende assim.</h2>

    <figure>
      <blockquote>“{proof.quote}”</blockquote>
      <figcaption>
        <strong>Quero Pudim Gourmet</strong>
        <span>pudins e picolés artesanais, em Saquarema</span>
      </figcaption>
    </figure>

    <div class="check">
      <div class="visit">
        <p>
          A Quero Pudim Gourmet recebe os pedidos pela Venduá, no próprio endereço. Não precisa
          acreditar na gente: abra a loja e confira.
        </p>
        {#if proof.url}
          <a href={proof.url} target="_blank" rel="noopener"
            >queropudimgourmet.com.br<span class="sr-only"> (abre em nova aba)</span></a
          >
        {/if}
      </div>
      <ul role="list" aria-label="O que dá para ver na loja">
        <li>Cardápio com pudins e picolés, cada um com descrição e preço</li>
        <li>Entrega no bairro e retirada na loja</li>
        <li>Horários, pedido mínimo e previsão antes de montar a sacola</li>
        <li>Sabor esgotado marcado, sem avisar cliente por cliente</li>
      </ul>
    </div>
  </Section>
{/if}

<style>
  h2 {
    padding-top: 28px;
    border-top: 2px solid var(--ink);
  }
  figure {
    display: grid;
    gap: clamp(16px, 2vw, 28px);
    margin-top: clamp(20px, 3vw, 40px);
  }
  blockquote {
    font: 700 clamp(2.5rem, 13.4vw, 10.5rem) / 0.95 var(--font-display);
    letter-spacing: -0.06em;
  }
  figcaption {
    display: grid;
    gap: 2px;
  }
  figcaption strong {
    font: 600 clamp(1.25rem, 1.1rem + 0.8vw, 1.75rem) / 1.25 var(--font-display);
    letter-spacing: -0.02em;
  }
  figcaption span,
  .visit p {
    color: color-mix(in srgb, var(--ink) 50%, var(--ink-muted));
  }

  .check {
    display: grid;
    gap: 28px 72px;
    margin-top: clamp(32px, 5vw, 64px);
  }
  .visit {
    display: grid;
    align-content: start;
    justify-items: start;
    gap: 10px;
  }
  .visit p {
    max-width: 40ch;
    font-size: 1.0625rem;
  }
  .visit a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    font: 600 1.1875rem/1.3 var(--font-display);
    letter-spacing: -0.01em;
    text-decoration-color: color-mix(in srgb, var(--spark) 85%, var(--ink));
    text-decoration-thickness: 3px;
    text-underline-offset: 6px;
    overflow-wrap: anywhere;
  }
  .visit a:hover {
    text-decoration-color: var(--ink);
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    padding-block: 13px;
    border-top: 1px solid var(--line-strong);
    line-height: 1.45;
  }
  li:last-child {
    border-bottom: 1px solid var(--line-strong);
  }
  @media (min-width: 860px) {
    .check {
      grid-template-columns: minmax(0, 5fr) minmax(0, 6fr);
    }
  }
</style>
