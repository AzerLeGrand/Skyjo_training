/**
 * AI levels: validation of the "ai" section of config.yml and creation of AI players.
 * A level is a heuristic strategy, a Monte-Carlo budget or a neural network model.
 */
import { ConfigError } from '../shared/rulesConfig.js';
import { createHeuristicBot } from './heuristic.js';
import { createMonteCarloAI, validateMonteCarlo } from './montecarlo.js';
import { createNeuralAI } from './neural/neuralAi.js';
import { OBJECTIVES } from './neural/search.js';
import { getModel, MODEL_ID } from './neural/models.js';

export const LEVEL_TYPES = ['heuristic', 'montecarlo', 'neural'];

function strategyRef(strategies, name, path) {
  if (typeof name !== 'string' || !strategies[name]) {
    throw new ConfigError(`Invalid config "${path}": unknown strategy "${name}" (known: ${Object.keys(strategies).join(', ')})`);
  }
  return name;
}

const posInt = (v) => Number.isInteger(v) && v >= 1;

/** Settings of a montecarlo level, and the "ai.montecarlo" settings a level can override. */
const LEVEL_KEYS = new Set(['id', 'label', 'menu', 'type', 'minWorlds', 'maxWorlds', 'thinkMs']);
const MC_KEYS = ['rolloutSelf', 'rolloutOpponent', 'objective', 'gameAwareWeight', 'switchZ', 'switchMargin',
  'pruneZ', 'pruneBatch', 'pruneTolerance'];

/** Settings of a neural level, and the "ai.neural" settings a level can override. */
const NEURAL_LEVEL_KEYS = new Set(['id', 'label', 'menu', 'type', 'model']);
const NEURAL_KEYS = ['objective', 'winWeight', 'roundEndSamples', 'roundEndExact'];

/** Validate neural search settings (shared section or merged level settings). */
function validateNeural(n, path) {
  if (!n || typeof n !== 'object') throw new ConfigError(`Invalid config "${path}": expected an object`);
  if (!OBJECTIVES.includes(n.objective)) throw new ConfigError(`Invalid config "${path}.objective": expected one of ${OBJECTIVES.join(', ')}`);
  if (!(typeof n.winWeight === 'number' && n.winWeight >= 0)) throw new ConfigError(`Invalid config "${path}.winWeight": expected a number >= 0`);
  if (!posInt(n.roundEndSamples)) throw new ConfigError(`Invalid config "${path}.roundEndSamples": expected an integer >= 1`);
  if (!(Number.isInteger(n.roundEndExact) && n.roundEndExact >= 0)) {
    throw new ConfigError(`Invalid config "${path}.roundEndExact": expected an integer >= 0`);
  }
}

/** Neural settings of a level: the level's own values over "ai.neural". */
function neuralSettings(n, lv) {
  const out = {};
  for (const k of NEURAL_KEYS) out[k] = lv[k] !== undefined ? lv[k] : n[k];
  return out;
}

