/**
 * Achievements: defined in the "achievements" section of the configuration, computed by the
 * server from the game records it already keeps for the statistics (see stats.js).
 *
 * An achievement looks at either every finished round (on: round) or every finished game
 * (on: game) of a player, in chronological order:
 *   - the scope filters (mode, levels) choose which games are looked at;
 *   - the conditions (columnsMin, scoreMax, result, marginMin...) say whether a round or a
 *     game counts;
 *   - count says how many counting rounds/games are needed, consecutive if streak is true
 *     (a game of the scope that does not count resets the streak), against the same
 *     opponent if perOpponent is true.
 * The unlock date is the date of the game in which the target was reached.
 */
import { ConfigError } from '../shared/rulesConfig.js';

const MODES = ['any', 'solo', 'online'];
const RESULTS = ['win', 'loss', 'draw'];
const SIDES = ['me', 'opp'];
const DOUBLED = ['me', 'opp', 'none'];
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const posInt = (v) => Number.isInteger(v) && v >= 1;
// Conditions allowed for each kind of achievement: [value check, expected value in the error message]
const ROUND_CONDITIONS = {
  columnsMin: [posInt, 'an integer >= 1'],
  scoreMax: [isNum, 'a number'],
  closer: [(v) => SIDES.includes(v), 'me or opp'],
  doubled: [(v) => DOUBLED.includes(v), 'me, opp or none']
};
const GAME_CONDITIONS = {
  result: [(v) => RESULTS.includes(v), 'win, loss or draw'],
  totalMax: [isNum, 'a number'],
  marginMin: [isNum, 'a number'],
  roundsMax: [posInt, 'an integer >= 1'],
  deficitMin: [isNum, 'a number'],
  avgMoveCostMax: [(v) => isNum(v) && v >= 0, 'a number >= 0']
};
const COMMON_KEYS = ['id', 'enabled', 'label', 'description', 'on', 'mode', 'levels', 'count', 'streak', 'perOpponent'];

function req(cond, path, expected) {
  if (!cond) throw new ConfigError(`Invalid config "${path}": expected ${expected}`);
}

/**
 * Validate the "achievements" section.
 * @param {object} a - raw section.
 * @param {object[]} levels - validated AI levels (ids allowed in "levels").
 */
export function validateAchievements(a, levels, path = 'achievements') {
  req(a && typeof a === 'object', path, 'an object');
  req(typeof a.enabled === 'boolean', `${path}.enabled`, 'true or false');
  req(posInt(a.toastMs), `${path}.toastMs`, 'an integer >= 1 (milliseconds)');
  req(posInt(a.toastMax), `${path}.toastMax`, 'an integer >= 1');
  req(Number.isInteger(a.toastDelayMs) && a.toastDelayMs >= 0, `${path}.toastDelayMs`, 'an integer >= 0 (milliseconds)');
  req(Array.isArray(a.list), `${path}.list`, 'a list');
  const levelIds = levels.map(l => l.id);
  const seen = new Set();
  const list = a.list.map((x, i) => {
    const p = `${path}.list[${x && x.id ? x.id : i}]`;
    req(x && typeof x === 'object', p, 'an object');
    req(typeof x.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(x.id) && !seen.has(x.id), `${p}.id`, 'a unique id (letters, digits, _ or -)');
    seen.add(x.id);
    req(typeof x.label === 'string' && x.label.length > 0, `${p}.label`, 'a non-empty text');
    req(typeof x.description === 'string' && x.description.length > 0, `${p}.description`, 'a non-empty text');
    req(['round', 'game'].includes(x.on), `${p}.on`, 'round or game');
    const conditions = x.on === 'round' ? ROUND_CONDITIONS : GAME_CONDITIONS;
    for (const k of Object.keys(x)) {
      req(COMMON_KEYS.includes(k) || k in conditions, `${p}.${k}`,
        `a known key (${x.on} conditions: ${Object.keys(conditions).join(', ')})`);
    }
    req(x.enabled === undefined || typeof x.enabled === 'boolean', `${p}.enabled`, 'true or false');
    const out = {
      enabled: x.enabled ?? true,
      id: x.id, label: x.label, description: x.description,
      on: x.on, mode: x.mode ?? 'any', levels: x.levels ?? [],
      count: x.count ?? 1, streak: x.streak ?? false, perOpponent: x.perOpponent ?? false, cond: {}
    };
    req(MODES.includes(out.mode), `${p}.mode`, MODES.join(', '));
    req(Array.isArray(out.levels) && out.levels.every(l => levelIds.includes(l)), `${p}.levels`,
      `a list of AI level ids (${levelIds.join(', ')})`);
    req(out.levels.length === 0 || out.mode === 'solo', `${p}.levels`, 'used with mode: solo only');
    req(posInt(out.count), `${p}.count`, 'an integer >= 1');
    req(typeof out.streak === 'boolean', `${p}.streak`, 'true or false');
    req(!out.streak || x.on === 'game', `${p}.streak`, 'used with on: game only');
    req(typeof out.perOpponent === 'boolean', `${p}.perOpponent`, 'true or false');
    req(!out.perOpponent || out.mode === 'online', `${p}.perOpponent`, 'used with mode: online only');
    for (const [k, [check, expected]] of Object.entries(conditions)) {
      if (x[k] === undefined) continue;
      req(check(x[k]), `${p}.${k}`, expected);
      out.cond[k] = x[k];
    }
    req(!('avgMoveCostMax' in out.cond) || out.mode === 'solo', `${p}.avgMoveCostMax`, 'used with mode: solo only (review)');
    return out;
  }).filter(d => d.enabled);
  return { enabled: a.enabled, toastMs: a.toastMs, toastDelayMs: a.toastDelayMs, toastMax: a.toastMax, list };
}

