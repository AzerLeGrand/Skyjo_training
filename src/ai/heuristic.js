/**
 * Parameterized heuristic bot, ported from legacy/engine.js.
 * It decides from a player view only (see getView in shared/rules.js): it never sees
 * hidden cards. Unknown cards are estimated by the mean value of the full deck.
 *
 * Usage:
 *   const bot = createHeuristicBot(strategy, { rng, opponentModel });
 *   bot.chooseInitialReveals(view) -> [pos, ...]
 *   bot.decide(view)               -> action for applyAction()
 *
 * opponentModel: strategy assumed for the opponent by the denial rule
 * (legacy/engine.js used the opponent's real strategy; against a human it is a guess).
 */
import { deckMean, deckCounts } from '../shared/deck.js';
import { colSlots, hiddenCount, visibleSum, clearColumns, hiddenSlots, points } from '../shared/board.js';
import { shuffle } from '../shared/rng.js';
import { adaptView, adaptValue } from './adapt.js';

/** Total points and number of cards of a rules' full deck (cached, rules objects are frozen). */
const deckTotals = new WeakMap();
function deckTotalOf(rules) {
  let t = deckTotals.get(rules);
  if (!t) {
    let sum = 0, n = 0;
    for (const [v, k] of Object.entries(deckCounts(rules))) {
      sum += points(Number.isNaN(Number(v)) ? v : Number(v), rules) * k;
      n += k;
    }
    t = { sum, n };
    deckTotals.set(rules, t);
  }
  return t;
}

/**
 * Card counting: mean points of the cards a player has not seen yet (full deck minus every
 * face-up card, the whole discard pile and the drawn card). Only public information is used.
 * Falls back to the deck mean when the view holds no unseen card.
 * @param {object} view - real (not adapted) view; its discard pile must be complete.
 */
export function unseenMean(view) {
  const rules = view.rules;
  const t = deckTotalOf(rules);
  let sum = t.sum, n = t.n;
  for (const board of view.boards) {
    for (const s of board) if (s.up && !s.gone) { sum -= points(s.v, rules); n--; }
  }
  for (const v of view.discard) { sum -= points(v, rules); n--; }
  if (view.drawn !== null && view.drawn !== undefined) { sum -= points(view.drawn, rules); n--; }
  return n > 0 ? sum / n : t.sum / t.n;
}

/** Estimated value of a slot: real value if visible, deck mean if hidden. */
function slotEst(s, ev) { return s.up ? s.v : ev; }

/** Reused scratch array of placements() (one call at a time: modules are single-threaded). */
let colHasCBuffer = [];

/** Column slot indexes per rules object (cached: placements() is the hot path of rollouts). */
const columnCache = new WeakMap();
function columnsOf(rules) {
  let cols = columnCache.get(rules);
  if (!cols) {
    cols = [];
    for (let col = 0; col < rules.columns; col++) cols.push(colSlots(rules, col));
    columnCache.set(rules, cols);
  }
  return cols;
}

/**
 * Enumerate placements of card c on the board, each with an estimated gain
 * (points saved on the expected final score, plus strategic bonuses), best first.
 * opts.hiddenLimit: max value allowed onto a hidden slot.
 * opts.lastTurn: final turn after the opponent closed — accept any positive gain.
 * Written with plain loops for speed; candidate order is the one of legacy/engine.js
 * (columns, then visible slots, then hidden slot; stable sort by gain).
 */
