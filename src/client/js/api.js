/** Calls to the server's JSON API. */
export async function fetchConfig() {
  const res = await fetch('/api/config', { cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

const PENDING_KEY = 'skyjo.pendingStats';

function pending() {
  try { return JSON.parse(localStorage.getItem(PENDING_KEY) || '[]'); } catch { return []; }
}
function setPending(list) {
  try { localStorage.setItem(PENDING_KEY, JSON.stringify(list)); } catch { /* storage unavailable */ }
}

async function post(record) {
  const res = await fetch('/api/stats', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(record)
  });
  // 4xx: the record itself is invalid, retrying will not help
  if (res.status >= 500) throw new Error('HTTP ' + res.status);
  return res.ok;
}

/**
 * Send a solo game record; kept locally and retried later if the server is unreachable.
 * @returns {Promise<boolean>} true when the server recorded it now.
 */
export async function sendStats(record) {
  try { return await post(record); } catch { setPending([...pending(), record]); return false; }
}

/** Retry the records that could not be sent (called at startup). */
export async function flushPendingStats() {
  const list = pending();
  if (!list.length) return;
  const left = [];
  for (const r of list) {
    try { await post(r); } catch { left.push(r); }
  }
  setPending(left);
}

/** Achievements of a pseudo: { list: [{ id, label, description, unlockedAt, progress }] }. */
export async function fetchAchievements(pseudo) {
  const res = await fetch('/api/achievements/' + encodeURIComponent(pseudo), { cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

/** Achievements unlocked by the last games and not announced yet (the server forgets them). */
export async function takeNewAchievements(pseudo) {
  const res = await fetch('/api/achievements/' + encodeURIComponent(pseudo) + '/new', { method: 'POST' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return (await res.json()).list;
}

/** Aggregated statistics of a pseudo. */
export async function fetchStats(pseudo) {
  const res = await fetch('/api/stats/' + encodeURIComponent(pseudo), { cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

/** Customization of a pseudo saved on the server (defaults if never customized). */
export async function fetchProfile(pseudo) {
  const res = await fetch('/api/profile/' + encodeURIComponent(pseudo), { cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

/** Save the customization of a pseudo on the server. */
export async function saveProfile(pseudo, profile) {
  const res = await fetch('/api/profile/' + encodeURIComponent(pseudo), {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(profile)
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}
