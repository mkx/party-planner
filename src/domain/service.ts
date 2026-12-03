import { type DB, tx } from '../db/db.ts';
import { allocate, type AllocationInput, type AllocationResult } from './allocation.ts';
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
  /** Party location: only revealed to guests with a confirmed seat. */
  locationAddress?: string;
  locationNotes?: string;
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

  /**
   * Any invitation link works: the two standard ones or a further (possibly date-limited) one.
   * `plusOne` says whether it allows a +1, `linkId` which further link it was (null = standard).
   */
  checkJoin(seriesId: string, secret: string): Row & { plusOne: boolean; linkId: string | null } {
    const s = this.series(seriesId);
    if (safeEqual(s.join_secret, secret)) return { ...s, plusOne: false, linkId: null };
    if (s.join_plus_secret && safeEqual(s.join_plus_secret, secret)) return { ...s, plusOne: true, linkId: null };
    for (const l of this.all('SELECT id, secret, plus_one FROM join_link WHERE series_id = ? AND revoked_at IS NULL', seriesId))
      if (safeEqual(l.secret, secret)) return { ...s, plusOne: !!l.plus_one, linkId: l.id };
    throw new DomainError('forbidden');
  }

  /** Dates an invitation link shows (null = all dates). */
  linkSessions(linkId: string | null): Set<string> | null {
    if (!linkId) return null;
    const l = this.one('SELECT limited FROM join_link WHERE id = ?', linkId);
    if (!l?.limited) return null;
    return new Set(this.all('SELECT session_id FROM join_link_session WHERE link_id = ?', linkId).map((r) => r.session_id));
  }

  /**
   * Dates a guest may see (null = all): the dates of their invitation link, plus any date
   * where they hold a seat, a waitlist place or a reservation (e.g. placed there by an organizer).
   */
  visibleSessions(guestId: string): Set<string> | null {
    const g = this.guest(guestId);
    const own = this.linkSessions(g.link_id ?? null);
    if (!own) return null;
    for (const r of this.all(
      'SELECT session_id FROM seat WHERE guest_id = ? UNION SELECT session_id FROM reservation WHERE guest_id = ?',
      guestId,
      guestId,
    ))
      own.add(r.session_id);
    return own;
  }

  // ───────────────────────── further invitation links ─────────────────────────

  listLinks(seriesId: string) {
    const links = this.all('SELECT * FROM join_link WHERE series_id = ? ORDER BY created_at', seriesId);
    return links.map((l) => ({
      id: l.id,
      label: l.label,
      secret: l.secret,
      plusOne: !!l.plus_one,
      sessionIds: l.limited ? [...this.linkSessions(l.id)!] : null,
      revoked: !!l.revoked_at,
      guestCount: (this.one('SELECT COUNT(*) AS n FROM guest WHERE link_id = ?', l.id)!.n as number),
    }));
  }

  private link(seriesId: string, linkId: string): Row {
    const l = this.one('SELECT * FROM join_link WHERE id = ? AND series_id = ?', linkId, seriesId);
    if (!l) throw new DomainError('not_found', 'link not found');
    return l;
  }

  private setLinkSessions(seriesId: string, linkId: string, sessionIds: string[] | null): void {
    this.run('DELETE FROM join_link_session WHERE link_id = ?', linkId);
    this.run('UPDATE join_link SET limited = ? WHERE id = ?', sessionIds ? 1 : 0, linkId);
    for (const id of new Set(sessionIds ?? [])) {
      if (!this.sessionBelongs(id, seriesId)) throw new DomainError('invalid', 'unknown session');
      this.run('INSERT INTO join_link_session (link_id, session_id) VALUES (?, ?)', linkId, id);
    }
  }

  /** `sessionIds` null = all dates (also later ones); a list = only these dates. */
  createLink(seriesId: string, opts: { label: string; plusOne: boolean; sessionIds: string[] | null }): { id: string; secret: string } {
    return tx(this.db, () => {
      this.series(seriesId);
      const id = newId();
      const secret = newSecret();
      this.run(
        'INSERT INTO join_link (id, series_id, label, secret, plus_one, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        id,
        seriesId,
        opts.label.trim().slice(0, 60),
        secret,
        opts.plusOne ? 1 : 0,
        this.now(),
      );
      this.setLinkSessions(seriesId, id, opts.sessionIds);
      return { id, secret };
    });
  }

  /**
   * Change a link. Dates taken away disappear for its guests: their preferences for those dates
   * are removed, while seats, waitlist places and reservations they already have stay.
   */
  updateLink(seriesId: string, linkId: string, opts: { label?: string; plusOne?: boolean; sessionIds?: string[] | null }): void {
    tx(this.db, () => {
      const l = this.link(seriesId, linkId);
      if (opts.label !== undefined) this.run('UPDATE join_link SET label = ? WHERE id = ?', opts.label.trim().slice(0, 60), linkId);
      if (opts.plusOne !== undefined) this.run('UPDATE join_link SET plus_one = ? WHERE id = ?', opts.plusOne ? 1 : 0, l.id);
      if (opts.sessionIds === undefined) return;
      this.setLinkSessions(seriesId, linkId, opts.sessionIds);
      for (const g of this.all('SELECT id FROM guest WHERE link_id = ?', linkId)) this.pruneRanking(g.id);
    });
  }

  /** Remove preferences for dates the guest can no longer see; keeps order and the divider. */
  private pruneRanking(guestId: string): void {
    const visible = this.visibleSessions(guestId);
    if (!visible) return;
    const g = this.guest(guestId);
    const rows = this.all('SELECT * FROM ranking WHERE guest_id = ? ORDER BY pos', guestId);
    const kept = rows.filter((r) => visible.has(r.session_id));
    if (kept.length === rows.length) return;
    const above = kept.filter((r) => r.pos < g.above_divider).length;
    this.run('DELETE FROM ranking WHERE guest_id = ?', guestId);
    kept.forEach((r, pos) =>
      this.run('INSERT INTO ranking (guest_id, session_id, pos, comment) VALUES (?, ?, ?, ?)', guestId, r.session_id, pos, r.comment),
    );
    this.run('UPDATE guest SET above_divider = ? WHERE id = ?', above, guestId);
  }

  regenerateLink(seriesId: string, linkId: string): string {
    this.link(seriesId, linkId);
    const secret = newSecret();
    this.run('UPDATE join_link SET secret = ? WHERE id = ?', secret, linkId);
    return secret;
  }

  /** No new sign-ups through this link; guests who joined keep their dates. */
  revokeLink(seriesId: string, linkId: string): void {
    this.link(seriesId, linkId);
    this.run('UPDATE join_link SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?', this.now(), linkId);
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
      `INSERT INTO series (id, title, description, capacity, min_to_run, max_per_guest, deadline, offer_hours, join_secret, join_plus_secret, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.title,
      input.description ?? '',
      input.capacity ?? 6,
      input.minToRun ?? 1,
      input.maxPerGuest ?? 2,
      input.deadline ?? null,
      input.offerHours ?? 24,
      joinSecret,
      newSecret(),
      this.now(),
    );
    return { id, joinSecret };
  }

  updateSeries(id: string, input: Partial<SeriesSettings>): void {
    tx(this.db, () => {
      const s = this.series(id);
      const address = input.locationAddress === undefined ? s.location_address : input.locationAddress.trim();
      const notes = input.locationNotes === undefined ? s.location_notes : input.locationNotes.trim();
      this.run(
        `UPDATE series SET title=?, description=?, capacity=?, min_to_run=?, max_per_guest=?, deadline=?, offer_hours=?,
           location_address=?, location_notes=? WHERE id=?`,
        input.title ?? s.title,
        input.description ?? s.description,
        input.capacity ?? s.capacity,
        input.minToRun ?? s.min_to_run,
        input.maxPerGuest ?? s.max_per_guest,
        input.deadline === undefined ? s.deadline : input.deadline,
        input.offerHours ?? s.offer_hours,
        address,
        notes,
        id,
      );
      // Guests who could already see the old location are told it changed (not the address itself).
      if (s.location_address && (address !== s.location_address || notes !== s.location_notes))
        for (const g of this.locationRecipients(id)) this.notifyGuest(id, g, 'location_changed', {});
    });
  }

  /** Guests allowed to see the location: a confirmed seat on a date that is still ahead. */
  private locationRecipients(seriesId: string): string[] {
    return this.all(
      `SELECT DISTINCT st.guest_id FROM seat st JOIN session x ON x.id = st.session_id
       WHERE x.series_id = ? AND x.status = 'planned' AND st.state = 'confirmed' AND x.ends_at > ?`,
      seriesId,
      this.now(),
    ).map((r) => r.guest_id as string);
  }

  /** The party location for this guest, or null if they may not see it (yet). */
  locationFor(guestId: string): { address: string; notes: string } | null {
    const g = this.guest(guestId);
    const s = this.series(g.series_id);
    if (!s.location_address && !s.location_notes) return null;
    if (!this.locationRecipients(s.id).includes(guestId)) return null;
    return { address: s.location_address, notes: s.location_notes };
  }

  /** Organizers always see it. */
  location(seriesId: string): { address: string; notes: string } {
    const s = this.series(seriesId);
    return { address: s.location_address, notes: s.location_notes };
  }

  /** All dates of a series, including cancelled and dropped ones (for the organizer calendar). */
  allSessions(seriesId: string): Row[] {
    return this.all('SELECT * FROM session WHERE series_id = ? ORDER BY starts_at', seriesId);
  }

  // ───────────────────────── organizer calendar feed ─────────────────────────

  private setting(key: string): string | undefined {
    return this.one('SELECT value FROM app_setting WHERE key = ?', key)?.value;
  }

  /** Secret of the organizer's calendar feed (created on first use). */
  calendarToken(): string {
    const t = this.setting('calendar_token');
    if (t) return t;
    return this.regenerateCalendarToken();
  }

  regenerateCalendarToken(): string {
    const t = newSecret();
    this.run('INSERT INTO app_setting (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', 'calendar_token', t);
    return t;
  }

  checkCalendarToken(token: string): boolean {
    const t = this.setting('calendar_token');
    return !!t && safeEqual(t, token);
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

  /** Secret of the "+1" invitation link (created on first use for older events). */
  joinPlusSecret(seriesId: string): string {
    const s = this.series(seriesId);
    if (s.join_plus_secret) return s.join_plus_secret;
    const secret = newSecret();
    this.run('UPDATE series SET join_plus_secret = ? WHERE id = ?', secret, seriesId);
    return secret;
  }

  listCohosts(seriesId: string): Row[] {
    return this.all('SELECT id, label, created_at, revoked_at FROM cohost WHERE series_id = ? ORDER BY created_at', seriesId);
  }

  regenerateJoin(seriesId: string, plusOne = false): string {
    this.series(seriesId);
    const secret = newSecret();
    this.run(`UPDATE series SET ${plusOne ? 'join_plus_secret' : 'join_secret'} = ? WHERE id = ?`, secret, seriesId);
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

  /** `linkIds`: date-limited invitation links that should also show the new date. */
  addSession(seriesId: string, s: { startsAt: string; endsAt: string; capacity?: number | null; linkIds?: string[] }): string {
    this.series(seriesId);
    for (const l of s.linkIds ?? []) this.link(seriesId, l);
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
    for (const l of s.linkIds ?? []) this.run('INSERT OR IGNORE INTO join_link_session (link_id, session_id) VALUES (?, ?)', l, id);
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

  join(seriesId: string, joinSecret: string, name: string, lang = 'en', companionName?: string): { guestId: string; secret: string } {
    return tx(this.db, () => {
      const s = this.checkJoin(seriesId, joinSecret);
      if (s.status === 'finished') throw new DomainError('closed');
      if (companionName && !s.plusOne) throw new DomainError('forbidden', 'this link does not allow a +1');
      const r = this.insertGuest(seriesId, name, lang, false);
      if (s.plusOne) this.run('UPDATE guest SET plus_one = 1 WHERE id = ?', r.guestId);
      if (s.linkId) this.run('UPDATE guest SET link_id = ? WHERE id = ?', s.linkId, r.guestId);
      this.notifyOrganizers(seriesId, 'guest_joined', { guestId: r.guestId, name: r.name });
      if (companionName?.trim()) this.addCompanion(r.guestId, companionName);
      return { guestId: r.guestId, secret: r.secret };
    });
  }

  // ───────────────────────── +1 companions ─────────────────────────

  companionOf(hostId: string): Row | undefined {
    return this.one('SELECT * FROM guest WHERE companion_of = ?', hostId);
  }

  /** Add the +1 of a guest (exactly one). Organizers may add one for any guest. */
  addCompanion(hostId: string, name: string, opts: { byOrganizer?: boolean } = {}): { guestId: string; secret: string } {
    return tx(this.db, () => {
      const host = this.guest(hostId);
      if (host.companion_of) throw new DomainError('invalid', 'a +1 cannot bring a +1');
      if (!host.plus_one && !opts.byOrganizer) throw new DomainError('forbidden', 'no +1 allowed');
      if (this.companionOf(hostId)) throw new DomainError('invalid', 'already has a +1');
      const r = this.insertGuest(host.series_id, name, host.lang, false);
      // The +1 sees the same dates as the guest who brings them.
      this.run('UPDATE guest SET companion_of = ?, desired = ?, link_id = ? WHERE id = ?', hostId, host.desired, host.link_id ?? null, r.guestId);
      if (opts.byOrganizer) this.run('UPDATE guest SET plus_one = 1 WHERE id = ?', hostId);
      this.notifyOrganizers(host.series_id, 'companion_added', { guestId: r.guestId, name: r.name, hostName: host.name });
      return { guestId: r.guestId, secret: r.secret };
    });
  }

  setPlusOne(guestId: string, allowed: boolean): void {
    const g = this.guest(guestId);
    if (g.companion_of) throw new DomainError('invalid');
    this.run('UPDATE guest SET plus_one = ? WHERE id = ?', allowed ? 1 : 0, guestId);
  }

  setAloneOk(guestId: string, ok: boolean): void {
    this.run('UPDATE guest SET alone_ok = ? WHERE id = ?', ok ? 1 : 0, guestId);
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
      const companion = this.companionOf(guestId);
      if (companion) this.removeGuest(companion.id); // a +1 leaves with the guest who brought them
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
      const visible = opts.byOrganizer ? null : this.visibleSessions(guestId);
      if (visible && ids.some((id) => !visible.has(id))) throw new DomainError('invalid', 'unknown session');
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

  /**
   * Allocation input for a series. Fixed dates take part as already decided: their current seats
   * (confirmed or offered) are reservations and they have no room left, so they count towards each
   * guest's number of dates but receive nobody new.
   */
  private allocationInput(seriesId: string, seed: number): AllocationInput {
    const s = this.series(seriesId);
    const sessions = this.all(
      "SELECT * FROM session WHERE series_id = ? AND status IN ('planned', 'dropped') ORDER BY starts_at",
      seriesId,
    ).filter((x) => x.status === 'planned' || !x.final_at);
    const all = this.all('SELECT * FROM guest WHERE series_id = ? ORDER BY created_at', seriesId);
    // A +1 is not allocated on their own: they come with the guest who brings them.
    const companions = new Map(all.filter((g) => g.companion_of).map((g) => [g.companion_of as string, g.id as string]));
    const guests = all.filter((g) => !g.companion_of);
    const rankings = this.all(
      'SELECT r.* FROM ranking r JOIN guest g ON g.id = r.guest_id WHERE g.series_id = ? ORDER BY r.guest_id, r.pos',
      seriesId,
    );
    const wishes = this.all('SELECT w.* FROM wish w JOIN guest g ON g.id = w.guest_id WHERE g.series_id = ?', seriesId);
    const reservations = this.all(
      'SELECT r.* FROM reservation r JOIN session x ON x.id = r.session_id WHERE x.series_id = ? AND x.final_at IS NULL',
      seriesId,
    );
    const finalSeats = this.all(
      "SELECT st.guest_id, st.session_id FROM seat st JOIN session x ON x.id = st.session_id WHERE x.series_id = ? AND x.final_at IS NOT NULL AND st.state IN ('confirmed','offered')",
      seriesId,
    );
    const isFinal = (x: Row) => !!x.final_at;
    return {
      sessions: sessions.map((x) => ({
        id: x.id,
        capacity: isFinal(x) ? finalSeats.filter((f) => f.session_id === x.id).length : this.capacity(x, s),
        start: x.starts_at,
      })),
      guests: guests.map((g) => ({
        id: g.id,
        desired: g.desired,
        aboveDivider: g.above_divider,
        ranking: rankings.filter((r) => r.guest_id === g.id).map((r) => r.session_id),
        wishes: wishes.filter((w) => w.guest_id === g.id).map((w) => w.other_guest_id),
        companionId: companions.get(g.id),
        aloneOk: !!g.alone_ok,
      })),
      reservations: [
        ...reservations.map((r) => ({ guestId: r.guest_id as string, sessionId: r.session_id as string })),
        ...finalSeats.map((f) => ({ guestId: f.guest_id as string, sessionId: f.session_id as string })),
      ],
      maxPerGuest: s.max_per_guest,
      minToRun: s.min_to_run,
      keepSessions: sessions.filter((x) => x.keep || isFinal(x)).map((x) => x.id),
      seed,
    };
  }

  private finalIds(seriesId: string): Set<string> {
    return new Set(this.all('SELECT id FROM session WHERE series_id = ? AND final_at IS NOT NULL', seriesId).map((r) => r.id as string));
  }

  runAllocation(seriesId: string, seed = Math.floor(Math.random() * 2 ** 31)): AllocationResult {
    return tx(this.db, () => {
      const s = this.series(seriesId);
      if (s.status !== 'preferences' && s.status !== 'review') throw new DomainError('closed');
      // Dropped sessions come back into play on every run; the algorithm decides again.
      this.run("UPDATE session SET status = 'planned' WHERE series_id = ? AND status = 'dropped'", seriesId);
      const result = allocate(this.allocationInput(seriesId, seed));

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

  // ───────────────────────── live line-up & fixing single dates ─────────────────────────

  /** Stable seed per series, so the live proposal does not jump around between page loads. */
  private baseSeed(seriesId: string): number {
    let h = 2166136261;
    for (const c of seriesId) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
    return h;
  }

  /**
   * Live proposal for the dates that are not fixed yet, recomputed from the current preferences,
   * with a stability verdict per date:
   *  - 'full': full, the same people under every draw, and nobody seated there could still get
   *    a date they ranked higher that is not decided yet;
   *  - 'uncontested': not full but at/above the minimum, everyone interested has a seat,
   *    and the same conditions about draws and higher-ranked open dates hold.
   */
  liveLineup(seriesId: string, draws = 8) {
    const base = this.baseSeed(seriesId);
    const finals = this.finalIds(seriesId);
    const runs = Array.from({ length: draws }, (_, i) => allocate(this.allocationInput(seriesId, (base + i) >>> 0)));
    const r0 = runs[0]!;
    const input = this.allocationInput(seriesId, base);
    const cap = new Map(input.sessions.map((x) => [x.id, x.capacity]));
    const guestById = new Map(input.guests.map((g) => [g.id, g]));
    const reserved = new Set(input.reservations!.map((r) => `${r.guestId}:${r.sessionId}`));
    const minToRun = input.minToRun;
    const same = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((x) => b.includes(x));

    const dates = input.sessions
      .filter((x) => !finals.has(x.id))
      .map((x) => {
        const seats = r0.seats[x.id] ?? [];
        const dropped = r0.dropped.includes(x.id);
        const reasons: Record<string, unknown>[] = [];
        const full = !dropped && seats.length >= cap.get(x.id)!;
        // Too few people so far: how many ranked this date at all?
        const interested = input.guests.filter((g) => g.ranking.includes(x.id)).length;
        if (dropped || (!full && seats.length < minToRun)) reasons.push({ type: 'belowMin', interested, min: minToRun });
        // Same people under every draw?
        if (!dropped && runs.some((r) => r.dropped.includes(x.id) || !same(r.seats[x.id], seats))) reasons.push({ type: 'draw' });
        // Would anyone seated here still get a higher-ranked date that is not decided yet?
        for (const gid of seats) {
          if (reserved.has(`${gid}:${x.id}`)) continue; // placed there by an organizer
          const g = guestById.get(gid);
          if (!g) continue; // a +1: follows the guest who brings them
          const pos = g.ranking.indexOf(x.id);
          for (const y of g.ranking.slice(0, Math.max(pos, 0))) {
            if (finals.has(y) || (r0.seats[y] ?? []).includes(gid)) continue;
            const mightGet = r0.dropped.includes(y) || runs.some((r) => (r.seats[y] ?? []).includes(gid));
            if (mightGet) reasons.push({ type: 'prefers', guestId: gid, sessionId: y });
          }
        }
        const stable = reasons.length === 0 && !dropped ? (full ? 'full' : 'uncontested') : null;
        return { sessionId: x.id, seats, waitlist: r0.waitlists[x.id] ?? [], dropped, stable, reasons };
      });
    return { seed: base, dates, unmet: r0.unmet };
  }

  /**
   * Fix the line-up of one date: seats become final, guests who wanted it and got no seat go on its
   * waitlist. Uses the live proposal (preference round) or the proposal under review.
   * Without `force` only stable dates can be fixed.
   */
  finalize(sessionId: string, opts: { force?: boolean } = {}): void {
    tx(this.db, () => {
      const x = this.session(sessionId);
      const s = this.series(x.series_id);
      if (x.final_at) throw new DomainError('invalid', 'date already fixed');
      if (x.status !== 'planned' && x.status !== 'dropped') throw new DomainError('closed');
      if (s.status !== 'preferences' && s.status !== 'review') throw new DomainError('closed', 'line-up already published');
      let seats: string[];
      let waitlist: string[];
      if (s.status === 'review') {
        const { result } = this.proposal(s.id);
        seats = result.seats[sessionId] ?? [];
        waitlist = result.waitlists[sessionId] ?? [];
      } else {
        const d = this.liveLineup(s.id).dates.find((d) => d.sessionId === sessionId);
        if (!d) throw new DomainError('not_found', 'session not found');
        if (!d.stable && !opts.force) throw new DomainError('invalid', 'date is not stable');
        seats = d.seats;
        waitlist = d.waitlist;
      }
      const now = this.now();
      this.run("UPDATE session SET status = 'planned', final_at = ? WHERE id = ?", now, sessionId);
      this.run('DELETE FROM seat WHERE session_id = ?', sessionId);
      this.run('DELETE FROM reservation WHERE session_id = ?', sessionId); // now real seats
      for (const g of seats) {
        this.run("INSERT INTO seat (guest_id, session_id, state, updated_at) VALUES (?, ?, 'confirmed', ?)", g, sessionId, now);
        this.notifyGuest(s.id, g, 'date_fixed', { sessionId });
      }
      waitlist.forEach((g, i) => {
        this.run("INSERT INTO seat (guest_id, session_id, state, wait_pos, updated_at) VALUES (?, ?, 'waitlist', ?, ?)", g, sessionId, i + 1, now);
        this.notifyGuest(s.id, g, 'date_fixed_waitlist', { sessionId });
      });
      // Under review: recompute the proposal for the remaining dates with the same draw.
      if (s.status === 'review') this.runAllocation(s.id, this.proposal(s.id).seed);
    });
  }

  /** Undo fixing a date: its seats go back into the proposal; seated guests are told. */
  reopen(sessionId: string): void {
    tx(this.db, () => {
      const x = this.session(sessionId);
      const s = this.series(x.series_id);
      if (!x.final_at) throw new DomainError('invalid', 'date is not fixed');
      if (s.status !== 'preferences' && s.status !== 'review') throw new DomainError('closed', 'line-up already published');
      const seated = this.all("SELECT guest_id FROM seat WHERE session_id = ? AND state != 'waitlist'", sessionId);
      this.run('DELETE FROM seat WHERE session_id = ?', sessionId);
      this.run('DELETE FROM bring_claim WHERE item_id IN (SELECT id FROM bring_item WHERE session_id = ?)', sessionId);
      this.run('UPDATE session SET final_at = NULL WHERE id = ?', sessionId);
      for (const g of seated) this.notifyGuest(s.id, g.guest_id, 'date_reopened', { sessionId });
      if (s.status === 'review') this.runAllocation(s.id, this.proposal(s.id).seed);
    });
  }

  /** Scheduler: tell organizers (once per line-up) when a date became stable. Returns how many. */
  stableSuggestions(): number {
    let n = 0;
    for (const s of this.all("SELECT id FROM series WHERE status = 'preferences'")) {
      for (const d of this.liveLineup(s.id).dates) {
        if (!d.stable) continue;
        const key = `stable:${d.sessionId}:${[...d.seats].sort().join(',')}`;
        if (this.run('INSERT OR IGNORE INTO reminder_sent (key, created_at) VALUES (?, ?)', key, this.now()).changes === 0) continue;
        this.notifyOrganizers(s.id, 'date_stable', { sessionId: d.sessionId, kind: d.stable });
        n++;
      }
    }
    return n;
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
      const finals = this.finalIds(seriesId); // fixed dates keep their seats and waitlists
      for (const id of result.dropped) if (!finals.has(id)) this.run("UPDATE session SET status = 'dropped' WHERE id = ?", id);
      this.run('DELETE FROM seat WHERE session_id IN (SELECT id FROM session WHERE series_id = ? AND final_at IS NULL)', seriesId);
      for (const [sid, list] of Object.entries(result.seats))
        if (!finals.has(sid))
        for (const gid of list)
          this.run("INSERT INTO seat (guest_id, session_id, state, updated_at) VALUES (?, ?, 'confirmed', ?)", gid, sid, now);
      for (const [sid, list] of Object.entries(result.waitlists))
        if (!finals.has(sid))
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
      const x = this.openSession(sessionId, s.id);
      const visible = this.visibleSessions(guestId);
      if (visible && !visible.has(sessionId)) throw new DomainError('not_found', 'session not found');
      if (s.status !== 'open' && !x.final_at) throw new DomainError('closed', 'booking not open');
      if (this.one('SELECT 1 FROM seat WHERE guest_id = ? AND session_id = ?', guestId, sessionId))
        throw new DomainError('invalid', 'already booked or waitlisted');
      const now = this.now();
      // A +1 not yet in this date comes along: the pair needs two seats (one if alone is ok).
      const comp = this.companionOf(guestId);
      const compComes = comp && !this.one('SELECT 1 FROM seat WHERE guest_id = ? AND session_id = ?', comp.id, sessionId) ? comp : null;
      const free = this.freeSeats(x);
      const fits = compComes ? free >= 2 || (!!g.alone_ok && free >= 1) : free > 0;
      // Direct booking only if no eligible guest is waiting ahead (those at their max don't block).
      if (fits && this.seatsHeld(guestId) < s.max_per_guest && this.eligibleWaiting(sessionId, s.max_per_guest, free) === 0) {
        this.run("INSERT INTO seat (guest_id, session_id, state, updated_at) VALUES (?, ?, 'confirmed', ?)", guestId, sessionId, now);
        if (compComes && free >= 2)
          this.run("INSERT INTO seat (guest_id, session_id, state, updated_at) VALUES (?, ?, 'confirmed', ?)", compComes.id, sessionId, now);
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

  /**
   * Guest leaves a seat, offer or waitlist. A guest who brought a +1 decides whether the +1
   * leaves too (`companion: 'leave'`, default) or keeps their seat (`'stay'`).
   */
  leave(guestId: string, sessionId: string, opts: { companion?: 'leave' | 'stay' } = {}): void {
    tx(this.db, () => {
      const seat = this.one('SELECT * FROM seat WHERE guest_id = ? AND session_id = ?', guestId, sessionId);
      if (!seat) return;
      const comp = this.companionOf(guestId);
      if (comp && (opts.companion ?? 'leave') === 'leave') {
        const cs = this.one('SELECT state FROM seat WHERE guest_id = ? AND session_id = ?', comp.id, sessionId);
        if (cs) {
          this.run('DELETE FROM seat WHERE guest_id = ? AND session_id = ?', comp.id, sessionId);
          dropClaims(this.db, comp.id, sessionId, this.now());
        }
      }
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
      const g = this.guest(guestId);
      if (g.companion_of && this.one("SELECT 1 FROM seat WHERE guest_id = ? AND session_id = ? AND state = 'offered'", g.companion_of, sessionId))
        throw new DomainError('forbidden', 'the guest who brings you answers this offer');
      const comp = this.companionOf(guestId);
      const compOffered = comp && this.one("SELECT 1 FROM seat WHERE guest_id = ? AND session_id = ? AND state = 'offered'", comp.id, sessionId);
      const x = this.session(sessionId);
      if (accept) {
        for (const id of [guestId, ...(compOffered ? [comp!.id] : [])])
          this.run("UPDATE seat SET state = 'confirmed', offer_expires = NULL, wait_pos = NULL, updated_at = ? WHERE guest_id = ? AND session_id = ?", this.now(), id, sessionId);
        this.notifyOrganizers(x.series_id, 'offer_accepted', { guestId, sessionId });
        return 'confirmed';
      }
      if (compOffered) this.run('DELETE FROM seat WHERE guest_id = ? AND session_id = ?', comp!.id, sessionId);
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
      const rows = this.all(
        "SELECT st.*, g.companion_of FROM seat st JOIN guest g ON g.id = st.guest_id WHERE st.state = 'offered' AND st.offer_expires <= ?",
        this.now(),
      );
      // A +1's offer belongs to the guest who brings them: it simply goes away.
      const isCompanionOffer = (e: Row) => e.companion_of && rows.some((r) => r.guest_id === e.companion_of && r.session_id === e.session_id);
      for (const e of rows.filter(isCompanionOffer)) this.run('DELETE FROM seat WHERE guest_id = ? AND session_id = ?', e.guest_id, e.session_id);
      const expired = rows.filter((e) => !isCompanionOffer(e));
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

  /** Waiting guests who could take the free seats now (at their max or a pair that doesn't fit: not counted). */
  private eligibleWaiting(sessionId: string, max: number, free = Infinity): number {
    return this.all("SELECT guest_id FROM seat WHERE session_id = ? AND state = 'waitlist'", sessionId).filter((w) => {
      if (this.seatsHeld(w.guest_id) >= max) return false;
      const comp = this.companionOf(w.guest_id);
      const pair = comp && !this.one('SELECT 1 FROM seat WHERE guest_id = ? AND session_id = ?', comp.id, sessionId);
      return !pair || free >= 2 || !!this.guest(w.guest_id).alone_ok;
    }).length;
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
    if (s.status !== 'open' && !x.final_at) return;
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
      // A pair waits together: offer two seats, or one if the guest would also come alone.
      const comp = this.companionOf(w.guest_id);
      const compComes = comp && !this.one('SELECT 1 FROM seat WHERE guest_id = ? AND session_id = ?', comp.id, sessionId) ? comp : null;
      const aloneOk = !!this.guest(w.guest_id).alone_ok;
      if (compComes && free < 2 && !aloneOk) continue; // keeps its place; someone smaller may get this seat
      this.run(
        "UPDATE seat SET state = 'offered', offer_expires = ?, updated_at = ? WHERE guest_id = ? AND session_id = ?",
        expires,
        this.now(),
        w.guest_id,
        sessionId,
      );
      free--;
      if (compComes && free >= 1) {
        this.run(
          "INSERT INTO seat (guest_id, session_id, state, offer_expires, updated_at) VALUES (?, ?, 'offered', ?, ?)",
          compComes.id,
          sessionId,
          expires,
          this.now(),
        );
        free--;
      }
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
    const guests = this.all(
      'SELECT id, name, manual, claimed_at, desired, above_divider, plus_one, companion_of, alone_ok, link_id FROM guest WHERE series_id = ? ORDER BY created_at',
      seriesId,
    );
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
          final: !!x.final_at,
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
        plusOne: !!g.plus_one,
        companionOf: g.companion_of ?? null,
        companionId: guests.find((c) => c.companion_of === g.id)?.id ?? null,
        aloneOk: !!g.alone_ok,
        linkId: g.link_id ?? null,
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
