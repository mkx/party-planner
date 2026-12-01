import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allocate, type GuestInput, type SessionInput } from '../src/domain/allocation.ts';

const sessions = (n: number, capacity = 6): SessionInput[] =>
  Array.from({ length: n }, (_, i) => ({ id: `s${i + 1}`, capacity, start: `2027-01-0${i + 1}T19:00` }));

const guest = (id: string, ranking: string[], opts: Partial<GuestInput> = {}): GuestInput => ({
  id,
  desired: 1,
  ranking,
  aboveDivider: ranking.length,
  ...opts,
});

const base = { maxPerGuest: 3, minToRun: 1, seed: 42 };

test('everyone gets their first choice when there is room', () => {
  const r = allocate({ ...base, sessions: sessions(2), guests: [guest('a', ['s1']), guest('b', ['s2', 's1'])] });
  assert.deepEqual(r.seats, { s1: ['a'], s2: ['b'] });
  assert.deepEqual(r.unmet, {});
});

test('capacity is respected and overflow goes to next choice', () => {
  const guests = Array.from({ length: 8 }, (_, i) => guest(`g${i}`, ['s1', 's2']));
  const r = allocate({ ...base, sessions: sessions(2), guests });
  assert.equal(r.seats.s1!.length, 6);
  assert.equal(r.seats.s2!.length, 2);
});

test('everyone gets one session before anyone gets a second', () => {
  // 6 seats in s1 only. 'greedy' wants 1+ sessions, but 6 others want 1 each.
  const others = Array.from({ length: 5 }, (_, i) => guest(`o${i}`, ['s1']));
  const r = allocate({
    ...base,
    sessions: [...sessions(1), { id: 's2', capacity: 6, start: '2027-01-02T19:00' }],
    guests: [guest('greedy', ['s1', 's2'], { desired: 2 }), ...others, guest('late', ['s1'])],
  });
  assert.equal(r.seats.s1!.length, 6);
  assert.ok(r.seats.s1!.includes('late'), 'single-session guest beats a second seat');
  assert.ok(r.seats.s1!.includes('greedy') || r.seats.s2!.includes('greedy'));
  assert.equal(r.seats.s2!.includes('greedy'), true, 'greedy gets 2 seats overall (s1 or s2 + s2)');
});

test('above-divider beats below-divider for a contested session', () => {
  const s = sessions(2, 1);
  const r = allocate({
    ...base,
    sessions: s,
    guests: [
      guest('fan', ['s1', 's2'], { aboveDivider: 1 }), // s1 really wanted
      guest('meh', ['s2', 's1'], { aboveDivider: 1 }), // s1 only if needed
      guest('x', ['s2']), // takes s2
    ],
    seed: 1,
  });
  assert.deepEqual(r.seats.s1, ['fan']);
});

test('higher rank wins when divider status is equal', () => {
  const r = allocate({
    ...base,
    sessions: sessions(2, 1),
    guests: [guest('second', ['s2', 's1']), guest('first', ['s1', 's2']), guest('blocker', ['s2'])],
  });
  assert.deepEqual(r.seats.s1, ['first']);
});

test('max sessions per guest caps desired', () => {
  const r = allocate({ ...base, maxPerGuest: 2, sessions: sessions(3), guests: [guest('a', ['s1', 's2', 's3'], { desired: 3 })] });
  const total = Object.values(r.seats).flat().filter((g) => g === 'a').length;
  assert.equal(total, 2);
});

test('reservations are placed first and count toward the guest total', () => {
  const r = allocate({
    ...base,
    sessions: sessions(2, 2),
    guests: [guest('manual', ['s1', 's2'], { desired: 1 }), guest('a', ['s2']), guest('b', ['s2']), guest('c', ['s2'])],
    reservations: [{ guestId: 'manual', sessionId: 's2' }],
  });
  assert.ok(r.seats.s2!.includes('manual'));
  assert.deepEqual(r.dropped, ['s1'], 'empty s1 is under minimum and dropped');
  assert.equal(r.seats.s2!.length, 2);
  assert.equal(r.waitlists.s2!.length, 2);
});

test('reserved-only guest (no ranking) works', () => {
  const r = allocate({
    ...base,
    sessions: sessions(1),
    guests: [guest('manual', [], { desired: 0 })],
    reservations: [{ guestId: 'manual', sessionId: 's1' }],
  });
  assert.deepEqual(r.seats.s1, ['manual']);
  assert.deepEqual(r.unmet, {});
});

test('sessions below minimum are dropped and guests re-allocated', () => {
  const guests = [
    ...Array.from({ length: 4 }, (_, i) => guest(`a${i}`, ['s1', 's2'])),
    guest('b0', ['s2', 's1']),
  ];
  const r = allocate({ ...base, minToRun: 4, sessions: sessions(2), guests });
  assert.deepEqual(r.dropped, ['s2']);
  assert.equal(r.seats.s1!.length, 5);
  assert.ok(r.seats.s1!.includes('b0'));
  assert.equal(r.seats.s2, undefined);
});

test('organizer can keep a session that is under minimum', () => {
  const r = allocate({
    ...base,
    minToRun: 4,
    sessions: sessions(2),
    guests: [guest('a', ['s1']), guest('b', ['s2'])],
    keepSessions: ['s2'],
  });
  assert.deepEqual(r.dropped, ['s1']);
  assert.deepEqual(r.seats.s2, ['b']);
  assert.equal(r.unmet.a, 1);
});

