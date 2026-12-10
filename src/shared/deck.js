/**
 * Deck construction and deck statistics.
 */

/**
 * Build the full, unshuffled deck from the configured distribution.
 * Order follows the distribution keys, exactly like legacy/engine.js.
 * @param {object} rules - validated rules.
 * @returns {number[]}
 */
export function buildDeck(rules) {
  const deck = [];
  for (const key of Object.keys(rules.distribution)) {
    const n = rules.distribution[key];
    for (let i = 0; i < n; i++) deck.push(Number(key));
  }
  return deck;
}

/** Mean value of a card in the full deck (estimate of an unknown card). */
export function deckMean(rules) {
  const deck = buildDeck(rules);
  return deck.reduce((s, v) => s + v, 0) / deck.length;
}

/** Map value -> number of copies in the full deck. */
export function deckCounts(rules) {
  const out = {};
  for (const key of Object.keys(rules.distribution)) out[Number(key)] = rules.distribution[key];
  return out;
}
