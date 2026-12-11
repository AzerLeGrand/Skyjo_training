/**
 * Push notifications on this phone (online play: "it's your turn").
 * The phone subscribes once at its push service (Apple, Google, Mozilla) with the
 * server's public key; the subscription is then given to each online room.
 * On iPhone this only works from the app installed on the home screen (iOS 16.4+).
 */

/** Server key (base64url text) -> bytes, as pushManager.subscribe expects. */
function keyBytes(base64url) {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

function sameKey(buffer, bytes) {
  if (!buffer) return false;
  const a = new Uint8Array(buffer);
  return a.length === bytes.length && a.every((v, i) => v === bytes[i]);
}

/** True when the app runs from its home screen icon (installed PWA). */
export function isInstalled() {
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

/**
 * Notification state of this phone:
 * 'off' (disabled on the server) | 'install' (needs the installed app) | 'unsupported'
 * | 'default' (not asked yet) | 'denied' | 'granted'
 */
export function pushStatus(cfg) {
  if (!cfg.push || !cfg.push.publicKey) return 'off';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return isInstalled() ? 'unsupported' : 'install';
  }
  return Notification.permission;
}

/**
 * Subscription of this phone as plain JSON, created if needed. Only when permission is
 * already granted (never asks): returns null otherwise.
 */
export async function getSubscription(cfg) {
  if (pushStatus(cfg) !== 'granted') return null;
  const reg = await navigator.serviceWorker.ready;
  const key = keyBytes(cfg.push.publicKey);
  let sub = await reg.pushManager.getSubscription();
  // The server keys changed (keys file recreated): subscribe again with the new key
  if (sub && !sameKey(sub.options && sub.options.applicationServerKey, key)) {
    await sub.unsubscribe();
    sub = null;
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  return sub.toJSON();
}

/**
 * Ask the permission (must run from a tap: iPhone refuses otherwise), then subscribe.
 * @returns {Promise<object|null>} subscription JSON, or null if the user refused.
 */
export async function enablePush(cfg) {
  const answer = await Notification.requestPermission();
  if (answer !== 'granted') return null;
  return getSubscription(cfg);
}
