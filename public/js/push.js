import { api, ApiError } from './api.js';

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

export function registerServiceWorker() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}

function keyBytes(base64url) {
  const b64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

async function browserSubscription() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

/**
 * Push state for one role on this device.
 * `call` is the role's API function (guest, co-host or owner), whose base has PUT/DELETE /push.
 */
export async function pushState(call) {
  if (!pushSupported()) return isIOS() && !isStandalone() ? 'ios-install' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  try {
    await api('GET', '/api/push/key');
  } catch {
    return 'not-configured';
  }
  const sub = await browserSubscription();
  if (!sub) return 'off';
  const { subscribed } = await call('POST', '/push/status', { endpoint: sub.endpoint });
  return subscribed ? 'on' : 'off';
}

/** Pages listen to this to update their notification prompts after a change. */
const CHANGED = 'pp-push-changed';
export const onPushChanged = (cb) => {
  window.addEventListener(CHANGED, cb);
  return () => window.removeEventListener(CHANGED, cb);
};
const changed = () => window.dispatchEvent(new Event(CHANGED));

/** "Not now" for one prompt (per event and moment) on this device. */
export function nudgeSnoozed(seriesId, context) {
  try {
    return Number(localStorage.getItem(`pp.nudge.${seriesId}.${context}`) || 0) > Date.now();
  } catch {
    return false;
  }
}
export function snoozeNudge(seriesId, context, days = 7) {
  try {
    localStorage.setItem(`pp.nudge.${seriesId}.${context}`, String(Date.now() + days * 86_400_000));
  } catch {}
}

export async function enablePush(call, lang) {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new ApiError(0, 'push_denied');
  const { key } = await api('GET', '/api/push/key');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  try {
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  } catch {
    throw new ApiError(0, 'push_failed'); // e.g. private browsing, or push service unreachable
  }
  const json = sub.toJSON();
  await call('PUT', '/push', { subscription: { endpoint: json.endpoint, keys: json.keys }, lang });
  changed();
}

/** Turn off for this role only (the device may still get pushes for other roles). */
export async function disablePush(call) {
  const sub = await browserSubscription();
  if (sub) await call('DELETE', '/push', { endpoint: sub.endpoint });
  changed();
}

/** Send a test notification to this device for this role. Returns true if delivered to the push service. */
export async function sendTestPush(call) {
  const sub = await browserSubscription();
  if (!sub) return false;
  const { delivered } = await call('POST', '/push/test', { endpoint: sub.endpoint });
  return delivered;
}
