<script lang="ts">
  import Section from '$lib/components/Section.svelte';
  import { testimonials } from '$lib/content';

  const proof = testimonials[0];
</script>

{#if proof}
  <Section id="quem-usa" sky="linear-gradient(var(--sky-3), var(--sky-3))" labelledby="quem-usa-t">
    <div class="proof">
      <header class="head">
        <h2 id="quem-usa-t" class="t-display">Uma loja de verdade já vende assim.</h2>
        <p class="t-lede">
          A Quero Pudim Gourmet recebe pedidos pela Venduá no próprio endereço, com entrega,
          retirada, horários, pedido mínimo e sabores esgotados aparecendo para o cliente antes da
          compra.
        </p>
      </header>

      <figure class="ticket">
        <blockquote>“{proof.quote}”</blockquote>
        <div class="credit">
          <strong>Quero Pudim Gourmet</strong>
          <span>pudins e picolés artesanais em Saquarema</span>
        </div>
        <ul aria-label="O que a loja usa">
          <li>queropudimgourmet.com.br como endereço próprio</li>
          <li>cardápio com pudins, picolés, descrições e preços</li>
          <li>entrega no bairro e retirada na loja</li>
          <li>pedido mínimo e previsão antes do cliente montar a sacola</li>
          <li>sabor esgotado marcado sem precisar avisar um por um</li>
        </ul>
        <p class="visit">
          <a href={proof.url} target="_blank" rel="noopener">Ver a loja no ar</a>
        </p>
      </figure>
    </div>
  </Section>
{/if}

<style>
  .proof {
    display: grid;
    gap: clamp(30px, 5vw, 60px);
    align-items: center;
    --body: color-mix(in srgb, var(--ink) 50%, var(--ink-muted));
  }
  .head {
    display: grid;
    gap: 16px;
    max-width: 42rem;
  }
  .head p {
    color: var(--body);
  }

  /* an order ticket clipped from the counter: proof, not a polished testimonial card */
  .ticket {
    position: relative;
    display: grid;
    gap: 22px;
    max-width: 37rem;
    padding: clamp(26px, 4vw, 40px) clamp(20px, 4vw, 34px) 24px;
    background: var(--surface);
    box-shadow: var(--shadow-e2), var(--highlight);
    rotate: 1deg;
    --tooth: 10px;
    clip-path: polygon(
      0 0,
      100% 0,
      100% calc(100% - var(--tooth)),
      95% 100%,
      90% calc(100% - var(--tooth)),
      85% 100%,
      80% calc(100% - var(--tooth)),
      75% 100%,
      70% calc(100% - var(--tooth)),
      65% 100%,
      60% calc(100% - var(--tooth)),
      55% 100%,
      50% calc(100% - var(--tooth)),
      45% 100%,
      40% calc(100% - var(--tooth)),
      35% 100%,
      30% calc(100% - var(--tooth)),
      25% 100%,
      20% calc(100% - var(--tooth)),
      15% 100%,
      10% calc(100% - var(--tooth)),
      5% 100%,
      0 calc(100% - var(--tooth))
    );
  }
  .ticket::before {
    content: '';
    position: absolute;
    inset: 0 0 auto;
    height: 7px;
    background: repeating-linear-gradient(
      90deg,
      var(--spark) 0 22px,
      color-mix(in srgb, var(--spark) 62%, var(--ink)) 22px 44px
    );
  }
  blockquote {
    margin: 6px 0 0;
    font: 700 clamp(2.3rem, 1.7rem + 2.6vw, 4.4rem) / 0.95 var(--font-display);
    letter-spacing: -0.055em;
    color: var(--ink);
    text-wrap: balance;
  }
  .credit {
    display: grid;
    gap: 2px;
    padding-bottom: 18px;
    border-bottom: 2px dotted var(--line-strong);
  }
  .credit strong {
    font: 650 1.125rem/1.3 var(--font-display);
    letter-spacing: -0.015em;
  }
  .credit span {
    color: var(--ink-muted);
    font-size: 0.9375rem;
  }
  ul {
    display: grid;
    gap: 9px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    display: grid;
    grid-template-columns: 11px minmax(0, 1fr);
    gap: 10px;
    align-items: baseline;
    color: var(--ink);
    line-height: 1.48;
  }
  li::before {
    content: '';
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--success);
    translate: 0 -1px;
  }
  .visit {
    margin: 0;
    padding-top: 2px;
  }
  .visit a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    color: var(--ink);
    font-weight: 700;
    text-decoration-color: color-mix(in srgb, var(--spark) 85%, var(--ink));
    text-decoration-thickness: 3px;
    text-underline-offset: 5px;
  }
  .visit a:hover {
    text-decoration-color: var(--ink);
  }

  @media (min-width: 1000px) {
    .proof {
      grid-template-columns: minmax(0, 0.9fr) minmax(360px, 1fr);
    }
    .ticket {
      justify-self: end;
    }
  }
  @media (prefers-color-scheme: dark) {
    .ticket {
      box-shadow:
        0 24px 60px rgb(0 0 0 / 0.28),
        var(--highlight);
    }
  }
</style>
