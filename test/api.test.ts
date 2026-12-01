import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/db.ts';
import { SeriesService } from '../src/domain/service.ts';
import { buildApp, CSRF_HEADER } from '../src/server/app.ts';

const OWNER = 'me@example.ch';

function setup() {
  const app = buildApp({ svc: new SeriesService(openDb(), () => new Date('2027-01-01T12:00:00Z')), ownerEmail: OWNER });
  type Opts = { method?: string; url: string; body?: object; headers?: Record<string, string> };
  const call = async ({ method = 'GET', url, body, headers = {} }: Opts) => {
    const res = await app.inject({
      method: method as any,
      url,
      payload: body as any,
      headers: { ...(method !== 'GET' ? { [CSRF_HEADER]: '1' } : {}), ...headers },
    });
    return { status: res.statusCode, json: res.body ? res.json() : undefined };
  };
  const owner = (o: Opts) => call({ ...o, headers: { 'x-forwarded-user': OWNER, ...o.headers } });
  return { app, call, owner };
}

async function seriesWithSessions(owner: ReturnType<typeof setup>['owner']) {
  const { json } = await owner({ method: 'POST', url: '/api/admin/series', body: { title: 'Tasting', capacity: 1 } });
  const id = json.id as string;
  const s1 = (await owner({ method: 'POST', url: `/api/admin/series/${id}/sessions`, body: { startsAt: '2027-02-01T18:00:00Z', endsAt: '2027-02-01T22:00:00Z' } })).json.id;
  const s2 = (await owner({ method: 'POST', url: `/api/admin/series/${id}/sessions`, body: { startsAt: '2027-02-08T18:00:00Z', endsAt: '2027-02-08T22:00:00Z' } })).json.id;
  return { id, joinSecret: json.joinSecret as string, s1: s1 as string, s2: s2 as string };
}

test('owner routes require the forward-auth user', async () => {
  const { call, owner } = setup();
  assert.equal((await call({ url: '/api/admin/series' })).status, 403);
  assert.equal((await call({ url: '/api/admin/series', headers: { 'x-forwarded-user': 'other@x.ch' } })).status, 403);
  assert.equal((await owner({ url: '/api/admin/series' })).status, 200);
  assert.equal((await owner({ url: '/api/admin/series', headers: { 'x-forwarded-user': 'ME@Example.ch' } })).status, 200);
});

test('owner routes are disabled without OWNER_EMAIL', async () => {
  const app = buildApp({ svc: new SeriesService(openDb()) });
  const res = await app.inject({ url: '/api/admin/series', headers: { 'x-forwarded-user': '' } });
  assert.equal(res.statusCode, 503);
});

test('writes without the CSRF header are rejected', async () => {
  const { app } = setup();
  const res = await app.inject({ method: 'POST', url: '/api/admin/series', headers: { 'x-forwarded-user': OWNER }, payload: { title: 'x' } });
  assert.equal(res.statusCode, 403);
});

test('input is validated', async () => {
  const { owner } = setup();
  assert.equal((await owner({ method: 'POST', url: '/api/admin/series', body: {} })).status, 400);
  assert.equal((await owner({ method: 'POST', url: '/api/admin/series', body: { title: 'x', capacity: 0 } })).status, 400);
  assert.equal((await owner({ method: 'POST', url: '/api/admin/series', body: { title: 'x', extra: 1 } })).status, 400);
});

