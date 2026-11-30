import { html, useState } from '../lib.js';
import { t } from '../i18n.js';
import { Layout, linkFor } from '../components.js';
import { savedLinks, forgetLink } from '../store.js';

export function Home({ onLang }) {
  const [links, setLinks] = useState(savedLinks());
  const forget = (l) => {
    forgetLink(l.kind, l.seriesId);
    setLinks(savedLinks());
  };
  return html`
    <${Layout} title=${t('home.title')} onLang=${onLang}>
      ${links.length === 0
        ? html`<p>${t('home.empty')}</p>`
        : html`<ul class="cards">
            ${links.map(
              (l) => html`<li class="card" key=${l.kind + l.seriesId}>
                <a href=${l.kind === 'guest' ? linkFor.guest(l.secret) : linkFor.cohost(l.secret)}>
                  <strong>${l.title}</strong>
                </a>
                <span class="muted small">${t(l.kind === 'guest' ? 'home.asGuest' : 'home.asCohost')}</span>
                <button class="link small" onClick=${() => confirm(t('home.forgetConfirm')) && forget(l)}>${t('home.forget')}</button>
              </li>`,
            )}
          </ul>`}
      <p class="muted small"><a href="/admin">${t('home.organizer')}</a></p>
    <//>
  `;
}
