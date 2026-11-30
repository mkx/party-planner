import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/db.ts';
import { SeriesService } from '../src/domain/service.ts';
import { Notifier, type PushPayload } from '../src/notify/notifier.ts';
import { buildApp, CSRF_HEADER } from '../src/server/app.ts';

function setup() {
  let now = new Date('2027-01-01T12:00:00Z');
  const clock = () => now;
  const advance = (h: number) => (now = new Date(now.getTime() + h * 3_600_000));
  const db = openDb();
  const svc = new SeriesService(db, clock);
  const { id, joinSecret } = svc.createSeries({ title: 'Fondue', capacity: 3 });
  svc.bring.addTemplateItem(id, 'Dessert');
  svc.bring.addTemplateItem(id, 'Wine', 'red or white');
  const s1 = svc.addSession(id, { startsAt: '2027-02-05T18:00:00Z', endsAt: '2027-02-05T22:00:00Z' });
  const s2 = svc.addSession(id, { startsAt: '2027-02-12T18:00:00Z', endsAt: '2027-02-12T22:00:00Z' });
  const join = (name: string) => svc.join(id, joinSecret, name).guestId;
  const items = (sid: string) => svc.bring.view(id).sessions[sid] ?? [];
  const item = (sid: string, name: string) => items(sid).find((i) => i.name === name)!;
  // Seat guests directly: rank, allocate, publish.
  const seat = (pairs: [string, string][]) => {
    for (const [g, sid] of pairs) svc.setPreferences(g, { ranking: [{ sessionId: sid }], aboveDivider: 1, desired: 1 });
    svc.runAllocation(id, 1);
    svc.publish(id);
  };
  return { db, svc, id, s1, s2, join, items, item, seat, advance, clock };
}

test('template is copied into every date; later template items reach upcoming dates', () => {
  const { svc, id, s1, s2, items, advance } = setup();
  assert.deepEqual(items(s1).map((i) => i.name), ['Dessert', 'Wine']);
  assert.equal(items(s2)[1]!.note, 'red or white');
  advance(24 * 38); // 2027-02-08: s1 is over, s2 upcoming
  svc.bring.addTemplateItem(id, 'Bread');
  assert.deepEqual(items(s1).map((i) => i.name), ['Dessert', 'Wine']);
  assert.deepEqual(items(s2).map((i) => i.name), ['Dessert', 'Wine', 'Bread']);
});

test('removing a template item keeps claimed copies', () => {
  const { svc, id, s1, s2, join, item, items, seat } = setup();
  const a = join('Anna');
  svc.setKeep(s2, true); // keep the empty date (otherwise dropped at allocation)
  seat([[a, s1]]);
  svc.bring.claim(id, item(s1, 'Wine').id, a);
  const wine = svc.bring.view(id).template.find((t) => t.name === 'Wine')!;
  svc.bring.removeTemplateItem(id, wine.id);
  assert.deepEqual(items(s1).map((i) => i.name), ['Dessert', 'Wine'], 'claimed copy stays');
  assert.deepEqual(items(s2).map((i) => i.name), ['Dessert'], 'unclaimed copy removed');
  assert.deepEqual(svc.bring.view(id).template.map((t) => t.name), ['Dessert']);
});

test('several guests per item, with notes; only guests coming to that date can claim', () => {
  const { svc, id, s1, s2, join, item, seat } = setup();
  const a = join('Anna');
  const b = join('Ben');
  const c = join('Cleo');
  seat([
    [a, s1],
    [b, s1],
    [c, s2],
  ]);
  const dessert = item(s1, 'Dessert');
  svc.bring.claim(id, dessert.id, a, 'tiramisu');
  svc.bring.claim(id, dessert.id, b);
  svc.bring.claim(id, dessert.id, a, 'panna cotta'); // update note
  assert.deepEqual(item(s1, 'Dessert').claims, [
    { guestId: a, note: 'panna cotta' },
    { guestId: b, note: '' },
  ]);
  assert.throws(() => svc.bring.claim(id, dessert.id, c), /only guests coming/);
  svc.bring.unclaim(id, dessert.id, b);
  assert.equal(item(s1, 'Dessert').claims.length, 1);
});

test('guests add their own items (claimed automatically) and may only remove them while nobody else joined', () => {
  const { svc, id, s1, join, item, seat } = setup();
  const a = join('Anna');
  const b = join('Ben');
  seat([
    [a, s1],
    [b, s1],
  ]);
  const chutney = svc.bring.addItem(id, s1, 'Homemade chutney', '', a);
  assert.deepEqual(item(s1, 'Homemade chutney').claims, [{ guestId: a, note: '' }]);
  assert.throws(() => svc.bring.removeItem(id, chutney, b), /not your item/);
  svc.bring.claim(id, chutney, b);
  assert.throws(() => svc.bring.removeItem(id, chutney, a), /others are bringing/);
  svc.bring.unclaim(id, chutney, b);
  svc.bring.removeItem(id, chutney, a);
  assert.equal(item(s1, 'Homemade chutney'), undefined);
});

test('giving up a seat releases that guest’s claims for that date', () => {
  const { svc, id, s1, join, item, seat } = setup();
  const a = join('Anna');
  seat([[a, s1]]);
  svc.bring.claim(id, item(s1, 'Wine').id, a);
  svc.leave(a, s1);
  assert.deepEqual(item(s1, 'Wine').claims, []);
});

