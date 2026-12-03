import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/db.ts';
import { SeriesService } from '../src/domain/service.ts';
import { buildApp, CSRF_HEADER } from '../src/server/app.ts';

const OWNER = 'me@example.ch';

function setup() {
  const svc = new SeriesService(openDb(), () => new Date('2027-01-01T12:00:00Z'));
  const app = buildApp({ svc, ownerEmail: OWNER });
  const { id, joinSecret } = svc.createSeries({ title: 'Fondue', capacity: 4 });
  const day = (d: number) => svc.addSession(id, { startsAt: `2027-02-0${d}T18:00:00Z`, endsAt: `2027-02-0${d}T22:00:00Z` });
  const [a, b, c] = [day(1), day(2), day(3)];
  const rank = (g: string, ids: string[], above = ids.length) =>
    svc.setPreferences(g, { ranking: ids.map((sessionId) => ({ sessionId })), aboveDivider: above, desired: 1 });
  const req = async (method: string, url: string, headers: Record<string, string>, payload?: object) => {
    const res = await app.inject({ method: method as any, url, payload: payload as any, headers: { ...(method !== 'GET' ? { [CSRF_HEADER]: '1' } : {}), ...headers } });
    return { status: res.statusCode, json: res.body ? res.json() : undefined };
  };
  const owner = (method: string, path: string, payload?: object) =>
    req(method, `/api/admin/series/${id}${path}`, { 'x-forwarded-user': OWNER }, payload);
  const asGuest = (secret: string, method = 'GET', path = '', payload?: object) =>
    req(method, `/api/guest${path}`, { 'x-guest-token': secret }, payload);
  return { svc, app, id, joinSecret, a, b, c, rank, req, owner, asGuest };
}

test('a date-limited link shows only its dates and only guests of those dates', async () => {
  const { svc, id, joinSecret, a, b, c, rank, req, asGuest } = setup();
  const anna = svc.join(id, joinSecret, 'Anna');
  rank(anna.guestId, [a, b]);
  const ben = svc.join(id, joinSecret, 'Ben');
  rank(ben.guestId, [c]);
  svc.setPreferences(anna.guestId, { ranking: [{ sessionId: a }, { sessionId: b }], aboveDivider: 2, desired: 1, wishes: [ben.guestId] });

  const link = svc.createLink(id, { label: 'Team', plusOne: false, sessionIds: [b] });
  const info = (await req('POST', `/api/join/${id}/info`, {}, { secret: link.secret })).json;
  assert.deepEqual(info.sessions.map((s: any) => s.id), [b]);
  assert.equal(info.guestCount, 1); // Anna (interested in b); Ben only wants c

  const res = await req('POST', `/api/join/${id}`, {}, { secret: link.secret, name: 'Cleo' });
  assert.equal(res.status, 201);
  const view = (await asGuest(res.json.secret)).json;
  assert.deepEqual(view.sessions.map((s: any) => s.id), [b]);
  assert.deepEqual(view.guests.map((g: any) => g.name).sort(), ['Anna', 'Cleo']);
  const annaSeen = view.guests.find((g: any) => g.name === 'Anna');
  assert.deepEqual(annaSeen.ranking.map((r: any) => r.sessionId), [b]);
  assert.deepEqual(annaSeen.wishes, []); // Ben is not visible
  assert.ok(!JSON.stringify(view).includes(a) && !JSON.stringify(view).includes(c));
  assert.ok(!('linkId' in annaSeen));

  // The standard link and guests who joined through it still see everything.
  const annaView = (await asGuest(anna.secret)).json;
  assert.equal(annaView.sessions.length, 3);
  assert.equal(annaView.guests.length, 3);

  // Preferences and booking are limited to the link's dates.
  assert.equal((await asGuest(res.json.secret, 'PUT', '/preferences', { ranking: [{ sessionId: a }], aboveDivider: 1, desired: 1 })).status, 400);
  assert.equal((await asGuest(res.json.secret, 'PUT', '/preferences', { ranking: [{ sessionId: b }], aboveDivider: 1, desired: 1 })).status, 200);
  svc.runAllocation(id, 1);
  svc.publish(id);
  assert.equal((await asGuest(res.json.secret, 'POST', `/sessions/${c}/book`)).status, 404);
});

test('dates for a link: tick them when adding a date; organizer sees the links', async () => {
  const { svc, id, owner } = setup();
  const l = (await owner('POST', '/links', { label: 'Neighbours', plusOne: true, sessionIds: [] })).json;
  const all = (await owner('POST', '/links', { label: 'Family', plusOne: false, sessionIds: null })).json;
  const d = (await owner('POST', '/sessions', { startsAt: '2027-03-01T18:00:00Z', endsAt: '2027-03-01T22:00:00Z', linkIds: [l.id] })).json.id;
  const m = (await owner('GET', '')).json;
  const neighbours = m.links.find((x: any) => x.id === l.id);
  assert.deepEqual(neighbours.sessionIds, [d]);
  assert.equal(neighbours.plusOne, true);
  assert.equal(neighbours.secret, l.secret);
  assert.equal(m.links.find((x: any) => x.id === all.id).sessionIds, null);
  // A link of another event can't be used.
  const other = svc.createSeries({ title: 'Other' });
  const foreign = svc.createLink(other.id, { label: 'x', plusOne: false, sessionIds: null });
  assert.equal((await owner('POST', '/sessions', { startsAt: '2027-03-02T18:00:00Z', endsAt: '2027-03-02T22:00:00Z', linkIds: [foreign.id] })).status, 404);
  assert.equal((await owner('PATCH', `/links/${foreign.id}`, { label: 'y' })).status, 404);
});

