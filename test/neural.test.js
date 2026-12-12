/**
 * Neural AI: encoding, network computation, move simulation (checked against the engine),
 * legal play and level configuration.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, readConfigData, validateConfig, ConfigError } from '../src/server/config.js';
import { mergeConfig } from '../src/server/configMerge.js';
import { makeRng } from '../src/shared/rng.js';
import { createGame, applyAction, getView, legalActions, startNextRound } from '../src/shared/rules.js';
import { createHeuristicBot } from '../src/ai/heuristic.js';
import { playBotGame } from '../src/ai/simulate.js';
import { createAiPlayer } from '../src/ai/levels.js';
import {
  fromView, clonePosition, contextFor, HIDDEN, placeCard, discardAndReveal, drawCardOf, endMyTurn, unsupportedReason
} from '../src/ai/neural/position.js';
import { encoderSpec, encodePosition, newInputs } from '../src/ai/neural/encode.js';
import { parseModel, forward, forwardDense, denseInput, randomModel } from '../src/ai/neural/net.js';
import { createNeuralAI } from '../src/ai/neural/neuralAi.js';
import { createSearch } from '../src/ai/neural/search.js';
import { registerModel } from '../src/ai/neural/models.js';

const cfg = loadConfig(null);
const rules = cfg.rules;
const spec = encoderSpec(rules);
const rand = randomModel(spec, [64, 16], makeRng(5));
const model = parseModel(rand.meta, rand.buffer);
const searchOpts = { roundEndSamples: 16, roundEndExact: 2, objective: 'roundDiff', winWeight: 0 };

/** Copy of a game (the rng function is shared). */
function cloneGame(g) {
  const c = structuredClone({ ...g, rng: null, rules: null });
  c.rng = g.rng;
  c.rules = g.rules;
  return c;
}

/** Encoded inputs of a position, as plain arrays. */
function enc(p) {
  const x = encodePosition(p, newInputs(spec));
  return { cats: Array.from(x.cats), dense: Array.from(x.dense) };
}

function assertSameInputs(a, b, msg) {
  assert.deepEqual(a.cats, b.cats, msg);
  a.dense.forEach((v, i) => assert.ok(Math.abs(v - b.dense[i]) < 1e-6, `${msg}: dense ${spec.dense[i]} ${v} vs ${b.dense[i]}`));
}

/** Value index of a real card. */
const idx = (v) => contextFor(rules).index.get(v);

/**
 * Simulate an action on the position of the player to move, with the chance outcome read from
 * the real game (test only), like search.js does for each possible outcome.
 * @returns {object|null} position after the turn, or null if the turn goes on or the round ends.
 */
function simulate(game, p, action) {
  const pos = fromView(getView(game, p));
  const board = game.boards[p];
  switch (action.type) {
    case 'takeDiscard':
      placeCard(pos, action.pos, pos.top, board[action.pos].up ? -1 : idx(board[action.pos].v));
      break;
    case 'swapDrawn':
      placeCard(pos, action.pos, idx(game.drawn), board[action.pos].up ? -1 : idx(board[action.pos].v));
      break;
    case 'discardDrawn':
      discardAndReveal(pos, idx(game.drawn), action.pos, action.pos === null ? -1 : idx(board[action.pos].v));
      break;
    case 'draw':
      if (game.deck.length === 0) return null; // reshuffle: not compared here
      drawCardOf(pos, idx(game.deck[game.deck.length - 1]));
      return { drawn: pos };
    default:
      throw new Error('unexpected action ' + action.type);
  }
  return endMyTurn(pos) ? null : pos;
}

test('encoder spec: sizes for the classic rules', () => {
  assert.equal(spec.features, 2 * 4 + 3);
  // 969 column types: multisets of 3 codes among 17 (hidden, removed, 15 values)
  assert.equal(spec.groups[0].size, 969);
  assert.equal(spec.inputSize, 2 * 969 + 16 + 3 + 2 + spec.dense.length);
  assert.equal(unsupportedReason(rules), null);
  const inverted = cfg.modes.list.find(m => m.rules.goal === 'highest');
  if (inverted) assert.ok(unsupportedReason(inverted.rules));
});

test('encoding: swapping columns or cards of a column changes nothing for the network', () => {
  const rng = makeRng(3);
  const g = createGame(rules, rng);
  const bot = createHeuristicBot(cfg.strategies.recommandee, { rng });
  for (const p of [0, 1]) for (const pos of [0, 4]) applyAction(g, p, { type: 'reveal', pos });
  for (let t = 0; t < 8; t++) applyAction(g, g.current, bot.decide(getView(g, g.current)));
  while (g.step !== 'choose') applyAction(g, g.current, bot.decide(getView(g, g.current)));
  const view = getView(g, 0);
  const input = (v) => Array.from(denseInput(model, encodePosition(fromView(v), newInputs(spec))));
  const perm = (b) => [9, 10, 11, 0, 1, 2, 5, 3, 4, 6, 8, 7].map(i => b[i]); // columns 3,0,1,2, cards moved inside columns
  const v2 = { ...view, boards: view.boards.map(perm) };
  assert.deepEqual(input(view), input(v2));
});

