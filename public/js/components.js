import { html, useState, useEffect, useCallback } from './lib.js';
import { t, LANGS, getLang, errorText } from './i18n.js';
import { fmtRange } from './time.js';
import { Logo } from './art.js';
import { QrCode } from './qr.js';
import { pushState, enablePush, disablePush, sendTestPush, onPushChanged, nudgeSnoozed, snoozeNudge } from './push.js';

// ───────────────────────── layout ─────────────────────────

/** Round "beta" sticker next to the app name; tap for a short explanation. */
function BetaSticker() {
  const [open, setOpen] = useState(false);
  return html`
    <button class="beta-sticker" aria-expanded=${open} aria-label=${t('beta.label')} onClick=${() => setOpen(!open)}>beta</button>
    ${open &&
    html`<div class="beta-note" role="status">
      <p>${t('beta.text')}</p>
      <button class="link small" onClick=${() => setOpen(false)}>${t('common.close')}</button>
    </div>`}
  `;
}

/**
 * Browser tab title "<title> · Party Planner" (or `docTitle`), and the name iPhones suggest
 * when the page is added to the home screen (the event name on event pages).
 */
export function usePageTitle(docTitle, homeName) {
  useEffect(() => {
    document.title = docTitle || t('app.name');
    const meta = document.querySelector('meta[name="apple-mobile-web-app-title"]');
    if (meta) meta.setAttribute('content', (homeName || 'Party').slice(0, 30));
  }, [docTitle, homeName]);
}

export function Layout({ title, onLang, children, art, docTitle, homeName, headerExtra }) {
  usePageTitle(docTitle ?? (title ? `${title} · ${t('app.name')}` : t('app.name')), homeName);
  return html`
    <header class="top">
      <span class="brand-wrap"><a class="brand" href="/"><${Logo} /> ${t('app.name')}</a><${BetaSticker} />${headerExtra}</span>
      <select class="lang" aria-label=${t('lang.label')} value=${getLang()} onChange=${(e) => onLang(e.target.value)}>
        ${LANGS.map(([k, label]) => html`<option value=${k}>${label}</option>`)}
      </select>
    </header>
    <main>
      ${art}
      ${title && html`<h1>${title}</h1>`}
      ${children}
    </main>
  `;
}

export const Loading = () => html`<p class="muted">${t('common.loading')}</p>`;

export function ErrorBox({ error }) {
  if (!error) return null;
  return html`<p class="error" role="alert">${errorText(error)}</p>`;
}

/** Load data and expose run() for actions that reload afterwards and show errors. */
export function useData(loader, deps = []) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const reload = useCallback(async () => {
    try {
      setData(await loader());
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, deps);
  useEffect(() => {
    reload();
  }, [reload]);
  const run = async (fn, { reload: again = true } = {}) => {
    setBusy(true);
    try {
      const r = await fn();
      if (again) await reload();
      setError(null);
      return r;
    } catch (e) {
      setError(e);
      throw e;
    } finally {
      setBusy(false);
    }
  };
  return { data, error, busy, reload, run, setError };
}

export function Section({ title, children, open = true, id }) {
  return html`
    <details class="section" open=${open} id=${id}>
      <summary><h2>${title}</h2></summary>
      <div class="section-body">${children}</div>
    </details>
  `;
}

export function StatusBadge({ status }) {
  return html`<span class=${'badge badge-' + status}>${t('status.' + status)}</span>`;
}

export function Chip({ children, kind = '', onRemove, title }) {
  return html`<span class=${'chip ' + kind} title=${title}>
    ${children}
    ${onRemove && html`<button class="chip-x" aria-label=${t('common.remove')} onClick=${onRemove}>×</button>`}
  </span>`;
}

// ───────────────────────── links ─────────────────────────

export function CopyLink({ url, label, note, qr = false, printUrl }) {
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      prompt(t('link.copyManually'), url);
    }
  };
  const share = () => navigator.share({ url, title: label }).catch(() => {});
  return html`
    <div class="copylink">
      ${label && html`<div class="copylink-label">${label}</div>`}
      <input readonly value=${url} onFocus=${(e) => e.target.select()} />
      <div class="row">
        <button onClick=${copy}>${copied ? t('link.copied') : t('link.copy')}</button>
        ${navigator.share && html`<button class="secondary" onClick=${share}>${t('link.share')}</button>`}
        ${qr && html`<button class="secondary" aria-expanded=${showQr} onClick=${() => setShowQr(!showQr)}>${showQr ? t('link.hideQr') : t('link.qr')}</button>`}
        ${printUrl && html`<a class="button-link secondary" href=${printUrl} target="_blank" rel="noopener">${t('link.print')}</a>`}
      </div>
      ${showQr && html`<div class="qr-box"><${QrCode} url=${url} label=${label} /><p class="muted small">${t('link.qrHint')}</p></div>`}
      ${note && html`<p class="muted small">${note}</p>`}
    </div>
  `;
}

