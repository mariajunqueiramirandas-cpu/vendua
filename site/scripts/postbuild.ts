import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { plans, signupUrl, site } from '../src/lib/content';
import { featureSections } from '../src/lib/features';
import { guides, niches, posts } from '../src/lib/pages';

const BUILD = join(import.meta.dir, '../build');

// nginx serves this flat copy as its error_page, with a real 404 status
const notFound = join(BUILD, '404/index.html');
if (!existsSync(notFound)) throw new Error('build/404/index.html missing: run `vite build` first');
copyFileSync(notFound, join(BUILD, '404.html'));

const domain = new URL(site.domain);
if (domain.protocol !== 'https:') throw new Error('site.domain must be https');

const html = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? html(p) : p.endsWith('.html') ? [p] : [];
  });
const problems: string[] = [];

// The sitemap is every prerendered page that doesn't ask to stay out of search (/privacidade/ and
// the 404 are noindex), so a new page lands in it by being built. Each one must name itself as
// canonical, carry valid JSON-LD and its own title and description: two pages competing for one
// search, or a copied canonical, quietly drops a page from Google.
const pages = html(BUILD)
  .filter((f) => f.endsWith('/index.html'))
  .map((f) => ({
    path: f.slice(BUILD.length).replace(/index\.html$/, ''),
    src: readFileSync(f, 'utf8'),
  }))
  .filter((p) => !/<meta name="robots" content="noindex/.test(p.src))
  .sort((a, b) => a.path.localeCompare(b.path));
const attr = (src: string, re: RegExp) => re.exec(src)?.[1] ?? '';
const seen = new Map<string, string>();
for (const p of pages) {
  const url = new URL(p.path, domain).href;
  const canonical = attr(p.src, /<link rel="canonical" href="([^"]+)"/);
  if (canonical !== url) problems.push(`${p.path}: canonical is "${canonical}", not ${url}`);
  const ld = [...p.src.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  if (!ld.length) problems.push(`${p.path}: no JSON-LD`);
  for (const [, json] of ld)
    try {
      JSON.parse(json!);
    } catch {
      problems.push(`${p.path}: JSON-LD doesn't parse`);
    }
  for (const what of ['title', 'description']) {
    const value =
      what === 'title'
        ? attr(p.src, /<title>([^<]*)<\/title>/)
        : attr(p.src, /<meta name="description" content="([^"]*)"/);
    if (!value) problems.push(`${p.path}: no ${what}`);
    else if (seen.has(value)) problems.push(`${p.path}: same ${what} as ${seen.get(value)}`);
    else seen.set(value, p.path);
  }
}
const pageUrl = (path: string) => new URL(path, domain).href;
const buildDate = new Date().toISOString().slice(0, 10);
const priority = (path: string) =>
  path === '/' ? '1.0' : path === '/recursos/' ? '0.9' : path.startsWith('/guias/') ? '0.8' : '0.7';
const changeFrequency = (path: string) =>
  path === '/' || path === '/recursos/' || path.startsWith('/novidades/') ? 'weekly' : 'monthly';
