/**
 * WebSocket side of online play.
 * Client -> server: { type: 'create', pseudo, players, gameMode } | { type: 'join', code, pseudo }
 *                   | { type: 'resume', code, token } | { type: 'action', action }
 *                   | { type: 'ready' } | { type: 'leave' }
 *                   | { type: 'push', subscription } (null to stop) | { type: 'visibility', visible }
 *                   | { type: 'react', text }
 *   Big screen (TV mode): { type: 'tvCreate', players, gameMode } | { type: 'watch', code } | { type: 'leave' }
 * Server -> client: { type: 'joined', code, seat, token } | { type: 'state', ... }
 *                   | { type: 'reaction', text, from } (from: seat of the sender) | { type: 'error', code }
 *   Big screen: { type: 'watching', code } | { type: 'state', seat: null, ... } | { type: 'reaction', ... }
 *               | { type: 'closed' } (the room was deleted: every player left)
 * The server validates every action with the shared engine and sends each player
 * only its own view (no hidden card ever leaves the server). A big screen gets the public view
 * and cannot send any game message.
 */
import { WebSocketServer } from 'ws';
import { RuleError } from '../shared/rules.js';
import { RoomError } from './rooms.js';
import { cleanSubscription } from './push.js';
import { log } from './logger.js';

/**
 * @param {import('node:http').Server} server
 * @param {object} cfg
 * @param {object} rooms - room manager.
 * @param {(p: string) => boolean} pseudoValid
 * @param {object} push - push notifier: check(room) after each change of a room.
 */