export const linkFor = {
  join: (seriesId, secret) => `${location.origin}/e/${encodeURIComponent(seriesId)}#${encodeURIComponent(secret)}`,
  guest: (secret) => `${location.origin}/g#${encodeURIComponent(secret)}`,
  cohost: (secret) => `${location.origin}/h#${encodeURIComponent(secret)}`,
  print: (seriesId, secret) => `${location.origin}/p/${encodeURIComponent(seriesId)}#${encodeURIComponent(secret)}`,
};

// ───────────────────────── sessions ─────────────────────────

export function sessionLabel(s) {
  return fmtRange(s.startsAt, s.endsAt);
}

export const plannedSessions = (view) => view.sessions.filter((s) => s.status === 'planned');

// ───────────────────────── ranking editor ─────────────────────────

/**
 * Controlled editor for { ranking: [{sessionId, comment}], aboveDivider, desired, wishes }.
 * Tap-based (no drag and drop) so it works well on phones.
 */
export function RankingEditor({ sessions, value, onChange, maxPerGuest, guests = [], meId, minDesired = 1 }) {
  const { ranking, aboveDivider, desired, wishes = [] } = value;
  const byId = Object.fromEntries(sessions.map((s) => [s.id, s]));
  const ranked = ranking.filter((r) => byId[r.sessionId]);
  const unranked = sessions.filter((s) => !ranked.some((r) => r.sessionId === s.id));
  const [commentOpen, setCommentOpen] = useState(null);
  const set = (patch) => onChange({ ranking: ranked, aboveDivider: Math.min(aboveDivider, ranked.length), desired, wishes, ...patch });

  const move = (i, dir) => {
    const r = [...ranked];
    let div = Math.min(aboveDivider, r.length);
    // Crossing the divider changes divider position instead of swapping.
    if (dir < 0 && i === div) return set({ aboveDivider: div + 1 });
    if (dir > 0 && i === div - 1) return set({ aboveDivider: div - 1 });
    const j = i + dir;
    if (j < 0 || j >= r.length) return;
    [r[i], r[j]] = [r[j], r[i]];
    set({ ranking: r });
  };
  const remove = (i) => {
    const r = ranked.filter((_, k) => k !== i);
    set({ ranking: r, aboveDivider: i < aboveDivider ? aboveDivider - 1 : aboveDivider });
  };
  const add = (sessionId, wanted) => {
    const div = Math.min(aboveDivider, ranked.length);
    if (wanted) {
      const r = [...ranked];
      r.splice(div, 0, { sessionId, comment: '' });
      set({ ranking: r, aboveDivider: div + 1 });
    } else set({ ranking: [...ranked, { sessionId, comment: '' }] });
  };
  const setComment = (i, comment) => set({ ranking: ranked.map((r, k) => (k === i ? { ...r, comment } : r)) });
  const moveDivider = (dir) => set({ aboveDivider: Math.max(0, Math.min(ranked.length, aboveDivider + dir)) });
  const toggleWish = (id) => set({ wishes: wishes.includes(id) ? wishes.filter((w) => w !== id) : [...wishes, id] });

  const item = (r, i) => {
    const s = byId[r.sessionId];
    const ifNeeded = i >= aboveDivider;
    return html`
      <li class=${'rank-item' + (ifNeeded ? ' if-needed' : '')} key=${r.sessionId}>
        <span class="rank-no">${i + 1}</span>
        <span class="rank-label">
          ${sessionLabel(s)}
          ${r.comment && commentOpen !== i && html`<span class="muted small"> · ${r.comment}</span>`}
        </span>
        <span class="rank-actions">
          <button class="icon" aria-label=${t('rank.up')} disabled=${i === 0 && aboveDivider > 0} onClick=${() => move(i, -1)}>↑</button>
          <button class="icon" aria-label=${t('rank.down')} disabled=${i === ranked.length - 1 && aboveDivider < ranked.length} onClick=${() => move(i, 1)}>↓</button>
          <button class="icon" aria-label=${t('rank.comment')} onClick=${() => setCommentOpen(commentOpen === i ? null : i)}>💬</button>
          <button class="icon" aria-label=${t('common.remove')} onClick=${() => remove(i)}>×</button>
        </span>
        ${commentOpen === i &&
        html`<input class="rank-comment" maxlength="200" placeholder=${t('rank.commentPlaceholder')} value=${r.comment}
            onInput=${(e) => setComment(i, e.target.value)} />`}
      </li>
    `;
  };

  const divider = html`
    <li class="rank-divider" key="__divider">
      <span>${t('rank.divider')}</span>
      <span class="rank-actions">
        <button class="icon" aria-label=${t('rank.up')} disabled=${aboveDivider === 0} onClick=${() => moveDivider(-1)}>↑</button>
        <button class="icon" aria-label=${t('rank.down')} disabled=${aboveDivider >= ranked.length} onClick=${() => moveDivider(1)}>↓</button>
      </span>
    </li>
  `;

  const items = ranked.map(item);
  items.splice(Math.min(aboveDivider, ranked.length), 0, divider);
  const others = guests.filter((g) => g.id !== meId);

  return html`
    <div class="ranking">
      <p class="muted small">${t('rank.help')}</p>
      <ol class="rank-list">${items}</ol>
      ${ranked.length === 0 && html`<p class="muted small">${t('rank.empty')}</p>`}

      ${unranked.length > 0 &&
      html`
        <h3>${t('rank.notRanked')}</h3>
        <ul class="plain">
          ${unranked.map(
            (s) => html`<li class="unranked" key=${s.id}>
              <span>${sessionLabel(s)}</span>
              <span class="row">
                <button class="small" onClick=${() => add(s.id, true)}>${t('rank.addWant')}</button>
                <button class="small secondary" onClick=${() => add(s.id, false)}>${t('rank.addIfNeeded')}</button>
              </span>
            </li>`,
          )}
        </ul>
        <p class="muted small">${t('rank.unrankedHint')}</p>
      `}

      ${others.length > 0 &&
      html`
        <details class="wishes" open=${wishes.length > 0}>
          <summary>${t('rank.wishes')}</summary>
          <p class="muted small">${t('rank.wishesHint')}</p>
          <div class="chips">
            ${others.map(
              (g) => html`<button class=${'chip toggle' + (wishes.includes(g.id) ? ' on' : '')} aria-pressed=${wishes.includes(g.id)}
                onClick=${() => toggleWish(g.id)}>${g.name}</button>`,
            )}
          </div>
        </details>
      `}

      ${maxPerGuest > 1 &&
      html`
        <details class="wishes desired-box" open=${desired > 1}>
          <summary>${t('rank.moreThanOnce')}</summary>
          <div class="desired">
            <span>${t('rank.desired')}</span>
            <span class="stepper">
              <button class="icon" aria-label="−" disabled=${desired <= minDesired} onClick=${() => set({ desired: desired - 1 })}>−</button>
              <strong>${desired}</strong>
              <button class="icon" aria-label="+" disabled=${desired >= maxPerGuest} onClick=${() => set({ desired: desired + 1 })}>+</button>
            </span>
            <span class="muted small">${t('rank.maxHint', { max: maxPerGuest })}</span>
          </div>
          <p class="muted small">${t('rank.desiredHint')}</p>
          ${desired > ranked.length && ranked.length > 0 && html`<p class="warning small">${t('rank.desiredTooFew', { n: desired })}</p>`}
        </details>
      `}
    </div>
  `;
}

