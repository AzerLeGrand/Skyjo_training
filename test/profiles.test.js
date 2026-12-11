/**
 * Player customization: validation against the configuration, defaults, saved file,
 * and profiles sent with the online state.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/server/config.js';
import { validateProfile, normalizeProfile, createProfileStore } from '../src/server/profiles.js';
import { createRoomManager } from '../src/server/rooms.js';

const cfg = loadConfig(null);
const P = cfg.profile;

test('a profile must use ids and avatars from the configuration', () => {
  const ok = { color: P.colors[1].id, avatar: P.avatars[0], back: P.cardBacks[2].id };
  assert.deepEqual(validateProfile(ok, P), ok);
  assert.deepEqual(validateProfile({ ...ok, avatar: '' }, P).avatar, '');
  assert.throws(() => validateProfile({ ...ok, color: 'nope' }, P), { field: 'color' });
  assert.throws(() => validateProfile({ ...ok, avatar: '<b>' }, P), { field: 'avatar' });
  assert.throws(() => validateProfile({ ...ok, back: 'nope' }, P), { field: 'back' });
});

test('unknown or missing values fall back to the defaults', () => {
  assert.deepEqual(normalizeProfile(null, P), P.defaults);
  assert.deepEqual(normalizeProfile({ color: 'gone', avatar: 'x', back: P.cardBacks[1].id }, P),
    { ...P.defaults, back: P.cardBacks[1].id });
});

test('profiles are saved per pseudo (case-insensitive) and sent with the online state', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'skyjo-profiles-'));
  try {
    const c = { ...cfg, profile: { ...P, file: join(dir, 'profiles.json') } };
    const store = await createProfileStore(c);
    const mine = { color: P.colors[2].id, avatar: P.avatars[3], back: P.cardBacks[4].id };
    await store.set('Noah', mine);
    const again = await createProfileStore(c); // restart: read back from the file
    assert.deepEqual(again.get('noah'), mine);

    const rooms = createRoomManager(c, { profileOf: (p) => again.get(p) });
    const { room } = rooms.create('Noah', {});
    rooms.join(room.code, 'Lea', {});
    assert.deepEqual(rooms.stateFor(room, 1).profiles, [mine, P.defaults]);
    assert.equal(rooms.withPseudo('NOAH').length, 1);
    rooms.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
