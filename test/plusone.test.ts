import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/db.ts';
import { SeriesService } from '../src/domain/service.ts';
import { buildApp, CSRF_HEADER } from '../src/server/app.ts';

function setup(capacity = 3) {
  let now = new Date('2027-01-01T12:00:00Z');
  const svc = new SeriesService(openDb(), () => now);
  const { id, joinSecret } = svc.createSeries({ title: 'Fondue', capacity, minToRun: 1 });
  const plus = svc.joinPlusSecret(id);
  const x = svc.addSession(id, { startsAt: '2027-02-05T18:00:00Z', endsAt: '2027-02-05T22:00:00Z' });
  const rank = (g: string, ids = [x]) => svc.setPreferences(g, { ranking: ids.map((sessionId) => ({ sessionId })), aboveDivider: ids.length, desired: 1 });
  const solo = (name: string) => {
    const g = svc.join(id, joinSecret, name).guestId;
    rank(g);
    return g;
  };
  // ifNeeded: the pair ranks the date below the line, so solo guests who really want it go first.
  const pair = (name: string, companion: string, ifNeeded = false) => {
    const g = svc.join(id, plus, name, 'en', companion).guestId;
    if (ifNeeded) svc.setPreferences(g, { ranking: [{ sessionId: x }], aboveDivider: 0, desired: 1 });
    else rank(g);
    return { host: g, comp: svc.companionOf(g)!.id as string };
  };
  const s = () => svc.view(id).sessions.find((v) => v.id === x)!;
  const publish = () => {
    svc.runAllocation(id, 1);
    svc.publish(id);
  };
  return { svc, id, joinSecret, plus, x, solo, pair, s, publish, rank, advance: (h: number) => (now = new Date(now.getTime() + h * 3_600_000)) };
}

test('two invitation links: only the +1 link allows bringing someone', () => {
  const { svc, id, joinSecret, plus } = setup();
  assert.throws(() => svc.join(id, joinSecret, 'Anna', 'en', 'Ben'), /does not allow a \+1/);
  const a = svc.join(id, joinSecret, 'Anna').guestId;
  assert.throws(() => svc.addCompanion(a, 'Ben'), /no \+1 allowed/);
  const c = svc.join(id, plus, 'Cleo', 'en', 'Dan').guestId;
  const v = svc.view(id).guests;
  const cleo = v.find((g) => g.id === c)!;
  assert.equal(cleo.plusOne, true);
  assert.equal(v.find((g) => g.id === cleo.companionId)!.name, 'Dan');
  assert.throws(() => svc.addCompanion(c, 'Eve'), /already has a \+1/);
  assert.throws(() => svc.addCompanion(cleo.companionId!, 'Eve'), /cannot bring/);
});

test('the pair is seated together by the allocation', () => {
  const { solo, pair, publish, s } = setup(3);
  solo('Anna');
  const { host, comp } = pair('Cleo', 'Dan');
  publish();
  assert.deepEqual(s().confirmed.length, 3);
  assert.ok(s().confirmed.includes(host) && s().confirmed.includes(comp));
});

test('a waiting pair gets an offer only when two seats are free; the guest answers for both', () => {
  const { svc, solo, pair, publish, s } = setup(2);
  const a = solo('Anna');
  const b = solo('Ben');
  const { host, comp } = pair('Cleo', 'Dan', true);
  publish();
  assert.deepEqual(s().waitlist, [host]);
  svc.leave(a, s().id);
  assert.deepEqual(s().offered, [], 'one seat is not enough for the pair');
  svc.leave(b, s().id);
  assert.deepEqual(s().offered.map((o) => o.guestId).sort(), [host, comp].sort());
  assert.throws(() => svc.respondOffer(comp, s().id, true), /answers this offer/);
  svc.respondOffer(host, s().id, true);
  assert.deepEqual(s().confirmed.sort(), [host, comp].sort());
});

test('"I’d also come alone": one free seat is offered to the guest only', () => {
  const { svc, solo, pair, publish, s, x } = setup(2);
  const a = solo('Anna');
  solo('Ben');
  const { host, comp } = pair('Cleo', 'Dan');
  svc.setAloneOk(host, true);
  svc.setPreferences(host, { ranking: [{ sessionId: x }], aboveDivider: 0, desired: 1 }); // only if needed → waits
  publish();
  assert.deepEqual(s().waitlist, [host]);
  svc.leave(a, s().id);
  assert.deepEqual(s().offered.map((o) => o.guestId), [host], 'Cleo is offered the one seat, Dan stays out');
  svc.respondOffer(host, s().id, true);
  assert.ok(s().confirmed.includes(host) && !s().confirmed.includes(comp));
});

