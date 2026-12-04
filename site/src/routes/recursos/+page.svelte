<script lang="ts">
  import Band from '$lib/components/Band.svelte';
  import Closing from '$lib/components/Closing.svelte';
  import Dua from '$lib/components/Dua.svelte';
  import Footer from '$lib/components/Footer.svelte';
  import Header from '$lib/components/Header.svelte';
  import NextReads from '$lib/components/NextReads.svelte';
  import Phone from '$lib/components/Phone.svelte';
  import Screen from '$lib/components/Screen.svelte';
  import Seo from '$lib/components/Seo.svelte';
  import Tablet from '$lib/components/Tablet.svelte';
  import { featureSections } from '$lib/features';
  import { abs, breadcrumbs, product } from '$lib/seo';

  const path = '/recursos/';
  const title = 'Todos os recursos da Venduá';
  const description =
    'O catálogo completo da Venduá: loja online, cardápio digital, Pix e cartão, delivery, encomendas, WhatsApp com IA, cozinha, impressão, PDV, mesas, cupons, relatórios e equipe.';
  const crumbs = [{ name: 'Início', path: '/' }];

  const faq = [
    {
      q: 'O que vem em todos os planos?',
      a: 'A loja online, o cardápio, os pedidos no celular, encomendas, entrega e retirada, Pix e formas de pagamento na entrega ou retirada, cupons, lista de espera, clientes, relatórios e equipe.',
    },
    {
      q: 'O que o Venduá Bandeira acrescenta?',
      a: 'A tela da cozinha, a impressão automática, o cartão fidelidade, o PDV com balcão, mesas, QR e caixa, e o Duá, o vendedor com IA no WhatsApp da loja.',
    },
    {
      q: 'A Venduá aceita cartão de crédito?',
      a: 'Sim. Online, o cliente paga com cartão de crédito na tela do Mercado Pago. Na entrega ou retirada, a loja pode aceitar cartão na sua maquininha. No PDV, a equipe registra crédito, débito e vale-refeição; a Venduá não se conecta à maquininha.',
    },
    {
      q: 'A Venduá cobra comissão por pedido?',
      a: 'Não. A Venduá cobra só o plano do mês. O Mercado Pago desconta a taxa dele de cada pagamento online, como em qualquer maquininha.',
    },
    {
      q: 'O cliente precisa baixar aplicativo ou criar conta?',
      a: 'Não. Ele abre o link da loja no navegador, escolhe, paga e acompanha o pedido pela mesma página, sem cadastro e sem senha.',
    },
    {
      q: 'O PDV usa outro cardápio?',
      a: 'Não. Balcão, mesas, QR e caixa usam o mesmo cardápio, o mesmo estoque e os mesmos relatórios da loja online. Uma venda do balcão vira um pedido como os outros.',
    },
  ];

  const schema = [
    breadcrumbs([...crumbs, { name: title, path }]),
    product(),
    {
      '@type': 'CollectionPage',
      '@id': abs(path),
      url: abs(path),
      name: title,
      description,
      inLanguage: 'pt-BR',
      about: { '@id': abs('/#app') },
      mainEntity: {
        '@type': 'ItemList',
        itemListElement: featureSections.map((f, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          name: f.title,
          description: f.answer,
          url: abs(`${path}#${f.id}`),
        })),
      },
    },
    {
      '@type': 'FAQPage',
      mainEntity: faq.map((f) => ({
        '@type': 'Question',
        name: f.q,
        acceptedAnswer: { '@type': 'Answer', text: f.a },
      })),
    },
  ];
</script>

<Seo
  title="Recursos da Venduá: pagamentos, PDV, delivery e IA no WhatsApp"
  {description}
  {path}
  {schema}
/>
<Header home={false} overlay />

