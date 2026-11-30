import { locale, getLang } from './i18n.js';

export const TZ = 'Europe/Zurich';

const fmt = (opts) => new Intl.DateTimeFormat(locale(), { timeZone: TZ, ...opts });

/** "Sat 12 Dec, 14:00–18:00" in Zurich time. */
export function fmtRange(startIso, endIso) {
  const s = new Date(startIso);
  const e = new Date(endIso);
  const day = fmt({ weekday: 'short', day: 'numeric', month: 'short' });
  const time = fmt({ hour: '2-digit', minute: '2-digit' });
  const sameDay = day.format(s) === day.format(e);
  return sameDay
    ? `${day.format(s)}, ${time.format(s)}–${time.format(e)}`
    : `${day.format(s)} ${time.format(s)} – ${day.format(e)} ${time.format(e)}`;
}

export const fmtDateTime = (iso) =>
  fmt({ weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

/** "in 5 hours" / "in 2 days" */
export function fmtRelative(iso, now = Date.now()) {
  const diff = new Date(iso).getTime() - now;
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  const abs = Math.abs(diff);
  if (abs < 3_600_000) return rtf.format(Math.round(diff / 60_000), 'minute');
  if (abs < 172_800_000) return rtf.format(Math.round(diff / 3_600_000), 'hour');
  return rtf.format(Math.round(diff / 86_400_000), 'day');
}

/** Offset of Zurich from UTC at the given instant, in ms. */
function offset(ts) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: TZ,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(new Date(ts))
      .map((x) => [x.type, x.value]),
  );
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ts;
}

/** Zurich wall-clock "2027-02-01" + "18:30" → UTC ISO string. */
export function zurichToIso(date, time) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  let ts = wall;
  for (let i = 0; i < 3; i++) ts = wall - offset(ts);
  return new Date(ts).toISOString();
}

/** UTC ISO → Zurich { date: "YYYY-MM-DD", time: "HH:MM" } for form inputs. */
export function isoToZurich(iso) {
  const ts = new Date(iso).getTime() + offset(new Date(iso).getTime());
  const s = new Date(ts).toISOString();
  return { date: s.slice(0, 10), time: s.slice(11, 16) };
}

export { getLang };
