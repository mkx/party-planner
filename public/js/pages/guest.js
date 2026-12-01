import { html, useState, useEffect } from '../lib.js';
import { t, getLang, langChosen } from '../i18n.js';
import { guestApi } from '../api.js';
import {
  Layout,
  Loading,
  ErrorBox,
  StatusBadge,
  Section,
  Chip,
  CopyLink,
  RankingEditor,
  useData,
  sessionLabel,
  prefsOf,
  interestFor,
  nameOf,
  linkFor,
  PushCard,
  downloadIcs,
  LocationBox,
  PushNudge,
  PushIndicator,
  IosGuide,
} from '../components.js';
import { isIOS, isStandalone } from '../push.js';
import { rememberLink, forgetLink } from '../store.js';
import { fmtDateTime, fmtRelative } from '../time.js';
import { Composition } from '../art.js';

export function Guest({ token, lang, onLang: chooseLang, adoptLang }) {
  const call = guestApi(token);
  const d = useData(() => call('GET', '/'), [token]);
  const view = d.data;
  const [advancedChoice, setAdvancedChoice] = useState(null); // null = not decided in this visit
  const [details, setDetails] = useState(false);

  // Remember the link; adopt the guest's stored language unless this device chose one.
  useEffect(() => {
    if (!view) return;
    rememberLink({ kind: 'guest', seriesId: view.series.id, title: view.series.title, secret: token });
    if (!langChosen() && view.me.lang && view.me.lang !== getLang()) adoptLang(view.me.lang);
  }, [view?.series.id]);

  // A language picked in the menu is also stored for the guest, so push messages use it.
  const onLang = (l) => {
    chooseLang(l);
    call('PATCH', '/', { lang: l }).catch(() => {});
  };

  if (d.error && !view) return html`<${Layout} onLang=${onLang}><${ErrorBox} error=${d.error} /><//>`;
  if (!view) return html`<${Layout} onLang=${onLang}><${Loading} /><//>`;

  const { series, me } = view;
  const seriesKey = 'pp.adv.' + series.id;
  let stored = null;
  try {
    stored = localStorage.getItem(seriesKey);
  } catch {}
  // Full view if chosen on this device, or if the guest already made choices the simple view can't show.
  const advanced = advancedChoice ?? (stored === '1' || needsFullView(view));
  const setAdvanced = (on) => {
    setAdvancedChoice(on);
    try {
      localStorage.setItem(seriesKey, on ? '1' : '0');
    } catch {}
  };
  // A seat on a date that was fixed early (while the other dates are still open).
  const hasSeat = me.seats.some((x) => x.state === 'confirmed');
  const meRow = view.guests.find((g) => g.id === me.id);
  const isCompanion = !!meRow?.companionOf; // a +1: the guest who brings them picks the dates
  const toSimple = () => {
    if (needsFullView(view) && !confirm(t('simple.backConfirm'))) return;
    setAdvanced(false);
  };
  let isNew = false;
  try {
    isNew = sessionStorage.getItem('pp.new') === '1';
  } catch {}

  return html`
    <${Layout} title=${series.title} homeName=${series.title} onLang=${onLang}
      headerExtra=${html`<${PushIndicator} call=${call} lang=${lang} />`} art=${html`<${Composition} seed=${series.id} strip=${true} />`}>
      <p><${StatusBadge} status=${series.status} /> <span class="muted">${t('guest.hello', { name: me.name })}</span></p>
      ${series.description && html`<p class="description">${series.description}</p>`}
      ${series.status === 'preferences' && series.deadline &&
      html`<p>${t('series.deadline', { date: fmtDateTime(series.deadline) })} <span class="muted">(${fmtRelative(series.deadline)})</span></p>`}

      ${isNew && html`<${NewGuestNotice} token=${token} onDone=${() => d.reload()} />`}
      <${ErrorBox} error=${d.error} />
      <${Messages} messages=${view.messages} />
      <${Offers} view=${view} call=${call} d=${d} />
      ${me.seats.some((x) => x.state === 'waitlist') && html`<${PushNudge} call=${call} seriesId=${series.id} context="waitlist" />`}

      ${isCompanion && html`<${CompanionNote} view=${view} call=${call} d=${d} />`}
      ${!isCompanion && series.status === 'preferences' &&
      (advanced
        ? html`${hasSeat && html`<${MySessions} view=${view} />`}
            <${MyPreferences} view=${view} call=${call} d=${d} />
            <p><button class="link small" onClick=${toSimple}>← ${t('simple.back')}</button></p>`
        : hasSeat
          ? html`<${SimpleBooking} view=${view} call=${call} d=${d} onMore=${() => setAdvanced(true)} />`
          : html`<${SimplePick} view=${view} call=${call} d=${d} onMore=${() => setAdvanced(true)}
              nudge=${!(isNew && isIOS() && !isStandalone())} />`)}
      ${series.status === 'review' && html`<p class="notice">${t('guest.review')}</p>`}
      ${!isCompanion && series.status === 'open' &&
      (advanced
        ? html`<${MySessions} view=${view} />
            <p><button class="link small" onClick=${toSimple}>← ${t('simple.back')}</button></p>`
        : html`<${SimpleBooking} view=${view} call=${call} d=${d} onMore=${() => setAdvanced(true)} />`)}
      ${!isCompanion && meRow?.plusOne && html`<${PlusOneCard} view=${view} call=${call} d=${d} />`}

      ${advanced || details
        ? html`<${Section} title=${t('guest.sessions')}>
            <ul class="cards">
              ${view.sessions.map((s) => html`<${SessionCard} key=${s.id} s=${s} view=${view} call=${call} d=${d} />`)}
            </ul>
            ${!advanced && html`<button class="link small" onClick=${() => setDetails(false)}>${t('simple.hideDetails')}</button>`}
          <//>`
        : html`<p><button class="link" onClick=${() => setDetails(true)}>${t('simple.details')}</button></p>`}

      <${Section} title=${t('guest.settings')} open=${false}>
        <${PushCard} call=${call} lang=${lang} />
        <${CopyLink} url=${linkFor.guest(token)} label=${t('guest.yourLink')} note=${t('guest.yourLinkNote')} qr=${true} />
        <p>
          <button class="danger" onClick=${async () => {
            if (!confirm(t('guest.leaveConfirm'))) return;
            await d.run(() => call('DELETE', '/'), { reload: false });
            forgetLink('guest', series.id);
            location.href = '/';
          }}>${t('guest.leaveSeries')}</button>
        </p>
      <//>
    <//>
  `;
}

function NewGuestNotice({ token, onDone }) {
  const [open, setOpen] = useState(true);
  if (!open) return null;
  const close = () => {
    try {
      sessionStorage.removeItem('pp.new');
    } catch {}
    setOpen(false);
    onDone();
  };
  return html`
    <div class="notice">
      <strong>${t('guest.welcome')}</strong>
      <p>${t('guest.saveLink')}</p>
      <${CopyLink} url=${linkFor.guest(token)} qr=${true} />
      ${isIOS() && !isStandalone() && html`<p class="small"><strong>${t('ios.welcome')}</strong></p><${IosGuide} />`}
      <button class="secondary" onClick=${close}>${t('common.ok')}</button>
    </div>
  `;
}

function Offers({ view, call, d }) {
  const offers = view.me.seats.filter((s) => s.state === 'offered');
  if (!offers.length) return null;
  const host = view.guests.find((g) => g.id === view.me.id)?.companionOf;
  return offers.map((o) => {
    const s = view.sessions.find((x) => x.id === o.sessionId);
    const hostDecides = host && s.offered.some((x) => x.guestId === host);
    return html`
      <div class="offer" key=${o.sessionId}>
        <strong>${t('offer.title')}</strong>
        <p>${sessionLabel(s)}</p>
        <p class="small">${t('offer.until', { date: fmtDateTime(o.expires), rel: fmtRelative(o.expires) })}</p>
        ${hostDecides
          ? html`<p class="small">${t('plus.hostDecides', { host: nameOf(view, host) })}</p>`
          : html`<div class="row">
          <button disabled=${d.busy} onClick=${() => d.run(() => call('POST', `/sessions/${s.id}/offer`, { accept: true }))}>${t('offer.accept')}</button>
          <button class="secondary" disabled=${d.busy} onClick=${() => d.run(() => call('POST', `/sessions/${s.id}/offer`, { accept: false }))}>${t('offer.decline')}</button>
        </div>`}
      </div>
    `;
  });
}

function MyPreferences({ view, call, d }) {
  const me = view.guests.find((g) => g.id === view.me.id);
  const [prefs, setPrefs] = useState(prefsOf(me));
  const [saved, setSaved] = useState(true);
  const planned = view.sessions.filter((s) => s.status === 'planned' && !s.final);
  const save = async () => {
    await d.run(() => call('PUT', '/preferences', prefs));
    setSaved(true);
  };
  return html`
    <${Section} title=${t('guest.preferences')}>
      <${RankingEditor}
        sessions=${planned}
        value=${prefs}
        maxPerGuest=${view.series.maxPerGuest}
        guests=${view.guests}
        meId=${view.me.id}
        onChange=${(p) => {
          setPrefs(p);
          setSaved(false);
        }}
      />
      <div class="row sticky-save">
        <button disabled=${saved || d.busy} onClick=${save}>${saved ? t('common.saved') : t('common.save')}</button>
        ${!saved && html`<span class="muted small">${t('common.unsaved')}</span>`}
      </div>
    <//>
  `;
}

function MySessions({ view }) {
  const mine = view.me.seats;
  return html`
    <${Section} title=${t('guest.mySessions')}>
      ${mine.length === 0 && html`<p class="muted">${t('guest.noSeats')}</p>`}
      <ul class="plain">
        ${mine.map((seat) => {
          const s = view.sessions.find((x) => x.id === seat.sessionId);
          return html`<li key=${seat.sessionId}>
            <strong>${sessionLabel(s)}</strong>${' — '}
            ${seat.state === 'confirmed' && t('seat.confirmed')}
            ${seat.state === 'offered' && t('seat.offered')}
            ${seat.state === 'waitlist' && t('seat.waitlist', { pos: seat.position })}
          </li>`;
        })}
      </ul>
      <p class="muted small">${t('guest.maxInfo', { max: view.series.maxPerGuest })}</p>
    <//>
  `;
}

function SessionCard({ s, view, call, d }) {
  // A date fixed early behaves like a published one.
  const status = view.series.status === 'open' || s.final ? 'open' : view.series.status;
  const seat = view.me.seats.find((x) => x.sessionId === s.id);
  const held = view.me.seats.filter((x) => x.state !== 'waitlist').length;
  const free = s.capacity - s.confirmed.length - s.offered.length;
  const atMax = held >= view.series.maxPerGuest;
  const { want, ifNeeded } = interestFor(view, s.id);
  const names = (ids) => ids.map((id) => nameOf(view, id));

  if (s.status === 'dropped')
    return html`<li class="card dim"><strong>${sessionLabel(s)}</strong><p class="muted small">${t('session.dropped')}</p></li>`;

  const act = (fn) => d.run(fn);
  return html`
    <li class="card">
      <div class="card-head">
        <strong>${sessionLabel(s)}</strong>
        ${status === 'open'
          ? html`<span class=${'seats' + (free <= 0 ? ' full' : '')}>${t('session.seats', { taken: s.confirmed.length, capacity: s.capacity })}</span>`
          : html`<span class="muted small">${t('session.capacity', { capacity: s.capacity })}</span>`}
      </div>

      ${status !== 'open' &&
      html`
        <div class="small">
          <div><span class="label">${t('session.want', { n: want.length })}</span> ${want.map((g) => html`<${Chip} key=${g.id}>${g.name}<//>`)}</div>
          ${ifNeeded.length > 0 &&
          html`<div><span class="label">${t('session.ifNeeded', { n: ifNeeded.length })}</span> ${ifNeeded.map((g) => html`<${Chip} key=${g.id} kind="soft">${g.name}<//>`)}</div>`}
        </div>
      `}

      ${status === 'open' &&
      html`
        <div class="small">
          <div>${names(s.confirmed).map((n, i) => html`<${Chip} key=${i}>${n}<//>`)}</div>
          ${s.offered.length > 0 && html`<div><span class="label">${t('session.offeredTo')}</span> ${s.offered.map((o) => html`<${Chip} key=${o.guestId} kind="soft">${nameOf(view, o.guestId)}<//>`)}</div>`}
          ${s.waitlist.length > 0 && html`<div><span class="label">${t('session.waitlist')}</span> ${names(s.waitlist).map((n, i) => html`<${Chip} key=${i} kind="soft">${i + 1}. ${n}<//>`)}</div>`}
        </div>
        <div class="row">
          ${!seat && free > 0 && !atMax && html`<button disabled=${d.busy} onClick=${() => act(() => call('POST', `/sessions/${s.id}/book`))}>${t('session.book')}</button>`}
          ${!seat && (free <= 0 || atMax) && html`<button class="secondary" disabled=${d.busy} onClick=${() => act(() => call('POST', `/sessions/${s.id}/book`))}>${t('session.joinWaitlist')}</button>`}
 ${seat?.state === 'confirmed' && html`<span class="ok">✓ ${t('seat.confirmed')}</span>
            <button class="secondary small" onClick=${() => downloadIcs(s, view.series, view.location)}>📅 ${t('seat.addCalendar')}</button>
            <${LeaveButton} view=${view} session=${s} call=${call} d=${d} />`}
          ${seat?.state === 'waitlist' && html`<span>${t('seat.waitlist', { pos: seat.position })}</span>
            <button class="secondary" disabled=${d.busy} onClick=${() => act(() => call('DELETE', `/sessions/${s.id}`))}>${t('session.leaveWaitlist')}</button>`}
          ${seat?.state === 'offered' && html`<span class="ok">${t('seat.offered')}</span>`}
        </div>
        ${!seat && atMax && html`<p class="muted small">${t('session.atMax')}</p>`}
        ${seat?.state === 'confirmed' && html`<${LocationBox} location=${view.location} />`}
        <${BringList} view=${view} sessionId=${s.id} call=${call} d=${d} interactive=${seat?.state === 'confirmed'} />
      `}
    </li>
  `;
}

function Messages({ messages }) {
  if (!messages?.length) return null;
  const recent = (m) => Date.now() - new Date(m.createdAt).getTime() < 7 * 86_400_000;
  return html`
    <${Section} title=${t('guest.messages')} open=${messages.some(recent)}>
      <ul class="plain messages">
        ${messages.map(
          (m) => html`<li key=${m.id} class=${recent(m) ? 'message new' : 'message'}>
            <div class="muted small">${fmtDateTime(m.createdAt)}</div>
            <div class="description">${m.body}</div>
          </li>`,
        )}
      </ul>
    <//>
  `;
}

// ───────────────────────── simple view ─────────────────────────

/** True if the guest's choices go beyond "one date" (the simple view would hide them). */
function needsFullView(view) {
  const me = view.guests.find((g) => g.id === view.me.id);
  if (view.series.status === 'open') return view.me.seats.filter((x) => x.state !== 'offered').length > 1 || view.me.seats.some((x) => x.state === 'waitlist');
  if (!me) return false;
  return me.ranking.length > 1 || me.desired > 1 || me.wishes.length > 0 || me.ranking.some((r) => r.comment || r.ifNeeded);
}

/** Preference round: tap one date, saved immediately. */
function SimplePick({ view, call, d, onMore, nudge = true }) {
  const me = view.guests.find((g) => g.id === view.me.id);
  const planned = view.sessions.filter((s) => s.status === 'planned' && !s.final);
  // The pick shown is the guest's first choice among dates that are still open.
  const picked = me?.ranking.find((r) => planned.some((s) => s.id === r.sessionId))?.sessionId ?? null;
  const fixed = view.sessions.filter((s) => s.status === 'planned' && s.final);
  const pick = (sessionId) =>
    sessionId !== picked && d.run(() => call('PUT', '/preferences', { ranking: [{ sessionId }], aboveDivider: 1, desired: 1, wishes: [] }));
  return html`
    <div class="simple">
      <h2 class="simple-title">${t('simple.pickTitle')}</h2>
      <p class="muted small">${t('simple.pickHint')}</p>
      <${DateChoice} sessions=${planned} view=${view} selected=${picked} onSelect=${pick} disabled=${d.busy} />
      ${picked && html`<p class="ok small">✓ ${t('simple.saved')}</p>`}
      ${picked && nudge && html`<${PushNudge} call=${call} seriesId=${view.series.id} context="picked" />`}
      ${picked && planned.length > 1 && html`<p class="muted small">${t('simple.flexHint')}</p>`}
      <p><button class="secondary small" onClick=${onMore}>${t('simple.more')}</button></p>
      <p class="muted small">${t('simple.moreHint')}</p>
      ${fixed.length > 0 && html`<${FixedDates} view=${view} sessions=${fixed} call=${call} d=${d} />`}
    </div>
  `;
}

/** Dates whose line-up was fixed early: waitlist place, or book a free seat. */
function FixedDates({ view, sessions, call, d }) {
  return html`
    <h3>${t('guest.fixedTitle')}</h3>
    <ul class="plain">
      ${sessions.map((s) => {
        const seat = view.me.seats.find((x) => x.sessionId === s.id);
        const free = s.capacity - s.confirmed.length - s.offered.length;
        return html`<li key=${s.id} class="row space">
          <span>${sessionLabel(s)}</span>
          ${seat?.state === 'waitlist'
            ? html`<span class="small">${t('guest.onWaitlist', { pos: seat.position })}</span>`
            : seat
              ? null
              : free > 0
                ? html`<button class="small" disabled=${d.busy} onClick=${() => d.run(() => call('POST', `/sessions/${s.id}/book`))}>${t('session.book')}</button>`
                : html`<span class="row"><span class="muted small">${t('guest.fixedFull')}</span>
                    <button class="small secondary" disabled=${d.busy} onClick=${() => d.run(() => call('POST', `/sessions/${s.id}/book`))}>${t('session.joinWaitlist')}</button></span>`}
        </li>`;
      })}
    </ul>
  `;
}

/** Big tappable date cards (radio group). Also used on the join page. */
export function DateChoice({ sessions, view, selected, onSelect, disabled, showFree = false }) {
  return html`
    <div class="date-choice" role="radiogroup">
      ${sessions.map((s) => {
        const n = view ? interestFor(view, s.id).want.length : 0;
        const free = s.capacity - (s.confirmed?.length ?? 0) - (s.offered?.length ?? 0);
        const on = selected === s.id;
        return html`<button type="button" key=${s.id} role="radio" aria-checked=${on} class=${'date-card' + (on ? ' on' : '')} disabled=${disabled}
          onClick=${() => onSelect(s.id)}>
          <span class="date-card-check">${on ? '✓' : ''}</span>
          <span class="date-card-label">${sessionLabel(s)}</span>
          <span class="muted small">${showFree ? t('simple.free', { n: free }) : view && n > 0 ? t('simple.interested', { n }) : ''}</span>
        </button>`;
      })}
    </div>
  `;
}

/** Booking phase: your date, or one tap to book a free one. */
function SimpleBooking({ view, call, d, onMore }) {
  const mine = view.me.seats.filter((x) => x.state === 'confirmed').map((x) => view.sessions.find((s) => s.id === x.sessionId));
  const upcoming = (s) => s.status === 'planned' && new Date(s.startsAt) > new Date();
  const free = view.sessions.filter((s) => upcoming(s) && s.capacity - s.confirmed.length - s.offered.length > 0);
  const hasOffer = view.me.seats.some((x) => x.state === 'offered');

  if (mine.length)
    return html`
      <div class="simple">
        <h2 class="simple-title">${t('simple.yourDate')}</h2>
        ${mine.map(
          (s) => html`<div key=${s.id}><div class="date-card on static">
            <span class="date-card-check">✓</span>
            <span class="date-card-label">${sessionLabel(s)}</span>
            <span class="row">
              <button class="secondary small" onClick=${() => downloadIcs(s, view.series, view.location)}>📅 ${t('seat.addCalendar')}</button>
              <${LeaveButton} view=${view} session=${s} call=${call} d=${d} link=${true} />
            </span>
          </div>
          <${LocationBox} location=${view.location} />
          <${BringList} view=${view} sessionId=${s.id} call=${call} d=${d} interactive=${true} /></div>`,
        )}
        <${PushNudge} call=${call} seriesId=${view.series.id} context="seat" />
        <p><button class="secondary small" onClick=${onMore}>${t('simple.more')}</button></p>
      </div>
    `;

  if (hasOffer) return null; // the offer card above is the one thing to do

  return html`
    <div class="simple">
      <h2 class="simple-title">${t('simple.bookTitle')}</h2>
      ${free.length
        ? html`<${DateChoice} sessions=${free} selected=${null} showFree=${true} disabled=${d.busy}
            onSelect=${(id) => d.run(() => call('POST', `/sessions/${id}/book`))} />`
        : html`<p class="notice">${t('simple.noneFree')}</p>`}
      <p><button class="secondary small" onClick=${onMore}>${free.length ? t('simple.more') : t('simple.toWaitlist')}</button></p>
    </div>
  `;
}

// ───────────────────────── who brings what ─────────────────────────

/** Bring list of one date. `interactive`: the guest is coming and can claim/add. */
function BringList({ view, sessionId, call, d, interactive }) {
  const items = view.bring?.sessions?.[sessionId] ?? [];
  const [name, setName] = useState('');
  const me = view.me.id;
  if (!items.length && !interactive) return null;
  const covered = items.filter((i) => i.claims.length).length;
  const act = (fn) => d.run(fn);
  const add = async (e) => {
    e.preventDefault();
    await act(() => call('POST', `/sessions/${sessionId}/items`, { name: name.trim() }));
    setName('');
  };
  return html`
    <div class="bring">
      <div class="row space">
        <strong>🧺 ${t('bring.title')}</strong>
        ${items.length > 0 && html`<span class="muted small">${t('bring.covered', { n: covered, total: items.length })}</span>`}
      </div>
      ${interactive && items.length > 0 && html`<p class="muted small">${t('bring.hintGuest')}</p>`}
      ${!items.length && html`<p class="muted small">${t('bring.empty')}</p>`}
      <ul class="plain bring-list">
        ${items.map((i) => {
          const mine = i.claims.find((c) => c.guestId === me);
          const others = i.claims.filter((c) => c.guestId !== me);
          return html`<li key=${i.id} class=${'bring-item' + (i.claims.length ? '' : ' open')}>
            <div class="bring-head">
              <span><strong>${i.name}</strong>${i.note && html` <span class="muted small">· ${i.note}</span>`}</span>
              ${interactive &&
              (mine
                ? html`<span class="row">
                    <span class="ok small">✓ ${t('bring.you')}</span>
                    <button class="link small" disabled=${d.busy} onClick=${() => act(() => call('DELETE', `/items/${i.id}/claim`))}>${t('bring.unclaim')}</button>
                    ${i.addedBy === me && !others.length &&
                    html`<button class="chip-x" aria-label=${t('common.remove')} onClick=${() => confirm(t('bring.removeConfirm', { name: i.name })) && act(() => call('DELETE', `/items/${i.id}`))}>×</button>`}
                  </span>`
                : html`<button class="small" disabled=${d.busy} onClick=${() => act(() => call('PUT', `/items/${i.id}/claim`, {}))}>${t('bring.claim')}</button>`)}
            </div>
            ${others.length > 0 &&
            html`<div class="small">${others.map((c) => html`<${Chip} key=${c.guestId}>${nameOf(view, c.guestId)}${c.note ? ' · ' + c.note : ''}<//>`)}</div>`}
            ${mine && html`<${ClaimNote} item=${i} note=${mine.note} call=${call} d=${d} />`}
          </li>`;
        })}
      </ul>
      ${interactive &&
      html`<form class="row bring-add" onSubmit=${add}>
        <input maxlength="60" placeholder=${t('bring.addPlaceholder')} value=${name} onInput=${(e) => setName(e.target.value)} />
        <button type="submit" class="small secondary" disabled=${d.busy || !name.trim()}>${t('bring.add')}</button>
      </form>`}
    </div>
  `;
}

/** Optional detail for my claim ("tiramisu"), saved when leaving the field. */
function ClaimNote({ item, note, call, d }) {
  const [v, setV] = useState(note);
  const save = () => v.trim() !== note && d.run(() => call('PUT', `/items/${item.id}/claim`, { note: v.trim() }));
  return html`<input class="bring-note" maxlength="80" placeholder=${t('bring.notePlaceholder')} value=${v}
    onInput=${(e) => setV(e.target.value)} onBlur=${save} onKeyDown=${(e) => e.key === 'Enter' && e.target.blur()} />`;
}

// ───────────────────────── +1 ─────────────────────────

/** "Cancel my seat" – if the guest's +1 is on this date too, ask whether they still come. */
function LeaveButton({ view, session: s, call, d, link = false }) {
  const [asking, setAsking] = useState(false);
  const compId = view.guests.find((g) => g.id === view.me.id)?.companionId;
  const compHere = compId && (s.confirmed.includes(compId) || s.offered.some((o) => o.guestId === compId));
  const leave = (companion) => d.run(() => call('DELETE', `/sessions/${s.id}${companion === 'stay' ? '?companion=stay' : ''}`));
  const start = () => {
    if (compHere) setAsking(true);
    else if (confirm(t('session.leaveConfirm'))) leave('leave');
  };
  if (asking) {
    const name = nameOf(view, compId);
    return html`<div class="leave-choice">
      <p class="small">${t('plus.leaveQuestion', { name })}</p>
      <div class="row">
        <button class="small danger" disabled=${d.busy} onClick=${() => leave('leave')}>${t('plus.leaveBoth')}</button>
        <button class="small secondary" disabled=${d.busy} onClick=${() => leave('stay')}>${t('plus.leaveOnlyMe', { name })}</button>
        <button class="link small" onClick=${() => setAsking(false)}>${t('common.back')}</button>
      </div>
    </div>`;
  }
  return html`<button class=${link ? 'link small' : 'secondary'} disabled=${d.busy} onClick=${start}>${t('session.leave')}</button>`;
}

/** The guest's +1: add, own link, "I'd also come alone", remove. */
function PlusOneCard({ view, call, d }) {
  const me = view.guests.find((g) => g.id === view.me.id);
  const comp = me.companionId && view.guests.find((g) => g.id === me.companionId);
  const [name, setName] = useState('');
  const [link, setLink] = useState(null);
  if (!comp)
    return html`<div class="card plus-one">
      <strong>${t('plus.addTitle')}</strong>
      <p class="muted small">${t('plus.addHint')}</p>
      <form class="row" onSubmit=${async (e) => {
        e.preventDefault();
        await d.run(() => call('PUT', '/companion', { name: name.trim() }));
        setName('');
      }}>
        <input maxlength="60" placeholder=${t('plus.namePlaceholder')} value=${name} onInput=${(e) => setName(e.target.value)} />
        <button type="submit" class="small" disabled=${d.busy || !name.trim()}>${t('plus.add')}</button>
      </form>
    </div>`;
  return html`<div class="card plus-one">
    <strong>${t('plus.title')}</strong>
    <p>${t('plus.bringing', { name: comp.name })}</p>
    <label class="inline">
      <input type="checkbox" checked=${me.aloneOk} onChange=${(e) => d.run(() => call('PATCH', '/', { aloneOk: e.target.checked }))} />
      ${t('plus.aloneOk')}
    </label>
    ${link
      ? html`<${CopyLink} url=${linkFor.guest(link)} label=${t('plus.link', { name: comp.name })} note=${t('plus.linkNote', { name: comp.name })} qr=${true} />`
      : html`<p><button class="secondary small" disabled=${d.busy}
          onClick=${async () => setLink((await d.run(() => call('POST', '/companion/link'), { reload: false })).secret)}>${t('plus.linkButton', { name: comp.name })}</button></p>`}
    <button class="link small danger" disabled=${d.busy}
      onClick=${() => confirm(t('plus.removeConfirm', { name: comp.name })) && d.run(() => call('DELETE', '/companion'))}>${t('plus.remove', { name: comp.name })}</button>
  </div>`;
}

/** Page of a +1: the guest who brings them picks the dates. */
function CompanionNote({ view, call, d }) {
  const host = view.guests.find((g) => g.id === view.guests.find((x) => x.id === view.me.id).companionOf);
  const mine = view.me.seats.filter((x) => x.state === 'confirmed').map((x) => view.sessions.find((s) => s.id === x.sessionId));
  return html`<div class="simple">
    <p class="notice">${t('plus.companionNote', { host: host?.name ?? '?' })}</p>
    ${mine.length > 0 &&
    html`<h2 class="simple-title">${t('simple.yourDate')}</h2>
      ${mine.map(
        (s) => html`<div key=${s.id}><div class="date-card on static">
          <span class="date-card-check">✓</span>
          <span class="date-card-label">${sessionLabel(s)}</span>
          <span class="row">
            <button class="secondary small" onClick=${() => downloadIcs(s, view.series, view.location)}>📅 ${t('seat.addCalendar')}</button>
            <${LeaveButton} view=${view} session=${s} call=${call} d=${d} link=${true} />
          </span>
        </div>
        <${LocationBox} location=${view.location} />
        <${BringList} view=${view} sessionId=${s.id} call=${call} d=${d} interactive=${true} /></div>`,
      )}
      <${PushNudge} call=${call} seriesId=${view.series.id} context="seat" />`}
  </div>`;
}
