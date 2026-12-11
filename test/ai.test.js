/**
 * Monte-Carlo AI: legal play, and decisions independent of the hidden cards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/server/config.js';
import { makeRng } from '../src/shared/rng.js';
import { createGame, applyAction, getView } from '../src/shared/rules.js';
import { createAiPlayer } from '../src/ai/levels.js';
import { createHeuristicBot } from '../src/ai/heuristic.js';
import { unseenPool } from '../src/ai/montecarlo.js';
import { playBotGame } from '../src/ai/simulate.js';

const cfg = loadConfig(null);
const mcLevel = cfg.ai.levels.find(l => l.type === 'montecarlo').id;
const budget = { minWorlds: 5, maxWorlds: 5, thinkMs: Infinity };

test('Monte-Carlo AI plays complete legal games', () => {
  const rng = makeRng(8);
  const ai = createAiPlayer(cfg, mcLevel, rng, budget);
  const opp = createHeuristicBot(cfg.strategies.recommandee, { rng });
  for (let g = 0; g < 2; g++) {
    const r = playBotGame(cfg.rules, g ? [ai, opp] : [opp, ai], rng); // applyAction throws on any illegal move
    assert.ok([0, 1, -1].includes(r.winner));
  }
});

test('decision does not depend on hidden cards', () => {
  // Two games with the same visible situation but different hidden cards.
  const g1 = createGame(cfg.rules, makeRng(21));
  for (const p of [0, 1]) for (const pos of [0, 4]) applyAction(g1, p, { type: 'reveal', pos });
  const g2 = structuredClone({ ...g1, rng: null });
  g2.rules = g1.rules;
  // Swap two hidden cards of player 1 and two of player 0 in g2
  for (const p of [0, 1]) {
    const b = g2.boards[p];
    [b[1].v, b[2].v] = [b[2].v, b[1].v];
    [b[5].v, b[11].v] = [b[11].v, b[5].v];
  }
  const p = g1.current;
  assert.deepEqual(getView(g1, p), getView(g2, p));
  const d1 = createAiPlayer(cfg, mcLevel, makeRng(99), budget).decide(getView(g1, p));
  const d2 = createAiPlayer(cfg, mcLevel, makeRng(99), budget).decide(getView(g2, p));
  assert.deepEqual(d1, d2);
});

test('unseen pool size matches the unknown slots', () => {
  const g = createGame(cfg.rules, makeRng(4));
  const pool = unseenPool(getView(g, 0));
  assert.equal(pool.length, 24 + g.deck.length); // 2 x 12 hidden cards + draw pile
});

test('card counting: unseen mean is the mean of the unseen pool', async () => {
  const { unseenMean } = await import('../src/ai/heuristic.js');
  const g = createGame(cfg.rules, makeRng(6));
  for (const p of [0, 1]) for (const pos of [0, 4]) applyAction(g, p, { type: 'reveal', pos });
  const view = getView(g, g.current);
  const pool = unseenPool(view);
  const mean = pool.reduce((s, v) => s + v, 0) / pool.length;
  assert.ok(Math.abs(unseenMean(view) - mean) < 1e-9);
});

test('every level of the menu plays a legal move', () => {
  const g = createGame(cfg.rules, makeRng(12));
  for (const p of [0, 1]) for (const pos of [0, 4]) applyAction(g, p, { type: 'reveal', pos });
  for (const lv of cfg.ai.levels.filter(l => l.menu)) {
    const ai = createAiPlayer(cfg, lv.id, makeRng(3), budget);
    const game = structuredClone({ ...g, rng: null });
    game.rules = g.rules;
    game.rng = makeRng(1);
    applyAction(game, game.current, ai.decide(getView(game, game.current))); // throws if illegal
  }
});
