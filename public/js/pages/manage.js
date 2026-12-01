import { html, useState, useEffect } from '../lib.js';
import { t } from '../i18n.js';
import { ownerSeriesApi, cohostApi, ownerApi } from '../api.js';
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
} from '../components.js';
import { rememberLink } from '../store.js';
import { fmtDateTime, fmtRelative, zurichToIso, isoToZurich } from '../time.js';

/** Series management for the owner (/admin/s/:id) and co-hosts (/h#token). */
export function Manage({ role, seriesId, token, lang, onLang }) {
  const call = role === 'owner' ? ownerSeriesApi(seriesId) : cohostApi(token);
  const d = useData(() => call('GET', ''), [seriesId, token]);
  const view = d.data;
  const [msgPreset, setMsgPreset] = useState(null);

  useEffect(() => {
    if (view && role === 'cohost') rememberLink({ kind: 'cohost', seriesId: view.series.id, title: view.series.title, secret: token });
  }, [view?.series.id]);

  if (d.error && !view) return html`<${Layout} onLang=${onLang}><${ErrorBox} error=${d.error} /><//>`;
  if (!view) return html`<${Layout} onLang=${onLang}><${Loading} /><//>`;
  const { series } = view;
  const ctx = { view, call, d, role };
  // "Message" on a guest row pre-selects that guest in the message form.
  const messageGuest = (guestId) => {
    setMsgPreset({ guestId, at: Date.now() });
    const el = document.getElementById('messages');
    if (el) {
      el.open = true;
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return html`
    <${Layout} title=${series.title} docTitle=${`${series.title} – ${t('dash.title')}`} homeName=${series.title} onLang=${onLang}>
      <p>
        <${StatusBadge} status=${series.status} />
        ${role === 'owner' && html` <a class="small" href="/admin">← ${t('dash.title')}</a>`}
        ${role === 'cohost' && html` <span class="muted small">${t('manage.asCohost')}</span>`}
      </p>
      <${ErrorBox} error=${d.error} />
      <${NextStep} ...${ctx} />

      <${Section} title=${t('manage.share')} open=${series.status === 'preferences'}>
        <${CopyLink} url=${linkFor.join(series.id, view.joinSecret)} label=${t('manage.joinLink')} note=${t('manage.joinLinkNote')}
          qr=${true} printUrl=${linkFor.print(series.id, view.joinSecret)} />
        <button class="link small" onClick=${() => confirm(t('manage.regenerateConfirm')) && d.run(() => call('POST', '/join-link', {}))}>
          ${t('manage.regenerate')}
        </button>
        <${CopyLink} url=${linkFor.join(series.id, view.joinPlusSecret)} label=${t('manage.joinLinkPlus')} note=${t('manage.joinLinkPlusNote')}
          qr=${true} printUrl=${linkFor.print(series.id, view.joinPlusSecret)} />
        <button class="link small" onClick=${() => confirm(t('manage.regenerateConfirm')) && d.run(() => call('POST', '/join-link', { plusOne: true }))}>
          ${t('manage.regenerate')}
        </button>
      <//>

      ${series.status === 'preferences' && view.live && html`<${LiveLineup} ...${ctx} />`}
      ${(series.status === 'review') && html`<${Review} ...${ctx} />`}
      ${(series.status === 'open' || view.sessions.some((s) => s.final)) && html`<${OpenPhase} ...${ctx} />`}
      <${BringSection} ...${ctx} />
      <${MessagesSection} ...${ctx} preset=${msgPreset} />
      <${Sessions} ...${ctx} />
      <${Guests} ...${ctx} onMessage=${messageGuest} />
      <${Section} title=${t('push.title')} open=${false}>
        <${PushCard} call=${role === 'owner' ? ownerApi : call} lang=${lang} hint=${t(role === 'owner' ? 'push.ownerHint' : 'push.cohostHint')} />
      <//>
      <${Settings} ...${ctx} />
      ${role === 'owner' && html`<${Cohosts} ...${ctx} seriesId=${seriesId} />`}
    <//>
  `;
}

// ───────────────────────── next step banner ─────────────────────────

function NextStep({ view, call, d }) {
  const { series } = view;
  const planned = view.sessions.filter((s) => s.status === 'planned');
  if (series.status === 'preferences') {
    const ranked = view.guests.filter((g) => g.ranking.length > 0).length;
    return html`
      <div class="notice">
        <p>${t('manage.prefsStatus', { guests: view.guests.length, ranked, sessions: planned.length })}</p>
        ${series.deadline && html`<p class="small">${t('series.deadline', { date: fmtDateTime(series.deadline) })} (${fmtRelative(series.deadline)}) · ${t('manage.autoRun')}</p>`}
        <button disabled=${d.busy || planned.length === 0} onClick=${() => confirm(t('manage.runConfirm')) && d.run(() => call('POST', '/allocation', {}))}>
          ${t('manage.runNow')}
        </button>
      </div>
    `;
  }
  if (series.status === 'review') return html`<div class="notice">${t('manage.reviewHint')}</div>`;
  return null;
}

// ───────────────────────── review ─────────────────────────

function Review({ view, call, d }) {
  const p = useData(() => call('GET', '/allocation'), [view]);
  if (p.error) return html`<${ErrorBox} error=${p.error} />`;
  if (!p.data) return html`<${Loading} />`;
  const { seed, result } = p.data;
  const sessions = view.sessions.filter((s) => result.seats[s.id] && !s.final);
  const dropped = view.sessions.filter((s) => result.dropped.includes(s.id));
  const unmet = Object.entries(result.unmet);
  const move = (guestId, from, to) => d.run(() => call('POST', '/allocation/move', { guestId, from, to }));
  const rerun = (keepSeed) => d.run(() => call('POST', '/allocation', keepSeed ? { seed } : {}));
  const withWish = view.guests.filter((g) => g.wishes.length > 0);

  return html`
    <${Section} title=${t('review.title')}>
      <p class="muted small">${t('review.seed', { seed })}</p>
      <ul class="cards">
        ${sessions.map((s) => {
          const seats = result.seats[s.id];
          const wl = result.waitlists[s.id] ?? [];
          return html`<li class="card" key=${s.id}>
            <div class="card-head">
              <strong>${sessionLabel(s)}</strong>
              <span class=${'seats' + (seats.length > s.capacity ? ' over' : '')}>${t('session.seats', { taken: seats.length, capacity: s.capacity })}</span>
            </div>
            <ul class="plain">
              ${seats.map(
                (gid) => html`<li key=${gid} class="move-row">
                  <span>${nameOf(view, gid)} ${view.guests.find((g) => g.id === gid)?.reserved.includes(s.id) ? html`<span class="muted small">(${t('review.reserved')})</span>` : ''}</span>
                  <${MoveSelect} sessions=${sessions} current=${s.id} onMove=${(to) => move(gid, s.id, to)} />
                </li>`,
              )}
            </ul>
            ${wl.length > 0 && html`<div class="small"><span class="label">${t('session.waitlist')}</span> ${wl.map((g, i) => html`<${Chip} key=${g} kind="soft">${i + 1}. ${nameOf(view, g)}<//>`)}</div>`}
            <p><button class="secondary small" disabled=${d.busy}
              onClick=${() => confirm(t('review.fixOnlyConfirm', { date: sessionLabel(s) })) && d.run(() => call('POST', `/sessions/${s.id}/finalize`, {}))}>${t('review.fixOnly')}</button></p>
          </li>`;
        })}
      </ul>

      ${dropped.length > 0 &&
      html`<h3>${t('review.dropped')}</h3>
        <p class="muted small">${t('review.droppedHint', { min: view.series.minToRun })}</p>
        <ul class="plain">
          ${dropped.map(
            (s) => html`<li key=${s.id} class="row">
              <span>${sessionLabel(s)}</span>
              <button class="small secondary" disabled=${d.busy} onClick=${async () => {
                await call('PUT', `/sessions/${s.id}/keep`, { keep: true });
                await rerun(true);
              }}>${t('review.keep')}</button>
            </li>`,
          )}
        </ul>`}

      ${result.displacedReservations.length > 0 &&
      html`<p class="warning">${t('review.displaced', { names: result.displacedReservations.map((r) => nameOf(view, r.guestId)).join(', ') })}</p>`}

      ${unmet.length > 0 &&
      html`<h3>${t('review.unmet')}</h3>
        <ul class="plain">
          ${unmet.map(
            ([gid, n]) => html`<li key=${gid} class="move-row">
              <span>${nameOf(view, gid)} <span class="muted small">${t('review.missing', { n })}</span></span>
              <${MoveSelect} sessions=${sessions} current=${null} onMove=${(to) => to && move(gid, null, to)} />
            </li>`,
          )}
        </ul>`}

      ${withWish.length > 0 &&
      html`<h3>${t('review.wishes')}</h3>
        <ul class="plain small">
          ${withWish.map((g) => {
            const met = result.wishesMet[g.id] ?? [];
            return html`<li key=${g.id}>${g.name} → ${g.wishes.map((w) => html`<${Chip} key=${w} kind=${met.includes(w) ? 'good' : 'soft'}>${met.includes(w) ? '✓ ' : ''}${nameOf(view, w)}<//>`)}</li>`;
          })}
        </ul>`}

      <div class="row">
        <button class="secondary" disabled=${d.busy} onClick=${() => confirm(t('review.rerunConfirm')) && rerun(false)}>${t('review.rerun')}</button>
        <button disabled=${d.busy} onClick=${() => confirm(t('review.publishConfirm')) && d.run(() => call('POST', '/publish'))}>${t('review.publish')}</button>
      </div>
    <//>
  `;
}

function MoveSelect({ sessions, current, onMove }) {
  return html`<select class="small" aria-label=${t('review.moveTo')} value="" onChange=${(e) => {
    const v = e.target.value;
    e.target.value = '';
    if (v) onMove(v === '__none' ? null : v);
  }}>
    <option value="">${t('review.moveTo')}</option>
    ${sessions.filter((s) => s.id !== current).map((s) => html`<option value=${s.id}>${sessionLabel(s)}</option>`)}
    ${current && html`<option value="__none">${t('review.unseat')}</option>`}
  </select>`;
}

// ───────────────────────── open phase ─────────────────────────

function OpenPhase({ view, call, d }) {
  const published = view.series.status === 'open';
  // Before the line-up is published, only the dates fixed individually are shown here.
  const planned = view.sessions.filter((s) => s.status === 'planned' && (published || s.final));
  const manualOffers = planned.flatMap((s) =>
    s.offered.filter((o) => view.guests.find((g) => g.id === o.guestId)?.manual).map((o) => ({ ...o, session: s })),
  );
  const act = (fn) => d.run(fn);

  return html`
    ${manualOffers.length > 0 &&
    html`<div class="offer">
      <strong>${t('open.manualOffers')}</strong>
      <ul class="plain">
        ${manualOffers.map(
          (o) => html`<li key=${o.guestId + o.session.id}>
            ${nameOf(view, o.guestId)} · ${sessionLabel(o.session)} · <span class="small">${t('offer.until', { date: fmtDateTime(o.expires), rel: fmtRelative(o.expires) })}</span>
            <div class="row">
              <button class="small" onClick=${() => act(() => call('POST', `/guests/${o.guestId}/sessions/${o.session.id}/offer`, { accept: true }))}>${t('offer.accept')}</button>
              <button class="small secondary" onClick=${() => act(() => call('POST', `/guests/${o.guestId}/sessions/${o.session.id}/offer`, { accept: false }))}>${t('offer.decline')}</button>
            </div>
          </li>`,
        )}
      </ul>
    </div>`}

    <${Section} title=${published ? t('open.lineup') : t('live.fixed')}>
      <ul class="cards">
        ${planned.map((s) => {
          const inSession = new Set([...s.confirmed, ...s.offered.map((o) => o.guestId)]);
          const addable = view.guests.filter((g) => !inSession.has(g.id));
          return html`<li class="card" key=${s.id}>
            <div class="card-head">
              <strong>${sessionLabel(s)} ${s.final && !published ? html`<span class="badge badge-open">${t('live.fixedBadge')}</span>` : ''}</strong>
              <span><${PushCount} view=${view} ids=${s.confirmed} /> <span class=${'seats' + (s.confirmed.length >= s.capacity ? ' full' : '')}>${t('session.seats', { taken: s.confirmed.length, capacity: s.capacity })}</span></span>
            </div>
            <div class="small">
              ${s.confirmed.map((g) => html`<${Chip} key=${g} onRemove=${() => confirm(t('open.removeConfirm', { name: nameOf(view, g) })) && act(() => call('DELETE', `/guests/${g}/sessions/${s.id}`))}>${nameOf(view, g)}<//>`)}
              ${s.offered.length > 0 && html`<div><span class="label">${t('session.offeredTo')}</span> ${s.offered.map((o) => html`<${Chip} key=${o.guestId} kind="soft" title=${fmtDateTime(o.expires)}>${nameOf(view, o.guestId)} · ${fmtRelative(o.expires)}<//>`)}</div>`}
              ${s.waitlist.length > 0 && html`<div><span class="label">${t('session.waitlist')}</span> ${s.waitlist.map((g, i) => html`<${Chip} key=${g} kind="soft" onRemove=${() => act(() => call('DELETE', `/guests/${g}/sessions/${s.id}`))}>${i + 1}. ${nameOf(view, g)}<//>`)}</div>`}
            </div>
            ${(() => {
              const items = view.bring?.sessions?.[s.id] ?? [];
              return items.length > 0 && html`<p class="small muted">🧺 ${t('bring.lineupStatus', { n: items.filter((i) => i.claims.length).length, total: items.length })}</p>`;
            })()}
            ${addable.length > 0 &&
            html`<select class="small" value="" aria-label=${t('open.assign')} onChange=${(e) => {
              const g = e.target.value;
              e.target.value = '';
              if (g) act(() => call('POST', `/guests/${g}/sessions/${s.id}/assign`));
            }}>
              <option value="">${t('open.assign')}</option>
              ${addable.map((g) => html`<option value=${g.id}>${g.name}</option>`)}
            </select>`}
            ${s.final && !published &&
            html`<p><button class="link small" disabled=${d.busy} onClick=${() => confirm(t('live.reopenConfirm', { date: sessionLabel(s) })) && act(() => call('POST', `/sessions/${s.id}/reopen`))}>${t('live.reopen')}</button></p>`}
          </li>`;
        })}
      </ul>
      <p class="muted small">${t('open.assignHint')}</p>
    <//>
  `;
}

// ───────────────────────── sessions ─────────────────────────

function Sessions({ view, call, d }) {
  const [date, setDate] = useState('');
  const [start, setStart] = useState('19:00');
  const [end, setEnd] = useState('23:00');
  const [cap, setCap] = useState('');
  const editable = view.series.status !== 'finished';

  const add = async (e) => {
    e.preventDefault();
    const startsAt = zurichToIso(date, start);
    let endsAt = zurichToIso(date, end);
    if (endsAt <= startsAt) endsAt = new Date(new Date(endsAt).getTime() + 86_400_000).toISOString(); // past midnight
    await d.run(() => call('POST', '/sessions', { startsAt, endsAt, capacity: cap ? Number(cap) : null }));
    setDate('');
    setCap('');
  };

  return html`
    <${Section} title=${t('sessions.title', { n: view.sessions.filter((s) => s.status === 'planned').length })} open=${view.series.status === 'preferences'}>
      <ul class="cards">
        ${view.sessions.map((s) => {
          const { want, ifNeeded } = interestFor(view, s.id);
          return html`<li class=${'card' + (s.status !== 'planned' ? ' dim' : '')} key=${s.id}>
            <div class="card-head">
              <strong>${sessionLabel(s)}</strong>
              <span class="muted small">${t('session.capacity', { capacity: s.capacity })}</span>
            </div>
            <div class="small">
              ${t('session.want', { n: want.length })} · ${t('session.ifNeeded', { n: ifNeeded.length })}
              ${s.status === 'dropped' && html` · <strong>${t('session.dropped')}</strong>`}
            </div>
            ${s.status !== 'cancelled' && editable &&
            html`<div class="row small">
              <label class="inline"><input type="checkbox" checked=${s.keep} onChange=${(e) => d.run(() => call('PUT', `/sessions/${s.id}/keep`, { keep: e.target.checked }))} /> ${t('sessions.keep')}</label>
              <button class="link danger small" onClick=${() => confirm(t('sessions.cancelConfirm')) && d.run(() => call('POST', `/sessions/${s.id}/cancel`))}>${t('sessions.cancel')}</button>
            </div>`}
          </li>`;
        })}
      </ul>
      ${editable &&
      html`<form class="card" onSubmit=${add}>
        <h3>${t('sessions.add')}</h3>
        <div class="grid3">
          <label>${t('sessions.date')}<input type="date" required value=${date} onInput=${(e) => setDate(e.target.value)} /></label>
          <label>${t('sessions.start')}<input type="time" required value=${start} onInput=${(e) => setStart(e.target.value)} /></label>
          <label>${t('sessions.end')}<input type="time" required value=${end} onInput=${(e) => setEnd(e.target.value)} /></label>
        </div>
        <label>${t('sessions.capacityOverride', { capacity: view.series.capacity })}
          <input type="number" min="1" max="500" value=${cap} placeholder=${view.series.capacity} onInput=${(e) => setCap(e.target.value)} />
        </label>
        <p class="muted small">${t('sessions.tzHint')}</p>
        <button type="submit" disabled=${d.busy || !date}>${t('sessions.addButton')}</button>
      </form>`}
    <//>
  `;
}

// ───────────────────────── guests ─────────────────────────

function Guests({ view, call, d, onMessage }) {
  const [name, setName] = useState('');
  const [newLink, setNewLink] = useState(null);
  const [editing, setEditing] = useState(null);

  const addManual = async (e) => {
    e.preventDefault();
    const r = await d.run(() => call('POST', '/guests', { name: name.trim() }));
    setNewLink({ name: name.trim(), secret: r.secret });
    setName('');
    setEditing(r.guestId);
  };

  return html`
    <${Section} title=${t('guests.title', { n: view.guests.length })} open=${false}>
      ${view.pushEnabled && view.guests.length > 0 &&
      html`<p class="muted small">${t('push.overview', { on: view.guests.filter((g) => view.pushDevices?.[g.id] > 0).length, total: view.guests.length })}</p>`}
      <ul class="plain guest-list">
        ${view.guests.map((g) => html`<${GuestRow} key=${g.id} g=${g} view=${view} call=${call} d=${d} onMessage=${onMessage}
          editing=${editing === g.id} onEdit=${() => setEditing(editing === g.id ? null : g.id)} />`)}
      </ul>
      ${view.guests.length === 0 && html`<p class="muted">${t('guests.none')}</p>`}

      <form class="card" onSubmit=${addManual}>
        <h3>${t('guests.addManual')}</h3>
        <p class="muted small">${t('guests.addManualHint')}</p>
        <label>${t('join.name')}<input required maxlength="60" value=${name} onInput=${(e) => setName(e.target.value)} /></label>
        <button type="submit" disabled=${d.busy || !name.trim()}>${t('guests.add')}</button>
      </form>
      ${newLink &&
      html`<div class="notice"><${CopyLink} url=${linkFor.guest(newLink.secret)} label=${t('guests.linkFor', { name: newLink.name })} note=${t('guests.linkNote')} qr=${true} /></div>`}
    <//>
  `;
}

function GuestRow({ g, view, call, d, editing, onEdit, onMessage }) {
  const [prefs, setPrefs] = useState(prefsOf(g));
  const [link, setLink] = useState(null);
  useEffect(() => setPrefs(prefsOf(g)), [editing]);
  const planned = view.sessions.filter((s) => s.status === 'planned');
  const want = g.ranking.filter((r) => !r.ifNeeded).length;

  return html`
    <li class="guest">
      <div class="row space">
        <span>
          <strong>${g.name}</strong>
          ${view.pushDevices?.[g.id] > 0 && html` <span title=${t('guests.pushOn')} aria-label=${t('guests.pushOn')}>🔔</span>`}
          ${g.manual && html` <${Chip} kind="soft">${t('guests.manual')}<//>`}
          ${g.companionOf
            ? html` <${Chip} kind="soft">${t('guests.plusOf', { name: nameOf(view, g.companionOf) })}<//>`
            : html`${g.companionId && html` <${Chip}>+1 ${nameOf(view, g.companionId)}<//>`}
                <span class="muted small"> · ${t('guests.summary', { desired: g.desired, want, ifNeeded: g.ranking.length - want })}</span>`}
        </span>
        <span class="row">
          <button class="link small" onClick=${() => onMessage(g.id)}>✉️ ${t('msg.short')}</button>
          <button class="link small" onClick=${onEdit}>${editing ? t('common.close') : t('common.edit')}</button>
        </span>
      </div>
      ${g.ranking.length > 0 && !editing &&
      html`<div class="small muted">${g.ranking.map((r, i) => {
        const s = view.sessions.find((x) => x.id === r.sessionId);
        return s ? html`<span key=${r.sessionId}>${i + 1}. ${sessionLabel(s)}${r.ifNeeded ? ' (' + t('rank.ifNeededShort') + ')' : ''}${r.comment ? ' – ' + r.comment : ''}${i < g.ranking.length - 1 ? ' · ' : ''}</span>` : null;
      })}</div>`}

      ${editing &&
      html`<div class="card">
        <h3>${t('guests.prefsFor', { name: g.name })}</h3>
        ${view.series.status !== 'preferences' && html`<p class="muted small">${t('guests.prefsLate')}</p>`}
        <${RankingEditor} sessions=${planned} value=${prefs} onChange=${setPrefs} maxPerGuest=${view.series.maxPerGuest} guests=${view.guests} meId=${g.id} minDesired=${0} />
        <button disabled=${d.busy} onClick=${() => d.run(() => call('PUT', `/guests/${g.id}/preferences`, prefs))}>${t('common.save')}</button>

        ${!g.companionOf && html`<${PlusOneAdmin} g=${g} view=${view} call=${call} d=${d} />`}

        <h3>${t('guests.reserved')}</h3>
        <p class="muted small">${t('guests.reservedHint')}</p>
        ${planned.map(
          (s) => html`<label class="inline" key=${s.id}>
            <input type="checkbox" checked=${g.reserved.includes(s.id)}
              onChange=${(e) => d.run(() => call(e.target.checked ? 'PUT' : 'DELETE', `/guests/${g.id}/reservations/${s.id}`))} />
            ${sessionLabel(s)}
          </label>`,
        )}

        <h3>${t('guests.link')}</h3>
        ${link
          ? html`<${CopyLink} url=${linkFor.guest(link)} note=${t('guests.linkNote')} qr=${true} />`
          : html`<button class="secondary small" onClick=${async () => confirm(t('guests.newLinkConfirm')) && setLink((await d.run(() => call('POST', `/guests/${g.id}/link`), { reload: false })).secret)}>${t('guests.newLink')}</button>`}

        <p><button class="danger small" onClick=${() => confirm(t('guests.removeConfirm', { name: g.name })) && d.run(() => call('DELETE', `/guests/${g.id}`))}>${t('guests.remove')}</button></p>
      </div>`}
    </li>
  `;
}

// ───────────────────────── settings ─────────────────────────

function Settings({ view, call, d }) {
  const s = view.series;
  const dl = s.deadline ? isoToZurich(s.deadline) : { date: '', time: '20:00' };
  const [f, setF] = useState({ ...s, dDate: dl.date, dTime: dl.time, locationAddress: view.location?.address ?? '', locationNotes: view.location?.notes ?? '' });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async (e) => {
    e.preventDefault();
    await d.run(() =>
      call('PATCH', '', {
        title: f.title.trim(),
        description: f.description,
        capacity: Number(f.capacity),
        minToRun: Number(f.minToRun),
        maxPerGuest: Number(f.maxPerGuest),
        offerHours: Number(f.offerHours),
        deadline: f.dDate ? zurichToIso(f.dDate, f.dTime || '20:00') : null,
        locationAddress: f.locationAddress,
        locationNotes: f.locationNotes,
      }),
    );
  };
  return html`
    <${Section} title=${t('settings.section')} open=${false}>
      <form onSubmit=${save}>
        <label>${t('settings.title')}<input required maxlength="100" value=${f.title} onInput=${set('title')} /></label>
        <label>${t('settings.description')}<textarea rows="4" maxlength="4000" value=${f.description} onInput=${set('description')} /></label>
        <div class="grid3">
          <label>${t('settings.capacity')}<input type="number" min="1" max="500" value=${f.capacity} onInput=${set('capacity')} /></label>
          <label>${t('settings.minToRun')}<input type="number" min="0" max="500" value=${f.minToRun} onInput=${set('minToRun')} /></label>
          <label>${t('settings.maxPerGuest')}<input type="number" min="1" max="100" value=${f.maxPerGuest} onInput=${set('maxPerGuest')} /></label>
        </div>
        <div class="grid3">
          <label>${t('settings.deadlineDate')}<input type="date" value=${f.dDate} onInput=${set('dDate')} /></label>
          <label>${t('settings.deadlineTime')}<input type="time" value=${f.dTime} onInput=${set('dTime')} /></label>
          <label>${t('settings.offerHours')}<input type="number" min="1" max="168" value=${f.offerHours} onInput=${set('offerHours')} /></label>
        </div>
        <p class="muted small">${t('settings.hint')}</p>
        <h3>📍 ${t('settings.location')}</h3>
        <label>${t('settings.locationAddress')}<textarea rows="2" maxlength="300" value=${f.locationAddress} onInput=${set('locationAddress')} /></label>
        <label>${t('settings.locationNotes')}<textarea rows="3" maxlength="1000" placeholder=${t('settings.locationNotesPlaceholder')} value=${f.locationNotes} onInput=${set('locationNotes')} /></label>
        <p class="muted small">${t('settings.locationHint')}</p>
        <button type="submit" disabled=${d.busy}>${t('common.save')}</button>
      </form>
    <//>
  `;
}

// ───────────────────────── co-hosts (owner only) ─────────────────────────

function Cohosts({ view, d, seriesId }) {
  const owner = ownerSeriesApi(seriesId);
  const list = useData(() => owner('GET', '/cohosts'), [seriesId]);
  const [label, setLabel] = useState('');
  const [created, setCreated] = useState(null);

  const add = async (e) => {
    e.preventDefault();
    const r = await d.run(() => owner('POST', '/cohosts', { label: label.trim() || '—' }), { reload: false });
    setCreated({ label: label.trim(), secret: r.secret });
    setLabel('');
    list.reload();
  };

  return html`
    <${Section} title=${t('cohosts.title')} open=${false}>
      <p class="muted small">${t('cohosts.hint')}</p>
      <ul class="plain">
        ${(list.data?.cohosts ?? []).map(
          (c) => html`<li key=${c.id} class="row space">
            <span>${c.label} ${c.revoked_at && html`<span class="muted small">(${t('cohosts.revoked')})</span>`}</span>
            ${!c.revoked_at && html`<button class="link danger small" onClick=${async () => {
              if (!confirm(t('cohosts.revokeConfirm'))) return;
              await d.run(() => owner('DELETE', `/cohosts/${c.id}`), { reload: false });
              list.reload();
            }}>${t('cohosts.revoke')}</button>`}
          </li>`,
        )}
      </ul>
      <form class="row" onSubmit=${add}>
        <input maxlength="40" placeholder=${t('cohosts.label')} value=${label} onInput=${(e) => setLabel(e.target.value)} />
        <button type="submit" disabled=${d.busy}>${t('cohosts.add')}</button>
      </form>
      ${created && html`<div class="notice"><${CopyLink} url=${linkFor.cohost(created.secret)} label=${t('cohosts.linkFor', { name: created.label })} note=${t('cohosts.linkNote')} /></div>`}

      <h3>${t('manage.danger')}</h3>
      <button class="danger" onClick=${async () => {
        if (prompt(t('manage.deleteConfirm', { title: view.series.title })) !== view.series.title) return;
        await d.run(() => owner('DELETE', ''), { reload: false });
        location.href = '/admin';
      }}>${t('manage.delete')}</button>
    <//>
  `;
}

// ───────────────────────── notifications overview ─────────────────────────

/** "🔔 3/5": guests of a list who have notifications on (on at least one device). */
function PushCount({ view, ids }) {
  if (!view.pushEnabled || !ids.length) return null;
  const on = ids.filter((id) => view.pushDevices?.[id] > 0).length;
  return html`<span class="muted small push-count" title=${t('push.overview', { on, total: ids.length })}>🔔 ${on}/${ids.length}</span>`;
}

// ───────────────────────── messages to guests ─────────────────────────

function MessagesSection({ view, call, d, preset }) {
  const history = useData(() => call('GET', '/messages'), [view.series.id]);
  const [to, setTo] = useState('all');
  const [chosen, setChosen] = useState([]);
  useEffect(() => {
    if (!preset) return;
    setTo('choose');
    setChosen([preset.guestId]);
  }, [preset?.at]);
  const [text, setText] = useState('');
  const [result, setResult] = useState(null);
  const planned = view.sessions.filter((s) => s.status === 'planned');
  // Guests who could turn notifications on but haven't (guests you added without their own link can't).
  const withoutPush = view.guests.filter((g) => !g.manual && !(view.pushDevices?.[g.id] > 0)).map((g) => g.id);
  const prepareReminder = () => {
    setTo('choose');
    setChosen(withoutPush);
    setText(t('msg.pushReminder'));
  };
  const seated = (s) => [...s.confirmed, ...s.offered.map((o) => o.guestId)];
  const bell = (id) => (view.pushDevices?.[id] > 0 ? ' 🔔' : '');
  const toggle = (id) => setChosen(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);
  const target = to === 'all' ? { all: true } : to === 'choose' ? { guestIds: chosen } : { sessionId: to };
  const count = to === 'all' ? view.guests.length : to === 'choose' ? chosen.length : seated(planned.find((s) => s.id === to) ?? { confirmed: [], offered: [] }).length;

  const send = async (e) => {
    e.preventDefault();
    const r = await d.run(() => call('POST', '/messages', { text: text.trim(), to: target }), { reload: false });
    setResult(r.recipients);
    setText('');
    history.reload();
  };

  return html`
    <${Section} title=${t('msg.title')} open=${false} id="messages">
      ${view.pushEnabled && withoutPush.length > 0 &&
      html`<p><button class="secondary small" onClick=${prepareReminder}>${t('msg.pushReminderButton', { n: withoutPush.length })}</button></p>`}
      <form onSubmit=${send}>
        <label>${t('msg.to')}
          <select value=${to} onChange=${(e) => setTo(e.target.value)}>
            <option value="all">${t('msg.toAll', { n: view.guests.length })}</option>
            ${view.series.status === 'open' &&
            planned.map((s) => html`<option value=${s.id}>${t('msg.toSession', { date: sessionLabel(s), n: seated(s).length })}</option>`)}
            <option value="choose">${t('msg.toChoose')}</option>
          </select>
        </label>
        ${to === 'choose' &&
        html`<div class="chips">
          ${view.guests.map(
            (g) => html`<button type="button" class=${'chip toggle' + (chosen.includes(g.id) ? ' on' : '')} aria-pressed=${chosen.includes(g.id)}
              onClick=${() => toggle(g.id)}>${g.name}${bell(g.id)}</button>`,
          )}
        </div>`}
        <label>${t('msg.text')}
          <textarea rows="3" maxlength="500" placeholder=${t('msg.placeholder')} value=${text} onInput=${(e) => setText(e.target.value)} />
        </label>
        <p class="muted small">${view.pushEnabled ? t('msg.hint') : t('msg.pushOff')}</p>
        <button type="submit" disabled=${d.busy || !text.trim() || count === 0}>${t('msg.send', { n: count })}</button>
      </form>

      ${result &&
      html`<div class="notice">
        <strong>${t('msg.sent', { n: result.length, pushed: result.filter((r) => r.devices > 0).length })}</strong>
        <ul class="plain small">
          ${result.map(
            (r) => html`<li key=${r.guestId}>${nameOf(view, r.guestId)}: ${r.devices > 0 ? html`<span class="ok">✓ ${t('msg.notified')}</span>` : html`<span class="muted">${t('msg.noPush')}</span>`}</li>`,
          )}
        </ul>
      </div>`}

      <h3>${t('msg.history')}</h3>
      ${history.data?.messages.length === 0 && html`<p class="muted small">${t('msg.none')}</p>`}
      <ul class="plain">
        ${(history.data?.messages ?? []).map(
          (m) => html`<li key=${m.id} class="message">
            <div class="muted small">${fmtDateTime(m.createdAt)}${m.sender && m.sender !== 'owner' ? ' · ' + m.sender : ''}</div>
            <div class="description">${m.body}</div>
            <div class="chips small">${m.recipients.map((r) => html`<${Chip} key=${r.guestId} kind=${r.devices > 0 ? 'good' : 'soft'}>${r.devices > 0 ? '🔔 ' : ''}${r.name}<//>`)}</div>
          </li>`,
        )}
      </ul>
    <//>
  `;
}

// ───────────────────────── who brings what ─────────────────────────

function ItemForm({ onAdd, busy, placeholder }) {
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    await onAdd(name.trim(), note.trim());
    setName('');
    setNote('');
  };
  return html`<form class="bring-add-org" onSubmit=${submit}>
    <input maxlength="60" placeholder=${placeholder ?? t('bring.itemName')} value=${name} onInput=${(e) => setName(e.target.value)} />
    <input maxlength="120" placeholder=${t('bring.itemNote')} value=${note} onInput=${(e) => setNote(e.target.value)} />
    <button type="submit" class="small" disabled=${busy || !name.trim()}>${t('bring.add')}</button>
  </form>`;
}

function BringSection({ view, call, d }) {
  const bring = view.bring ?? { template: [], sessions: {} };
  const planned = view.sessions.filter((s) => s.status === 'planned');
  const act = (fn) => d.run(fn);
  return html`
    <${Section} title=${t('bring.title')} open=${false} id="bring">
      <h3>${t('bring.template')}</h3>
      <p class="muted small">${t('bring.templateHint')}</p>
      <ul class="plain">
        ${bring.template.map(
          (i) => html`<li key=${i.id} class="row space">
            <span>${i.name}${i.note && html` <span class="muted small">· ${i.note}</span>`}</span>
            <button class="chip-x" aria-label=${t('common.remove')} onClick=${() => confirm(t('bring.removeTemplateConfirm', { name: i.name })) && act(() => call('DELETE', `/bring/template/${i.id}`))}>×</button>
          </li>`,
        )}
      </ul>
      <${ItemForm} busy=${d.busy} onAdd=${(name, note) => act(() => call('POST', '/bring/template', { name, note }))} />

      <h3>${t('bring.perDate')}</h3>
      <ul class="cards">
        ${planned.map((s) => {
          const items = bring.sessions[s.id] ?? [];
          const coming = s.confirmed;
          return html`<li class="card" key=${s.id}>
            <div class="card-head">
              <strong>${sessionLabel(s)}</strong>
              ${items.length > 0 && html`<span class="small muted">${t('bring.covered', { n: items.filter((i) => i.claims.length).length, total: items.length })}</span>`}
            </div>
            <ul class="plain">
              ${items.map((i) => {
                const free = coming.filter((g) => !i.claims.some((c) => c.guestId === g));
                return html`<li key=${i.id} class=${'bring-item' + (i.claims.length ? '' : ' open')}>
                  <div class="bring-head">
                    <span><strong>${i.name}</strong>${i.note && html` <span class="muted small">· ${i.note}</span>`}
                      ${!i.claims.length && html` <span class="badge badge-preferences">${t('bring.open')}</span>`}</span>
                    <button class="chip-x" aria-label=${t('common.remove')} onClick=${() => confirm(t('bring.removeConfirm', { name: i.name })) && act(() => call('DELETE', `/items/${i.id}`))}>×</button>
                  </div>
                  <div class="small">
                    ${i.claims.map((c) => html`<${Chip} key=${c.guestId} onRemove=${() => act(() => call('DELETE', `/items/${i.id}/claims/${c.guestId}`))}>${nameOf(view, c.guestId)}${c.note ? ' · ' + c.note : ''}<//>`)}
                    ${free.length > 0 &&
                    html`<select class="small" value="" aria-label=${t('bring.claimFor')} onChange=${(e) => {
                      const g = e.target.value;
                      e.target.value = '';
                      if (g) act(() => call('PUT', `/items/${i.id}/claims/${g}`, {}));
                    }}>
                      <option value="">${t('bring.claimFor')}</option>
                      ${free.map((g) => html`<option value=${g}>${nameOf(view, g)}</option>`)}
                    </select>`}
                  </div>
                </li>`;
              })}
            </ul>
            <${ItemForm} busy=${d.busy} placeholder=${t('bring.addForDate')} onAdd=${(name, note) => act(() => call('POST', `/sessions/${s.id}/items`, { name, note }))} />
          </li>`;
        })}
      </ul>
      ${view.series.status !== 'open' && html`<p class="muted small">${t('bring.beforeOpen')}</p>`}
    <//>
  `;
}

// ───────────────────────── live line-up (preference round) ─────────────────────────

function reasonText(view, r) {
  if (r.type === 'belowMin') return t('live.reason.belowMin', { interested: r.interested, min: r.min });
  if (r.type === 'draw') return t('live.reason.draw');
  if (r.type === 'prefers') {
    const s = view.sessions.find((x) => x.id === r.sessionId);
    return t('live.reason.prefers', { name: nameOf(view, r.guestId), date: s ? sessionLabel(s) : '?' });
  }
  return r.type;
}

/** Proposal recalculated with every change; stable dates can be fixed one by one. */
function LiveLineup({ view, call, d }) {
  const live = view.live;
  const byId = Object.fromEntries(view.sessions.map((s) => [s.id, s]));
  const dates = live.dates.filter((x) => byId[x.sessionId]);
  const fix = (x, force) => {
    const s = byId[x.sessionId];
    const msg = force
      ? t('live.fixAnywayConfirm', { reasons: x.reasons.map((r) => '• ' + reasonText(view, r)).join('\n') })
      : t('live.fixConfirm', { date: sessionLabel(s) });
    if (confirm(msg)) d.run(() => call('POST', `/sessions/${x.sessionId}/finalize`, force ? { force: true } : {}));
  };
  return html`
    <${Section} title=${t('live.title')} id="live">
      <p class="muted small">${t('live.hint')}</p>
      <ul class="cards">
        ${dates.map((x) => {
          const s = byId[x.sessionId];
          return html`<li key=${x.sessionId} class=${'card' + (x.stable ? ' stable' : '')}>
            <div class="card-head">
              <strong>${sessionLabel(s)}</strong>
              <span><${PushCount} view=${view} ids=${x.seats} /> <span class="seats">${x.dropped ? '–' : t('session.seats', { taken: x.seats.length, capacity: s.capacity })}</span></span>
            </div>
            ${x.stable
              ? html`<p class="ok small">✓ ${t(x.stable === 'full' ? 'live.readyFull' : 'live.readyUncontested')}</p>`
              : html`<div class="small"><strong>${x.dropped ? t('live.dropped') : t('live.notYet')}</strong>
                  <ul class="reasons">${x.reasons.map((r, i) => html`<li key=${i}>${reasonText(view, r)}</li>`)}</ul></div>`}
            <div class="small">
              ${x.seats.map((g) => html`<${Chip} key=${g}>${nameOf(view, g)}<//>`)}
              ${x.waitlist.length > 0 && html`<div><span class="label">${t('session.waitlist')}</span> ${x.waitlist.map((g, i) => html`<${Chip} key=${g} kind="soft">${i + 1}. ${nameOf(view, g)}<//>`)}</div>`}
            </div>
            ${!x.dropped &&
            html`<p>${x.stable
              ? html`<button class="small" disabled=${d.busy} onClick=${() => fix(x, false)}>${t('live.fix')}</button>`
              : x.seats.length > 0 && html`<button class="secondary small" disabled=${d.busy} onClick=${() => fix(x, true)}>${t('live.fixAnyway')}</button>`}</p>`}
          </li>`;
        })}
      </ul>
    <//>
  `;
}

/** Organizer: allow a +1 for a guest, or add one for them (e.g. for guests you added yourself). */
function PlusOneAdmin({ g, view, call, d }) {
  const [name, setName] = useState('');
  return html`
    <h3>+1</h3>
    <label class="inline">
      <input type="checkbox" checked=${g.plusOne} onChange=${(e) => d.run(() => call('PUT', `/guests/${g.id}/plus-one`, { allowed: e.target.checked }))} />
      ${t('guests.plusAllowed')}
    </label>
    ${g.companionId
      ? html`<p class="small">${t('plus.bringing', { name: nameOf(view, g.companionId) })}</p>`
      : html`<form class="row" onSubmit=${async (e) => {
          e.preventDefault();
          await d.run(() => call('PUT', `/guests/${g.id}/companion`, { name: name.trim() }));
          setName('');
        }}>
          <input maxlength="60" placeholder=${t('plus.namePlaceholder')} value=${name} onInput=${(e) => setName(e.target.value)} />
          <button type="submit" class="small secondary" disabled=${d.busy || !name.trim()}>${t('guests.addPlus')}</button>
        </form>`}
  `;
}
