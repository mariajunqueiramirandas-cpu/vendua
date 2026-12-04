<script lang="ts">
  import Article from '$lib/components/Article.svelte';

  const outline = [
    { id: 'o-que-oferecer', title: 'Quais formas de pagamento oferecer' },
    { id: 'pix', title: 'Pix: automático ou conferido por você' },
    { id: 'cartao', title: 'Cartão online e cartão na maquininha' },
    { id: 'dinheiro-vale', title: 'Dinheiro, troco, vale-refeição e formas da região' },
    { id: 'regras', title: 'Regras por entrega, retirada e encomenda' },
    { id: 'caixa', title: 'Fazer o dinheiro bater no fim do dia' },
    { id: 'checklist', title: 'Para configurar o seu' },
  ];
</script>

<Article
  path="/guias/formas-de-pagamento-delivery/"
  pose="pagamento"
  lede="Pix, cartão de crédito online, cartão na maquininha, dinheiro, vale-refeição e até uma moeda social da cidade: entenda o que cada forma de pagamento muda para o cliente, para a entrega e para o fechamento do caixa."
  {outline}
  closing="Pix, cartão e caixa combinando com o jeito da sua loja."
>
  <h2 id="o-que-oferecer">Quais formas de pagamento oferecer</h2>
  <p>
    Um delivery costuma conviver com dois mundos: o pagamento que acontece no site, antes do pedido
    sair, e o pagamento na entrega ou na retirada. Cada um tem um custo, uma confirmação e um risco
    diferente. O objetivo não é oferecer tudo; é oferecer o que o seu cliente usa e o que a sua
    equipe consegue conferir sem erro.
  </p>
  <p>Na prática, as formas mais comuns são:</p>
  <ul>
    <li>
      <strong>Pix:</strong> rápido, com confirmação automática quando o Mercado Pago está conectado.
    </li>
    <li>
      <strong>Cartão de crédito online:</strong> o cliente paga no site, pela tela do Mercado Pago.
    </li>
    <li>
      <strong>Cartão na maquininha:</strong> crédito ou débito na entrega ou na retirada, usando a maquininha
      que a loja já tem.
    </li>
    <li><strong>Dinheiro:</strong> com troco combinado antes de o pedido sair.</li>
    <li><strong>Vale-refeição:</strong> no cartão de vale, pela maquininha.</li>
    <li>
      <strong>Formas próprias:</strong> uma moeda social da cidade ou um vale da região, quando o seu
      negócio trabalha com uma.
    </li>
  </ul>
  <p>
    Na Venduá, você liga e desliga cada uma. Só o que estiver ligado aparece para o cliente, e dá
    para escolher se uma forma vale na entrega, na retirada ou nas duas.
  </p>

  <h2 id="pix">Pix: automático ou conferido por você</h2>
  <p>
    O Pix é a forma mais direta para quem vende comida. Na Venduá ele pode funcionar de dois jeitos,
    e a diferença importa:
  </p>
  <ul>
    <li>
      <strong>Com o Mercado Pago conectado:</strong> o Pix se confirma sozinho. O pedido fica pago sem
      você abrir o aplicativo do banco, e um cancelamento pago pelo Mercado Pago devolve o dinheiro ao
      cliente automaticamente.
    </li>
    <li>
      <strong>Sem o Mercado Pago:</strong> o cliente paga pela sua chave Pix e você confere no aplicativo
      do banco antes de marcar o pedido como pago. É simples, mas depende de alguém olhar o banco no meio
      da produção.
    </li>
  </ul>
  <p>
    Se a sua loja tem fila de pedidos, a confirmação automática evita o erro mais comum: produzir um
    pedido cujo comprovante era de outra compra, ou deixar um Pix pago esperando porque ninguém viu.
  </p>

  <h2 id="cartao">Cartão online e cartão na maquininha</h2>
  <p>
    “Aceitar cartão” pode significar duas coisas diferentes. No <strong>cartão online</strong>, o
    cliente termina o pedido e paga com cartão de crédito na tela do Mercado Pago. O dinheiro entra
    na sua conta do Mercado Pago, que desconta a taxa dele de cada pagamento.
  </p>
  <p>
    No <strong>cartão na maquininha</strong>, o pagamento não passa pelo site. O cliente paga na
    entrega ou na retirada, na maquininha que você já usa. A venda no cartão continua sendo feita na
    maquininha; o pedido registra a escolha para o cliente, para o entregador e para o seu caixa.
  </p>
  <p>
    No PDV da Venduá acontece o mesmo: a Venduá não se conecta à maquininha. A equipe passa crédito,
    débito ou vale-refeição nela e registra a forma no PDV. Assim o relatório do dia bate com o
    dinheiro que entrou em cada lugar.
  </p>

  <h2 id="dinheiro-vale">Dinheiro, troco, vale-refeição e formas da região</h2>
  <p>
    Dinheiro ainda resolve a venda de muitos clientes. O cuidado é o troco: o pedido precisa dizer
    para quanto o entregador deve levar troco. Uma venda de R$ 47 paga com uma nota de R$ 100 e uma
    venda paga com uma nota de R$ 50 não saem igualmente preparadas.
  </p>
  <p>
    Vale-refeição costuma seguir o mesmo caminho do cartão na maquininha: o cliente paga na entrega
    ou na retirada. Antes de oferecer, confirme se a sua maquininha aceita o cartão de vale que os
    clientes da região usam.
  </p>
  <p>
    Algumas cidades e bairros também têm moedas sociais, vales locais ou programas próprios. Na
    Venduá, uma forma dessas pode virar uma forma de pagamento da loja, com um nome e um recado que
    o cliente vê na hora de pagar. Ela é paga na entrega ou na retirada e confirmada pela loja, como
    dinheiro.
  </p>

  <h2 id="regras">Regras por entrega, retirada e encomenda</h2>
  <p>
    Nem toda forma combina com todo pedido. Talvez você aceite dinheiro na retirada, mas não queira
    mandar o entregador com troco. Ou queira cartão online na entrega, mas não na retirada. O
    importante é decidir por modo de receber, não por impulso no balcão.
  </p>
  <p>Na Venduá, essas regras ficam separadas:</p>
  <ul>
    <li>quais formas a loja aceita;</li>
    <li>quais delas valem na entrega;</li>
    <li>quais valem na retirada;</li>
    <li>quais valem em uma encomenda.</li>
  </ul>
  <p>
    Encomenda merece uma regra mais clara porque é produzida depois. Você pode pedir um sinal em Pix
    ou escolher as formas aceitas para encomendas. Assim o cliente não agenda um bolo para sábado e
    descobre na sexta que o pagamento combinado não existe.
  </p>
  <p>
    Também dá para aplicar desconto ou acréscimo por forma de pagamento. Na Venduá, essa conta vale
    sobre os produtos depois do cupom; a taxa de entrega não entra nela. Use a regra com clareza: o
    cliente deve entender o total antes de pagar.
  </p>

  <h2 id="caixa">Fazer o dinheiro bater no fim do dia</h2>
  <p>
    O problema raramente é aceitar muitas formas. É fechar o dia sem saber quanto entrou em cada
    uma. Um bom caixa separa, no mínimo: Pix confirmado, cartão online, cartão na maquininha,
    dinheiro, vale e devoluções.
  </p>
  <p>
    No PDV, cada pagamento fica registrado na forma escolhida. Uma venda pode ser dividida em até
    dez formas, como metade no Pix e metade em dinheiro. Para dinheiro, o PDV calcula o troco. No
    fim do dia, o fechamento conta o que está na gaveta e compara com o que deveria estar, forma por
    forma.
  </p>
  <p>
    Essa separação também ajuda a entender o custo real de cada meio de pagamento. O Mercado Pago
    cobra a taxa dele nos pagamentos online; a maquininha tem as taxas dela; dinheiro pede troco e
    conferência. O preço do produto continua sendo decisão da loja.
  </p>

  <h2 id="checklist">Para configurar o seu</h2>
  <ul>
    <li>Decida quais formas você realmente consegue conferir todos os dias.</li>
    <li>Conecte o Mercado Pago se quiser Pix confirmado sozinho e cartão de crédito online.</li>
    <li>Cadastre a chave Pix se for conferir pagamentos manualmente.</li>
    <li>Separe o que vale na entrega, na retirada e nas encomendas.</li>
    <li>Combine como o troco aparece para quem entrega.</li>
    <li>Se usar maquininha, defina quem registra crédito, débito e vale no caixa.</li>
    <li>Faça um pedido de teste com cada forma antes de divulgar a loja.</li>
  </ul>
  <p>
    O catálogo de recursos mostra como isso aparece na Venduá, do pagamento online ao PDV:
    <a href="/recursos/#pagamentos">Pix, cartão, dinheiro, vale e formas próprias</a>.
  </p>
</Article>
