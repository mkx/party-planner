import { html, useState } from '../lib.js';
import { t, LANGS, getLang } from '../i18n.js';
import { ownerApi } from '../api.js';
import { Layout, Loading, ErrorBox, StatusBadge, useData, Section, CopyLink } from '../components.js';
import { fmtDateTime } from '../time.js';

export function Dashboard({ onLang }) {
  const d = useData(() => ownerApi('GET', '/series'), []);
  const [title, setTitle] = useState('');
  const [capacity, setCapacity] = useState(6);

  const create = async (e) => {
    e.preventDefault();
    const r = await d.run(() => ownerApi('POST', '/series', { title: title.trim(), capacity: Number(capacity) }), { reload: false });
    location.href = `/admin/s/${encodeURIComponent(r.id)}`;
  };

  return html`
    <${Layout} title=${t('dash.title')} onLang=${onLang}>
      <${ErrorBox} error=${d.error} />
      ${!d.data && !d.error && html`<${Loading} />`}
      ${d.data &&
      html`
        ${d.data.series.length === 0 && html`<p class="muted">${t('dash.empty')}</p>`}
        <ul class="cards">
          ${d.data.series.map(
            (s) => html`<li class="card" key=${s.id}>
              <a href=${`/admin/s/${encodeURIComponent(s.id)}`}><strong>${s.title}</strong></a>
              <div class="row small">
                <${StatusBadge} status=${s.status} />
                <span class="muted">${t('dash.guests', { n: s.guests })}</span>
                ${s.next_start && html`<span class="muted">${t('dash.next', { date: fmtDateTime(s.next_start) })}</span>`}
              </div>
            </li>`,
          )}
        </ul>
      `}

      <${CalendarFeed} />

      <form class="card" onSubmit=${create}>
        <h2>${t('dash.new')}</h2>
        <label>${t('settings.title')}
          <input required maxlength="100" value=${title} onInput=${(e) => setTitle(e.target.value)} />
        </label>
        <label>${t('settings.capacity')}
          <input type="number" min="1" max="500" value=${capacity} onInput=${(e) => setCapacity(e.target.value)} />
        </label>
        <p class="muted small">${t('dash.newHint')}</p>
        <button type="submit" disabled=${d.busy || !title.trim()}>${t('dash.create')}</button>
      </form>
    <//>
  `;
}

/** Subscription URL for Google/Apple Calendar: all dates of all events with their state. */
function CalendarFeed() {
  const d = useData(() => ownerApi('GET', '/calendar'), []);
  const [lang, setLang] = useState(getLang());
  if (!d.data) return null;
  const url = `${location.origin}/cal/${encodeURIComponent(d.data.token)}.ics?lang=${lang}`;
  const webcal = url.replace(/^https?:/, 'webcal:');
  return html`
    <${Section} title=${'📅 ' + t('cal.title')} open=${false}>
      <p class="muted small">${t('cal.hint')}</p>
      <label>${t('cal.lang')}
        <select value=${lang} onChange=${(e) => setLang(e.target.value)}>
          ${LANGS.map(([k, label]) => html`<option value=${k}>${label}</option>`)}
        </select>
      </label>
      <${CopyLink} url=${url} label=${t('cal.url')} />
      <div class="row">
        <a class="button-link secondary" href=${'https://calendar.google.com/calendar/r?cid=' + encodeURIComponent(webcal)} target="_blank" rel="noopener noreferrer">${t('cal.google')}</a>
        <a class="button-link secondary" href=${webcal}>${t('cal.apple')}</a>
      </div>
      <p class="muted small">${t('cal.refresh')}</p>
      <p class="muted small">${t('cal.secret')}</p>
      <button class="link small" disabled=${d.busy} onClick=${() => confirm(t('cal.regenerateConfirm')) && d.run(() => ownerApi('POST', '/calendar/regenerate'))}>${t('cal.regenerate')}</button>
    <//>
  `;
}
