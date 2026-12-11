/**
 * Network inputs of a position (see position.js), from the point of view of "me".
 *
 * The network evaluates two kinds of states, always for the player "me":
 *   - in a round, right after my turn (the opponent is to move): its "afterstate";
 *   - between two rounds ("round over"), from the totals only.
 * Output: probability that "me" wins the game (and an auxiliary round-score head).
 *
 * The inputs are of two sorts:
 *   - categorical features (one value among `size` per feature, one-hot for the network):
 *       mine[slots], opp[slots]  slot codes (position.js), in canonical order (below)
 *       top                      discard top value index, or values.length if empty
 *       closer                   0 nobody, 1 me, 2 the opponent
 *       phase                    0 in a round, 1 round over
 *   - dense features (numbers), named in the spec (unseen counts, draw pile, sums, totals).
 *
 * Canonical order: swapping two columns, or two cards of a column, changes nothing in the
 * game (rows play no role when rows are never removed). Each board is written with the cards
 * of each column sorted, then the columns sorted, so all equivalent boards give the same
 * inputs: the network does not have to learn these symmetries.
 *
 * The training data stores the categories and the dense values (see training/selfplay), and
 * the network's first layer turns category c of feature f into input offsets[f] + c.
 * This module is the only definition of the inputs: Python reads the spec from the data.
 *
 * Pure module, shared by Node and the browser.
 */
import { contextFor, GONE, VALUE0, hiddenOf } from './position.js';

/** Version of the inputs: a model is only valid for the version it was trained with. */
export const ENCODING_VERSION = 1;

const specs = new WeakMap(); // context -> spec

/**
 * Description of the inputs for a rules object (plain data, written into models and data files).
 * @returns {{ version, columns, rows, values, groups: {name, count, size}[], dense: string[],
 *   features: number, inputSize: number }}
 *   features: number of categorical features; inputSize: one-hot inputs + dense inputs.
 */
export function encoderSpec(rules) {
  const ctx = contextFor(rules);
  let spec = specs.get(ctx);
  if (spec) return spec;
  const V = ctx.values.length;
  const groups = [
    { name: 'mine', count: ctx.slots, size: V + VALUE0 },
    { name: 'opp', count: ctx.slots, size: V + VALUE0 },
    { name: 'top', count: 1, size: V + 1 },
    { name: 'closer', count: 1, size: 3 },
    { name: 'phase', count: 1, size: 2 }
  ];
  const dense = [
    ...ctx.values.map(v => 'unseen:' + v),
    'deck', 'hiddenMine', 'hiddenOpp', 'visibleMine', 'visibleOpp', 'expectedMine', 'expectedOpp',
    'totalMine', 'totalOpp'
  ];
  const features = groups.reduce((n, g) => n + g.count, 0);
  const oneHot = groups.reduce((n, g) => n + g.count * g.size, 0);
  spec = Object.freeze({
    version: ENCODING_VERSION,
    columns: rules.columns,
    rows: rules.rows,
    values: ctx.values.slice(),
    groups: groups.map(g => Object.freeze(g)),
    dense,
    features,
    inputSize: oneHot + dense.length
  });
  specs.set(ctx, spec);
  return spec;
}

/** First input of each categorical feature, and of the dense block. */
export function inputOffsets(spec) {
  const offsets = new Int32Array(spec.features);
  let f = 0, at = 0;
  for (const g of spec.groups) {
    for (let j = 0; j < g.count; j++) { offsets[f++] = at; at += g.size; }
  }
  return { offsets, dense: at };
}

/** Buffers for one encoded state. */
export function newInputs(spec) {
  return { cats: new Uint8Array(spec.features), dense: new Float32Array(spec.dense.length) };
}

const keys = new Float64Array(16);  // scratch: packed key of each column (allocation-free sort)
const col = new Int32Array(16);     // scratch: codes of one column