/** True when a game is in the scope of an achievement. */
function inScope(def, g) {
  if (def.mode !== 'any' && g.mode !== def.mode) return false;
  if (def.levels.length && !def.levels.includes(g.level)) return false;
  return true;
}

/** True when a round counts. */
function roundMatches(c, r) {
  if (c.columnsMin !== undefined && !(r.columns >= c.columnsMin)) return false;
  if (c.scoreMax !== undefined && !(r.me <= c.scoreMax)) return false;
  if (c.closer !== undefined && r.closer !== c.closer) return false;
  if (c.doubled !== undefined) {
    const d = r.doubledMe ? 'me' : r.doubledOpp ? 'opp' : 'none'; // doubledOpp is absent from old records
    if (d !== c.doubled) return false;
  }
  return true;
}

/** Largest deficit at the end of a round (lowest total leads, so deficit = my total - opponent total). */
function maxDeficit(rounds) {
  let me = 0, opp = 0, worst = -Infinity;
  for (const r of rounds) { me += r.me; opp += r.opp; worst = Math.max(worst, me - opp); }
  return worst;
}

/** True when a game counts. */
function gameMatches(c, g) {
  if (c.result !== undefined && g.result !== c.result) return false;
  if (c.totalMax !== undefined && !(g.totals[0] <= c.totalMax)) return false;
  if (c.marginMin !== undefined && !(g.totals[1] - g.totals[0] >= c.marginMin)) return false;
  if (c.roundsMax !== undefined && !(g.rounds.length <= c.roundsMax)) return false;
  if (c.deficitMin !== undefined && !(maxDeficit(g.rounds) >= c.deficitMin)) return false;
  if (c.avgMoveCostMax !== undefined) {
    if (!g.review || !g.review.moves || !(g.review.cost / g.review.moves <= c.avgMoveCostMax)) return false;
  }
  return true;
}

/**
 * Evaluate every achievement over a player's games (oldest first).
 * @param {object[]} defs - validated achievements list.
 * @param {object[]} games - stored game records ({ at, mode, level, opponent, result, totals, rounds, review }).
 * @returns {Map<string, { at: string|null, done: number }>} at = date of the unlocking game (null if
 *          locked); done = current progress towards count.
 */
export function evaluate(defs, games) {
  const out = new Map();
  for (const def of defs) {
    let total = 0;
    const perOpp = new Map();
    let at = null;
    for (const g of games) {
      if (!inScope(def, g)) continue;
      if (def.perOpponent && !g.opponent) continue; // games with more than 2 players have no single opponent
      let n = 0;
      if (def.on === 'round') n = g.rounds.filter(r => roundMatches(def.cond, r)).length;
      else n = gameMatches(def.cond, g) ? 1 : 0;
      if (def.perOpponent) {
        const k = String(g.opponent || '').toLocaleLowerCase('fr');
        perOpp.set(k, (perOpp.get(k) || 0) + n);
        total = Math.max(total, perOpp.get(k));
      } else if (def.streak) {
        total = n ? total + 1 : 0;
      } else {
        total += n;
      }
      if (total >= def.count) { at = g.at || new Date().toISOString(); break; } // unlocked for good
    }
    out.set(def.id, { at, done: Math.min(total, def.count) });
  }
  return out;
}

/**
 * Merge a fresh evaluation into the unlocks saved for a player. An achievement stays
 * unlocked even if the games that earned it were dropped (statsMaxGamesPerPlayer).
 * @param {object} saved - { id: ISO date } (modified in place).
 * @returns {string[]} ids unlocked by this call.
 */
export function mergeUnlocks(saved, evaluation) {
  const added = [];
  for (const [id, r] of evaluation) {
    if (r.at !== null && !(id in saved)) {
      saved[id] = r.at;
      added.push(id);
    }
  }
  return added;
}

/** List sent to the browser: every achievement in the configuration order. */
export function publicList(defs, saved, evaluation) {
  return defs.map((d) => {
    const at = saved[d.id] || null;
    const r = evaluation.get(d.id);
    return {
      id: d.id,
      label: d.label,
      description: d.description,
      unlockedAt: at,
      progress: d.count > 1 && !at ? { done: r ? r.done : 0, target: d.count } : null
    };
  });
}
