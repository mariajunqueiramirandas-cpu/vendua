<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { fly } from 'svelte/transition';
  import Dua, { type Pose } from '$lib/components/Dua.svelte';
  import Phone from '$lib/components/Phone.svelte';
  import Store from './Store.svelte';
  import {
    ACCENTS,
    CATS,
    DAYS,
    DONE,
    HOURS,
    PARTS,
    PAYS,
    START,
    TAGLINES,
    URL,
    catsOf,
    daysOf,
    howOf,
    paysOf,
    type PartId,
    type Shop,
    type StepId,
  } from './script';

  // The admin's setup in miniature: four parts, each opening with suggestions already filled in, and
  // the store beside them changing with every tap. The parts at the top go back and forth, as in the
  // admin. Still (no JS) it is the finished store with what each part decided.
  let { live, reduced }: { live: boolean; reduced: boolean } = $props();

  const POSE: Record<StepId, Pose> = {
    cara: 'personalizar',
    atendimento: 'entrega',
    pagamento: 'pagamento',
    cardapio: 'catalogo',
    pronto: 'publicar',
  };

  let step = $state<StepId>('pronto');
  let praise = $state('Cardápio no ar!');
  let shop = $state<Shop>(structuredClone(DONE));
  /** the furthest part reached: the ones before it are done */
  let seen = $state(4);
  let root: HTMLDivElement;

  $effect(() => {
    if (!live) return;
    untrack(() => {
      step = 'cara';
      praise = 'Oi, Nena! Eu sou o Duá.';
      shop = structuredClone(START);
      seen = 0;
    });
  });

  const at = $derived(PARTS.findIndex((p) => p.id === step));
  const part = $derived(PARTS[at]);
  const ok = $derived(
    step === 'pagamento' ? shop.pays.length > 0 : step === 'cardapio' ? shop.cats.length > 0 : true,
  );
  const t = $derived(reduced ? 0 : 240);

  async function next() {
    praise = {
      cara: 'Ficou a sua cara!',
      atendimento:
        shop.pickup && shop.delivery
          ? 'Retirada e entrega, que capricho!'
          : 'Agora o cliente sabe quando te achar.',
      pagamento: shop.pays.includes('pix') ? 'O Pix cai direto na sua conta.' : 'Combinado!',
      cardapio: 'Cardápio no ar!',
    }[step as PartId];
    const nextPart = PARTS.at(at + 1);
    const to: StepId = nextPart ? nextPart.id : 'pronto';
    step = to;
    seen = Math.max(
      seen,
      PARTS.findIndex((p) => p.id === to),
    );
    if (to !== 'pronto') return;
    seen = PARTS.length;
    // the button just pressed is gone: the keyboard goes on from "recomeçar"
    await tick();
    root.closest('figure')?.querySelector<HTMLElement>('.restart')?.focus({ preventScroll: true });
  }
  function back(id: PartId) {
    step = id;
    praise = 'Pode mudar à vontade.';
  }
  function flip<T>(list: T[], id: T) {
    return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  }

  /** one of the two always stays on: a store nobody can receive from isn't a choice */
  function flipHow(id: 'pickup' | 'delivery') {
    if (shop[id] && !shop[id === 'pickup' ? 'delivery' : 'pickup'])
      praise = 'Deixe pelo menos uma das duas.';
    else shop[id] = !shop[id];
  }

  const summary = $derived<Record<PartId, string>>({
    cara: `${shop.tagline}, cor ${shop.accent}`,
    atendimento: `${daysOf(shop)}. ${howOf(shop)}`,
    pagamento: paysOf(shop),
    cardapio: catsOf(shop),
  });
</script>

