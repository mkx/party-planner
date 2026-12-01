import type { FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const publicDir = fileURLToPath(new URL('../../public/', import.meta.url));
const require = createRequire(import.meta.url);
// The browser build of htm + Preact (not reachable via the package's exports map).
const preact = readFileSync(join(dirname(require.resolve('htm')), '../preact/standalone.module.js'), 'utf8');
// QR code generator (MIT), a plain script: served as an ES module with a default export.
const qrcode = readFileSync(require.resolve('qrcode-generator'), 'utf8') + '\nexport default qrcode;\n';

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

const IMMUTABLE = 'public, max-age=31536000, immutable';
const REVALIDATE = 'no-cache';

/** Content hash of everything the browser loads: changes with every deploy that changes the frontend. */
function assetVersion(): string {
  const h = createHash('sha256');
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else h.update(relative(publicDir, p)).update(readFileSync(p));
    }
  };
  walk(publicDir);
  h.update(preact);
  h.update(qrcode);
  return h.digest('hex').slice(0, 12);
}

export const ASSET_VERSION = assetVersion();

/**
 * Static frontend (single page app) + security headers.
 *
 * Caching: page scripts and styles live under /assets/<content hash>/…, cached forever.
 * The HTML is always revalidated and points to the current hash, so a deploy is picked up
 * on the next page load. Modules import each other by relative paths, so they always come
 * from the same version — no mix of old and new files.
 */
export async function frontend(app: FastifyInstance) {
  app.addHook('onSend', async (_req, reply) => {
    reply.header('content-security-policy', CSP);
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
  });

  // Unversioned files (icons for manifest and notifications): revalidated via ETag.
  // (In @fastify/static 11 setHeaders also runs for reply.sendFile, so only touch /static/ here.)
  await app.register(fastifyStatic, {
    root: publicDir,
    prefix: '/static/',
    index: false,
    cacheControl: false,
    setHeaders: (reply) => {
      if (reply.request.url.startsWith('/static/')) reply.header('cache-control', REVALIDATE);
    },
  });

  // Versioned files. An outdated version in the URL is still answered, but not cached.
  const cacheFor = (v: string) => (v === ASSET_VERSION ? IMMUTABLE : 'no-store');
  app.get('/assets/:v/vendor/preact.js', async (req, reply) =>
    reply
      .type('text/javascript; charset=utf-8')
      .header('cache-control', cacheFor((req.params as any).v))
      .send(preact),
  );
  app.get('/assets/:v/vendor/qrcode.js', async (req, reply) =>
    reply
      .type('text/javascript; charset=utf-8')
      .header('cache-control', cacheFor((req.params as any).v))
      .send(qrcode),
  );
  app.get('/assets/:v/*', async (req, reply) => {
    const { v, '*': file } = req.params as Record<string, string>;
    return reply.header('cache-control', cacheFor(v!)).sendFile(file!, { cacheControl: false });
  });

  // Service worker must be served from the root to control all pages.
  const sw = readFileSync(publicDir + 'sw.js', 'utf8');
  app.get('/sw.js', async (_req, reply) => reply.type('text/javascript; charset=utf-8').header('cache-control', REVALIDATE).send(sw));
  const manifest = readFileSync(publicDir + 'manifest.webmanifest', 'utf8');
  app.get('/manifest.webmanifest', async (_req, reply) =>
    reply.type('application/manifest+json; charset=utf-8').header('cache-control', REVALIDATE).send(manifest),
  );

  const index = readFileSync(publicDir + 'index.html', 'utf8').replaceAll('/static/app.css', `/assets/${ASSET_VERSION}/app.css`).replaceAll(
    '/static/js/main.js',
    `/assets/${ASSET_VERSION}/js/main.js`,
  );
  // Link previews need an absolute image URL: filled in from the request (Traefik sets X-Forwarded-*).
  const page = async (req: any, reply: any) =>
    reply
      .type('text/html; charset=utf-8')
      .header('cache-control', REVALIDATE)
      .send(index.replace('content="/static/icons/icon-512.png"', `content="${req.protocol}://${req.host}/static/icons/icon-512.png"`));
  // Owner pages (/admin*) are protected by Traefik forward-auth; the rest is public.
  for (const path of ['/', '/admin', '/admin/*', '/e/:id', '/p/:id', '/g', '/h']) app.get(path, page);
}
