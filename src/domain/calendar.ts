// Organizer calendar feed (iCalendar): every date of every event with its current state.
import type { SeriesService } from './service.ts';
import { asLang, type Lang } from '../notify/messages.ts';

type L = {
  cal: string;
  interested: (n: number) => string;
  cancelled: string;
  dropped: string;
  state: Record<string, string>;
  fixed: string;
  guests: string;
  offered: string;
  waitlist: string;
  want: string;
  ifNeeded: string;
  bring: (n: number, total: number) => string;
  open: string;
  plusOf: string;
  page: string;
  notes: string;
};

const T: Record<Lang, L> = {
  en: {
    cal: 'Party Planner',
    interested: (n) => `${n} interested`,
    cancelled: 'cancelled',
    dropped: 'not taking place',
    state: { preferences: 'Preference round', review: 'Line-up in review', open: 'Booking open', finished: 'Finished' },
    fixed: 'Line-up fixed',
    guests: 'Guests',
    offered: 'Seat offered to',
    waitlist: 'Waitlist',
    want: 'Want',
    ifNeeded: 'If needed',
    bring: (n, t) => `Who brings what: ${n} of ${t} covered`,
    open: 'open',
    plusOf: '+1',
    page: 'Organizer page',
    notes: 'Arrival notes',
  },
  de: {
    cal: 'Party Planner',
    interested: (n) => `${n} interessiert`,
    cancelled: 'abgesagt',
    dropped: 'findet nicht statt',
    state: { preferences: 'Wunschrunde', review: 'Einteilung in Prüfung', open: 'Buchung offen', finished: 'Abgeschlossen' },
    fixed: 'Einteilung fixiert',
    guests: 'Gäste',
    offered: 'Platz angeboten an',
    waitlist: 'Warteliste',
    want: 'Wunsch',
    ifNeeded: 'Wenn nötig',
    bring: (n, t) => `Wer bringt was: ${n} von ${t} abgedeckt`,
    open: 'offen',
    plusOf: '+1',
    page: 'Organisationsseite',
    notes: 'Hinweise zur Anreise',
  },
  gsw: {
    cal: 'Party Planner',
    interested: (n) => `${n} interessiert`,
    cancelled: 'abgseit',
    dropped: 'findet nöd statt',
    state: { preferences: 'Wunschrundi', review: 'Iiteilig i de Prüefig', open: 'Buechig offe', finished: 'Fertig' },
    fixed: 'Iiteilig fixiert',
    guests: 'Gescht',
    offered: 'Platz aabotte a',
    waitlist: 'Warteliste',
    want: 'Wunsch',
    ifNeeded: 'Wänns nötig isch',
    bring: (n, t) => `Wer bringt was: ${n} vo ${t} abdeckt`,
    open: 'offe',
    plusOf: '+1',
    page: 'Organisationssiite',
    notes: 'Hiwiis zur Aareis',
  },
  fr: {
    cal: 'Party Planner',
    interested: (n) => `${n} intéressé·es`,
    cancelled: 'annulé',
    dropped: 'n’a pas lieu',
    state: { preferences: 'Tour des préférences', review: 'Répartition en vérification', open: 'Réservations ouvertes', finished: 'Terminé' },
    fixed: 'Répartition fixée',
    guests: 'Invité·es',
    offered: 'Place proposée à',
    waitlist: 'Liste d’attente',
    want: 'Souhaitée',
    ifNeeded: 'Si besoin',
    bring: (n, t) => `Qui apporte quoi : ${n} sur ${t} couverts`,
    open: 'ouvert',
    plusOf: '+1',
    page: 'Page d’organisation',
    notes: 'Indications d’accès',
  },
  it: {
    cal: 'Party Planner',
    interested: (n) => `${n} interessati`,
    cancelled: 'annullata',
    dropped: 'non ha luogo',
    state: { preferences: 'Raccolta preferenze', review: 'Suddivisione in verifica', open: 'Prenotazioni aperte', finished: 'Concluso' },
    fixed: 'Suddivisione fissata',
    guests: 'Ospiti',
    offered: 'Posto offerto a',
    waitlist: 'Lista d’attesa',
    want: 'Desiderata',
    ifNeeded: 'Se serve',
    bring: (n, t) => `Chi porta cosa: ${n} su ${t} coperti`,
    open: 'aperto',
    plusOf: '+1',
    page: 'Pagina organizzazione',
    notes: 'Indicazioni per arrivare',
  },
};

const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
export const icsText = (s: string) => s.replace(/[\;,]/g, (c) => '\\' + c).replace(/\r?\n/g, '\\n');

