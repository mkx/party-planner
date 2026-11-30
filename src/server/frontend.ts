import type { FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const publicDir = fileURLToPath(new URL('../../public/', import.meta.url));
const require = createRequire(import.meta.url);
// The browser build of htm + Preact (not reachable via the package's exports map).
const preact = readFileSync(join(dirname(require.resolve('htm')), '../preact/standalone.module.js'), 'utf8');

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

/** Static frontend (single page app) + security headers. */
export async function frontend(app: FastifyInstance) {
  app.addHook('onSend', async (_req, reply) => {
    reply.header('content-security-policy', CSP);
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
  });

  await app.register(fastifyStatic, { root: publicDir, prefix: '/static/', index: false, maxAge: '1h' });

  app.get('/static/vendor/preact.js', async (_req, reply) =>
    reply.type('text/javascript; charset=utf-8').header('cache-control', 'public, max-age=86400').send(preact),
  );

  // Service worker must be served from the root to control all pages.
  const sw = readFileSync(publicDir + 'sw.js', 'utf8');
  app.get('/sw.js', async (_req, reply) => reply.type('text/javascript; charset=utf-8').header('cache-control', 'no-cache').send(sw));
  const manifest = readFileSync(publicDir + 'manifest.webmanifest', 'utf8');
  app.get('/manifest.webmanifest', async (_req, reply) =>
    reply.type('application/manifest+json; charset=utf-8').header('cache-control', 'public, max-age=3600').send(manifest),
  );

  const index = readFileSync(publicDir + 'index.html', 'utf8');
  const page = async (_req: unknown, reply: any) => reply.type('text/html; charset=utf-8').header('cache-control', 'no-cache').send(index);
  // Owner pages (/admin*) are protected by Traefik forward-auth; the rest is public.
  for (const path of ['/', '/admin', '/admin/*', '/e/:id', '/g', '/h']) app.get(path, page);
}
