import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/db.ts';
import { DomainError, SeriesService } from '../src/domain/service.ts';

function setup(opts: { capacity?: number; maxPerGuest?: number; minToRun?: number; sessions?: number } = {}) {
  let now = new Date('2027-01-01T12:00:00Z');
  const clock = { advanceHours: (h: number) => (now = new Date(now.getTime() + h * 3_600_000)) };
  const svc = new SeriesService(openDb(), () => now);
  const { id, joinSecret } = svc.createSeries({
    title: 'Tasting',
    capacity: opts.capacity ?? 2,
    maxPerGuest: opts.maxPerGuest ?? 2,
    minToRun: opts.minToRun ?? 1,
  });
  const sessions = Array.from({ length: opts.sessions ?? 2 }, (_, i) =>
    svc.addSession(id, { startsAt: `2027-02-0${i + 1}T18:00:00Z`, endsAt: `2027-02-0${i + 1}T22:00:00Z` }),
  );
  const join = (name: string) => svc.join(id, joinSecret, name).guestId;
  const rank = (g: string, ids: string[], desired = 1, aboveDivider = ids.length) =>
    svc.setPreferences(g, { ranking: ids.map((sessionId) => ({ sessionId })), aboveDivider, desired });
  const seat = (g: string, s: string) => svc.view(id).sessions.find((x) => x.id === s)!;
  return { svc, id, joinSecret, sessions, join, rank, seat, clock };
}

test('join requires the series secret; guest link identifies the guest', () => {
  const { svc, id, joinSecret } = setup();
  assert.throws(() => svc.join(id, 'wrong', 'Eve'), DomainError);
  const { guestId, secret } = svc.join(id, joinSecret, 'Ann');
  assert.equal(svc.guestByToken(secret).id, guestId);
  assert.throws(() => svc.guestByToken('nope'), DomainError);
});

test('regenerating the join link invalidates the old one', () => {
  const { svc, id, joinSecret } = setup();
  const fresh = svc.regenerateJoin(id);
  assert.throws(() => svc.join(id, joinSecret, 'Late'), DomainError);
  assert.ok(svc.join(id, fresh, 'Late').guestId);
});

test('cohost links work until revoked', () => {
  const { svc, id } = setup();
  const c = svc.addCohost(id, 'Sam');
  assert.equal(svc.cohostByToken(c.secret).series_id, id);
  svc.revokeCohost(c.id);
  assert.throws(() => svc.cohostByToken(c.secret), DomainError);
});

test('preferences are validated', () => {
  const { svc, sessions, join, rank } = setup({ maxPerGuest: 2 });
  const g = join('Ann');
  assert.throws(() => rank(g, [sessions[0]!, sessions[0]!]), /duplicate/);
  assert.throws(() => rank(g, ['bogus']), /unknown session/);
  assert.throws(() => rank(g, sessions, 3), /exceeds maximum/);
  assert.throws(() => svc.setPreferences(g, { ranking: [], aboveDivider: 1, desired: 1 }), /divider/);
});

test('full flow: preferences → allocation → review tweak → publish', () => {
  const { svc, id, sessions, join, rank } = setup({ capacity: 2 });
  const [s1, s2] = sessions as [string, string];
  const a = join('Ann');
  const b = join('Ben');
  const c = join('Cleo');
  rank(a, [s1, s2]);
  rank(b, [s1, s2]);
  rank(c, [s1, s2]);

  const result = svc.runAllocation(id, 42);
  assert.equal(svc.view(id).series.status, 'review');
  assert.equal(result.seats[s1]!.length, 2);
  assert.equal(result.seats[s2]!.length, 1);
  assert.throws(() => rank(a, [s2]), /over/); // preference round closed

  // Organizer moves the s2 guest into s1 (over capacity, organizer's call) then back.
  const lone = result.seats[s2]![0]!;
  svc.moveInProposal(id, lone, s2, s1);
  assert.equal(svc.proposal(id).result.seats[s1]!.length, 3);
  svc.moveInProposal(id, lone, s1, s2);

  svc.publish(id);
  const v = svc.view(id);
  assert.equal(v.series.status, 'open');
  assert.equal(v.sessions[0]!.confirmed.length, 2);
  assert.ok(svc.outbox(id).some((o) => o.kind === 'lineup_published'));
});