test('full guest flow over HTTP', async () => {
  const { call, owner } = setup();
  const { id, joinSecret, s1, s2 } = await seriesWithSessions(owner);

  // Join info and sign-up
  assert.equal((await call({ method: 'POST', url: `/api/join/${id}/info`, body: { secret: 'wrong' } })).status, 403);
  const info = await call({ method: 'POST', url: `/api/join/${id}/info`, body: { secret: joinSecret } });
  assert.equal(info.json.series.title, 'Tasting');
  assert.equal(info.json.sessions.length, 2);

  const ann = (await call({ method: 'POST', url: `/api/join/${id}`, body: { secret: joinSecret, name: 'Ann', lang: 'gsw' } })).json.secret;
  const ben = (await call({ method: 'POST', url: `/api/join/${id}`, body: { secret: joinSecret, name: 'Ben' } })).json.secret;
  const as = (t: string) => ({ 'x-guest-token': t });

  // Guest view
  let me = await call({ url: '/api/guest/', headers: as(ann) });
  assert.equal(me.json.me.name, 'Ann');
  assert.equal(me.json.me.lang, 'gsw');
  assert.equal((await call({ url: '/api/guest/', headers: as('nope') })).status, 403);

  // Rankings
  const rank = (t: string, ids: string[]) =>
    call({ method: 'PUT', url: '/api/guest/preferences', headers: as(t), body: { ranking: ids.map((sessionId) => ({ sessionId })), aboveDivider: ids.length, desired: 1 } });
  assert.equal((await rank(ann, [s1, s2])).status, 200);
  assert.equal((await rank(ben, [s1])).status, 200);
  me = await call({ url: '/api/guest/', headers: as(ben) });
  assert.equal(me.json.guests.find((g: any) => g.name === 'Ann').ranking.length, 2, 'rankings visible to all');

  // Allocation, review, publish
  const prop = await owner({ method: 'POST', url: `/api/admin/series/${id}/allocation`, body: { seed: 1 } });
  assert.equal(prop.status, 200);
  assert.equal((await rank(ann, [s2])).status, 409, 'preference round closed');
  assert.equal((await owner({ method: 'POST', url: `/api/admin/series/${id}/publish` })).status, 200);

  // Whoever lost s1 waits; holder leaves → offer → accept
  const view = (await owner({ url: `/api/admin/series/${id}` })).json;
  const holderId = view.sessions.find((s: any) => s.id === s1).confirmed[0];
  const tokenOf = (gid: string) => (view.guests.find((g: any) => g.id === gid).name === 'Ann' ? ann : ben);
  const holder = tokenOf(holderId);
  const other = holder === ann ? ben : ann;
  // Make sure the other guest is on the s1 waitlist (409/400 if already there is fine)
  await call({ method: 'POST', url: `/api/guest/sessions/${s1}/book`, headers: as(other) });
  assert.equal((await call({ method: 'DELETE', url: `/api/guest/sessions/${s1}`, headers: as(holder) })).status, 200);
  me = await call({ url: '/api/guest/', headers: as(other) });
  const offer = me.json.me.seats.find((x: any) => x.sessionId === s1);
  assert.equal(offer.state, 'offered');
  assert.ok(offer.expires);
  const acc = await call({ method: 'POST', url: `/api/guest/sessions/${s1}/offer`, headers: as(other), body: { accept: true } });
  assert.deepEqual(acc.json, { result: 'confirmed' });
});

test('co-host can manage only their series and not create co-hosts', async () => {
  const { call, owner } = setup();
  const a = await seriesWithSessions(owner);
  const b = await seriesWithSessions(owner);
  const co = (await owner({ method: 'POST', url: `/api/admin/series/${a.id}/cohosts`, body: { label: 'Sam' } })).json.secret;
  const as = { 'x-cohost-token': co };

  const v = await call({ url: '/api/cohost', headers: as });
  assert.equal(v.status, 200);
  assert.equal(v.json.series.id, a.id);
  assert.equal(v.json.joinSecret, a.joinSecret);

  // Session from another series is rejected
  assert.equal((await call({ method: 'POST', url: `/api/cohost/sessions/${b.s1}/cancel`, headers: as })).status, 404);
  assert.equal((await call({ method: 'POST', url: `/api/cohost/sessions/${a.s1}/cancel`, headers: as })).status, 200);

  // Manual guest added by co-host
  const m = await call({ method: 'POST', url: '/api/cohost/guests', headers: as, body: { name: 'Grandpa' } });
  assert.equal(m.status, 201);

  // No access to owner routes
  assert.equal((await call({ url: '/api/admin/series', headers: as })).status, 403);

  // Revoked
  const cohosts = (await owner({ url: `/api/admin/series/${a.id}/cohosts` })).json.cohosts;
  await owner({ method: 'DELETE', url: `/api/admin/series/${a.id}/cohosts/${cohosts[0].id}` });
  assert.equal((await call({ url: '/api/cohost', headers: as })).status, 403);
});

test('manual guest: organizer sets preferences, guest claims via link', async () => {
  const { call, owner } = setup();
  const { id, s1 } = await seriesWithSessions(owner);
  const { guestId, secret } = (await owner({ method: 'POST', url: `/api/admin/series/${id}/guests`, body: { name: 'Grandpa' } })).json;
  const p = await owner({
    method: 'PUT',
    url: `/api/admin/series/${id}/guests/${guestId}/preferences`,
    body: { ranking: [{ sessionId: s1 }], aboveDivider: 1, desired: 1 },
  });
  assert.equal(p.status, 200);
  let v = (await owner({ url: `/api/admin/series/${id}` })).json;
  assert.equal(v.guests[0].manual, true);
  await call({ url: '/api/guest/', headers: { 'x-guest-token': secret } });
  v = (await owner({ url: `/api/admin/series/${id}` })).json;
  assert.equal(v.guests[0].manual, false, 'claimed');
});

test('guest of one series cannot be managed through another', async () => {
  const { owner } = setup();
  const a = await seriesWithSessions(owner);
  const b = await seriesWithSessions(owner);
  const g = (await owner({ method: 'POST', url: `/api/admin/series/${a.id}/guests`, body: { name: 'X' } })).json.guestId;
  assert.equal((await owner({ method: 'DELETE', url: `/api/admin/series/${b.id}/guests/${g}` })).status, 404);
});

