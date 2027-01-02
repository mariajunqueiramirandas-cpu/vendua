<script lang="ts">
  import CallMe from '$lib/components/CallMe.svelte';
  import Dua from '$lib/components/Dua.svelte';
  import Section from '$lib/components/Section.svelte';
  import Start from '$lib/components/Start.svelte';
  import { site } from '$lib/content';
  import { PARTS } from '$lib/demos/loja/script';
  import { plans } from '$lib/plans/live.svelte';

  // the same steps are the home's HowTo in +page.svelte: keep the two in step
  const steps = [
    {
      title: 'Você faz um cadastro rápido',
      text: 'O nome da loja, o que você vende, o seu WhatsApp e o plano. O endereço já sai com o nome da loja.',
    },
    {
      title: 'O Duá já deixa a loja encaminhada',
      text: 'Cada parte abre com sugestões para o que você vende, como horários e formas de pagamento. Você confere, troca o que quiser e vê a loja mudar na hora.',
    },
    {
      title: 'Chega o primeiro pedido',
      text: 'O celular toca, você aceita direto da notificação e começa a preparar. Daí em diante a loja anda com você.',
    },
  ];

  const { mirim, bandeira, pangolim } = plans;
  const names = (l: { short: string }[]) =>
    l.map((p, i) => (i === 0 ? `No ${p.short}` : ` e no ${p.short}`)).join('');
  // how a new store starts, from what the CRM says each open plan has (trial or first month)
  const start = () => {
    const open = [mirim, bandeira, pangolim].filter((p) => p.available);
    const trials = open.filter((p) => p.trial);
    const paid = open.filter((p) => !p.trial);
    if (!trials.length) return 'Você paga o primeiro mês pelo Pix ou pelo cartão.';
    if (!paid.length && trials.every((p) => p.trial === trials[0].trial))
      return `Todo plano começa com ${trials[0].trial}, sem cartão.`;
    const t = trials.map((p) => `${names([p])}, você começa com ${p.trial}, sem cartão`).join('; ');
    return paid.length
      ? `${t}; ${names(paid).replace(/^No/, 'no')}, paga o primeiro mês.`
      : `${t}.`;
  };
  const faq: { name: string; items: { q: string; a: string }[] }[] = $derived([
    {
      name: 'Antes de começar',
      items: [
        {
          q: 'Já posso criar a minha loja?',
          a: `Pode, o cadastro está aberto. Você escolhe o plano, dá o nome da loja e confirma o seu WhatsApp. ${start()}${pangolim.available ? '' : ` O ${pangolim.short} ainda não está aberto para assinatura.`}`,
        },
        {
          q: 'Preciso entender de tecnologia?',
          a: 'Não. Se você usa o WhatsApp, dá conta. O Duá já deixa a loja com sugestões para o que você vende, e você só confere. No dia a dia é chegou pedido, você aceita.',
        },
        {
          q: 'Posso mudar a loja depois?',
          a: 'Quando quiser. Em Aparência você mexe na página da loja e nas cores, e vê exatamente como vai ficar antes de publicar. Se uma cor ficar difícil de ler, o app avisa.',
        },
        {
          q: 'Tem fidelidade ou multa para cancelar?',
          a: 'Não. Você cancela quando quiser, em Conta e plano, sem multa e sem ligar para ninguém. O plano vale até o fim do mês que você já pagou.',
        },
      ],
    },
    {
      name: 'Pedidos e dinheiro',
      items: [
        {
          q: 'A Venduá cobra alguma coisa por pedido?',
          a: 'Não. A Venduá cobra só o plano do mês, venda a loja 10 ou 1.000 pedidos. O Mercado Pago desconta a taxa dele de cada pagamento online, como em qualquer maquininha; Pix com chave e dinheiro na entrega não passam por ele.',
        },
        {
          q: 'Quais formas de pagamento dá para aceitar?',
          a: 'Pix e cartão de crédito online pelo Mercado Pago; cartão na sua maquininha, dinheiro, vale-refeição e até formas próprias da região na entrega ou na retirada. Você escolhe o que vale em cada modo. No PDV, a equipe registra crédito, débito, vale, Pix e dinheiro, inclusive pagamentos divididos.',
        },
        {
          q: 'O Pix cai onde?',
          a: 'Direto na sua conta do Mercado Pago quando ele está conectado. Sem ele, o cliente paga na sua chave Pix e você confere no banco antes de marcar como pago.',
        },
        {
          q: 'Meus clientes precisam baixar app ou criar conta?',
          a: 'Não. Eles abrem o link da sua loja no navegador, escolhem e pagam, sem cadastro e sem senha. Depois acompanham o pedido pela mesma página.',
        },
      ],
    },
    {
      name: 'No dia a dia',
      items: [
        {
          q: 'O que é o Duá?',
          a: `É o vendedor com IA no WhatsApp da sua loja: atende os seus clientes e fecha o pedido com eles, sempre com os preços e os horários da loja. É o mesmo Duá que monta a loja com você e que você encontra no app. Para o cliente, ele se apresenta como assistente virtual da sua loja, nunca como uma pessoa. Vem no ${bandeira.short}, com ${bandeira.conversations} conversas por mês${bandeira.trial && bandeira.trialConversations ? ` (${bandeira.trialConversations} durante o teste)` : ''}, e no ${pangolim.short}, com ${pangolim.conversations}. Cada cliente que fala com o Duá conta uma conversa a cada 24 horas.`,
        },
        {
          q: 'Funciona no meu celular?',
          a: 'Funciona no Android e no iPhone. O app instala pelo navegador, sem loja de aplicativos, e abre mesmo sem internet com os últimos dados. Na cozinha, a tela fica ligada.',
        },
        {
          q: 'Dá pra ter mais gente cuidando?',
          a: 'Dá. Você chama a sua equipe e escolhe o papel de cada um: dono, gerente ou atendente. E o app guarda quem fez o quê.',
        },
      ],
    },
  ]);
