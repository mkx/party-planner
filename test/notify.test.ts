import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/db.ts';
import { SeriesService } from '../src/domain/service.ts';
import { isPushEndpoint, Notifier, type PushPayload } from '../src/notify/notifier.ts';
import { messages } from '../src/notify/messages.ts';
import { buildApp, CSRF_HEADER } from '../src/server/app.ts';

const sub = (n: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: 'p'.repeat(20), auth: 'a'.repeat(10) } });

function setup(start = '2027-01-01T12:00:00Z') {
  let now = new Date(start);
  const clock = () => now;
  const advance = (h: number) => (now = new Date(now.getTime() + h * 3_600_000));
  const db = openDb();
  const svc = new SeriesService(db, clock);
  const sent: { endpoint: string; payload: PushPayload }[] = [];
  let reply: 'ok' | 'gone' = 'ok';
  const notifier = new Notifier(db, {
    clock,
    digestMinutes: 30,
    send: async (s, payload) => {
      sent.push({ endpoint: s.endpoint, payload });
      return reply;
    },
  });
  const { id, joinSecret } = svc.createSeries({ title: 'Fondue', capacity: 1, deadline: '2027-01-10T18:00:00Z' });
  const s1 = svc.addSession(id, { startsAt: '2027-01-20T18:00:00Z', endsAt: '2027-01-20T22:00:00Z' });
  const join = (name: string, lang = 'en') => svc.join(id, joinSecret, name, lang).guestId;
  return { db, svc, notifier, sent, id, s1, join, advance, setReply: (r: 'ok' | 'gone') => (reply = r) };
}

test('only real browser push services are accepted as endpoints', () => {
  for (const ok of [
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/abc',
    'https://wns2-par02p.notify.windows.com/w/?token=abc',
  ])
    assert.ok(isPushEndpoint(ok), ok);
  for (const bad of [
    'http://fcm.googleapis.com/x',
    'https://localhost/x',
    'https://127.0.0.1/x',
    'https://fcm.googleapis.com.evil.ch/x',
    'https://evilpush.apple.com.example/x',
    'https://fcm.googleapis.com:8443/x',
    'not a url',
  ])
    assert.ok(!isPushEndpoint(bad), bad);
});

test('all push texts exist in every language with the same placeholders', () => {
  const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  const en = messages.en as any;
  for (const [lang, d] of Object.entries(messages) as [string, any][]) {
    for (const k of Object.keys(en)) {
      if (typeof en[k] === 'string') assert.equal(ph(d[k]), ph(en[k]), `${lang} ${k}`);
      else if (k === 'lines') for (const l of Object.keys(en.lines)) assert.equal(ph(d.lines[l]), ph(en.lines[l]), `${lang} lines.${l}`);
      else {
        assert.equal(ph(d[k].title), ph(en[k].title), `${lang} ${k}.title`);
        assert.equal(ph(d[k].body), ph(en[k].body), `${lang} ${k}.body`);
      }
    }
  }
});

test('guest gets the seat offer push in their language, linking to their page', async () => {
  const { svc, notifier, sent, id, s1, join } = setup();
  const a = join('Anna', 'de');
  const b = join('Luc', 'fr');
  svc.setPreferences(a, { ranking: [{ sessionId: s1 }], aboveDivider: 1, desired: 1 });
  svc.setPreferences(b, { ranking: [{ sessionId: s1 }], aboveDivider: 1, desired: 1 });
  notifier.subscribe({ guestId: b }, sub('luc'), 'fr');
  svc.runAllocation(id, 1);
  const holder = svc.proposal(id).result.seats[s1]![0]!;
  if (holder !== a) {
    svc.moveInProposal(id, holder, s1, null);
    svc.moveInProposal(id, a, null, s1);
  }
  svc.publish(id);
  if (!svc.view(id).sessions[0]!.waitlist.includes(b)) svc.book(b, s1);
  await notifier.flush();
  sent.length = 0;

  svc.leave(a, s1);
  await notifier.flush();
  const offer = sent.find((x) => x.payload.tag.startsWith('seat_offered'));
  assert.ok(offer, 'offer push sent');
  assert.match(offer.payload.title, /Fondue : une place/);
  assert.match(offer.payload.body, /mer\. 20 janv\./); // Zurich time, French
  assert.equal(offer.payload.url, `/g?s=${id}`);
});

