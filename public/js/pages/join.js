import { html, useState } from '../lib.js';
import { t, getLang } from '../i18n.js';
import { api, guestApi } from '../api.js';
import { DateChoice } from './guest.js';
import { Composition } from '../art.js';
import { Layout, Loading, ErrorBox, StatusBadge, useData, sessionLabel, linkFor } from '../components.js';
import { rememberLink, savedLinks } from '../store.js';
import { fmtDateTime } from '../time.js';

export function Join({ seriesId, secret, onLang }) {
  const info = useData(() => api('POST', `/api/join/${encodeURIComponent(seriesId)}/info`, { body: { secret } }), [seriesId, secret]);
  const [name, setName] = useState('');
  const [date, setDate] = useState(null);
  const [companion, setCompanion] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const existing = savedLinks().find((l) => l.kind === 'guest' && l.seriesId === seriesId);

  const join = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api('POST', `/api/join/${encodeURIComponent(seriesId)}`, { body: { secret, name: name.trim(), lang: getLang(), ...(companion.trim() ? { companionName: companion.trim() } : {}) } });
      // The date picked here is the guest's first (and in the simple flow only) choice.
      if (date) await guestApi(r.secret)('PUT', '/preferences', { ranking: [{ sessionId: date }], aboveDivider: 1, desired: 1 }).catch(() => {});
      rememberLink({ kind: 'guest', seriesId, title: info.data.series.title, secret: r.secret });
      try {
        sessionStorage.setItem('pp.new', '1');
      } catch {}
      location.href = linkFor.guest(r.secret);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };

  if (info.error) return html`<${Layout} onLang=${onLang}><${ErrorBox} error=${info.error} /><//>`;
  if (!info.data) return html`<${Layout} onLang=${onLang}><${Loading} /><//>`;
  const { series, sessions, guestCount } = info.data;
  const planned = sessions.filter((s) => s.status === 'planned');
  // Dates fixed early are full or booked directly later; only open dates can be picked here.
  const pickable = planned.filter((s) => !s.final);
  const pickDate = series.status === 'preferences' && pickable.length > 0;

  return html`
    <${Layout} title=${series.title} homeName=${series.title} onLang=${onLang} art=${html`<${Composition} seed=${series.id} />`}>
      <p><${StatusBadge} status=${series.status} /></p>
      ${series.description && html`<p class="description">${series.description}</p>`}
      <p class="muted">${t('join.facts', { capacity: series.capacity, max: series.maxPerGuest, guests: guestCount })}</p>
      ${series.deadline && series.status === 'preferences' && html`<p>${t('series.deadline', { date: fmtDateTime(series.deadline) })}</p>`}

      ${!pickDate && html`<h2>${t('join.sessions')}</h2>
        <ul class="plain">${planned.map((s) => html`<li key=${s.id}>${sessionLabel(s)}</li>`)}</ul>`}

      ${existing &&
      html`<p class="notice">${t('join.already')} <a href=${linkFor.guest(existing.secret)}>${t('join.openMine')}</a></p>`}

      <form class="card" onSubmit=${join}>
        <label>
          ${t('join.name')}
          <input required maxlength="60" autocomplete="name" value=${name} onInput=${(e) => setName(e.target.value)} />
        </label>
        <p class="muted small">${t('join.nameHint')}</p>
        ${info.data.plusOne &&
        html`<label>${t('join.companion')}
            <input maxlength="60" value=${companion} onInput=${(e) => setCompanion(e.target.value)} />
          </label>
          <p class="muted small">${t('join.companionHint')}</p>`}
        ${pickDate &&
        html`<h2 class="simple-title">${t('simple.pickTitle')}</h2>
          <${DateChoice} sessions=${pickable} selected=${date} onSelect=${setDate} />
          <p class="muted small">${t('join.moreLater')}</p>`}
        <${ErrorBox} error=${error} />
        <button type="submit" disabled=${busy || !name.trim() || (pickDate && !date)}>${t('join.submit')}</button>
      </form>
    <//>
  `;
}
