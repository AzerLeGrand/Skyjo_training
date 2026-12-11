/**
 * Achievements on the browser side: the banner shown when an achievement is unlocked,
 * and the list screen. Everything is computed by the server (src/server/achievements.js).
 */
import { h } from './dom.js';
import { t } from './i18n/fr.js';
import { takeNewAchievements, fetchAchievements } from './api.js';

/** Container of the banners, created on first use (several banners stack). */
function toastArea() {
  let area = document.querySelector('.ach-toasts');
  if (!area) {
    area = h('div.ach-toasts', { 'aria-live': 'polite' });
    document.body.append(area);
  }
  return area;
}

/**
 * Ask the server for the achievements unlocked by the game that just ended and show a
 * short banner for each. Silent on failure (the list screen still shows them).
 * @param {object} cfg - public configuration.
 * @param {string} pseudo
 * @param {number} [delayMs] - wait before showing (lets the end-of-game animations finish).
 */
export async function announceAchievements(cfg, pseudo, delayMs = 0) {
  if (!cfg.achievements || !cfg.achievements.enabled || !pseudo) return;
  if (delayMs) await new Promise(r => setTimeout(r, delayMs));
  let list;
  try {
    list = await takeNewAchievements(pseudo);
  } catch (err) {
    console.warn('Achievements not checked:', err.message);
    return;
  }
  // At most toastMax banners at once, the rest summed up in one line (stays discreet)
  const max = cfg.achievements.toastMax;
  const boxes = list.slice(0, max).map(a => h('div.ach-toast', { role: 'status' },
    h('span.ach-toast-head', t('achUnlocked')),
    h('strong', a.label),
    h('span.ach-toast-desc', a.description)));
  if (list.length > max) boxes.push(h('div.ach-toast', { role: 'status' }, h('span.ach-toast-desc', t('achMore', { n: list.length - max }))));
  const area = toastArea();
  for (const box of boxes) {
    area.append(box);
    setTimeout(() => box.remove(), cfg.achievements.toastMs);
  }
}

/** Date of an unlock, in French (day/month/year). */
const dateFr = (iso) => new Date(iso).toLocaleDateString('fr-FR');

/**
 * Content of the achievements screen.
 * @param {string} pseudo
 * @param {() => void} back - returns to the home screen.
 * @returns {Promise<HTMLElement>}
 */
export async function achievementsScreen(pseudo, back) {
  const backBtn = h('button.link', { type: 'button', on: { click: back } }, t('back'));
  let list;
  try {
    ({ list } = await fetchAchievements(pseudo));
  } catch {
    return h('section.home', h('p.error', t('achError')), backBtn);
  }
  const done = list.filter(a => a.unlockedAt).length;
  return h('section.home.achievements',
    h('h1', t('achTitle')),
    h('p.muted', t('achCount', { done, total: list.length, pseudo })),
    h('ul.ach-list', list.map(a => h('li.ach' + (a.unlockedAt ? '.ach-done' : ''),
      h('div.ach-label', a.label),
      h('div.ach-desc', a.description),
      a.unlockedAt ? h('div.ach-meta', t('achDate', { date: dateFr(a.unlockedAt) }))
        : a.progress ? h('div.ach-meta', t('achProgress', a.progress)) : null))),
    backBtn);
}
