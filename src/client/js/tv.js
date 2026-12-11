/**
 * Big screen page (TV mode, config tv). Opened on the TV or on a computer plugged into it.
 *
 * - Lobby: choose the number of players and create a room, or watch a room created by a phone.
 * - Waiting room: the code in large and the seats already taken.
 * - Game: every board, the piles, the scores, the reactions and the animations. The screen
 *   receives the public view from the server (no hidden card ever reaches it) and never plays:
 *   the phones are the controllers.
 *
 * The watched room code is kept in localStorage: a reload or a lost connection goes back to
 * the same room. No framework, no build step (same modules as the phone app).
 */
import { h, mount } from './dom.js';
import { fetchConfig } from './api.js';
import { cardEl, boardEl, penaltyWords, cardText, powerEl, powerName, lineText } from './render.js';
import { createAnimator, slotKey } from './animations.js';
import { nameTag, colorOf, applyBack, avatarEl } from './profile.js';
import { initSounds, playSound, soundOn, setSoundOn, soundAvailable } from './sounds.js';
import { tt, listNames } from './i18n/tv-fr.js';

const ROOM_KEY = 'skyjo.tvRoom';
const root = document.getElementById('app');

let cfg = null;
let ws = null;
let connected = false;
let attempt = 0;
let retryTimer = null;
let want = null;        // what to ask once connected: { watch: code } | { create: players } | null
let state = null;       // last 'state' message
let lobbyMsg = '';      // message shown in the lobby (error, room closed)
let players = 2;        // number of players chosen in the lobby
let gameMode = null;    // id of the game mode chosen in the lobby (null = modes.default)
let animator = null;
let wakeLock = null;

const savedRoom = () => { try { return localStorage.getItem(ROOM_KEY); } catch { return null; } };
function saveRoom(code) {
  try { if (code) localStorage.setItem(ROOM_KEY, code); else localStorage.removeItem(ROOM_KEY); } catch { /* storage off */ }
}

// ------------------------------------------------------------------ connection

function wsUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}${cfg.online.wsPath}`;
}

function send(msg) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function scheduleReconnect() {
  if (retryTimer || !want) return;
  const delays = cfg.online.reconnectDelaysMs;
  const delay = delays[Math.min(attempt, delays.length - 1)];
  attempt++;
  retryTimer = setTimeout(() => { retryTimer = null; connect(); }, delay);
}

/** Open the connection and send the pending request (watch or create). */
function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    if (ws.readyState === WebSocket.OPEN) sendWant();
    return;
  }
  try { ws = new WebSocket(wsUrl()); } catch { scheduleReconnect(); return; }
  const socket = ws;
  socket.onopen = () => { connected = true; attempt = 0; sendWant(); render(); };
  socket.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    onMessage(msg);
  };
  socket.onclose = () => {
    if (socket !== ws) return;
    connected = false;
    render();
    scheduleReconnect();
  };
  socket.onerror = () => { /* onclose follows and handles the retry */ };
}

function sendWant() {
  if (!want) return;
  if (want.watch) send({ type: 'watch', code: want.watch });
  else if (want.create) send({ type: 'tvCreate', players: want.create, gameMode: gameMode || undefined });
}

/** Stop watching: back to the lobby (the room itself stays for the phones). */
function disconnect(message = '') {
  want = null;
  state = null;
  saveRoom(null);
  clearTimeout(retryTimer); retryTimer = null;
  if (ws) {
    const old = ws;
    ws = null;
    old.onclose = null;
    if (old.readyState === WebSocket.OPEN) old.send(JSON.stringify({ type: 'leave' }));
    old.close();
  }
  connected = false;
  if (animator) { animator.destroy(); animator = null; }
  releaseWakeLock();
  lobbyMsg = message;
  render();
}

function errorText(code) {
  const key = 'err_' + code;
  const txt = tt(key);
  return txt === key ? tt('err_generic', { msg: code }) : txt;
}

function onMessage(msg) {
  switch (msg.type) {
    case 'watching':
      want = { watch: msg.code }; // a reconnection watches the same room
      saveRoom(msg.code);
      lobbyMsg = '';
      keepAwake();
      break;
    case 'state':
      state = msg;
      break;
    case 'reaction':
      if (typeof msg.text === 'string' && Number.isInteger(msg.from)) showReaction(msg.from, msg.text);
      return;
    case 'closed':
      disconnect(tt('closed'));
      return;
    case 'error':
      // Only a refused watch / create matters here: back to the lobby with the reason
      if (!state) { disconnect(errorText(msg.code)); return; }
      console.warn('Server error:', msg.code);
      return;
    default:
      return;
  }
  render();
}

// ------------------------------------------------------------------ screen helpers

/** Keep the screen on while a room is shown (Screen Wake Lock API, where available). */
async function keepAwake() {
  if (!cfg.tv.wakeLock || !('wakeLock' in navigator) || wakeLock || document.visibilityState !== 'visible') return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch (err) {
    console.warn('Wake lock refused:', err.message);
  }
}

function releaseWakeLock() {
  if (wakeLock) wakeLock.release().catch(() => {});
  wakeLock = null;
}

// The browser releases the lock when the page is hidden: take it again on return
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && want) keepAwake();
});

function fullscreenButton() {
  if (!document.fullscreenEnabled || document.fullscreenElement) return null;
  return h('button.tv-tool', { type: 'button', on: { click: () => {
    document.documentElement.requestFullscreen().catch((err) => console.warn('Fullscreen refused:', err.message));
  } } }, tt('fullscreen'));
}
document.addEventListener('fullscreenchange', () => render());

function soundButton() {
  if (!soundAvailable()) return null;
  const on = soundOn();
  return h('button.tv-tool', { type: 'button', 'aria-pressed': String(on), on: { click: () => { setSoundOn(!on); render(); } } },
    tt(on ? 'soundOn' : 'soundOff'));
}

const quitButton = () => h('button.tv-tool', { type: 'button', on: { click: () => disconnect() } }, tt('quit'));

const nameOf = (i) => (state && state.names[i]) || tt('freeSeat');
const profileOf = (i) => (cfg.profile.enabled && state && state.profiles ? state.profiles[i] : null);

/** Name of player i in its chosen colour. */
function coloredName(i) {
  const el = h('span.tv-name', nameOf(i));
  const p = profileOf(i);
  if (p) el.style.color = colorOf(cfg, p);
  return el;
}

/**
 * Card size of the big screen, from the number of boards: as large as possible while
 * every board, the piles and the toolbar fit in the window (16:9 or not).
 */
function setCardSize(n, rules) {
  const { rows, columns } = rules;
  const perRow = Math.min(n, cfg.tv.boardsPerRow);
  const boardRows = Math.ceil(n / perRow);
  // Width of a board in card widths: cards + gaps + panel padding
  const byWidth = perRow * (columns * 1.08 + 0.7);
  // Height in card widths: per board row, the cards (ratio 1.4) + name line; plus the piles row
  const byHeight = boardRows * (rows * 1.45 + 0.95) + 1.9;
  root.style.setProperty('--tv-cw', `min(calc(94vw / ${byWidth.toFixed(2)}), calc(88vh / ${byHeight.toFixed(2)}))`);
  root.style.setProperty('--tv-per-row', perRow);
}

// ------------------------------------------------------------------ screens

function lobby() {
  // Game mode: one button per mode (hidden when there is only one), its description below
  const mode = cfg.modes.list.find((m) => m.id === gameMode) || cfg.modes.list.find((m) => m.id === cfg.modes.default);
  const modes = cfg.modes.list.length > 1 ? [
    h('h2', tt('whichMode')),
    h('div.tv-players.tv-modes', cfg.modes.list.map((m) =>
      h('button', { type: 'button', 'aria-pressed': String(m.id === mode.id), on: { click: () => { gameMode = m.id; render(); } } }, m.label))),
    h('p.muted', mode.description)
  ] : null;
  const max = Math.min(cfg.online.maxPlayers, mode.maxPlayers);
  if (players > max) players = max;
  const choice = h('div.tv-players', Array.from({ length: max - 1 }, (_, i) => i + 2).map((n) =>
    h('button', { type: 'button', 'aria-pressed': String(n === players), on: { click: () => { players = n; render(); } } }, String(n))));
  const code = h('input.tv-code-input', { type: 'text', maxlength: cfg.online.codeLength, placeholder: tt('codePlaceholder'), autocomplete: 'off' });
  const err = h('p.error', lobbyMsg);
  const watch = () => {
    const c = code.value.trim().toUpperCase();
    if (c.length !== cfg.online.codeLength) { err.textContent = tt('codeInvalid', { n: cfg.online.codeLength }); return; }
    want = { watch: c };
    lobbyMsg = '';
    connect();
    render();
  };
  code.addEventListener('keydown', (e) => { if (e.key === 'Enter') watch(); });
  return h('section.tv-lobby',
    h('h1', tt('title')),
    h('p.muted', tt('intro')),
    modes,
    h('h2', tt('howMany')),
    choice,
    h('button.primary.tv-big', { type: 'button', on: { click: () => { want = { create: players }; lobbyMsg = ''; connect(); render(); } } }, tt('create')),
    err,
    h('p.muted', tt('orWatch')),
    h('div.tv-watch', code, h('button', { type: 'button', on: { click: watch } }, tt('watch'))),
    h('div.tv-tools', fullscreenButton(), soundButton()));
}

function waitingRoom() {
  const n = state.players;
  return h('section.tv-waiting',
    h('h2', tt('joinTitle')),
    h('p.tv-code', state.code),
    h('p.tv-steps', tt('joinSteps', { host: location.host })),
    h('ul.tv-seats', state.names.map((name, i) => h('li' + (name ? '' : '.free'),
      name ? [avatarEl(cfg, name, profileOf(i), '.tv-avatar'), coloredName(i)] : tt('freeSeat')))),
    h('p.muted', tt('startsWhenFull', { n })),
    h('div.tv-tools', fullscreenButton(), soundButton(), quitButton()));
}

/** Text of a card value (a joker is shown as ui.joker.text). */
const cv = (v) => cardText(cfg, v);

function describeAction(a, view) {
  if (!a) return '';
  const name = nameOf(a.player);
  const board = view.boards[a.player];
  switch (a.type) {
    case 'reveal': return tt('actReveal', { name, v: cv(board[a.pos].v) });
    case 'takeDiscard': return tt('actTakeDiscard', { name, card: cv(a.card), replaced: cv(a.replaced) });
    case 'draw': return tt('actDraw', { name, card: cv(a.card) });
    case 'swapDrawn': return tt('actSwapDrawn', { name, card: cv(a.card), replaced: cv(a.replaced) });
    case 'discardDrawn': return a.pos === null
      ? tt('actDiscardOnly', { name, card: cv(a.card) })
      : tt('actDiscardDrawn', { name, card: cv(a.card), v: cv(board[a.pos].v) });
    case 'stalled': return tt('actStalled');
    case 'takePower': return tt('actTakePower', { name, power: powerName(a.power) });
    case 'takeStar': return tt('actTakeStar', { name, power: powerName(a.power) });
    case 'dropPower': return tt('actDropPower', { name, power: powerName(a.power) });
    case 'playPower':
      if (a.power === 'peek') return tt('actPeek', { name, line: lineText(a) });
      if (a.power === 'swap') return tt('actSwap', { name, target: nameOf(a.target.player) });
      return tt('actDouble', { name });
    default: return '';
  }
}

function statusText(view) {
  if (view.phase === 'setup') return tt('setup', { n: view.rules.initialReveals });
  if (view.phase !== 'turn') return '';
  const name = nameOf(view.current);
  if (view.step === 'star') return tt('starTurn', { name });
  if (view.bonusTurns > 0 && view.step === 'choose') return tt('bonusLeft', { name, n: view.bonusTurns });
  return view.step === 'drawn' ? tt('turnDrawn', { name, v: cv(view.drawn) }) : tt('turnChoose', { name });
}

function piles(view) {
  const shown = animator.discardShown(view.discard); // cards still flying to the pile are not on it yet
  const top = shown.length ? { v: shown[shown.length - 1], up: true, gone: false } : null;
  const deck = cardEl(cfg, view.deckSize > 0 || view.discard.length > 1 ? { v: null, up: false, gone: false } : null, { label: tt('deck'), animKey: 'deck' });
  const drawn = view.drawn !== null
    ? cardEl(cfg, { v: view.drawn, up: true, gone: false }, { label: tt('drawnBy', { name: nameOf(view.current) }), extra: 'drawn', animKey: 'drawn', hidden: animator.hidden('drawn') })
    : h('div.card.card-placeholder', { 'data-anim': 'drawn' });
  // The draw pile shows the card back of the player whose turn it is
  return applyBack(h('section.tv-piles',
    h('div.pile', deck, h('small', tt('cardsLeft', { n: view.deckSize }))),
    h('div.pile', cardEl(cfg, top, { label: tt('discard'), animKey: 'discard' }), h('small', tt('discard'))),
    h('div.pile', drawn, h('small' + (view.drawn !== null ? '' : '.anim-hidden'), tt('drawnBy', { name: nameOf(view.current) }))),
    // Action mode: the visible power cards and the power pile
    view.powerRow ? h('div.tv-powers', h('small', tt('powersRow')), h('div.tv-power-row', view.powerRow.map((id) => powerEl(id))),
      h('small', tt('powerPile', { n: view.powerDeckSize }))) : null),
  cfg, profileOf(view.phase === 'turn' ? view.current : 0));
}

function playerPanel(view, i) {
  const ended = view.phase === 'roundOver' || view.phase === 'gameOver';
  const playing = view.phase === 'turn' && view.current === i;
  const badges = [];
  if (playing) badges.push(h('span.badge.playing', tt('playing')));
  if (view.closer === i && !ended) badges.push(h('span.badge', tt('closer')));
  if (state.left[i]) badges.push(h('span.badge.bad', tt('leftBadge')));
  else if (!state.connected[i]) badges.push(h('span.badge.bad', tt('offlineBadge')));
  if (ended && state.ready[i]) badges.push(h('span.badge.ok', tt('readyBadge')));
  const panel = h('section.tv-player' + (playing ? '.playing' : ''),
    h('header.tv-player-head',
      h('span.name-tag', nameTag(cfg, nameOf(i), profileOf(i))),
      h('span.tv-total', tt('points', { n: view.totals[i] })),
      badges),
    view.held && view.held[i].length ? h('p.held-line', tt('heldBy', { list: view.held[i].map(powerName).join(', ') })) : null,
    boardEl({ ...cfg, rules: view.rules }, view.boards[i], { animKey: (pos) => slotKey(i, pos), isHidden: (pos) => animator.hidden(slotKey(i, pos)) }));
  const p = profileOf(i);
  if (p) panel.style.setProperty('--player-color', colorOf(cfg, p));
  return applyBack(panel, cfg, p);
}

/** End of a round or of the game: scores of every player, then who the room waits for. */
function scoresOverlay(view) {
  const last = view.history[view.history.length - 1];
  if (!last) return null;
  const n = view.boards.length;
  const idx = Array.from({ length: n }, (_, i) => i);
  const row = (label, values) => h('tr', h('td', label), values.map((v) => h('td', v)));
  const table = h('table.scores',
    h('tr', h('th', ''), idx.map((i) => h('th', coloredName(i)))),
    row(tt('scoreRaw'), last.raw),
    row(tt('scoreRound'), last.scores),
    row(tt('total'), last.totals));
  const notes = [];
  if (last.closer !== null) notes.push(h('p', tt('closerNote', { name: nameOf(last.closer) })));
  if (last.doubled !== null && last.doubled !== undefined) notes.push(h('p.warn', tt('doubledNote', { name: nameOf(last.doubled), ...penaltyWords(view.rules) })));
  const over = view.phase === 'gameOver';
  let verdict = null;
  let series = null;
  if (over) {
    const winners = view.winners || (view.winner === -1 ? [] : [view.winner]);
    const text = winners.length === 1 ? tt('winner', { name: nameOf(winners[0]) })
      : n === 2 || winners.length === 0 ? tt('draw') : tt('winners', { names: listNames(winners.map(nameOf)) });
    verdict = h('p.verdict', text);
    if (state.series) {
      series = h('table.scores.tv-series',
        h('tr', h('th', tt('series')), idx.map((i) => h('th', coloredName(i)))),
        h('tr', h('td', ''), state.series.wins.map((w) => h('td', w))));
      if (state.series.draws) series = [series, h('p.muted', tt('seriesDraws', { n: state.series.draws }))];
    }
  }
  const leftNames = idx.filter((i) => state.left[i]).map(nameOf);
  let waiting;
  if (leftNames.length) waiting = h('p.warn', leftNames.map((name) => tt('playerLeft', { name })).join(' '));
  else if (over) {
    const ready = idx.filter((i) => state.ready[i]).map(nameOf);
    waiting = h('p.muted', ready.length ? tt('waitingRematch', { names: listNames(ready) }) : tt('noRematchYet'));
  } else {
    waiting = h('p.muted', tt('waitingNext', { names: listNames(idx.filter((i) => !state.ready[i]).map(nameOf)) }));
  }
  return h('div.overlay.tv-overlay', h('div.panel',
    h('h2', over ? tt('gameOver') : tt('roundOver', { n: last.round })),
    verdict, table, notes, series, waiting));
}

function gameScreen() {
  const view = state.view;
  // The animations order the boards from view.you: the screen has no seat, seat 0 comes first
  animator.update({ ...view, you: 0 });
  const n = view.boards.length;
  setCardSize(n, view.rules);
  const ended = view.phase === 'roundOver' || view.phase === 'gameOver';
  const showOverlay = ended && !animator.holding(); // after the last cards are turned over
  const lastTurn = view.phase === 'turn' && view.closer !== null ? tt('lastTurn', { name: nameOf(view.closer) }) : null;
  return [
    h('header.tv-bar',
      h('span.tv-room', tt('room', { code: state.code }), ' · ', tt('round', { n: view.round })),
      h('span.tv-status', statusText(view)),
      h('span.tv-tools', fullscreenButton(), soundButton(), quitButton())),
    !connected ? h('p.banner', tt('offline')) : null,
    h('div.tv-middle',
      piles(view),
      h('div.tv-info',
        lastTurn ? h('p.warn', lastTurn) : null,
        h('p.last', describeAction(view.lastAction, view)))),
    h('div.tv-boards', Array.from({ length: n }, (_, i) => playerPanel(view, i))),
    showOverlay ? scoresOverlay(view) : null
  ];
}

/**
 * Show a reaction for cfg.online.reactions.showMs over the board of the player who sent it,
 * in a fixed layer that the re-renders do not touch.
 */
function showReaction(seat, text) {
  const r = cfg.online.reactions;
  let layer = document.querySelector('.react-layer');
  if (!layer) {
    layer = h('div.react-layer', { 'aria-live': 'polite' });
    document.body.append(layer);
  }
  const old = layer.querySelector(`.react-bubble[data-seat="${seat}"]`);
  if (old) old.remove();
  const bubble = h('div.react-bubble' + (r.emojis.includes(text) ? '.emoji' : ''), { 'data-seat': String(seat) }, text);
  const anchor = root.querySelectorAll('.tv-player')[seat];
  const rect = anchor ? anchor.getBoundingClientRect() : null;
  bubble.style.left = rect ? `${rect.left + rect.width / 2}px` : '50%';
  bubble.style.top = rect ? `${rect.top + rect.height / 2}px` : '50%';
  bubble.style.animationDuration = `${r.showMs}ms`;
  layer.append(bubble);
  setTimeout(() => bubble.remove(), r.showMs);
}

function render() {
  if (!cfg) return;
  document.title = state ? `${tt('room', { code: state.code })} · Skyjo` : tt('title');
  if (!want) { mount(root, lobby()); return; }
  if (!state) { mount(root, h('p.loading', connected ? tt('connecting') : tt('offline'))); return; }
  if (!state.view) {
    if (animator) animator.destroy();
    animator = null;
    mount(root, waitingRoom());
    return;
  }
  if (!animator) animator = newAnimator();
  mount(root, gameScreen());
  animator.play(root);
}

function newAnimator() {
  return createAnimator(cfg, {
    rerender: () => render(),
    // The screen belongs to nobody: no "your turn" sound, and a finished game always celebrates
    sound: (name, delayMs, gain) => {
      if (name === 'yourTurn') return;
      playSound(name === 'gameLose' ? 'gameWin' : name, delayMs, gain);
    }
  });
}

// ------------------------------------------------------------------ start

async function start() {
  try {
    cfg = await fetchConfig();
  } catch {
    mount(root, h('p.loading', 'Impossible de joindre le serveur. Recharge la page.'));
    return;
  }
  if (!cfg.tv || !cfg.tv.enabled) { mount(root, h('p.loading', tt('err_tvOff'))); return; }
  players = cfg.tv.defaultPlayers;
  if (cfg.tv.sounds) initSounds(cfg);
  window.addEventListener('resize', () => { if (state && state.view) render(); });
  const code = savedRoom();
  if (code) { want = { watch: code }; connect(); }
  render();
}

start();
