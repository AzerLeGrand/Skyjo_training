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
 *       mineCols[columns], oppCols[columns]  type of each column (below), "shared" groups
 *       top                      discard top value index, or values.length if empty
 *       closer                   0 nobody, 1 me, 2 the opponent
 *       phase                    0 in a round, 1 round over
 *   - dense features (numbers), named in the spec (unseen counts, draw pile, sums, totals).
 *
 * Column types: a column is described by the multiset of its slot codes (position.js), e.g.
 * {hidden, hidden, 11} or {5, 5, hidden}: the order of the cards in a column plays no role when
 * rows are never removed. Each multiset is one category (969 for 3 rows and 15 values), so the
 * network directly learns what each kind of column is worth (a high card to replace, a column
 * close to removal...). In a "shared" group, all the features use the same inputs: the board is
 * the sum of its columns' rows, so swapping two columns changes nothing for the network.
 *
 * The training data stores the categories and the dense values (see training/selfplay), and
 * the network's first layer turns category c of feature f into input offsets[f] + c (the same
 * offsets for all the features of a shared group).
 * This module is the only definition of the inputs: Python reads the spec from the data.
 *
 * Pure module, shared by Node and the browser.
 */
import { contextFor, GONE, VALUE0, hiddenOf } from './position.js';

/** Version of the inputs: a model is only valid for the version it was trained with. */
export const ENCODING_VERSION = 2;

/** Largest number of column types the encoding accepts (size of the first layer). */
const MAX_COLUMN_TYPES = 20000;

const specs = new WeakMap(); // context -> spec
const columnTables = new WeakMap(); // context -> Map(packed sorted codes -> column type)

/** Number of multisets of `rows` codes among `k` (combinations with repetition). */
function multisets(k, rows) {
  let n = 1;
  for (let i = 1; i <= rows; i++) n = n * (k + i - 1) / i;
  return Math.round(n);
}

/**
 * Column types of a context: every non-decreasing sequence of `rows` slot codes, numbered in
 * lexicographic order, keyed by its packing in base 32 (codes < 32, see position.js limits).
 */
function columnTable(ctx) {
  let table = columnTables.get(ctx);
  if (table) return table;
  const rows = ctx.rules.rows, k = ctx.values.length + VALUE0;
  table = new Map();
  const seq = new Array(rows).fill(0);
  const rec = (r, min) => {
    if (r === rows) {
      let key = 0;
      for (const c of seq) key = key * 32 + c;
      table.set(key, table.size);
      return;
    }
    for (let c = min; c < k; c++) { seq[r] = c; rec(r + 1, c); }
  };
  rec(0, 0);
  columnTables.set(ctx, table);
  return table;
}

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
  const types = multisets(V + VALUE0, rules.rows);
  if (types > MAX_COLUMN_TYPES) throw new Error(`Neural AI: unsupported rules (${types} column types)`);
  const groups = [
    { name: 'mineCols', count: rules.columns, size: types, shared: true },
    { name: 'oppCols', count: rules.columns, size: types, shared: true },
    { name: 'top', count: 1, size: V + 1, shared: false },
    { name: 'closer', count: 1, size: 3, shared: false },
    { name: 'phase', count: 1, size: 2, shared: false }
  ];
  const dense = [
    ...ctx.values.map(v => 'unseen:' + v),
    'deck', 'hiddenMine', 'hiddenOpp', 'visibleMine', 'visibleOpp', 'expectedMine', 'expectedOpp',
    'totalMine', 'totalOpp'
  ];
  const features = groups.reduce((n, g) => n + g.count, 0);
  const oneHot = groups.reduce((n, g) => n + (g.shared ? g.size : g.count * g.size), 0);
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

/** First input of each categorical feature (shared groups: the same for all), and of the dense block. */
export function inputOffsets(spec) {
  const offsets = new Int32Array(spec.features);
  let f = 0, at = 0;
  for (const g of spec.groups) {
    for (let j = 0; j < g.count; j++) {
      offsets[f++] = at;
      if (!g.shared) at += g.size;
    }
    if (g.shared) at += g.size;
  }
  return { offsets, dense: at };
}

/** Buffers for one encoded state. */
export function newInputs(spec) {
  return { cats: new Uint16Array(spec.features), dense: new Float32Array(spec.dense.length) };
}

const col = new Int32Array(16); // scratch: codes of one column (allocation-free)

/**
 * Write the type of each column of a board into cats, from index `at`, in the board's order
 * (the network sums them: the order does not matter).
 */
function writeColumns(ctx, board, cats, at) {
  const rows = ctx.rules.rows, table = columnTable(ctx);
  for (const idx of ctx.cols) {
    for (let r = 0; r < rows; r++) {
      // insertion sort of the column's codes
      const v = board[idx[r]];
      let j = r - 1;
      while (j >= 0 && col[j] > v) { col[j + 1] = col[j]; j--; }
      col[j + 1] = v;
    }
    let key = 0;
    for (let r = 0; r < rows; r++) key = key * 32 + col[r];
    cats[at++] = table.get(key);
  }
  return at;
}

/** Packed key of a column whose codes are all `code`. */
function packed(rows, code) {
  let key = 0;
  for (let r = 0; r < rows; r++) key = key * 32 + code;
  return key;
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
  let at = writeColumns(ctx, p.mine, cats, 0);
  at = writeColumns(ctx, p.opp, cats, at);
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
 * The boards are written as removed columns, which never happens in a round.
 * @param {object} ctx - context (position.js contextFor).
 * @param {number} mineTotal
 * @param {number} oppTotal
 */
export function encodeRoundOver(ctx, mineTotal, oppTotal, out) {
  const { cats, dense } = out;
  const V = ctx.values.length;
  let at = 0;
  const gone = columnTable(ctx).get(packed(ctx.rules.rows, GONE));
  for (let i = 0; i < 2 * ctx.rules.columns; i++) cats[at++] = gone;
  cats[at++] = V;
  cats[at++] = 0;
  cats[at++] = 1;
  dense.fill(0);
  dense[dense.length - 2] = mineTotal / ctx.rules.endScore;
  dense[dense.length - 1] = oppTotal / ctx.rules.endScore;
  return out;
}

