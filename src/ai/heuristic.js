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
import { deckMean } from '../shared/deck.js';
import { colSlots, hiddenCount, visibleSum, clearColumns, hiddenSlots } from '../shared/board.js';
import { shuffle } from '../shared/rng.js';
import { adaptView } from './adapt.js';

/** Estimated value of a slot: real value if visible, deck mean if hidden. */
function slotEst(s, ev) { return s.up ? s.v : ev; }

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
  const cands = [];
  const colHasC = new Array(cols.length).fill(false);

  for (let col = 0; col < cols.length; col++) {
    const idx = cols[col];
    let anyGone = false, eqCount = 0, firstEq = -1;
    for (const i of idx) {
      const s = board[i];
      if (s.gone) anyGone = true;
      else if (s.up && s.v === c) { colHasC[col] = true; }
      if (s.up && s.v === c) { eqCount++; if (firstEq < 0) firstEq = i; }
    }
    if (anyGone) continue;

    // 1) Completing a column: two visible c + one other slot
    if (st.colMode !== 'never' && eqCount === 2) {
      let third = -1;
      for (const i of idx) if (!(board[i].up && board[i].v === c)) { third = i; break; }
      const gain = 2 * c + slotEst(board[third], ev); // whole column disappears
      if (gain > 0) cands.push({ pos: third, gain, kind: 'complete' });
    }

    // 2) Chasing: one visible c in the column, build a pair
    if (st.colMode === 'chase' && eqCount === 1 && c >= st.chaseMin) {
      let bestI = -1, bestVal = 0;
      for (const i of idx) {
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
  const pairPenalty = st.colMode !== 'never';
  for (let i = 0; i < board.length; i++) {
    const s = board[i];
    if (s.gone || !s.up) continue;
    let gain = s.v - c;
    if (pairPenalty) {
      const col = cols[Math.floor(i / rows)];
      for (const j of col) {
        const t = board[j];
        if (j !== i && !t.gone && t.up && t.v === s.v) { gain -= st.chaseBonus; break; }
      }
    }
    const ok = opts.lastTurn ? gain > 0 : gain >= st.minSwapGain;
    if (ok) cands.push({ pos: i, gain, kind: 'swapVisible' });
  }

  // 4) Replacing a hidden card (prefer a column already holding c)
  if (opts.lastTurn ? c < ev : c <= opts.hiddenLimit) {
    let pos = -1, firstHidden = -1;
    for (let i = 0; i < board.length; i++) {
      const s = board[i];
      if (s.gone || s.up) continue;
      if (firstHidden < 0) firstHidden = i;
      if (colHasC[Math.floor(i / rows)]) { pos = i; break; }
    }
    if (pos < 0) pos = firstHidden;
    if (pos >= 0) cands.push({ pos, gain: ev - c, kind: 'swapHidden' });
  }

  cands.sort((a, b) => b.gain - a.gain);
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
      return botFor(a.mirror).decide(a.view);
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
  const stats = { denials: 0 };

  function mean(rules) {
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
    /** Next action for the turn step shown in the view. */
    decide(view) {
      if (view.phase !== 'turn' || view.current !== view.you) throw new Error('Bot asked to play out of turn');
      if (view.step === 'choose') return decideChoose(view);
      if (view.step === 'drawn') return decideDrawn(view);
      throw new Error('Unknown turn step: ' + view.step);
    }
  };
}
