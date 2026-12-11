/**
 * Online rooms: a short code, 2 to online.maxPlayers seats (chosen by the creator), one
 * authoritative game. The game starts as soon as every seat is taken; nobody can join afterwards
 * (a rematch keeps the same players). Seats play in their order (seat 0 = creator).
 * A seat is identified by a random token kept by the phone, which lets a player
 * come back after a disconnection (phone asleep, network change). No account, no password.
 * A room is deleted roomExpiryMs after its last player disconnected.
 * Rooms can be saved and restored (see roomStore.js): snapshot() gives plain objects,
 * restore() rebuilds the rooms after a server restart.
 *
 * TV mode (config tv): a big screen can watch a room without taking a seat ("watcher"). It
 * receives the public view only (no hidden card, the same view a player gets minus "you") and
 * cannot play. A TV can also create a room: every seat is then free and the phones join with
 * the code. Such a room (room.tv) stays open with no player while its game has not started.
 * A connected watcher keeps a room alive like a connected player.
 */
import { randomInt, randomBytes } from 'node:crypto';
import { createGame, applyAction, getView, startNextRound, RuleError } from '../shared/rules.js';
import { makeRng, randomSeed } from '../shared/rng.js';
import { log } from './logger.js';
import { findMode } from './modes.js';

const count = (v) => Number.isInteger(v) && v >= 0;
/** Saved series score is readable (rooms saved before the series existed have none). */
const validSeries = (x, n) => !!x && Array.isArray(x.wins) && x.wins.length === n && x.wins.every(count) && count(x.draws);
const falses = (n) => new Array(n).fill(false);

/** Error with a stable code sent to the client. */
export class RoomError extends Error {
  constructor(code) { super(code); this.name = 'RoomError'; this.code = code; }
}

/**
 * @param {object} cfg - validated configuration (rules, online).
 * @param {object} hooks - optional callbacks: onGameOver(room); onChange() after any change
 *                         worth saving (new room, move, deletion...); profileOf(pseudo) gives a
 *                         player's customization (avatar, colour, card back), sent with the state.
 */
