/**
 * Validation of heuristic strategy profiles (the "strategies" section of config.yml).
 * Parameters are the ones of legacy/engine.js, plus denyMaxCostRatio which replaces
 * the hard-coded 1/2 factor of the legacy denial rule.
 */
import { ConfigError } from '../shared/rulesConfig.js';

export const COL_MODES = ['never', 'complete', 'chase'];
export const CLOSE_MODES = ['always', 'safe'];

const NUM_FIELDS = ['discardMax', 'drawKeepMax', 'minSwapGain', 'chaseMin', 'chaseBonus',
  'closeMargin', 'maxSacrifice', 'denyMinGain', 'denyMaxCostRatio'];

/**
 * Validate one strategy profile and return a frozen copy.
 * @param {object} s
 * @param {string} path - used in error messages.
 */
export function validateStrategy(s, path) {
  if (!s || typeof s !== 'object') throw new ConfigError(`Invalid config "${path}": expected an object`);
  for (const f of NUM_FIELDS) {
    if (typeof s[f] !== 'number' || !Number.isFinite(s[f])) {
      throw new ConfigError(`Invalid config "${path}.${f}": expected a number`);
    }
  }
  if (!COL_MODES.includes(s.colMode)) {
    throw new ConfigError(`Invalid config "${path}.colMode": expected one of ${COL_MODES.join(', ')}`);
  }
  if (!CLOSE_MODES.includes(s.closeMode)) {
    throw new ConfigError(`Invalid config "${path}.closeMode": expected one of ${CLOSE_MODES.join(', ')}`);
  }
  if (typeof s.deny !== 'boolean') throw new ConfigError(`Invalid config "${path}.deny": expected a boolean`);
  if (s.countCards !== undefined && typeof s.countCards !== 'boolean') {
    throw new ConfigError(`Invalid config "${path}.countCards": expected a boolean`);
  }
  const out = {};
  for (const f of NUM_FIELDS) out[f] = s[f];
  out.colMode = s.colMode;
  out.closeMode = s.closeMode;
  out.deny = s.deny;
  out.countCards = s.countCards === true; // optional, false by default
  return Object.freeze(out);
}

/** Validate the whole "strategies" map (name -> profile). */
export function validateStrategies(map, path = 'strategies') {
  if (!map || typeof map !== 'object' || Object.keys(map).length === 0) {
    throw new ConfigError(`Invalid config "${path}": expected at least one strategy profile`);
  }
  const out = {};
  for (const [name, s] of Object.entries(map)) out[name] = validateStrategy(s, `${path}.${name}`);
  return Object.freeze(out);
}