test('organizer updates are bundled into one digest after 30 minutes', async () => {
  const { svc, notifier, sent, id, join, advance } = setup();
  notifier.subscribe({ owner: true }, sub('owner'), 'en');
  const co = svc.addCohost(id, 'Sam');
  notifier.subscribe({ cohostId: co.id }, sub('cohost'), 'de');
  const a = join('Anna');
  join('Ben');
  const s1 = svc.view(id).sessions[0]!.id;
  svc.setPreferences(a, { ranking: [{ sessionId: s1 }], aboveDivider: 1, desired: 1 });
  svc.setPreferences(a, { ranking: [], aboveDivider: 0, desired: 1 });

  await notifier.flush();
  assert.equal(sent.length, 0, 'waits to bundle');
  advance(0.6);
  await notifier.flush();
  assert.equal(sent.length, 2);
  const owner = sent.find((x) => x.endpoint.endsWith('owner'))!;
  assert.equal(owner.payload.title, 'Fondue: 3 updates');
  assert.equal(owner.payload.body, 'Anna joined\nBen joined\nAnna updated their preferences');
  assert.equal(owner.payload.url, `/admin/s/${id}`);
  const cohost = sent.find((x) => x.endpoint.endsWith('cohost'))!;
  assert.equal(cohost.payload.title, 'Fondue: 3 Neuigkeiten');
  assert.equal(cohost.payload.url, `/h?s=${id}`);

  // Revoked co-hosts get nothing
  svc.revokeCohost(co.id);
  join('Cleo');
  advance(1);
  sent.length = 0;
  await notifier.flush();
  assert.deepEqual(sent.map((x) => x.endpoint.split('/').pop()), ['owner']);
});

test('line-up ready is sent to organizers right away; dead subscriptions are removed', async () => {
  const { svc, notifier, sent, id, s1, join, db, setReply } = setup();
  notifier.subscribe({ owner: true }, sub('owner'), 'it');
  svc.setPreferences(join('Anna'), { ranking: [{ sessionId: s1 }], aboveDivider: 1, desired: 1 });
  svc.runAllocation(id, 1);
  setReply('gone');
  await notifier.flush();
  const ready = sent.find((x) => x.payload.tag.startsWith('allocation_ready'))!;
  assert.equal(ready.payload.title, 'Fondue: suddivisione pronta da controllare');
  assert.equal((db.prepare('SELECT COUNT(*) n FROM push_subscription').get() as any).n, 0);
});

test('one device can be organizer and guest at the same time', async () => {
  const { svc, notifier, sent, id, s1, join, advance } = setup();
  const a = join('Anna');
  notifier.subscribe({ owner: true }, sub('phone'), 'en');
  notifier.subscribe({ guestId: a }, sub('phone'), 'en');
  svc.setPreferences(a, { ranking: [{ sessionId: s1 }], aboveDivider: 1, desired: 1 });
  svc.runAllocation(id, 1);
  svc.publish(id);
  advance(1);
  await notifier.flush();
  const tags = sent.map((x) => x.payload.tag.split(':')[0]).sort();
  assert.deepEqual(tags, ['allocation_ready', 'digest', 'lineup_published']);
  notifier.unsubscribe({ owner: true }, sub('phone').endpoint);
  assert.ok(notifier.isSubscribed({ guestId: a }, sub('phone').endpoint), 'guest role kept');
});

test('guests without subscription and unclaimed manual guests produce no push', async () => {
  const { svc, notifier, sent, id, s1, join, advance } = setup();
  const a = join('Anna');
  const m = svc.addManualGuest(id, 'Grandpa').guestId;
  svc.setPreferences(a, { ranking: [{ sessionId: s1 }], aboveDivider: 1, desired: 1 });
  svc.reserve(m, s1);
  svc.runAllocation(id, 1);
  svc.publish(id);
  advance(1); // past the digest window
  await notifier.flush();
  assert.equal(sent.length, 0);
  assert.equal(svc.outbox(id).filter((o) => !o.sent_at).length, 0, 'everything marked as handled');
});

test('deadline reminder 2 days before, once, only for guests without preferences', () => {
  const { svc, notifier, id, s1, join, advance } = setup();
  const a = join('Anna');
  const b = join('Ben');
  svc.setPreferences(b, { ranking: [{ sessionId: s1 }], aboveDivider: 1, desired: 1 });
  advance(24 * 6); // 2027-01-07 12:00, deadline 01-10 18:00 → too early
  assert.equal(notifier.queueReminders(), 0);
  advance(24 * 2); // 01-09 12:00 → within 48h
  assert.equal(notifier.queueReminders(), 1);
  assert.equal(notifier.queueReminders(), 0, 'only once');
  const r = svc.outbox(id).find((o) => o.kind === 'deadline_reminder')!;
  assert.equal(r.guest_id, a);
});

