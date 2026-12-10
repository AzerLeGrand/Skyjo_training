/**
 * Board helpers. A board is an array of slots, index = col * rows + row.
 * Slot: { v: number|null, up: boolean, gone: boolean }
 * (v is null only in a player view, for a hidden card.)
 */

/** Slot indexes of a column. */
export function colSlots(rules, col) {
  const out = [];
  for (let r = 0; r < rules.rows; r++) out.push(col * rules.rows + r);
  return out;
}

/** Number of face-down cards still on the board. */
export function hiddenCount(board) {
  let n = 0;
  for (const s of board) if (!s.gone && !s.up) n++;
  return n;
}

/** Sum of the face-up cards still on the board. */
export function visibleSum(board) {
  let t = 0;
  for (const s of board) if (!s.gone && s.up) t += s.v;
  return t;
}

/** Indexes of face-down slots. */
export function hiddenSlots(board) {
  const out = [];
  for (let i = 0; i < board.length; i++) if (!board[i].gone && !board[i].up) out.push(i);
  return out;
}

/**
 * Remove every column made of identical face-up values.
 * Removed cards are pushed onto `discard` (after any card already pushed this turn),
 * as in legacy/engine.js. Returns the number of columns removed.
 * @param {object} rules
 * @param {object[]} board - mutated.
 * @param {number[]} discard - mutated.
 */
export function clearColumns(rules, board, discard) {
  if (!rules.columnClear.enabled) return 0;
  let removed = 0;
  for (let c = 0; c < rules.columns; c++) {
    const idx = colSlots(rules, c);
    const slots = idx.map(i => board[i]);
    if (slots.some(s => s.gone || !s.up)) continue;
    const v = slots[0].v;
    if (slots.every(s => s.v === v)) {
      for (const s of slots) { s.gone = true; discard.push(s.v); }
      removed++;
    }
  }
  return removed;
}

/** Deep copy of a board. */
export function cloneBoard(board) {
  return board.map(s => ({ v: s.v, up: s.up, gone: s.gone }));
}
