import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/db.ts';
import { SeriesService } from '../src/domain/service.ts';
import { buildApp, CSRF_HEADER } from '../src/server/app.ts';

const ADDRESS = 'Musterweg 1, 8000 Zürich';

function setup() {
  let now = new Date('2027-01-01T12:00:00Z');
  const svc = new SeriesService(openDb(), () => now);
  const { id, joinSecret } = svc.createSeries({ title: 'Fondue', capacity: 1, minToRun: 1 });
  svc.updateSeries(id, { locationAddress: ADDRESS, locationNotes: '3rd floor, ring Krax' });
  const x = svc.addSession(id, { startsAt: '2027-02-05T18:00:00Z', endsAt: '2027-02-05T22:00:00Z' });
  const join = (name: string) => {
    const g = svc.join(id, joinSecret, name);
    svc.setPreferences(g.guestId, { ranking: [{ sessionId: x }], aboveDivider: 1, desired: 1 });
    return g;
  };
  const app = buildApp({ svc, ownerEmail: 'me@x.ch', frontend: false });
  const asGuest = (secret: string) => app.inject({ url: '/api/guest/', headers: { 'x-guest-token': secret } });
  return { svc, app, id, joinSecret, x, join, asGuest, advance: (h: number) => (now = new Date(now.getTime() + h * 3_600_000)) };
}

test('the address is never in the join page or for guests without a confirmed seat', async () => {
  const { app, id, joinSecret, join, asGuest } = setup();
  const anna = join('Anna');
  const info = await app.inject({ method: 'POST', url: `/api/join/${id}/info`, headers: { [CSRF_HEADER]: '1' }, payload: { secret: joinSecret } });
  assert.ok(!info.body.includes('Musterweg'), 'join page');
  const r = await asGuest(anna.secret);
  assert.equal(r.json().location, null);
  assert.ok(!r.body.includes('Musterweg'), 'guest page before line-up');
});

test('confirmed seat → address and notes; waitlist / offer → nothing', async () => {
  const { svc, id, x, join, asGuest } = setup();
  const anna = join('Anna');
  const ben = join('Ben');
  svc.runAllocation(id, 1);
  svc.publish(id);
  const seated = svc.view(id).sessions[0]!.confirmed[0];
  const [inS, outS] = seated === anna.guestId ? [anna, ben] : [ben, anna];
  assert.deepEqual((await asGuest(inS.secret)).json().location, { address: ADDRESS, notes: '3rd floor, ring Krax' });
  const waiting = await asGuest(outS.secret);
  assert.equal(waiting.json().location, null);
  assert.ok(!waiting.body.includes('Musterweg'), 'waitlisted guest sees nothing, not even in the shared view');
  // Offer is not enough – accepting is.
  svc.leave(inS.guestId, x);
  assert.equal((await asGuest(outS.secret)).json().location, null, 'offered');
  svc.respondOffer(outS.guestId, x, true);
  assert.equal((await asGuest(outS.secret)).json().location.address, ADDRESS, 'after accepting');
  assert.equal((await asGuest(inS.secret)).json().location, null, 'gave up the seat → no longer');
});

test('a date fixed early reveals the address to its guests while others still choose', async () => {
  const { svc, id, x, join, asGuest } = setup();
  const anna = join('Anna');
  svc.finalize(x, { force: true });
  assert.equal(svc.view(id).series.status, 'preferences');
  assert.equal((await asGuest(anna.secret)).json().location.address, ADDRESS);
});

test('after the date is over the address is no longer shown', async () => {
  const { svc, id, x, join, asGuest, advance } = setup();
  const anna = join('Anna');
  svc.finalize(x, { force: true });
  advance(24 * 40);
  assert.equal((await asGuest(anna.secret)).json().location, null);
  void id;
});

test('changing the location notifies guests who could see it – without the address in the message', () => {
  const { svc, id, x, join } = setup();
  const anna = join('Anna');
  svc.finalize(x, { force: true });
  const ben = join('Ben'); // signs up later: no seat
  svc.book(ben.guestId, x); // full → waitlist
  svc.updateSeries(id, { locationAddress: 'Neue Gasse 2, 8001 Zürich' });
  const changed = svc.outbox(id).filter((o) => o.kind === 'location_changed');
  assert.deepEqual(changed.map((o) => o.guest_id), [anna.guestId]);
  assert.ok(!changed[0]!.payload.includes('Gasse'));
  svc.updateSeries(id, { title: 'Fondue!' }); // unrelated change: no new notice
  assert.equal(svc.outbox(id).filter((o) => o.kind === 'location_changed').length, 1);
});

test('organizers see and edit the location', async () => {
  const { app, id } = setup();
  const h = { [CSRF_HEADER]: '1', 'x-forwarded-user': 'me@x.ch' };
  assert.equal((await app.inject({ url: `/api/admin/series/${id}`, headers: h })).json().location.address, ADDRESS);
  const r = await app.inject({ method: 'PATCH', url: `/api/admin/series/${id}`, headers: h, payload: { locationAddress: 'Somewhere 3', locationNotes: '' } });
  assert.equal(r.statusCode, 200);
  assert.deepEqual((await app.inject({ url: `/api/admin/series/${id}`, headers: h })).json().location, { address: 'Somewhere 3', notes: '' });
});
