// Who brings what: a template list per series, copied into each session's own list.
// Guests with a confirmed seat claim items (several people per item) or add their own.
import { type DB, tx } from '../db/db.ts';
import { DomainError } from './errors.ts';
import { newId } from './secrets.ts';

type Row = Record<string, any>;

const clean = (s: string | undefined, max: number, field: string, required = true) => {
  const v = (s ?? '').trim();
  if (required && !v) throw new DomainError('invalid', `${field} required`);
  if (v.length > max) throw new DomainError('invalid', `${field} too long (max ${max})`);
  return v;
};

/** Copy the series template into a (new) session. Used by SeriesService.addSession. */
export function copyTemplateInto(db: DB, seriesId: string, sessionId: string, now: string): void {
  const tpl = db.prepare('SELECT * FROM bring_template WHERE series_id = ? ORDER BY pos').all(seriesId) as Row[];
  for (const t of tpl)
    db.prepare('INSERT INTO bring_item (id, session_id, template_id, name, note, pos, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      newId(),
      sessionId,
      t.id,
      t.name,
      t.note,
      t.pos,
      now,
    );
}

/**
 * Release a guest's claims (all items of a session, or one item) and tell the organizers
 * in their digest which items that affects and which are now open.
 */
function release(db: DB, guestId: string, sessionId: string, now: string, itemId?: string): void {
  const rows = db
    .prepare(
      `SELECT i.id, i.name, x.series_id FROM bring_claim c JOIN bring_item i ON i.id = c.item_id JOIN session x ON x.id = i.session_id
       WHERE c.guest_id = ? AND i.session_id = ? ${itemId ? 'AND i.id = ?' : ''} ORDER BY i.pos`,
    )
    .all(...([guestId, sessionId, ...(itemId ? [itemId] : [])] as string[])) as Row[];
  if (!rows.length) return;
  for (const r of rows) db.prepare('DELETE FROM bring_claim WHERE item_id = ? AND guest_id = ?').run(r.id, guestId);
  const released = rows.map((r) => ({
    name: r.name as string,
    open: !db.prepare('SELECT 1 FROM bring_claim WHERE item_id = ?').get(r.id),
  }));
  db.prepare("INSERT INTO outbox (series_id, recipient, kind, payload, created_at) VALUES (?, 'organizers', 'items_released', ?, ?)").run(
    rows[0]!.series_id,
    JSON.stringify({ guestId, sessionId, released }),
    now,
  );
}

/** A guest no longer comes to a session: release what they claimed there. */
export function dropClaims(db: DB, guestId: string, sessionId: string, now = new Date().toISOString()): void {
  release(db, guestId, sessionId, now);
}

export class BringService {
  private db: DB;
  private clock: () => Date;
  constructor(db: DB, clock: () => Date = () => new Date()) {
    this.db = db;
    this.clock = clock;
  }
  private now = () => this.clock().toISOString();
  private all = (sql: string, ...p: any[]) => this.db.prepare(sql).all(...p) as Row[];
  private one = (sql: string, ...p: any[]) => this.db.prepare(sql).get(...p) as Row | undefined;
  private run = (sql: string, ...p: any[]) => this.db.prepare(sql).run(...p);

  /** Sessions that can still change: planned and not yet started. */
  private upcoming(seriesId: string): Row[] {
    return this.all("SELECT id FROM session WHERE series_id = ? AND status = 'planned' AND starts_at > ?", seriesId, this.now());
  }

  private item(itemId: string, seriesId: string): Row {
    const it = this.one(
      'SELECT i.*, x.series_id, x.status, x.starts_at FROM bring_item i JOIN session x ON x.id = i.session_id WHERE i.id = ?',
      itemId,
    );
    if (!it || it.series_id !== seriesId) throw new DomainError('not_found', 'item not found');
    return it;
  }

  private assertOpen(session: Row): void {
    if (session.status !== 'planned' || new Date(session.starts_at) <= this.clock()) throw new DomainError('closed', 'date is over');
  }

  private assertComing(guestId: string, sessionId: string): void {
    if (!this.one("SELECT 1 FROM seat WHERE guest_id = ? AND session_id = ? AND state = 'confirmed'", guestId, sessionId))
      throw new DomainError('forbidden', 'only guests coming to this date can do that');
  }

  // ───────────── template (organizers) ─────────────