/** Fold lines at 75 bytes (continuation lines start with a space), as RFC 5545 requires. */
export function icsFold(line: string): string {
  const out: string[] = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > 74) {
      out.push(cur);
      cur = ' ';
    }
    cur += ch;
  }
  out.push(cur);
  return out.join('\r\n');
}

/** The organizer feed: one VEVENT per date (cancelled and dropped dates marked as such). */
export function organizerFeed(svc: SeriesService, opts: { lang?: string; baseUrl: string; now?: Date }): string {
  const lang = asLang(opts.lang);
  const l = T[lang];
  const now = stamp((opts.now ?? new Date()).toISOString());
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//party-planner//organizer feed//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsText(l.cal)}`,
    'X-WR-TIMEZONE:Europe/Zurich',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ];

  for (const row of svc.listSeries()) {
    const v = svc.view(row.id as string);
    const all = svc.allSessions(v.series.id);
    const bring = svc.bring.view(v.series.id);
    const loc = svc.location(v.series.id);
    const name = (id: string) => {
      const g = v.guests.find((x) => x.id === id);
      return g ? (g.companionOf ? `${g.name} (${l.plusOf})` : g.name) : '?';
    };
    const page = `${opts.baseUrl}/admin/s/${encodeURIComponent(v.series.id)}`;

    for (const x of all) {
      const s = v.sessions.find((q) => q.id === x.id); // undefined for cancelled dates
      const decided = !!s && (s.final || v.series.status === 'open' || v.series.status === 'finished');
      let summary: string;
      let status: string;
      const desc: string[] = [];
      if (x.status === 'cancelled' || x.status === 'dropped') {
        status = 'CANCELLED';
        summary = `✕ ${v.series.title} (${x.status === 'cancelled' ? l.cancelled : l.dropped})`;
      } else if (decided) {
        status = 'CONFIRMED';
        summary = `${v.series.title} · ${s!.confirmed.length}/${s!.capacity}`;
        desc.push(s!.final && v.series.status !== 'open' ? l.fixed : l.state[v.series.status]!);
        if (s!.confirmed.length) desc.push(`${l.guests}: ${s!.confirmed.map(name).join(', ')}`);
        if (s!.offered.length) desc.push(`${l.offered}: ${s!.offered.map((o) => name(o.guestId)).join(', ')}`);
        if (s!.waitlist.length) desc.push(`${l.waitlist}: ${s!.waitlist.map(name).join(', ')}`);
      } else {
        status = 'TENTATIVE';
        const want = v.guests.filter((g) => g.ranking.some((r) => r.sessionId === x.id && !r.ifNeeded));
        const maybe = v.guests.filter((g) => g.ranking.some((r) => r.sessionId === x.id && r.ifNeeded));
        const count = (gs: typeof want) => gs.length + gs.filter((g) => g.companionId).length;
        summary = `? ${v.series.title} · ${l.interested(count(want) + count(maybe))}`;
        desc.push(l.state[v.series.status]!);
        if (want.length) desc.push(`${l.want}: ${want.map((g) => (g.companionId ? `${g.name} +1` : g.name)).join(', ')}`);
        if (maybe.length) desc.push(`${l.ifNeeded}: ${maybe.map((g) => (g.companionId ? `${g.name} +1` : g.name)).join(', ')}`);
      }
      const items = bring.sessions[x.id] ?? [];
      if (status !== 'CANCELLED' && items.length) {
        const open = items.filter((i) => !i.claims.length).map((i) => i.name);
        desc.push(l.bring(items.length - open.length, items.length) + (open.length ? ` – ${l.open}: ${open.join(', ')}` : ''));
      }
      if (loc.notes && status !== 'CANCELLED') desc.push(`${l.notes}: ${loc.notes}`);
      desc.push(`${l.page}: ${page}`);

      lines.push(
        'BEGIN:VEVENT',
        `UID:${x.id}@party-planner`,
        `DTSTAMP:${now}`,
        `DTSTART:${stamp(x.starts_at)}`,
        `DTEND:${stamp(x.ends_at)}`,
        `SUMMARY:${icsText(summary)}`,
        `STATUS:${status}`,
        `DESCRIPTION:${icsText(desc.join('\n'))}`,
        ...(loc.address ? [`LOCATION:${icsText(loc.address.replace(/\s*\n\s*/g, ', '))}`] : []),
        `URL:${page}`,
        'END:VEVENT',
      );
    }
  }
  lines.push('END:VCALENDAR');
  return lines.map(icsFold).join('\r\n') + '\r\n';
}
