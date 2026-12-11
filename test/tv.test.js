/**
 * TV mode: a big screen creates a room without taking a seat, watches it and never sees a hidden card.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/server/config.js';
import { createRoomManager } from '../src/server/rooms.js';

const cfg = loadConfig(null);

test('a room created by a TV fills with phones and starts when full', () => {
  const m = createRoomManager(cfg);
  const tv = {};
  const room = m.createForTv(tv, 3);
  assert.deepEqual(room.seats, [null, null, null]);
  assert.equal(m.stateForWatcher(room).screens, 1);
  assert.equal(m.join(room.code, 'Noah', {}).seat, 0);
  m.join(room.code, 'Lea', {});
  assert.equal(room.game, null);
  m.join(room.code, 'Sam', {});
  assert.ok(room.game, 'the game starts once the 3 seats are taken');
  assert.equal(room.game.boards.length, 3, 'the TV is not a player');
  m.close();
});

test('the TV view shows only face-up cards and has no seat', () => {
  const m = createRoomManager(cfg);
  const room = m.createForTv({}, 2);
  m.join(room.code, 'Noah', {});
  m.join(room.code, 'Lea', {});
  const msg = m.stateForWatcher(room);
  assert.equal(msg.seat, null);
  assert.equal(msg.view.you, null);
  for (const board of msg.view.boards) {
    for (const s of board) if (!s.up) assert.equal(s.v, null, 'hidden card value never sent');
  }
  // Same public content as a player's view, apart from "you"
  const { you, ...tvView } = msg.view; // eslint-disable-line no-unused-vars
  const { you: y0, ...p0 } = m.stateFor(room, 0).view; // eslint-disable-line no-unused-vars
  assert.deepEqual(tvView, p0);
  m.close();
});

test('a TV room waits for its players: leaving before the start keeps it, and it survives a restart', () => {
  const m = createRoomManager(cfg);
  const tv = {};
  const room = m.createForTv(tv, 2);
  const { seat } = m.join(room.code, 'Noah', {});
  assert.equal(m.leave(room, seat), true, 'the room stays for the TV');
  assert.equal(m.count(), 1);
  const saved = JSON.parse(JSON.stringify(m.snapshot()));
  m.close();
  const b = createRoomManager(cfg);
  assert.equal(b.restore(saved), 1, 'a TV room with no player is restored');
  const again = b.watch(room.code, {});
  assert.equal(again.tv, true);
  b.close();
});

test('screens watching a room are limited by tv.maxScreens', () => {
  const m = createRoomManager(cfg);
  const room = m.createForTv({}, 2);
  for (let i = 1; i < cfg.tv.maxScreens; i++) m.watch(room.code, {});
  assert.throws(() => m.watch(room.code, {}), { code: 'tooManyScreens' });
  m.close();
});