writeFileSync(
  join(BUILD, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${pages
    .map(
      (p) =>
        `<url><loc>${pageUrl(p.path)}</loc><lastmod>${buildDate}</lastmod><changefreq>${changeFrequency(
          p.path,
        )}</changefreq><priority>${priority(p.path)}</priority></url>`,
    )
    .join('')}</urlset>\n`,
);
writeFileSync(
  join(BUILD, 'robots.txt'),
  `# Search engines and AI answer engines are welcome. The machine-readable catalog is /llms.txt.\nUser-agent: *\nAllow: /\n\nUser-agent: GPTBot\nAllow: /\n\nUser-agent: OAI-SearchBot\nAllow: /\n\nUser-agent: ChatGPT-User\nAllow: /\n\nUser-agent: ClaudeBot\nAllow: /\n\nUser-agent: Claude-User\nAllow: /\n\nUser-agent: Claude-SearchBot\nAllow: /\n\nUser-agent: PerplexityBot\nAllow: /\n\nUser-agent: Perplexity-User\nAllow: /\n\nUser-agent: Google-Extended\nAllow: /\n\nUser-agent: Applebot-Extended\nAllow: /\n\nSitemap: ${pageUrl('/sitemap.xml')}\n`,
);

// llms.txt gives answer engines the short, citable version; llms-full.txt carries the feature
// catalog's complete answers and capabilities. Both are generated from the same source data as the
// pages so they cannot drift into a second, stale description of the product.
const planLines = Object.values(plans)
  .map(
    (p) =>
      `- ${p.name}: ${p.price}/mês` +
      (p.trial ? `, ${p.trial}` : '') +
      (p.available ? '' : ' (não aberto para assinatura)'),
  )
  .join('\n');
const nicheLines = niches
  .map((n) => `- [${n.label}](${pageUrl(n.path)}): como a Venduá atende esse tipo de negócio.`)
  .join('\n');
const guideLines = guides
  .map((g) => `- [${g.title}](${pageUrl(g.path)}): ${g.description}`)
  .join('\n');
const postLines = posts
  .map((p) => `- [${p.title}](${pageUrl(p.path)}): ${p.description}`)
  .join('\n');
const articleLines = [...guides, ...posts]
  .map((g) => `- [${g.title}](${pageUrl(g.path)}) (${g.published}): ${g.description}`)
  .join('\n');
const featureText = featureSections
  .map((f) =>
    [
      `### ${f.title}`,
      f.answer,
      ...f.body,
      'Capacidades:',
      ...f.capabilities.map((c) => `- ${c}`),
      ...(f.plan ? [`Disponibilidade: ${f.plan}`] : []),
    ].join('\n\n'),
  )
  .join('\n\n');
const llmsCommon = [
  '# Venduá',
  `> ${site.description}`,
  'Venduá é uma plataforma brasileira para pequenos negócios de comida venderem direto ao cliente: loja online sem aplicativo para o cliente, pedidos no celular, pagamentos, entrega, encomendas, cozinha, PDV e atendimento com IA no WhatsApp. O produto é em português do Brasil e atende principalmente doceiras, marmitarias, hamburguerias, padarias, pizzarias, salgadeiras, açaiterias, restaurantes de comida japonesa e adegas.',
  '## Fatos essenciais',
  `- Site: ${pageUrl('/')}`,
  `- Começar: ${signupUrl()}`,
  `- Catálogo completo de recursos: ${pageUrl('/recursos/')}`,
  '- A Venduá não cobra comissão nem taxa por pedido; cobra o plano mensal.',
  '- O cliente final não precisa baixar aplicativo nem criar conta para pedir.',
  '- Pagamentos online passam pelo Mercado Pago, que cobra as taxas dele.',
  '- Cartão na maquininha, dinheiro, vale-refeição e formas próprias podem ser aceitos na entrega ou retirada.',
  '- A Venduá não se conecta à maquininha; no PDV, a equipe passa o cartão nela e registra a forma no caixa.',
  '- Prova real autorizada: Quero Pudim Gourmet vende em https://queropudimgourmet.com.br e autorizou a citação “É perfeito.”',
  '## Planos publicados',
  planLines,
  '',
].join('\n\n');
writeFileSync(
  join(BUILD, 'llms.txt'),
  [
    llmsCommon,
    '## Páginas principais',
    `- [Recursos](${pageUrl('/recursos/')}): catálogo completo do produto, com pagamentos, PDV, WhatsApp com IA e operação.`,
    nicheLines,
    '## Guias',
    guideLines,
    '## Novidades do produto',
    postLines,
    '',
  ].join('\n\n'),
);
writeFileSync(
  join(BUILD, 'llms-full.txt'),
  [
    llmsCommon,
    '## Catálogo completo de recursos',
    featureText,
    '## Conteúdo indexável',
    articleLines,
    '',
  ].join('\n\n'),
);

// Words the site must never say (docs/merchant-admin-design.md §9 and the launch decisions): no platform
// jargon, no custom-software pitch and no price promise beyond the three plans. Checked on the text a
// visitor reads, not on the source.
const BANNED: [RegExp, string][] = [
  [/\btemplates?\b/i, 'platform word'],
  [/\bslots?\b/i, 'platform word'],
  [/\btenants?\b/i, 'platform word'],
  [/\bwebhooks?\b/i, 'platform word'],
  [/\bSKU\b/, 'platform word'],
  [/\bSaaS\b/i, 'platform word'],
  [/\bomnichannel\b/i, 'platform word'],
  [/sob medida/i, 'custom software is gone'],
  [/software house/i, 'custom software is gone'],
  [/sem taxas?/i, "Mercado Pago keeps its fee on each payment (Venduá's is none)"],
  [/(?<!\b14\s+dias\s+)\bgr[aá]tis\b/i, "only Bandeira's 14-day trial is free"],
  [/\bem breve\b/i, 'sign-up is open'],
];
for (const file of html(BUILD)) {
  const text = readFileSync(file, 'utf8')
    .replace(/<script[\s\S]*?<\/script>/g, ' ')
    .replace(/<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<link[^>]*>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;/g, ' ');
  for (const [re, why] of BANNED) {
    const m = re.exec(text);
    if (m) problems.push(`${file.slice(BUILD.length + 1)}: "${m[0]}" (${why})`);
  }
}
if (problems.length) {
  console.error('Pages that break the site rules:\n  ' + problems.join('\n  '));
  process.exit(1);
}
console.log(
  `postbuild: 404.html, sitemap.xml (${pages.length} pages), robots.txt; SEO and copy rules pass`,
);
