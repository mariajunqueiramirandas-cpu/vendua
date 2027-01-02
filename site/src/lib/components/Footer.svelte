<script lang="ts">
  import { site } from '$lib/content';
  import { niches } from '$lib/pages';
  import Logo from './Logo.svelte';

  // Sits on the night sky at the bottom of every page, so it always uses the "after" tone.
  // Every inner page is linked from here: it's how readers and search engines find them. The name
  // closes the page as the sign over a shop's shutter, cut by the ground.
</script>

<footer class="foot" data-tone="after">
  <div class="wrap">
    <div class="row">
      <div class="brand">
        <a class="home" href="/" aria-label="Venduá, início"><Logo tone="after" size={24} /></a>
        <p>Loja online, pedidos no celular e vendedor com IA para quem vende comida.</p>
      </div>
      <nav aria-label="Rodapé">
        <div class="kinds">
          <p id="foot-kinds">A Venduá na sua cozinha</p>
          <ul aria-labelledby="foot-kinds">
            {#each niches as n (n.path)}
              <li><a href={n.path}>{n.label}</a></li>
            {/each}
          </ul>
        </div>
        <div>
          <p id="foot-more">Para conhecer melhor</p>
          <ul aria-labelledby="foot-more">
            <li><a href="/recursos/">Recursos</a></li>
            <li><a href="/guias/">Guias</a></li>
            <li><a href="/novidades/">Novidades</a></li>
            <li><a href="/sobre/">Sobre a Venduá</a></li>
            <li><a href="/parceiros/">Seja parceiro</a></li>
            <li><a href="/privacidade/">Privacidade</a></li>
            <li>
              <a href={site.instagram.url} rel="noopener" target="_blank"
                >Instagram {site.instagram.handle}</a
              >
            </li>
          </ul>
        </div>
      </nav>
    </div>
    <p class="sign" aria-hidden="true"><span>venduá.</span></p>
  </div>
</footer>

<style>
  .foot {
    --ink: var(--after-ink);
    overflow: clip;
    background: var(--sky-6);
    color: var(--after-muted);
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }
  .row {
    display: grid;
    gap: 32px 48px;
    padding-block: 40px 32px;
    border-top: 1px solid var(--after-line);
    font-size: 15px;
  }
  .brand {
    display: grid;
    gap: 12px;
    align-content: start;
  }
  .brand p {
    max-width: 30ch;
    line-height: 1.5;
  }
  .home {
    justify-self: start;
    text-decoration: none;
    border-radius: 8px;
  }
  nav {
    display: grid;
    gap: 28px 64px;
  }
  nav p {
    margin-bottom: 4px;
    font: 600 1rem/1.4 var(--font-display);
  }
  ul {
    display: grid;
    align-content: start;
    column-gap: 32px;
    list-style: none;
    margin: 0;
    padding: 0;
  }
  a {
    color: var(--after-ink);
    text-decoration-color: rgb(217 248 117 / 0.6);
    text-underline-offset: 4px;
  }
  ul a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
  }
  @media (min-width: 400px) {
    .kinds ul {
      grid-template-columns: repeat(2, auto);
      justify-content: start;
    }
  }
  @media (min-width: 768px) {
    .row {
      grid-template-columns: minmax(0, 1fr) auto;
      padding-block: 56px 40px;
    }
    nav {
      grid-template-columns: auto auto;
    }
  }

  .sign {
    container-type: inline-size;
    color: color-mix(in srgb, var(--after-ink) 11%, var(--sky-6));
  }
  .sign span {
    display: block;
    /* "venduá." is ~3.62em wide in Space Grotesk 700: it fills the column */
    height: 0.74em;
    font: 700 27cqi/0.86 var(--font-display);
    letter-spacing: -0.06em;
    white-space: nowrap;
  }
</style>
