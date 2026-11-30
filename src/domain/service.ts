import { type DB, tx } from '../db/db.ts';
import { allocate, type AllocationResult } from './allocation.ts';
import { offerExpiry } from './offers.ts';
import { hashSecret, newId, newSecret, safeEqual } from './secrets.ts';

import { DomainError } from './errors.ts';
import { BringService, copyTemplateInto, dropClaims } from './bring.ts';
export { DomainError };

type Row = Record<string, any>;

export interface SeriesSettings {
  title: string;
  description?: string;
  capacity?: number;
  minToRun?: number;
  maxPerGuest?: number;
  deadline?: string | null;
  offerHours?: number;
}

export interface Preferences {
  /** Ordered session ids, optionally with a comment each. */
  ranking: { sessionId: string; comment?: string }[];
  aboveDivider: number;
  desired: number;
  wishes?: string[];
}

export class SeriesService {
  private db: DB;
  private clock: () => Date;
  /** Who brings what (same database and clock). */
  readonly bring: BringService;
  constructor(db: DB, clock: () => Date = () => new Date()) {
    this.db = db;
    this.clock = clock;
    this.bring = new BringService(db, clock);
  }

  private now = () => this.clock().toISOString();
  private one = (sql: string, ...p: any[]) => this.db.prepare(sql).get(...p) as Row | undefined;
  private all = (sql: string, ...p: any[]) => this.db.prepare(sql).all(...p) as Row[];
  private run = (sql: string, ...p: any[]) => this.db.prepare(sql).run(...p);

  // ───────────────────────── lookups / auth ─────────────────────────

  series(id: string): Row {
    const s = this.one('SELECT * FROM series WHERE id = ?', id);
    if (!s) throw new DomainError('not_found', 'series not found');
    return s;
  }

  checkJoin(seriesId: string, secret: string): Row {
    const s = this.series(seriesId);
    if (!safeEqual(s.join_secret, secret)) throw new DomainError('forbidden');
    return s;
  }

  guestByToken(secret: string): Row {
    const g = this.one('SELECT * FROM guest WHERE token_hash = ?', hashSecret(secret));
    if (!g) throw new DomainError('forbidden');
    return g;
  }

  cohostByToken(secret: string): Row {
    const c = this.one('SELECT * FROM cohost WHERE token_hash = ? AND revoked_at IS NULL', hashSecret(secret));
    if (!c) throw new DomainError('forbidden');
    return c;
  }

  private guest(id: string): Row {
    const g = this.one('SELECT * FROM guest WHERE id = ?', id);
    if (!g) throw new DomainError('not_found', 'guest not found');
    return g;
  }

  private session(id: string): Row {
    const s = this.one('SELECT * FROM session WHERE id = ?', id);
    if (!s) throw new DomainError('not_found', 'session not found');
    return s;
  }

  private capacity(session: Row, series?: Row): number {
    return session.capacity ?? (series ?? this.series(session.series_id)).capacity;
  }

  // ───────────────────────── organizer: setup ─────────────────────────

