/**
 * Training settings: training/config.default.yml (versioned) merged with training/config.yml
 * (personal, optional; path from the SKYJO_TRAINING_CONFIG environment variable), then validated.
 * Same merge rules as the application's configuration (src/server/configMerge.js).
 */
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { readYaml, ConfigError } from '../../src/server/config.js';
import { mergeConfig } from '../../src/server/configMerge.js';

export const TRAINING_DEFAULTS = fileURLToPath(new URL('../config.default.yml', import.meta.url));
export const TRAINING_PERSONAL = fileURLToPath(new URL('../config.yml', import.meta.url));

const posInt = (v) => Number.isInteger(v) && v >= 1;
const bad = (path, expected) => new ConfigError(`Invalid training setting "${path}": expected ${expected}`);

/** Read, merge and validate the training settings. */
export function loadTrainingSettings(file = process.env.SKYJO_TRAINING_CONFIG ? resolve(process.env.SKYJO_TRAINING_CONFIG) : TRAINING_PERSONAL) {
  const s = mergeConfig(readYaml(TRAINING_DEFAULTS), readYaml(file, true));
  const n = s.network;
  if (!n || !Array.isArray(n.hidden) || n.hidden.length === 0 || !n.hidden.every(posInt)) throw bad('network.hidden', 'a list of integers >= 1');
  const sp = s.selfplay;
  if (!sp || typeof sp !== 'object') throw bad('selfplay', 'a mapping');
  if (typeof sp.mode !== 'string') throw bad('selfplay.mode', 'a game mode id');
  if (!(Number.isInteger(sp.workers) && sp.workers >= 0)) throw bad('selfplay.workers', 'an integer >= 0');
  if (!posInt(sp.games)) throw bad('selfplay.games', 'an integer >= 1');
  if (!Number.isFinite(sp.seed)) throw bad('selfplay.seed', 'a number');
  const e = sp.explore;
  if (!e || !(typeof e.epsilon === 'number' && e.epsilon >= 0 && e.epsilon <= 1)) throw bad('selfplay.explore.epsilon', 'a number in [0, 1]');
  if (!posInt(e.topK)) throw bad('selfplay.explore.topK', 'an integer >= 1');
  const se = sp.search;
  if (!se || !posInt(se.roundEndSamples)) throw bad('selfplay.search.roundEndSamples', 'an integer >= 1');
  if (!(Number.isInteger(se.roundEndExact) && se.roundEndExact >= 0)) throw bad('selfplay.search.roundEndExact', 'an integer >= 0');
  if (!sp.warmup || typeof sp.warmup.strategy !== 'string') throw bad('selfplay.warmup.strategy', 'a strategy name of config.yml');
  return s;
}
