/**
 * Board helpers. A board is an array of slots, index = col * rows + row.
 * Slot: { v: number|string|null, up: boolean, gone: boolean }
 * v is a card value (number), JOKER for a joker card, or null in a player view for a hidden card.
 */

/** Value of a joker card in a board, a pile or a view (a joker counts rules.jokers.points). */
export const JOKER = 'J';

/** True for a joker card. */
export const isJoker = (v) => v === JOKER;

/**
 * Points of a card at the end of a round. Without rules, a joker counts 0
 * (only used by code that never sees a joker, such as the AI on its adapted views).
 */
export function points(v, rules) {
  if (v === JOKER) return rules && rules.jokers ? rules.jokers.points : 0;
  return v;
}

/** Slot indexes of a column. */
export function colSlots(rules, col) {
  const out = [];
  for (let r = 0; r < rules.rows; r++) out.push(col * rules.rows + r);
  return out;
}

/** Slot indexes of a row. */
export function rowSlots(rules, row) {
  const out = [];
  for (let c = 0; c < rules.columns; c++) out.push(c * rules.rows + row);
  return out;
}

/** Number of face-down cards still on the board. */
export function hiddenCount(board) {
  let n = 0;
  for (const s of board) if (!s.gone && !s.up) n++;
  return n;
}

/** Sum of the face-up cards still on the board (rules needed only if the board may hold a joker). */
export function visibleSum(board, rules) {
  let t = 0;
  for (const s of board) if (!s.gone && s.up) t += points(s.v, rules);
  return t;
}

/** Indexes of face-down slots. */
export function hiddenSlots(board) {
  const out = [];
  for (let i = 0; i < board.length; i++) if (!board[i].gone && !board[i].up) out.push(i);
  return out;
}

/**
 * A line (column or row) is complete when none of its slots has been removed, every card is
 * face up, and every card has the same value; a joker matches any value.
 */
function lineComplete(board, idx) {
  let ref = null;
  for (const i of idx) {
    const s = board[i];
    if (s.gone || !s.up) return false;
    if (s.v === JOKER) continue;
    if (ref === null) ref = s.v;
    else if (s.v !== ref) return false;
  }
  return true;
}

/**
 * Remove every complete column (rules.columnClear) and, if enabled, every complete row
 * (rules.rowClear). Every complete line is found first, then all their cards are removed
 * together (a card in a complete column and a complete row is removed once).
 * Removed cards are pushed onto `discard` (after any card already pushed this turn), column by
 * column then row by row, as in legacy/engine.js for columns.
 * @param {object} rules
 * @param {object[]} board - mutated.
 * @param {Array} discard - mutated.
 * @returns {{ columns: number, rows: number }} lines removed.
 */
export function clearLines(rules, board, discard) {
  const lines = [];
  let columns = 0, rows = 0;
  if (rules.columnClear.enabled) {
    for (let c = 0; c < rules.columns; c++) {
      const idx = colSlots(rules, c);
      if (lineComplete(board, idx)) { lines.push(idx); columns++; }
    }
  }
  if (rules.rowClear && rules.rowClear.enabled) {
    for (let r = 0; r < rules.rows; r++) {
      const idx = rowSlots(rules, r);
      if (lineComplete(board, idx)) { lines.push(idx); rows++; }
    }
  }
  for (const idx of lines) {
    for (const i of idx) {
      const s = board[i];
      if (s.gone) continue; // already removed with a crossing line
      s.gone = true;
      discard.push(s.v);
    }
  }
  return { columns, rows };
}

/**
 * Remove every complete line (see clearLines). Returns the number of lines removed.
 * Kept for the AI, which only plays modes without rows.
 */
export function clearColumns(rules, board, discard) {
  const r = clearLines(rules, board, discard);
  return r.columns + r.rows;
}

/** Deep copy of a board. */
export function cloneBoard(board) {
  return board.map(s => ({ v: s.v, up: s.up, gone: s.gone }));
}
