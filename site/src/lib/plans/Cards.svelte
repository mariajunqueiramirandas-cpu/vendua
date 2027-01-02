<script lang="ts">
  import Dua from '$lib/components/Dua.svelte';
  import { plans, signupFor, type Feature, type LivePlan } from './live.svelte';

  // Everything here follows the CRM (live.svelte.ts): prices, trial, Duá's conversations, what is
  // open, and what each plan includes, so a feature staff switch on or off shows on the card.
  const { mirim, bandeira, pangolim } = plans;

  // a perk with a live demo links to it in the hub (`#demo-<id>`, Demos.svelte)
  type Perk = { text: string; demo?: 'vendedor' | 'pedido' | 'cozinha' | 'loja'; see?: string };
  const FEATS: { f: Feature; perk?: Perk; lack: string }[] = [
    {
      f: 'kds',
      perk: { text: 'Tela da cozinha', demo: 'cozinha', see: 'a tela da cozinha' },
      lack: 'a tela da cozinha',
    },
    { f: 'printing', perk: { text: 'Impressão automática da comanda' }, lack: 'a impressão' },
    { f: 'loyalty', perk: { text: 'Cartão fidelidade' }, lack: 'o cartão fidelidade' },
    {
      f: 'pdv',
      perk: { text: 'PDV com balcão, mesas, QR e caixa' },
      lack: 'o PDV',
    },
    { f: 'customDomain', perk: { text: 'Domínio próprio' }, lack: 'o domínio próprio' },
    {
      f: 'customSite',
      perk: { text: 'Um site feito pelo nosso agente de IA' },
      lack: 'o site feito por IA',
    },
    {
      f: 'copilot',
      perk: { text: 'Duá Copilot para a equipe, no app e no WhatsApp' },
      lack: 'o Duá Copilot',
    },
    // Duá last: it's the line a card ends on
    { f: 'vendedor', lack: 'o Duá' },
  ];
  const conv = (p: LivePlan) =>
    p.features.vendedor ? Number(p.conversations?.replace(/\./g, '') ?? 0) : 0;

  /** the plan below keeps all of it: "Tudo do <below>, e mais:" is true */
  const keepsAll = (p: LivePlan, below: LivePlan) =>
    FEATS.every(({ f }) => !below.features[f] || p.features[f]) && conv(p) >= conv(below);

  /** what `p` adds over `below` (everything it has when there's no `below`) */
  function perksOf(p: LivePlan, below?: LivePlan): Perk[] {
    const out: Perk[] = [];
    for (const { f, perk } of FEATS) {
      if (!p.features[f]) continue;
      if (f === 'vendedor') {
        if (!p.conversations || (below && conv(below) >= conv(p))) continue;
        const test = p.trial && p.trialConversations ? ` (${p.trialConversations} no teste)` : '';
        out.push({
          text: below?.features.vendedor
            ? `Duá com ${p.conversations} conversas por mês${test}`
            : `Duá, vendedor com IA no WhatsApp da loja: ${p.conversations} conversas por mês${test}`,
          demo: 'vendedor',
          see: 'o Duá',
        });
      } else if (!below?.features[f] && perk) out.push(perk);
    }
    return out;
  }

  /** "a, b e c" */
  const listE = (xs: string[]) =>
    xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} e ${xs[xs.length - 1]}`;

  const base: Perk[] = [
    { text: 'A loja com o seu nome', demo: 'loja', see: 'a loja' },
    { text: 'Pedidos no celular', demo: 'pedido', see: 'um pedido chegando' },
    { text: 'Cardápio, encomendas, Pix e cartão, entrega, cupons e relatórios' },
  ];
  const card = (p: LivePlan, below: LivePlan) =>
    keepsAll(p, below)
      ? { more: `Tudo do ${below.short}, e mais:`, perks: perksOf(p, below) }
      : { more: 'A loja completa, e mais:', perks: perksOf(p) };
  const view = $derived({
    mirim: [...base, ...perksOf(mirim)],
    bandeira: card(bandeira, mirim),
    pangolim: card(pangolim, bandeira),
  });
  // what the entry plan leaves out of the recommended one
  const lacks = $derived(
    FEATS.filter(({ f }) => bandeira.features[f] && !mirim.features[f]).map((x) => x.lack),
  );
</script>

{#snippet take(p: LivePlan, main = false)}
  {@const href = signupFor(p)}
  {#if href}
    <a class="take" class:main {href}
      >Criar loja no {p.short}<i class="go" aria-hidden="true"></i></a
    >
  {:else}
    <p class="closed">Ainda não está aberto para assinatura.</p>
  {/if}
{/snippet}

{#snippet trial(p: LivePlan)}
  {#if p.trial}<p class="trial">começa com {p.trial}, sem cartão</p>{/if}
{/snippet}

{#snippet list(items: Perk[])}
  <ul class="perks" role="list">
    {#each items as p (p.text)}
      <li>
        {p.text}{#if p.demo}
          <a class="see" href="#demo-{p.demo}" aria-label="Veja {p.see} funcionando"
            ><i aria-hidden="true"></i>veja</a
          >{/if}
      </li>
    {/each}
  </ul>
{/snippet}

<!-- Three materials for three weights: Mirim on plain paper, Bandeira under its lime flag in the
     middle and taller than both, Pangolim on the night sky. Price, trial and the button come before
     the list in every card, so the decision sits in the same place. -->
<ul class="plans" role="list">
  <li class="plan mirim">
    <h3 class="name">{mirim.name}</h3>
    <p class="cost tnum">{mirim.price}<small>/mês</small></p>
    {@render trial(mirim)}
    {@render take(mirim)}
    <p class="addr"><span class="lock" aria-hidden="true"></span>seunome.vendua.com.br</p>
    {@render list(view.mirim)}
    {#if lacks.length}<p class="lacks">Sem {listE(lacks)}.</p>{/if}
  </li>

  <li class="plan bandeira">
    <div class="banner">
      <div class="top">
        <Dua pose="publicar" size={168} class="flag" />
        <p class="rec">Recomendado</p>
        <h3 class="name">{bandeira.name}</h3>
        {#if bandeira.features.vendedor && bandeira.features.kds}
          <p class="promise">Do WhatsApp à cozinha, num plano só.</p>
        {/if}
      </div>
      <p class="cost tnum" style="--chars: {bandeira.price.length}">
        {bandeira.price}<small>/mês</small>
      </p>
      {@render trial(bandeira)}
      {@render take(bandeira, true)}
    </div>
    <div class="inside">
      <p class="more">{view.bandeira.more}</p>
      {@render list(view.bandeira.perks)}
    </div>
  </li>

  <li class="plan pangolim">
    <h3 class="name">{pangolim.name}</h3>
    <p class="cost tnum">{pangolim.price}<small>/mês</small></p>
    {@render trial(pangolim)}
    {@render take(pangolim)}
    <p class="addr">
      <span class="lock" aria-hidden="true"></span>{pangolim.features.customDomain
        ? 'bolosdanena.com.br'
        : 'seunome.vendua.com.br'}
    </p>
    <p class="more">{view.pangolim.more}</p>
    {@render list(view.pangolim.perks)}
  </li>
</ul>

<style>
  p,
  h3 {
    margin: 0;
  }
  .plans {
    list-style: none;
    display: grid;
    gap: 18px;
    width: min(100%, 560px);
    margin: 0 auto;
    padding: 0;
  }
  .plan {
    display: grid;
    align-content: start;
    justify-items: start;
    gap: 10px;
    min-width: 0;
    padding: 24px 22px 26px;
    border-radius: var(--radius-lg);
  }
  .name {
    font: 600 1.1875rem/1.3 var(--font-display);
    letter-spacing: -0.015em;
  }
  .cost {
    font: 700 2.125rem/1.05 var(--font-display);
    letter-spacing: -0.04em;
  }
  .cost small {
    margin-left: 1px;
    font-size: 1rem;
    font-weight: 600;
    letter-spacing: 0;
  }
  .trial {
    font: 600 0.9375rem/1.35 var(--font-sans);
    color: var(--success);
  }
  .more {
    margin-top: 4px;
    font-weight: 650;
    line-height: 1.45;
  }
  .lacks {
    padding-top: 12px;
    border-top: 1px solid var(--line);
    font-size: 0.9375rem;
    line-height: 1.45;
    color: color-mix(in srgb, var(--ink) 50%, var(--ink-muted));
  }

  /* the address: Mirim's on vendua.com.br, Pangolim's on its own domain */
  .addr {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    max-width: 100%;
    margin-block: 6px 2px;
    padding: 7px 12px;
    border-radius: 999px;
    background: var(--spark-soft);
    color: var(--ink);
    font: 600 0.875rem/1.2 var(--font-display);
    white-space: nowrap;
  }
  .lock {
    position: relative;
    flex: none;
    width: 10px;
    height: 8px;
    margin-top: 4px;
    border-radius: 2px;
    background: currentColor;
  }
  .lock::before {
    content: '';
    position: absolute;
    left: 1.5px;
    bottom: 6px;
    width: 7px;
    height: 6px;
    border: 1.8px solid currentColor;
    border-bottom: 0;
    border-radius: 4px 4px 0 0;
  }

  .perks {
    list-style: none;
    display: grid;
    gap: 8px;
    margin: 0;
    padding: 0;
    font-size: 0.9375rem;
    line-height: 1.5;
  }
  .perks li {
    position: relative;
    padding-left: 24px;
  }
  /* a drawn tick, the same stroke as the arrows */
  .perks li::before {
    content: '';
    position: absolute;
    left: 3px;
    top: 0.32em;
    width: 6px;
    height: 11px;
    border: solid var(--tick, var(--success));
    border-width: 0 2px 2px 0;
    border-radius: 1px;
    rotate: 40deg;
  }
  /* "veja": a small chip after the perk; its hit area grows to 44 px without moving the lines */
  .see {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    margin-left: 6px;
    padding: 2px 9px 3px 8px;
    border-radius: 999px;
    background: var(--hover);
    box-shadow: inset 0 0 0 1px var(--line-strong);
    color: inherit;
    font: 600 0.8125rem/1.2 var(--font-sans);
    text-decoration: none;
    white-space: nowrap;
    vertical-align: 1px;
    transition: background var(--duration-quick) var(--ease-soft);
  }
  .see::after {
    content: '';
    position: absolute;
    inset: -12px -4px;
  }
  .see i {
    border-block: 4px solid transparent;
    border-left: 6px solid currentColor;
  }
  .see:hover {
    background: var(--spark);
    color: var(--on-spark);
    box-shadow: none;
  }

  .take {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    width: 100%;
    min-height: 48px;
    margin-top: 4px;
    padding: 0 16px;
    border-radius: var(--radius-md);
    box-shadow: inset 0 0 0 1.5px currentColor;
    color: inherit;
    font: 600 0.9375rem/1 var(--font-sans);
    text-decoration: none;
    transition: background var(--duration-quick) var(--ease-soft);
  }
  .take:hover {
    background: var(--hover);
  }
  .go {
    position: relative;
    flex: none;
    width: 12px;
    height: 2px;
    border-radius: 2px;
    background: currentColor;
    transition: translate var(--duration-quick) var(--ease-soft);
  }
  .go::after {
    content: '';
    position: absolute;
    right: -1px;
    top: -3px;
    width: 7px;
    height: 7px;
    border: solid currentColor;
    border-width: 2px 2px 0 0;
    border-radius: 1px;
    rotate: 45deg;
  }
  .take:hover .go {
    translate: 3px 0;
  }
  /* closed (the catalog's `available`): a plain line where the button would be, nothing to press */
  .closed {
    display: grid;
    align-items: center;
    width: 100%;
    min-height: 48px;
    margin-top: 4px;
    border-block: 1px solid var(--line-strong);
    font: 500 0.9375rem/1.4 var(--font-sans);
  }

  .mirim {
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--line-strong);
  }

  /* Bandeira: its flag is the top of the card, in the brand's lime in both themes, and Duá (forest
     green) stands on it */
  .bandeira {
    gap: 0;
    align-content: stretch;
    grid-template-rows: auto 1fr;
    padding: 0;
    border-radius: var(--radius-xl);
    background: var(--surface-raised);
    box-shadow: var(--shadow-e3);
    overflow: clip;
  }
  .banner {
    container-type: inline-size;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    justify-items: start;
    gap: 10px;
    width: 100%;
    padding: 24px 22px;
    background: var(--spark);
    color: #123c32;
  }
  /* Duá floats, so the words run beside and under it, and the price always starts below it. The
     negative margins let it lean out over the banner's padding */
  .top {
    display: flow-root;
    width: 100%;
  }
  .banner :global(.flag) {
    float: right;
    width: clamp(112px, calc(34% + 20px), 168px);
    margin: -12px -14px 0 12px;
    pointer-events: none;
  }
  .rec {
    width: fit-content;
    padding: 7px 12px;
    border-radius: 999px;
    background: #123c32;
    color: #fffdf8;
    font: 600 0.875rem/1 var(--font-display);
  }
  .banner .name {
    margin-top: 16px;
    font-size: 1.5rem;
    line-height: 1.15;
  }
  .promise {
    margin-top: 10px;
    max-width: 19ch;
    line-height: 1.4;
  }
  /* a longer price from the CRM shrinks to the banner: 3rem is "/mês", 0.53em a character */
  .banner .cost {
    margin-top: 6px;
    font-size: min(
      clamp(3rem, 2.3rem + 3vw, 4.25rem),
      calc((100cqi - 3rem) / (var(--chars) * 0.53))
    );
    line-height: 0.95;
    white-space: nowrap;
  }
  .banner .cost small {
    font-size: 1.25rem;
  }
  .banner .trial {
    font-size: 1.0625rem;
    color: inherit;
  }
  /* forest on lime in both themes: --primary is lime in Noite and would vanish here */
  .take.main {
    min-height: 54px;
    margin-top: 8px;
    background: #123c32;
    color: #fffdf8;
    box-shadow: none;
    font-size: 1.0625rem;
  }
  .take.main:hover {
    background: #0d2f27;
  }
  .take.main:focus-visible {
    outline-color: #123c32;
    box-shadow: 0 0 0 6px #fffdf8;
  }
  .inside {
    display: grid;
    align-content: start;
    gap: 12px;
    padding: 20px 22px 26px;
  }
  .inside .perks {
    font-size: 1rem;
  }

  /* Pangolim: the top of the line, under the night sky in both themes */
  .pangolim {
    --tick: var(--spark);
    --line-strong: var(--after-line);
    background: linear-gradient(180deg, var(--sky-5), var(--sky-6));
    color: var(--after-ink);
    box-shadow: inset 0 0 0 1px var(--after-line);
  }
  .pangolim .trial {
    color: var(--spark);
  }
  .pangolim .addr {
    background: var(--after-card);
    color: var(--after-ink);
  }
  .pangolim :is(.see, .take:hover) {
    background: var(--after-card);
  }
  .pangolim .see:hover {
    background: var(--spark);
    color: #123c32;
  }

  @media (min-width: 1024px) {
    .plans {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.34fr) minmax(0, 1fr);
      gap: 20px;
      width: 100%;
    }
    .mirim,
    .pangolim {
      margin-block: 32px;
      padding: 28px 26px 30px;
    }
    .banner {
      padding: 34px 34px 30px;
    }
    .banner :global(.flag) {
      margin: -16px -18px 0 12px;
    }
    .inside {
      padding: 26px 34px 34px;
    }
  }
</style>
