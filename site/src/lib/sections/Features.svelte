<script lang="ts">
  import Section from '$lib/components/Section.svelte';
  import StartPitch from '$lib/components/StartPitch.svelte';
  import { store } from '$lib/content';
  import { featureIndex } from '$lib/feature-index';

  // The whole product as one comanda: the order that lands in the hero, followed from the customer's
  // tap to the closed till. Each line links to /recursos/, where the feature is explained in full,
  // and the last line is what Venduá takes from the order.
  type Id = (typeof featureIndex)[number]['id'];
  const order = store.newOrder;
  const path: { when: string; what: string; lines: [Id, string][] }[] = [
    {
      when: `${order.customer} pede`,
      what: 'Pelo link da loja ou conversando com o Duá.',
      lines: [
        ['loja-cardapio', 'Abre no navegador, sem baixar aplicativo nem criar conta.'],
        ['dua-whatsapp', 'Atende, entende áudio, monta o pedido e chama você quando precisa.'],
        ['pagamentos', 'Pix, cartão online, maquininha, dinheiro, vale e formas da sua região.'],
      ],
    },
    {
      when: 'A cozinha prepara',
      what: 'O celular toca, você aceita e o fogão já sabe.',
      lines: [
        ['pedidos-operacao', 'Aceite, preparo, pausa, histórico e encomendas com data.'],
        ['cozinha-impressao', 'Pedido na tela, item por item, e a comanda saindo sozinha.'],
      ],
    },
    {
      when: 'O pedido chega',
      what: `Na porta do ${order.customer}, no balcão ou na mesa.`,
      lines: [
        ['entrega-retirada', 'Bairros, distância real, taxa, tempo e retirada com instruções.'],
        ['pdv-mesas', 'Conta dividida e caixa fechado por forma de pagamento.'],
      ],
    },
    {
      when: 'A loja fecha o dia',
      what: `Com a conta certa e um motivo para o ${order.customer} voltar.`,
      lines: [
        ['clientes-marketing', 'Cupons, lista de espera, cartão de selos e QR para divulgar.'],
        ['relatorios-equipe', 'Vendas, horário de pico, papéis da equipe e quem mudou o quê.'],
        [
          'copilot',
          'No Pangolim, o Duá responde pela loja e prepara mudanças para você confirmar.',
        ],
      ],
    },
  ];
  const title = (id: Id) => featureIndex.find((f) => f.id === id)!.title;
</script>

