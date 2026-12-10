/**
 * AI levels: validation of the "ai" section of config.yml and creation of AI players.
 * A level is either a heuristic strategy or a Monte-Carlo budget.
 */
import { ConfigError } from '../shared/rulesConfig.js';
import { createHeuristicBot } from './heuristic.js';
import { createMonteCarloAI, validateMonteCarlo } from './montecarlo.js';

export const LEVEL_TYPES = ['heuristic', 'montecarlo'];

function strategyRef(strategies, name, path) {
  if (typeof name !== 'string' || !strategies[name]) {
    throw new ConfigError(`Invalid config "${path}": unknown strategy "${name}" (known: ${Object.keys(strategies).join(', ')})`);
  }
  return name;
}

const posInt = (v) => Number.isInteger(v) && v >= 1;

/**
 * Validate the "ai" section.
 * @param {object} ai - raw section.
 * @param {object} strategies - validated strategies.
 */
export function validateAi(ai, strategies, path = 'ai') {
  if (!ai || typeof ai !== 'object') throw new ConfigError(`Invalid config "${path}": expected an object`);
  if (!(typeof ai.maxThinkMs === 'number' && ai.maxThinkMs > 0)) {
    throw new ConfigError(`Invalid config "${path}.maxThinkMs": expected a number > 0`);
  }
  strategyRef(strategies, ai.opponentModel, `${path}.opponentModel`);
  const mc = validateMonteCarlo(ai.montecarlo, `${path}.montecarlo`, ConfigError);
  strategyRef(strategies, mc.rolloutSelf, `${path}.montecarlo.rolloutSelf`);
  strategyRef(strategies, mc.rolloutOpponent, `${path}.montecarlo.rolloutOpponent`);

  if (!Array.isArray(ai.levels) || ai.levels.length === 0) {
    throw new ConfigError(`Invalid config "${path}.levels": expected a non-empty list`);
  }
  if (!ai.levels.some(l => l && l.menu === true)) {
    throw new ConfigError(`Invalid config "${path}.levels": at least one level must have menu: true`);
  }
  const ids = new Set();
  ai.levels.forEach((lv, i) => {
    const p = `${path}.levels[${i}]`;
    if (!lv || typeof lv.id !== 'string' || !lv.id) throw new ConfigError(`Invalid config "${p}.id": expected a string`);
    if (ids.has(lv.id)) throw new ConfigError(`Invalid config "${p}.id": duplicate "${lv.id}"`);
    ids.add(lv.id);
    if (typeof lv.label !== 'string' || !lv.label) throw new ConfigError(`Invalid config "${p}.label": expected a string`);
    if (typeof lv.menu !== 'boolean') throw new ConfigError(`Invalid config "${p}.menu": expected true or false`);
    if (!LEVEL_TYPES.includes(lv.type)) throw new ConfigError(`Invalid config "${p}.type": expected one of ${LEVEL_TYPES.join(', ')}`);
    if (lv.type === 'heuristic') {
      strategyRef(strategies, lv.strategy, `${p}.strategy`);
    } else {
      if (!posInt(lv.minWorlds)) throw new ConfigError(`Invalid config "${p}.minWorlds": expected an integer >= 1`);
      if (!posInt(lv.maxWorlds) || lv.maxWorlds < lv.minWorlds) {
        throw new ConfigError(`Invalid config "${p}.maxWorlds": expected an integer >= minWorlds`);
      }
      if (!(typeof lv.thinkMs === 'number' && lv.thinkMs > 0 && lv.thinkMs <= ai.maxThinkMs)) {
        throw new ConfigError(`Invalid config "${p}.thinkMs": expected a number in ]0, ai.maxThinkMs]`);
      }
    }
  });

  const mcIds = new Set(ai.levels.filter(l => l.type === 'montecarlo').map(l => l.id));
  if (!ai.advice || !mcIds.has(ai.advice.level)) {
    throw new ConfigError(`Invalid config "${path}.advice.level": expected a montecarlo level`);
  }
  const rv = ai.review;
  if (!rv || !mcIds.has(rv.level)) throw new ConfigError(`Invalid config "${path}.review.level": expected a montecarlo level`);
  if (!posInt(rv.minWorlds) || !posInt(rv.maxWorlds) || rv.maxWorlds < rv.minWorlds) {
    throw new ConfigError(`Invalid config "${path}.review": expected integers 1 <= minWorlds <= maxWorlds`);
  }
  if (!(typeof rv.thinkMs === 'number' && rv.thinkMs > 0 && rv.thinkMs <= ai.maxThinkMs)) {
    throw new ConfigError(`Invalid config "${path}.review.thinkMs": expected a number in ]0, ai.maxThinkMs]`);
  }
  if (!posInt(rv.topMoves)) throw new ConfigError(`Invalid config "${path}.review.topMoves": expected an integer >= 1`);
  if (!(typeof rv.minCost === 'number' && rv.minCost >= 0)) throw new ConfigError(`Invalid config "${path}.review.minCost": expected a number >= 0`);
  if (!(typeof rv.zScore === 'number' && rv.zScore >= 0)) throw new ConfigError(`Invalid config "${path}.review.zScore": expected a number >= 0`);

  const b = ai.benchmark;
  if (!b || typeof b !== 'object') throw new ConfigError(`Invalid config "${path}.benchmark": expected an object`);
  strategyRef(strategies, b.opponent, `${path}.benchmark.opponent`);
  if (!posInt(b.games)) throw new ConfigError(`Invalid config "${path}.benchmark.games": expected an integer >= 1`);
  if (!Number.isFinite(b.seed)) throw new ConfigError(`Invalid config "${path}.benchmark.seed": expected a number`);
  if (!(Number.isInteger(b.workers) && b.workers >= 0)) {
    throw new ConfigError(`Invalid config "${path}.benchmark.workers": expected an integer >= 0 (0 = one per CPU)`);
  }
  if (!(typeof b.targetWinRate === 'number' && b.targetWinRate > 0 && b.targetWinRate < 1)) {
    throw new ConfigError(`Invalid config "${path}.benchmark.targetWinRate": expected a number in ]0, 1[`);
  }
  if (!ids.has(b.targetLevel)) throw new ConfigError(`Invalid config "${path}.benchmark.targetLevel": unknown level`);

  return JSON.parse(JSON.stringify(ai)); // detached plain copy
}

/**
 * Create the AI player of a level.
 * @param {object} cfg - full validated configuration ({ strategies, ai }).
 * @param {string} levelId
 * @param {() => number} rng
 * @param {object} [override] - optional Monte-Carlo budget override (e.g. { thinkMs: Infinity } for benchmarks).
 */
export function createAiPlayer(cfg, levelId, rng, override = {}) {
  const lv = cfg.ai.levels.find(l => l.id === levelId);
  if (!lv) throw new Error('Unknown AI level: ' + levelId);
  if (lv.type === 'heuristic') {
    return createHeuristicBot(cfg.strategies[lv.strategy], { rng, opponentModel: cfg.strategies[cfg.ai.opponentModel] });
  }
  const mc = cfg.ai.montecarlo;
  return createMonteCarloAI({
    rng,
    rolloutSelf: cfg.strategies[mc.rolloutSelf],
    rolloutOpponent: cfg.strategies[mc.rolloutOpponent],
    objective: mc.objective,
    gameAwareWeight: mc.gameAwareWeight,
    switchZ: mc.switchZ,
    minWorlds: override.minWorlds ?? lv.minWorlds,
    maxWorlds: override.maxWorlds ?? lv.maxWorlds,
    thinkMs: override.thinkMs ?? lv.thinkMs
  });
}
