import { html } from '../lib.js';
import { t, LANGS, getLang } from '../i18n.js';
import { api } from '../api.js';
import { ErrorBox, Loading, useData, sessionLabel, linkFor, usePageTitle } from '../components.js';
import { Composition, Logo } from '../art.js';
import { QrCode } from '../qr.js';

/** Printable invitation (A5): composition, title, dates and a QR code of the invitation link. */
export function Print({ seriesId, secret, onLang }) {
  const info = useData(() => api('POST', `/api/join/${encodeURIComponent(seriesId)}/info`, { body: { secret } }), [seriesId, secret]);
  usePageTitle(info.data?.series.title);
  if (info.error) return html`<main><${ErrorBox} error=${info.error} /></main>`;
  if (!info.data) return html`<main><${Loading} /></main>`;
  const { series, sessions, plusOne } = info.data;
  const dates = sessions.filter((s) => s.status === 'planned' && !s.final);
  const url = linkFor.join(series.id, secret);
  return html`
    <div class="print-toolbar no-print">
      <select class="lang" aria-label=${t('lang.label')} value=${getLang()} onChange=${(e) => onLang(e.target.value)}>
        ${LANGS.map(([k, label]) => html`<option value=${k}>${label}</option>`)}
      </select>
      <button onClick=${() => window.print()}>${t('print.print')}</button>
    </div>
    <article class="print-sheet">
      <${Composition} seed=${series.id} />
      <h1>${series.title}</h1>
      ${series.description && html`<p class="description">${series.description}</p>`}
      ${dates.length > 0 &&
      html`<ul class="print-dates">${dates.map((s) => html`<li key=${s.id}>${sessionLabel(s)}</li>`)}</ul>`}
      <div class="print-qr">
        <${QrCode} url=${url} size=${260} label=${t('print.scan')} />
        <div>
          <p class="print-scan">${t('print.scan')}</p>
          ${plusOne && html`<p>${t('print.plusOne')}</p>`}
        </div>
      </div>
      <p class="print-brand"><${Logo} /> ${t('app.name')}</p>
    </article>
  `;
}
