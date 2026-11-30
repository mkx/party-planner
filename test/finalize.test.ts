import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db/db.ts';
import { SeriesService } from '../src/domain/service.ts';
import { buildApp, CSRF_HEADER } from '../src/server/app.ts';

function setup(opts: { capacity?: number; minToRun?: number; maxPerGuest?: number } = {}) {
  let now = new Date('2027-01-01T12:00:00Z');
  const clock = () => now;
  const svc = new SeriesService(openDb(), clock);
  const { id, joinSecret } = svc.createSeries({ title: 'Fondue', capacity: opts.capacity ?? 2, minToRun: opts.minToRun ?? 1, maxPerGuest: opts.maxPerGuest ?? 2 });
  const [x, y, z] = ['05', '12', '19'].map((d) => svc.addSession(id, { startsAt: `2027-02-${d}T18:00:00Z`, endsAt: `2027-02-${d}T22:00:00Z` })) as [string, string, string];
  const join = (name: string, ranking: string[], desired = 1, aboveDivider = ranking.length) => {
    const g = svc.join(id, joinSecret, name).guestId;
    svc.setPreferences(g, { ranking: ranking.map((sessionId) => ({ sessionId })), aboveDivider, desired });
    return g;
  };
  const live = () => svc.liveLineup(id);
  const date = (sid: string) => live().dates.find((d) => d.sessionId === sid)!;
  const seats = (sid: string) => svc.view(id).sessions.find((s) => s.id === sid)!;
  return { svc, id, x, y, z, join, live, date, seats, advance: (h: number) => (now = new Date(now.getTime() + h * 3_600_000)) };
}

test('full date whose guests all have it as best option is stable', () => {
  const { x, y, join, date } = setup({ capacity: 2 });
  join('Anna', [x]);
  join('Ben', [x, y]);
  assert.equal(date(x).stable, 'full');
  assert.deepEqual(date(x).reasons, []);
});

test('not stable while someone seated would rather have a date that is not decided yet', () => {
  const { x, y, join, date } = setup({ capacity: 2, minToRun: 2 });
  const anna = join('Anna', [y, x]); // prefers Y, but Y has too few people so far
  join('Ben', [x]);
  assert.equal(date(y).dropped, true);
  assert.equal(date(x).stable, null);
  assert.deepEqual(date(x).reasons, [{ type: 'prefers', guestId: anna, sessionId: y }]);
});

test('not stable if the line-up depends on the draw', () => {
  const { x, join, date } = setup({ capacity: 2 });
  for (const n of ['A', 'B', 'C', 'D', 'E']) join(n, [x]);
  assert.equal(date(x).stable, null);
  assert.ok(date(x).reasons.some((r) => r.type === 'draw'));
});

test('uncontested: at minimum, not full, everyone interested placed', () => {
  const { x, join, date } = setup({ capacity: 6, minToRun: 2 });
  join('Anna', [x]);
  assert.deepEqual(date(x).reasons, [{ type: 'belowMin', interested: 1, min: 2 }]);
  join('Ben', [x]);
  assert.equal(date(x).stable, 'uncontested');
});

test('fixing a date: seats final, waitlist from the proposal, other dates stay open', () => {
  const { svc, id, x, y, join, date, live, seats } = setup({ capacity: 2 });
  const a = join('Anna', [x]);
  const b = join('Ben', [x]);
  const e = join('Eve', [x], 1, 0); // X only if needed → loses to Anna and Ben, waits
  const c = join('Cleo', [y]);
  assert.equal(date(x).stable, 'full');
  svc.finalize(x);
  assert.deepEqual(seats(x).confirmed.sort(), [a, b].sort());
  assert.equal(seats(x).final, true);
  assert.deepEqual(seats(x).waitlist, [e]);
  assert.equal(svc.view(id).series.status, 'preferences');
  assert.ok(!live().dates.some((d) => d.sessionId === x), 'fixed date leaves the live proposal');
  // Preferences for the open dates can still change
  svc.setPreferences(c, { ranking: [{ sessionId: y }], aboveDivider: 1, desired: 1 });
  const kinds = svc.outbox(id).map((o) => o.kind);
  assert.ok(kinds.includes('date_fixed') && kinds.includes('date_fixed_waitlist'));
});

test('force fixing an unstable date; reopening puts it back', () => {
  const { svc, id, x, join, date, live, seats } = setup({ capacity: 2 });
  for (const n of ['A', 'B', 'C']) join(n, [x]);
  assert.equal(date(x).stable, null);
  assert.throws(() => svc.finalize(x), /not stable/);
  svc.finalize(x, { force: true });
  assert.equal(seats(x).confirmed.length, 2);
  assert.equal(seats(x).waitlist.length, 1);
  svc.reopen(x);
  assert.equal(seats(x).final, false);
  assert.equal(seats(x).confirmed.length, 0);
  assert.ok(live().dates.some((d) => d.sessionId === x));
  assert.ok(svc.outbox(id).some((o) => o.kind === 'date_reopened'));
});

