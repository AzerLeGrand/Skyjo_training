/**
 * Training data format: fixed-size little-endian records, one per recorded state, written by
 * run.js into shard-<worker>.bin files. meta.json, next to them, repeats this layout (field
 * name, type, count, byte offset) and the encoder spec, so the Python side never guesses.
 *
 * Fields:
 *   cats      uint16[features] categorical inputs (encode.js)
 *   dense     float32[dense]   dense inputs (encode.js), 4-byte aligned
 *   outcome   float32          final result for the record's player: 1 win, 0.5 shared win, 0 loss
 *   roundDiff float32          round points of that round, opponent score - mine (0 for round-over states)
 *   pred      float32          network win probability when the game was played (NaN in warm-up games)
 *   predDiff  float32          network round points (opponent - me) when the game was played (NaN in warm-up games)
 *   game      uint32           game number in the shard
 *   ply       uint16           order of the record in its game
 *   flags     uint8            EXPLORED | ROUND_OVER | TWIN (below)
 *   seat      uint8            player of the record (0 or 1)
 * States, for the player who just played (the opponent is to move), see encode.js. When a round
 * ends without ending the game, the totals are recorded for both players (the second one with TWIN).
 */
export const FLAGS = Object.freeze({
  EXPLORED: 1,   // the turn that led to this state played an exploration move
  ROUND_OVER: 2, // between two rounds (totals only)
  TWIN: 4        // same round-over state, for the other player
});

/** Record layout for an encoder spec. */
export function recordLayout(spec) {
  const fields = [];
  let at = 0;
  const add = (name, type, count, size) => {
    const align = Math.min(size, 4);
    at = Math.ceil(at / align) * align;
    fields.push({ name, type, count, offset: at });
    at += size * count;
  };
  add('cats', 'uint16', spec.features, 2);
  add('dense', 'float32', spec.dense.length, 4);
  add('outcome', 'float32', 1, 4);
  add('roundDiff', 'float32', 1, 4);
  add('pred', 'float32', 1, 4);
  add('predDiff', 'float32', 1, 4);
  add('game', 'uint32', 1, 4);
  add('ply', 'uint16', 1, 2);
  add('flags', 'uint8', 1, 1);
  add('seat', 'uint8', 1, 1);
  const size = Math.ceil(at / 4) * 4;
  return { size, fields, byField: Object.fromEntries(fields.map(f => [f.name, f])) };
}

/**
 * Write one record into a DataView at byte offset `base`.
 * @param {object} layout - recordLayout().
 * @param {object} r - { cats, dense, outcome, roundDiff, pred, predDiff, game, ply, flags, seat }.
 */
export function writeRecord(view, base, layout, r) {
  const f = layout.byField;
  for (let i = 0; i < r.cats.length; i++) view.setUint16(base + f.cats.offset + 2 * i, r.cats[i], true);
  for (let i = 0; i < r.dense.length; i++) view.setFloat32(base + f.dense.offset + 4 * i, r.dense[i], true);
  view.setFloat32(base + f.outcome.offset, r.outcome, true);
  view.setFloat32(base + f.roundDiff.offset, r.roundDiff, true);
  view.setFloat32(base + f.pred.offset, r.pred, true);
  view.setFloat32(base + f.predDiff.offset, r.predDiff, true);
  view.setUint32(base + f.game.offset, r.game, true);
  view.setUint16(base + f.ply.offset, r.ply, true);
  view.setUint8(base + f.flags.offset, r.flags);
  view.setUint8(base + f.seat.offset, r.seat);
}
