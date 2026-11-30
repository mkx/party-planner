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
} from '../components.js';
import { rememberLink, forgetLink } from '../store.js';
import { fmtDateTime, fmtRelative } from '../time.js';

export function Guest({ token, lang, onLang: chooseLang, adoptLang }) {
  const call = guestApi(token);
  const d = useData(() => call('GET', '/'), [token]);
  const view = d.data;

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
  let isNew = false;
  try {
    isNew = sessionStorage.getItem('pp.new') === '1';
  } catch {}

  return html`
    <${Layout} title=${series.title} onLang=${onLang}>
      <p><${StatusBadge} status=${series.status} /> <span class="muted">${t('guest.hello', { name: me.name })}</span></p>
      ${series.description && html`<p class="description">${series.description}</p>`}
      ${series.status === 'preferences' && series.deadline &&
      html`<p>${t('series.deadline', { date: fmtDateTime(series.deadline) })} <span class="muted">(${fmtRelative(series.deadline)})</span></p>`}

      ${isNew && html`<${NewGuestNotice} token=${token} onDone=${() => d.reload()} />`}
      <${ErrorBox} error=${d.error} />
      <${Messages} messages=${view.messages} />
      <${Offers} view=${view} call=${call} d=${d} />
      <${PushCard} call=${call} lang=${lang} prominent=${true} />

      ${series.status === 'preferences' && html`<${MyPreferences} view=${view} call=${call} d=${d} />`}
      ${series.status === 'review' && html`<p class="notice">${t('guest.review')}</p>`}
      ${series.status === 'open' && html`<${MySessions} view=${view} />`}

      <${Section} title=${t('guest.sessions')}>
        <ul class="cards">
          ${view.sessions.map((s) => html`<${SessionCard} key=${s.id} s=${s} view=${view} call=${call} d=${d} />`)}
        </ul>
      <//>

      <${Section} title=${t('guest.settings')} open=${false}>
        <${PushCard} call=${call} lang=${lang} />
        <${CopyLink} url=${linkFor.guest(token)} label=${t('guest.yourLink')} note=${t('guest.yourLinkNote')} />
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
      <${CopyLink} url=${linkFor.guest(token)} />
      <button class="secondary" onClick=${close}>${t('common.ok')}</button>
    </div>
  `;
}

function Offers({ view, call, d }) {
  const offers = view.me.seats.filter((s) => s.state === 'offered');
  if (!offers.length) return null;
  return offers.map((o) => {
    const s = view.sessions.find((x) => x.id === o.sessionId);
    return html`
      <div class="offer" key=${o.sessionId}>
        <strong>${t('offer.title')}</strong>
        <p>${sessionLabel(s)}</p>
        <p class="small">${t('offer.until', { date: fmtDateTime(o.expires), rel: fmtRelative(o.expires) })}</p>
        <div class="row">
          <button disabled=${d.busy} onClick=${() => d.run(() => call('POST', `/sessions/${s.id}/offer`, { accept: true }))}>${t('offer.accept')}</button>
          <button class="secondary" disabled=${d.busy} onClick=${() => d.run(() => call('POST', `/sessions/${s.id}/offer`, { accept: false }))}>${t('offer.decline')}</button>
        </div>
      </div>
    `;
  });
}

function MyPreferences({ view, call, d }) {
  const me = view.guests.find((g) => g.id === view.me.id);
  const [prefs, setPrefs] = useState(prefsOf(me));
  const [saved, setSaved] = useState(true);
  const planned = view.sessions.filter((s) => s.status === 'planned');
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
  const status = view.series.status;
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
            <button class="secondary small" onClick=${() => downloadIcs(s, view.series)}>📅 ${t('seat.addCalendar')}</button>
            <button class="secondary" disabled=${d.busy} onClick=${() => confirm(t('session.leaveConfirm')) && act(() => call('DELETE', `/sessions/${s.id}`))}>${t('session.leave')}</button>`}
          ${seat?.state === 'waitlist' && html`<span>${t('seat.waitlist', { pos: seat.position })}</span>
            <button class="secondary" disabled=${d.busy} onClick=${() => act(() => call('DELETE', `/sessions/${s.id}`))}>${t('session.leaveWaitlist')}</button>`}
          ${seat?.state === 'offered' && html`<span class="ok">${t('seat.offered')}</span>`}
        </div>
        ${!seat && atMax && html`<p class="muted small">${t('session.atMax')}</p>`}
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