test('dropped session with reservation is reported', () => {
  const r = allocate({
    ...base,
    minToRun: 3,
    sessions: sessions(2),
    guests: [guest('m', [], { desired: 0 }), guest('a', ['s2']), guest('b', ['s2']), guest('c', ['s2'])],
    reservations: [{ guestId: 'm', sessionId: 's1' }],
  });
  assert.deepEqual(r.dropped, ['s1']);
  assert.deepEqual(r.displacedReservations, [{ guestId: 'm', sessionId: 's1' }]);
});

test('soft wish breaks ties in favour of joining an already placed companion', () => {
  // Round 1: partner placed in s1 via reservation. Then one seat left in s1, two equal contenders.
  const r = allocate({
    ...base,
    sessions: [{ id: 's1', capacity: 2, start: '2027-01-01T19:00' }, { id: 's2', capacity: 6, start: '2027-01-02T19:00' }],
    guests: [
      guest('partner', [], { desired: 0 }),
      guest('loner', ['s1', 's2']),
      guest('wisher', ['s1', 's2'], { wishes: ['partner'] }),
    ],
    reservations: [{ guestId: 'partner', sessionId: 's1' }],
    seed: 7,
  });
  assert.deepEqual(r.seats.s1, ['partner', 'wisher']);
  assert.deepEqual(r.wishesMet.wisher, ['partner']);
});

test('waitlist order: fewer seats first, then divider, then rank', () => {
  const r = allocate({
    ...base,
    sessions: [{ id: 's1', capacity: 1, start: '2027-01-01T19:00' }, { id: 's2', capacity: 1, start: '2027-01-02T19:00' }],
    guests: [
      guest('winner', [], { desired: 0 }),
      guest('has2', ['s2', 's1'], { desired: 2 }), // gets s2, waits for s1 with 1 seat
      guest('below', ['s1'], { aboveDivider: 0 }), // 0 seats, s1 below divider
      guest('above', ['s1']), // 0 seats, s1 above divider
    ],
    reservations: [{ guestId: 'winner', sessionId: 's1' }],
  });
  assert.deepEqual(r.seats.s1, ['winner']);
  assert.deepEqual(r.waitlists.s1, ['above', 'below', 'has2']);
});

test('same seed gives the same result; different seeds may differ', () => {
  const guests = Array.from({ length: 12 }, (_, i) => guest(`g${i}`, ['s1', 's2', 's3']));
  const input = { ...base, sessions: sessions(3, 2), guests };
  assert.deepEqual(allocate(input), allocate(input));
  const results = new Set([1, 2, 3, 4, 5].map((seed) => JSON.stringify(allocate({ ...input, seed }).seats)));
  assert.ok(results.size > 1);
});

test('no guest is ever placed twice in the same session', () => {
  const guests = Array.from({ length: 20 }, (_, i) =>
    guest(`g${i}`, ['s1', 's2', 's3', 's4'].sort(() => (i % 3) - 1), { desired: 1 + (i % 3), aboveDivider: 2 }),
  );
  const r = allocate({ ...base, sessions: sessions(4), guests });
  for (const [sid, list] of Object.entries(r.seats)) {
    assert.equal(new Set(list).size, list.length, `duplicates in ${sid}`);
    assert.ok(list.length <= 6);
  }
});

test('of two dates below the minimum, the less wanted one is dropped first', () => {
  // Both s1 and s2 get one seat in round 1; s2 is wanted by two people, s1 by one.
  const r = allocate({
    ...base,
    minToRun: 2,
    sessions: sessions(2),
    guests: [guest('anna', ['s1', 's2']), guest('ben', ['s2'])],
  });
  assert.deepEqual(r.dropped, ['s1']);
  assert.deepEqual(r.seats.s2!.sort(), ['anna', 'ben']);
});

// ───────── +1 companions ─────────

test('a pair is placed together and takes two seats', () => {
  const r = allocate({
    ...base,
    sessions: sessions(1, 3),
    guests: [guest('anna', ['s1'], { companionId: 'ben' }), guest('cleo', ['s1'])],
  });
  assert.deepEqual(r.seats.s1!.sort(), ['anna', 'ben', 'cleo']);
});

test('a pair never splits unless allowed; it waits together', () => {
  const twoDates = [
    { id: 's1', capacity: 2, start: '2027-01-01T19:00' },
    { id: 's2', capacity: 2, start: '2027-01-02T19:00' },
  ];
  const r = allocate({
    ...base,
    sessions: twoDates,
    guests: [guest('solo', ['s1']), guest('anna', ['s1'], { companionId: 'ben' })],
  });
  assert.deepEqual(r.seats.s1, ['solo'], 'one seat left – pair does not fit');
  assert.deepEqual(r.waitlists.s1, ['anna']);
  assert.equal(r.unmet.anna, 1);

  const split = allocate({
    ...base,
    sessions: twoDates,
    guests: [guest('solo', ['s1']), guest('anna', ['s1'], { companionId: 'ben', aloneOk: true })],
  });
  assert.deepEqual(split.seats.s1!.sort(), ['anna', 'solo'], 'Anna comes alone');
});

test('a pair that does not fit moves on to its next date; singles fill the last seats', () => {
  const r = allocate({
    ...base,
    sessions: [
      { id: 's1', capacity: 3, start: '2027-01-01T19:00' },
      { id: 's2', capacity: 4, start: '2027-01-02T19:00' },
    ],
    guests: [
      guest('a', ['s1']),
      guest('b', ['s1']),
      guest('pair', ['s1', 's2'], { companionId: 'plus' }),
      guest('c', ['s1']),
    ],
    seed: 3,
  });
  assert.equal(r.seats.s1!.length, 3);
  assert.ok(!r.seats.s1!.includes('pair') || r.seats.s1!.includes('plus'), 'never half a pair');
  const pairWhere = r.seats.s1!.includes('pair') ? 's1' : 's2';
  assert.ok(r.seats[pairWhere]!.includes('plus'));
});