test('no changes after the date started; items of other series are not found', () => {
  const { svc, id, s1, join, item, seat, advance } = setup();
  const a = join('Anna');
  seat([[a, s1]]);
  const other = svc.createSeries({ title: 'Other' });
  assert.throws(() => svc.bring.claim(other.id, item(s1, 'Wine').id, a), /not found/);
  advance(24 * 36); // past s1 start
  assert.throws(() => svc.bring.claim(id, item(s1, 'Wine').id, a), /over/);
  assert.throws(() => svc.bring.addItem(id, s1, 'Ice'), /over/);
});

test('day-before reminder says what the guest brings', async () => {
  const { db, svc, id, s1, join, item, seat, advance, clock } = setup();
  const a = join('Anna');
  seat([[a, s1]]);
  svc.bring.claim(id, item(s1, 'Dessert').id, a);
  svc.bring.claim(id, item(s1, 'Wine').id, a);
  const sent: PushPayload[] = [];
  const n = new Notifier(db, { clock, send: async (_s, p) => (sent.push(p), 'ok') });
  n.subscribe({ guestId: a }, { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'p'.repeat(20), auth: 'a'.repeat(10) } }, 'en');
  advance(24 * 34 + 12); // 2027-02-04 ~ 24h before
  n.queueReminders();
  await n.flush();
  const r = sent.find((p) => p.tag.startsWith('session_reminder'))!;
  assert.match(r.body, /you’re bringing: Dessert, Wine$/);
});

test('API: guest claims and adds; organizer edits and claims for a manual guest', async () => {
  const { svc, id, s1, join, item, seat } = setup();
  const a = join('Anna');
  const m = svc.addManualGuest(id, 'Grandpa').guestId;
  svc.reserve(m, s1);
  seat([[a, s1]]);
  const app = buildApp({ svc, ownerEmail: 'me@x.ch', frontend: false });
  const g = { [CSRF_HEADER]: '1', 'x-guest-token': svc.regenerateGuestLink(a) };
  const o = { [CSRF_HEADER]: '1', 'x-forwarded-user': 'me@x.ch' };
  const base = `/api/admin/series/${id}`;

  const view = (await app.inject({ url: '/api/guest/', headers: g })).json();
  assert.equal(view.bring.sessions[s1].length, 2);
  assert.equal((await app.inject({ method: 'PUT', url: `/api/guest/items/${item(s1, 'Wine').id}/claim`, headers: g, payload: { note: 'Merlot' } })).statusCode, 200);
  const added = await app.inject({ method: 'POST', url: `/api/guest/sessions/${s1}/items`, headers: g, payload: { name: 'Pickles' } });
  assert.equal(added.statusCode, 201);

  assert.equal((await app.inject({ method: 'POST', url: `${base}/sessions/${s1}/items`, headers: o, payload: { name: 'Bread' } })).statusCode, 201);
  assert.equal((await app.inject({ method: 'PUT', url: `${base}/items/${item(s1, 'Bread').id}/claims/${m}`, headers: o, payload: {} })).statusCode, 200);
  assert.equal((await app.inject({ method: 'PATCH', url: `${base}/items/${item(s1, 'Dessert').id}`, headers: o, payload: { name: 'Cake' } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'POST', url: `${base}/bring/template`, headers: o, payload: { name: 'Cheese' } })).statusCode, 201);

  const ov = (await app.inject({ url: base, headers: o })).json();
  const list = ov.bring.sessions[s1].map((i: any) => `${i.name}:${i.claims.length}`);
  assert.deepEqual(list, ['Cake:0', 'Wine:1', 'Pickles:1', 'Bread:1', 'Cheese:0']);
  assert.deepEqual(ov.bring.template.map((t: any) => t.name), ['Dessert', 'Wine', 'Cheese']);
});

test('released items reach the organizer digest; organizer changes do not', async () => {
  const { db, svc, id, s1, join, item, seat, advance, clock } = setup();
  const a = join('Anna');
  const b = join('Ben');
  seat([
    [a, s1],
    [b, s1],
  ]);
  svc.bring.claim(id, item(s1, 'Dessert').id, a);
  svc.bring.claim(id, item(s1, 'Wine').id, a);
  svc.bring.claim(id, item(s1, 'Wine').id, b);
  const sent: PushPayload[] = [];
  const n = new Notifier(db, { clock, send: async (_s, p) => (sent.push(p), 'ok') });
  n.subscribe({ owner: true }, { endpoint: 'https://fcm.googleapis.com/fcm/send/o', keys: { p256dh: 'p'.repeat(20), auth: 'a'.repeat(10) } }, 'en');
  advance(1);
  await n.flush(); // clear earlier updates
  sent.length = 0;

  // Organizer takes Ben off the wine: no update. Ben releases nothing himself.
  svc.bring.unclaim(id, item(s1, 'Wine').id, b);
  svc.bring.claim(id, item(s1, 'Wine').id, b);
  // Anna gives up her seat: releases Dessert (now open) and Wine (Ben still brings it).
  svc.leave(a, s1);
  // Ben releases the wine himself: now open.
  svc.bring.unclaim(id, item(s1, 'Wine').id, b, true);
  assert.equal(svc.outbox(id).filter((o) => o.kind === 'items_released').length, 2);

  advance(1);
  await n.flush();
  const digest = sent.find((p) => p.tag.startsWith('digest'))!;
  assert.match(digest.body, /Anna no longer brings Dessert \(now open\), Wine on Fri 5 Feb/);
  assert.match(digest.body, /Ben no longer brings Wine \(now open\) on Fri 5 Feb/);
});
