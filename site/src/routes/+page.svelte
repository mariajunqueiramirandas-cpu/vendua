<script lang="ts">
  import Footer from '$lib/components/Footer.svelte';
  import Header from '$lib/components/Header.svelte';
  import Seo from '$lib/components/Seo.svelte';
  import { plans } from '$lib/content';
  import { niches } from '$lib/pages';
  import { abs, product } from '$lib/seo';
  import Hero from '$lib/sections/Hero.svelte';
  import Demos from '$lib/sections/Demos.svelte';
  import Features from '$lib/sections/Features.svelte';
  import Night from '$lib/sections/Night.svelte';
  import Plans from '$lib/sections/Plans.svelte';
  import Proof from '$lib/sections/Proof.svelte';
  import WhoFor from '$lib/sections/WhoFor.svelte';

  const { bandeira, pangolim } = plans;
  const faqSchema = {
    '@type': 'FAQPage',
    mainEntity: [
      {
        q: 'O que é o Duá?',
        a: `É o vendedor com IA no WhatsApp da sua loja: atende os seus clientes e fecha o pedido com eles, sempre com os preços e os horários da loja. Vem no ${bandeira.short}, com ${bandeira.conversations} conversas por mês, e no ${pangolim.short}, com ${pangolim.conversations}.`,
      },
      {
        q: 'A Venduá cobra alguma coisa por pedido?',
        a: 'Não. A Venduá cobra só o plano do mês. O Mercado Pago desconta a taxa dele de cada pagamento online, como em qualquer maquininha; Pix com chave e dinheiro na entrega não passam por ele.',
      },
      {
        q: 'Meus clientes precisam baixar app ou criar conta?',
        a: 'Não. Eles abrem o link da sua loja no navegador, escolhem e pagam, sem cadastro e sem senha. Depois acompanham o pedido pela mesma página.',
      },
      {
        q: 'Quais formas de pagamento a loja aceita?',
        a: 'Pix e cartão de crédito online pelo Mercado Pago; cartão na maquininha, dinheiro, vale-refeição e formas próprias na entrega ou retirada, conforme a loja configure.',
      },
    ].map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  };
  // the same three steps as Night.svelte
  const howToSchema = {
    '@type': 'HowTo',
    name: 'Como criar uma loja na Venduá',
    description:
      'Faça o cadastro, confira as 4 partes que o Duá já deixa encaminhadas e comece a receber pedidos.',
    step: [
      'Você faz um cadastro rápido: o nome da loja, o que você vende, o seu WhatsApp e o plano.',
      'O Duá já deixa a loja encaminhada em 4 partes (a cara da loja, atendimento, pagamento e cardápio), com sugestões para o que você vende. Você confere e vê a loja mudar na hora.',
      'O primeiro pedido chega no celular e você aceita direto da notificação.',
    ].map((text, i) => ({ '@type': 'HowToStep', position: i + 1, text, url: abs('/#comecar') })),
  };
  const nicheSchema = {
    '@type': 'ItemList',
    name: 'Tipos de negócio atendidos pela Venduá',
    itemListElement: niches.map((n, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: n.label,
      url: abs(n.path),
    })),
  };
  const schema = [product(), faqSchema, howToSchema, nicheSchema];
</script>

<Seo title="Venduá: cardápio digital, pedidos online e IA no WhatsApp" {schema} />

<Header overlay />
<main id="conteudo">
  <Hero />
  <WhoFor />
  <Demos />
  <Features />
  <Proof />
  <Plans />
  <Night />
</main>
<Footer />