/** Preferences state from a guest in a view. */
export function prefsOf(guest) {
  const ranking = guest?.ranking ?? [];
  const above = ranking.filter((r) => !r.ifNeeded).length;
  return {
    ranking: ranking.map((r) => ({ sessionId: r.sessionId, comment: r.comment ?? '' })),
    aboveDivider: above,
    desired: guest?.desired ?? 1,
    wishes: guest?.wishes ?? [],
  };
}

/** Names of guests who ranked a session, split by want / if needed. */
export function interestFor(view, sessionId) {
  const want = [];
  const ifNeeded = [];
  for (const g of view.guests) {
    const r = g.ranking.find((x) => x.sessionId === sessionId);
    if (!r) continue;
    const list = r.ifNeeded ? ifNeeded : want;
    list.push(g);
    // A +1 comes along wherever the guest who brings them goes.
    const c = g.companionId && view.guests.find((x) => x.id === g.companionId);
    if (c) list.push(c);
  }
  return { want, ifNeeded };
}

export const nameOf = (view, id) => view.guests.find((g) => g.id === id)?.name ?? '?';

// ───────────────────────── push notifications ─────────────────────────

/**
 * Turn push notifications on/off for one role on this device.
 * `prominent`: shown as a call to action, hidden once notifications are on.
 */
