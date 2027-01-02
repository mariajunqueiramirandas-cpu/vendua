<script lang="ts">
  import { onMount } from 'svelte';
  import Section from '$lib/components/Section.svelte';
  import Cozinha from '$lib/demos/Cozinha.svelte';
  import Loja from '$lib/demos/Loja.svelte';
  import Pedido from '$lib/demos/Pedido.svelte';
  import Vendedor from '$lib/demos/Vendedor.svelte';

  // "Veja funcionando": the four demos behind one tab bar, one at a time. Without JavaScript the tabs
  // can't switch, so every demo shows, stacked, in its finished state.
  const TABS = [
    {
      id: 'vendedor',
      tab: 'Duá',
      hint: 'atende e vende',
      title: 'Um vendedor que nunca larga o WhatsApp.',
      lead: 'O Duá, o vendedor com IA no WhatsApp da loja, atende os seus clientes ali e no site: tira dúvidas, monta o pedido e manda o Pix. Quando precisa de você, ele chama.',
      points: [
        'Preços, taxas e horários vêm sempre da sua loja, nunca inventados',
        'Você escolhe quando ele responde e assume a conversa quando quiser',
        'No Venduá Bandeira e no Pangolim',
      ],
      Demo: Vendedor,
    },
    {
      id: 'pedido',
      tab: 'Pedido',
      hint: 'chega, prepara, sai',
      title: 'Um toque aceita. Outro avisa que saiu.',
      lead: 'O pedido chega com som e aviso no celular, mesmo com o app fechado. Você aceita dali mesmo, e o cliente acompanha cada passo.',
      points: [
        'Aceite com o tempo de preparo: 15, 30 ou 45 minutos',
        'O cliente compra sem criar conta e acompanha até chegar',
        'Acabou a massa? Pause a loja em dois toques',
      ],
      Demo: Pedido,
    },
    {
      id: 'cozinha',
      tab: 'Cozinha',
      hint: 'um item por vez',
      title: 'A cozinha vê o pedido na hora.',
      lead: 'Na tela da cozinha, cada pedido entra na ordem de chegada. Marque item por item, e o pedido pronto avisa o balcão.',
      points: [
        'Cada estação vê só o que é dela',
        'A comanda sai impressa sozinha, se você quiser',
        'No Venduá Bandeira e no Pangolim',
      ],
      Demo: Cozinha,
    },
    {
      id: 'loja',
      tab: 'Sua loja',
      hint: 'pronta em 4 partes',
      title: 'A loja é sua, com a sua cara.',
      lead: 'São 4 partes: a cara da loja, o atendimento, o pagamento e o cardápio. O Duá já deixa sugestões para o seu tipo de cozinha; você confere, e a loja muda na hora, do jeito que o cliente vai ver.',
      points: [
        'Já vende em outro app de cardápio? Cole o link e traga os produtos',
        'Endereço próprio: seunome.vendua.com.br',
        'Mude o que quiser depois, pelo celular',
      ],
      Demo: Loja,
    },
  ] as const;
  type TabId = (typeof TABS)[number]['id'];

  let live = $state(false);
  let current = $state<TabId>('vendedor');

  // `#demo-<id>` (a plan card's perk, a deep link) opens that demo and brings the section into view
  function fromHash() {
    const want = location.hash.startsWith('#demo-') ? location.hash.slice(6) : null;
    if (!TABS.some((t) => t.id === want)) return false;
    current = want as TabId;
    return true;
  }

  onMount(() => {
    const want = new URLSearchParams(location.search).get('demo');
    if (TABS.some((t) => t.id === want)) current = want as TabId;
    const onHash = () => {
      if (fromHash()) document.getElementById('veja')?.scrollIntoView({ block: 'start' });
    };
    // a link to the hash already in the address fires no hashchange, and its demo may be hidden by now
    const onClick = (e: MouseEvent) => {
      if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element).closest<HTMLAnchorElement>('a[href^="#demo-"]');
      if (!a || a.hash !== location.hash) return;
      e.preventDefault(); // the browser would scroll on to the demo itself, past the tabs
      onHash();
    };
    onHash();
    addEventListener('hashchange', onHash);
    addEventListener('click', onClick);
    live = true;
    return () => {
      removeEventListener('hashchange', onHash);
      removeEventListener('click', onClick);
    };
  });

  // arrow keys move between tabs (WAI-ARIA tabs pattern)
  function onKey(e: KeyboardEvent) {
    const i = TABS.findIndex((t) => t.id === current);
    const next =
      e.key === 'ArrowRight'
        ? i + 1
        : e.key === 'ArrowLeft'
          ? i - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? TABS.length - 1
              : null;
    if (next === null) return;
    e.preventDefault();
    const t = TABS[(next + TABS.length) % TABS.length]!;
    current = t.id;
    document.getElementById(`tab-${t.id}`)?.focus();
  }
</script>

