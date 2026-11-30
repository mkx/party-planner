import { html, useState } from '../lib.js';
import { t } from '../i18n.js';
import { ownerApi } from '../api.js';
import { Layout, Loading, ErrorBox, StatusBadge, useData } from '../components.js';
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
