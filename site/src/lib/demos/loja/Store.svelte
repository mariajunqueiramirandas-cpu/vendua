<script lang="ts">
  import { flip } from 'svelte/animate';
  import { fade, fly } from 'svelte/transition';
  import {
    CATS,
    NAME,
    PRODUCTS,
    URL,
    daysOf,
    howOf,
    paysOf,
    type PartId,
    type Shop,
  } from './script';

  // The storefront as the customer sees it, drawn small: address, header, cover with the name and the
  // phrase, hours, categories, product cards, how to pay and the bag. `spot` marks the area the open
  // part changes (like the admin's MiniStore).
  let {
    shop,
    reduced,
    spot = null,
  }: { shop: Shop; reduced: boolean; spot?: PartId | null } = $props();

  const items = $derived(PRODUCTS.filter((p) => shop.cats.includes(p.cat)));
  const cats = $derived(CATS.filter((c) => shop.cats.includes(c.id)));
  const t = $derived(reduced ? 0 : 280);
</script>

<div class="store loja-acc-{shop.accent}" class:still={reduced}>
  <div class="bar"><span class="url">{URL}</span></div>

  <div class="head">
    <span class="logo">B</span>
    <span class="name">{NAME}</span>
    <span class="bag">sacola</span>
  </div>

  <div class="cover" class:spot={spot === 'cara'}>
    <p class="title">{NAME}</p>
    <p class="tag">{shop.tagline}</p>
  </div>

  <p class="when" class:spot={spot === 'atendimento'}>
    <strong>{daysOf(shop)}</strong>
    {#if shop.pickup || shop.delivery}<span>{howOf(shop)}</span>{/if}
  </p>

  <div class="menu" class:spot={spot === 'cardapio'}>
    <div class="cats">
      {#each cats as c, i (c.id)}
        <span
          class="cat"
          class:on={i === 0}
          in:fade={{ duration: t }}
          animate:flip={{ duration: t }}>{c.label}</span
        >
      {/each}
    </div>
    <div class="grid">
      {#each items as p, i (p.name)}
        <div class="card" in:fly={{ y: 8, duration: t }} animate:flip={{ duration: t }}>
          <span class="photo" style="--mix: {16 + (i % 3) * 8}%"></span>
          <span class="pname">{p.name}</span>
          <span class="price">{p.price}</span>
        </div>
      {:else}
        {#each [0, 1] as i (i)}<span class="card placeholder"></span>{/each}
      {/each}
    </div>
  </div>

  <div class="foot">
    <p class="pay" class:spot={spot === 'pagamento'}>
      {shop.pays.length ? `Pague com ${paysOf(shop)}` : 'Nenhuma forma de pagamento'}
    </p>
    <span class="cta">ver sacola</span>
  </div>
</div>

<style>
  /* the storefront keeps its own accent (the store's colour, from the admin's presets; global so
     the colour chips can show it too); the rest of it follows the page's theme through tokens */
  .store {
    --soft: color-mix(in srgb, var(--acc) 14%, var(--surface));
    position: relative;
    height: 186cqw;
    overflow: hidden;
    background: var(--surface);
    color: var(--ink);
    font-family: var(--font-sans);
    font-size: 3.6cqw;
    line-height: 1.3;
  }
  :global(.loja-acc-caramelo) {
    --acc: #ac5e10;
    --on-acc: #ffffff;
  }
  :global(.loja-acc-floresta) {
    --acc: #123c32;
    --on-acc: #ffffff;
  }
  :global(.loja-acc-vinho) {
    --acc: #8e2c48;
    --on-acc: #ffffff;
  }
  @media (prefers-color-scheme: dark) {
    :global(.loja-acc-caramelo) {
      --acc: #f0a65a;
      --on-acc: #1f1306;
    }
    :global(.loja-acc-floresta) {
      --acc: #8fd3b4;
      --on-acc: #0a100d;
    }
    :global(.loja-acc-vinho) {
      --acc: #f19ab3;
      --on-acc: #24080f;
    }
  }
  .store :is(.logo, .cover, .cat.on, .photo, .cta) {
    transition:
      background-color var(--duration-smooth) var(--ease-soft),
      color var(--duration-smooth) var(--ease-soft),
      border-color var(--duration-smooth) var(--ease-soft);
  }
  .still :is(.logo, .cover, .cat.on, .photo, .cta) {
    transition: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .store :is(.logo, .cover, .cat.on, .photo, .cta) {
      transition: none;
    }
  }

  .bar {
    padding: 1cqw 5cqw 2cqw;
  }
  .url {
    display: block;
    min-height: 6.4cqw;
    padding: 1.2cqw 3cqw;
    border-radius: 999px;
    background: var(--surface-sunken);
    color: var(--ink-muted);
    font-size: 3.1cqw;
    text-align: center;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .head {
    display: flex;
    align-items: center;
    gap: 2.4cqw;
    padding: 2cqw 5cqw 3cqw;
    border-bottom: 1px solid var(--line);
  }
  .logo {
    flex: none;
    display: grid;
    place-items: center;
    width: 8.6cqw;
    height: 8.6cqw;
    border-radius: 50%;
    background: var(--acc);
    color: var(--on-acc);
    font-weight: 700;
    font-size: 4cqw;
  }
  .name {
    flex: 1;
    min-width: 0;
    font-weight: 700;
    font-size: 4cqw;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .bag {
    margin-left: auto;
    padding: 0.8cqw 2.6cqw;
    border-radius: 999px;
    background: var(--surface-sunken);
    font-size: 3cqw;
  }

  .cover {
    margin: 3.4cqw 4cqw 0;
    padding: 4.4cqw 4.6cqw;
    min-height: 27cqw;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 1.6cqw;
    border-radius: 4cqw;
    background: var(--acc);
    color: var(--on-acc);
  }
  .title {
    margin: 0;
    font-family: var(--font-display);
    font-weight: 700;
    font-size: 7cqw;
    line-height: 1.05;
    letter-spacing: -0.01em;
  }
  .tag {
    margin: 0;
    font-size: 3.8cqw;
  }
  .when {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 0 2cqw;
    margin: 2.4cqw 4cqw 0;
    padding: 1.4cqw 1.6cqw;
    font-size: 3.3cqw;
  }
  .when span {
    color: var(--ink-muted);
  }
  /* the area the open part changes: a ring the store's own colour can't swallow */
  .spot {
    border-radius: 4cqw;
    outline: 0.9cqw solid var(--spark);
    outline-offset: 0.5cqw;
    box-shadow: 0 0 0 1.9cqw color-mix(in srgb, var(--ink) 55%, transparent);
  }
  .menu {
    margin: 1.4cqw 2cqw 0;
    padding-bottom: 2cqw;
  }

  .cats {
    display: flex;
    gap: 1.8cqw;
    padding: 2cqw 2cqw 0;
    overflow: hidden;
  }
  .cat {
    flex: none;
    padding: 1cqw 2.8cqw;
    border: 1px solid var(--line-strong);
    border-radius: 999px;
    font-size: 3.1cqw;
    white-space: nowrap;
  }
  .cat.on {
    border-color: transparent;
    background: var(--soft);
    font-weight: 600;
  }

  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 2.6cqw;
    padding: 3cqw 2cqw 0;
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: 0.6cqw;
    min-width: 0;
  }
  .card.placeholder {
    aspect-ratio: 4 / 4.4;
    border: 1px dashed var(--line-strong);
    border-radius: 3cqw;
  }
  .photo {
    aspect-ratio: 16 / 10;
    margin-bottom: 0.8cqw;
    border-radius: 3cqw;
    background: color-mix(in srgb, var(--acc) var(--mix), var(--surface-sunken));
  }
  .pname {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    min-height: 2.6em;
    font-size: 3.2cqw;
    font-weight: 600;
  }
  .price {
    font-size: 3.2cqw;
    color: var(--ink-muted);
  }
  .foot {
    position: absolute;
    inset: auto 0 0;
    display: grid;
    gap: 2.4cqw;
    padding: 3cqw 4cqw 4cqw;
    border-top: 1px solid var(--line);
    background: var(--surface);
  }
  .pay {
    margin: 0;
    padding: 0.6cqw 1.6cqw;
    font-size: 3.3cqw;
    text-align: center;
  }
  .cta {
    display: block;
    padding: 2.4cqw;
    border-radius: 999px;
    background: var(--acc);
    color: var(--on-acc);
    text-align: center;
    font-size: 3.6cqw;
    font-weight: 700;
  }
</style>