/**
 * Write a board in canonical order into cats, from index `at`: the codes of each column sorted,
 * then the columns sorted (lexicographic order of their sorted codes). A column is packed into
 * one number (base 32, codes < 32) so that comparing numbers compares the sorted codes.
 */
function writeCanonical(ctx, board, cats, at) {
  const rows = ctx.rules.rows, cols = ctx.cols, nc = cols.length;
  for (let c = 0; c < nc; c++) {
    const idx = cols[c];
    for (let r = 0; r < rows; r++) {
      // insertion sort of the column's codes
      const v = board[idx[r]];
      let j = r - 1;
      while (j >= 0 && col[j] > v) { col[j + 1] = col[j]; j--; }
      col[j + 1] = v;
    }
    let key = 0;
    for (let r = 0; r < rows; r++) key = key * 32 + col[r];
    // insertion of the column among the previous ones
    let j = c - 1;
    while (j >= 0 && keys[j] > key) { keys[j + 1] = keys[j]; j--; }
    keys[j + 1] = key;
  }
  for (let c = 0; c < nc; c++) {
    let key = keys[c];
    for (let r = rows - 1; r >= 0; r--) { cats[at + r] = key % 32; key = Math.floor(key / 32); }
    at += rows;
  }
  return at;
}

/** Sum of the face-up cards of a board. */
function visibleSum(ctx, board) {
  let t = 0;
  for (const c of board) if (c >= VALUE0) t += ctx.values[c - VALUE0];
  return t;
}

/**
 * Encode an in-round position (my afterstate) into `out` (see newInputs).
 * @param {object} p - position (position.js).
 */
export function encodePosition(p, out) {
  const ctx = p.ctx;
  const { cats, dense } = out;
  const V = ctx.values.length;
  let at = writeCanonical(ctx, p.mine, cats, 0);
  at = writeCanonical(ctx, p.opp, cats, at);
  cats[at++] = p.top >= 0 ? p.top : V;
  cats[at++] = p.closer + 1;
  cats[at++] = 0;

  // Mean value of an unseen card (estimate of a face-down card)
  let sum = 0;
  for (let k = 0; k < V; k++) sum += p.unseen[k] * ctx.values[k];
  const mean = p.unseenTotal > 0 ? sum / p.unseenTotal : 0;
  const scale = ctx.slots * ctx.maxValue; // largest possible board total
  const endScore = ctx.rules.endScore;
  let d = 0;
  for (let k = 0; k < V; k++) dense[d++] = ctx.initial[k] > 0 ? p.unseen[k] / ctx.initial[k] : 0;
  dense[d++] = p.deckSize / ctx.deckTotal;
  const hm = hiddenOf(p.mine), ho = hiddenOf(p.opp);
  const vm = visibleSum(ctx, p.mine), vo = visibleSum(ctx, p.opp);
  dense[d++] = hm / ctx.slots;
  dense[d++] = ho / ctx.slots;
  dense[d++] = vm / scale;
  dense[d++] = vo / scale;
  dense[d++] = (vm + hm * mean) / scale;
  dense[d++] = (vo + ho * mean) / scale;
  dense[d++] = p.totals[0] / endScore;
  dense[d++] = p.totals[1] / endScore;
  return out;
}

/**
 * Encode a "round over" state: only the totals (after the round) matter.
 * The boards are written as removed slots, which never happens in a round.
 * @param {object} ctx - context (position.js contextFor).
 * @param {number} mineTotal
 * @param {number} oppTotal
 */
export function encodeRoundOver(ctx, mineTotal, oppTotal, out) {
  const { cats, dense } = out;
  const V = ctx.values.length;
  let at = 0;
  for (let i = 0; i < 2 * ctx.slots; i++) cats[at++] = GONE;
  cats[at++] = V;
  cats[at++] = 0;
  cats[at++] = 1;
  dense.fill(0);
  dense[dense.length - 2] = mineTotal / ctx.rules.endScore;
  dense[dense.length - 1] = oppTotal / ctx.rules.endScore;
  return out;
}

