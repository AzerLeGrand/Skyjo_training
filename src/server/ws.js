/**
 * WebSocket side of online play.
 * Client -> server: { type: 'create', pseudo } | { type: 'join', code, pseudo }
 *                   | { type: 'resume', code, token } | { type: 'action', action }
 *                   | { type: 'ready' } | { type: 'leave' }
 *                   | { type: 'push', subscription } (null to stop) | { type: 'visibility', visible }
 * Server -> client: { type: 'joined', code, seat, token } | { type: 'state', ... }
 *                   | { type: 'error', code }
 * The server validates every action with the shared engine and sends each player
 * only its own view (no hidden card ever leaves the server).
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

  /** Send the new state to both phones, and a notification to a player who must act elsewhere. */
  function broadcast(room) {
    room.seats.forEach((s, seat) => { if (s && s.conn) send(s.conn, rooms.stateFor(room, seat)); });
    push.check(room);
  }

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
        switch (msg.type) {
          case 'create':
            if (ws.room) throw new RoomError('alreadyInRoom');
            if (typeof msg.pseudo !== 'string' || !pseudoValid(msg.pseudo)) throw new RoomError('badPseudo');
            return attach(ws, rooms.create(msg.pseudo.trim(), ws));
          case 'join':
            if (ws.room) throw new RoomError('alreadyInRoom');
            if (typeof msg.pseudo !== 'string' || !pseudoValid(msg.pseudo)) throw new RoomError('badPseudo');
            return attach(ws, rooms.join(msg.code, msg.pseudo.trim(), ws));
          case 'resume':
            if (ws.room) throw new RoomError('alreadyInRoom');
            if (typeof msg.token !== 'string') throw new RoomError('badToken');
            return attach(ws, rooms.resume(msg.code, msg.token, ws));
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
          case 'leave':
            return ws.close();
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
      if (ws.room && !ws.replaced) {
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
    close() { clearInterval(timer); wss.close(); }
  };
}