<main id="conteudo">
  <Band
    {crumbs}
    {title}
    lede="Tudo o que a loja faz, explicado em linguagem direta: como o cliente pede, como o dinheiro entra, como a cozinha produz e como você acompanha o dia."
  >
    {#snippet art()}<Dua pose="catalogo" size={300} eager />{/snippet}
  </Band>

  <div class="wrap body">
    <nav class="index" aria-labelledby="indice-t">
      <h2 id="indice-t">Neste catálogo</h2>
      <ul>
        {#each featureSections as f (f.id)}
          <li><a href="#{f.id}">{f.title}</a></li>
        {/each}
      </ul>
    </nav>

    <div class="features">
      {#each featureSections as f, i (f.id)}
        <section id={f.id} class="feature" class:flip={i % 2 === 1} aria-labelledby="{f.id}-t">
          <div class="copy">
            <h2 id="{f.id}-t" class="t-title-1">{f.title}</h2>
            <p class="answer">{f.answer}</p>
            {#each f.body as p (p)}<p>{p}</p>{/each}
            <ul class="capabilities" role="list">
              {#each f.capabilities as c (c)}<li>{c}</li>{/each}
            </ul>
            {#if f.plan}<p class="plan">{f.plan}</p>{/if}
            <p class="links">
              {#each f.links as l, n (l.href)}{n ? ' · ' : ''}<a href={l.href}>{l.label}</a>{/each}
            </p>
          </div>
          {#if f.screen}
            <figure class="shot" class:phoneShot={f.device !== 'tablet'}>
              {#if f.device === 'tablet'}
                <Tablet>
                  <Screen key={f.screen} alt={f.alt} sizes="(max-width: 900px) 92vw, 560px" />
                </Tablet>
              {:else}
                <Phone width={250}>
                  <Screen key={f.screen} alt={f.alt} sizes="(max-width: 560px) 62vw, 250px" />
                </Phone>
              {/if}
            </figure>
          {/if}
        </section>
      {/each}

      <section class="questions" aria-labelledby="perguntas-t">
        <h2 id="perguntas-t" class="t-title-1">Perguntas diretas</h2>
        <div class="faq-list">
          {#each faq as f (f.q)}
            <details>
              <summary>{f.q}</summary>
              <p>{f.a}</p>
            </details>
          {/each}
        </div>
      </section>
    </div>
  </div>

  <Closing title="A loja inteira cabe no seu celular.">
    <NextReads current={path} />
  </Closing>
</main>
<Footer />

<style>
  .body {
    display: grid;
    gap: 40px;
    padding-block: 16px clamp(64px, 9vw, 112px);
    --body: color-mix(in srgb, var(--ink) 50%, var(--ink-muted));
  }

  .index {
    align-self: start;
    padding: 18px 20px;
    border-radius: var(--radius-md);
    background: var(--surface-sunken);
  }
  .index h2 {
    font: 600 1rem/1.4 var(--font-display);
    margin-bottom: 6px;
  }
  .index ul {
    display: grid;
    margin: 0;
    padding: 0;
    list-style: none;
    color: var(--ink-muted);
  }
  .index a {
    display: block;
    padding-block: 7px;
    line-height: 1.35;
    color: var(--ink);
    text-decoration-color: color-mix(in srgb, var(--ink) 30%, transparent);
    text-underline-offset: 4px;
  }
  .index a:hover {
    text-decoration-color: currentColor;
  }

  .features {
    display: grid;
    gap: clamp(64px, 9vw, 120px);
    min-width: 0;
  }
  .feature {
    display: grid;
    gap: 30px;
    align-items: center;
    scroll-margin-top: calc(var(--header-h) + 28px);
  }
  .copy {
    display: grid;
    gap: 15px;
    max-width: 44rem;
  }
  .copy p {
    color: var(--body);
    line-height: 1.7;
  }
  .answer {
    font-size: 1.125rem;
    color: var(--ink) !important;
    max-width: 62ch;
  }
  .capabilities {
    display: grid;
    gap: 9px;
    margin: 8px 0 0;
    padding: 0;
    list-style: none;
  }
  .capabilities li {
    position: relative;
    padding-left: 22px;
    color: var(--ink);
    line-height: 1.5;
  }
  .capabilities li::before {
    content: '';
    position: absolute;
    left: 2px;
    top: 0.42em;
    width: 5px;
    height: 9px;
    border: solid var(--success);
    border-width: 0 2px 2px 0;
    border-radius: 1px;
    rotate: 40deg;
  }
  .plan {
    width: fit-content;
    padding: 7px 12px;
    border-radius: 999px;
    background: var(--spark-soft);
    color: var(--ink) !important;
    font-size: 0.9375rem;
    font-weight: 650;
  }
  .links {
    font-size: 0.9375rem;
  }
  .links a {
    color: var(--ink);
    font-weight: 650;
    text-decoration-color: color-mix(in srgb, var(--spark) 85%, var(--ink));
    text-decoration-thickness: 2px;
    text-underline-offset: 4px;
  }
  .links a:hover {
    text-decoration-color: var(--ink);
  }
  .shot {
    justify-self: center;
    width: min(100%, 560px);
  }
  .shot.phoneShot {
    width: min(250px, 62vw);
  }

  .questions {
    max-width: 48rem;
  }
  .faq-list {
    margin-top: 20px;
    border-top: 1px solid var(--line);
  }
  details {
    border-bottom: 1px solid var(--line);
  }
  summary {
    cursor: pointer;
    padding-block: 16px;
    font: 600 1.0625rem/1.45 var(--font-display);
    letter-spacing: -0.01em;
    color: var(--ink);
  }
  details p {
    max-width: 66ch;
    padding: 0 0 18px;
    color: var(--body);
    line-height: 1.65;
  }

  @media (min-width: 1024px) {
    .body {
      grid-template-columns: 250px minmax(0, 1fr);
      column-gap: 64px;
      padding-top: 40px;
    }
    .index {
      position: sticky;
      top: calc(var(--header-h) + 24px);
    }
    .feature {
      grid-template-columns: minmax(0, 1fr) minmax(240px, 0.72fr);
      gap: 56px;
    }
    .feature:not(:has(.shot)) {
      grid-template-columns: minmax(0, 1fr);
    }
    .feature.flip .shot {
      grid-column: 1;
      grid-row: 1;
    }
    .feature.flip .copy {
      grid-column: 2;
    }
  }
</style>
