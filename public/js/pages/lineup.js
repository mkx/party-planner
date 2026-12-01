// Organizer overview of the line-up in every phase:
//  - StatusOverview: key numbers and a to-do list of what needs attention (D)
//  - Board: one column per date with seats, offers, free seats, waitlist and actions (B)
//  - Matrix: guests × dates with rank and outcome, optional on larger screens (C)
import { html, useState, useEffect } from '../lib.js';
import { t } from '../i18n.js';
import { Section, Chip, sessionLabel, nameOf } from '../components.js';
import { fmtDateTime, fmtRelative } from '../time.js';

// ───────────────────────── model ─────────────────────────

/**
 * One entry per upcoming date, in a common shape for all phases:
 * live proposal (preference round), fixed date, or published line-up.
 */
export function lineupModel(view) {
  const status = view.series.status;
  const live = new Map((view.live?.dates ?? []).map((x) => [x.sessionId, x]));
  return view.sessions
    .filter((s) => s.status === 'planned' || s.status === 'dropped')
    // Under review the proposal has its own section; here only dates already fixed.
    .filter((s) => status !== 'review' || s.final)
    .map((s) => {
      const l = live.get(s.id);
      if (s.final || status === 'open' || status === 'finished' || !l)
        return {
          s,
          kind: s.final && status !== 'open' ? 'fixed' : status === 'open' || status === 'finished' ? 'open' : 'pending',
          seats: s.confirmed,
          offered: s.offered,
          waitlist: s.waitlist,
          dropped: s.status === 'dropped',
          stable: null,
          reasons: [],
        };
      return { s, kind: 'live', seats: l.seats, offered: [], waitlist: l.waitlist, dropped: l.dropped, stable: l.stable, reasons: l.reasons };
    });
}

export function reasonText(view, r) {
  if (r.type === 'belowMin') return t('live.reason.belowMin', { interested: r.interested, min: r.min });
  if (r.type === 'draw') return t('live.reason.draw');
  if (r.type === 'prefers') {
    const s = view.sessions.find((x) => x.id === r.sessionId);
    return t('live.reason.prefers', { name: nameOf(view, r.guestId), date: s ? sessionLabel(s) : '?' });
  }
  return r.type;
}

const shortDate = (s) => sessionLabel(s).split(',')[0];
const label = (view, id) => {
  const g = view.guests.find((x) => x.id === id);
  return g?.companionOf ? `${g.name} (+1)` : g?.name ?? '?';
};

// ───────────────────────── D · status & to-dos ─────────────────────────