export function attachWebSocket(server, cfg, rooms, pseudoValid, push) {
  const wss = new WebSocketServer({ server, path: cfg.online.wsPath, maxPayload: cfg.online.maxMessageBytes });

  function send(ws, msg) {
    if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  }

  /** Send the new state to every phone, and a notification to a player who must act elsewhere. */
  function broadcast(room) {
    room.seats.forEach((s, seat) => { if (s && s.conn) send(s.conn, rooms.stateFor(room, seat)); });
    if (room.watchers.size) {
      const msg = rooms.stateForWatcher(room);
      for (const w of room.watchers) send(w, msg);
    }
    push.check(room);
  }

  /** The room was deleted (every player left): tell its screens. */
  function closeScreens(room) {
    for (const w of room.watchers) { w.room = null; send(w, { type: 'closed' }); }
    room.watchers.clear();
  }

  /** TV mode: this connection becomes a big screen watching the room. */
  function attachScreen(ws, room) {
    ws.room = room;
    ws.watcher = true;
    send(ws, { type: 'watching', code: room.code });
    broadcast(room);
  }

  // Quick reactions: only the texts listed in the configuration are relayed
  const reactions = cfg.online.reactions;
  const allowedReactions = new Set([...reactions.emojis, ...reactions.phrases]);

  /** Relay a reaction to the other players, if it is allowed and not sent too soon after the previous one. */
  function react(ws, text) {
    if (!reactions.enabled) throw new RoomError('reactionsOff');
    if (typeof text !== 'string' || !allowedReactions.has(text)) throw new RoomError('badReaction');
    const now = Date.now();
    if (ws.lastReactionAt && now - ws.lastReactionAt < reactions.cooldownMs) return; // spam: dropped silently
    ws.lastReactionAt = now;
    ws.room.seats.forEach((s, seat) => {
      if (seat !== ws.seat && s && s.conn) send(s.conn, { type: 'reaction', text, from: ws.seat });
    });
    for (const w of ws.room.watchers) send(w, { type: 'reaction', text, from: ws.seat });
  }

  /** Messages that need a seat: a big screen cannot send them. */
  const PLAYER_ONLY = new Set(['action', 'ready', 'push', 'visibility', 'react']);

  function attach(ws, res) {
    ws.room = res.room;
    ws.seat = res.seat;
    send(ws, { type: 'joined', code: res.room.code, seat: res.seat, token: res.token });
    broadcast(res.room);
  }

  wss.on('connection', (ws) => {
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });

    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data); } catch { return send(ws, { type: 'error', code: 'badMessage' }); }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return send(ws, { type: 'error', code: 'badMessage' });
      try {
        if (ws.watcher && PLAYER_ONLY.has(msg.type)) throw new RoomError('screenCannotPlay');
        switch (msg.type) {
          case 'create':
            if (ws.room) throw new RoomError('alreadyInRoom');
            if (typeof msg.pseudo !== 'string' || !pseudoValid(msg.pseudo)) throw new RoomError('badPseudo');
            if (msg.gameMode !== undefined && typeof msg.gameMode !== 'string') throw new RoomError('badMode');
            return attach(ws, rooms.create(msg.pseudo.trim(), ws, msg.players === undefined ? 2 : msg.players, msg.gameMode));
          case 'join':
            if (ws.room) throw new RoomError('alreadyInRoom');
            if (typeof msg.pseudo !== 'string' || !pseudoValid(msg.pseudo)) throw new RoomError('badPseudo');
            return attach(ws, rooms.join(msg.code, msg.pseudo.trim(), ws));
          case 'resume':
            if (ws.room) throw new RoomError('alreadyInRoom');
            if (typeof msg.token !== 'string') throw new RoomError('badToken');
            return attach(ws, rooms.resume(msg.code, msg.token, ws));
          case 'tvCreate':
            if (!cfg.tv.enabled) throw new RoomError('tvOff');
            if (ws.room) throw new RoomError('alreadyInRoom');
            if (msg.gameMode !== undefined && typeof msg.gameMode !== 'string') throw new RoomError('badMode');
            return attachScreen(ws, rooms.createForTv(ws, msg.players, msg.gameMode));
          case 'watch':
            if (!cfg.tv.enabled) throw new RoomError('tvOff');
            if (ws.room) throw new RoomError('alreadyInRoom');
            return attachScreen(ws, rooms.watch(msg.code, ws));
          case 'action':
            if (!ws.room) throw new RoomError('notInRoom');
            rooms.act(ws.room, ws.seat, msg.action);
            return broadcast(ws.room);
          case 'ready':
            if (!ws.room) throw new RoomError('notInRoom');
            rooms.ready(ws.room, ws.seat);
            return broadcast(ws.room);
          case 'push': {
            if (!ws.room) throw new RoomError('notInRoom');
            const sub = msg.subscription === null ? null : cleanSubscription(msg.subscription);
            if (msg.subscription !== null && !sub) throw new RoomError('badSubscription');
            return rooms.setPush(ws.room, ws.seat, sub);
          }
          case 'visibility':
            if (!ws.room) throw new RoomError('notInRoom');
            return rooms.setVisible(ws.room, ws.seat, msg.visible !== false);
          case 'react':
            if (!ws.room) throw new RoomError('notInRoom');
            return react(ws, msg.text);
          case 'leave': {
            const room = ws.room;
            if (room) {
              ws.room = null; // the close below must not count as a disconnection
              if (ws.watcher) { rooms.unwatch(room, ws); broadcast(room); }
              else if (rooms.leave(room, ws.seat)) broadcast(room);
              else closeScreens(room);
            }
            return ws.close();
          }
          default:
            throw new RoomError('badMessage');
        }
      } catch (err) {
        if (err instanceof RuleError || err instanceof RoomError) return send(ws, { type: 'error', code: err.code });
        log.error('WebSocket message failed:', err);
        return send(ws, { type: 'error', code: 'serverError' });
      }
    });

    ws.on('close', () => {
      if (ws.room && ws.watcher) {
        rooms.unwatch(ws.room, ws);
        broadcast(ws.room);
      } else if (ws.room && !ws.replaced) {
        rooms.disconnect(ws.room, ws.seat, ws);
        broadcast(ws.room);
      }
    });
    ws.on('error', (err) => log.warn('WebSocket error:', err.message));
  });

  // Heartbeat: a phone that went to sleep can leave a dead socket open; ping finds it.
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, cfg.online.pingIntervalMs);
  timer.unref();

  return {
    /** A player changed their profile: send the new state of each room they are in. */
    profileChanged(pseudo) { for (const room of rooms.withPseudo(pseudo)) broadcast(room); },
    close() { clearInterval(timer); wss.close(); }
  };
}
