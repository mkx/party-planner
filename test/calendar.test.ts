import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/db.ts';
import { SeriesService } from '../src/domain/service.ts';
import { buildApp, CSRF_HEADER, maskUrl } from '../src/server/app.ts';

function setup() {
  const svc = new SeriesService(openDb(), () => new Date('2027-01-01T12:00:00Z'));
  const { id, joinSecret } = svc.createSeries({ title: 'Fondue, Wein; Käse', capacity: 2, minToRun: 1 });
  svc.updateSeries(id, { locationAddress: 'Musterweg 1\n8000 Zürich', locationNotes: 'ring Krax' });
  svc.bring.addTemplateItem(id, 'Dessert');
  const [x, y, z] = ['05', '12', '19'].map((d) => svc.addSession(id, { startsAt: `2027-02-${d}T18:00:00Z`, endsAt: `2027-02-${d}T22:00:00Z` })) as [string, string, string];
  const join = (name: string, ranking: string[]) => {
    const g = svc.join(id, joinSecret, name).guestId;
    svc.setPreferences(g, { ranking: ranking.map((sessionId) => ({ sessionId })), aboveDivider: ranking.length, desired: 1 });
    return g;
  };
  const app = buildApp({ svc, ownerEmail: 'me@x.ch', frontend: false });
  const owner = { [CSRF_HEADER]: '1', 'x-forwarded-user': 'me@x.ch' };
  const feed = async (lang = 'en') => {
    const token = (await app.inject({ url: '/api/admin/calendar', headers: owner })).json().token;
    return app.inject({ url: `/cal/${token}.ics?lang=${lang}` });
  };
  return { svc, app, owner, id, x, y, z, join, feed };
}

const events = (ics: string) => ics.split('BEGIN:VEVENT').slice(1).map((e) => e.replace(/\r\n /g, ''));

test('feed only with the secret; a new secret invalidates the old one', async () => {
  const { app, owner, feed } = setup();
  assert.equal((await app.inject({ url: '/cal/nope.ics' })).statusCode, 404);
  const ok = await feed();
  assert.equal(ok.statusCode, 200);
  assert.match(String(ok.headers['content-type']), /text\/calendar/);
  const old = (await app.inject({ url: '/api/admin/calendar', headers: owner })).json().token;
  await app.inject({ method: 'POST', url: '/api/admin/calendar/regenerate', headers: owner });
  assert.equal((await app.inject({ url: `/cal/${old}.ics` })).statusCode, 404);
  assert.equal((await app.inject({ url: '/api/admin/calendar' })).statusCode, 403, 'token only for the owner');
});

test('each date with its state: tentative with interest, confirmed with guests, cancelled', async () => {
  const { svc, id, x, y, z, join, feed } = setup();
  const anna = join('Anna', [x]);
  join('Ben', [x, y]);
  svc.addCompanion(anna, 'Dan', { byOrganizer: true });
  let ev = events((await feed()).body);
  assert.equal(ev.length, 3);
  const ex = ev.find((e) => e.includes(`UID:${x}@`))!;
  assert.match(ex, /STATUS:TENTATIVE/);
  assert.match(ex, /SUMMARY:\? Fondue\\, Wein\\; Käse · 3 interested/, 'Anna +1 and Ben; text escaped');
  assert.match(ex, /Want: Anna \+1\\, Ben/);

  svc.updateSeries(id, { capacity: 3 }); // pair (2) + Ben fit: no draw
  svc.finalize(x, { force: true });
  svc.cancelSession(z);
  ev = events((await feed()).body);
  const fixed = ev.find((e) => e.includes(`UID:${x}@`))!;
  assert.match(fixed, /STATUS:CONFIRMED/);
  assert.match(fixed, /SUMMARY:Fondue\\, Wein\\; Käse · 3\/3/);
  assert.match(fixed, /Line-up fixed/);
  assert.match(fixed, /Who brings what: 0 of 1 covered – open: Dessert/);
  assert.match(fixed, /LOCATION:Musterweg 1\\, 8000 Zürich/);
  assert.match(fixed, /URL:http:\/\/localhost(:80)?\/admin\/s\//);
  const cancelled = ev.find((e) => e.includes(`UID:${z}@`))!;
  assert.match(cancelled, /STATUS:CANCELLED/);
  assert.match(cancelled, /\(cancelled\)/);
});

test('valid calendar format: CRLF, lines folded at 75 bytes; other languages', async () => {
  const { svc, x, join, feed } = setup();
  for (const n of ['Anna-Maria Musterfrau', 'Ben Beispielmann', 'Cleo Cléopâtre-Ünterwegs']) join(n, [x]);
  const r = await feed('de');
  assert.ok(r.body.startsWith('BEGIN:VCALENDAR\r\n') && r.body.endsWith('END:VCALENDAR\r\n'));
  for (const line of r.body.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
  assert.match(r.body.replace(/\r\n /g, ''), /interessiert/);
  void svc;
});

test('the secret is masked in the request log', () => {
  assert.equal(maskUrl('/cal/abcDEF123.ics?lang=de'), '/cal/***?lang=de');
  assert.equal(maskUrl('/api/guest/'), '/api/guest/');
});
