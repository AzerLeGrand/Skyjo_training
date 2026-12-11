/**
 * Online game controller: the server holds the game; this side only sends intentions
 * and displays the view it receives. Reconnects automatically (phone asleep, network
 * change) with the seat token saved in localStorage.
 *
 * Same interface as the solo controller: view(), act(), nextRound(), canAct(), names, destroy().
 * Online only: react(text) sends a quick reaction; the game view sets onReaction(text, from) to show
 * the ones received from the other players.
 * Rooms of more than 2 players: seatNames(), seatProfiles(), seatConnected(p), seatLeft(p),
 * seatReady(p) are indexed by seat (view.you is this phone's seat).
 */
import { store } from './store.js';
import { t } from './i18n/fr.js';
import { getSubscription } from './push.js';
import { announceAchievements } from './achievements.js';

/**
 * @param {object} cfg - public configuration.
 * @param {object} opts - { create: pseudo, players, gameMode } (gameMode: id of a game mode) | { join: { code, pseudo } } | { resume: { code, token } },
 *                        plus onChange(), onError(err), onLeave()
 */
export function createOnlineController(cfg, opts) {
  let ws = null;
  let state = null;       // last 'state' message
  let seatInfo = opts.resume || null; // { code, token }
  let connected = false;
  let attempt = 0;
  let destroyed = false;
  let retryTimer = null;

  function wsUrl() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}${cfg.online.wsPath}`;
  }

  function send(msg) {
    if (!ws || ws.readyState !== WebSocket.OPEN) throw Object.assign(new Error('offline'), { code: 'offline' });
    ws.send(JSON.stringify(msg));
  }

  function scheduleReconnect() {
    if (destroyed || retryTimer) return;
    const delays = cfg.online.reconnectDelaysMs;
    const delay = delays[Math.min(attempt, delays.length - 1)];
    attempt++;
    retryTimer = setTimeout(() => { retryTimer = null; connect(); }, delay);
  }

  function connect() {
    if (destroyed) return;
    try {
      ws = new WebSocket(wsUrl());
    } catch (err) {
      scheduleReconnect();
      return;
    }
    const socket = ws;
    socket.onopen = () => {
      connected = true;
      attempt = 0;
      if (seatInfo) socket.send(JSON.stringify({ type: 'resume', code: seatInfo.code, token: seatInfo.token }));
      else if (opts.join) socket.send(JSON.stringify({ type: 'join', code: opts.join.code, pseudo: opts.join.pseudo }));
      else socket.send(JSON.stringify({ type: 'create', pseudo: opts.create, players: opts.players || 2, gameMode: opts.gameMode }));
      opts.onChange();
    };
    socket.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'joined') {
        seatInfo = { code: msg.code, token: msg.token };
        store.setOnlineSeat(seatInfo);
        sendVisibility();
        sharePush();
      } else if (msg.type === 'reaction') {
        if (typeof msg.text === 'string' && controller.onReaction) controller.onReaction(msg.text, Number.isInteger(msg.from) ? msg.from : null);
      } else if (msg.type === 'state') {
        // The server records the game (and its achievements) before sending the final state
        const wasOver = !!(state && state.view && state.view.phase === 'gameOver');
        state = msg;
        showTvMode();
        if (!wasOver && msg.view && msg.view.phase === 'gameOver') announceAchievements(cfg, msg.names[msg.seat], cfg.achievements.toastDelayMs);
        opts.onChange();
      } else if (msg.type === 'error') {
        // A seat that no longer exists (room expired): forget it and leave.
        if (['roomNotFound', 'badToken', 'roomFull'].includes(msg.code) && !state) {
          store.setOnlineSeat(null);
          destroyed = true;
          socket.close();
          opts.onLeave(t('err_' + msg.code));
          return;
        }
        opts.onError(Object.assign(new Error(msg.code), { code: msg.code }));
      }
    };
    socket.onclose = () => {
      if (socket !== ws) return;
      connected = false;
      opts.onChange();
      scheduleReconnect();
    };
    socket.onerror = () => { /* onclose follows and handles the retry */ };
  }

  /**
   * TV mode: while a big screen watches the room, the phone is a controller and shows only its
   * own board (body class tv-watching, see app.css). Option tv.phoneHidesOpponents.
   */
  function showTvMode() {
    const on = !destroyed && !!(cfg.tv && cfg.tv.phoneHidesOpponents && state && state.screens > 0);
    document.body.classList.toggle('tv-watching', on);
  }

  /** Tell the server whether the game is on screen (no notification while it is). */
  function sendVisibility() {
    try { send({ type: 'visibility', visible: document.visibilityState === 'visible' }); } catch { /* offline */ }
  }

  /** Give this phone's push subscription to the room, if notifications are allowed. */
  function sharePush() {
    getSubscription(cfg)
      .then((sub) => { if (sub) send({ type: 'push', subscription: sub }); })
      .catch((err) => console.warn('Push subscription not shared:', err));
  }

  // Coming back from sleep: reconnect at once instead of waiting for the next retry.
  function onVisible() {
    if (destroyed) return;
    if (ws && ws.readyState === WebSocket.OPEN) sendVisibility();
    if (document.visibilityState !== 'visible') return;
    if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
      clearTimeout(retryTimer); retryTimer = null; attempt = 0;
      connect();
    }
  }
  document.addEventListener('visibilitychange', onVisible);

  const controller = {
    mode: 'online',
    get names() {
      const me = state ? state.seat : 0;
      const n = state ? state.names : [null, null];
      return [n[me] || t('you'), n[1 - me] || t('opponent')];
    },
    code: () => (state ? state.code : seatInfo ? seatInfo.code : null),
    /** Id of the room's game mode (null until the server has answered; absent = the default mode). */
    gameModeId: () => (state ? state.mode || cfg.modes.default : null),
    /** Number of seats of the room (2 until the server has answered). */
    players: () => (state && state.players ? state.players : state ? state.names.length : opts.players || 2),
    /** Pseudo of each seat (null for a free seat in the waiting room). */
    seatNames: () => (state ? state.names.slice() : []),
    /** Customization of each seat, or null when customization is off. */
    seatProfiles: () => (cfg.profile.enabled && state && state.profiles ? state.profiles.slice() : null),
    seatConnected: (p) => !!(state && state.connected[p]),
    seatLeft: (p) => !!(state && state.left && state.left[p]),
    seatReady: (p) => !!(state && state.ready[p]),
    connected: () => connected,
    /** Every other player is connected. */
    opponentConnected: () => !!(state && state.connected.every((c, p) => c || p === state.seat)),
    /** At least one other player is connected (reactions can be sent). */
    someoneConnected: () => !!(state && state.connected.some((c, p) => c && p !== state.seat)),
    waitingOpponent: () => !state || !state.view,
    waitingReady: () => !!(state && state.ready[state.seat]),
    /** Customization [mine, opponent's] sent by the server, or null when customization is off. */
    profiles() {
      if (!cfg.profile.enabled || !state || !state.profiles) return null;
      return [state.profiles[state.seat], state.profiles[1 - state.seat]];
    },
    opponentReady: () => !!(state && state.ready[1 - state.seat]),
    /** Another player left the room for good. */
    opponentLeft: () => !!(state && state.left && state.left.some((l, p) => l && p !== state.seat)),
    /** Series score in this room, from this phone's side: { me, opp, draws }, or null if hidden. */
    series() {
      const s = state && state.series;
      if (!s) return null;
      return { me: s.wins[state.seat], opp: s.wins[1 - state.seat], draws: s.draws, wins: s.wins.slice() };
    },
    view: () => (state ? state.view : null),
    canAct() {
      const v = state && state.view;
      if (!v || !connected) return false;
      if (v.phase === 'setup') return v.revealsDone[v.you] < v.rules.initialReveals;
      return v.phase === 'turn' && v.current === v.you;
    },
    thinking: () => false,
    act(action) { send({ type: 'action', action }); },
    nextRound() { send({ type: 'ready' }); },
    /** Send a quick reaction (one of cfg.online.reactions); throws if offline. */
    react(text) { send({ type: 'react', text }); },
    /** Set by the game view: called with the text and the sender's seat of a reaction received. */
    onReaction: null,
    /** Notifications were just allowed on this phone: give the subscription to the room. */
    sharePush,
    result() {
      const v = state && state.view;
      if (!v || v.phase !== 'gameOver') return null;
      if (v.boards.length > 2 && v.winners) return v.winners.includes(v.you) ? 'win' : 'loss';
      return v.winner === -1 ? 'draw' : v.winner === v.you ? 'win' : 'loss';
    },
    /** Leave the room for good (forget the seat). */
    leave() {
      store.setOnlineSeat(null);
      try { send({ type: 'leave' }); } catch { /* already offline */ }
      controller.destroy();
    },
    destroy() {
      destroyed = true;
      showTvMode();
      clearTimeout(retryTimer);
      document.removeEventListener('visibilitychange', onVisible);
      if (ws) { ws.onclose = null; ws.close(); }
    },
    start() { connect(); }
  };
  return controller;
}