test('session reminder the day before; offer reminder 2h before expiry', () => {
  const { svc, notifier, id, s1, join, advance } = setup();
  const a = join('Anna');
  const b = join('Ben');
  svc.setPreferences(a, { ranking: [{ sessionId: s1 }], aboveDivider: 1, desired: 1 });
  svc.setPreferences(b, { ranking: [{ sessionId: s1 }], aboveDivider: 1, desired: 1 });
  svc.runAllocation(id, 1);
  svc.publish(id);
  const v = svc.view(id).sessions[0]!;
  const [holder, waiter] = [v.confirmed[0]!, v.waitlist[0]!];
  svc.leave(holder, s1); // offer to waiter, 24h window
  advance(21);
  assert.equal(notifier.queueReminders(), 0);
  advance(1.5); // 1.5h left
  assert.equal(notifier.queueReminders(), 1);
  assert.equal(svc.outbox(id).at(-1)!.kind, 'offer_reminder');
  svc.respondOffer(waiter, s1, true);

  advance(24 * 17 + 12); // 2027-01-19 22:30, session 01-20 18:00
  assert.equal(notifier.queueReminders(), 1);
  const r = svc.outbox(id).at(-1)!;
  assert.equal(r.kind, 'session_reminder');
  assert.equal(r.guest_id, waiter);
});

test('at the deadline the line-up proposal is created automatically', () => {
  const { svc, id, s1, join, advance } = setup();
  svc.setPreferences(join('Anna'), { ranking: [{ sessionId: s1 }], aboveDivider: 1, desired: 1 });
  assert.deepEqual(svc.autoAllocateDue(), []);
  advance(24 * 10); // past 01-10 18:00
  assert.deepEqual(svc.autoAllocateDue(), [id]);
  assert.equal(svc.view(id).series.status, 'review');
  assert.deepEqual(svc.autoAllocateDue(), []);
});

test('series finish after the last session and are deleted 90 days later', () => {
  const { svc, id, s1, join, advance } = setup();
  svc.setPreferences(join('Anna'), { ranking: [{ sessionId: s1 }], aboveDivider: 1, desired: 1 });
  svc.runAllocation(id, 1);
  svc.publish(id);
  advance(24 * 20); // after 01-20 22:00
  assert.deepEqual(svc.housekeeping(90), { finished: 1, deleted: 0 });
  assert.equal(svc.view(id).series.status, 'finished');
  advance(24 * 89);
  assert.equal(svc.housekeeping(90).deleted, 0);
  advance(24 * 2);
  assert.equal(svc.housekeeping(90).deleted, 1);
  assert.equal(svc.listSeries().length, 0);
});

test('push API: key route, subscribe validation, unsubscribe', async () => {
  const { svc, notifier, db, id, join } = setup();
  const app = buildApp({ svc, notifier, vapidPublicKey: 'PUBKEY', ownerEmail: 'me@x.ch', frontend: false });
  assert.deepEqual((await app.inject({ url: '/api/push/key' })).json(), { key: 'PUBKEY' });
  const token = svc.regenerateGuestLink(join('Anna'));
  const h = { [CSRF_HEADER]: '1', 'x-guest-token': token };
  const bad = await app.inject({ method: 'PUT', url: '/api/guest/push', headers: h, payload: { subscription: { endpoint: 'https://10.0.0.1/x', keys: sub('x').keys } } });
  assert.equal(bad.statusCode, 400);
  const ok = await app.inject({ method: 'PUT', url: '/api/guest/push', headers: h, payload: { subscription: sub('anna'), lang: 'it' } });
  assert.equal(ok.statusCode, 200);
  assert.equal((db.prepare('SELECT lang FROM push_subscription').get() as any).lang, 'it');
  const status = () => app.inject({ method: 'POST', url: '/api/guest/push/status', headers: h, payload: { endpoint: sub('anna').endpoint } }).then((r) => r.json().subscribed);
  assert.equal(await status(), true);
  await app.inject({ method: 'DELETE', url: '/api/guest/push', headers: h, payload: { endpoint: sub('anna').endpoint } });
  assert.equal(await status(), false);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM push_subscription').get() as any).n, 0);

  const noPush = buildApp({ svc, frontend: false });
  assert.equal((await noPush.inject({ url: '/api/push/key' })).statusCode, 404);
  void id;
});