test('a +1 inherits the link; +1 only where the link allows it', () => {
  const { svc, id, a, b } = setup();
  const no = svc.createLink(id, { label: 'No plus', plusOne: false, sessionIds: [a] });
  assert.throws(() => svc.join(id, no.secret, 'Anna', 'en', 'Ben'), /does not allow a \+1/);
  const yes = svc.createLink(id, { label: 'Plus', plusOne: true, sessionIds: [b] });
  const cleo = svc.join(id, yes.secret, 'Cleo', 'en', 'Dan').guestId;
  const dan = svc.companionOf(cleo)!.id;
  assert.deepEqual([...svc.visibleSessions(dan)!], [b]);
});

test('taking a date away removes preferences for it but keeps seats', () => {
  const { svc, id, a, b, c, rank } = setup();
  const link = svc.createLink(id, { label: 'Team', plusOne: false, sessionIds: [a, b, c] });
  const g = svc.join(id, link.secret, 'Anna').guestId;
  rank(g, [a, b, c], 2);
  svc.reserve(g, c);
  svc.updateLink(id, link.id, { sessionIds: [b] });
  const anna = svc.view(id).guests.find((x) => x.id === g)!;
  // a removed; c stays because of the reservation; divider moved with it (b above, c below).
  assert.deepEqual(anna.ranking.map((r) => [r.sessionId, r.ifNeeded]), [[b, false], [c, true]]);
  assert.deepEqual([...svc.visibleSessions(g)!].sort(), [b, c].sort());
});

test('revoking a link stops new sign-ups; joined guests keep their dates', async () => {
  const { svc, id, a, owner } = setup();
  const link = svc.createLink(id, { label: 'Team', plusOne: false, sessionIds: [a] });
  const g = svc.join(id, link.secret, 'Anna').guestId;
  assert.equal((await owner('POST', `/links/${link.id}/revoke`)).status, 200);
  assert.throws(() => svc.join(id, link.secret, 'Ben'), /forbidden/);
  assert.deepEqual([...svc.visibleSessions(g)!], [a]);
  const fresh = (await owner('POST', `/links/${link.id}/regenerate`)).json.secret;
  assert.notEqual(fresh, link.secret);
});

test('guests cannot tell limited and unlimited guests apart', async () => {
  const { svc, id, joinSecret, a, b, c, rank, req, asGuest } = setup();
  svc.updateSeries(id, { maxPerGuest: 3 });
  const link = svc.createLink(id, { label: 'Secret group', plusOne: true, sessionIds: [b] });
  const open = svc.join(id, joinSecret, 'Anna');
  rank(open.guestId, [a, b, c]);
  const limited = svc.join(id, link.secret, 'Cleo', 'en', 'Dan');
  rank(limited.guestId, [b]);

  const keys = (o: any): string => JSON.stringify(Object.keys(o).sort());
  const views = [(await asGuest(open.secret)).json, (await asGuest(limited.secret)).json];
  const infos = [
    (await req('POST', `/api/join/${id}/info`, {}, { secret: joinSecret })).json,
    (await req('POST', `/api/join/${id}/info`, {}, { secret: link.secret })).json,
  ];
  for (const v of [...views, ...infos]) {
    const text = JSON.stringify(v);
    assert.ok(!/link|limited|Secret group/i.test(text), text.match(/.{40}(link|limited|Secret group).{40}/i)?.[0]);
  }
  // Same shape for both: top level, series, me and every guest.
  assert.equal(keys(views[0]), keys(views[1]));
  assert.equal(keys(views[0].series), keys(views[1].series));
  assert.equal(keys(views[0].me), keys(views[1].me));
  const guestKeys = new Set([...views[0].guests, ...views[1].guests].map(keys));
  assert.equal(guestKeys.size, 1);
  assert.equal(keys(infos[0]), keys(infos[1]));
  // "Up to n dates" never exceeds the dates someone sees.
  assert.equal(views[0].series.maxPerGuest, 3);
  assert.equal(views[1].series.maxPerGuest, 1);
  assert.equal(infos[1].series.maxPerGuest, 1);
  // Anna sees Cleo like any other guest.
  const cleo = views[0].guests.find((g: any) => g.name === 'Cleo');
  const anna = views[0].guests.find((g: any) => g.name === 'Anna');
  assert.equal(keys(cleo), keys(anna));
});
