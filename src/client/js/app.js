/**
 * Client entry point: loads the public configuration, then shows the screens
 * (home, level choice, game). No framework, no build step.
 */
import { h, mount } from './dom.js';
import { t } from './i18n/fr.js';
import { fetchConfig, flushPendingStats, fetchStats, fetchProfile, saveProfile } from './api.js';
import { normalize, avatarEl, applyBack, colorOf } from './profile.js';
import { cardEl } from './render.js';
import { store } from './store.js';
import { createAiClient } from './aiClient.js';
import { createSoloController } from './soloController.js';
import { createGameView } from './views/gameView.js';
import { createOnlineController } from './onlineController.js';
import { isInstalled, pushStatus, enablePush } from './push.js';
import { initSounds } from './sounds.js';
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

// ------------------------------------------------------------------ game modes

/** A game mode by id (null if it does not exist or is disabled). Absent id = the default mode. */
function findMode(id) {
  return cfg.modes.list.find(m => m.id === (id || cfg.modes.default)) || null;
}

/**
 * Configuration for one game: the same, with the rules of the game's mode, so that every
 * screen part (grid size, initial reveals...) follows the mode.
 */
const gameConfig = (mode) => ({ ...cfg, rules: mode.rules, gameMode: mode });

/**
 * AI levels offered in a mode (soloLevels, or every level of the menu). A neural level lists
 * the modes its model can play (l.modes, set by the server).
 */
function soloLevelsOf(mode) {
  const menu = cfg.ai.levels.filter(l => l.menu && (!l.modes || l.modes.includes(mode.id)));
  return mode.soloLevels.length ? menu.filter(l => mode.soloLevels.includes(l.id)) : menu;
}

/**
 * Game mode chooser: a list and the description of the chosen mode. The choice is remembered
 * on the phone. Returns null when only one mode is offered.
 * @param {object[]} modes - modes offered here.
 * @param {(mode: object) => void} onPick - called with the chosen mode, now and on each change.
 */
function modePicker(modes, onPick) {
  const fallback = modes.find(m => m.id === cfg.modes.default) || modes[0];
  const initial = modes.find(m => m.id === store.getGameMode()) || fallback;
  onPick(initial);
  if (modes.length < 2) return null;
  const desc = h('p.muted.small.mode-desc', initial.description);
  const select = h('select.mode-select', { id: 'gameMode', on: { change: () => {
    const m = modes.find(x => x.id === select.value) || fallback;
    store.setGameMode(m.id);
    desc.textContent = m.description;
    onPick(m);
  } } }, modes.map(m => h('option', { value: m.id, selected: m.id === initial.id ? true : undefined }, m.label)));
  return [h('label', { for: 'gameMode' }, t('modeLabel')), select, desc];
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
    refreshProfile(p);
    fn();
  };
  // A saved game can be resumed if its level and its mode still exist (no gameMode: a classic game)
  const resumeLevel = saved && cfg.ai.levels.some(l => l.id === saved.levelId) && findMode(saved.gameMode);
  const seat = store.getOnlineSeat();
  mount(root,
    h('section.home',
      h('h1', t('appTitle')),
      h('label', { for: 'pseudo' }, t('pseudoLabel')), input, err,
      resumeLevel ? h('button.primary', { type: 'button', on: { click: withPseudo(() => startSolo(saved.levelId, saved, findMode(saved.gameMode))) } }, t('resumeSolo')) : null,
      h('button' + (resumeLevel ? '' : '.primary'), { type: 'button', on: { click: withPseudo(showLevels) } }, t('playSolo')),
      seat ? h('button.primary', { type: 'button', on: { click: withPseudo(() => startOnline({ resume: seat })) } }, t('resumeOnline', { code: seat.code })) : null,
      seat ? h('button.link', { type: 'button', on: { click: () => { store.setOnlineSeat(null); showHome(); } } }, t('forgetOnline')) : null,
      h('button', { type: 'button', on: { click: withPseudo(showLobby) } }, t('playOnline')),
      h('button', { type: 'button', on: { click: withPseudo(showStats) } }, t('statsBtn')),
      cfg.achievements.enabled ? h('button', { type: 'button', on: { click: withPseudo(showAchievements) } }, t('achBtn')) : null,
      cfg.profile.enabled ? h('button', { type: 'button', on: { click: withPseudo(showProfile) } }, t('profileBtn')) : null,
      isInstalled() ? pushBlock(showHome) : h('p.muted.small', t('installHint'))));
}