<Section id="recursos" sky="linear-gradient(var(--sky-3), var(--sky-3))" labelledby="recursos-t">
  <div class="head">
    <h2 id="recursos-t" class="t-display">
      Siga o pedido do {order.customer} pela loja inteira.
    </h2>
    <p class="t-lede">
      Do toque no cardápio ao caixa fechado, tudo passa pelo mesmo app. A planilha, o caderno de
      encomenda e a conversa perdida ficam de fora.
    </p>
  </div>

  <div class="print">
    <div class="paper">
      <div class="order">
        <p class="no tnum">Pedido #{order.number}</p>
        <p class="to tnum">{order.customer}, {order.mode}<br />{order.total}</p>
      </div>

      <ol role="list">
        {#each path as s (s.when)}
          <li class="stop">
            <div class="when">
              <h3>{s.when}</h3>
              <p>{s.what}</p>
            </div>
            <ul role="list">
              {#each s.lines as [id, text] (id)}
                <li>
                  <a href="/recursos/#{id}"><strong>{title(id)}</strong> <span>{text}</span></a>
                </li>
              {/each}
            </ul>
          </li>
        {/each}
      </ol>

      <div class="sum">
        <p class="fee">
          <span>Comissão da Venduá neste pedido</span><i aria-hidden="true"></i><b class="tnum"
            >R$ 0,00</b
          >
        </p>
        <p class="fine">O Mercado Pago desconta a tarifa dele dos pagamentos online.</p>
      </div>
    </div>
  </div>

  <div class="decision">
    <StartPitch />
    <p class="all"><a href="/recursos/">Abrir o catálogo completo de recursos</a></p>
  </div>
</Section>

<style>
  .head {
    display: grid;
    gap: 14px;
    max-width: 46rem;
    margin-bottom: clamp(28px, 4vw, 52px);
  }

  /* thermal paper torn off at the bottom: the mask cuts the teeth, so the shadow sits outside it */
  .print {
    filter: drop-shadow(0 1px 1px rgb(18 60 50 / 0.12)) drop-shadow(0 18px 30px rgb(18 60 50 / 0.1));
  }
  .paper {
    --tooth: 9px;
    --pad: clamp(18px, 4vw, 48px);
    padding: var(--pad) var(--pad) calc(var(--pad) + var(--tooth));
    background: var(--surface);
    mask: conic-gradient(from -45deg at bottom, #0000, #000 1deg 89deg, #0000 90deg) 50% /
      calc(2 * var(--tooth)) 100%;
  }
  /* at night a dark shadow can't draw the torn edge: lighter paper and a thin lit rim do */
  @media (prefers-color-scheme: dark) {
    .print {
      filter: drop-shadow(0 0 1px rgb(247 244 234 / 0.3)) drop-shadow(0 18px 36px rgb(0 0 0 / 0.55));
    }
    .paper {
      background: color-mix(in srgb, var(--surface-raised) 94%, var(--ink));
    }
  }

  .order {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    justify-content: space-between;
    gap: 8px 24px;
    padding-bottom: 20px;
  }
  .no {
    font: 700 clamp(2rem, 1.3rem + 3vw, 3.5rem) / 1 var(--font-display);
    letter-spacing: -0.045em;
  }
  .to {
    font: 600 1.0625rem/1.4 var(--font-display);
  }
  ol,
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .stop {
    display: grid;
    gap: 6px 40px;
    padding-block: 20px 12px;
    border-top: 2px dashed var(--line-strong);
  }
  .when h3 {
    font: 600 1.375rem/1.2 var(--font-display);
    letter-spacing: -0.02em;
  }
  .when p {
    margin-top: 4px;
    max-width: 28ch;
    font-size: 0.9375rem;
    line-height: 1.45;
    color: color-mix(in srgb, var(--ink) 50%, var(--ink-muted));
  }
  .stop a {
    display: grid;
    gap: 1px 28px;
    margin-inline: -10px;
    padding: 9px 10px;
    border-radius: var(--radius-sm);
    text-decoration: none;
  }
  .stop a:hover {
    background: var(--hover);
  }
  .stop a strong {
    font-weight: 650;
    line-height: 1.4;
  }
  .stop a:hover strong {
    text-decoration: underline;
    text-decoration-thickness: 2px;
    text-underline-offset: 4px;
  }
  .stop a span {
    font-size: 0.9375rem;
    line-height: 1.45;
    color: color-mix(in srgb, var(--ink) 50%, var(--ink-muted));
  }

  .sum {
    padding-top: 22px;
    border-top: 2px solid var(--ink);
  }
  .fee {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 12px;
    font: 600 clamp(1.125rem, 1rem + 0.9vw, 1.625rem) / 1.25 var(--font-display);
    letter-spacing: -0.02em;
  }
  .fee i {
    flex: 1;
    min-width: 24px;
    border-bottom: 3px dotted var(--line-strong);
  }
  .fee b {
    font-size: 1.5em;
    line-height: 1;
    white-space: nowrap;
  }
  .fine {
    margin-top: 8px;
    font-size: 0.875rem;
    color: var(--ink-muted);
  }

  @media (min-width: 700px) {
    .stop a {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr);
      align-items: baseline;
    }
  }
  @media (min-width: 1000px) {
    .stop {
      grid-template-columns: 15rem minmax(0, 1fr);
      padding-block: 24px 16px;
    }
    .when {
      padding-top: 6px;
    }
  }

  .decision {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 20px 40px;
    margin-top: clamp(32px, 4vw, 52px);
  }
  .all a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    font-weight: 650;
    text-decoration-color: color-mix(in srgb, var(--spark) 85%, var(--ink));
    text-decoration-thickness: 3px;
    text-underline-offset: 5px;
  }
  .all a:hover {
    text-decoration-color: var(--ink);
  }
</style>