export function createRoomManager(cfg, hooks = {}) {
  const online = cfg.online;
  const rooms = new Map(); // code -> room
  const changed = () => hooks.onChange?.();

  function newCode() {
    for (let attempt = 0; attempt < online.codeAttempts; attempt++) {
      let code = '';
      for (let i = 0; i < online.codeLength; i++) code += online.codeAlphabet[randomInt(online.codeAlphabet.length)];
      if (!rooms.has(code)) return code;
    }
    throw new RoomError('noCodeAvailable');
  }

  const newToken = () => randomBytes(online.tokenBytes).toString('base64url');

  /**
   * Start the deletion countdown when nobody is connected, cancel it otherwise.
   * room.emptySince (ms timestamp) is saved, so the countdown goes on after a restart.
   */
  function scheduleExpiry(room) {
    clearTimeout(room.expiry);
    room.expiry = null;
    if (room.seats.some(s => s && s.conn) || room.watchers.size > 0) { room.emptySince = null; return; }
    if (room.emptySince === null) room.emptySince = Date.now();
    const left = Math.max(0, room.emptySince + online.roomExpiryMs - Date.now());
    room.expiry = setTimeout(() => { rooms.delete(room.code); changed(); }, left);
    room.expiry.unref?.();
  }

  /** Plain copy of a room for the rooms file (no socket, no timer, no rules, no RNG). */
  function serialize(room) {
    let game = null;
    if (room.game) {
      const { rules, rng, ...rest } = room.game; // eslint-disable-line no-unused-vars
      game = rest;
    }
    return {
      code: room.code,
      seats: room.seats.map(s => (s ? { pseudo: s.pseudo, token: s.token, push: s.push || null, left: !!s.left } : null)),
      game,
      mode: room.mode,
      series: room.series,
      gameNo: room.gameNo || 0,
      ready: room.ready.slice(),
      recorded: room.recorded,
      emptySince: room.emptySince,
      tv: !!room.tv
    };
  }

  function startGame(room) {
    room.game = createGame(findMode(cfg.modes, room.mode).rules, makeRng(randomSeed()), room.seats.length);
    room.gameNo = (room.gameNo || 0) + 1; // tells a rematch apart from the previous game
    room.ready = falses(room.seats.length);
    room.recorded = false;
  }

  /**
   * Empty series score: games won by each seat, and draws, in this room.
   * 2 players: a tie is a draw. More players: a shared win counts for every winner.
   */
  const newSeries = (n) => ({ wins: new Array(n).fill(0), draws: 0 });

  /** Count a finished game in the room's series score. */
  function addToSeries(room) {
    const g = room.game;
    const winners = g.winners || (g.winner === -1 ? [] : [g.winner]); // games saved before winners existed
    if (room.seats.length === 2 && winners.length !== 1) room.series.draws++;
    else for (const w of winners) room.series.wins[w]++;
  }

  function deleteRoom(room) {
    clearTimeout(room.expiry);
    rooms.delete(room.code);
  }

  function seatOf(room, token) {
    const i = room.seats.findIndex(s => s && s.token === token);
    if (i < 0) throw new RoomError('badToken');
    return i;
  }

  function getRoom(code) {
    const room = rooms.get(String(code || '').toUpperCase());
    if (!room) throw new RoomError('roomNotFound');
    return room;
  }

  /** Room information sent to every phone and screen (no card in it). */
  function publicState(room) {
    return {
      type: 'state',
      code: room.code,
      players: room.seats.length,
      mode: room.mode,
      names: room.seats.map(s => (s ? s.pseudo : null)),
      connected: room.seats.map(s => !!(s && s.conn)),
      left: room.seats.map(s => !!(s && s.left)),
      profiles: hooks.profileOf ? room.seats.map(s => (s ? hooks.profileOf(s.pseudo) : null)) : null,
      ready: room.ready.slice(),
      series: online.showSeries ? { wins: room.series.wins.slice(), draws: room.series.draws } : null,
      screens: room.watchers.size // big screens watching (TV mode): the phones can hide the other boards
    };
  }

  /**
   * Check the game mode (modes.default if absent) and the number of players asked for a new room.
   * @returns {object} the mode.
   */
  function checkNewRoom(players, modeId) {
    const mode = findMode(cfg.modes, modeId);
    if (!mode) throw new RoomError('badMode');
    if (!Number.isInteger(players) || players < 2 || players > Math.min(online.maxPlayers, mode.maxPlayers)) throw new RoomError('badPlayers');
    if (rooms.size >= online.maxRooms) throw new RoomError('tooManyRooms');
    return mode;
  }

  /** Empty room object (not registered yet). */
  const blankRoom = (players, mode) => ({ code: newCode(), mode: mode.id, seats: new Array(players).fill(null), game: null,
    ready: falses(players), series: newSeries(players), expiry: null, recorded: false, emptySince: null,
    watchers: new Set(), tv: false });

  return {
    /**
     * Create a room for `players` players (2..online.maxPlayers, 2 if absent) in a game mode
     * (modes.default if absent); the creator takes seat 0.
     */
    create(pseudo, conn, players = 2, modeId = undefined) {
      const mode = checkNewRoom(players, modeId);
      const room = blankRoom(players, mode);
      room.seats[0] = { pseudo, token: newToken(), conn };
      rooms.set(room.code, room);
      changed();
      return { room, seat: 0, token: room.seats[0].token };
    },

    /**
     * TV mode: a big screen creates a room for `players` players and watches it; every seat is free.
     */
    createForTv(conn, players, modeId = undefined) {
      const mode = checkNewRoom(players, modeId);
      const room = blankRoom(players, mode);
      room.tv = true;
      room.watchers.add(conn);
      rooms.set(room.code, room);
      changed();
      return room;
    },

    /** TV mode: watch an existing room (created by a TV or by a phone). */
    watch(code, conn) {
      const room = getRoom(code);
      if (room.watchers.size >= cfg.tv.maxScreens) throw new RoomError('tooManyScreens');
      room.watchers.add(conn);
      scheduleExpiry(room);
      return room;
    },

    /** A watcher's connection closed (or the screen left). */
    unwatch(room, conn) {
      room.watchers.delete(conn);
      scheduleExpiry(room);
    },

    /** Take the first free seat of a room; the game starts when every seat is taken. */
    join(code, pseudo, conn) {
      const room = getRoom(code);
      const seat = room.seats.indexOf(null);
      if (room.game || seat < 0) throw new RoomError('roomFull');
      room.seats[seat] = { pseudo, token: newToken(), conn };
      if (!room.seats.includes(null)) startGame(room);
      scheduleExpiry(room);
      changed();
      return { room, seat, token: room.seats[seat].token };
    },

    /** Take back a seat with its token. */
    resume(code, token, conn) {
      const room = getRoom(code);
      const seat = seatOf(room, token);
      if (room.seats[seat].left) throw new RoomError('badToken'); // this phone left the room for good
      const old = room.seats[seat].conn;
      room.seats[seat].conn = conn;
      room.seats[seat].visible = true; // until the phone says it went to the background
      if (old && old !== conn) old.replaced = true; // previous socket of the same phone
      scheduleExpiry(room);
      changed();
      return { room, seat, token };
    },

    /** A connection closed: free the seat's socket, maybe schedule the deletion. */
    disconnect(room, seat, conn) {
      const s = room.seats[seat];
      if (s && s.conn === conn) s.conn = null;
      scheduleExpiry(room);
      changed();
    },

    /** Play an action for a seat. Throws RuleError / RoomError. */
    act(room, seat, action) {
      if (!room.game) throw new RoomError('waitingPlayers');
      applyAction(room.game, seat, action);
      if (room.game.phase === 'gameOver' && !room.recorded) {
        room.recorded = true;
        addToSeries(room);
        hooks.onGameOver?.(room);
      }
      changed();
    },

    /** Seat ready for the next round (or a rematch after game over). Everybody ready -> go. */
    ready(room, seat) {
      const g = room.game;
      if (!g || (g.phase !== 'roundOver' && g.phase !== 'gameOver')) throw new RuleError('notRoundOver');
      if (room.seats.some(s => s && s.left)) throw new RoomError('opponentLeft'); // no rematch alone
      room.ready[seat] = true;
      if (room.ready.every(Boolean)) {
        if (g.phase === 'gameOver') startGame(room);
        else { startNextRound(g); room.ready = falses(room.seats.length); }
      }
      changed();
    },

    /**
     * A player leaves the room for good (button "Quitter le salon", or cancel while waiting).
     * Before the game starts, the seat is freed for someone else. Once it has started, the
     * seat stays marked as left: the others are told and the game cannot go on.
     * The room is deleted once nobody is left in it.
     * Returns true if the room still exists (the others must be told).
     */
    leave(room, seat) {
      if (!room.game) {
        room.seats[seat] = null;
      } else {
        const s = room.seats[seat];
        s.left = true;
        s.conn = null;
        s.push = null; // no more notifications for this phone
      }
      room.ready = falses(room.seats.length);
      // A room created by a TV waits for its players as long as its game has not started
      const stillHere = room.seats.some(x => x && !x.left) || (room.tv && !room.game);
      if (stillHere) scheduleExpiry(room);
      else deleteRoom(room);
      changed();
      return stillHere;
    },

    /** Save the push subscription of a seat's phone (null to remove it). */
    setPush(room, seat, subscription) {
      room.seats[seat].push = subscription;
      changed();
    },

    /** The phone of a seat shows the game (true) or went to the background (false). */
    setVisible(room, seat, visible) {
      room.seats[seat].visible = visible;
    },

    /** Message describing the room, personalized for a seat. */
    stateFor(room, seat) {
      return { ...publicState(room), seat, view: room.game ? getView(room.game, seat) : null };
    },

    /**
     * Message for a big screen (TV mode): the same public information, seat null, and a view
     * with you: null. getView only reveals face-up cards, whoever it is computed for.
     */
    stateForWatcher(room) {
      return { ...publicState(room), seat: null, view: room.game ? { ...getView(room.game, 0), you: null } : null };
    },

    count: () => rooms.size,

    /** Rooms where a pseudo has a seat (to send a changed profile to the opponent). */
    withPseudo(pseudo) {
      const k = pseudo.trim().toLocaleLowerCase('fr');
      return [...rooms.values()].filter(r => r.seats.some(s => s && !s.left && s.pseudo.toLocaleLowerCase('fr') === k));
    },

    /** Every room as a plain object, for the rooms file. */
    snapshot: () => [...rooms.values()].map(serialize),

    /**
     * Rebuild saved rooms (server start). Nobody is connected yet, so each room's
     * deletion countdown starts (or goes on from its saved emptySince).
     * A room that cannot be read is skipped. Returns the number of rooms restored.
     */
    restore(list) {
      for (const r of list) {
        try {
          // A room created by a TV may have no player yet
          if (!r || typeof r.code !== 'string' || !Array.isArray(r.seats) || r.seats.length < 2 || !(r.seats.some(Boolean) || r.tv)) throw new Error('bad room');
          const n = r.seats.length;
          // Rooms saved before the modes existed were classic games: the default mode
          const mode = findMode(cfg.modes, r.mode);
          if (!mode) throw new Error(`mode "${r.mode}" no longer exists or is disabled`);
          const room = {
            code: r.code,
            mode: mode.id,
            seats: r.seats.map(s => (s ? { pseudo: s.pseudo, token: s.token, push: s.push || null, left: !!s.left, conn: null } : null)),
            series: validSeries(r.series, n) ? { wins: r.series.wins.slice(), draws: r.series.draws } : newSeries(n),
            gameNo: Number.isInteger(r.gameNo) ? r.gameNo : 0,
            // Same as a resumed solo game: the saved state plus the current rules and a fresh RNG
            game: r.game ? { ...r.game, rules: mode.rules, rng: makeRng(randomSeed()) } : null,
            ready: Array.isArray(r.ready) && r.ready.length === n ? r.ready.map(Boolean) : falses(n),
            recorded: !!r.recorded,
            expiry: null,
            emptySince: Number.isFinite(r.emptySince) ? r.emptySince : null,
            watchers: new Set(), // screens reconnect by themselves
            tv: !!r.tv
          };
          rooms.set(room.code, room);
          scheduleExpiry(room);
        } catch (err) {
          log.warn(`Saved room skipped (${err.message})`);
        }
      }
      return rooms.size;
    },

    /** Stop every expiry timer (server shutdown). The rooms stay saved in the file. */
    close() { for (const r of rooms.values()) clearTimeout(r.expiry); }
  };
}
