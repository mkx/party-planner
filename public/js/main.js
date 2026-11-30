import { html, render, useState } from './lib.js';
import { setLang, getLang } from './i18n.js';
import { tokenFromHash } from './store.js';
import { Home } from './pages/home.js';
import { Join } from './pages/join.js';
import { Guest } from './pages/guest.js';
import { Dashboard } from './pages/dashboard.js';
import { Manage } from './pages/manage.js';

function route() {
  const p = location.pathname.replace(/\/+$/, '') || '/';
  let m;
  if (p === '/admin') return { page: 'dashboard' };
  if ((m = p.match(/^\/admin\/s\/([^/]+)$/))) return { page: 'manage', seriesId: decodeURIComponent(m[1]), role: 'owner' };
  if (p === '/h') return { page: 'manage', token: tokenFromHash(), role: 'cohost' };
  if ((m = p.match(/^\/e\/([^/]+)$/))) return { page: 'join', seriesId: decodeURIComponent(m[1]), secret: tokenFromHash() };
  if (p === '/g') return { page: 'guest', token: tokenFromHash() };
  return { page: 'home' };
}

function App() {
  const [lang, setL] = useState(getLang());
  const onLang = (l) => {
    setLang(l);
    setL(l);
  };
  const r = route();
  const props = { ...r, lang, onLang };
  switch (r.page) {
    case 'dashboard':
      return html`<${Dashboard} ...${props} />`;
    case 'manage':
      return html`<${Manage} ...${props} />`;
    case 'join':
      return html`<${Join} ...${props} />`;
    case 'guest':
      return r.token ? html`<${Guest} ...${props} />` : html`<${Home} ...${props} />`;
    default:
      return html`<${Home} ...${props} />`;
  }
}

render(html`<${App} />`, document.getElementById('app'));
window.addEventListener('hashchange', () => location.reload());
