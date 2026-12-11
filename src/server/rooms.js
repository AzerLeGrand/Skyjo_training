/**
 * Online rooms: a short code, two seats, one authoritative game.
 * A seat is identified by a random token kept by the phone, which lets a player
 * come back after a disconnection (phone asleep, network change). No account, no password.
 * A room is deleted roomExpiryMs after its last player disconnected.
 * Rooms can be saved and restored (see roomStore.js): snapshot() gives plain objects,
 * restore() rebuilds the rooms after a server restart.
 */
import { randomInt, randomBytes } from 'node:crypto';
import { createGame, applyAction, getView, startNextRound, RuleError } from '../shared/rules.js';
import { makeRng, randomSeed } from '../shared/rng.js';
import { log } from './logger.js';

/** Error with a stable code sent to the client. */
export class RoomError extends Error {
  constructor(code) { super(code); this.name = 'RoomError'; this.code = code; }
}

/**
 * @param {object} cfg - validated configuration (rules, online).
 * @param {object} hooks - optional callbacks: onGameOver(room); onChange() after any change
 *                         worth saving (new room, move, deletion...).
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
    if (room.seats.some(s => s && s.conn)) { room.emptySince = null; return; }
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
      seats: room.seats.map(s => (s ? { pseudo: s.pseudo, token: s.token, push: s.push || null } : null)),
      game,
      gameNo: room.gameNo || 0,
      ready: room.ready.slice(),
      recorded: room.recorded,
      emptySince: room.emptySince
    };
  }

  function startGame(room) {
    room.game = createGame(cfg.rules, makeRng(randomSeed()));
    room.gameNo = (room.gameNo || 0) + 1; // tells a rematch apart from the previous game
    room.ready = [false, false];
    room.recorded = false;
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

  return {
    /** Create a room; the creator takes seat 0. */
    create(pseudo, conn) {
      if (rooms.size >= online.maxRooms) throw new RoomError('tooManyRooms');
      const room = { code: newCode(), seats: [{ pseudo, token: newToken(), conn }, null], game: null, ready: [false, false], expiry: null, recorded: false, emptySince: null };
      rooms.set(room.code, room);
      changed();
      return { room, seat: 0, token: room.seats[0].token };
    },

    /** Join a room as the second player; starts the game. */
    join(code, pseudo, conn) {
      const room = getRoom(code);
      if (room.seats[1]) throw new RoomError('roomFull');
      room.seats[1] = { pseudo, token: newToken(), conn };
      startGame(room);
      scheduleExpiry(room);
      changed();
      return { room, seat: 1, token: room.seats[1].token };
    },

    /** Take back a seat with its token. */
    resume(code, token, conn) {
      const room = getRoom(code);
      const seat = seatOf(room, token);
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
      if (!room.game) throw new RoomError('waitingOpponent');
      applyAction(room.game, seat, action);
      if (room.game.phase === 'gameOver' && !room.recorded) {
        room.recorded = true;
        hooks.onGameOver?.(room);
      }
      changed();
    },

    /** Seat ready for the next round (or a rematch after game over). Both ready -> go. */
    ready(room, seat) {
      const g = room.game;
      if (!g || (g.phase !== 'roundOver' && g.phase !== 'gameOver')) throw new RuleError('notRoundOver');
      room.ready[seat] = true;
      if (room.ready.every(Boolean)) {
        if (g.phase === 'gameOver') startGame(room);
        else { startNextRound(g); room.ready = [false, false]; }
      }
      changed();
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
      return {
        type: 'state',
        code: room.code,
        seat,
        names: room.seats.map(s => (s ? s.pseudo : null)),
        connected: room.seats.map(s => !!(s && s.conn)),
        ready: room.ready.slice(),
        view: room.game ? getView(room.game, seat) : null
      };
    },

    count: () => rooms.size,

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
          if (!r || typeof r.code !== 'string' || !Array.isArray(r.seats) || !r.seats[0]) throw new Error('bad room');
          const room = {
            code: r.code,
            seats: r.seats.map(s => (s ? { pseudo: s.pseudo, token: s.token, push: s.push || null, conn: null } : null)),
            gameNo: Number.isInteger(r.gameNo) ? r.gameNo : 0,
            // Same as a resumed solo game: the saved state plus the current rules and a fresh RNG
            game: r.game ? { ...r.game, rules: cfg.rules, rng: makeRng(randomSeed()) } : null,
            ready: Array.isArray(r.ready) ? r.ready.slice(0, 2) : [false, false],
            recorded: !!r.recorded,
            expiry: null,
            emptySince: Number.isFinite(r.emptySince) ? r.emptySince : null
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