<Section id="veja" sky="linear-gradient(var(--sky-2), var(--sky-3))" labelledby="veja-t">
  <div class="head">
    <h2 id="veja-t" class="t-display">O cliente pede sozinho. Você produz e entrega.</h2>
    <p class="t-lede">
      Mexa à vontade: converse com o Duá, aceite um pedido, toque a cozinha, monte uma loja. É tudo
      exemplo da Bolos da Nena.
    </p>
  </div>

  <div class="studio">
    {#if live}
      <div
        class="tabs"
        role="tablist"
        aria-label="O que você quer ver"
        tabindex="-1"
        onkeydown={onKey}
      >
        {#each TABS as t (t.id)}
          <button
            type="button"
            role="tab"
            id="tab-{t.id}"
            aria-selected={current === t.id}
            aria-controls="demo-{t.id}"
            tabindex={current === t.id ? 0 : -1}
            onclick={() => (current = t.id)}
            ><strong>{t.tab}</strong> <span class="hint">{t.hint}</span></button
          >
        {/each}
      </div>
    {/if}

    {#each TABS as t (t.id)}
      <div
        class="panel"
        id="demo-{t.id}"
        role={live ? 'tabpanel' : undefined}
        aria-labelledby={live ? `tab-${t.id}` : undefined}
        hidden={live && current !== t.id}
      >
        <div class="copy">
          <h3 class="t-title-1">{t.title}</h3>
          <p>{t.lead}</p>
          <ul class="points">
            {#each t.points as p (p)}<li>{p}</li>{/each}
          </ul>
        </div>
        <div class="stage">
          <t.Demo />
        </div>
      </div>
    {/each}
  </div>
</Section>

<style>
  .head {
    display: grid;
    gap: 14px;
    max-width: 44rem;
    margin-bottom: clamp(24px, 4vw, 44px);
  }

  /* the workbench: one surface, the tabs cut into its top edge like the dividers of a recipe box.
     On phones it runs wall to wall, so a demo keeps the whole column */
  .studio {
    margin-inline: calc(-1 * var(--gutter));
    background: var(--surface);
    box-shadow: var(--shadow-e2), var(--highlight);
  }
  .tabs {
    display: grid;
    grid-template-columns: repeat(4, auto);
    background: var(--surface-sunken);
  }
  .tabs button {
    position: relative;
    display: grid;
    align-content: center;
    gap: 2px;
    min-width: 0;
    min-height: 56px;
    padding: 8px 6px;
    border: 0;
    background: transparent;
    color: color-mix(in srgb, var(--ink) 50%, var(--ink-muted));
    text-align: center;
    cursor: pointer;
    transition: background var(--duration-quick) var(--ease-soft);
  }
  .tabs strong {
    font: 600 1rem/1.2 var(--font-display);
    letter-spacing: -0.01em;
    white-space: nowrap;
  }
  .hint {
    display: none;
  }
  .tabs button:hover {
    background: var(--hover);
  }
  .tabs button[aria-selected='true'] {
    background: var(--surface);
    color: var(--ink);
  }
  .tabs button[aria-selected='true']::before {
    content: '';
    position: absolute;
    inset: 0 0 auto;
    height: 4px;
    background: var(--primary);
  }
  .tabs button:focus-visible {
    outline: 2px solid var(--primary);
    outline-offset: -6px;
    box-shadow: none;
    border-radius: 10px;
  }

  .panel {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 24px;
    padding: 24px var(--gutter) 28px;
  }
  .panel + .panel {
    border-top: 1px solid var(--line);
  }
  .tabs ~ .panel {
    border-top: 0;
  }
  .panel[hidden] {
    display: none;
  }
  .copy {
    display: grid;
    align-content: start;
    gap: 12px;
    max-width: 34rem;
  }
  .copy p {
    color: color-mix(in srgb, var(--ink) 50%, var(--ink-muted));
  }
  .points {
    margin: 8px 0 0;
    padding: 0;
    list-style: none;
    font-size: 0.9375rem;
    line-height: 1.45;
  }
  .points li {
    padding-block: 11px;
    border-top: 1px solid var(--line);
  }
  /* phones: the demo says it; the points would only add scroll */
  @media (max-width: 599px) {
    .points {
      display: none;
    }
  }
  /* the demos size themselves to this box (100cqi), wherever the page puts it */
  .stage {
    min-width: 0;
    container-type: inline-size;
  }
  .stage :global(.demo) {
    width: 100%;
  }

  @media (min-width: 768px) {
    .studio {
      margin-inline: 0;
      border-radius: var(--radius-xl);
      overflow: clip;
    }
    .tabs {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
    .tabs button {
      min-height: 76px;
      padding: 12px 22px;
      text-align: left;
    }
    .tabs strong {
      font-size: 1.1875rem;
    }
    .hint {
      display: block;
      font-size: 0.875rem;
      line-height: 1.3;
    }
    .panel {
      padding: 36px 32px;
    }
  }
  @media (min-width: 1024px) {
    /* the words start level with the top of the device, not adrift beside its middle */
    .panel {
      grid-template-columns: minmax(0, 4fr) minmax(0, 8fr);
      gap: 40px;
      padding: 52px 44px 40px;
    }
    .copy {
      padding-top: 12px;
    }
  }
</style>