test('network: sparse computation equals the plain dense one', () => {
  const rng = makeRng(11);
  const game = createGame(rules, rng);
  const bots = [0, 1].map(() => createHeuristicBot(cfg.strategies.recommandee, { rng }));
  for (const p of [0, 1]) for (const pos of bots[p].chooseInitialReveals(getView(game, p))) applyAction(game, p, { type: 'reveal', pos });
  for (let t = 0; t < 30 && game.phase === 'turn'; t++) {
    const p = game.current;
    applyAction(game, p, bots[p].decide(getView(game, p)));
    if (game.phase !== 'turn' || game.step !== 'choose') continue;
    const x = encodePosition(fromView(getView(game, 1 - game.current)), newInputs(spec));
    const a = forward(model, x), b = forwardDense(model, denseInput(model, x));
    assert.ok(Math.abs(a.win - b.win) < 1e-5 && Math.abs(a.roundDiff - b.roundDiff) < 1e-3);
    assert.ok(a.win > 0 && a.win < 1);
  }
});

test('model file: wrong size or encoder is refused', () => {
  assert.throws(() => parseModel(rand.meta, rand.buffer.slice(4)), /bytes of weights/);
  assert.throws(() => parseModel({ ...rand.meta, format: 'x' }, rand.buffer), /Not a Skyjo model/);
  const mini = cfg.modes.list.find(m => m.rules.columns !== rules.columns);
  if (mini) assert.throws(() => createSearch(model, { rng: makeRng(1), ...searchOpts }).evaluate(
    (() => { const g = createGame(mini.rules, makeRng(1)); for (const p of [0, 1]) for (const pos of [0, 1]) applyAction(g, p, { type: 'reveal', pos }); return getView(g, g.current); })()
  ), /other rules/);
});

test('move simulation matches the engine (every legal move, many positions)', () => {
  const rng = makeRng(42);
  let compared = 0;
  for (let gi = 0; gi < 6; gi++) {
    const game = createGame(rules, rng);
    const bots = [0, 1].map(() => createHeuristicBot(cfg.strategies.recommandee, { rng }));
    for (;;) {
      for (const p of [0, 1]) for (const pos of bots[p].chooseInitialReveals(getView(game, p))) applyAction(game, p, { type: 'reveal', pos });
      while (game.phase === 'turn') {
        const p = game.current;
        for (const action of legalActions(game, p)) {
          const sim = simulate(game, p, action);
          const real = cloneGame(game);
          applyAction(real, p, action);
          if (sim && sim.drawn) {
            // After a draw: the position of the drawn step, drawn card seen
            const v = getView(real, p);
            const pos = fromView(v);
            assert.deepEqual(Array.from(sim.drawn.unseen), Array.from(pos.unseen), 'unseen after draw');
            assert.equal(sim.drawn.deckSize, pos.deckSize);
            continue;
          }
          if (!sim) continue;
          assert.equal(real.phase, 'turn', 'simulated turn end but the engine ended the round');
          assertSameInputs(enc(sim), enc(fromView(getView(real, p))), `${action.type} ${action.pos}`);
          compared++;
        }
        applyAction(game, p, bots[p].decide(getView(game, p)));
      }
      if (game.phase === 'gameOver') break;
      startNextRound(game);
    }
  }
  assert.ok(compared > 1000, `only ${compared} moves compared`);
});

test('neural AI plays complete legal games, reproducibly', () => {
  const play = (seed) => {
    const rng = makeRng(seed);
    const ai = createNeuralAI({ model, rng, ...searchOpts });
    const opp = createHeuristicBot(cfg.strategies.recommandee, { rng });
    return playBotGame(rules, [ai, opp], rng); // applyAction throws on any illegal move
  };
  const a = play(7), b = play(7);
  assert.deepEqual(a, b);
  assert.ok([0, 1, -1].includes(a.winner));
});