export function StatusOverview({ view, call, d, onMessage }) {
  const cols = lineupModel(view);
  const active = cols.filter((c) => !c.dropped);
  const seated = new Set(active.flatMap((c) => c.seats));
  const waiting = new Set(active.flatMap((c) => c.waitlist).filter((g) => !seated.has(g)));
  const settled = active.filter((c) => c.kind === 'fixed' || c.kind === 'open' || c.stable).length;
  const act = (fn) => d.run(fn);
  const todos = [];

  // Preference round: what can be decided, and what blocks it.
  for (const c of cols.filter((c) => c.kind === 'live')) {
    if (c.stable)
      todos.push({
        tone: 'go',
        title: t('todo.ready', { date: shortDate(c.s) }),
        text: `${c.seats.length}/${c.s.capacity} · ${c.seats.map((g) => label(view, g)).join(', ')}`,
        action: [t('live.fix'), () => confirm(t('live.fixConfirm', { date: sessionLabel(c.s) })) && act(() => call('POST', `/sessions/${c.s.id}/finalize`, {}))],
      });
    else if (c.dropped)
      todos.push({
        tone: 'warn',
        title: t('todo.dropped', { date: shortDate(c.s) }),
        text: c.reasons.map((r) => reasonText(view, r)).join(' · '),
        action: [t('todo.keep'), () => act(() => call('PUT', `/sessions/${c.s.id}/keep`, { keep: true }))],
      });
    else if (c.reasons.length) todos.push({ tone: '', title: t('todo.notYet', { date: shortDate(c.s) }), text: c.reasons.map((r) => reasonText(view, r)).join(' · ') });
  }
  if (view.series.status === 'preferences') {
    const noPick = view.guests.filter((g) => !g.companionOf && !g.ranking.length && !g.reserved.length);
    const selfPick = noPick.filter((g) => !g.manual);
    const manual = noPick.filter((g) => g.manual); // added by you without their own link: you choose for them
    if (selfPick.length)
      todos.push({
        tone: '',
        title: t('todo.noPick', { n: selfPick.length }),
        text: selfPick.map((g) => g.name).join(', '),
        action: [t('msg.short'), () => onMessage(selfPick.map((g) => g.id))],
      });
    if (manual.length) todos.push({ tone: '', title: t('todo.manualPrefs', { n: manual.length }), text: manual.map((g) => g.name).join(', ') });
  }
  if (waiting.size)
    todos.push({ tone: '', title: t('todo.waiting', { n: waiting.size }), text: [...waiting].map((g) => label(view, g)).join(', ') });

  // Fixed or published dates: free seats while people still have no date.
  const seatedAnywhere = new Set(cols.filter((c) => c.kind !== 'live').flatMap((c) => [...c.seats, ...c.offered.map((o) => o.guestId)]));
  const withoutDate = view.guests.filter((g) => !g.companionOf && !seatedAnywhere.has(g.id) && !waiting.has(g.id));
  if (view.series.status === 'open' && withoutDate.length) {
    const freeDates = cols
      .filter((c) => c.kind === 'open' && !c.dropped && new Date(c.s.startsAt) > new Date() && !c.waitlist.length)
      .map((c) => ({ c, free: c.s.capacity - c.seats.length - c.offered.length }))
      .filter((x) => x.free > 0);
    if (freeDates.length) {
      const reachable = withoutDate.filter((g) => !g.manual);
      todos.push({
        tone: '',
        title: t('todo.freeSeats', { dates: freeDates.map((x) => `${shortDate(x.c.s)} (${x.free})`).join(', ') }),
        text: t('todo.withoutDate', { names: withoutDate.map((g) => g.name).join(', ') }),
        ...(reachable.length ? { action: [t('msg.short'), () => onMessage(reachable.map((g) => g.id))] } : {}),
      });
    }
  }

  // Fixed or published dates: offers, open bring-list items.
  for (const c of cols.filter((c) => c.kind !== 'live' && !c.dropped)) {
    for (const o of c.offered) {
      const g = view.guests.find((x) => x.id === o.guestId);
      if (g?.manual)
        todos.push({
          tone: 'go',
          title: t('todo.manualOffer', { name: g.name, date: shortDate(c.s) }),
          text: t('offer.until', { date: fmtDateTime(o.expires), rel: fmtRelative(o.expires) }),
          action: [t('offer.accept'), () => act(() => call('POST', `/guests/${g.id}/sessions/${c.s.id}/offer`, { accept: true }))],
          action2: [t('offer.decline'), () => act(() => call('POST', `/guests/${g.id}/sessions/${c.s.id}/offer`, { accept: false }))],
        });
      else if (!g?.companionOf) todos.push({ tone: '', title: t('todo.offer', { name: label(view, o.guestId), date: shortDate(c.s) }), text: t('offer.until', { date: fmtDateTime(o.expires), rel: fmtRelative(o.expires) }) });
    }
    const items = view.bring?.sessions?.[c.s.id] ?? [];
    const open = items.filter((i) => !i.claims.length);
    if (open.length && new Date(c.s.startsAt).getTime() - Date.now() < 14 * 86_400_000)
      todos.push({ tone: '', title: t('todo.bringOpen', { n: open.length, date: shortDate(c.s) }), text: open.map((i) => i.name).join(', ') });
  }

  const total = view.guests.length;
  return html`
    <div class="kpis">
      <div class="kpi"><b>${total}</b><span>${t('kpi.guests')}</span></div>
      <div class="kpi"><b>${seated.size}</b><span>${t(view.series.status === 'preferences' ? 'kpi.placed' : 'kpi.seated')}</span></div>
      <div class="kpi"><b>${waiting.size}</b><span>${t('kpi.waiting')}</span></div>
      <div class="kpi"><b>${settled}/${active.length}</b><span>${t(view.series.status === 'preferences' ? 'kpi.stable' : 'kpi.fixed')}</span></div>
    </div>
    ${todos.length > 0 &&
    html`<ul class="todo">
      ${todos.slice(0, 8).map(
        (x, i) => html`<li key=${i} class=${x.tone}>
          <strong>${x.title}</strong>
          ${x.text && html`<div class="small muted">${x.text}</div>`}
          ${(x.action || x.action2) &&
          html`<div class="row">
            ${x.action && html`<button class="small" disabled=${d.busy} onClick=${x.action[1]}>${x.action[0]}</button>`}
            ${x.action2 && html`<button class="small secondary" disabled=${d.busy} onClick=${x.action2[1]}>${x.action2[0]}</button>`}
          </div>`}
        </li>`,
      )}
    </ul>`}
    ${todos.length === 0 && html`<p class="muted small">${t('todo.none')}</p>`}
  `;
}

