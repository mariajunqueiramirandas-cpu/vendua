import type { ScreenKey } from './screens';

// The product's complete public feature inventory. /recursos/ renders it in full; the home quotes
// the short version. Keep every line tied to what the admin really does (its help topics are the
// source), and name the plan when one feature is not in every plan.

export type FeatureLink = { href: string; label: string };
export type FeatureSection = {
  id: string;
  title: string;
  /** the direct, quotable answer: what it is and who it helps */
  answer: string;
  body: string[];
  capabilities: string[];
  /** shown when the whole section depends on a plan */
  plan?: string;
  screen?: ScreenKey;
  device?: 'phone' | 'tablet';
  alt?: string;
  links: FeatureLink[];
};

export const featureSections: FeatureSection[] = [
  {
    id: 'loja-cardapio',
    title: 'Loja online e cardápio digital',
    answer:
      'A Venduá cria uma loja online em seunome.vendua.com.br com cardápio digital completo: fotos, descrições, preços, opções, kits, estoque, horários e encomendas. O cliente abre no navegador e pede sem baixar aplicativo nem criar conta.',
    body: [
      'A página da loja leva o seu nome, as suas cores e o seu cardápio. O cliente escolhe, vê o total antes de enviar e acompanha o pedido pela mesma página.',
      'O cardápio aceita fotos, descrições, categorias, tamanhos, sabores, adicionais e kits. Dá para contar estoque, marcar “esgotado hoje”, limitar um produto a certos dias e horários e vender por encomenda com antecedência.',
    ],
    capabilities: [
      'Endereço seunome.vendua.com.br',
      'Pedido sem cadastro, senha ou aplicativo para o cliente',
      'Opções, adicionais, combos e kits com preço calculado pela loja',
      'Estoque, “esgotado hoje”, dias e horários por produto',
      'Encomendas com antecedência e data escolhida pelo cliente',
      'Importação de uma lista colada ou de um cardápio já publicado',
      'Aparência editável com prévia antes de publicar',
    ],
    screen: 'cardapio',
    device: 'phone',
    alt: 'O cardápio da Bolos da Nena no app da Venduá, com produtos separados por categorias',
    links: [
      { href: '/guias/cardapio-digital/', label: 'Guia de cardápio digital' },
      { href: '/novidades/importar-cardapio-por-link/', label: 'Importar um cardápio por link' },
    ],
  },
  {
    id: 'pedidos-operacao',
    title: 'Pedidos no celular e operação do dia',
    answer:
      'Pedido novo chega com som e aviso no celular, mesmo com o app fechado. Você aceita com o tempo de preparo, acompanha cada etapa, pausa a loja quando precisa e vê o histórico e as encomendas no mesmo lugar.',
    body: [
      'Cada toque no pedido avisa o cliente: aceito, em preparo, pronto, saiu para entrega ou entregue. Se algo der errado, dá para cancelar com motivo; um pagamento feito pelo Mercado Pago volta sozinho para o cliente.',
      'A loja obedece aos horários da semana, feriados e dias especiais. Em um aperto, você pausa por um tempo com um recado para o cliente, ou liga o aviso de muitos pedidos sem parar de vender.',
    ],
    capabilities: [
      'Notificação com botão de aceitar e tempo de preparo',
      'Cliente acompanhando o pedido pela página, sem perguntar no WhatsApp',
      'Histórico com busca, encomendas em calendário e pedido com comanda',
      'Cancelamento com motivo e estorno automático pelo Mercado Pago',
      'Pausa, horários, feriados e dias especiais',
      'Aviso de muitos pedidos e resumo do dia ao fechar',
    ],
    screen: 'pedidos',
    device: 'phone',
    alt: 'A tela de pedidos da Bolos da Nena no celular, com pedidos novos e o botão aceitar',
    links: [
      { href: '/novidades/seu-dia-e-aviso-de-pedido/', label: 'Aviso de pedido e resumo do dia' },
      { href: '/novidades/pausar-a-loja/', label: 'Pausar a loja sem perder o cliente' },
    ],
  },
  {
    id: 'pagamentos',
    title: 'Pix, cartão de crédito, dinheiro, vale e formas próprias',
    answer:
      'A loja online pode receber Pix e cartão de crédito pelo Mercado Pago. Na entrega ou retirada, pode aceitar cartão na maquininha, dinheiro, vale-refeição e formas próprias da região. No PDV, a equipe registra crédito, débito, vale, Pix e dinheiro, inclusive dividindo o pagamento.',
    body: [
      'Com o Mercado Pago conectado, o Pix se confirma sozinho e o cartão de crédito é pago na tela do Mercado Pago. Sem ele, o cliente ainda pode pagar Pix na sua chave e você confere no banco antes de marcar como pago.',
      'Você liga e desliga cada forma de pagamento e escolhe o que vale para entrega ou retirada. Também dá para aplicar desconto ou acréscimo por forma de pagamento, sempre calculado pela loja sobre os produtos, nunca sobre a taxa de entrega.',
      'No balcão, a maquininha continua sendo sua: a Venduá não se conecta a ela. A equipe passa o cartão como já faz e registra a forma no PDV para o caixa bater no fim do dia. Uma moeda social da cidade ou um vale local também pode virar forma de pagamento, com recado para o cliente.',
    ],
    capabilities: [
      'Pix automático pelo Mercado Pago ou Pix na chave com conferência manual',
      'Cartão de crédito online pela tela do Mercado Pago',
      'Cartão na maquininha, dinheiro e vale-refeição na entrega ou retirada',
      'Formas de pagamento próprias, como moeda social ou vale da região',
      'Desconto ou acréscimo por forma de pagamento',
      'Pagamentos divididos no PDV, com troco calculado',
      'Estorno pelo Mercado Pago e extrato do mês com taxas e devoluções',
    ],
    links: [{ href: '/guias/formas-de-pagamento-delivery/', label: 'Guia de formas de pagamento' }],
  },
  {
    id: 'entrega-retirada',
    title: 'Entrega, retirada e taxa por distância',
    answer:
      'A loja entrega por bairros ou pela distância real do caminho, cada regra com taxa, tempo e limite. O cliente confirma o endereço no mapa, vê a taxa antes de pagar e também pode retirar na loja.',
    body: [
      'Na cobrança por distância, o cliente marca a porta no mapa e a taxa sai pelo caminho de carro: uma taxa de saída mais o valor por quilômetro, respeitando mínimo e distância máxima. As áreas por bairro continuam como reserva quando o endereço chega sem o local exato.',
      'A retirada tem endereço e instruções próprios, visíveis só para quem escolhe retirar. Pedido mínimo, tempo de preparo e formas de pagamento podem variar conforme o modo de receber.',
    ],
    capabilities: [
      'Áreas por bairro ou cobrança pela distância real',
      'Taxa de saída, valor por quilômetro, mínimo e distância máxima',
      'Tempo estimado por área e endereço confirmado no mapa',
      'Retirada com endereço e instruções',
      'Pedido mínimo e formas de pagamento por modo de receber',
    ],
    links: [
      { href: '/novidades/entrega-por-distancia/', label: 'Taxa de entrega por distância' },
      { href: '/guias/delivery-proprio/', label: 'Guia de delivery próprio' },
    ],
  },
  {
    id: 'dua-whatsapp',
    title: 'Duá, o vendedor com IA no WhatsApp',
    answer:
      'O Duá atende os clientes no WhatsApp da loja, entende áudios, tira dúvidas, monta o pedido e manda o Pix usando os preços, horários e regras da loja. Quando a conversa precisa de uma pessoa, ele chama você.',
    body: [
      'Ele se apresenta ao cliente como assistente virtual da loja, nunca como uma pessoa. Não inventa preço, taxa ou horário: essas respostas vêm da loja.',
      'Você ensina regras, testa com clientes ocultos e acompanha o que ele vendeu ou ajudou a vender. Também decide quando ele responde e pode assumir a conversa a qualquer momento.',
    ],
    capabilities: [
      'Conversa completa no WhatsApp, do “oi” ao pedido e ao Pix',
      'Entendimento de áudios nos servidores da Venduá',
      'Pedidos montados com preços, opções, taxas e horários reais',
      'Chamada para uma pessoa em reclamação, alergia ou assunto fora da venda',
      'Regras ensinadas pela loja, clientes ocultos e painel de resultado',
      'Uma conversa por cliente a cada 24 horas',
    ],
    plan: 'No Venduá Bandeira e no Pangolim',
    links: [
      { href: '/#demo-vendedor', label: 'Ver o Duá atendendo' },
      { href: '/novidades/dua-fecha-o-pedido/', label: 'Como o Duá fecha o pedido' },
      { href: '/novidades/dua-entende-audios/', label: 'Como ele entende áudios' },
    ],
  },
  {
    id: 'cozinha-impressao',
    title: 'Tela da cozinha e impressão automática',
    answer:
      'A cozinha vê cada pedido numa tela, item por item, com o tempo mudando de cor antes de atrasar. Numa impressora térmica, a comanda sai sozinha quando o pedido é aceito.',
    body: [
      'Cada estação pode ver só o que é dela, e o pedido pronto avisa o balcão. O relógio começa quando você aceita: âmbar antes do limite, vermelho no estouro.',
      'A impressão acompanha o ritmo da loja. Se a internet cair, a comanda sai quando a conexão volta; ninguém precisa reimprimir pedido por pedido.',
    ],
    capabilities: [
      'Pedidos na ordem de chegada, com tempo e cor',
      'Estações por categoria e marcação item por item',
      'Chamada de pedido pronto para o balcão',
      'Comanda impressa automaticamente',
      'Impressão pendente retomada depois de uma queda de internet',
    ],
    plan: 'No Venduá Bandeira e no Pangolim',
    screen: 'quadro',
    device: 'tablet',
    alt: 'O quadro de pedidos da Bolos da Nena no computador, com pedidos novos, em preparo, prontos e concluídos',
    links: [
      { href: '/novidades/tela-da-cozinha/', label: 'A tela da cozinha' },
      { href: '/novidades/impressao-automatica/', label: 'A impressão automática' },
    ],
  },
  {
    id: 'pdv-mesas',
    title: 'PDV com balcão, mesas, QR e caixa',
    answer:
      'O PDV vende no balcão, abre comandas por mesa, recebe pedidos pelo QR da mesa, divide a conta e fecha o caixa por forma de pagamento, usando o mesmo cardápio da loja online.',
    body: [
      'Uma venda do balcão vira um pedido de verdade: entra na cozinha, na impressora e nos relatórios. Pedido por telefone também cabe, com endereço, taxa de entrega e cobrança na entrega.',
      'Cada mesa tem sua comanda e suas rodadas. O cliente pode pedir pelo QR da mesa; a equipe aceita antes de ir para a cozinha. Na hora de pagar, a conta aceita pagamentos parciais, taxa de serviço opcional e divisão em até 20 partes.',
    ],
    capabilities: [
      'Venda para levar, comer no local ou entregar',
      'Dinheiro com troco, Pix, crédito, débito e vale-refeição',
      'Até 10 formas de pagamento em uma venda',
      'Comandas por mesa, rodadas para a cozinha e divisão da conta',
      'QR da mesa com aceite da equipe e pagamento online ou na mesa',
      'Caixa com suprimento, sangria, contagem e fechamento por forma',
      'Pedido por telefone com endereço, entrega e troco para o entregador',
    ],
    plan: 'No Venduá Bandeira e no Pangolim',
    links: [{ href: '/novidades/pdv-mesas-e-qr/', label: 'Balcão, mesas e QR na prática' }],
  },
  {
    id: 'clientes-marketing',
    title: 'Clientes, cupons, fidelidade e divulgação',
    answer:
      'A loja guarda o histórico dos clientes, cria cupons controlados, avisa quem entrou na lista de espera e prepara links e QR codes para divulgar produtos. No Bandeira, o cartão fidelidade completa selos sozinho.',
    body: [
      'Cupons podem ser porcentagem, valor fixo ou entrega zerada, com valor mínimo, limite de uso e validade. O cliente vê o desconto antes de pagar.',
      'A ficha do cliente junta pedidos e valor ao longo do tempo. Quando a lei pede, você exporta ou apaga os dados daquela pessoa.',
    ],
    capabilities: [
      'Cupons com mínimo, limite, validade e regras claras',
      'Lista de espera para produto esgotado, com aviso quando voltar',
      'Cartão fidelidade com selos e prêmio em cupom pessoal',
      'Histórico e valor do cliente, com exportação e exclusão pela LGPD',
      'Links, QR codes e cartões prontos para compartilhar no WhatsApp',
      'Barra de aviso na loja para recados e campanhas',
    ],
    plan: 'Cartão fidelidade no Venduá Bandeira e no Pangolim; os demais recursos vêm em todos os planos',
    links: [
      { href: '/novidades/cupons-e-cartao-fidelidade/', label: 'Cupons e cartão fidelidade' },
    ],
  },
  {
    id: 'relatorios-equipe',
    title: 'Relatórios, equipe e conta',
    answer:
      'Relatórios mostram vendas, produtos, horários de pico, funil, entrega e clientes que voltam. Você chama a equipe com papéis diferentes e acompanha quem mudou o quê.',
    body: [
      'O fechamento do dia vira um resumo no celular; os relatórios abrem o período em detalhes e exportam CSV. Assim o dono não precisa juntar pedido por pedido numa planilha.',
      'A equipe entra com papel de dono, gerente ou atendente. Mudanças importantes ficam registradas, e o plano, as faturas e a forma de pagamento da assinatura ficam em Conta e plano.',
    ],
    capabilities: [
      'Vendas por dia e por hora, produtos mais vendidos e ticket médio',
      'Funil de visita, sacola, pedido e pagamento',
      'Conversão por área de entrega e lugares pedidos fora da área',
      'Exportação em CSV',
      'Equipe com dono, gerente e atendente',
      'Registro de quem mudou o quê',
      'Plano, faturas, upgrade, downgrade e cancelamento sem multa',
    ],
    screen: 'relatorios',
    device: 'tablet',
    alt: 'Relatórios da Bolos da Nena no computador: vendas por dia, funil e horários de pico',
    links: [{ href: '/novidades/seu-dia-e-aviso-de-pedido/', label: 'O resumo do dia' }],
  },
  {
    id: 'copilot',
    title: 'Duá Copilot para a equipe',
    answer:
      'No Venduá Pangolim, o Duá Copilot responde perguntas da equipe dentro do app e pelo WhatsApp, lê números da loja e prepara mudanças em cartões que uma pessoa confirma antes de valer.',
    body: [
      'Ele consulta os mesmos dados das telas: vendas, pedidos, cardápio, cupons, clientes, entrega, pagamentos, equipe, impressoras e o que falta configurar. Também entende áudio e fotos enviadas pela equipe.',
      'Uma mudança nunca acontece sozinha. O Duá mostra o que vai mudar, de quanto para quanto, e só aplica quando alguém com permissão confirma. Se o valor mudou entre a proposta e a confirmação, o cartão é recusado.',
    ],
    capabilities: [
      'Perguntas sobre a loja respondidas com os dados do app',
      'Uso no app ou pelo WhatsApp por donos e gerentes',
      'Áudio transcrito e fotos lidas com os limites do produto',
      'Propostas para pausar ou reabrir a loja, ajustar preparo e horários',
      'Propostas para preço, estoque, disponibilidade e cupons',
      'Confirmação humana com auditoria de quem pediu pelo Duá',
    ],
    plan: 'No Venduá Pangolim',
    links: [{ href: '/#preco', label: 'Comparar os planos' }],
  },
];

export const featureList = featureSections.flatMap((s) => [s.title, ...s.capabilities]);