  createSeries(input: SeriesSettings): { id: string; joinSecret: string } {
    const id = newId();
    const joinSecret = newSecret();
    this.run(
      `INSERT INTO series (id, title, description, capacity, min_to_run, max_per_guest, deadline, offer_hours, join_secret, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.title,
      input.description ?? '',
      input.capacity ?? 6,
      input.minToRun ?? 1,
      input.maxPerGuest ?? 2,
      input.deadline ?? null,
      input.offerHours ?? 24,
      joinSecret,
      this.now(),
    );
    return { id, joinSecret };
  }

  updateSeries(id: string, input: Partial<SeriesSettings>): void {
    const s = this.series(id);
    this.run(
      `UPDATE series SET title=?, description=?, capacity=?, min_to_run=?, max_per_guest=?, deadline=?, offer_hours=? WHERE id=?`,
      input.title ?? s.title,
      input.description ?? s.description,
      input.capacity ?? s.capacity,
      input.minToRun ?? s.min_to_run,
      input.maxPerGuest ?? s.max_per_guest,
      input.deadline === undefined ? s.deadline : input.deadline,
      input.offerHours ?? s.offer_hours,
      id,
    );
  }

  listSeries(): Row[] {
    return this.all(
      `SELECT s.id, s.title, s.status, s.deadline, s.created_at,
              (SELECT COUNT(*) FROM guest g WHERE g.series_id = s.id) AS guests,
              (SELECT MIN(starts_at) FROM session x WHERE x.series_id = s.id AND x.status = 'planned') AS next_start,
              (SELECT MAX(ends_at) FROM session x WHERE x.series_id = s.id AND x.status = 'planned') AS last_end
       FROM series s ORDER BY s.created_at DESC`,
    );
  }

  deleteSeries(id: string): void {
    this.series(id);
    this.run('DELETE FROM series WHERE id = ?', id);
  }

  joinSecret(seriesId: string): string {
    return this.series(seriesId).join_secret;
  }

  listCohosts(seriesId: string): Row[] {
    return this.all('SELECT id, label, created_at, revoked_at FROM cohost WHERE series_id = ? ORDER BY created_at', seriesId);
  }

  regenerateJoin(seriesId: string): string {
    this.series(seriesId);
    const secret = newSecret();
    this.run('UPDATE series SET join_secret = ? WHERE id = ?', secret, seriesId);
    return secret;
  }

  addCohost(seriesId: string, label = ''): { id: string; secret: string } {
    this.series(seriesId);
    const id = newId();
    const secret = newSecret();
    this.run(
      'INSERT INTO cohost (id, series_id, label, token_hash, created_at) VALUES (?, ?, ?, ?, ?)',
      id,
      seriesId,
      label,
      hashSecret(secret),
      this.now(),
    );
    return { id, secret };
  }

  revokeCohost(cohostId: string): void {
    this.run('UPDATE cohost SET revoked_at = ? WHERE id = ?', this.now(), cohostId);
  }

  addSession(seriesId: string, s: { startsAt: string; endsAt: string; capacity?: number | null }): string {
    this.series(seriesId);
    if (!(new Date(s.endsAt) > new Date(s.startsAt))) throw new DomainError('invalid', 'end must be after start');
    const id = newId();
    this.run(
      'INSERT INTO session (id, series_id, starts_at, ends_at, capacity, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      seriesId,
      new Date(s.startsAt).toISOString(),
      new Date(s.endsAt).toISOString(),
      s.capacity ?? null,
      this.now(),
    );
    copyTemplateInto(this.db, seriesId, id, this.now());
    return id;
  }

  cancelSession(sessionId: string): void {
    tx(this.db, () => {
      const s = this.session(sessionId);
      const affected = this.all("SELECT guest_id FROM seat WHERE session_id = ? AND state != 'waitlist'", sessionId);
      this.run("UPDATE session SET status = 'cancelled' WHERE id = ?", sessionId);
      this.run('DELETE FROM seat WHERE session_id = ?', sessionId);
      this.run('DELETE FROM reservation WHERE session_id = ?', sessionId);
      for (const a of affected) this.notifyGuest(s.series_id, a.guest_id, 'session_cancelled', { sessionId });
    });
  }

  /** Organizer: never drop this session for being under the minimum (or allow again). */
  setKeep(sessionId: string, keep: boolean): void {
    this.session(sessionId);
    this.run('UPDATE session SET keep = ? WHERE id = ?', keep ? 1 : 0, sessionId);
  }

  // ───────────────────────── guests ─────────────────────────

  join(seriesId: string, joinSecret: string, name: string, lang = 'en'): { guestId: string; secret: string } {
    const s = this.checkJoin(seriesId, joinSecret);
    if (s.status === 'finished') throw new DomainError('closed');
    const r = this.insertGuest(seriesId, name, lang, false);
    this.notifyOrganizers(seriesId, 'guest_joined', { guestId: r.guestId, name: r.name });
    return { guestId: r.guestId, secret: r.secret };
  }

  addManualGuest(seriesId: string, name: string, lang = 'en'): { guestId: string; secret: string } {
    this.series(seriesId);
    const r = this.insertGuest(seriesId, name, lang, true);
    return { guestId: r.guestId, secret: r.secret };
  }

  private insertGuest(seriesId: string, name: string, lang: string, manual: boolean) {
    name = name.trim();
    if (!name || name.length > 60) throw new DomainError('invalid', 'name required (max 60 chars)');
    const guestId = newId();
    const secret = newSecret();
    this.run(
      'INSERT INTO guest (id, series_id, name, lang, token_hash, manual, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      guestId,
      seriesId,
      name,
      lang,
      hashSecret(secret),
      manual ? 1 : 0,
      this.now(),
    );
    return { guestId, secret, name };
  }

  /** New private link for a guest (e.g. organizer hands a manual guest over again). */
  regenerateGuestLink(guestId: string): string {
    this.guest(guestId);
    const secret = newSecret();
    this.run('UPDATE guest SET token_hash = ? WHERE id = ?', hashSecret(secret), guestId);
    return secret;
  }

  /** A manual guest opened their private link: they now manage their own entry. */
  claim(guestId: string): void {
    this.run('UPDATE guest SET claimed_at = ? WHERE id = ? AND manual = 1 AND claimed_at IS NULL', this.now(), guestId);
  }

  setLang(guestId: string, lang: string): void {
    this.run('UPDATE guest SET lang = ? WHERE id = ?', lang, guestId);
  }

  guestLang(guestId: string): string {
    return this.guest(guestId).lang;
  }

  sessionBelongs(sessionId: string, seriesId: string): boolean {
    return !!this.one('SELECT 1 FROM session WHERE id = ? AND series_id = ?', sessionId, seriesId);
  }


  removeGuest(guestId: string): void {
    tx(this.db, () => {
      const g = this.guest(guestId);
      const held = this.all("SELECT session_id FROM seat WHERE guest_id = ? AND state != 'waitlist'", guestId);
      this.run('DELETE FROM guest WHERE id = ?', guestId);
      for (const h of held) this.fillSeats(h.session_id);
      this.notifyOrganizers(g.series_id, 'guest_left', { name: g.name });
    });
  }

  setPreferences(guestId: string, p: Preferences, opts: { byOrganizer?: boolean } = {}): void {
    tx(this.db, () => {
      const g = this.guest(guestId);
      const s = this.series(g.series_id);
      if (s.status !== 'preferences' && !opts.byOrganizer) throw new DomainError('closed', 'preference round is over');

      const valid = new Set(
        this.all("SELECT id FROM session WHERE series_id = ? AND status = 'planned'", s.id).map((r) => r.id),
      );
      const ids = p.ranking.map((r) => r.sessionId);
      if (new Set(ids).size !== ids.length) throw new DomainError('invalid', 'duplicate session in ranking');
      if (ids.some((id) => !valid.has(id))) throw new DomainError('invalid', 'unknown session');
      if (p.aboveDivider < 0 || p.aboveDivider > ids.length) throw new DomainError('invalid', 'bad divider');
      if (p.desired < 0 || p.desired > s.max_per_guest) throw new DomainError('invalid', 'desired exceeds maximum');

      const wishes = (p.wishes ?? []).filter((w) => w !== guestId);
      const sameSeries = new Set(this.all('SELECT id FROM guest WHERE series_id = ?', s.id).map((r) => r.id));
      if (wishes.some((w) => !sameSeries.has(w))) throw new DomainError('invalid', 'unknown guest in wishes');

      this.run('DELETE FROM ranking WHERE guest_id = ?', guestId);
      p.ranking.forEach((r, pos) =>
        this.run(
          'INSERT INTO ranking (guest_id, session_id, pos, comment) VALUES (?, ?, ?, ?)',
          guestId,
          r.sessionId,
          pos,
          (r.comment ?? '').slice(0, 200),
        ),
      );
      this.run('DELETE FROM wish WHERE guest_id = ?', guestId);
      for (const w of wishes) this.run('INSERT INTO wish (guest_id, other_guest_id) VALUES (?, ?)', guestId, w);
      this.run('UPDATE guest SET desired = ?, above_divider = ? WHERE id = ?', p.desired, p.aboveDivider, guestId);
      if (!opts.byOrganizer) this.notifyOrganizers(s.id, 'preferences_changed', { guestId, name: g.name });
    });
  }

  reserve(guestId: string, sessionId: string): void {
    const g = this.guest(guestId);
    if (this.session(sessionId).series_id !== g.series_id) throw new DomainError('invalid');
    this.run('INSERT OR IGNORE INTO reservation (guest_id, session_id) VALUES (?, ?)', guestId, sessionId);
  }

  unreserve(guestId: string, sessionId: string): void {
    this.run('DELETE FROM reservation WHERE guest_id = ? AND session_id = ?', guestId, sessionId);
  }

  // ───────────────────────── allocation & review ─────────────────────────

  runAllocation(seriesId: string, seed = Math.floor(Math.random() * 2 ** 31)): AllocationResult {
    return tx(this.db, () => {
      const s = this.series(seriesId);
      if (s.status !== 'preferences' && s.status !== 'review') throw new DomainError('closed');
      // Dropped sessions come back into play on every run; the algorithm decides again.
      this.run("UPDATE session SET status = 'planned' WHERE series_id = ? AND status = 'dropped'", seriesId);
      const sessions = this.all("SELECT * FROM session WHERE series_id = ? AND status = 'planned' ORDER BY starts_at", seriesId);
      const guests = this.all('SELECT * FROM guest WHERE series_id = ? ORDER BY created_at', seriesId);
      const rankings = this.all(
        'SELECT r.* FROM ranking r JOIN guest g ON g.id = r.guest_id WHERE g.series_id = ? ORDER BY r.guest_id, r.pos',
        seriesId,
      );
      const wishes = this.all('SELECT w.* FROM wish w JOIN guest g ON g.id = w.guest_id WHERE g.series_id = ?', seriesId);
      const reservations = this.all(
        "SELECT r.* FROM reservation r JOIN session x ON x.id = r.session_id WHERE x.series_id = ? AND x.status = 'planned'",
        seriesId,
      );

      const result = allocate({
        sessions: sessions.map((x) => ({ id: x.id, capacity: this.capacity(x, s), start: x.starts_at })),
        guests: guests.map((g) => ({
          id: g.id,
          desired: g.desired,
          aboveDivider: g.above_divider,
          ranking: rankings.filter((r) => r.guest_id === g.id).map((r) => r.session_id),
          wishes: wishes.filter((w) => w.guest_id === g.id).map((w) => w.other_guest_id),
        })),
        reservations: reservations.map((r) => ({ guestId: r.guest_id, sessionId: r.session_id })),
        maxPerGuest: s.max_per_guest,
        minToRun: s.min_to_run,
        keepSessions: sessions.filter((x) => x.keep).map((x) => x.id),
        seed,
      });

      this.run(
        'INSERT OR REPLACE INTO proposal (series_id, seed, result_json, created_at) VALUES (?, ?, ?, ?)',
        seriesId,
        seed,
        JSON.stringify(result),
        this.now(),
      );
      if (s.status === 'preferences') {
        this.run("UPDATE series SET status = 'review' WHERE id = ?", seriesId);
        this.notifyOrganizers(seriesId, 'allocation_ready', {});
      }
      return result;
    });
  }

  proposal(seriesId: string): { seed: number; result: AllocationResult } {
    const p = this.one('SELECT * FROM proposal WHERE series_id = ?', seriesId);
    if (!p) throw new DomainError('not_found', 'no proposal');
    return { seed: p.seed, result: JSON.parse(p.result_json) };
  }

  /** Review tweak: move a guest from one session (or nowhere) to another (or nowhere). */
  moveInProposal(seriesId: string, guestId: string, from: string | null, to: string | null): AllocationResult {
    return tx(this.db, () => {
      if (this.series(seriesId).status !== 'review') throw new DomainError('closed');
      const { result } = this.proposal(seriesId);
      if (from) {
        if (!result.seats[from]?.includes(guestId)) throw new DomainError('invalid', 'guest not in that session');
        result.seats[from] = result.seats[from]!.filter((g) => g !== guestId);
      }
      if (to) {
        if (!result.seats[to]) throw new DomainError('invalid', 'session not in proposal');
        if (result.seats[to]!.includes(guestId)) throw new DomainError('invalid', 'already there');
        result.seats[to]!.push(guestId);
        result.waitlists[to] = (result.waitlists[to] ?? []).filter((g) => g !== guestId);
      }
      this.run('UPDATE proposal SET result_json = ? WHERE series_id = ?', JSON.stringify(result), seriesId);
      return result;
    });
  }

  publish(seriesId: string): void {
    tx(this.db, () => {
      const s = this.series(seriesId);
      if (s.status !== 'review') throw new DomainError('closed');
      const { result } = this.proposal(seriesId);
      const now = this.now();
      for (const id of result.dropped) this.run("UPDATE session SET status = 'dropped' WHERE id = ?", id);
      this.run('DELETE FROM seat WHERE session_id IN (SELECT id FROM session WHERE series_id = ?)', seriesId);
      for (const [sid, list] of Object.entries(result.seats))
        for (const gid of list)
          this.run("INSERT INTO seat (guest_id, session_id, state, updated_at) VALUES (?, ?, 'confirmed', ?)", gid, sid, now);
      for (const [sid, list] of Object.entries(result.waitlists))
        list.forEach((gid, i) =>
          this.run(
            "INSERT INTO seat (guest_id, session_id, state, wait_pos, updated_at) VALUES (?, ?, 'waitlist', ?, ?)",
            gid,
            sid,
            i + 1,
            now,
          ),
        );
      this.run("UPDATE series SET status = 'open' WHERE id = ?", seriesId);
      this.run('DELETE FROM proposal WHERE series_id = ?', seriesId);
      for (const g of this.all('SELECT id FROM guest WHERE series_id = ?', seriesId))
        this.notifyGuest(seriesId, g.id, 'lineup_published', {});
    });
  }

  // ───────────────────────── open phase ─────────────────────────

  private seatsHeld(guestId: string): number {
    return (this.one("SELECT COUNT(*) n FROM seat WHERE guest_id = ? AND state IN ('confirmed','offered')", guestId) as Row).n;
  }

  private freeSeats(session: Row): number {
    const used = (this.one("SELECT COUNT(*) n FROM seat WHERE session_id = ? AND state IN ('confirmed','offered')", session.id) as Row).n;
    return this.capacity(session) - used;
  }

  private openSession(sessionId: string, seriesId: string): Row {
    const x = this.session(sessionId);
    if (x.series_id !== seriesId) throw new DomainError('invalid');
    if (x.status !== 'planned') throw new DomainError('closed', 'session not available');
    if (new Date(x.starts_at) <= this.clock()) throw new DomainError('closed', 'session already started');
    return x;
  }

  /** Guest takes a free seat, or joins the waitlist if full. */
  book(guestId: string, sessionId: string): 'confirmed' | 'waitlist' {
    return tx(this.db, () => {
      const g = this.guest(guestId);
      const s = this.series(g.series_id);
      if (s.status !== 'open') throw new DomainError('closed', 'booking not open');
      const x = this.openSession(sessionId, s.id);
      if (this.one('SELECT 1 FROM seat WHERE guest_id = ? AND session_id = ?', guestId, sessionId))
        throw new DomainError('invalid', 'already booked or waitlisted');
      const now = this.now();
      // Direct booking only if no eligible guest is waiting ahead (those at their max don't block).
      if (this.freeSeats(x) > 0 && this.seatsHeld(guestId) < s.max_per_guest && this.eligibleWaiting(sessionId, s.max_per_guest) === 0) {
        this.run("INSERT INTO seat (guest_id, session_id, state, updated_at) VALUES (?, ?, 'confirmed', ?)", guestId, sessionId, now);
        this.notifyOrganizers(s.id, 'seat_booked', { guestId, sessionId });
        return 'confirmed';
      }
      this.run(
        "INSERT INTO seat (guest_id, session_id, state, wait_pos, updated_at) VALUES (?, ?, 'waitlist', ?, ?)",
        guestId,
        sessionId,
        this.nextWaitPos(sessionId),
        now,
      );
      // A free seat may exist while the guest is at max: nothing to fill. Otherwise try to fill.
      this.fillSeats(sessionId);
      const state = (this.one('SELECT state FROM seat WHERE guest_id = ? AND session_id = ?', guestId, sessionId) as Row).state;
      return state === 'confirmed' ? 'confirmed' : 'waitlist';
    });
  }

  /** Guest leaves a seat, offer or waitlist. */
  leave(guestId: string, sessionId: string): void {
    tx(this.db, () => {
      const seat = this.one('SELECT * FROM seat WHERE guest_id = ? AND session_id = ?', guestId, sessionId);
      if (!seat) return;
      this.run('DELETE FROM seat WHERE guest_id = ? AND session_id = ?', guestId, sessionId);
      dropClaims(this.db, guestId, sessionId, this.now());
      if (seat.state !== 'waitlist') {
        const x = this.session(sessionId);
        this.notifyOrganizers(x.series_id, 'seat_left', { guestId, sessionId });
        this.fillSeats(sessionId);
      }
    });
  }

  /** Accept or decline a waitlist offer. Organizers answer for manual (unclaimed) guests. */
  respondOffer(guestId: string, sessionId: string, accept: boolean): 'confirmed' | 'declined' {
    return tx(this.db, () => {
      const seat = this.one("SELECT * FROM seat WHERE guest_id = ? AND session_id = ? AND state = 'offered'", guestId, sessionId);
      if (!seat) throw new DomainError('not_found', 'no open offer');
      if (new Date(seat.offer_expires) <= this.clock()) throw new DomainError('expired', 'offer expired');
      const x = this.session(sessionId);
      if (accept) {
        this.run("UPDATE seat SET state = 'confirmed', offer_expires = NULL, wait_pos = NULL, updated_at = ? WHERE guest_id = ? AND session_id = ?", this.now(), guestId, sessionId);
        this.notifyOrganizers(x.series_id, 'offer_accepted', { guestId, sessionId });
        return 'confirmed';
      }
      this.run('DELETE FROM seat WHERE guest_id = ? AND session_id = ?', guestId, sessionId);
      this.notifyOrganizers(x.series_id, 'offer_declined', { guestId, sessionId });
      this.fillSeats(sessionId);
      return 'declined';
    });
  }

  /** Organizer puts a guest directly into a session (may exceed capacity). */
  assign(guestId: string, sessionId: string): void {
    tx(this.db, () => {
      const g = this.guest(guestId);
      this.openSession(sessionId, g.series_id);
      this.run(
        `INSERT INTO seat (guest_id, session_id, state, updated_at) VALUES (?, ?, 'confirmed', ?)
         ON CONFLICT (guest_id, session_id) DO UPDATE SET state = 'confirmed', wait_pos = NULL, offer_expires = NULL, updated_at = excluded.updated_at`,
        guestId,
        sessionId,
        this.now(),
      );
      this.notifyGuest(g.series_id, guestId, 'seat_assigned', { sessionId });
    });
  }

  /** Scheduler: expired offers go to the back of the waitlist and the seat moves on. Returns count. */
  expireOffers(): number {
    return tx(this.db, () => {
      const expired = this.all("SELECT * FROM seat WHERE state = 'offered' AND offer_expires <= ?", this.now());
      for (const e of expired) {
        this.run(
          "UPDATE seat SET state = 'waitlist', offer_expires = NULL, wait_pos = ?, updated_at = ? WHERE guest_id = ? AND session_id = ?",
          this.nextWaitPos(e.session_id),
          this.now(),
          e.guest_id,
          e.session_id,
        );
        const x = this.session(e.session_id);
        this.notifyOrganizers(x.series_id, 'offer_expired', { guestId: e.guest_id, sessionId: e.session_id });
      }
      // Fill after all expiries were moved back, so an expired guest isn't immediately re-offered ahead of others.
      for (const sid of new Set(expired.map((e) => e.session_id))) this.fillSeats(sid, new Set(expired.filter((e) => e.session_id === sid).map((e) => e.guest_id)));
      return expired.length;
    });
  }

  private eligibleWaiting(sessionId: string, max: number): number {
    return this.all("SELECT guest_id FROM seat WHERE session_id = ? AND state = 'waitlist'", sessionId).filter(
      (w) => this.seatsHeld(w.guest_id) < max,
    ).length;
  }

  private nextWaitPos(sessionId: string): number {
    return ((this.one("SELECT MAX(wait_pos) m FROM seat WHERE session_id = ? AND state = 'waitlist'", sessionId) as Row).m ?? 0) + 1;
  }

  /**
   * Offer free seats to waitlisted guests in order. Skips guests at their maximum.
   * `skip`: guests whose offer just expired — not re-offered in the same sweep.
   */
  private fillSeats(sessionId: string, skip = new Set<string>()): void {
    const x = this.session(sessionId);
    if (x.status !== 'planned' || new Date(x.starts_at) <= this.clock()) return;
    const s = this.series(x.series_id);
    if (s.status !== 'open') return;
    let free = this.freeSeats(x);
    if (free <= 0) return;
    const waiting = this.all(
      "SELECT s.guest_id, g.manual, g.claimed_at FROM seat s JOIN guest g ON g.id = s.guest_id WHERE s.session_id = ? AND s.state = 'waitlist' ORDER BY s.wait_pos",
      sessionId,
    );
    const expires = offerExpiry(this.clock(), new Date(x.starts_at), s.offer_hours).toISOString();
    for (const w of waiting) {
      if (free <= 0) break;
      if (skip.has(w.guest_id)) continue;
      if (this.seatsHeld(w.guest_id) >= s.max_per_guest) continue;
      this.run(
        "UPDATE seat SET state = 'offered', offer_expires = ?, updated_at = ? WHERE guest_id = ? AND session_id = ?",
        expires,
        this.now(),
        w.guest_id,
        sessionId,
      );
      free--;
      const payload = { sessionId, guestId: w.guest_id, expires };
      if (w.manual && !w.claimed_at) this.notifyOrganizers(s.id, 'offer_for_manual_guest', payload);
      else this.notifyGuest(s.id, w.guest_id, 'seat_offered', payload);
    }
  }

  // ───────────────────────── messages ─────────────────────────

  /**
   * Resolve message recipients: all guests, everyone holding a seat (or offer) in a session,
   * or explicit guest ids. All must belong to the series.
   */
  messageRecipients(seriesId: string, to: { all?: boolean; sessionId?: string; guestIds?: string[] }): string[] {
    const guests = this.all('SELECT id FROM guest WHERE series_id = ? ORDER BY created_at', seriesId).map((r) => r.id as string);
    if (to.all) return guests;
    if (to.sessionId) {
      if (!this.sessionBelongs(to.sessionId, seriesId)) throw new DomainError('not_found', 'session not found');
      return this.all("SELECT guest_id FROM seat WHERE session_id = ? AND state IN ('confirmed','offered')", to.sessionId).map(
        (r) => r.guest_id as string,
      );
    }
    const ids = [...new Set(to.guestIds ?? [])];
    if (ids.some((id) => !guests.includes(id))) throw new DomainError('not_found', 'guest not found');
    return ids;
  }

  saveMessage(seriesId: string, body: string, sender: string, guestIds: string[]): number {
    body = body.trim();
    if (!body || body.length > 500) throw new DomainError('invalid', 'message required (max 500 chars)');
    if (!guestIds.length) throw new DomainError('invalid', 'no recipients');
    return tx(this.db, () => {
      const id = Number(
        this.run('INSERT INTO message (series_id, body, sender, created_at) VALUES (?, ?, ?, ?)', seriesId, body, sender, this.now())
          .lastInsertRowid,
      );
      for (const g of guestIds) this.run('INSERT INTO message_recipient (message_id, guest_id) VALUES (?, ?)', id, g);
      return id;
    });
  }

  setMessageDelivery(messageId: number, devices: Record<string, number>): void {
    for (const [g, n] of Object.entries(devices))
      this.run('UPDATE message_recipient SET devices = ? WHERE message_id = ? AND guest_id = ?', n, messageId, g);
  }

  /** Message history for organizers, newest first. */
  listMessages(seriesId: string, limit = 50) {
    const msgs = this.all('SELECT * FROM message WHERE series_id = ? ORDER BY id DESC LIMIT ?', seriesId, limit);
    return msgs.map((m) => ({
      id: m.id as number,
      body: m.body as string,
      sender: m.sender as string,
      createdAt: m.created_at as string,
      recipients: this.all(
        'SELECT r.guest_id, r.devices, g.name FROM message_recipient r JOIN guest g ON g.id = r.guest_id WHERE r.message_id = ? ORDER BY g.name',
        m.id,
      ).map((r) => ({ guestId: r.guest_id as string, name: r.name as string, devices: r.devices as number })),
    }));
  }

  /** Messages a guest received, newest first. */
  guestMessages(guestId: string, limit = 20) {
    return this.all(
      'SELECT m.id, m.body, m.created_at FROM message m JOIN message_recipient r ON r.message_id = m.id WHERE r.guest_id = ? ORDER BY m.id DESC LIMIT ?',
      guestId,
      limit,
    ).map((m) => ({ id: m.id as number, body: m.body as string, createdAt: m.created_at as string }));
  }

  // ───────────────────────── scheduled jobs ─────────────────────────

  /** Series whose preference deadline passed: create the line-up proposal. Returns series ids. */
  autoAllocateDue(): string[] {
    const due = this.all(
      `SELECT s.id FROM series s WHERE s.status = 'preferences' AND s.deadline IS NOT NULL AND s.deadline <= ?
         AND EXISTS (SELECT 1 FROM session x WHERE x.series_id = s.id AND x.status = 'planned')`,
      this.now(),
    );
    for (const s of due) this.runAllocation(s.id);
    return due.map((s) => s.id);
  }

  /** Mark series finished after their last session; delete data `retentionDays` after it. */
  housekeeping(retentionDays = 90): { finished: number; deleted: number } {
    return tx(this.db, () => {
      const now = this.now();
      const finished = this.run(
        `UPDATE series SET status = 'finished' WHERE status = 'open'
           AND NOT EXISTS (SELECT 1 FROM session x WHERE x.series_id = series.id AND x.status = 'planned' AND x.ends_at > ?)`,
        now,
      ).changes;
      const cutoff = new Date(this.clock().getTime() - retentionDays * 86_400_000).toISOString();
      const deleted = this.run(
        `DELETE FROM series WHERE COALESCE(
           (SELECT MAX(ends_at) FROM session x WHERE x.series_id = series.id AND x.status != 'cancelled'),
           created_at) < ?`,
        cutoff,
      ).changes;
      this.run('DELETE FROM outbox WHERE sent_at IS NOT NULL AND sent_at < ?', new Date(this.clock().getTime() - 30 * 86_400_000).toISOString());
      return { finished: Number(finished), deleted: Number(deleted) };
    });
  }

  // ───────────────────────── views ─────────────────────────

  /** Everything a guest or organizer page shows (rankings are visible to all). */
  view(seriesId: string) {
    const s = this.series(seriesId);
    const sessions = this.all("SELECT * FROM session WHERE series_id = ? AND status != 'cancelled' ORDER BY starts_at", seriesId);
    const guests = this.all('SELECT id, name, manual, claimed_at, desired, above_divider FROM guest WHERE series_id = ? ORDER BY created_at', seriesId);
    const rankings = this.all(
      'SELECT r.* FROM ranking r JOIN guest g ON g.id = r.guest_id WHERE g.series_id = ? ORDER BY r.pos',
      seriesId,
    );
    const seats = this.all(
      'SELECT st.* FROM seat st JOIN session x ON x.id = st.session_id WHERE x.series_id = ? ORDER BY st.wait_pos',
      seriesId,
    );
    const wishes = this.all('SELECT w.* FROM wish w JOIN guest g ON g.id = w.guest_id WHERE g.series_id = ?', seriesId);
    const reservations = this.all(
      'SELECT r.* FROM reservation r JOIN session x ON x.id = r.session_id WHERE x.series_id = ?',
      seriesId,
    );
    const aboveOf = new Map(guests.map((g) => [g.id, g.above_divider]));
    return {
      series: {
        id: s.id,
        title: s.title,
        description: s.description,
        mode: s.mode,
        status: s.status,
        capacity: s.capacity,
        minToRun: s.min_to_run,
        maxPerGuest: s.max_per_guest,
        deadline: s.deadline,
        offerHours: s.offer_hours,
      },
      sessions: sessions.map((x) => {
        const r = rankings.filter((k) => k.session_id === x.id);
        return {
          id: x.id,
          startsAt: x.starts_at,
          endsAt: x.ends_at,
          capacity: this.capacity(x, s),
          status: x.status,
          keep: !!x.keep,
          wantCount: r.filter((k) => k.pos < aboveOf.get(k.guest_id)!).length,
          ifNeededCount: r.filter((k) => k.pos >= aboveOf.get(k.guest_id)!).length,
          confirmed: seats.filter((t) => t.session_id === x.id && t.state === 'confirmed').map((t) => t.guest_id),
          offered: seats
            .filter((t) => t.session_id === x.id && t.state === 'offered')
            .map((t) => ({ guestId: t.guest_id, expires: t.offer_expires })),
          waitlist: seats.filter((t) => t.session_id === x.id && t.state === 'waitlist').map((t) => t.guest_id),
        };
      }),
      guests: guests.map((g) => ({
        id: g.id,
        name: g.name,
        manual: !!g.manual && !g.claimed_at,
        desired: g.desired,
        ranking: rankings
          .filter((k) => k.guest_id === g.id)
          .map((k) => ({ sessionId: k.session_id, comment: k.comment, ifNeeded: k.pos >= g.above_divider })),
        wishes: wishes.filter((w) => w.guest_id === g.id).map((w) => w.other_guest_id),
        reserved: reservations.filter((r) => r.guest_id === g.id).map((r) => r.session_id),
      })),
    };
  }

  // ───────────────────────── outbox ─────────────────────────

  private notifyGuest(seriesId: string, guestId: string, kind: string, payload: object): void {
    const g = this.one('SELECT manual, claimed_at FROM guest WHERE id = ?', guestId);
    // Unclaimed manual guests can't receive pushes: organizers get it instead.
    if (g && g.manual && !g.claimed_at) return this.notifyOrganizers(seriesId, `${kind}_manual`, { guestId, ...payload });
    this.run(
      "INSERT INTO outbox (series_id, recipient, guest_id, kind, payload, created_at) VALUES (?, 'guest', ?, ?, ?, ?)",
      seriesId,
      guestId,
      kind,
      JSON.stringify(payload),
      this.now(),
    );
  }

  private notifyOrganizers(seriesId: string, kind: string, payload: object): void {
    this.run(
      "INSERT INTO outbox (series_id, recipient, kind, payload, created_at) VALUES (?, 'organizers', ?, ?, ?)",
      seriesId,
      kind,
      JSON.stringify(payload),
      this.now(),
    );
  }

  outbox(seriesId: string): Row[] {
    return this.all('SELECT * FROM outbox WHERE series_id = ? ORDER BY id', seriesId);
  }
}