{#snippet chip(label: string, on: boolean, pick: () => void, accent?: string)}
  <button type="button" class="chip" aria-pressed={on} onclick={pick}
    >{#if accent}<span class="dot loja-acc-{accent}" aria-hidden="true"></span>{/if}{label}</button
  >
{/snippet}

<div class="loja" bind:this={root}>
  <div class="guide">
    {#if live}
      <div class="parts" role="group" aria-label="partes da loja">
        {#each PARTS as p, i (p.id)}
          <button
            type="button"
            class:done={i < seen || step === 'pronto'}
            aria-current={step === p.id ? 'step' : undefined}
            disabled={i > seen}
            onclick={() => back(p.id)}><i aria-hidden="true"></i><span>{p.label}</span></button
          >
        {/each}
      </div>
    {/if}

    <div class="turn" aria-live="polite">
      <span class="disc" aria-hidden="true">
        {#key step}<Dua pose={POSE[step]} size={62} eager={step === 'pronto'} />{/key}
      </span>
      {#key step}
        <p class="bubble" in:fly={{ y: 4, duration: t }}>
          <strong>{praise}</strong>
          {part ? part.hint : 'Agora é só contar para todo mundo.'}
        </p>
      {/key}
    </div>

    <p class="q">{part ? part.title : 'Sua loja está no ar!'}</p>

    {#if step === 'cara'}
      <div class="ask">
        <p class="lbl" id="loja-cor">Cor da loja</p>
        <div class="chips" role="group" aria-labelledby="loja-cor">
          {#each ACCENTS as a (a.id)}
            {@render chip(a.label, shop.accent === a.id, () => (shop.accent = a.id), a.id)}
          {/each}
        </div>
        <p class="lbl" id="loja-frase">Uma frase</p>
        <div class="chips" role="group" aria-labelledby="loja-frase">
          {#each TAGLINES as x (x)}
            {@render chip(x, shop.tagline === x, () => (shop.tagline = x))}
          {/each}
        </div>
      </div>
    {:else if step === 'atendimento'}
      <div class="ask">
        <p class="lbl" id="loja-dias">Quando abre, das {HOURS}</p>
        <div class="chips" role="group" aria-labelledby="loja-dias">
          {#each DAYS as d (d.id)}
            {@render chip(d.label, shop.days === d.id, () => (shop.days = d.id))}
          {/each}
        </div>
        <p class="lbl" id="loja-como">Como o cliente recebe</p>
        <div class="chips" role="group" aria-labelledby="loja-como">
          {@render chip('Retirada', shop.pickup, () => flipHow('pickup'))}
          {@render chip('Entrega', shop.delivery, () => flipHow('delivery'))}
        </div>
      </div>
    {:else if step === 'pagamento'}
      <div class="ask">
        <div class="chips" role="group" aria-label="formas de pagamento">
          {#each PAYS as p (p.id)}
            {@render chip(
              p.label,
              shop.pays.includes(p.id),
              () => (shop.pays = flip(shop.pays, p.id)),
            )}
          {/each}
        </div>
      </div>
    {:else if step === 'cardapio'}
      <div class="ask">
        <div class="chips" role="group" aria-label="o que entra no cardápio">
          {#each CATS as k (k.id)}
            {@render chip(
              k.label,
              shop.cats.includes(k.id),
              () => (shop.cats = flip(shop.cats, k.id)),
            )}
          {/each}
        </div>
      </div>
    {:else}
      <p class="addr">{URL}</p>
      <dl>
        {#each PARTS as p (p.id)}
          <div>
            <dt>{p.label}</dt>
            <dd>{summary[p.id]}</dd>
          </div>
        {/each}
      </dl>
    {/if}

    {#if part}
      <button type="button" class="go" disabled={!ok} onclick={next}
        >{at === PARTS.length - 1 ? 'Terminei' : 'Continuar'}</button
      >
    {/if}
  </div>

  <div class="device">
    <Phone width={270} label="A loja Bolos da Nena, como o cliente vê no celular">
      <Store {shop} {reduced} spot={part?.id ?? null} />
    </Phone>
  </div>
</div>

<style>
  .loja {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: flex-start;
    gap: 24px 36px;
    width: min(100%, 720px);
    text-align: start;
  }
  .guide {
    flex: 1 1 240px;
    min-width: 0;
    display: grid;
    align-content: start;
    justify-items: start;
    gap: 14px;
  }
  @media (min-width: 560px) {
    /* the tallest part's height, so the store beside it never moves */
    .guide {
      min-height: 420px;
    }
  }
  p,
  dl,
  dd {
    margin: 0;
  }

  /* the four parts: where you are, what's done, and the way back */
  .parts {
    display: grid;
    grid-template-columns: repeat(4, auto);
    gap: 4px;
    width: 100%;
  }
  .parts button {
    display: grid;
    align-content: start;
    gap: 7px;
    min-width: 0;
    min-height: 44px;
    padding: 6px 0;
    border: 0;
    background: none;
    color: var(--ink-muted);
    font: 600 0.75rem/1.25 var(--font-sans);
    text-align: left;
    cursor: pointer;
  }
  .parts button:disabled {
    cursor: default;
  }
  .parts i {
    height: 5px;
    border-radius: 999px;
    background: var(--line-strong);
    transition: background var(--duration-quick) var(--ease-soft);
  }
  .parts .done i {
    background: var(--success);
  }
  .parts [aria-current] {
    color: var(--ink);
  }
  .parts [aria-current] i {
    background: var(--primary);
  }

  .turn {
    display: flex;
    align-items: flex-start;
    gap: 12px;
  }
  .disc {
    flex: none;
    display: grid;
    place-items: center;
    width: 60px;
    height: 60px;
    border-radius: 50%;
    background: var(--spark-soft);
    overflow: hidden;
  }
  /* forest green on a lit disc: cream at night, like the chat demo and the admin */
  @media (prefers-color-scheme: dark) {
    .disc {
      background: var(--after-ink);
    }
  }
  .bubble {
    min-height: 60px;
    padding: 10px 14px;
    border-radius: var(--radius-md) var(--radius-md) var(--radius-md) 4px;
    background: var(--surface-sunken);
    color: var(--ink);
    font-size: 0.9375rem;
    line-height: 1.45;
  }
  .bubble strong {
    display: block;
  }
  .q {
    font: 600 1.5rem/1.2 var(--font-display);
    letter-spacing: -0.02em;
  }
  .ask {
    display: grid;
    gap: 10px;
  }
  .lbl {
    font-size: 0.875rem;
    font-weight: 600;
    color: color-mix(in srgb, var(--ink) 50%, var(--ink-muted));
  }
  .lbl ~ .lbl {
    margin-top: 4px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .chip,
  .go {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    padding: 0 15px;
    border: 1px solid var(--line-strong);
    border-radius: 999px;
    background: var(--surface);
    color: var(--ink);
    font: 600 0.9375rem/1 var(--font-sans);
    cursor: pointer;
    transition:
      background var(--duration-quick) var(--ease-soft),
      box-shadow var(--duration-quick) var(--ease-soft);
  }
  .chip:hover {
    background: var(--hover);
  }
  .chip[aria-pressed='true'] {
    border-color: var(--primary);
    box-shadow: inset 0 0 0 1px var(--primary);
    background: var(--spark-soft);
  }
  .go {
    padding-inline: 22px;
    border-color: transparent;
    border-radius: var(--radius-md);
    background: var(--primary);
    color: var(--on-primary);
  }
  .go:hover:not(:disabled) {
    background: var(--primary-hover);
  }
  .go:disabled {
    opacity: 0.45;
    cursor: default;
  }
  button:focus-visible {
    outline: 2px solid var(--primary);
    outline-offset: 2px;
    box-shadow: none;
  }
  .dot {
    width: 18px;
    height: 18px;
    margin-left: -5px;
    border-radius: 50%;
    background: var(--acc);
  }

  .addr {
    max-width: 100%;
    padding: 9px 16px;
    border-radius: 999px;
    background: var(--spark-soft);
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  dl {
    width: 100%;
    font-size: 0.9375rem;
    line-height: 1.45;
  }
  dl div {
    padding-block: 9px;
    border-top: 1px solid var(--line);
  }
  dt {
    font-weight: 600;
  }
  dd {
    color: color-mix(in srgb, var(--ink) 50%, var(--ink-muted));
  }

  .device {
    flex: none;
    width: 270px;
    max-width: 100%;
  }
  @media (max-width: 559px) {
    .device {
      width: 236px;
    }
  }
</style>