// ───────────────────────── B · board ─────────────────────────

const badgeFor = (c) =>
  c.dropped
    ? html`<span class="badge badge-dropped">${t('board.dropped')}</span>`
    : c.kind === 'live'
      ? c.stable
        ? html`<span class="badge badge-open">${t('board.ready')}</span>`
        : html`<span class="badge badge-preferences">${t('board.notYet')}</span>`
      : c.kind === 'fixed'
        ? html`<span class="badge badge-open">${t('live.fixedBadge')}</span>`
        : null;

export function Board({ view, call, d }) {
  const cols = lineupModel(view);
  const editable = (c) => c.kind === 'fixed' || c.kind === 'open';
  const act = (fn) => d.run(fn);
  return html`
    <div class="board" role="list">
      ${cols.map((c) => {
        const used = c.seats.length + c.offered.length;
        const free = Math.max(0, c.s.capacity - used);
        const inDate = new Set([...c.seats, ...c.offered.map((o) => o.guestId)]);
        const addable = view.guests.filter((g) => !inDate.has(g.id));
        const items = view.bring?.sessions?.[c.s.id] ?? [];
        return html`<div role="listitem" key=${c.s.id} class=${'col' + (c.stable || c.kind === 'fixed' ? ' ok' : '') + (c.dropped ? ' dim' : '')}>
          <div class="col-head">
            <strong>${shortDate(c.s)}</strong>
            <span class="small muted">${sessionLabel(c.s).split(', ')[1] ?? ''}</span>
            <div class="row small">${badgeFor(c)} <span class="seats">${c.seats.length}/${c.s.capacity}</span></div>
          </div>
          ${c.seats.map(
            (g) => html`<div class="slot" key=${g}>
              <span>${label(view, g)}${view.pushDevices?.[g] > 0 ? ' 🔔' : ''}</span>
              ${editable(c) && html`<button class="chip-x" aria-label=${t('common.remove')}
                onClick=${() => confirm(t('open.removeConfirm', { name: nameOf(view, g) })) && act(() => call('DELETE', `/guests/${g}/sessions/${c.s.id}`))}>×</button>`}
            </div>`,
          )}
          ${c.offered.map((o) => html`<div class="slot off" key=${o.guestId} title=${fmtDateTime(o.expires)}>${label(view, o.guestId)} · ${t('board.offer')}</div>`)}
          ${Array.from({ length: c.dropped ? 0 : free }, (_, i) => html`<div class="slot empty" key=${'e' + i}></div>`)}
          ${c.waitlist.length > 0 &&
          html`<div class="col-wait small"><span class="label">${t('session.waitlist')}</span> ${c.waitlist.map((g, i) => `${i + 1}. ${label(view, g)}`).join(', ')}</div>`}
          ${c.kind === 'live' && !c.stable && c.reasons.length > 0 &&
          html`<ul class="reasons small">${c.reasons.map((r, i) => html`<li key=${i}>${reasonText(view, r)}</li>`)}</ul>`}
          ${items.length > 0 && html`<div class="small muted">🧺 ${items.filter((i) => i.claims.length).length}/${items.length}</div>`}
          <div class="col-actions">
            ${c.kind === 'live' && !c.dropped && c.stable &&
            html`<button class="small" disabled=${d.busy}
              onClick=${() => confirm(t('live.fixConfirm', { date: sessionLabel(c.s) })) && act(() => call('POST', `/sessions/${c.s.id}/finalize`, {}))}>${t('live.fix')}</button>`}
            ${c.kind === 'live' && !c.dropped && !c.stable && c.seats.length > 0 &&
            html`<button class="small secondary" disabled=${d.busy}
              onClick=${() => confirm(t('live.fixAnywayConfirm', { reasons: c.reasons.map((r) => '• ' + reasonText(view, r)).join('\n') })) && act(() => call('POST', `/sessions/${c.s.id}/finalize`, { force: true }))}>${t('live.fixAnyway')}</button>`}
            ${c.kind === 'fixed' &&
            html`<button class="link small" disabled=${d.busy}
              onClick=${() => confirm(t('live.reopenConfirm', { date: sessionLabel(c.s) })) && act(() => call('POST', `/sessions/${c.s.id}/reopen`))}>${t('live.reopen')}</button>`}
            ${editable(c) && addable.length > 0 &&
            html`<select class="small" value="" aria-label=${t('open.assign')} onChange=${(e) => {
              const g = e.target.value;
              e.target.value = '';
              if (g) act(() => call('POST', `/guests/${g}/sessions/${c.s.id}/assign`));
            }}>
              <option value="">${t('open.assign')}</option>
              ${addable.map((g) => html`<option value=${g.id}>${label(view, g.id)}</option>`)}
            </select>`}
          </div>
        </div>`;
      })}
    </div>
  `;
}

