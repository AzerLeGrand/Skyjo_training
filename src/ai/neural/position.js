/**
 * Compact position for the neural AI ("Pito"): what one player knows at a given moment,
 * from the point of view of that player ("me"), in typed arrays that are cheap to copy.
 *
 * Only classic-like rules are supported (see unsupportedReason): 2 players, lowest total
 * wins, no joker, no power card, no row removal. Every card on the table is either face up
 * (both players see it) or face down (nobody knows it), so a position holds everything a
 * player may know: the face-down cards are only described by the counts of unseen values.
 *
 * Slot codes (Uint8Array per board, slot index = col * rows + row, as in board.js):
 *   HIDDEN (0)  face-down card
 *   GONE (1)    removed with its column
 *   VALUE0 + k  face-up card of value ctx.values[k]
 *
 * A position:
 *   { ctx, mine, opp, top, unseen, unseenTotal, deckSize, totals: [me, opp], closer, round }
 *   top: value index of the discard top card, -1 when the discard pile is empty
 *   unseen: Int16Array, count of each value not seen yet (face-down cards + draw pile)
 *   closer: -1 nobody, 0 me, 1 the opponent
 *
 * Pure module, shared by Node and the browser.
 */
import { deckTotal } from '../../shared/rules.js';
import { jokerCount } from '../../shared/deck.js';
import { colSlots } from '../../shared/board.js';

export const HIDDEN = 0;
export const GONE = 1;
export const VALUE0 = 2;

/**
 * Why the neural AI cannot play these rules, or null if it can.
 * @param {object} rules - validated rules.
 */
export function unsupportedReason(rules) {
  if (rules.goal !== 'lowest') return 'the highest total wins';
  if (jokerCount(rules) > 0) return 'jokers';
  if (rules.powers && rules.powers.enabled) return 'power cards';
  if (rules.rowClear && rules.rowClear.enabled) return 'row removal';
  if (!Object.keys(rules.distribution).every(k => Number.isInteger(Number(k)))) return 'non-integer card values';
  // Limits of the encoding (encode.js packs a column in base 32 into one number)
  if (Object.keys(rules.distribution).length + VALUE0 > 32) return 'more than 30 card values';
  if (rules.columns > 16 || rules.rows > 10) return 'more than 16 columns or 10 rows';
  return null;
}

const contexts = new WeakMap(); // rules object (frozen, reused) -> context

/**
 * Constant data derived from a rules object (cached).
 * @returns {{ rules, values: number[], index: Map, initial: Int16Array, cols: number[][],
 *   slots: number, deckTotal: number, maxValue: number }}
 */
export function contextFor(rules) {
  let ctx = contexts.get(rules);
  if (ctx) return ctx;
  const reason = unsupportedReason(rules);
  if (reason) throw new Error('Neural AI: unsupported rules (' + reason + ')');
  const values = Object.keys(rules.distribution).map(Number).sort((a, b) => a - b);
  const index = new Map(values.map((v, k) => [v, k]));
  const initial = Int16Array.from(values.map(v => rules.distribution[String(v)] ?? rules.distribution[v]));
  const cols = [];
  for (let c = 0; c < rules.columns; c++) cols.push(colSlots(rules, c));
  ctx = Object.freeze({
    rules,
    values,
    index,
    initial,
    cols,
    slots: rules.columns * rules.rows,
    deckTotal: deckTotal(rules),
    maxValue: Math.max(...values.map(Math.abs))
  });
  contexts.set(rules, ctx);
  return ctx;
}

/** Board of a view -> slot codes. */
function boardCodes(ctx, board) {
  const out = new Uint8Array(board.length);
  for (let i = 0; i < board.length; i++) {
    const s = board[i];
    if (s.gone) out[i] = GONE;
    else if (!s.up) out[i] = HIDDEN;
    else out[i] = VALUE0 + valueIndex(ctx, s.v);
  }
  return out;
}

function valueIndex(ctx, v) {
  const k = ctx.index.get(v);
  if (k === undefined) throw new Error('Neural AI: unknown card value ' + v);
  return k;
}

/**
 * Position of a 2-player view, from the view's player point of view.
 * The drawn card (view.drawn), when there is one, counts as seen.
 * @param {object} view - player view (getView).
 */
export function fromView(view) {
  if (view.boards.length !== 2) throw new Error('Neural AI: 2 players only');
  const ctx = contextFor(view.rules);
  const me = view.you, op = 1 - me;
  const unseen = Int16Array.from(ctx.initial);
  const see = (v) => {
    const k = valueIndex(ctx, v);
    if (--unseen[k] < 0) throw new Error('Inconsistent view: too many cards of value ' + v);
  };
  for (const board of view.boards) for (const s of board) if (s.up && !s.gone) see(s.v);
  for (const v of view.discard) see(v);
  if (view.drawn !== null && view.drawn !== undefined) see(view.drawn);
  let unseenTotal = 0;
  for (const n of unseen) unseenTotal += n;
  const top = view.discard.length ? valueIndex(ctx, view.discard[view.discard.length - 1]) : -1;
  return {
    ctx,
    mine: boardCodes(ctx, view.boards[me]),
    opp: boardCodes(ctx, view.boards[op]),
    top,
    unseen,
    unseenTotal,
    deckSize: view.deckSize,
    totals: [view.totals[me], view.totals[op]],
    closer: view.closer === null || view.closer === undefined ? -1 : (view.closer === me ? 0 : 1),
    round: view.round
  };
}

