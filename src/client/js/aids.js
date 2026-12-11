/**
 * Training aids (solo only): advice text, end-of-round review, card counter.
 */
import { unseenPool, canonicalAction } from '/ai/montecarlo.js';
import { deckCounts } from '/shared/deck.js';
import { JOKER, cloneBoard, clearLines, colSlots, hiddenCount } from '/shared/board.js';
import { penaltyWords } from './render.js';
import { t } from './i18n/fr.js';

const num = (x, d = 1) => x.toFixed(d).replace('.', ',');

/** Text of a card value in a sentence (a joker is called "joker"). */
const cv = (v) => (v === JOKER ? t('jokerName') : v);

/** Plain-language description of a slot of the player's board. */
function slotText(view, pos) {
  const s = view.boards[view.you][pos];
  const col = Math.floor(pos / view.rules.rows) + 1;
  return s.up ? t('slotVisible', { v: cv(s.v), col }) : t('slotHidden', { col });
}

/** Describe an action as advice ("prendre le 3 de la défausse..."). */
export function adviceText(view, a) {
  const top = view.discard[view.discard.length - 1];
  switch (a.type) {
    case 'takeDiscard': return t('advTakeDiscard', { card: cv(top), slot: slotText(view, a.pos) });
    case 'draw': return t('advDraw');
    case 'swapDrawn': return t('advSwapDrawn', { card: cv(view.drawn), slot: slotText(view, a.pos) });
    case 'discardDrawn': return a.pos === null ? t('advDiscardOnly', { card: cv(view.drawn) })
      : t('advDiscardDrawn', { card: cv(view.drawn), slot: slotText(view, a.pos) });
    default: return '';
  }
}

/** Advice from the AI's choice: the move, and its estimated margin over the best other move. */
export function adviceFromChoice(view, res) {
  const same = (c) => c.action.type === res.action.type && (c.action.pos ?? null) === (res.action.pos ?? null);
  const mine = res.candidates.find(same);
  const others = res.candidates.filter(c => !same(c));
  const text = t('adviceIntro', { what: adviceText(view, res.action) });
  let margin;
  if (!others.length) margin = t('adviceOnly');
  else {
    const d = (mine ? mine.mean : 0) - others[0].mean;
    margin = d > 0 ? t('adviceMargin', { d: num(d) }) : t('adviceClose');
  }
  return { action: res.action, text, margin };
}

/**
 * Cost of a move compared with the best one, counted only when it is clearly above
 * the Monte-Carlo noise: paired difference over the same worlds, mean >= minCost and
 * mean >= zScore x standard error. Otherwise the two moves are considered equivalent (0).
 */
function significantCost(best, mine, minCost, zScore) {
  if (best === mine || !best.samples || !mine.samples) return 0;
  const n = best.samples.length;
  if (n < 2) return 0;
  let sum = 0, sq = 0;
  for (let i = 0; i < n; i++) { const d = best.samples[i] - mine.samples[i]; sum += d; sq += d * d; }
  const mean = sum / n;
  const variance = Math.max(0, (sq - n * mean * mean) / (n - 1));
  const se = Math.sqrt(variance / n);
  return mean >= minCost && mean >= zScore * se ? mean : 0;
}

// ------------------------------------------------------------------ end-of-round review

/** Short text of a move for the review cards ("le 1 de la défausse sur ton 11 (col. 1)"). */
export function reviewMoveText(view, a) {
  const top = view.discard[view.discard.length - 1];
  const slot = (pos) => {
    const s = view.boards[view.you][pos];
    const col = Math.floor(pos / view.rules.rows) + 1;
    return s.up ? t('revSlotVisible', { v: cv(s.v), col }) : t('revSlotHidden', { col });
  };
  switch (a.type) {
    case 'takeDiscard': return t('revTakeDiscard', { card: cv(top), slot: slot(a.pos) });
    case 'draw': return t('revDraw');
    case 'swapDrawn': return t('revSwapDrawn', { card: cv(view.drawn), slot: slot(a.pos) });
    case 'discardDrawn': return a.pos === null ? t('revDiscardOnly', { card: cv(view.drawn) })
      : t('revDiscardDrawn', { card: cv(view.drawn), slot: slot(a.pos) });
    default: return '';
  }
}

/**
 * Severity of a significant cost (> 0): the first entry of severities (sorted by decreasing
 * minCost, see config ai.review.severities) whose minCost the cost reaches; a significant cost
 * below every threshold gets the last (mildest) entry. Returns null for a cost of 0.
 */
