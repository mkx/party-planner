import { html, render, useState } from './lib.js';
import { setLang, getLang } from './i18n.js';
import { tokenFromHash, savedLinks } from './store.js';
import { registerServiceWorker } from './push.js';
import { linkFor } from './components.js';
import { Home } from './pages/home.js';
import { Join } from './pages/join.js';
import { Guest } from './pages/guest.js';
import { Dashboard } from './pages/dashboard.js';
import { Manage } from './pages/manage.js';
import { Print } from './pages/print.js';

// Notifications open /g?s=<series> or /h?s=<series>: continue with the link saved on this device.
const wanted = new URLSearchParams(location.search).get('s');
if (wanted && !location.hash && (location.pathname === '/g' || location.pathname === '/h')) {
  const kind = location.pathname === '/g' ? 'guest' : 'cohost';
  const l = savedLinks().find((x) => x.kind === kind && x.seriesId === wanted);
  if (l) location.replace(kind === 'guest' ? linkFor.guest(l.secret) : linkFor.cohost(l.secret));
}
registerServiceWorker();

function route() {
  const p = location.pathname.replace(/\/+$/, '') || '/';
  let m;
  if (p === '/admin') return { page: 'dashboard' };
  if ((m = p.match(/^\/admin\/s\/([^/]+)$/))) return { page: 'manage', seriesId: decodeURIComponent(m[1]), role: 'owner' };
  if (p === '/h') return { page: 'manage', token: tokenFromHash(), role: 'cohost' };
  if ((m = p.match(/^\/e\/([^/]+)$/))) return { page: 'join', seriesId: decodeURIComponent(m[1]), secret: tokenFromHash() };
  if ((m = p.match(/^\/p\/([^/]+)$/))) return { page: 'print', seriesId: decodeURIComponent(m[1]), secret: tokenFromHash() };
  if (p === '/g') return { page: 'guest', token: tokenFromHash() };
  return { page: 'home' };
}

function App() {
  const [lang, setL] = useState(getLang());
  // Language picked by the person (remembered on this device).
  const onLang = (l) => {
    setLang(l);
    setL(l);
  };
  // Language taken over from their stored profile (not remembered as a choice).
  const adoptLang = (l) => {
    setLang(l, { remember: false });
    setL(l);
  };
  const r = route();
  const props = { ...r, lang, onLang, adoptLang };
  switch (r.page) {
    case 'dashboard':
      return html`<${Dashboard} ...${props} />`;
    case 'manage':
      return html`<${Manage} ...${props} />`;
    case 'join':
      return html`<${Join} ...${props} />`;
    case 'print':
      return html`<${Print} ...${props} />`;
    case 'guest':
      return r.token ? html`<${Guest} ...${props} />` : html`<${Home} ...${props} />`;
    default:
      return html`<${Home} ...${props} />`;
  }
}

render(html`<${App} />`, document.getElementById('app'));
window.addEventListener('hashchange', () => location.reload());