// ───────────────────────── C · matrix ─────────────────────────

export function Matrix({ view }) {
  const cols = lineupModel(view);
  const hosts = view.guests.filter((g) => !g.companionOf);
  const cell = (g, c) => {
    const pos = g.ranking.findIndex((r) => r.sessionId === c.s.id);
    const r = g.ranking[pos];
    const rank = pos < 0 ? '' : r.ifNeeded ? '·' : String(pos + 1);
    const state = c.seats.includes(g.id) ? '●' : c.offered.some((o) => o.guestId === g.id) ? '◐' : c.waitlist.includes(g.id) ? '○' : '';
    return html`<td class="m-cell"><span class=${pos === 0 && !r?.ifNeeded ? 'm-first' : 'm-rank'}>${rank}</span>${state}</td>`;
  };
  return html`
    <div class="matrix-wrap">
      <table class="matrix">
        <thead><tr><th>${t('matrix.guest')}</th>${cols.map((c) => html`<th key=${c.s.id}>${shortDate(c.s)}</th>`)}</tr></thead>
        <tbody>
          ${hosts.map((g) => html`<tr key=${g.id}><td>${g.name}${g.companionId ? html` <span class="muted small">+1</span>` : ''}</td>${cols.map((c) => cell(g, c))}</tr>`)}
        </tbody>
        <tfoot>
          <tr><td><strong>${t('matrix.seats')}</strong></td>${cols.map((c) => html`<td key=${c.s.id}><strong>${c.seats.length}/${c.s.capacity}</strong></td>`)}</tr>
          <tr><td></td>${cols.map((c) => html`<td key=${c.s.id}>${badgeFor(c)}</td>`)}</tr>
        </tfoot>
      </table>
      <p class="muted small">${t('matrix.legend')}</p>
    </div>
  `;
}

// ───────────────────────── section ─────────────────────────

/** "Line-up" section: status and to-dos, then board – or matrix on larger screens. */
export function LineupSection({ view, call, d, onMessage }) {
  const wide = useWide();
  const [mode, setMode] = useState('board');
  const hasDates = lineupModel(view).length > 0;
  if (!hasDates) return null;
  return html`
    <${Section} title=${t('board.title')} id="lineup">
      <${StatusOverview} view=${view} call=${call} d=${d} onMessage=${onMessage} />
      ${wide &&
      html`<div class="row view-switch" role="tablist">
        <button class=${'small' + (mode === 'board' ? '' : ' secondary')} role="tab" aria-selected=${mode === 'board'} onClick=${() => setMode('board')}>${t('board.board')}</button>
        <button class=${'small' + (mode === 'matrix' ? '' : ' secondary')} role="tab" aria-selected=${mode === 'matrix'} onClick=${() => setMode('matrix')}>${t('board.matrix')}</button>
      </div>`}
      ${wide && mode === 'matrix' ? html`<${Matrix} view=${view} />` : html`<${Board} view=${view} call=${call} d=${d} />`}
      ${view.series.status === 'preferences' && html`<p class="muted small">${t('live.hint')}</p>`}
    <//>
  `;
}

function useWide() {
  const q = '(min-width: 760px)';
  const [wide, setWide] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const m = matchMedia(q);
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide;
}