test('a seat on a fixed date counts towards the guest’s dates in the remaining allocation', () => {
  const { svc, id, x, y, join, seats } = setup({ capacity: 2, maxPerGuest: 2 });
  const a = join('Anna', [x, y], 1);
  join('Ben', [x]);
  svc.finalize(x);
  assert.ok(seats(x).confirmed.includes(a));
  const r = svc.runAllocation(id, 1); // deadline
  assert.ok(!(r.seats[y] ?? []).includes(a), 'Anna wanted one date and has it');
  svc.publish(id);
  assert.ok(seats(x).confirmed.includes(a), 'publish leaves the fixed date alone');
  assert.equal(seats(x).final, true);
});

test('waitlist offers work on a fixed date while the preference round still runs', () => {
  const { svc, x, join, seats } = setup({ capacity: 2 });
  for (const n of ['A', 'B', 'C']) join(n, [x]);
  svc.finalize(x, { force: true });
  const [holder] = seats(x).confirmed;
  const waiter = seats(x).waitlist[0]!;
  svc.leave(holder!, x);
  assert.deepEqual(seats(x).offered.map((o) => o.guestId), [waiter]);
  svc.respondOffer(waiter, x, true);
  assert.ok(seats(x).confirmed.includes(waiter));
});

test('organizers are told once per line-up that a date can be fixed', () => {
  const { svc, id, x, y, join } = setup({ capacity: 2 });
  join('Anna', [x]);
  join('Ben', [x]);
  assert.equal(svc.stableSuggestions(), 1);
  assert.equal(svc.stableSuggestions(), 0);
  join('Cleo', [y]); // other date changes, X's line-up unchanged
  assert.equal(svc.stableSuggestions(), 1, 'Y is uncontested now');
  assert.equal(svc.outbox(id).filter((o) => o.kind === 'date_stable').length, 2);
});

test('fixing from the proposal under review publishes just that date', () => {
  const { svc, id, x, y, join, seats } = setup({ capacity: 2 });
  join('Anna', [x]);
  join('Ben', [x]);
  join('Cleo', [y]);
  svc.runAllocation(id, 3);
  svc.finalize(x);
  assert.equal(seats(x).final, true);
  assert.equal(svc.view(id).series.status, 'review');
  assert.ok(!Object.keys(svc.proposal(id).result.seats).includes(x) || svc.proposal(id).result.seats[x]!.length === 2);
  svc.publish(id);
  assert.equal(seats(x).confirmed.length, 2);
  assert.equal(seats(y).confirmed.length, 1);
});

test('API: live proposal in the organizer view; finalize and reopen', async () => {
  const { svc, id, x, join } = setup({ capacity: 2 });
  join('Anna', [x]);
  join('Ben', [x]);
  const app = buildApp({ svc, ownerEmail: 'me@x.ch', frontend: false });
  const h = { [CSRF_HEADER]: '1', 'x-forwarded-user': 'me@x.ch' };
  const v = (await app.inject({ url: `/api/admin/series/${id}`, headers: h })).json();
  assert.equal(v.live.dates.find((d: any) => d.sessionId === x).stable, 'full');
  assert.equal((await app.inject({ method: 'POST', url: `/api/admin/series/${id}/sessions/${x}/finalize`, headers: h, payload: {} })).statusCode, 200);
  assert.equal((await app.inject({ method: 'POST', url: `/api/admin/series/${id}/sessions/${x}/finalize`, headers: h, payload: {} })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: `/api/admin/series/${id}/sessions/${x}/reopen`, headers: h })).statusCode, 200);
});

test('migration: a database from before fixed dates gets the new column', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pp-mig-'));
  const file = join(dir, 'old.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE series (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL DEFAULT 'fair',
    capacity INTEGER NOT NULL DEFAULT 6, min_to_run INTEGER NOT NULL DEFAULT 1, max_per_guest INTEGER NOT NULL DEFAULT 2, deadline TEXT,
    offer_hours INTEGER NOT NULL DEFAULT 24, status TEXT NOT NULL DEFAULT 'preferences', join_secret TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE session (id TEXT PRIMARY KEY, series_id TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, capacity INTEGER,
    status TEXT NOT NULL DEFAULT 'planned', keep INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    INSERT INTO series (id, title, join_secret, created_at) VALUES ('s', 'Old', 'x', '2026-01-01');
    INSERT INTO session (id, series_id, starts_at, ends_at, created_at) VALUES ('a', 's', '2027-01-01T18:00:00Z', '2027-01-01T22:00:00Z', '2026-01-01');`);
  old.close();
  const db = openDb(file);
  const svc = new SeriesService(db);
  assert.equal(svc.view('s').sessions[0]!.final, false);
});

test('join info marks fixed dates', async () => {
  const { svc, id, x, join } = setup({ capacity: 2 });
  join('Anna', [x]);
  join('Ben', [x]);
  svc.finalize(x);
  const app = buildApp({ svc, frontend: false });
  const info = await app.inject({ method: 'POST', url: `/api/join/${id}/info`, headers: { [CSRF_HEADER]: '1' }, payload: { secret: svc.joinSecret(id) } });
  assert.equal(info.json().sessions.find((s: any) => s.id === x).final, true);
});
