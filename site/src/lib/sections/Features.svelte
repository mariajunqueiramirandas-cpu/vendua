<script lang="ts">
  import Section from '$lib/components/Section.svelte';
  import StartPitch from '$lib/components/StartPitch.svelte';
  import { featureIndex } from '$lib/feature-index';

  // The home stays a day in the shop; this is the inventory receipt between the demos and the
  // price. Each row is a link into /recursos/, where the same feature is explained in full.
  const short: Record<string, string> = {
    'loja-cardapio': 'Loja no navegador: o cliente não baixa aplicativo nem cria conta.',
    'pedidos-operacao': 'Chegou, tocou, aceitou: preparo, pausa, histórico e encomendas.',
    pagamentos: 'Pix, cartão online, maquininha, dinheiro, vale e formas da sua região.',
    'entrega-retirada': 'Bairros, distância real, taxa, tempo e retirada com instruções.',
    'dua-whatsapp': 'Atende, entende áudio, monta o pedido e chama você quando precisa.',
    'cozinha-impressao': 'Pedido na tela, item por item, e comanda saindo sozinha.',
    'pdv-mesas': 'Balcão, mesas, QR, conta dividida e caixa fechado por forma de pagamento.',
    'clientes-marketing': 'Cupons, lista de espera, fidelidade, clientes e QR de divulgação.',
    'relatorios-equipe': 'Vendas, funil, pico, CSV, papéis da equipe e registro de mudanças.',
    copilot: 'No Pangolim, o Duá responde pela loja e prepara mudanças para você confirmar.',
  };
</script>

<Section id="recursos" sky="linear-gradient(var(--sky-3), var(--sky-3))" labelledby="recursos-t">
  <div class="head">
    <h2 id="recursos-t" class="t-display">O pedido entra. O resto já está no lugar.</h2>
    <p class="t-lede">
      Você não precisa juntar cardápio, planilha, WhatsApp, maquininha e caderno de encomenda. A
      venda inteira fica no mesmo fluxo, do clique do cliente ao fechamento do caixa.
    </p>
  </div>

  <ul class="ledger">
    {#each featureIndex as f (f.id)}
      <li>
        <a class="line" href="/recursos/#{f.id}">
          <strong>{f.title}</strong>
          <span>{short[f.id]}</span>
        </a>
      </li>
    {/each}
  </ul>

  <div class="decision">
    <StartPitch />
    <p class="all"><a href="/recursos/">Abrir o catálogo completo de recursos</a></p>
  </div>
</Section>

<style>
  .head {
    display: grid;
    gap: 16px;
    max-width: 44rem;
    margin-bottom: clamp(28px, 4vw, 48px);
  }

  /* the shop's inventory receipt: continuous paper, not a grid of interchangeable cards */
  .ledger {
    overflow: hidden;
    margin: 0;
    padding: 0;
    list-style: none;
    border-radius: var(--radius-lg);
    background: var(--surface);
    box-shadow: var(--shadow-e2), var(--highlight);
    rotate: -0.25deg;
  }
  .line {
    display: grid;
    gap: 3px 24px;
    padding: 15px 20px;
    border-top: 2px dotted var(--line-strong);
    color: var(--ink);
    text-decoration: none;
  }
  .ledger li:first-child .line {
    border-top: 0;
  }
  .line strong {
    font: 600 1.0625rem/1.35 var(--font-display);
    letter-spacing: -0.01em;
  }
  .line span {
    color: var(--ink-muted);
    line-height: 1.45;
  }
  .line:hover {
    background: var(--hover);
  }
  .line:hover strong {
    text-decoration: underline;
    text-decoration-color: var(--spark);
    text-decoration-thickness: 3px;
    text-underline-offset: 4px;
  }
  @media (min-width: 840px) {
    .line {
      grid-template-columns: minmax(13rem, 0.72fr) minmax(0, 1fr);
      align-items: baseline;
      padding-inline: 26px;
    }
  }

  .decision {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 20px 40px;
    margin-top: clamp(28px, 4vw, 44px);
  }
  .all {
    margin: 0;
    padding-left: 10px;
  }
  .all a {
    font-weight: 650;
    color: var(--ink);
    text-decoration-color: color-mix(in srgb, var(--spark) 85%, var(--ink));
    text-decoration-thickness: 3px;
    text-underline-offset: 5px;
  }
  .all a:hover {
    text-decoration-color: var(--ink);
  }
</style>
