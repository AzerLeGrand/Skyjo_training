/**
 * Non-regression: for the same seed, the new engine + heuristic bots must produce
 * exactly the same statistics as legacy/engine.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { loadConfig } from '../src/server/config.js';
import { simulateStrategies } from '../src/ai/simulate.js';

const require = createRequire(import.meta.url);
const legacy = require('../legacy/engine.cjs');
const cfg = loadConfig(new URL('../config.example.yml', import.meta.url).pathname);

// Legacy strategies use its fixed 1/2 denial factor
const toLegacy = (s) => { const { denyMaxCostRatio, ...rest } = s; return rest; };

const chase = { ...cfg.strategies.prudente, colMode: 'chase', chaseBonus: 4, deny: true };
const always = { ...cfg.strategies.recommandee, closeMode: 'always', colMode: 'never' };

const CASES = [
  ['recommandee vs prudente', cfg.strategies.recommandee, cfg.strategies.prudente, 7],
  ['prudente vs recommandee', cfg.strategies.prudente, cfg.strategies.recommandee, 42],
  ['chase+deny vs always/never', chase, always, 2026]
];
const GAMES = 300;

for (const [name, a, b, seed] of CASES) {
  test(`same stats as legacy engine: ${name}`, () => {
    const expected = legacy.simulate(toLegacy(a), toLegacy(b), GAMES, seed).raw;
    const actual = simulateStrategies(cfg.rules, a, b, GAMES, seed).raw;
    assert.deepEqual(actual, expected);
  });
}