test('re-running with the same seed is reproducible; restoring a dropped session works', () => {
  const { svc, id, sessions, join, rank } = setup({ capacity: 6, minToRun: 2 });
  const [s1, s2] = sessions as [string, string];
  const a = join('Ann');
  const b = join('Ben');
  const c = join('Cleo');
  rank(a, [s1]);
  rank(b, [s1]);
  rank(c, [s2, s1]);
  const r1 = svc.runAllocation(id, 5);
  assert.deepEqual(r1.dropped, [s2]);
  assert.deepEqual(svc.runAllocation(id, 5), r1);
  svc.setKeep(s2, true);
  const r2 = svc.runAllocation(id, 5);
  assert.deepEqual(r2.dropped, []);
  assert.deepEqual(r2.seats[s2], [c]);
});

test('dropped sessions are marked on publish', () => {
  const { svc, id, sessions, join, rank } = setup({ minToRun: 1 });
  rank(join('Ann'), [sessions[0]!]);
  svc.runAllocation(id, 1);
  svc.publish(id);
  const v = svc.view(id);
  assert.equal(v.sessions.find((x) => x.id === sessions[1])!.status, 'dropped');
});

function openWithWaitlist() {
  const ctx = setup({ capacity: 1, sessions: 1 });
  const [s1] = ctx.sessions as [string];
  const a = ctx.join('Ann');
  const b = ctx.join('Ben');
  const c = ctx.join('Cleo');
  // Ann reserved; Ben and Cleo wait.
  ctx.svc.reserve(a, s1);
  ctx.svc.setPreferences(a, { ranking: [], aboveDivider: 0, desired: 0 });
  ctx.rank(b, [s1]);
  ctx.rank(c, [s1]);
  ctx.svc.runAllocation(ctx.id, 3);
  ctx.svc.publish(ctx.id);
  const wl = ctx.svc.view(ctx.id).sessions[0]!.waitlist;
  return { ...ctx, s1, a, first: wl[0]!, second: wl[1]! };
}

test('leaving frees a seat → offer to first on waitlist, accept confirms', () => {
  const { svc, id, s1, a, first } = openWithWaitlist();
  svc.leave(a, s1);
  let s = svc.view(id).sessions[0]!;
  assert.deepEqual(s.offered.map((o) => o.guestId), [first]);
  assert.equal(s.offered[0]!.expires, '2027-01-02T12:00:00.000Z'); // 24h
  assert.ok(svc.outbox(id).some((o) => o.kind === 'seat_offered' && o.guest_id === first));
  assert.equal(svc.respondOffer(first, s1, true), 'confirmed');
  s = svc.view(id).sessions[0]!;
  assert.deepEqual(s.confirmed, [first]);
});

test('declining passes the offer on and removes the decliner from the waitlist', () => {
  const { svc, id, s1, a, first, second } = openWithWaitlist();
  svc.leave(a, s1);
  svc.respondOffer(first, s1, false);
  const s = svc.view(id).sessions[0]!;
  assert.deepEqual(s.offered.map((o) => o.guestId), [second]);
  assert.deepEqual(s.waitlist, []);
});

test('expired offer moves to the back of the waitlist and the next guest gets the offer', () => {
  const { svc, id, s1, a, first, second, clock } = openWithWaitlist();
  svc.leave(a, s1);
  clock.advanceHours(25);
  assert.throws(() => svc.respondOffer(first, s1, true), /expired/);
  assert.equal(svc.expireOffers(), 1);
  const s = svc.view(id).sessions[0]!;
  assert.deepEqual(s.offered.map((o) => o.guestId), [second]);
  assert.deepEqual(s.waitlist, [first]);
  assert.ok(svc.outbox(id).some((o) => o.kind === 'offer_expired'));
});

