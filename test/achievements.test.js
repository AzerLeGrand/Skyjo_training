/**
 * Achievements: evaluation over game records, configuration checks, unlocks kept by the stats store.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, readConfigData, validateConfig, ConfigError } from '../src/server/config.js';
import { mergeConfig } from '../src/server/configMerge.js';
import { evaluate } from '../src/server/achievements.js';
import { createStatsStore } from '../src/server/stats.js';

const cfg = loadConfig(null);
const defs = cfg.achievements.list;
const byId = (ev, id) => ev.get(id);

const round = (o = {}) => ({ me: 10, opp: 10, closer: null, doubledMe: false, doubledOpp: false, columns: 0, ...o });
const game = (o = {}) => ({ at: '2026-12-11T10:00:00.000Z', mode: 'solo', level: 'moyen', result: 'loss', totals: [100, 80], rounds: [round()], review: null, ...o });

test('round and game conditions', () => {
  const ev = evaluate(defs, [
    game({ rounds: [round({ columns: 3, me: -12 }), round({ closer: 'opp', doubledOpp: true })] }),
    game({ result: 'win', totals: [40, 101], rounds: [round({ me: 0, opp: 40 }), round({ me: 40, opp: 30 }), round({ me: 0, opp: 31 })] })
  ]);
  for (const id of ['clear2', 'clear3', 'belowZero', 'iceberg', 'trap', 'firstWin', 'crushing', 'express', 'beatMoyen']) {
    assert.ok(byId(ev, id).at, id + ' unlocked');
  }
  for (const id of ['clear4', 'coldShower', 'comeback', 'frozenWin', 'beatExpert', 'streak3']) {
    assert.equal(byId(ev, id).at, null, id + ' locked');
  }
});

test('count, streak and per-opponent progress', () => {
  const win = game({ result: 'win', totals: [90, 100] });
  const ev1 = evaluate(defs, [win, win, game(), win, win]);
  assert.equal(byId(ev1, 'streak3').at, null, 'a loss resets the streak');
  assert.equal(byId(ev1, 'streak3').done, 2);
  assert.ok(evaluate(defs, [win, win, game({ level: 'facile' }), win]).get('streak3').at, 'other levels are out of scope');

  const online = (opponent) => game({ mode: 'online', level: undefined, opponent, result: 'win', totals: [80, 100] });
  const nine = Array.from({ length: 9 }, () => online('Léa'));
  assert.equal(evaluate(defs, [...nine, online('Tom')]).get('rivalry').done, 9);
  assert.ok(evaluate(defs, [...nine, online('léa')]).get('rivalry').at, 'opponent name is case-insensitive');
});

test('comeback: behind by 30 at the end of a round, then win', () => {
  const g = game({ result: 'win', totals: [95, 100], rounds: [round({ me: 40, opp: 5 }), round({ me: 55, opp: 95 })] });
  assert.ok(evaluate(defs, [g]).get('comeback').at);
});

test('invalid achievement settings are refused', () => {
  const base = readConfigData(null).data;
  const bad = (item) => () => validateConfig(mergeConfig(base, { achievements: { list: [item] } }));
  assert.throws(bad({ id: 'clear2', columnsMin: 0 }), ConfigError);
  assert.throws(bad({ id: 'clear2', result: 'win' }), ConfigError, 'game condition on a round achievement');
  assert.throws(bad({ id: 'beatExpert', levels: ['nope'] }), ConfigError);
  const off = validateConfig(mergeConfig(base, { achievements: { list: [{ id: 'clear4', enabled: false }] } }));
  assert.ok(!off.achievements.list.some(d => d.id === 'clear4'));
});

test('stats store: old games unlock silently, a new game announces once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'skyjo-ach-'));
  const file = join(dir, 'stats.json');
  try {
    const old = { ...game({ result: 'win', totals: [90, 100] }), at: '2026-12-01T10:00:00.000Z' };
    await writeFile(file, JSON.stringify({ version: 1, players: { noah: { name: 'Noah', games: [old] } } }));
    const c = { ...cfg, server: { ...cfg.server, statsFile: file } };
    const stats = await createStatsStore(c);
    const first = stats.achievements('Noah').find(a => a.id === 'firstWin');
    assert.equal(first.unlockedAt, old.at, 'dated by the game that earned it');
    assert.deepEqual(stats.takeNew('Noah'), [], 'not announced');

    await stats.add('Noah', { ...game({ rounds: [round({ columns: 2 })] }) });
    assert.deepEqual(stats.takeNew('Noah').map(a => a.id), ['clear2']);
    assert.deepEqual(stats.takeNew('Noah'), [], 'announced only once');
    await stats.flush();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
