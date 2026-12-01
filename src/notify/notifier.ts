import webpush from 'web-push';
import { type DB, tx } from '../db/db.ts';
import { DomainError } from '../domain/errors.ts';
import { asLang, fill, fmtDate, isKind, messages, SILENT_ORGANIZER, URGENT_ORGANIZER, type Lang } from './messages.ts';

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}
export interface Subscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}
/** Sends one push. 'gone' = subscription no longer valid and should be removed. */
export type PushSender = (sub: Subscription, payload: PushPayload) => Promise<'ok' | 'gone' | 'error'>;

export type Target = { guestId: string } | { cohostId: string } | { owner: true };
const holderOf = (t: Target) => ('guestId' in t ? `g:${t.guestId}` : 'cohostId' in t ? `c:${t.cohostId}` : 'owner');

type Row = Record<string, any>;
const HOUR = 3_600_000;

/**
 * Push endpoints must belong to a known browser push service. Without this check a guest
 * could make the server send requests to arbitrary (internal) URLs.
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];
export function isPushEndpoint(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

export function webPushSender(v: { publicKey: string; privateKey: string; subject: string }, log = console): PushSender {
  webpush.setVapidDetails(v.subject, v.publicKey, v.privateKey);
  return async (sub, payload) => {
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), {
        TTL: 24 * 3600,
      });
      return 'ok';
    } catch (e: any) {
      if (e?.statusCode === 404 || e?.statusCode === 410) return 'gone';
      log.error?.(`push failed: ${e?.statusCode ?? ''} ${e?.message ?? e}`);
      return 'error';
    }
  };
}

export class Notifier {
  private db: DB;
  private clock: () => Date;
  private send: PushSender | null;
  private digestMs: number;

  constructor(db: DB, opts: { clock?: () => Date; send?: PushSender | null; digestMinutes?: number } = {}) {
    this.db = db;
    this.clock = opts.clock ?? (() => new Date());
    this.send = opts.send ?? null;
    this.digestMs = (opts.digestMinutes ?? 30) * 60_000;
  }

  private now = () => this.clock().toISOString();
  private all = (sql: string, ...p: any[]) => this.db.prepare(sql).all(...p) as Row[];
  private one = (sql: string, ...p: any[]) => this.db.prepare(sql).get(...p) as Row | undefined;
  private run = (sql: string, ...p: any[]) => this.db.prepare(sql).run(...p);

  // ───────────────────────── subscriptions ─────────────────────────

  subscribe(target: Target, sub: { endpoint: string; keys: { p256dh: string; auth: string } }, lang: string): void {
    if (!isPushEndpoint(sub.endpoint)) throw new DomainError('invalid', 'unsupported push service');
    const guestId = 'guestId' in target ? target.guestId : null;
    const cohostId = 'cohostId' in target ? target.cohostId : null;
    this.run(
      `INSERT INTO push_subscription (endpoint, holder, p256dh, auth, guest_id, cohost_id, owner, lang, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (endpoint, holder) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, lang = excluded.lang`,
      sub.endpoint,
      holderOf(target),
      sub.keys.p256dh,
      sub.keys.auth,
      guestId,
      cohostId,
      'owner' in target ? 1 : 0,
      asLang(lang),
      this.now(),
    );
    // Keys may have rotated: keep all roles of this device in sync.
    this.run('UPDATE push_subscription SET p256dh = ?, auth = ? WHERE endpoint = ?', sub.keys.p256dh, sub.keys.auth, sub.endpoint);
  }

  unsubscribe(target: Target, endpoint: string): void {
    this.run('DELETE FROM push_subscription WHERE endpoint = ? AND holder = ?', endpoint, holderOf(target));
  }

  isSubscribed(target: Target, endpoint: string): boolean {
    return !!this.one('SELECT 1 FROM push_subscription WHERE endpoint = ? AND holder = ?', endpoint, holderOf(target));
  }

  /** Number of devices with notifications on, per guest of a series. */
  guestDeviceCounts(seriesId: string): Record<string, number> {
    const rows = this.all(
      'SELECT p.guest_id, COUNT(*) n FROM push_subscription p JOIN guest g ON g.id = p.guest_id WHERE g.series_id = ? GROUP BY p.guest_id',
      seriesId,
    );
    return Object.fromEntries(rows.map((r) => [r.guest_id, Number(r.n)]));
  }

  /**
   * Send a message to guests right away (not via the outbox).
   * Returns per guest how many devices it reached (0 = notifications off or not deliverable).
   */
  async sendMessage(seriesId: string, guestIds: string[], text: string): Promise<Record<string, number>> {
    const series = this.one('SELECT title FROM series WHERE id = ?', seriesId);
    const result: Record<string, number> = {};
    for (const guestId of guestIds) {
      const guest = this.one('SELECT lang FROM guest WHERE id = ?', guestId);
      const subs = this.all('SELECT * FROM push_subscription WHERE guest_id = ?', guestId);
      if (!guest || !subs.length) {
        result[guestId] = 0;
        continue;
      }
      const t = messages[asLang(guest.lang)].organizer_message;
      const v = { series: series?.title ?? '', text };
      result[guestId] = await this.deliver(subs, {
        title: fill(t.title, v),
        body: fill(t.body, v),
        url: `/g?s=${encodeURIComponent(seriesId)}`,
        tag: `message:${seriesId}:${Date.now()}`,
      });
    }
    return result;
  }

  /** Send a test notification to one device for one role. Returns true if the push service accepted it. */
  async sendTest(target: Target, endpoint: string, url: string): Promise<boolean> {
    const sub = this.one('SELECT * FROM push_subscription WHERE endpoint = ? AND holder = ?', endpoint, holderOf(target));
    if (!sub) throw new DomainError('not_found', 'notifications are not on for this device');
    const t = messages[asLang(sub.lang)].test;
    return (await this.deliver([sub], { title: t.title, body: t.body, url, tag: `test:${Date.now()}` })) > 0;
  }

  // ───────────────────────── reminders ─────────────────────────

  /** Queue due reminders into the outbox (each only once). Returns how many were queued. */
  queueReminders(): number {
    return tx(this.db, () => {
      const now = this.clock().getTime();
      const iso = (ms: number) => new Date(ms).toISOString();
      let n = 0;
      const queue = (key: string, seriesId: string, guestId: string, kind: string, payload: object) => {
        if (this.run('INSERT OR IGNORE INTO reminder_sent (key, created_at) VALUES (?, ?)', key, this.now()).changes === 0) return;
        this.run(
          "INSERT INTO outbox (series_id, recipient, guest_id, kind, payload, created_at) VALUES (?, 'guest', ?, ?, ?, ?)",
          seriesId,
          guestId,
          kind,
          JSON.stringify(payload),
          this.now(),
        );
        n++;
      };
      const reachable = '(g.manual = 0 OR g.claimed_at IS NOT NULL)';

      // Preferences missing, deadline within 2 days.
      for (const r of this.all(
        `SELECT g.id guest_id, s.id series_id, s.deadline FROM guest g JOIN series s ON s.id = g.series_id
         WHERE s.status = 'preferences' AND s.deadline > ? AND s.deadline <= ? AND ${reachable}
           AND NOT EXISTS (SELECT 1 FROM ranking r WHERE r.guest_id = g.id)`,
        iso(now),
        iso(now + 48 * HOUR),
      ))
        queue(`deadline:${r.guest_id}:${r.deadline}`, r.series_id, r.guest_id, 'deadline_reminder', { until: r.deadline });

      // Seat offer expires within 2h (only if the offer window was longer than 3h).
      for (const r of this.all(
        `SELECT st.guest_id, st.session_id, st.offer_expires, x.series_id FROM seat st
         JOIN session x ON x.id = st.session_id JOIN guest g ON g.id = st.guest_id
         WHERE st.state = 'offered' AND st.offer_expires > ? AND st.offer_expires <= ? AND ${reachable}`,
        iso(now),
        iso(now + 2 * HOUR),
      )) {
        const offeredAt = this.one('SELECT updated_at FROM seat WHERE guest_id = ? AND session_id = ?', r.guest_id, r.session_id)!.updated_at;
        if (new Date(r.offer_expires).getTime() - new Date(offeredAt).getTime() <= 3 * HOUR) continue;
        queue(`offer:${r.guest_id}:${r.session_id}:${r.offer_expires}`, r.series_id, r.guest_id, 'offer_reminder', {
          sessionId: r.session_id,
          expires: r.offer_expires,
        });
      }

      // Session starts within 24h.
      for (const r of this.all(
        `SELECT st.guest_id, st.session_id, x.series_id FROM seat st
         JOIN session x ON x.id = st.session_id JOIN guest g ON g.id = st.guest_id
         WHERE st.state = 'confirmed' AND x.status = 'planned' AND x.starts_at > ? AND x.starts_at <= ? AND ${reachable}`,
        iso(now),
        iso(now + 24 * HOUR),
      ))
        queue(`session:${r.guest_id}:${r.session_id}`, r.series_id, r.guest_id, 'session_reminder', { sessionId: r.session_id });

      return n;
    });
  }

  // ───────────────────────── sending ─────────────────────────

  /** Send pending outbox entries. Organizer updates are bundled per series into a digest. */
  async flush(): Promise<{ sent: number }> {
    const pending = this.all(
      'SELECT o.*, s.title FROM outbox o JOIN series s ON s.id = o.series_id WHERE o.sent_at IS NULL ORDER BY o.id',
    );
    let sent = 0;
    const done = (ids: number[]) => {
      for (const id of ids) this.run('UPDATE outbox SET sent_at = ? WHERE id = ?', this.now(), id);
    };

    // Guests
    for (const o of pending.filter((p) => p.recipient === 'guest')) {
      const guest = this.one('SELECT lang FROM guest WHERE id = ?', o.guest_id);
      const subs = this.all('SELECT * FROM push_subscription WHERE guest_id = ?', o.guest_id);
      if (guest && subs.length) {
        const lang = asLang(guest.lang);
        const msg = this.render(o, lang);
        if (msg) sent += await this.deliver(subs, { ...msg, url: `/g?s=${encodeURIComponent(o.series_id)}`, tag: `${o.kind}:${o.series_id}` });
      }
      done([o.id]);
    }

    // Organizers
    const org = pending.filter((p) => p.recipient === 'organizers');
    const bySeries = new Map<string, Row[]>();
    for (const o of org) bySeries.set(o.series_id, [...(bySeries.get(o.series_id) ?? []), o]);
    for (const [seriesId, rows] of bySeries) {
      const subs = this.organizerSubs(seriesId);
      done(rows.filter((o) => SILENT_ORGANIZER.has(o.kind)).map((o) => o.id));
      for (const o of rows.filter((r) => URGENT_ORGANIZER.has(r.kind))) {
        for (const s of subs) {
          const msg = this.render(o, asLang(s.lang));
          if (msg) sent += await this.deliver([s], { ...msg, url: this.organizerUrl(s, seriesId), tag: `${o.kind}:${seriesId}` });
        }
        done([o.id]);
      }
      const batch = rows.filter((r) => !SILENT_ORGANIZER.has(r.kind) && !URGENT_ORGANIZER.has(r.kind));
      if (!batch.length) continue;
      const oldest = Math.min(...batch.map((b) => new Date(b.created_at).getTime()));
      if (this.clock().getTime() - oldest < this.digestMs) continue; // wait to bundle more
      for (const s of subs) {
        const msg = this.digest(batch, asLang(s.lang));
        if (msg) sent += await this.deliver([s], { ...msg, url: this.organizerUrl(s, seriesId), tag: `digest:${seriesId}` });
      }
      done(batch.map((b) => b.id));
    }
    return { sent };
  }

  private organizerSubs(seriesId: string): Row[] {
    return this.all(
      `SELECT p.* FROM push_subscription p LEFT JOIN cohost c ON c.id = p.cohost_id
       WHERE p.owner = 1 OR (c.series_id = ? AND c.revoked_at IS NULL)`,
      seriesId,
    );
  }

  private organizerUrl(sub: Row, seriesId: string): string {
    return sub.owner ? `/admin/s/${encodeURIComponent(seriesId)}` : `/h?s=${encodeURIComponent(seriesId)}`;
  }

  private async deliver(subs: Row[], payload: PushPayload): Promise<number> {
    if (!this.send) return 0;
    let n = 0;
    for (const s of subs) {
      const r = await this.send({ endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth }, payload);
      if (r === 'ok') n++;
      if (r === 'gone') this.run('DELETE FROM push_subscription WHERE endpoint = ?', s.endpoint);
    }
    return n;
  }

  private vars(o: Row, lang: Lang): Record<string, string> {
    const p = JSON.parse(o.payload || '{}');
    const session = p.sessionId ? this.one('SELECT starts_at FROM session WHERE id = ?', p.sessionId) : undefined;
    const name = p.name ?? (p.guestId ? this.one('SELECT name FROM guest WHERE id = ?', p.guestId)?.name : undefined);
    const until = p.expires ?? p.until;
    // Released items (organizer digest): "Dessert (now open), Wine".
    const released = Array.isArray(p.released)
      ? (p.released as { name: string; open: boolean }[]).map((r) => (r.open ? `${r.name} (${messages[lang].nowOpen})` : r.name)).join(', ')
      : '';
    const items = released ||
      (o.guest_id && p.sessionId
        ? this.all(
            'SELECT i.name FROM bring_claim c JOIN bring_item i ON i.id = c.item_id WHERE c.guest_id = ? AND i.session_id = ? ORDER BY i.pos',
            o.guest_id,
            p.sessionId,
          )
            .map((r) => r.name)
            .join(', ')
        : '');
    return {
      items,
      host: p.hostName ?? '',
      series: o.title,
      date: session ? fmtDate(session.starts_at, lang) : '',
      until: until ? fmtDate(until, lang) : '',
      name: name ?? '?',
    };
  }

  private render(o: Row, lang: Lang): { title: string; body: string } | null {
    if (!isKind(o.kind)) return null;
    const v = this.vars(o, lang);
    // Day-before reminder mentions what the guest is bringing.
    const kind = o.kind === 'session_reminder' && v.items ? 'session_reminder_bring' : o.kind;
    const t = messages[lang][kind];
    return { title: fill(t.title, v), body: fill(t.body, v) };
  }

  private digest(rows: Row[], lang: Lang): { title: string; body: string } | null {
    const m = messages[lang];
    const lines: string[] = [];
    for (const o of rows) {
      const tpl = m.lines[o.kind];
      if (!tpl) continue;
      const line = fill(tpl, this.vars(o, lang));
      if (!lines.includes(line)) lines.push(line); // e.g. several preference edits by the same guest
    }
    if (!lines.length) return null;
    const shown = lines.slice(0, 6);
    if (lines.length > 6) shown.push(fill(m.more, { n: lines.length - 6 }));
    return { title: fill(m.digestTitle, { series: rows[0]!.title, n: lines.length }), body: shown.join('\n') };
  }
}