test('regenerated join link replaces the old one', async () => {
  const { call, owner } = setup();
  const { id, joinSecret } = await seriesWithSessions(owner);
  const fresh = (await owner({ method: 'POST', url: `/api/admin/series/${id}/join-link` })).json.joinSecret;
  assert.equal((await call({ method: 'POST', url: `/api/join/${id}`, body: { secret: joinSecret, name: 'A' } })).status, 403);
  assert.equal((await call({ method: 'POST', url: `/api/join/${id}`, body: { secret: fresh, name: 'A' } })).status, 201);
});

test('caching: HTML revalidated, versioned assets immutable, old versions not cached, API no-store', async () => {
  const { ASSET_VERSION } = await import('../src/server/frontend.ts');
  const app = buildApp({ svc: new SeriesService(openDb()), ownerEmail: OWNER });
  const page = await app.inject({ url: '/g' });
  assert.equal(page.headers['cache-control'], 'no-cache');
  assert.ok(page.body.includes(`/assets/${ASSET_VERSION}/js/main.js`));
  assert.ok(page.body.includes(`/assets/${ASSET_VERSION}/app.css`));

  const main = await app.inject({ url: `/assets/${ASSET_VERSION}/js/main.js` });
  assert.equal(main.statusCode, 200);
  assert.equal(main.headers['cache-control'], 'public, max-age=31536000, immutable');
  const i18n = await app.inject({ url: `/assets/${ASSET_VERSION}/i18n/en.js` });
  assert.equal(i18n.statusCode, 200);
  const preact = await app.inject({ url: `/assets/${ASSET_VERSION}/vendor/preact.js` });
  assert.equal(preact.statusCode, 200);
  assert.match(String(preact.headers['content-type']), /javascript/);

  const old = await app.inject({ url: '/assets/000000000000/js/main.js' });
  assert.equal(old.headers['cache-control'], 'no-store');
  assert.equal((await app.inject({ url: `/assets/${ASSET_VERSION}/../../package.json` })).statusCode, 404);
  assert.equal((await app.inject({ url: '/static/icons/icon-192.png' })).headers['cache-control'], 'no-cache');
  assert.equal((await app.inject({ url: '/api/admin/series', headers: { 'x-forwarded-user': OWNER } })).headers['cache-control'], 'no-store');
});

test('static files: no way out of the public folder (encoded or not)', async () => {
  const { ASSET_VERSION } = await import('../src/server/frontend.ts');
  const app = buildApp({ svc: new SeriesService(openDb()), ownerEmail: OWNER });
  const v = ASSET_VERSION;
  for (const url of [
    '/static/../package.json',
    '/static/..%2fpackage.json',
    '/static/%2e%2e/package.json',
    '/static/%2e%2e%2fsrc%2fserver%2fapp.ts',
    '/static/..%5cpackage.json',
    `/assets/${v}/../../package.json`,
    `/assets/${v}/%2e%2e/%2e%2e/package.json`,
    `/assets/${v}/..%2f..%2fpackage.json`,
    `/assets/${v}/%2e%2e%2f%2e%2e%2fsrc%2fdb%2fschema.sql`,
  ]) {
    const res = await app.inject({ url });
    assert.ok(res.statusCode >= 400, `${url} → ${res.statusCode}`);
    assert.ok(!res.body.includes('"name": "party-planner"') && !res.body.includes('CREATE TABLE'), `${url} leaked a file`);
  }
  // Normal files still work
  assert.equal((await app.inject({ url: '/static/icons/icon.svg' })).statusCode, 200);
  assert.equal((await app.inject({ url: `/assets/${v}/js/main.js` })).statusCode, 200);
});

test('static files over real HTTP: raw traversal paths are refused with 4xx, never 500', async () => {
  const http = await import('node:http');
  const app = buildApp({ svc: new SeriesService(openDb()), ownerEmail: OWNER });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const port = (app.server.address() as any).port;
  const get = (path: string) =>
    new Promise<{ status: number; body: string }>((resolve) => {
      // raw path, no client-side normalisation
      http.get({ host: '127.0.0.1', port, path }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode!, body }));
      });
    });
  try {
    for (const path of ['/static/%2e%2e/package.json', '/static/%2e%2e%2fpackage.json', '/static/..%5cpackage.json', '/static/%2e%2e/src/db/schema.sql']) {
      const r = await get(path);
      assert.ok(r.status >= 400 && r.status < 500, `${path} → ${r.status}`);
      assert.ok(!r.body.includes('party-planner') && !r.body.includes('CREATE TABLE'), `${path} leaked`);
    }
    const big = await app.inject({ method: 'POST', url: '/api/join/x', headers: { 'x-party-planner': '1', 'content-type': 'application/json' }, payload: '{"a":"' + 'x'.repeat(70 * 1024) + '"}' });
    assert.equal(big.statusCode, 413, 'too large body is a client error');
  } finally {
    await app.close();
  }
});