export function placements(rules, ev, board, c, st, opts) {
  const cols = columnsOf(rules);
  const rows = rules.rows;
  const nCols = cols.length;
  const cands = [];
  const colHasC = colHasCBuffer.length >= nCols ? colHasCBuffer : (colHasCBuffer = new Array(nCols));
  const colMode = st.colMode;

  for (let col = 0; col < nCols; col++) {
    const idx = cols[col];
    colHasC[col] = false;
    let anyGone = false, eqCount = 0, firstEq = -1;
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k];
      const s = board[i];
      const eq = s.up && s.v === c;
      if (s.gone) anyGone = true;
      else if (eq) colHasC[col] = true;
      if (eq) { eqCount++; if (firstEq < 0) firstEq = i; }
    }
    if (anyGone) continue;

    // 1) Completing a column: two visible c + one other slot
    if (colMode !== 'never' && eqCount === 2) {
      let third = -1;
      for (let k = 0; k < idx.length; k++) { const i = idx[k]; if (!(board[i].up && board[i].v === c)) { third = i; break; } }
      const gain = 2 * c + slotEst(board[third], ev); // whole column disappears
      if (gain > 0) cands.push({ pos: third, gain, kind: 'complete' });
    }

    // 2) Chasing: one visible c in the column, build a pair
    if (colMode === 'chase' && eqCount === 1 && c >= st.chaseMin) {
      let bestI = -1, bestVal = 0;
      for (let k = 0; k < idx.length; k++) {
        const i = idx[k];
        if (i === firstEq) continue;
        const s = board[i];
        if (s.up && s.v === c) continue;
        const val = slotEst(s, ev);
        if (bestI < 0 || val > bestVal) { bestI = i; bestVal = val; }
      }
      if (bestI >= 0) cands.push({ pos: bestI, gain: bestVal - c + st.chaseBonus, kind: 'chase' });
    }
  }

  // 3) Replacing a visible card (chaseBonus also penalizes breaking a visible pair)
  const pairPenalty = colMode !== 'never';
  const lastTurn = opts.lastTurn;
  const minGain = st.minSwapGain;
  for (let i = 0; i < board.length; i++) {
    const s = board[i];
    if (s.gone || !s.up) continue;
    let gain = s.v - c;
    if (pairPenalty) {
      const col = cols[(i / rows) | 0];
      for (let k = 0; k < col.length; k++) {
        const j = col[k];
        const t = board[j];
        if (j !== i && !t.gone && t.up && t.v === s.v) { gain -= st.chaseBonus; break; }
      }
    }
    if (lastTurn ? gain > 0 : gain >= minGain) cands.push({ pos: i, gain, kind: 'swapVisible' });
  }

  // 4) Replacing a hidden card (prefer a column already holding c)
  if (lastTurn ? c < ev : c <= opts.hiddenLimit) {
    let pos = -1, firstHidden = -1;
    for (let i = 0; i < board.length; i++) {
      const s = board[i];
      if (s.gone || s.up) continue;
      if (firstHidden < 0) firstHidden = i;
      if (colHasC[(i / rows) | 0]) { pos = i; break; }
    }
    if (pos < 0) pos = firstHidden;
    if (pos >= 0) cands.push({ pos, gain: ev - c, kind: 'swapHidden' });
  }

  // Stable insertion sort by gain, best first (few candidates: faster than Array.sort)
  for (let i = 1; i < cands.length; i++) {
    const x = cands[i];
    let j = i - 1;
    while (j >= 0 && cands[j].gain < x.gain) { cands[j + 1] = cands[j]; j--; }
    cands[j + 1] = x;
  }
  return cands;
}

/**
 * Board score after putting c on pos, columns cleared.
 * Only called when pos is the last hidden slot, so every other value is known.
 */
function scoreIfSwap(rules, board, c, pos) {
  const copy = board.map(s => ({ v: s.v, up: s.up, gone: s.gone }));
  copy[pos] = { v: c, up: true, gone: false };
  clearColumns(rules, copy, []);
  return copy.reduce((t, s) => t + (s.gone ? 0 : s.v), 0);
}

/** A swap closes the round when it hits the last hidden slot. */
function wouldClose(board, pos) {
  return !board[pos].up && hiddenCount(board) === 1;
}

/**
 * Create a heuristic bot. It plays every game mode through adaptView() (see adapt.js):
 * a mode with jokers or where the highest total wins is seen as a classic game.
 * @param {object} st - validated strategy.
 * @param {{ rng: () => number, opponentModel?: object }} opts
 */
export function createHeuristicBot(st, opts) {
  const plain = createClassicBot(st, opts);
  let mirrored = null; // bot for the "highest total wins" modes, created when first needed
  const botFor = (mirror) => {
    if (!mirror) return plain;
    if (!mirrored) {
      mirrored = createClassicBot({ ...st, colMode: 'never' },
        { ...opts, opponentModel: { ...(opts.opponentModel || st), colMode: 'never' } });
    }
    return mirrored;
  };
  return {
    strategy: st,
    stats: plain.stats,
    chooseInitialReveals(view) { return plain.chooseInitialReveals(view); },
    decide(view) {
      const a = adaptView(view);
      // Card counting reads the real view (the adapted one keeps only the top of the discard)
      const ev = st.countCards ? adaptValue(view.rules, unseenMean(view)) : null;
      return botFor(a.mirror).decide(a.view, ev);
    }
  };
}

