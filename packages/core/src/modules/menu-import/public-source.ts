import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isPrivateHost } from '../../platform/net-guard.ts';
import { MAX_CATALOG_PDF, isPdf } from './ai-catalog.ts';
import { isPublicHostname } from './adapters/index.ts';
import { clean } from './doc.ts';
import { ImportFailure, USER_AGENT } from './http.ts';

const HTML_CAP = 800 * 1024;

export function catalogUrl(raw: string): URL | null {
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (url.protocol === 'http:') url.protocol = 'https:';
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !isPublicHostname(url.hostname) ||
      isPrivateHost(url.hostname)
    )
      return null;
    url.hash = '';
    return url.href.length <= 500 ? url : null;
  } catch {
    return null;
  }
}

async function getPublic(url: URL, signal: AbortSignal) {
  const addresses = await new Promise<Awaited<ReturnType<typeof lookup>>[]>((resolve, reject) => {
    const abort = () => reject(new ImportFailure('TIMEOUT', 'catalog DNS timed out'));
    signal.addEventListener('abort', abort, { once: true });
    lookup(url.hostname, { all: true, verbatim: true })
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
  if (!addresses.length || addresses.some((a) => isPrivateHost(a.address)))
    throw new ImportFailure('BLOCKED', 'catalog host is not public');
  const ip = addresses.find((a) => a.family === 4) ?? addresses[0]!;
  return new Promise<{ body: Buffer; location: string | null; mime: string }>((resolve, reject) => {
    const req = request(
      {
        host: ip.address,
        servername: url.hostname,
        port: 443,
        path: url.pathname + url.search,
        agent: false,
        signal,
        headers: {
          host: url.hostname,
          'user-agent': USER_AGENT,
          accept: 'text/html, application/pdf, text/plain',
          'accept-encoding': 'identity',
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const mime = res.headers['content-type']?.split(';')[0]?.toLowerCase() ?? '';
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          resolve({ body: Buffer.alloc(0), location: res.headers.location, mime });
          req.destroy();
          return;
        }
        if (status < 200 || status >= 300) {
          reject(
            new ImportFailure(status === 404 ? 'NOT_FOUND' : 'BLOCKED', `catalog HTTP ${status}`),
          );
          req.destroy();
          return;
        }
        const limit =
          mime === 'application/pdf' || mime === 'application/octet-stream'
            ? MAX_CATALOG_PDF
            : HTML_CAP;
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('error', reject);
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > limit) {
            reject(new ImportFailure('TOO_LARGE', 'catalog response too large'));
            req.destroy();
          } else chunks.push(chunk);
        });
        res.on('end', () => resolve({ body: Buffer.concat(chunks), location: null, mime }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

export async function readPublicCatalog(raw: string): Promise<{ pdf: Buffer } | { text: string }> {
  const signal = AbortSignal.timeout(18_000);
  let url = catalogUrl(raw);
  for (let hop = 0; url && hop < 4; hop++) {
    signal.throwIfAborted();
    const page = await getPublic(url, signal);
    if (page.location) {
      url = catalogUrl(new URL(page.location, url).href);
      continue;
    }
    if (isPdf(page.body)) return { pdf: page.body };
    if (
      !['text/html', 'application/xhtml+xml', 'text/plain', 'application/json'].includes(page.mime)
    )
      throw new ImportFailure('UNREADABLE', 'catalog content type is unsupported');
    const html = page.body.toString('utf8');
    if (page.mime === 'text/plain' || page.mime === 'application/json') return { text: html };
    const structured = [
      ...html.matchAll(
        /<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi,
      ),
    ]
      .map((m) => m[1])
      .join('\n');
    return {
      text: [
        clean(
          html
            .replace(/<!--[^]*?-->/g, '')
            .replace(/<(script|style|svg|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
            .replace(/<\/(?:div|li|p|h[1-6]|tr|section|article)\s*>/gi, '\n'),
        ),
        structured,
      ].join('\n'),
    };
  }
  throw new ImportFailure('BLOCKED', 'catalog redirects are unavailable');
}
