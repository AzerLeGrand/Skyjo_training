/**
 * Validation of the "rules" section of config.yml.
 * The engine holds no default values: every rule comes from the configuration,
 * and an invalid configuration is rejected with an explicit message.
 */

export const FIRST_PLAYER_MODES = ['highestSum', 'previousCloser', 'alternate'];
export const EMPTY_DRAW_PILE_MODES = ['reshuffleKeepTop', 'endRound'];
export const GOALS = ['lowest', 'highest'];
export const ROUNDINGS = ['down', 'up'];

/** Error raised when a configuration value is missing or invalid. */
export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

function req(cond, path, expected) {
  if (!cond) throw new ConfigError(`Invalid config "${path}": expected ${expected}`);
}

const isInt = (v, min) => Number.isInteger(v) && v >= min;
const isBool = (v) => typeof v === 'boolean';

/**
 * Validate a rules object and return a frozen, normalized copy.
 * @param {object} r - the "rules" section of the configuration.
 * @param {string} [path] - prefix used in error messages.
 */
export function validateRules(r, path = 'rules') {
  req(r && typeof r === 'object', path, 'an object');

  req(r.distribution && typeof r.distribution === 'object', `${path}.distribution`, 'a map value -> count');
  const distribution = {};
  let total = 0;
  for (const [key, n] of Object.entries(r.distribution)) {
    req(Number.isInteger(Number(key)), `${path}.distribution.${key}`, 'an integer card value as key');
    req(isInt(n, 0), `${path}.distribution.${key}`, 'a non-negative integer count');
    distribution[key] = n;
    total += n;
  }

  req(isInt(r.columns, 1), `${path}.columns`, 'an integer >= 1');
  req(isInt(r.rows, 1), `${path}.rows`, 'an integer >= 1');
  const slots = r.columns * r.rows;
  req(isInt(r.initialReveals, 0) && r.initialReveals <= slots, `${path}.initialReveals`,
    `an integer between 0 and ${slots}`);
  const j = r.jokers;
  req(j && isInt(j.count, 0) && Number.isInteger(j.points), `${path}.jokers`,
    '{ count: integer >= 0, points: integer }');
  // Two boards plus the first discard card, plus at least one card to draw.
  req(total + j.count >= 2 * slots + 2, `${path}.distribution`,
    `at least ${2 * slots + 2} cards in total (jokers included)`);

  req(isInt(r.endScore, 1), `${path}.endScore`, 'an integer >= 1');
  req(GOALS.includes(r.goal), `${path}.goal`, `one of ${GOALS.join(', ')}`);
  req(FIRST_PLAYER_MODES.includes(r.firstPlayer), `${path}.firstPlayer`, `one of ${FIRST_PLAYER_MODES.join(', ')}`);
  req(EMPTY_DRAW_PILE_MODES.includes(r.emptyDrawPile), `${path}.emptyDrawPile`,
    `one of ${EMPTY_DRAW_PILE_MODES.join(', ')}`);

  const cc = r.columnClear;
  req(cc && isBool(cc.enabled) && isBool(cc.atFinalCount), `${path}.columnClear`,
    '{ enabled: boolean, atFinalCount: boolean }');

  const rc = r.rowClear;
  req(rc && isBool(rc.enabled), `${path}.rowClear`, '{ enabled: boolean }');

  const cp = r.closerPenalty;
  req(cp && isBool(cp.enabled) && typeof cp.factor === 'number' && cp.factor >= 0 && isBool(cp.onlyIfPositive)
    && ROUNDINGS.includes(cp.rounding),
    `${path}.closerPenalty`, `{ enabled: boolean, factor: number >= 0, onlyIfPositive: boolean, rounding: ${ROUNDINGS.join(' | ')} }`);

  const g = r.guards;
  req(g && isInt(g.maxRounds, 1) && isInt(g.maxTurnsPerRound, 1), `${path}.guards`,
    '{ maxRounds: integer >= 1, maxTurnsPerRound: integer >= 1 }');

  return Object.freeze({
    distribution: Object.freeze(distribution),
    columns: r.columns,
    rows: r.rows,
    initialReveals: r.initialReveals,
    endScore: r.endScore,
    goal: r.goal,
    jokers: Object.freeze({ count: j.count, points: j.points }),
    firstPlayer: r.firstPlayer,
    emptyDrawPile: r.emptyDrawPile,
    columnClear: Object.freeze({ enabled: cc.enabled, atFinalCount: cc.atFinalCount }),
    rowClear: Object.freeze({ enabled: rc.enabled }),
    closerPenalty: Object.freeze({ enabled: cp.enabled, factor: cp.factor, onlyIfPositive: cp.onlyIfPositive,
      rounding: cp.rounding }),
    guards: Object.freeze({ maxRounds: g.maxRounds, maxTurnsPerRound: g.maxTurnsPerRound })
  });
}