export function PushCard({ call, lang, prominent = false, hint }) {
  const [state, setState] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState(null);
  useEffect(() => {
    const check = () => pushState(call).then(setState, () => setState('unsupported'));
    check();
    return onPushChanged(check);
  }, []);
  const runTest = async () => {
    setBusy(true);
    setTest(null);
    try {
      setTest((await sendTestPush(call)) ? 'sent' : 'failed');
    } catch {
      setTest('failed');
    } finally {
      setBusy(false);
    }
  };
  // Keep the language of organizer pushes in sync with the page.
  useEffect(() => {
    if (state === 'on') enablePush(call, lang).catch(() => {});
  }, [lang]);

  if (!state || state === 'not-configured') return null;
  if (prominent && (state === 'on' || state === 'unsupported' || state === 'denied')) return null;
  const act = async (fn, next) => {
    setBusy(true);
    try {
      await fn();
      setState(next);
      setError(null);
    } catch (e) {
      setError(e);
      if (e.code === 'push_denied') setState('denied');
    } finally {
      setBusy(false);
    }
  };
  return html`
    <div class=${prominent ? 'notice' : 'push-card'}>
      <strong>🔔 ${t('push.title')}</strong>
      ${state === 'ios-install' && html`<${IosGuide} />`}
      ${state === 'unsupported' && html`<p class="small muted">${t('push.unsupported')}</p>`}
      ${state === 'denied' && html`<p class="small muted">${t('push.denied')}</p>`}
      ${state === 'off' &&
      html`<p class="small">${hint ?? t('push.offText')}</p>
        <button disabled=${busy} onClick=${() => act(() => enablePush(call, lang), 'on')}>${t('push.enable')}</button>`}
      ${state === 'on' &&
      html`<p class="small ok">✓ ${t('push.on')}</p>
        <div class="row">
          <button class="secondary small" disabled=${busy} onClick=${runTest}>${t('push.test')}</button>
          <button class="link small" disabled=${busy} onClick=${() => act(() => disablePush(call), 'off')}>${t('push.disable')}</button>
        </div>
        ${test === 'sent' && html`<p class="small">${t('push.testSent')}</p>`}
        ${test === 'failed' && html`<p class="small error">${t('push.testFailed')}</p>`}`}
      <${ErrorBox} error=${error} />
    </div>
  `;
}

// ───────────────────────── calendar ─────────────────────────

const icsDate = (iso) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsText = (s) => String(s ?? '').replace(/[\\;,]/g, (c) => '\\' + c).replace(/\n/g, '\\n');

/** Fold long lines as the calendar format expects (75 bytes, continuation starts with a space). */
function icsFold(line) {
  const out = [];
  let cur = '';
  for (const ch of line) {
    if (new TextEncoder().encode(cur + ch).length > 74) {
      out.push(cur);
      cur = ' ';
    }
    cur += ch;
  }
  out.push(cur);
  return out.join('\r\n');
}