export function severityOf(severities, cost) {
  if (!(cost > 0)) return null;
  return severities.find(s => cost >= s.minCost) || severities[severities.length - 1];
}

/** Card a move puts on the board face up (known value), or undefined. */
function placedCard(view, a) {
  if (a.type === 'takeDiscard') return view.discard[view.discard.length - 1];
  if (a.type === 'swapDrawn') return view.drawn;
  return undefined;
}

/** True when the move turns over the player's last hidden card, which closes the round. */
function closesRound(view, a) {
  const board = view.boards[view.you];
  if (view.closer !== null || a.pos === null || a.pos === undefined) return false;
  if (!['takeDiscard', 'swapDrawn', 'discardDrawn'].includes(a.type)) return false;
  return !board[a.pos].up && hiddenCount(board) === 1;
}

/**
 * Lines (columns, rows) the move completes, counted only from known cards: the card put down
 * is known, a revealed card is not (a "discard and reveal" never counts).
 */
function linesMade(view, a) {
  const v = placedCard(view, a);
  if (v === undefined || a.pos === null || a.pos === undefined) return { columns: 0, rows: 0 };
  const b = cloneBoard(view.boards[view.you]);
  b[a.pos] = { v, up: true, gone: false };
  return clearLines(view.rules, b, []);
}

/**
 * Reasons that explain a costly move, only those that can be proved from the player's own
 * visible board (no guess on hidden cards):
 *   closes   the move closed the round and the best one did not (with the real penalty, if any)
 *   highCard the best move replaced a visible card >= reasons.highCardMin that the move left
 *            (lowest-score games only: in a game where the highest total wins, a high card is good)
 *   line     the best move completed a column (or a row) and the move did not
 * @param {object} outcome - the round's result (history entry: closer, doubled).
 * @returns {{ id: string, text: string, v?: number }[]}
 */
function reasonsFor(view, mine, best, outcome, rv) {
  const out = [];
  const rules = view.rules;
  const board = view.boards[view.you];
  if (closesRound(view, mine) && !closesRound(view, best)) {
    const penalized = outcome && outcome.closer === view.you && outcome.doubled === view.you;
    out.push({ id: 'closes', text: penalized ? t('reasonClosesPenalty', { effect: penaltyWords(rules).effect }) : t('reasonCloses') });
  }
  if (rules.goal !== 'highest' && placedCard(view, best) !== undefined) {
    const s = board[best.pos];
    const mineSlot = mine.pos === null || mine.pos === undefined ? null : board[mine.pos];
    const mineReplacesAsHigh = mineSlot && placedCard(view, mine) !== undefined && mineSlot.up && typeof mineSlot.v === 'number' && mineSlot.v >= s.v;
    if (s.up && typeof s.v === 'number' && s.v >= rv.reasons.highCardMin && !mineReplacesAsHigh) {
      out.push({ id: 'highCard', v: s.v, text: t('reasonHighCard', { v: s.v, col: Math.floor(best.pos / rules.rows) + 1 }) });
    }
  }
  const lb = linesMade(view, best);
  const lm = linesMade(view, mine);
  if (lb.columns + lb.rows > 0 && lm.columns + lm.rows === 0) {
    out.push({ id: 'line', text: lb.columns > 0 ? t('reasonColumn', { col: Math.floor(best.pos / rules.rows) + 1 }) : t('reasonRow') });
  }
  return out;
}

/**
 * Slots to mark for the AI's move: its slot, or every hidden slot of the column for a hidden one
 * (the AI treats the hidden cards of a column as equivalent).
 */
function markSlots(view, a) {
  if (a.pos === null || a.pos === undefined) return [];
  const board = view.boards[view.you];
  if (board[a.pos].up) return [a.pos];
  const col = Math.floor(a.pos / view.rules.rows);
  return colSlots(view.rules, col).filter(i => !board[i].gone && !board[i].up);
}

/**
 * Re-evaluate the decisions of a round.
 * @param {object} analyzer - AI client (analyze(levelId, view, budget, extra)).
 * @param {object} cfg
 * @param {object[]} decisions - [{ round, turn, view, action }]
 * @param {(done: number, total: number) => void} onProgress
 * @param {object} [outcome] - the round's result (history entry), for the "closes" reason.
 * @returns {Promise<{ items: object[], cost: number, moves: number }>} items in play order:
 *   { turn, cost, severity, chose, best, reasons, board, hand, mineMarks, bestMarks, same }
 */
