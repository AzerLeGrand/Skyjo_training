/**
 * Headless bot-vs-bot games, used by the strategy simulations, the strength benchmark
 * and the non-regression test against legacy/engine.js.
 * Pure module: works in Node and in the browser.
 */
import { createGame, applyAction, getView, startNextRound } from '../shared/rules.js';
import { makeRng } from '../shared/rng.js';
import { createHeuristicBot } from './heuristic.js';

/** Empty statistics accumulator (same fields as legacy/engine.js "raw" stats). */
export function emptyStats() {
  return {
    games: 0, wins: [0, 0], draws: 0, rounds: 0,
    roundScore: [0, 0], closes: [0, 0], doubled: [0, 0], columns: [0, 0], denials: [0, 0],
    reshuffles: 0, turns: 0, guardHits: 0
  };
}

function addRound(stats, h) {
  stats.rounds++;
  for (let p = 0; p < 2; p++) {
    stats.roundScore[p] += h.scores[p];
    stats.columns[p] += h.columns[p];
  }
  if (h.closer !== null) stats.closes[h.closer]++;
  if (h.doubled !== null) stats.doubled[h.doubled]++;
  stats.reshuffles += h.reshuffles;
  // legacy/engine.js counted one extra turn when its turn guard stopped a round
  stats.turns += h.turns + (h.guardHit ? 1 : 0);
  if (h.guardHit) stats.guardHits++;
}

/**
 * Play one full game between two bots.
 * @param {object} rules - validated rules.
 * @param {object[]} bots - two bots exposing chooseInitialReveals(view) and decide(view).
 * @param {() => number} rng - game PRNG.
 * @param {object} [stats] - optional accumulator from emptyStats().
 * @returns {{ winner: number, totals: number[], rounds: number }}
 */
export function playBotGame(rules, bots, rng, stats) {
  const game = createGame(rules, rng);
  for (;;) {
    if (game.phase === 'setup') {
      for (let p = 0; p < 2; p++) {
        for (const pos of bots[p].chooseInitialReveals(getView(game, p))) applyAction(game, p, { type: 'reveal', pos });
      }
    }
    while (game.phase === 'turn') {
      const p = game.current;
      applyAction(game, p, bots[p].decide(getView(game, p)));
    }
    if (stats) addRound(stats, game.history[game.history.length - 1]);
    if (game.phase === 'gameOver') break;
    startNextRound(game);
  }
  if (stats) {
    stats.games++;
    if (game.winner === -1) stats.draws++; else stats.wins[game.winner]++;
  }
  return { winner: game.winner, totals: game.totals.slice(), rounds: game.round };
}

/** Summary rates computed from raw stats (same shape as legacy/engine.js). */
export function summarize(s) {
  const n = s.games || 1, R = s.rounds || 1;
  return {
    games: n,
    winRate: [s.wins[0] / n, s.wins[1] / n],
    drawRate: s.draws / n,
    avgRounds: s.rounds / n,
    avgRoundScore: [s.roundScore[0] / R, s.roundScore[1] / R],
    closeRate: [s.closes[0] / R, s.closes[1] / R],
    doubledRate: [s.doubled[0] / R, s.doubled[1] / R],
    columnsPerRound: [s.columns[0] / R, s.columns[1] / R],
    denialsPerRound: [s.denials[0] / R, s.denials[1] / R],
    turnsPerRound: s.turns / R,
    guardHits: s.guardHits,
    raw: s
  };
}

/**
 * Simulate `games` games between two heuristic strategies, A as player 0 and B as player 1.
 * Each bot's denial rule assumes the opponent's real strategy, as in legacy/engine.js.
 * @param {object} rules - validated rules.
 * @param {object} stratA - validated strategy.
 * @param {object} stratB - validated strategy.
 * @param {number} games
 * @param {number} seed
 * @param {(played: number) => void} [onProgress] - called after each game.
 */
export function simulateStrategies(rules, stratA, stratB, games, seed, onProgress) {
  if (!Number.isInteger(games) || games < 1) throw new RangeError('games must be a positive integer');
  const rng = makeRng(seed);
  const bots = [
    createHeuristicBot(stratA, { rng, opponentModel: stratB }),
    createHeuristicBot(stratB, { rng, opponentModel: stratA })
  ];
  const stats = emptyStats();
  for (let i = 0; i < games; i++) {
    playBotGame(rules, bots, rng, stats);
    if (onProgress) onProgress(i + 1);
  }
  stats.denials = [bots[0].stats.denials, bots[1].stats.denials];
  return summarize(stats);
}