test('leaving: the +1 leaves too, or stays if the guest says so', () => {
  const { svc, pair, publish, s } = setup(4);
  const p1 = pair('Cleo', 'Dan');
  const p2 = pair('Eve', 'Finn');
  publish();
  svc.leave(p1.host, s().id); // default: both leave
  assert.ok(!s().confirmed.includes(p1.comp));
  svc.leave(p2.host, s().id, { companion: 'stay' });
  assert.ok(s().confirmed.includes(p2.comp) && !s().confirmed.includes(p2.host));
});

test('an expired pair offer: the guest goes back to the waitlist, the +1 offer disappears', () => {
  const { svc, solo, pair, publish, s, advance } = setup(2);
  const a = solo('Anna');
  const b = solo('Ben');
  const { host, comp } = pair('Cleo', 'Dan', true);
  publish();
  svc.leave(a, s().id);
  svc.leave(b, s().id);
  advance(25);
  svc.expireOffers();
  assert.deepEqual(s().waitlist, [host]);
  assert.ok(!s().offered.some((o) => o.guestId === comp) && !s().waitlist.includes(comp));
});

test('booking a free date books the pair; removing the guest removes the +1', () => {
  const { svc, id, x, pair, s } = setup(4);
  const { host, comp } = pair('Cleo', 'Dan');
  svc.setKeep(x, true);
  svc.setPreferences(host, { ranking: [], aboveDivider: 0, desired: 1 });
  svc.runAllocation(id, 1);
  svc.publish(id);
  assert.equal(svc.book(host, x), 'confirmed');
  assert.deepEqual(s().confirmed.sort(), [host, comp].sort());
  svc.removeGuest(host);
  assert.equal(svc.view(id).guests.length, 0);
});

test('live line-up with a pair: no crash, stable when full', () => {
  const { svc, id, solo, pair } = setup(3);
  solo('Anna');
  pair('Cleo', 'Dan');
  const d = svc.liveLineup(id).dates[0]!;
  assert.equal(d.seats.length, 3);
  assert.equal(d.stable, 'full');
});

test('API: second link, +1 at sign-up, guest manages the +1, organizer allows and adds', async () => {
  const { svc, id, plus, joinSecret } = setup(4);
  const app = buildApp({ svc, ownerEmail: 'me@x.ch', frontend: false });
  const o = { [CSRF_HEADER]: '1', 'x-forwarded-user': 'me@x.ch' };
  const view = (await app.inject({ url: `/api/admin/series/${id}`, headers: o })).json();
  assert.equal(view.joinPlusSecret, plus);
  const info = await app.inject({ method: 'POST', url: `/api/join/${id}/info`, headers: { [CSRF_HEADER]: '1' }, payload: { secret: plus } });
  assert.equal(info.json().plusOne, true);

  const j = await app.inject({ method: 'POST', url: `/api/join/${id}`, headers: { [CSRF_HEADER]: '1' }, payload: { secret: plus, name: 'Cleo', companionName: 'Dan' } });
  const g = { [CSRF_HEADER]: '1', 'x-guest-token': j.json().secret };
  const me = (await app.inject({ url: '/api/guest/', headers: g })).json();
  const cleo = me.guests.find((x: any) => x.name === 'Cleo');
  assert.ok(cleo.companionId);
  assert.equal((await app.inject({ method: 'POST', url: '/api/guest/companion/link', headers: g })).statusCode, 200);
  assert.equal((await app.inject({ method: 'PATCH', url: '/api/guest/', headers: g, payload: { aloneOk: true } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/guest/companion', headers: g })).statusCode, 200);
  assert.equal((await app.inject({ method: 'PUT', url: '/api/guest/companion', headers: g, payload: { name: 'Dana' } })).statusCode, 201);

  const anna = svc.join(id, joinSecret, 'Anna').guestId;
  assert.equal((await app.inject({ method: 'PUT', url: `/api/admin/series/${id}/guests/${anna}/companion`, headers: o, payload: { name: 'Ben' } })).statusCode, 201);
  assert.equal(svc.view(id).guests.find((x) => x.id === anna)!.plusOne, true);
  const renewed = (await app.inject({ method: 'POST', url: `/api/admin/series/${id}/join-link`, headers: o, payload: { plusOne: true } })).json();
  assert.notEqual(renewed.joinSecret, plus);
  assert.equal(svc.joinSecret(id), joinSecret, 'normal link unchanged');
});