  addTemplateItem(seriesId: string, name: string, note = ''): string {
    return tx(this.db, () => {
      name = clean(name, 60, 'name');
      note = clean(note, 120, 'note', false);
      const id = newId();
      const pos = ((this.one('SELECT MAX(pos) m FROM bring_template WHERE series_id = ?', seriesId)?.m as number) ?? -1) + 1;
      this.run('INSERT INTO bring_template (id, series_id, name, note, pos, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, seriesId, name, note, pos, this.now());
      // Also add to every upcoming date.
      for (const s of this.upcoming(seriesId)) {
        const p = ((this.one('SELECT MAX(pos) m FROM bring_item WHERE session_id = ?', s.id)?.m as number) ?? -1) + 1;
        this.run(
          'INSERT INTO bring_item (id, session_id, template_id, name, note, pos, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          newId(),
          s.id,
          id,
          name,
          note,
          p,
          this.now(),
        );
      }
      return id;
    });
  }

  removeTemplateItem(seriesId: string, templateId: string): void {
    tx(this.db, () => {
      if (!this.one('SELECT 1 FROM bring_template WHERE id = ? AND series_id = ?', templateId, seriesId)) throw new DomainError('not_found');
      // Remove from upcoming dates where nobody claimed it yet; claimed copies stay.
      for (const s of this.upcoming(seriesId))
        this.run(
          'DELETE FROM bring_item WHERE session_id = ? AND template_id = ? AND NOT EXISTS (SELECT 1 FROM bring_claim c WHERE c.item_id = bring_item.id)',
          s.id,
          templateId,
        );
      this.run('DELETE FROM bring_template WHERE id = ?', templateId);
    });
  }

  // ───────────── per-date items ─────────────

  /** Add an item to a date. `guestId` set = added by a guest (who then also claims it). */
  addItem(seriesId: string, sessionId: string, name: string, note = '', guestId: string | null = null): string {
    return tx(this.db, () => {
      const s = this.one('SELECT * FROM session WHERE id = ? AND series_id = ?', sessionId, seriesId);
      if (!s) throw new DomainError('not_found', 'session not found');
      this.assertOpen(s);
      if (guestId) this.assertComing(guestId, sessionId);
      name = clean(name, 60, 'name');
      note = clean(note, 120, 'note', false);
      const id = newId();
      const pos = ((this.one('SELECT MAX(pos) m FROM bring_item WHERE session_id = ?', sessionId)?.m as number) ?? -1) + 1;
      this.run(
        'INSERT INTO bring_item (id, session_id, name, note, pos, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id,
        sessionId,
        name,
        note,
        pos,
        guestId,
        this.now(),
      );
      if (guestId) this.run('INSERT INTO bring_claim (item_id, guest_id, created_at) VALUES (?, ?, ?)', id, guestId, this.now());
      return id;
    });
  }

  /** Organizers can remove any item; a guest only their own, and only while nobody else claimed it. */
  removeItem(seriesId: string, itemId: string, guestId: string | null = null): void {
    tx(this.db, () => {
      const it = this.item(itemId, seriesId);
      if (guestId) {
        if (it.added_by !== guestId) throw new DomainError('forbidden', 'not your item');
        if (this.one('SELECT 1 FROM bring_claim WHERE item_id = ? AND guest_id != ?', itemId, guestId))
          throw new DomainError('closed', 'others are bringing this too');
      }
      this.run('DELETE FROM bring_item WHERE id = ?', itemId);
    });
  }

  updateItem(seriesId: string, itemId: string, name: string, note = ''): void {
    this.item(itemId, seriesId);
    this.run('UPDATE bring_item SET name = ?, note = ? WHERE id = ?', clean(name, 60, 'name'), clean(note, 120, 'note', false), itemId);
  }

  /** "I'll bring this" (also used by organizers on behalf of a guest). */
  claim(seriesId: string, itemId: string, guestId: string, note = ''): void {
    tx(this.db, () => {
      const it = this.item(itemId, seriesId);
      this.assertOpen(it);
      this.assertComing(guestId, it.session_id);
      this.run(
        `INSERT INTO bring_claim (item_id, guest_id, note, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (item_id, guest_id) DO UPDATE SET note = excluded.note`,
        itemId,
        guestId,
        clean(note, 80, 'note', false),
        this.now(),
      );
    });
  }

  /** `byGuest`: the guest released it themselves → organizers hear about it in their digest. */
  unclaim(seriesId: string, itemId: string, guestId: string, byGuest = false): void {
    tx(this.db, () => {
      const it = this.item(itemId, seriesId);
      if (byGuest) release(this.db, guestId, it.session_id, this.now(), itemId);
      else this.run('DELETE FROM bring_claim WHERE item_id = ? AND guest_id = ?', itemId, guestId);
    });
  }

  // ───────────── views ─────────────

  view(seriesId: string) {
    const template = this.all('SELECT id, name, note FROM bring_template WHERE series_id = ? ORDER BY pos', seriesId);
    const items = this.all(
      `SELECT i.id, i.session_id, i.name, i.note, i.added_by FROM bring_item i JOIN session x ON x.id = i.session_id
       WHERE x.series_id = ? ORDER BY i.session_id, i.pos`,
      seriesId,
    );
    const claims = this.all(
      `SELECT c.item_id, c.guest_id, c.note FROM bring_claim c JOIN bring_item i ON i.id = c.item_id JOIN session x ON x.id = i.session_id
       WHERE x.series_id = ? ORDER BY c.created_at`,
      seriesId,
    );
    const sessions: Record<string, any[]> = {};
    for (const i of items)
      (sessions[i.session_id] ??= []).push({
        id: i.id,
        name: i.name,
        note: i.note,
        addedBy: i.added_by,
        claims: claims.filter((c) => c.item_id === i.id).map((c) => ({ guestId: c.guest_id, note: c.note })),
      });
    return { template, sessions };
  }

  /** Item names a guest brings to a session (for the reminder). */
  itemsOf(guestId: string, sessionId: string): string[] {
    return this.all(
      'SELECT i.name FROM bring_claim c JOIN bring_item i ON i.id = c.item_id WHERE c.guest_id = ? AND i.session_id = ? ORDER BY i.pos',
      guestId,
      sessionId,
    ).map((r) => r.name as string);
  }
}
