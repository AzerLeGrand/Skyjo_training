/**
 * Adapts a player view to what the heuristic bots understand: a classic game, where the
 * lowest total wins and every card is a plain number. Used for the game modes:
 *   - jokers: a joker is seen as a plain card worth its points (rules.jokers.points). The bots
 *     do not know that a joker matches any value: they never plan a line with it, but the
 *     engine still removes the line when it happens.
 *   - goal "highest": every value v is "mirrored" into (min + max) - v, where min and max are
 *     the lowest and highest values of the deck. Keeping low mirrored values then means
 *     keeping high real values, and the deck spans the same range, so the strategy thresholds
 *     keep their meaning. It is an approximation: a removed line does not change the score the
 *     same way in both games, so the mirrored bots do not try to build lines (colMode never).
 * Pure module, shared by Node and the browser.
 */
import { JOKER } from '../shared/board.js';

const derived = new WeakMap(); // real rules -> { rules, map } (rules objects are frozen and reused)

/** Classic-looking rules for a real rules object, and the value mapping. Null if nothing to adapt. */
function adaptation(rules) {
  if (derived.has(rules)) return derived.get(rules);
  const jokers = rules.jokers ? rules.jokers.count : 0;
  const mirror = rules.goal === 'highest';
  let result = null;
  if (jokers > 0 || mirror) {
    const counts = {};
    for (const [k, n] of Object.entries(rules.distribution)) counts[Number(k)] = (counts[Number(k)] || 0) + n;
    if (jokers > 0) counts[rules.jokers.points] = (counts[rules.jokers.points] || 0) + jokers;
    const keys = Object.keys(counts).map(Number);
    const shift = mirror ? Math.min(...keys) + Math.max(...keys) : 0;
    const plain = (v) => (v === JOKER ? rules.jokers.points : v);
    const map = mirror ? (v) => (v === null ? null : shift - plain(v)) : (v) => (v === null ? null : plain(v));
    const distribution = {};
    for (const k of keys.sort((a, b) => a - b)) distribution[mirror ? shift - k : k] = counts[k];
    result = {
      mirror,
      map,
      rules: Object.freeze({
        ...rules,
        distribution: Object.freeze(distribution),
        jokers: Object.freeze({ count: 0, points: rules.jokers ? rules.jokers.points : 0 }),
        goal: 'lowest'
      })
    };
  }
  derived.set(rules, result);
  return result;
}

/**
 * The view as the heuristic bots and the Monte-Carlo candidate pruning should see it.
 * Its discard pile holds only the top card.
 * @returns {{ view: object, mirror: boolean }} the same view object when nothing changes.
 */
export function adaptView(view) {
  const a = adaptation(view.rules);
  if (!a) return { view, mirror: false };
  const m = a.map;
  return {
    mirror: a.mirror,
    view: {
      ...view,
      rules: a.rules,
      boards: view.boards.map(b => b.map(s => ({ v: m(s.v), up: s.up, gone: s.gone }))),
      // Only the top card: the bots never read deeper (and the pile can be long in rollouts)
      discard: view.discard.length ? [m(view.discard[view.discard.length - 1])] : [],
      drawn: view.drawn === null || view.drawn === undefined ? view.drawn : m(view.drawn)
    }
  };
}

/** A plain number as the adapted view would show it (mirrored in "highest" modes). */
export function adaptValue(rules, v) {
  const a = adaptation(rules);
  return a ? a.map(v) : v;
}

/** True when the view's rules need an adaptation (to skip the work in classic games). */
export const needsAdaptation = (rules) => adaptation(rules) !== null;