/** Download an .ics file for one session; `location` only for guests allowed to see it. */
export function downloadIcs(session, series, location) {
  const description = [series.description, location?.notes].filter(Boolean).join('\n\n');
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//party-planner//EN',
    'BEGIN:VEVENT',
    `UID:${session.id}@party-planner`,
    `DTSTAMP:${icsDate(new Date().toISOString())}`,
    `DTSTART:${icsDate(session.startsAt)}`,
    `DTEND:${icsDate(session.endsAt)}`,
    `SUMMARY:${icsText(series.title)}`,
    `DESCRIPTION:${icsText(description)}`,
    ...(location?.address ? [`LOCATION:${icsText(location.address.replace(/\s*\n\s*/g, ', '))}`] : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ]
    .map(icsFold)
    .join('\r\n');
  const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${series.title.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'event'}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ───────────────────────── party location ─────────────────────────

const isApple = () => /iphone|ipad|ipod|macintosh/i.test(navigator.userAgent);

/** Address, arrival notes and a map link. Only rendered when the server sent a location. */
export function LocationBox({ location }) {
  if (!location || (!location.address && !location.notes)) return null;
  const q = encodeURIComponent(location.address.replace(/\s*\n\s*/g, ', '));
  const map = isApple() ? `https://maps.apple.com/?q=${q}` : `https://www.google.com/maps/search/?api=1&query=${q}`;
  return html`
    <div class="location">
      <strong>📍 ${t('loc.title')}</strong>
      ${location.address && html`<p class="location-address">${location.address}</p>`}
      ${location.notes && html`<p class="muted small description">${location.notes}</p>`}
      ${location.address && html`<a class="button-link secondary small" href=${map} target="_blank" rel="noopener noreferrer">${t('loc.map')}</a>`}
    </div>
  `;
}

// ───────────────────────── nudging guests towards notifications ─────────────────────────

const ShareIcon = () => html`<svg class="share-icon" viewBox="0 0 24 24" aria-hidden="true">
  <path d="M12 3v12M7.5 7.5 12 3l4.5 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
  <path d="M7 11H5.5A1.5 1.5 0 0 0 4 12.5v7A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5v-7a1.5 1.5 0 0 0-1.5-1.5H17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
</svg>`;

/** iPhone: notifications only work from the home screen – three steps. */
export function IosGuide() {
  return html`<ol class="ios-guide small">
    <li>${t('ios.step1a')} <span class="share-chip"><${ShareIcon} /></span> ${t('ios.step1b')}</li>
    <li>${t('ios.step2')}</li>
    <li>${t('ios.step3')}</li>
  </ol>`;
}

/**
 * Prompt at a moment where notifications clearly help (`context`: picked | waitlist | seat).
 * Shown only while they are off on this device; "Not now" hides this prompt for 7 days.
 */
export function PushNudge({ call, seriesId, context }) {
  const [state, setState] = useState(null);
  const [hidden, setHidden] = useState(() => nudgeSnoozed(seriesId, context));
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const check = () => pushState(call).then(setState, () => setState('unsupported'));
    check();
    return onPushChanged(check);
  }, []);
  if (hidden || (state !== 'off' && state !== 'ios-install')) return null;
  const notNow = () => {
    snoozeNudge(seriesId, context);
    setHidden(true);
  };
  const enable = async () => {
    setBusy(true);
    try {
      await enablePush(call, getLang());
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return html`
    <div class="nudge">
      <strong>🔔 ${t(`nudge.${context}.title`)}</strong>
      <p class="small">${t(`nudge.${context}.text`)}</p>
      ${state === 'ios-install' && html`<${IosGuide} />`}
      <div class="row">
        ${state === 'off' && html`<button class="small" disabled=${busy} onClick=${enable}>${t('push.enable')}</button>`}
        <button class="link small" onClick=${notNow}>${t('nudge.notNow')}</button>
      </div>
      <${ErrorBox} error=${error} />
    </div>
  `;
}

/** Quiet 🔕 in the header while notifications are off; tap opens the switch. */
export function PushIndicator({ call, lang }) {
  const [state, setState] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const check = () => pushState(call).then(setState, () => setState('unsupported'));
    check();
    return onPushChanged(check);
  }, []);
  if (state !== 'off' && state !== 'ios-install') return null;
  return html`
    <button class="push-indicator" aria-expanded=${open} aria-label=${t('nudge.indicator')} title=${t('nudge.indicator')} onClick=${() => setOpen(!open)}>🔕</button>
    ${open &&
    html`<div class="beta-note">
      <${PushCard} call=${call} lang=${lang} />
      <button class="link small" onClick=${() => setOpen(false)}>${t('common.close')}</button>
    </div>`}
  `;
}
