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

const cfg = loadConfig(new URL('../config.example.yml', import.meta.url).pathname);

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