test('round end: every combination and many samples agree', () => {
  const rng = makeRng(99);
  // Win probabilities (tolerance 0.03) and round points (tolerance 0.6 point)
  const pairs = [['win', 0.03], ['roundDiff', 0.6]].map(([objective, tol]) => ({
    tol,
    exact: createSearch(model, { rng, roundEndSamples: 1, roundEndExact: 2, objective }),
    sampled: createSearch(model, { rng, roundEndSamples: 3000, roundEndExact: 0, objective })
  }));
  let checked = 0;
  for (let gi = 0; gi < 40 && checked < 3; gi++) {
    const game = createGame(rules, rng);
    const bots = [0, 1].map(() => createHeuristicBot(cfg.strategies.recommandee, { rng }));
    for (const p of [0, 1]) for (const pos of bots[p].chooseInitialReveals(getView(game, p))) applyAction(game, p, { type: 'reveal', pos });
    while (game.phase === 'turn') {
      const p = game.current;
      const v = getView(game, p);
      const hidden = v.boards[p].filter(s => !s.up && !s.gone).length;
      if (v.closer === 1 - p && v.step === 'drawn' && hidden >= 1 && hidden <= 2) {
        for (const { tol, exact, sampled } of pairs) {
          const a = exact.evaluate(v).candidates, b = sampled.evaluate(v).candidates;
          for (const c of a) {
            const d = b.find(x => x.action.type === c.action.type && x.action.pos === c.action.pos);
            assert.ok(Math.abs(c.value - d.value) < tol, `${c.value} vs ${d.value}`);
          }
        }
        checked++;
        break;
      }
      applyAction(game, p, bots[p].decide(v));
    }
  }
  assert.ok(checked >= 1, 'no final-turn position found');
});

test('incremental first layer gives the same values as the full computation', () => {
  const rng = makeRng(13);
  const inc = createSearch(model, { rng: makeRng(1), ...searchOpts });
  const full = createSearch(model, { rng: makeRng(1), ...searchOpts, incremental: false });
  const game = createGame(rules, rng);
  const bots = [0, 1].map(() => createHeuristicBot(cfg.strategies.recommandee, { rng }));
  for (const p of [0, 1]) for (const pos of bots[p].chooseInitialReveals(getView(game, p))) applyAction(game, p, { type: 'reveal', pos });
  for (let t = 0; t < 20 && game.phase === 'turn'; t++) {
    const p = game.current;
    const v = getView(game, p);
    const a = inc.evaluate(v).candidates, b = full.evaluate(v).candidates;
    a.forEach((c, i) => {
      const d = b.find(x => x.action.type === c.action.type && x.action.pos === c.action.pos);
      assert.ok(Math.abs(c.value - d.value) < 1e-9, `${c.value} vs ${d.value} (${i})`);
    });
    applyAction(game, p, bots[p].decide(v));
  }
});

test('decision does not depend on hidden cards', () => {
  const g1 = createGame(rules, makeRng(21));
  for (const p of [0, 1]) for (const pos of [0, 4]) applyAction(g1, p, { type: 'reveal', pos });
  const g2 = cloneGame(g1);
  for (const p of [0, 1]) {
    const b = g2.boards[p];
    [b[1].v, b[2].v] = [b[2].v, b[1].v];
    [b[5].v, b[11].v] = [b[11].v, b[5].v];
  }
  const p = g1.current;
  const d1 = createNeuralAI({ model, rng: makeRng(1), ...searchOpts }).choose(getView(g1, p));
  const d2 = createNeuralAI({ model, rng: makeRng(1), ...searchOpts }).choose(getView(g2, p));
  assert.deepEqual(d1.candidates, d2.candidates);
});

test('neural level: configuration and model loading', () => {
  const base = readConfigData(null).data;
  const level = { id: 'pito-test', label: 'Pito', menu: false, type: 'neural', model: 'test-random' };
  const withLevel = (lv) => validateConfig(mergeConfig(base, { ai: { levels: [lv] } }));
  assert.throws(() => withLevel({ ...level, model: '../x' }), ConfigError);
  assert.throws(() => withLevel({ ...level, foo: 1 }), ConfigError);
  assert.throws(() => withLevel({ ...level, roundEndSamples: 0 }), ConfigError);
  const c = withLevel(level);
  assert.throws(() => createAiPlayer(c, 'pito-test', makeRng(1)), /not loaded/);
  registerModel('test-random', model);
  const ai = createAiPlayer(c, 'pito-test', makeRng(1));
  const g = createGame(rules, makeRng(2));
  for (const p of [0, 1]) for (const pos of [0, 4]) applyAction(g, p, { type: 'reveal', pos });
  const action = ai.decide(getView(g, g.current));
  assert.ok(legalActions(g, g.current).some(a => a.type === action.type && (a.pos ?? null) === (action.pos ?? null)));
});

test('position copy is independent', () => {
  const g = createGame(rules, makeRng(4));
  for (const p of [0, 1]) for (const pos of [0, 4]) applyAction(g, p, { type: 'reveal', pos });
  const a = fromView(getView(g, 0));
  const b = clonePosition(a);
  b.mine[1] = HIDDEN + 5; b.unseen[0] = 0; b.totals[0] = 9;
  assert.notEqual(a.mine[1], b.mine[1]);
  assert.notEqual(a.totals[0], 9);
});
