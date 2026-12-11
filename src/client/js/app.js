/**
 * Client entry point: loads the public configuration, then shows the screens
 * (home, level choice, game). No framework, no build step.
 */
import { h, mount } from './dom.js';
import { t } from './i18n/fr.js';
import { fetchConfig, flushPendingStats, fetchStats } from './api.js';
import { store } from './store.js';
import { createAiClient } from './aiClient.js';
import { createSoloController } from './soloController.js';
import { createGameView } from './views/gameView.js';
import { createOnlineController } from './onlineController.js';
import { isInstalled, pushStatus, enablePush } from './push.js';
import { announceAchievements, achievementsScreen } from './achievements.js';

const root = document.getElementById('app');
let cfg = null;
let ai = null;       // worker playing the opponent
let analyzer = null; // second worker for advice and reviews (does not delay the opponent)
let current = null; // active controller

function pseudoValid(p) {
  const { minLength, maxLength, pattern } = cfg.pseudo;
  const len = [...p].length;
  return len >= minLength && len <= maxLength && new RegExp(pattern, 'u').test(p);
}

/**
 * Turn notifications for online play: button to allow them, or a line saying why they
 * are not available. Returns null when there is nothing to show.
 * @param {() => void} rerender - redraws the screen once the answer is known.
 */
function pushBlock(rerender) {
  switch (pushStatus(cfg)) {
    case 'default':
      return h('button', { type: 'button', on: { click: () => {
        enablePush(cfg)
          .then((sub) => { if (sub && current && current.sharePush) current.sharePush(); })
          .catch((err) => alertBox(t('pushError', { msg: err.message })))
          .finally(rerender);
      } } }, t('pushEnable'));
    case 'granted': return h('p.muted.small', t('pushOn'));
    case 'denied': return h('p.muted.small', t('pushDenied'));
    case 'install': return h('p.muted.small', t('pushNeedInstall'));
    default: return null; // off on the server, or browser without notifications
  }
}

function stopCurrent() {
  if (current) current.destroy();
  current = null;
}

// ------------------------------------------------------------------ screens

function showHome() {
  stopCurrent();
  const saved = store.getSoloGame();
  const input = h('input', {
    id: 'pseudo',
    type: 'text', value: store.getPseudo(), placeholder: t('pseudoPlaceholder'),
    maxlength: cfg.pseudo.maxLength, autocomplete: 'nickname'
  });
  const err = h('p.error');
  const withPseudo = (fn) => () => {
    const p = input.value.trim();
    if (!pseudoValid(p)) {
      err.textContent = t('pseudoInvalid', { min: cfg.pseudo.minLength, max: cfg.pseudo.maxLength });
      return;
    }
    store.setPseudo(p);
    fn();
  };
  const resumeLevel = saved && cfg.ai.levels.some(l => l.id === saved.levelId);
  const seat = store.getOnlineSeat();
  mount(root,
    h('section.home',
      h('h1', t('appTitle')),
      h('label', { for: 'pseudo' }, t('pseudoLabel')), input, err,
      resumeLevel ? h('button.primary', { type: 'button', on: { click: withPseudo(() => startSolo(saved.levelId, saved)) } }, t('resumeSolo')) : null,
      h('button' + (resumeLevel ? '' : '.primary'), { type: 'button', on: { click: withPseudo(showLevels) } }, t('playSolo')),
      seat ? h('button.primary', { type: 'button', on: { click: withPseudo(() => startOnline({ resume: seat })) } }, t('resumeOnline', { code: seat.code })) : null,
      seat ? h('button.link', { type: 'button', on: { click: () => { store.setOnlineSeat(null); showHome(); } } }, t('forgetOnline')) : null,
      h('button', { type: 'button', on: { click: withPseudo(showLobby) } }, t('playOnline')),
      h('button', { type: 'button', on: { click: withPseudo(showStats) } }, t('statsBtn')),
      cfg.achievements.enabled ? h('button', { type: 'button', on: { click: withPseudo(showAchievements) } }, t('achBtn')) : null,
      isInstalled() ? pushBlock(showHome) : h('p.muted.small', t('installHint'))));
}

function showLevels() {
  mount(root,
    h('section.home',
      h('h1', t('chooseLevel')),
      cfg.ai.levels.filter(l => l.menu).map(l => h('button', { type: 'button', on: { click: () => startSolo(l.id, null) } }, l.label)),
      h('button.link', { type: 'button', on: { click: showHome } }, t('back'))));
}

function showLobby() {
  stopCurrent();
  const pseudo = store.getPseudo();
  const code = h('input.code-input', {
    id: 'code', type: 'text', maxlength: cfg.online.codeLength, placeholder: t('codePlaceholder'),
    autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false'
  });
  const err = h('p.error');
  const join = () => {
    const c = code.value.trim().toUpperCase();
    if (c.length !== cfg.online.codeLength) { err.textContent = t('codeInvalid', { n: cfg.online.codeLength }); return; }
    startOnline({ join: { code: c, pseudo } });
  };
  mount(root,
    h('section.home',
      h('h1', t('playOnline')),
      h('button.primary', { type: 'button', on: { click: () => startOnline({ create: pseudo }) } }, t('createRoom')),
      h('label', { for: 'code' }, t('codeLabel')), code, err,
      h('button', { type: 'button', on: { click: join } }, t('joinRoom')),
      h('button.link', { type: 'button', on: { click: showHome } }, t('back'))));
}

