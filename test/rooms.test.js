/**
 * Online rooms survive a server restart: snapshot -> JSON -> restore -> resume.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/server/config.js';
import { createRoomManager } from '../src/server/rooms.js';
import { createRoomStore } from '../src/server/roomStore.js';
import { legalActions } from '../src/shared/rules.js';

const cfg = loadConfig(null);

test('a room in progress is saved and restored with its seats and game', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'skyjo-rooms-'));
  const file = join(dir, 'rooms.json');
  try {
    const store = createRoomStore(file);
    const a = createRoomManager(cfg, { onChange: () => store.save(a.snapshot()) });
    const connA = {}, connB = {};
    const { room, token } = a.create('Noah', connA);
    a.join(room.code, 'Lea', connB);
    a.act(room, 0, legalActions(room.game, 0)[0]); // first reveal
    const before = a.stateFor(room, 0).view;
    a.disconnect(room, 0, connA);
    a.disconnect(room, 1, connB);
    await store.flush();
    a.close();

    // "Restart": a new manager reads the file
    const b = createRoomManager(cfg);
    assert.equal(b.restore(await createRoomStore(file).load()), 1);
    const res = b.resume(room.code, token, {});
    assert.deepEqual(b.stateFor(res.room, 0).view, before);
    assert.deepEqual(b.stateFor(res.room, 0).names, ['Noah', 'Lea']);
    // The game goes on: player 0 reveals a second card
    b.act(res.room, 0, legalActions(res.room.game, 0)[0]);
    assert.equal(res.room.game.revealsDone[0], 2);
    b.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an expired room is not restored', async () => {
  const b = createRoomManager(cfg);
  b.restore([{ code: 'ABCD', seats: [{ pseudo: 'Noah', token: 't' }, null], game: null, ready: [false, false],
    recorded: false, emptySince: Date.now() - cfg.online.roomExpiryMs - 1000 }]);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(b.count(), 0);
  b.close();
});

/** Play a whole game with the first legal action each time (fast, deterministic enough). */
function playToEnd(m, room) {
  for (let guard = 0; guard < 100000 && room.game.phase !== 'gameOver'; guard++) {
    const g = room.game;
    if (g.phase === 'roundOver') { m.ready(room, 0); m.ready(room, 1); continue; }
    const seat = g.phase === 'setup' ? (g.revealsDone[0] < g.rules.initialReveals ? 0 : 1) : g.current;
    m.act(room, seat, legalActions(g, seat)[0]);
  }
  assert.equal(room.game.phase, 'gameOver');
}

test('rematch: a new game starts in the same room once both accept, and the series counts it', () => {
  const m = createRoomManager(cfg);
  const { room } = m.create('Noah', {});
  m.join(room.code, 'Lea', {});
  playToEnd(m, room);
  const s = m.stateFor(room, 0).series;
  assert.equal(s.wins[0] + s.wins[1] + s.draws, 1);
  m.ready(room, 0);
  assert.equal(room.gameNo, 1);
  assert.deepEqual(m.stateFor(room, 1).ready, [true, false]);
  m.ready(room, 1);
  assert.equal(room.gameNo, 2);
  assert.equal(room.game.phase, 'setup');
  playToEnd(m, room);
  const s2 = m.stateFor(room, 1).series;
  assert.equal(s2.wins[0] + s2.wins[1] + s2.draws, 2);
  m.close();
});

test('leaving the room: the opponent is told, no rematch, room deleted when both left', () => {
  const m = createRoomManager(cfg);
  const { room, token } = m.create('Noah', {});
  m.join(room.code, 'Lea', {});
  playToEnd(m, room);
  assert.equal(m.leave(room, 0), true);
  assert.deepEqual(m.stateFor(room, 1).left, [true, false]);
  assert.throws(() => m.ready(room, 1), { code: 'opponentLeft' });
  assert.throws(() => m.resume(room.code, token, {}), { code: 'badToken' });
  assert.equal(m.leave(room, 1), false);
  assert.equal(m.count(), 0);
  m.close();
});

test('room for 3: starts when full, nobody joins afterwards, lobby seat freed on leave', () => {
  const m = createRoomManager(cfg);
  const { room } = m.create('Noah', {}, 3);
  assert.throws(() => m.create('X', {}, 1), (e) => e.code === 'badPlayers');
  assert.throws(() => m.create('X', {}, cfg.online.maxPlayers + 1), (e) => e.code === 'badPlayers');
  m.join(room.code, 'Lea', {});
  assert.equal(room.game, null);
  m.leave(room, 1); // leaves before the start: the seat is free again
  assert.equal(room.seats[1], null);
  m.join(room.code, 'Sam', {});
  assert.equal(room.game, null);
  const res = m.join(room.code, 'Lou', {});
  assert.equal(res.seat, 2);
  assert.equal(room.game.boards.length, 3);
  assert.deepEqual(m.stateFor(room, 2).names, ['Noah', 'Sam', 'Lou']);
  assert.equal(m.stateFor(room, 2).view.boards.length, 3);
  assert.throws(() => m.join(room.code, 'Zoe', {}), (e) => e.code === 'roomFull');
  m.close();
});

test('room for 3 is saved and restored with 3 seats', () => {
  const a = createRoomManager(cfg);
  const { room, token } = a.create('Noah', {}, 3);
  a.join(room.code, 'Lea', {});
  a.join(room.code, 'Sam', {});
  for (let p = 0; p < 3; p++) a.act(room, p, legalActions(room.game, p)[0]);
  const saved = JSON.parse(JSON.stringify(a.snapshot()));
  a.close();
  const b = createRoomManager(cfg);
  assert.equal(b.restore(saved), 1);
  const res = b.resume(room.code, token, {});
  assert.equal(res.room.seats.length, 3);
  assert.deepEqual(res.room.game.revealsDone, [1, 1, 1]);
  assert.equal(res.room.series.wins.length, 3);
  b.close();
});