</script>

<Section id="comecar" tone="after" sky="var(--sunset-night)" labelledby="comecar-t" class="night">
  <!-- the sun sets in the band at the top, then the stars come out -->
  <div class="dusk" aria-hidden="true">
    <span class="sun"></span>
    <span class="horizon"></span>
  </div>
  <div class="stars" aria-hidden="true"><i></i><i></i><i></i></div>

  <!-- how it starts -->
  <div class="head">
    <h2 id="comecar-t" class="t-display">Três passos até o primeiro pedido.</h2>
    <p class="t-lede">
      Sem reunião e sem planilha. Dá para fazer tudo pelo celular, parar no meio e continuar depois.
    </p>
  </div>

  <ol class="steps" role="list">
    {#each steps as s, i (s.title)}
      <li>
        <span class="num tnum" aria-hidden="true">{i + 1}</span>
        <div class="step-copy">
          <h3 class="t-title-2"><span class="sr-only">Passo {i + 1}: </span>{s.title}</h3>
          <p>{s.text}</p>
        </div>
        {#if i === 0}
          <p class="address" aria-hidden="true"><b>seunome</b>.vendua.com.br</p>
        {:else if i === 1}
          <ul class="parts" role="list" aria-label="As quatro partes da loja">
            {#each PARTS as p (p.id)}<li>{p.label}</li>{/each}
          </ul>
        {:else}
          <span class="lamp"><Dua pose="sucesso" size={150} /></span>
        {/if}
      </li>
    {/each}
  </ol>

  <!-- questions -->
  <div class="faq" id="perguntas">
    <h3 class="t-display">Perguntas de quem faz</h3>
    {#each faq as g (g.name)}
      <div class="group">
        <h4>{g.name}</h4>
        <div>
          {#each g.items as f (f.q)}
            <details>
              <summary>
                <span>{f.q}</span>
                <i class="plus" aria-hidden="true"></i>
              </summary>
              <p class="answer">{f.a}</p>
            </details>
          {/each}
        </div>
      </div>
    {/each}
  </div>

  <!-- good night: the sun set above, the moon is up, and Duá is in for the day -->
  <div class="close">
    <span class="lamp moon"><Dua pose="carinho" size={220} /></span>
    <p class="moment t-display">A próxima loja no ar pode ser a sua.</p>
    <Start tone="after" />
    <p class="plans tnum">
      {bandeira.short} por {bandeira.price}/mês{bandeira.trial ? `, com ${bandeira.trial}` : ''}.
      Também tem o {mirim.short}, por {mirim.price}/mês{#if pangolim.available}, e o {pangolim.short},
        por {pangolim.price}/mês{/if}.
    </p>
    <CallMe />
    <p class="follow">
      Acompanhe no Instagram:
      <a href={site.instagram.url} rel="noopener" target="_blank"
        >{site.instagram.handle}<span class="sr-only"> (abre em nova aba)</span></a
      >
    </p>
  </div>
</Section>

<style>
  /* ── dusk: the sun on the horizon, drawn in section coordinates inside the 340 px band ── */
  .dusk {
    position: absolute;
    inset: 0;
    z-index: -1;
    pointer-events: none;
  }
  .sun {
    --d: clamp(140px, 18vw, 210px);
    position: absolute;
    top: calc(200px - var(--d) / 2);
    right: 8%;
    width: var(--d);
    height: calc(var(--d) / 2);
    border-radius: var(--d) var(--d) 0 0;
    /* illustration colours: a late sun that warms to rose where it meets the horizon */
    background: linear-gradient(180deg, #fbe1b0 0%, #f2b98c 55%, #d99282 100%);
    box-shadow: 0 0 80px 24px rgb(251 214 160 / 0.35);
    opacity: 0.95;
  }
  .horizon {
    position: absolute;
    top: 200px;
    left: 50%;
    width: 100vw;
    height: 1.5px;
    transform: translateX(-50%);
    background: linear-gradient(
      90deg,
      transparent,
      rgb(247 244 234 / 0.35) 20%,
      rgb(247 244 234 / 0.35) 80%,
      transparent
    );
  }
  @media (prefers-color-scheme: dark) {
    .sun {
      background: linear-gradient(180deg, #7d5a4a 0%, #5a3f3d 100%);
      box-shadow: 0 0 60px 12px rgb(160 110 80 / 0.18);
      opacity: 0.8;
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    .sun {
      animation: settle 1.4s var(--ease-soft) both;
    }
  }
  @keyframes settle {
    from {
      transform: translateY(-14px);
    }
  }

  /* ── the night sky: three star layers, denser near the top, fading before the questions ── */
  .stars {
    position: absolute;
    z-index: -1;
    top: 260px;
    left: 50%;
    width: 100vw;
    height: min(100%, 1400px);
    transform: translateX(-50%);
    pointer-events: none;
    mask-image: linear-gradient(180deg, #000 0%, #000 35%, transparent 80%);
  }
  .stars i {
    position: absolute;
    inset: 0;
    --star: color-mix(in srgb, var(--after-ink) 85%, transparent);
    --dim: color-mix(in srgb, var(--after-ink) 45%, transparent);
  }
  .stars i:nth-child(1) {
    background:
      radial-gradient(1px 1px at 7% 12%, var(--dim), transparent),
      radial-gradient(1px 1px at 19% 31%, var(--dim), transparent),
      radial-gradient(1px 1px at 33% 8%, var(--dim), transparent),
      radial-gradient(1px 1px at 46% 22%, var(--dim), transparent),
      radial-gradient(1px 1px at 58% 5%, var(--dim), transparent),
      radial-gradient(1px 1px at 71% 27%, var(--dim), transparent),
      radial-gradient(1px 1px at 86% 10%, var(--dim), transparent),
      radial-gradient(1px 1px at 94% 36%, var(--dim), transparent);
    background-size: 100% 520px;
  }
  .stars i:nth-child(2) {
    background:
      radial-gradient(1.5px 1.5px at 12% 20%, var(--star), transparent),
      radial-gradient(1.5px 1.5px at 27% 44%, var(--dim), transparent),
      radial-gradient(1.5px 1.5px at 52% 14%, var(--star), transparent),
      radial-gradient(1.5px 1.5px at 66% 40%, var(--dim), transparent),
      radial-gradient(1.5px 1.5px at 79% 18%, var(--star), transparent),
      radial-gradient(1.5px 1.5px at 91% 52%, var(--dim), transparent);
    background-size: 100% 760px;
  }
  /* a few bright ones breathe; with reduced motion they simply stay lit */
  .stars i:nth-child(3) {
    background:
      radial-gradient(2px 2px at 23% 6%, var(--after-ink), transparent),
      radial-gradient(2px 2px at 63% 30%, var(--after-ink), transparent),
      radial-gradient(2px 2px at 88% 4%, var(--after-ink), transparent),
      radial-gradient(2px 2px at 41% 58%, var(--after-ink), transparent);
    background-size: 100% 900px;
  }
  @media (prefers-reduced-motion: no-preference) {
    .stars i:nth-child(3) {
      animation: twinkle 5s ease-in-out infinite;
    }
  }
  @keyframes twinkle {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.35;
    }
  }

  /* ── how it starts ───────────────────────────────────────────────── */
  .head {
    display: grid;
    gap: 14px;
    max-width: 42rem;
    /* below the band, where the sky is always dark */
    padding-top: calc(272px - clamp(64px, 9vw, 128px));
  }

  .steps {
    margin: clamp(36px, 5vw, 64px) 0 0;
    padding: 0;
    list-style: none;
  }
  .steps > li {
    display: grid;
    grid-template-columns: 3rem minmax(0, 1fr);
    gap: 18px 12px;
    padding-block: 26px;
    border-top: 1px solid var(--after-line);
  }
  .num {
    font: 600 2.5rem/1 var(--font-display);
    letter-spacing: -0.04em;
    color: var(--after-muted);
  }
  /* the first order is the moment the store comes alive: the only lime in the steps */
  .steps > li:last-child .num {
    color: var(--spark);
  }
  .step-copy {
    display: grid;
    gap: 8px;
    min-width: 0;
  }
  .step-copy p {
    max-width: 46ch;
    color: var(--ink-muted);
  }
  .steps > li > :nth-child(3) {
    grid-column: 2;
  }
  .address {
    color: var(--after-muted);
    font: 600 1.125rem/1.3 var(--font-display);
    letter-spacing: -0.01em;
  }
  .address b {
    font-weight: 600;
    color: var(--after-ink);
  }
  .parts {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .parts li {
    padding-top: 9px;
    border-top: 4px solid var(--success);
    border-radius: 2px;
    font-size: 0.9375rem;
    font-weight: 600;
    line-height: 1.3;
  }
  .lamp {
    display: grid;
    place-items: center;
    width: 116px;
    aspect-ratio: 1;
    border-radius: 50%;
    /* a lit kitchen window in the dark: the only warm light in the section, so Duá's forest green reads */
    background: radial-gradient(
      circle at 50% 42%,
      var(--after-ink) 0 55%,
      color-mix(in srgb, var(--after-ink) 88%, var(--after-muted)) 100%
    );
    box-shadow: 0 0 56px color-mix(in srgb, var(--after-ink) 16%, transparent);
  }
  .lamp :global(.dua) {
    width: 84%;
  }

  @media (min-width: 900px) {
    .steps > li {
      grid-template-columns: 6.5rem minmax(0, 1fr) minmax(0, 22rem);
      align-items: center;
      gap: 40px;
      padding-block: 34px;
    }
    .num {
      font-size: 4.5rem;
    }
    .steps > li > :nth-child(3) {
      grid-column: 3;
    }
    .address {
      font-size: 1.5rem;
    }
    .lamp {
      width: 132px;
    }
  }

  /* ── questions ───────────────────────────────────────────────────── */
  .faq {
    display: grid;
    gap: clamp(36px, 5vw, 56px);
    margin-top: clamp(64px, 9vw, 120px);
  }
  .group {
    display: grid;
    gap: 10px 48px;
  }
  h4 {
    font: 600 1.125rem/1.4 var(--font-display);
    color: var(--after-muted);
  }
  @media (min-width: 900px) {
    .group {
      grid-template-columns: minmax(0, 3fr) minmax(0, 8fr);
    }
    h4 {
      padding-top: 19px;
    }
  }

  details {
    border-bottom: 1px solid var(--after-line);
  }
  details:first-child {
    border-top: 1px solid var(--after-line);
  }
  summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    min-height: 64px;
    padding: 16px 4px;
    cursor: pointer;
    list-style: none;
    font: 600 1.1875rem/1.35 var(--font-display);
    letter-spacing: -0.01em;
    color: var(--after-ink);
    border-radius: 8px;
  }
  summary::-webkit-details-marker {
    display: none;
  }
  summary:hover .plus {
    background: var(--after-card);
  }
  .plus {
    position: relative;
    flex: none;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    box-shadow: 0 0 0 1.5px var(--after-line);
    transition: background var(--duration-quick) var(--ease-soft);
  }
  .plus::before,
  .plus::after {
    content: '';
    position: absolute;
    top: 50%;
    left: 50%;
    width: 12px;
    height: 2px;
    margin: -1px 0 0 -6px;
    border-radius: 2px;
    background: currentColor;
    transition: transform var(--duration-smooth) var(--ease-soft);
  }
  .plus::after {
    transform: rotate(90deg);
  }
  details[open] .plus::after {
    transform: rotate(0deg);
  }
  .answer {
    padding: 0 8px 22px 4px;
    max-width: 60ch;
    color: var(--ink-muted);
  }
  @media (min-width: 768px) {
    .answer {
      padding-right: 48px;
    }
  }
  /* smooth open where the browser can animate to auto height; elsewhere it just opens */
  @supports (interpolate-size: allow-keywords) {
    details {
      interpolate-size: allow-keywords;
    }
    details::details-content {
      height: 0;
      overflow: clip;
      transition:
        height var(--duration-smooth) var(--ease-soft),
        content-visibility var(--duration-smooth) allow-discrete;
    }
    details[open]::details-content {
      height: auto;
    }
  }

  /* ── good night ──────────────────────────────────────────────────── */
  .close {
    display: grid;
    justify-items: center;
    gap: 16px;
    margin-top: clamp(80px, 11vw, 150px);
    text-align: center;
  }
  .moon {
    width: clamp(190px, 22vw, 260px);
    box-shadow:
      0 0 0 14px color-mix(in srgb, var(--after-ink) 4%, transparent),
      0 0 110px color-mix(in srgb, var(--after-ink) 20%, transparent);
  }
  .moment {
    max-width: 15ch;
    margin-block: 24px 12px;
    font-size: clamp(2.25rem, 1.4rem + 3.6vw, 4.25rem);
    letter-spacing: -0.04em;
    color: var(--after-ink);
    text-wrap: balance;
  }
  .plans {
    max-width: 46ch;
    font-size: 15px;
    color: var(--after-ink);
  }
  .follow {
    font-size: 15px;
    color: var(--ink-muted);
  }
  .follow a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    padding-inline: 4px;
    color: var(--after-ink);
    font-weight: 600;
    text-decoration-color: color-mix(in srgb, var(--spark) 70%, transparent);
    text-decoration-thickness: 2px;
    text-underline-offset: 4px;
  }
  .follow a:hover {
    text-decoration-color: var(--spark);
  }
</style>