function showLevels() {
  let mode = null;
  const levels = h('div.level-list');
  const showLevelButtons = () => {
    levels.replaceChildren(...soloLevelsOf(mode).map(l =>
      h('button', { type: 'button', on: { click: () => startSolo(l.id, null, mode) } }, l.label)));
  };
  const picker = modePicker(cfg.modes.list.filter(m => m.solo), (m) => { mode = m; showLevelButtons(); });
  mount(root,
    h('section.home',
      h('h1', t('chooseLevel')),
      picker,
      levels,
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
  // Number of players of a new room: 2 to online.maxPlayers, and at most what the mode's deck
  // can serve (the list is hidden when only 2 is allowed)
  let mode = null;
  const players = h('select.players-select', { id: 'players' });
  const playersLabel = h('label', { for: 'players' }, t('playersLabel'));
  const fillPlayers = () => {
    const max = Math.min(cfg.online.maxPlayers || 2, mode.maxPlayers);
    const keep = Math.min(Number(players.value) || 2, max);
    players.replaceChildren();
    for (let n = 2; n <= max; n++) players.append(h('option', { value: String(n), selected: n === keep ? true : undefined }, t('playersOption', { n })));
    players.hidden = playersLabel.hidden = max <= 2;
  };
  const picker = modePicker(cfg.modes.list, (m) => { mode = m; fillPlayers(); });
  const create = () => startOnline({ create: pseudo, players: Number(players.value) || 2, gameMode: mode.id });
  const join = () => {
    const c = code.value.trim().toUpperCase();
    if (c.length !== cfg.online.codeLength) { err.textContent = t('codeInvalid', { n: cfg.online.codeLength }); return; }
    startOnline({ join: { code: c, pseudo } });
  };
  mount(root,
    h('section.home',
      h('h1', t('playOnline')),
      picker,
      playersLabel,
      players,
      h('button.primary', { type: 'button', on: { click: create } }, t('createRoom')),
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
      const total = controller.players();
      // Room of more than 2 players: who is already there
      const names = controller.seatNames().filter(Boolean);
      const waiting = total > 2 ? t('waitingPlayers', { n: names.length || 1, total }) : t('waitingOpponent');
      mount(root, h('section.home',
        code ? h('p.muted', t(total > 2 ? 'shareCodeMulti' : 'shareCode')) : null,
        code ? h('p.code', code) : null,
        h('p.muted', controller.connected() ? waiting : t('connecting')),
        total > 2 && names.length ? h('ul.lobby-list', names.map(n => h('li', n))) : null,
        pushBlock(renderOnline),
        h('button', { type: 'button', on: { click: () => { controller.leave(); showHome(); } } }, t('cancel'))));
      return;
    }
    if (!view) view = createGameView(root, gameConfig(findMode(controller.gameModeId()) || findMode()), controller, {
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

function startSolo(levelId, saved, mode) {
  stopCurrent();
  if (!ai) ai = createAiClient(cfg);
  if (!analyzer) analyzer = createAiClient(cfg);
  let view = null;
  const controller = createSoloController(cfg, {
    levelId,
    gameMode: mode,
    saved,
    ai,
    analyzer,
    onChange: () => view && view.render(),
    onError: (err) => { console.error(err); alertBox(err.message); }
  });
  current = controller;
  view = createGameView(root, gameConfig(mode), controller, {
    home: showHome,
    playAgain: () => startSolo(levelId, null, mode)
  });
  controller.start();
}

/** Copy the server's profile of a pseudo on this phone (used by solo games, other devices). */
function refreshProfile(pseudo) {
  if (!cfg.profile.enabled) return;
  fetchProfile(pseudo)
    .then((p) => store.setProfile(pseudo, normalize(cfg, p)))
    .catch((err) => console.warn('Profile not loaded:', err));
}

/** Customization screen: avatar, colour, card back, with a live preview. */
function showProfile() {
  stopCurrent();
  const pseudo = store.getPseudo();
  let draft = normalize(cfg, store.getProfile(pseudo));
  let edited = false;
  let note = null; // { cls, text } after saving
  let screen = null; // section shown; detached once the player left this screen
  const P = cfg.profile;

  const choose = (key, value) => { draft = { ...draft, [key]: value }; edited = true; note = null; render(); };
  const pressed = (key, value) => String(draft[key] === value);

  function preview() {
    const name = h('span.name', pseudo);
    name.style.color = colorOf(cfg, draft);
    const cards = h('div.board.theirs', { style: '--cols: 3' },
      [0, 1, 2].map(() => cardEl(cfg, { v: null, up: false, gone: false })));
    return applyBack(h('div.profile-preview', avatarEl(cfg, pseudo, draft), name, cards), cfg, draft);
  }

  async function save() {
    store.setProfile(pseudo, draft); // kept on this phone in any case
    try {
      draft = normalize(cfg, await saveProfile(pseudo, draft));
      store.setProfile(pseudo, draft);
      note = { cls: 'p.muted', text: t('profileSaved') };
      edited = false;
    } catch (err) {
      console.warn('Profile not saved on the server:', err);
      note = { cls: 'p.error', text: t('profileSaveError') };
    }
    render();
  }

  function render() {
    if (screen && !screen.isConnected) return; // another screen was opened meanwhile
    const initial = ([...pseudo.trim()][0] || '?').toLocaleUpperCase('fr');
    const avatarBtn = (a) => h('button' + (a ? '' : '.initial'), {
      type: 'button', 'aria-pressed': pressed('avatar', a), 'aria-label': a ? t('profileAvatarLabel', { a }) : t('profileInitial'),
      on: { click: () => choose('avatar', a) }
    }, a || initial);
    const colorBtn = (c) => {
      const b = h('button', { type: 'button', 'aria-pressed': pressed('color', c.id), 'aria-label': c.label, title: c.label,
        on: { click: () => choose('color', c.id) } });
      b.style.background = c.value;
      return b;
    };
    const backBtn = (b) => applyBack(h('button', { type: 'button', 'aria-pressed': pressed('back', b.id),
      on: { click: () => choose('back', b.id) } }, cardEl(cfg, { v: null, up: false, gone: false }), b.label), cfg, { ...draft, back: b.id });
    screen = h('section.home.profile',
      h('h1', t('profileTitle')),
      preview(),
      h('h2.pick-title', t('profileAvatar')),
      h('div.pick-grid', avatarBtn(''), P.avatars.map(avatarBtn)),
      h('h2.pick-title', t('profileColor')),
      h('div.pick-grid.pick-colors', P.colors.map(colorBtn)),
      h('h2.pick-title', t('profileBack')),
      h('div.pick-backs', P.cardBacks.map(backBtn)),
      note ? h(note.cls, note.text) : null,
      h('button.primary', { type: 'button', on: { click: save } }, t('profileSave')),
      h('button.link', { type: 'button', on: { click: showHome } }, t('back')));
    mount(root, screen);
  }

  render();
  // The server's copy wins if nothing was changed yet (profile chosen on another phone)
  fetchProfile(pseudo)
    .then((p) => { if (!edited) { draft = normalize(cfg, p); store.setProfile(pseudo, draft); render(); } })
    .catch((err) => console.warn('Profile not loaded:', err));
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
  // Online games with more than 2 players: one column, with the average place
  const multiTable = () => {
    if (!data.multi) return null;
    const a = data.multi;
    const rows = [['stGames', a.games], ['stWins', `${a.wins} (${pct(a.winRate)})`], ['stAvgRank', dec(a.avgRank)],
      ['stAvgRound', dec(a.avgRoundScore)], ['stAvgBestOpp', dec(a.avgOppRoundScore)],
      ['stClose', pct(a.closeRate)], ['stDoubled', pct(a.doubledRate)], ['stColumns', dec(a.columnsPerRound)]];
    return [h('h2', t('statsMulti')), h('div.table-wrap', h('table.scores', rows.map(([k, v]) => h('tr', h('td', t(k)), h('td', v)))))];
  };
  mount(root, h('section.home.stats',
    h('h1', t('statsTitle', { pseudo: data.pseudo })),
    table(t('statsSolo'), solo),
    table(t('statsOnline'), onl),
    multiTable(),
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
  initSounds(cfg);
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