function startOnline(opts) {
  stopCurrent();
  let view = null;
  const renderOnline = () => {
    if (current !== controller) return;
    if (controller.waitingOpponent()) {
      view = null;
      const code = controller.code();
      mount(root, h('section.home',
        code ? h('p.muted', t('shareCode')) : null,
        code ? h('p.code', code) : null,
        h('p.muted', controller.connected() ? t('waitingOpponent') : t('connecting')),
        pushBlock(renderOnline),
        h('button', { type: 'button', on: { click: () => { controller.leave(); showHome(); } } }, t('cancel'))));
      return;
    }
    if (!view) view = createGameView(root, cfg, controller, {
      home: showHome,
      playAgain: () => controller.nextRound(),
      leave: () => { controller.leave(); showHome(); }
    });
    view.render();
  };
  const controller = createOnlineController(cfg, {
    ...opts,
    onChange: renderOnline,
    onError: (err) => { if (view) view.showError(err); else alertBox(t('err_' + err.code)); },
    onLeave: (text) => { current = null; showHome(); alertBox(text); }
  });
  current = controller;
  renderOnline();
  controller.start();
}

function startSolo(levelId, saved) {
  stopCurrent();
  if (!ai) ai = createAiClient(cfg);
  if (!analyzer) analyzer = createAiClient(cfg);
  let view = null;
  const controller = createSoloController(cfg, {
    levelId,
    saved,
    ai,
    analyzer,
    onChange: () => view && view.render(),
    onError: (err) => { console.error(err); alertBox(err.message); }
  });
  current = controller;
  view = createGameView(root, cfg, controller, {
    home: showHome,
    playAgain: () => startSolo(levelId, null)
  });
  controller.start();
}

async function showStats() {
  stopCurrent();
  const pseudo = store.getPseudo();
  mount(root, h('section.home', h('p.muted', t('loading'))));
  let data;
  try {
    data = await fetchStats(pseudo);
  } catch {
    mount(root, h('section.home', h('p.error', t('statsError')), h('button.link', { type: 'button', on: { click: showHome } }, t('back'))));
    return;
  }
  const pct = (x) => (100 * x).toFixed(0) + ' %';
  const dec = (x) => (x === null ? '-' : x.toFixed(1).replace('.', ','));
  const table = (title, entries) => {
    if (!entries.length) return [h('h2', title), h('p.muted', t('statsEmpty'))];
    const rows = [
      ['stGames', (a) => a.games], ['stWins', (a) => `${a.wins} (${pct(a.winRate)})`],
      ['stAvgRound', (a) => dec(a.avgRoundScore)], ['stAvgOpp', (a) => dec(a.avgOppRoundScore)],
      ['stClose', (a) => pct(a.closeRate)], ['stDoubled', (a) => pct(a.doubledRate)],
      ['stColumns', (a) => dec(a.columnsPerRound)]
    ];
    if (entries.some(([, a]) => a.avgMoveCost !== null)) rows.push(['stMoveCost', (a) => dec(a.avgMoveCost)]);
    return [h('h2', title), h('div.table-wrap', h('table.scores',
      h('tr', h('th', ''), entries.map(([name]) => h('th', name))),
      rows.map(([k, f]) => h('tr', h('td', t(k)), entries.map(([, a]) => h('td', f(a))))))) ];
  };
  const levelLabel = (id) => (cfg.ai.levels.find(l => l.id === id) || { label: id }).label;
  const solo = cfg.ai.levels.filter(l => data.solo[l.id]).map(l => [l.label, data.solo[l.id]]);
  for (const [id, a] of Object.entries(data.solo)) if (!cfg.ai.levels.some(l => l.id === id)) solo.push([levelLabel(id), a]);
  const onl = Object.entries(data.online).map(([name, a]) => [t('statsVs', { name }), a]);
  mount(root, h('section.home.stats',
    h('h1', t('statsTitle', { pseudo: data.pseudo })),
    table(t('statsSolo'), solo),
    table(t('statsOnline'), onl),
    h('button.link', { type: 'button', on: { click: showHome } }, t('back'))));
}

async function showAchievements() {
  stopCurrent();
  mount(root, h('section.home', h('p.muted', t('loading'))));
  const screen = await achievementsScreen(store.getPseudo(), showHome);
  if (!current) mount(root, screen); // not replaced meanwhile by another screen
}

/** Non-blocking error banner (no browser dialog). */
function alertBox(text) {
  const box = h('div.toast', { role: 'alert' }, text);
  document.body.append(box);
  setTimeout(() => box.remove(), 6000);
}

// ------------------------------------------------------------------ boot

async function boot() {
  try {
    cfg = await fetchConfig();
  } catch (err) {
    mount(root, h('section.home', h('p.error', t('loadError')),
      h('button', { type: 'button', on: { click: boot } }, t('retry'))));
    return;
  }
  // Solo games that could not be sent earlier: their achievements are announced once sent
  flushPendingStats().then(() => announceAchievements(cfg, store.getPseudo()));
  // Opened from a notification: go straight back to the online game
  if (new URLSearchParams(location.search).has('resume')) {
    history.replaceState(null, '', '/');
    const seat = store.getOnlineSeat();
    if (seat && pseudoValid(store.getPseudo())) return startOnline({ resume: seat });
  }
  showHome();
}

// Service worker: needed to install the app and to receive notifications. No offline cache.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('Service worker not registered:', err));
}

window.addEventListener('error', (e) => alertBox(t('err_generic', { msg: e.message })));
boot();