/** Monte-Carlo settings of a level: the level's own values over "ai.montecarlo". */
function mcSettings(mc, lv) {
  const out = {};
  for (const k of MC_KEYS) out[k] = lv[k] !== undefined ? lv[k] : mc[k];
  return out;
}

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
  validateNeural(ai.neural, `${path}.neural`);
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
    } else if (lv.type === 'neural') {
      // The model file itself is read when the AI starts (models/<model>.json and .bin)
      if (typeof lv.model !== 'string' || !MODEL_ID.test(lv.model)) {
        throw new ConfigError(`Invalid config "${p}.model": expected a model file name without extension (letters, digits, . _ -)`);
      }
      for (const k of Object.keys(lv)) {
        if (!NEURAL_LEVEL_KEYS.has(k) && !NEURAL_KEYS.includes(k)) throw new ConfigError(`Invalid config "${p}.${k}": unknown setting`);
      }
      validateNeural(neuralSettings(ai.neural, lv), p);
    } else {
      if (!posInt(lv.minWorlds)) throw new ConfigError(`Invalid config "${p}.minWorlds": expected an integer >= 1`);
      if (!posInt(lv.maxWorlds) || lv.maxWorlds < lv.minWorlds) {
        throw new ConfigError(`Invalid config "${p}.maxWorlds": expected an integer >= minWorlds`);
      }
      if (!(typeof lv.thinkMs === 'number' && lv.thinkMs > 0 && lv.thinkMs <= ai.maxThinkMs)) {
        throw new ConfigError(`Invalid config "${p}.thinkMs": expected a number in ]0, ai.maxThinkMs]`);
      }
      // Optional per-level Monte-Carlo settings, over the shared "ai.montecarlo" ones
      for (const k of Object.keys(lv)) {
        if (!LEVEL_KEYS.has(k) && !MC_KEYS.includes(k)) throw new ConfigError(`Invalid config "${p}.${k}": unknown setting`);
      }
      const merged = mcSettings(mc, lv);
      validateMonteCarlo(merged, p, ConfigError);
      strategyRef(strategies, merged.rolloutSelf, `${p}.rolloutSelf`);
      strategyRef(strategies, merged.rolloutOpponent, `${p}.rolloutOpponent`);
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
  validateReviewDisplay(rv, `${path}.review`, ConfigError);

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
  if (lv.type === 'neural') {
    const model = getModel(lv.model);
    if (!model) throw new Error(`Model "${lv.model}" of level ${levelId} is not loaded`);
    return createNeuralAI({ model, rng, ...neuralSettings(cfg.ai.neural, lv) });
  }
  const mc = mcSettings(cfg.ai.montecarlo, lv);
  return createMonteCarloAI({
    rng,
    rolloutSelf: cfg.strategies[mc.rolloutSelf],
    rolloutOpponent: cfg.strategies[mc.rolloutOpponent],
    objective: mc.objective,
    gameAwareWeight: mc.gameAwareWeight,
    switchZ: mc.switchZ,
    switchMargin: mc.switchMargin,
    pruneZ: mc.pruneZ,
    pruneBatch: mc.pruneBatch,
    pruneTolerance: mc.pruneTolerance,
    minWorlds: override.minWorlds ?? lv.minWorlds,
    maxWorlds: override.maxWorlds ?? lv.maxWorlds,
    thinkMs: override.thinkMs ?? lv.thinkMs
  });
}

const COLOR = /^#[0-9a-fA-F]{3,8}$/;
const text = (x) => typeof x === 'string' && x.trim() !== '';

/** Severities, reasons, recurring and display settings of the end-of-round review. */
function validateReviewDisplay(rv, path, ConfigError) {
  const sv = rv.severities;
  if (!Array.isArray(sv) || sv.length === 0) throw new ConfigError(`Invalid config "${path}.severities": expected a non-empty list`);
  const ids = new Set();
  sv.forEach((s, i) => {
    const p = `${path}.severities[${i}]`;
    if (!s || typeof s !== 'object') throw new ConfigError(`Invalid config "${p}": expected an object`);
    if (!text(s.id) || ids.has(s.id)) throw new ConfigError(`Invalid config "${p}.id": expected a unique non-empty string`);
    ids.add(s.id);
    if (!text(s.label) || !text(s.plural)) throw new ConfigError(`Invalid config "${p}": label and plural must be non-empty strings`);
    if (!(typeof s.minCost === 'number' && s.minCost >= 0)) throw new ConfigError(`Invalid config "${p}.minCost": expected a number >= 0`);
    if (i > 0 && !(s.minCost < sv[i - 1].minCost)) throw new ConfigError(`Invalid config "${p}.minCost": expected strictly decreasing values, worst severity first`);
    if (typeof s.color !== 'string' || !COLOR.test(s.color)) throw new ConfigError(`Invalid config "${p}.color": expected a colour like "#e0442e"`);
  });
  if (!rv.reasons || typeof rv.reasons.highCardMin !== 'number') throw new ConfigError(`Invalid config "${path}.reasons.highCardMin": expected a number`);
  if (!rv.recurring || !posInt(rv.recurring.minCount)) throw new ConfigError(`Invalid config "${path}.recurring.minCount": expected an integer >= 1`);
  const d = rv.display;
  if (!d || typeof d.collapsed !== 'boolean') throw new ConfigError(`Invalid config "${path}.display.collapsed": expected true or false`);
  if (!(typeof d.roundFrom === 'number' && d.roundFrom >= 0)) throw new ConfigError(`Invalid config "${path}.display.roundFrom": expected a number >= 0`);
  if (typeof d.okColor !== 'string' || !COLOR.test(d.okColor)) throw new ConfigError(`Invalid config "${path}.display.okColor": expected a colour like "#3aa65a"`);
}
