<script lang="ts">
  import Dua from '$lib/components/Dua.svelte';
  import Notification from '$lib/components/Notification.svelte';
  import Phone from '$lib/components/Phone.svelte';
  import Screen from '$lib/components/Screen.svelte';
  import Section from '$lib/components/Section.svelte';
  import StartPitch from '$lib/components/StartPitch.svelte';
  import { push, store } from '$lib/content';

  // The shop's counter at first light. The promise and the way in on one side; on the other, what
  // the owner sees at 6:12: the app open, Duá behind the counter and an order landing. The whole
  // scene stands on the section's bottom edge, which crops it, so it gives its height back to the
  // words on a short screen instead of pushing them around.
  const order = store.newOrder;
</script>

<Section
  id="inicio"
  tone="day"
  overlay
  flush
  sky="linear-gradient(180deg, var(--sky-0), var(--sky-1))"
  labelledby="inicio-t"
>
  <div class="hero">
    <div class="words">
      <div class="headline">
        <h1 id="inicio-t">
          <span class="sr-only">Venduá: </span>Seu delivery próprio, sem comissão por pedido.
        </h1>
        <div class="greeting" aria-hidden="true">
          <Dua pose="boas-vindas" eager size={180} />
        </div>
      </div>
      <p class="t-lede">
        O cliente abre o seu link, escolhe e paga. O pedido toca no seu celular, com entrega,
        encomenda e cozinha no mesmo app. No Bandeira, o Duá ainda vende no WhatsApp com IA.
      </p>
      <StartPitch />
    </div>

    <div class="scene">
      <span class="sun" aria-hidden="true"></span>
      <div class="front">
        <Phone time="6:12" style="--w: 100%">
          <Screen
            key="inicio"
            eager
            sizes="(max-width: 1023px) 50vw, 290px"
            alt="O app da {store.name} aberto no celular: Bom dia, {store.owner}. Loja aberta, {store.salesToday} em vendas e {store.ordersToday} pedidos hoje."
          />
        </Phone>
      </div>
      <div class="back" aria-hidden="true">
        <Phone time="6:12" style="--w: 100%">
          <Screen key="pedidos" alt="" sizes="(max-width: 1023px) 36vw, 220px" />
        </Phone>
      </div>
      <div class="keeper"><Dua pose="avatar-ola" eager size={480} /></div>
      <div
        class="push"
        role="img"
        aria-label="Notificação no celular: {push.title(
          order.number,
        )}. {order.customer}, {order.total}, {order.mode}."
      >
        <Notification fresh class="hero-note" {...order} />
      </div>
    </div>
  </div>
  <span class="counter" aria-hidden="true"></span>
</Section>

<style>
  .hero {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 20px;
  }
  .words {
    display: grid;
    align-content: center;
    justify-items: start;
    gap: clamp(14px, 1.8vw, 26px);
  }
  .headline {
    display: grid;
    grid-template-columns: minmax(0, max-content) auto;
    align-items: end;
    gap: clamp(8px, 3vw, 28px);
    max-width: 100%;
  }
  h1 {
    max-width: 13ch;
    font: 700 clamp(2rem, 0.95rem + 4.9vw, 4.5rem) / 0.98 var(--font-display);
    letter-spacing: -0.05em;
  }
  .greeting {
    width: clamp(88px, 30vw, 172px);
    flex-shrink: 0;
    margin-bottom: -4px;
  }
  .greeting :global(.dua) {
    display: block;
    width: 100%;
  }
  @media (prefers-color-scheme: dark) {
    .greeting :global(.dua) {
      filter: drop-shadow(0.8px 0 0 rgb(247 244 234 / 0.5))
        drop-shadow(-0.8px 0 0 rgb(247 244 234 / 0.5)) drop-shadow(0 0.8px 0 rgb(247 244 234 / 0.5))
        drop-shadow(0 -0.8px 0 rgb(247 244 234 / 0.5));
    }
  }
  .words :global(.t-lede) {
    max-width: 42ch;
  }
  .words :global(.pitch),
  .words :global(.pitch .start) {
    max-width: 100%;
  }

  /* ── the scene: sizes in % of its own box (cqw/cqh), so it scales and crops as one picture ── */
  .scene {
    position: relative;
    justify-self: center;
    width: min(100%, 520px);
    aspect-ratio: 1 / 0.9;
    container-type: size;
  }
  .scene > * {
    position: absolute;
  }
  .sun {
    left: 16cqw;
    bottom: -14cqw;
    width: 58cqw;
    aspect-ratio: 1;
    border-radius: 50%;
    background: var(--sun-rise);
  }
  /* on mobile, Duá greets beside the headline above the fold; behind the counter is desktop */
  .keeper {
    display: none;
    left: -5cqw;
    bottom: -6.5cqw;
    width: 38cqw;
    z-index: 3;
  }
  .keeper :global(.dua) {
    width: 100%;
  }
  .front {
    z-index: 2;
    top: 13cqh;
    right: 6cqw;
    width: 54cqw;
  }
  .back {
    z-index: 1;
    top: 25cqh;
    left: 10cqw;
    width: 40cqw;
  }
  .push {
    z-index: 4;
    top: 2cqh;
    right: 2cqw;
    width: clamp(226px, 56cqw, 288px);
  }
  .push :global(.hero-note) {
    width: 100%;
    animation-delay: 1.5s;
  }

  /* the counter's edge, wall to wall: everything above stands on it */
  .counter {
    position: absolute;
    z-index: 5;
    bottom: 0;
    left: 50%;
    width: 100vw;
    height: 14px;
    transform: translateX(-50%);
    background: var(--counter);
    box-shadow: inset 0 2px 0 rgb(255 255 255 / 0.16);
  }

  @media (min-width: 1024px) {
    .hero {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.06fr);
      gap: clamp(40px, 5vw, 72px);
    }
    .words {
      padding-bottom: 56px;
    }
    .headline {
      display: contents;
    }
    .greeting {
      display: none;
    }
    /* as tall as the first screen leaves it, with a strip of the next section showing */
    .scene {
      align-self: end;
      width: 100%;
      aspect-ratio: 1 / 1.02;
      max-height: clamp(430px, calc(100svh - var(--under-header) - 96px), 620px);
    }
    .sun {
      left: -10cqw;
      bottom: -11cqw;
      width: 48cqw;
    }
    .keeper {
      display: block;
    }
    .front {
      right: 1cqw;
      width: 45cqw;
    }
    .back {
      top: 27cqh;
      left: 33cqw;
      width: 34cqw;
    }
    .push {
      right: 0;
      width: clamp(226px, 48cqw, 288px);
    }
  }

  /* ── the one orchestrated moment: first light. The words never move (they are what loads first);
     the sun and the keeper come up from behind the counter, the phones after, the order last ── */
  @media (prefers-reduced-motion: no-preference) {
    .greeting {
      --from: 18%;
      animation: up 0.7s cubic-bezier(0.25, 1.3, 0.5, 1) 0.15s both;
    }
    .sun {
      animation: up 1.5s var(--ease-soft) both;
    }
    .front {
      --from: 9%;
      animation: up 0.9s var(--ease-soft) 0.1s both;
    }
    .back {
      --from: 18%;
      animation: up 1s var(--ease-soft) 0.2s both;
    }
    .keeper {
      animation: up 0.8s cubic-bezier(0.25, 1.3, 0.5, 1) 0.65s both;
    }
  }
  @keyframes up {
    from {
      translate: 0 var(--from, 100%);
    }
  }
</style>
