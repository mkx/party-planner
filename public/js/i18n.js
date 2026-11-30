import en from '../i18n/en.js';
import de from '../i18n/de.js';
import gsw from '../i18n/gsw.js';
import fr from '../i18n/fr.js';
import it from '../i18n/it.js';

const dicts = { en, de, gsw, fr, it };

export const LANGS = [
  ['en', 'English'],
  ['de', 'Deutsch'],
  ['gsw', 'Schwiizerdütsch'],
  ['fr', 'Français'],
  ['it', 'Italiano'],
];

const LOCALES = { en: 'en-GB', de: 'de-CH', gsw: 'de-CH', fr: 'fr-CH', it: 'it-CH' };

function read() {
  try {
    return localStorage.getItem('pp.lang');
  } catch {
    return null;
  }
}

function detect() {
  const saved = read();
  if (saved && dicts[saved]) return saved;
  for (const l of navigator.languages ?? [navigator.language]) {
    const tag = (l || '').toLowerCase();
    if (tag.startsWith('gsw')) return 'gsw';
    for (const k of ['de', 'fr', 'it', 'en']) if (tag.startsWith(k)) return k;
  }
  return 'en';
}

let lang = detect();
document.documentElement.lang = lang;

export const getLang = () => lang;
/** True once the person picked a language themselves on this device. */
export const langChosen = () => !!read();
export const locale = () => LOCALES[lang];

export function setLang(l, { remember = true } = {}) {
  if (!dicts[l]) return;
  lang = l;
  document.documentElement.lang = l;
  if (remember)
    try {
      localStorage.setItem('pp.lang', l);
    } catch {}
}

/** Translate `key`, filling {placeholders} from vars. Falls back to English, then the key. */
export function t(key, vars) {
  const s = dicts[lang][key] ?? dicts.en[key] ?? key;
  return vars ? s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? '').toString()) : s;
}

export function errorText(e) {
  const key = 'err.' + (e?.code ?? 'internal');
  return key in dicts.en ? t(key) : t('err.internal');
}
