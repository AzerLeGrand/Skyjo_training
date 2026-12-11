/**
 * Training aids (solo only): advice text, end-of-round review, card counter.
 */
import { unseenPool, canonicalAction } from '/ai/montecarlo.js';
import { deckCounts } from '/shared/deck.js';
import { JOKER } from '/shared/board.js';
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

/**
 * Re-evaluate the decisions of a round.
 * @param {object} analyzer - AI client (analyze(levelId, view, budget, extra)).
 * @param {object} cfg
 * @param {object[]} decisions - [{ round, turn, view, action }]
 * @param {(done: number, total: number) => void} onProgress
 * @returns {Promise<{ items: object[], cost: number, moves: number }>} items sorted by cost, highest first.
 */
export async function reviewDecisions(analyzer, cfg, decisions, onProgress) {
  const { level, minWorlds, maxWorlds, thinkMs, minCost, zScore } = cfg.ai.review;
  const items = [];
  let cost = 0;
  for (let i = 0; i < decisions.length; i++) {
    const d = decisions[i];
    const res = await analyzer.analyze(level, d.view, { minWorlds, maxWorlds, thinkMs, keepSamples: true }, [d.action]);
    const chosen = canonicalAction(d.view, d.action);
    const mine = res.candidates.find(c => c.action.type === chosen.type && (c.action.pos ?? null) === (chosen.pos ?? null));
    const best = res.candidates[0];
    const c = mine ? significantCost(best, mine, minCost, zScore) : 0;
    cost += c;
    items.push({
      turn: d.turn,
      cost: c,
      chose: adviceText(d.view, d.action),
      best: adviceText(d.view, best.action),
      same: !mine || c === 0
    });
    onProgress(i + 1, decisions.length);
  }
  items.sort((a, b) => b.cost - a.cost);
  return { items, cost, moves: decisions.length };
}

/** Text lines for the costliest moves of a review. */
export function reviewLines(review, topMoves) {
  return review.items.filter(it => it.cost > 0).slice(0, topMoves).map(it =>
    t('reviewLine', { turn: it.turn, chose: it.chose, best: it.best, cost: num(it.cost) }));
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
