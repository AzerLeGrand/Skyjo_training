/**
 * Deck construction and deck statistics.
 */
import { JOKER, points } from './board.js';

/** Number of joker cards of a rules' deck (0 when the mode has none). */
export const jokerCount = (rules) => (rules.jokers ? rules.jokers.count : 0);

/**
 * Build the full, unshuffled deck from the configured distribution, then the jokers.
 * Order follows the distribution keys, exactly like legacy/engine.js.
 * @param {object} rules - validated rules.
 * @returns {Array} card values (numbers, and JOKER for a joker).
 */
export function buildDeck(rules) {
  const deck = [];
  for (const key of Object.keys(rules.distribution)) {
    const n = rules.distribution[key];
    for (let i = 0; i < n; i++) deck.push(Number(key));
  }
  for (let i = 0; i < jokerCount(rules); i++) deck.push(JOKER);
  return deck;
}

/** Mean points of a card in the full deck (estimate of an unknown card). */
export function deckMean(rules) {
  const deck = buildDeck(rules);
  return deck.reduce((s, v) => s + points(v, rules), 0) / deck.length;
}

/** Map value -> number of copies in the full deck (key JOKER for the jokers, if any). */
export function deckCounts(rules) {
  const out = {};
  for (const key of Object.keys(rules.distribution)) out[Number(key)] = rules.distribution[key];
  if (jokerCount(rules) > 0) out[JOKER] = jokerCount(rules);
  return out;
}