test('offers for manual guests go to organizers until the guest claims the link', () => {
  const ctx = setup({ capacity: 1, sessions: 1 });
  const [s1] = ctx.sessions as [string];
  const a = ctx.join('Ann');
  const m = ctx.svc.addManualGuest(ctx.id, 'Grandpa').guestId;
  ctx.rank(a, [s1]);
  ctx.svc.setPreferences(m, { ranking: [{ sessionId: s1 }], aboveDivider: 1, desired: 1 }, { byOrganizer: true });
  ctx.svc.runAllocation(ctx.id, 1);
  // Make sure Ann holds the seat, Grandpa waits.
  const res = ctx.svc.proposal(ctx.id).result;
  if (res.seats[s1]![0] !== a) {
    ctx.svc.moveInProposal(ctx.id, m, s1, null);
    ctx.svc.moveInProposal(ctx.id, a, null, s1);
  }
  ctx.svc.publish(ctx.id);
  if (!ctx.svc.view(ctx.id).sessions[0]!.waitlist.includes(m)) ctx.svc.book(m, s1);
  ctx.svc.leave(a, s1);
  const ob = ctx.svc.outbox(ctx.id);
  assert.ok(ob.some((o) => o.kind === 'offer_for_manual_guest'));
  assert.ok(!ob.some((o) => o.kind === 'seat_offered'));
  assert.equal(ctx.svc.respondOffer(m, s1, true), 'confirmed'); // organizer answers on their behalf
});

test('booking a free seat in open phase; full session → waitlist; max per guest enforced', () => {
  const { svc, id, sessions, join, rank } = setup({ capacity: 1, maxPerGuest: 1, sessions: 3 });
  const [s1, s2, s3] = sessions as [string, string, string];
  const a = join('Ann');
  rank(a, [s1]);
  svc.runAllocation(id, 1);
  svc.setKeep(s2, true);
  svc.setKeep(s3, true);
  svc.runAllocation(id, 1);
  svc.publish(id);
  const late = join('Late');
  assert.equal(svc.book(late, s2), 'confirmed');
  assert.equal(svc.book(late, s3), 'waitlist', 'at max: only waitlist');
  assert.equal(svc.book(join('Zed'), s1), 'waitlist', 'full');
  assert.throws(() => svc.book(late, s2), /already/);
});

test('guest at max is skipped for offers', () => {
  const { svc, id, sessions, join, rank } = setup({ capacity: 1, maxPerGuest: 1, sessions: 2 });
  const [s1, s2] = sessions as [string, string];
  const a = join('Ann');
  const b = join('Ben');
  const c = join('Cleo');
  rank(a, [s1]);
  rank(b, [s2]);
  rank(c, [s1]);
  svc.runAllocation(id, 1);
  svc.publish(id);
  // whoever didn't get s1 is waitlisted there; b holds s2 and also waitlists s1 (at max)
  svc.book(b, s1);
  const holder = svc.view(id).sessions[0]!.confirmed[0]!;
  const waiter = holder === a ? c : a;
  svc.leave(holder, s1);
  assert.deepEqual(svc.view(id).sessions[0]!.offered.map((o) => o.guestId), [waiter]);
});

test('organizer assign can exceed capacity; cancelling a session notifies holders', () => {
  const { svc, id, sessions, join, rank } = setup({ capacity: 1, sessions: 1 });
  const [s1] = sessions as [string];
  const a = join('Ann');
  const b = join('Ben');
  rank(a, [s1]);
  svc.runAllocation(id, 1);
  svc.publish(id);
  svc.assign(b, s1);
  assert.equal(svc.view(id).sessions[0]!.confirmed.length, 2);
  svc.cancelSession(s1);
  assert.equal(svc.outbox(id).filter((o) => o.kind === 'session_cancelled').length, 2);
  assert.equal(svc.view(id).sessions.length, 0);
});

test('no booking once a session has started', () => {
  const { svc, id, sessions, join, rank, clock } = setup({ sessions: 1 });
  rank(join('Ann'), [sessions[0]!]);
  svc.runAllocation(id, 1);
  svc.publish(id);
  clock.advanceHours(24 * 40);
  assert.throws(() => svc.book(join('Late'), sessions[0]!), /started/);
});

test('removing a guest frees their seat for the waitlist', () => {
  const { svc, id, s1, a, first } = openWithWaitlist();
  svc.removeGuest(a);
  assert.deepEqual(svc.view(id).sessions[0]!.offered.map((o) => o.guestId), [first]);
});