/** Heuristic bot for a classic view (lowest total wins, no joker). */
function createClassicBot(st, opts) {
  if (!st) throw new TypeError('createHeuristicBot: strategy required');
  if (!opts || typeof opts.rng !== 'function') throw new TypeError('createHeuristicBot: rng required');
  const rng = opts.rng;
  const opponentModel = opts.opponentModel || st;
  let ev = null; // deck mean, computed once per rules object
  let evRules = null;
  let decisionEv = null; // card-counting estimate for the current decision (countCards), else null
  const stats = { denials: 0 };

  /** Estimated value of an unknown card: counted mean if available, else the deck mean. */
  function mean(rules) {
    if (decisionEv !== null) return decisionEv;
    if (evRules !== rules) { ev = deckMean(rules); evRules = rules; }
    return ev;
  }

  /** Is closing acceptable with a final score of myScore? */
  function closeOK(view, myScore) {
    if (view.closer !== null) return true; // round already ending
    if (st.closeMode === 'always') return true;
    if (myScore <= 0) return true;         // no doubling on non-positive scores
    const opp = view.boards[1 - view.you];
    const oppEst = visibleSum(opp) + hiddenCount(opp) * mean(view.rules);
    return myScore + st.closeMargin <= oppEst;
  }

  /** Opponent's estimated gain if card c sits on top of the discard pile. */
  function oppGainFromDiscard(view, c) {
    const opp = view.boards[1 - view.you];
    const cands = placements(view.rules, mean(view.rules), opp, c, opponentModel,
      { hiddenLimit: opponentModel.discardMax, lastTurn: false });
    return cands.length ? cands[0].gain : 0;
  }

  /** First candidate that does not close the round unsafely. */
  function firstSafe(view, board, c, cands) {
    for (const cand of cands) {
      if (wouldClose(board, cand.pos) && !closeOK(view, scoreIfSwap(view.rules, board, c, cand.pos))) continue;
      return cand;
    }
    return null;
  }

  function decideChoose(view) {
    const board = view.boards[view.you];
    const lastTurn = view.closer !== null;
    const top = view.discard[view.discard.length - 1];
    if (top !== undefined) {
      const cands = placements(view.rules, mean(view.rules), board, top, st, { hiddenLimit: st.discardMax, lastTurn });
      const cand = firstSafe(view, board, top, cands);
      if (cand) return { type: 'takeDiscard', pos: cand.pos };
    }
    return { type: 'draw' };
  }

  function decideDrawn(view) {
    const rules = view.rules;
    const ev = mean(rules);
    const board = view.boards[view.you];
    const lastTurn = view.closer !== null;
    const c = view.drawn;

    const cands = placements(rules, ev, board, c, st, { hiddenLimit: st.drawKeepMax, lastTurn });
    const cand = firstSafe(view, board, c, cands);
    if (cand) return { type: 'swapDrawn', pos: cand.pos };

    // No placement wanted: denial check before discarding
    if (st.deny && !lastTurn) {
      const oppGain = oppGainFromDiscard(view, c);
      if (oppGain >= st.denyMinGain) {
        const any = placements(rules, ev, board, c, { ...st, minSwapGain: -Infinity },
          { hiddenLimit: Infinity, lastTurn: false });
        const keep = firstSafe(view, board, c, any);
        if (keep && -keep.gain < oppGain * st.denyMaxCostRatio) {
          stats.denials++;
          return { type: 'swapDrawn', pos: keep.pos };
        }
      }
    }

    // Discard and reveal a random hidden card (random to stay neutral)
    const hidden = hiddenSlots(board);
    const pos = hidden.length ? hidden[Math.floor(rng() * hidden.length)] : -1;
    if (pos < 0) return { type: 'discardDrawn', pos: null };

    if (hidden.length === 1 && !lastTurn) {
      // Revealing closes the round. In safe mode, check the risk with the expected value.
      const est = visibleSum(board) + ev;
      if (!closeOK(view, est)) {
        // Avoid closing: put the drawn card on the visible card where it hurts least
        let best = null;
        for (let i = 0; i < board.length; i++) {
          const s = board[i];
          if (s.gone || !s.up) continue;
          const gain = s.v - c;
          if (!best || gain > best.gain) best = { i, gain };
        }
        if (best && best.gain >= -st.maxSacrifice) return { type: 'swapDrawn', pos: best.i };
      }
    }
    return { type: 'discardDrawn', pos };
  }

  return {
    strategy: st,
    stats,
    /** Random initial reveals, drawn like legacy/engine.js. */
    chooseInitialReveals(view) {
      const n = view.boards[view.you].length;
      const order = shuffle([...Array(n).keys()], rng);
      return order.slice(0, view.rules.initialReveals);
    },
    /**
     * Next action for the turn step shown in the view.
     * @param {object} view - classic view.
     * @param {number|null} [countedEv] - mean of the unseen cards (card counting), null = deck mean.
     */
    decide(view, countedEv = null) {
      decisionEv = countedEv;
      if (view.phase !== 'turn' || view.current !== view.you) throw new Error('Bot asked to play out of turn');
      if (view.step === 'choose') return decideChoose(view);
      if (view.step === 'drawn') return decideDrawn(view);
      throw new Error('Unknown turn step: ' + view.step);
    }
  };
}
