/**
 * Per-round summary of a finished game from the point of view of seat p
 * (same shape as roundsFor in src/server/stats.js, which records online games).
 */
export function roundsFor(history, p) {
  return history.map(h => ({
    me: h.scores[p],
    opp: h.scores[1 - p],
    closer: h.closer === null ? null : h.closer === p ? 'me' : 'opp',
    doubledMe: h.doubled === p,
    doubledOpp: h.doubled === 1 - p,
    columns: h.columns[p]
  }));
}