/** Independent copy (boards and counts are copied, the context is shared). */
export function clonePosition(p) {
  return {
    ctx: p.ctx,
    mine: p.mine.slice(),
    opp: p.opp.slice(),
    top: p.top,
    unseen: p.unseen.slice(),
    unseenTotal: p.unseenTotal,
    deckSize: p.deckSize,
    totals: [p.totals[0], p.totals[1]],
    closer: p.closer,
    round: p.round
  };
}

/** Number of face-down cards of a board. */
export function hiddenOf(board) {
  let n = 0;
  for (let i = 0; i < board.length; i++) if (board[i] === HIDDEN) n++;
  return n;
}

/** One face-down slot per column (face-down cards of a column are interchangeable). */
export function hiddenReps(ctx, board) {
  const out = [];
  for (const idx of ctx.cols) {
    for (const i of idx) if (board[i] === HIDDEN) { out.push(i); break; }
  }
  return out;
}

/** Face-up slots of a board. */
export function visibleSlots(board) {
  const out = [];
  for (let i = 0; i < board.length; i++) if (board[i] >= VALUE0) out.push(i);
  return out;
}

/** Remove a seen card from the unseen counts. */
export function see(p, k) {
  if (p.unseen[k] <= 0) throw new Error('Neural AI: no unseen card of index ' + k);
  p.unseen[k]--;
  p.unseenTotal--;
}

/**
 * Column removal after slot i of my board changed (rules.columnClear): a column of face-up
 * cards of the same value is removed, its cards go onto the discard pile (top = that value).
 */
export function clearColumnOf(p, i) {
  const rules = p.ctx.rules;
  if (!rules.columnClear.enabled) return;
  const idx = p.ctx.cols[Math.floor(i / rules.rows)];
  const c = p.mine[idx[0]];
  if (c < VALUE0) return;
  for (const j of idx) if (p.mine[j] !== c) return;
  for (const j of idx) p.mine[j] = GONE;
  p.top = c - VALUE0;
}

/**
 * Put card k on my slot i. The replaced card goes onto the discard pile; if it was face down,
 * its value is `revealed` (a value index, chance outcome chosen by the caller).
 * Mutates p.
 */
export function placeCard(p, i, k, revealed) {
  const old = p.mine[i];
  if (old === GONE) throw new Error('Neural AI: slot removed');
  if (old === HIDDEN) {
    see(p, revealed);
    p.top = revealed;
  } else {
    p.top = old - VALUE0;
  }
  p.mine[i] = VALUE0 + k;
  clearColumnOf(p, i);
}

/**
 * Discard card k (drawn) and reveal my face-down slot i, of value `revealed`.
 * i = null when no face-down card is left. Mutates p.
 */
export function discardAndReveal(p, k, i, revealed) {
  p.top = k;
  if (i === null) return;
  if (p.mine[i] !== HIDDEN) throw new Error('Neural AI: slot not face down');
  see(p, revealed);
  p.mine[i] = VALUE0 + revealed;
  clearColumnOf(p, i);
}

/**
 * Empty draw pile (rules.emptyDrawPile "reshuffleKeepTop"): the discard pile except its top card
 * becomes the draw pile, so its cards are unseen again (as in a fresh view after the reshuffle).
 * The discard pile holds every card that is neither unseen nor face up on a board.
 * Mutates p. Returns false when no card can be drawn (the engine then ends the round).
 */
export function reshuffle(p) {
  if (p.ctx.rules.emptyDrawPile !== 'reshuffleKeepTop') return false;
  const pile = Int16Array.from(p.ctx.initial);
  for (let k = 0; k < pile.length; k++) pile[k] -= p.unseen[k];
  for (const board of [p.mine, p.opp]) for (const c of board) if (c >= VALUE0) pile[c - VALUE0]--;
  if (p.top >= 0) pile[p.top]--;
  let n = 0;
  for (let k = 0; k < pile.length; k++) {
    if (pile[k] < 0) throw new Error('Neural AI: inconsistent discard pile');
    p.unseen[k] += pile[k];
    n += pile[k];
  }
  if (n === 0) return false;
  p.unseenTotal += n;
  p.deckSize = n;
  return true;
}

/** Draw card k from the draw pile (not empty: see reshuffle). Mutates p. */
export function drawCardOf(p, k) {
  if (p.deckSize <= 0) throw new Error('Neural AI: empty draw pile');
  see(p, k);
  p.deckSize--;
}

/**
 * End of my turn: closing and end of round.
 * @returns {boolean} true when the round is over (the opponent had closed: this was my last turn).
 */
export function endMyTurn(p) {
  if (p.closer === 1) return true;
  if (p.closer === -1 && hiddenOf(p.mine) === 0) p.closer = 0;
  return false;
}