test('organizer message: pushed right away in each guest’s language, stored for their page, delivery reported', async () => {
  const { svc, notifier, sent, id, s1, join } = setup();
  const anna = join('Anna', 'de');
  const ben = join('Ben', 'en');
  const grandpa = svc.addManualGuest(id, 'Grandpa').guestId;
  notifier.subscribe({ guestId: anna }, sub('anna-phone'), 'de');
  notifier.subscribe({ guestId: anna }, sub('anna-laptop'), 'de');
  const app = buildApp({ svc, notifier, vapidPublicKey: 'K', ownerEmail: 'me@x.ch', frontend: false });
  const owner = { [CSRF_HEADER]: '1', 'x-forwarded-user': 'me@x.ch' };

  const v = (await app.inject({ url: `/api/admin/series/${id}`, headers: owner })).json();
  assert.deepEqual(v.pushDevices, { [anna]: 2 });

  const r = await app.inject({
    method: 'POST',
    url: `/api/admin/series/${id}/messages`,
    headers: owner,
    payload: { text: 'Bitte bring ein Dessert mit 🍰', to: { guestIds: [anna, ben, grandpa] } },
  });
  assert.equal(r.statusCode, 201);
  assert.deepEqual(
    Object.fromEntries(r.json().recipients.map((x: any) => [x.guestId, x.devices])),
    { [anna]: 2, [ben]: 0, [grandpa]: 0 },
  );
  assert.equal(sent.length, 2);
  assert.equal(sent[0]!.payload.title, 'Fondue: Nachricht der Organisation');
  assert.equal(sent[0]!.payload.body, 'Bitte bring ein Dessert mit 🍰');
  assert.equal(sent[0]!.payload.url, `/g?s=${id}`);

  // Ben sees it on his page even without notifications
  const benToken = svc.regenerateGuestLink(ben);
  const gv = (await app.inject({ url: '/api/guest/', headers: { 'x-guest-token': benToken } })).json();
  assert.equal(gv.messages[0].body, 'Bitte bring ein Dessert mit 🍰');

  // History for organizers
  const h = (await app.inject({ url: `/api/admin/series/${id}/messages`, headers: owner })).json();
  assert.equal(h.messages[0].sender, 'owner');
  assert.deepEqual(h.messages[0].recipients.map((x: any) => [x.name, x.devices]), [['Anna', 2], ['Ben', 0], ['Grandpa', 0]]);
  void s1;
});

test('organizer message to everyone in a session; co-host as sender; guests of other series rejected', async () => {
  const { svc, notifier, id, s1, join } = setup();
  const a = join('Anna');
  const b = join('Ben');
  svc.setPreferences(a, { ranking: [{ sessionId: s1 }], aboveDivider: 1, desired: 1 });
  svc.setPreferences(b, { ranking: [{ sessionId: s1 }], aboveDivider: 1, desired: 1 });
  svc.runAllocation(id, 1);
  svc.publish(id);
  const seated = svc.view(id).sessions[0]!.confirmed;
  const app = buildApp({ svc, notifier, frontend: false });
  const co = svc.addCohost(id, 'Sam');
  const h = { [CSRF_HEADER]: '1', 'x-cohost-token': co.secret };
  const r = await app.inject({ method: 'POST', url: '/api/cohost/messages', headers: h, payload: { text: 'Bring cheese', to: { sessionId: s1 } } });
  assert.deepEqual(r.json().recipients.map((x: any) => x.guestId), seated);
  assert.equal(svc.listMessages(id)[0]!.sender, 'Sam');

  const other = svc.createSeries({ title: 'Other' });
  const stranger = svc.join(other.id, other.joinSecret, 'Stranger').guestId;
  const bad = await app.inject({ method: 'POST', url: '/api/cohost/messages', headers: h, payload: { text: 'x', to: { guestIds: [stranger] } } });
  assert.equal(bad.statusCode, 404);
  const empty = await app.inject({ method: 'POST', url: '/api/cohost/messages', headers: h, payload: { text: 'x', to: {} } });
  assert.equal(empty.statusCode, 400);
});

test('test notification goes to exactly this device and role', async () => {
  const { svc, notifier, sent, id, join } = setup();
  const a = join('Anna', 'fr');
  notifier.subscribe({ guestId: a }, sub('phone'), 'fr');
  notifier.subscribe({ owner: true }, sub('phone'), 'en');
  const app = buildApp({ svc, notifier, vapidPublicKey: 'K', ownerEmail: 'me@x.ch', frontend: false });
  const token = svc.regenerateGuestLink(a);
  const r = await app.inject({
    method: 'POST',
    url: '/api/guest/push/test',
    headers: { [CSRF_HEADER]: '1', 'x-guest-token': token },
    payload: { endpoint: sub('phone').endpoint },
  });
  assert.deepEqual(r.json(), { delivered: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.payload.body, 'Notification de test – ça marche ! 🎉');
  assert.equal(sent[0]!.payload.url, `/g?s=${id}`);
  const none = await app.inject({
    method: 'POST',
    url: '/api/guest/push/test',
    headers: { [CSRF_HEADER]: '1', 'x-guest-token': token },
    payload: { endpoint: sub('other').endpoint },
  });
  assert.equal(none.statusCode, 404);
});