export async function reviewDecisions(analyzer, cfg, decisions, onProgress, outcome = null) {
  const rv = cfg.ai.review;
  const { level, minWorlds, maxWorlds, thinkMs, minCost, zScore } = rv;
  const items = [];
  let cost = 0;
  for (let i = 0; i < decisions.length; i++) {
    const d = decisions[i];
    const res = await analyzer.analyze(level, d.view, { minWorlds, maxWorlds, thinkMs, keepSamples: true, noPrune: true, objective: 'scoreDiff' }, [d.action]);
    const chosen = canonicalAction(d.view, d.action);
    const mine = res.candidates.find(c => c.action.type === chosen.type && (c.action.pos ?? null) === (chosen.pos ?? null));
    const best = res.candidates[0];
    const c = mine ? significantCost(best, mine, minCost, zScore) : 0;
    cost += c;
    const v = d.view;
    items.push({
      turn: d.turn,
      cost: c,
      severity: severityOf(rv.severities, c),
      chose: reviewMoveText(v, d.action),
      best: reviewMoveText(v, best.action),
      reasons: c > 0 ? reasonsFor(v, d.action, best.action, outcome, rv) : [],
      // Position at that moment: the player's board and the card to play
      board: cloneBoard(v.boards[v.you]),
      hand: v.step === 'drawn' ? { v: v.drawn, from: 'drawn' } : { v: v.discard[v.discard.length - 1] ?? null, from: 'discard' },
      mineMarks: d.action.pos === null || d.action.pos === undefined ? [] : [d.action.pos], // the very card played
      bestMarks: c > 0 ? markSlots(v, best.action) : [],
      same: !mine || c === 0
    });
    onProgress(i + 1, decisions.length);
  }
  return { items, cost, moves: decisions.length };
}

/**
 * Everything the review panel shows, from a review result.
 * @returns {{
 *   turns: { turn: number, cost: number, severity: object|null, items: object[] }[],
 *   sameTurns: number,
 *   mistakes: object[],                     costliest first
 *   counts: { severity: object, n: number }[], worst first, only n > 0
 *   recurring: string[]                     one sentence per reason seen at least recurring.minCount times
 * }}
 */
export function reviewSummary(review, rv) {
  const byTurn = new Map();
  for (const it of review.items) {
    if (!byTurn.has(it.turn)) byTurn.set(it.turn, { turn: it.turn, cost: 0, severity: null, items: [] });
    const g = byTurn.get(it.turn);
    g.items.push(it);
    g.cost += it.cost;
    // The turn takes the severity of its worst decision
    if (it.severity && (!g.severity || rv.severities.indexOf(it.severity) < rv.severities.indexOf(g.severity))) g.severity = it.severity;
  }
  const turns = [...byTurn.values()];
  const mistakes = review.items.filter(it => it.cost > 0).sort((a, b) => b.cost - a.cost);
  const counts = rv.severities.map(sv => ({ severity: sv, n: mistakes.filter(m => m.severity.id === sv.id).length })).filter(c => c.n > 0);
  const seen = new Map();
  for (const m of mistakes) for (const r of m.reasons) seen.set(r.id, (seen.get(r.id) || 0) + 1);
  const recurring = [];
  for (const [id, n] of seen) {
    if (n < rv.recurring.minCount) continue;
    if (id === 'highCard') recurring.push(t('recurringHighCard', { n, min: rv.reasons.highCardMin }));
    else if (id === 'line') recurring.push(t('recurringLine', { n }));
    else if (id === 'closes') recurring.push(t('recurringCloses', { n }));
  }
  return { turns, sameTurns: turns.filter(g => !g.severity).length, mistakes, counts, recurring };
}

/** Cost as shown in the review: "-109 pts", or "-6,7 pts" below display.roundFrom. */
export function costText(cost, rv) {
  return t('revCost', { cost: cost >= rv.display.roundFrom ? String(Math.round(cost)) : num(cost) });
}

/**
 * Card counter: for each value, copies in the deck and copies not seen yet
 * (seen = face up on a board, in the discard pile, or the drawn card).
 */
export function counterData(view) {
  const total = deckCounts(view.rules);
  const unseen = {};
  for (const v of unseenPool(view)) unseen[v] = (unseen[v] || 0) + 1;
  const values = Object.keys(total).filter(k => k !== JOKER).map(Number).sort((a, b) => a - b);
  if (total[JOKER]) values.push(JOKER); // jokers last
  return values.map(v => ({ v, total: total[v], left: unseen[v] || 0 }));
}
