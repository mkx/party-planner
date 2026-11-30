// Links this browser has used (guest / co-host), so people find their series again.
const KEY = 'pp.links';

export function savedLinks() {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '[]');
  } catch {
    return [];
  }
}

export function rememberLink(entry) {
  try {
    const list = savedLinks().filter((l) => !(l.kind === entry.kind && l.seriesId === entry.seriesId));
    list.unshift({ ...entry, at: Date.now() });
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, 30)));
  } catch {}
}

export function forgetLink(kind, seriesId) {
  try {
    localStorage.setItem(KEY, JSON.stringify(savedLinks().filter((l) => !(l.kind === kind && l.seriesId === seriesId))));
  } catch {}
}

export const tokenFromHash = () => decodeURIComponent(location.hash.slice(1));
