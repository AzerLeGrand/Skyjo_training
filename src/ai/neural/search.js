/**
 * Move evaluation of the neural AI: one turn of look-ahead, then the network.
 *
 * For each possible move of the current decision, the AI computes the probability of winning
 * the game once its turn is over:
 *   - when the move depends on chance (the card drawn, a face-down card revealed or replaced),
 *     it averages over every possible value, weighted by the number of unseen cards of that
 *     value (every unseen card is equally likely to be anywhere unseen);
 *   - "draw" is worth the average, over the card drawn, of the best move with that card;
 *   - the position reached is evaluated by the network, except when the move ends the round
 *     (the opponent had closed): the round is then scored exactly over the possible values of
 *     the face-down cards (all combinations when few are left, random samples otherwise), and
 *     the network only evaluates the totals if the game goes on.
 * The AI only uses what its player sees: face-down cards are never read.
 *
 * Pure module, shared by Node and the browser.
 */
import {
  fromView, clonePosition, contextFor, HIDDEN, GONE, VALUE0,
  hiddenReps, visibleSlots, placeCard, discardAndReveal, drawCardOf, reshuffle, endMyTurn
} from './position.js';
import { encoderSpec, encodePosition, encodeRoundOver, newInputs } from './encode.js';
import { forward, checkEncoder, preActivation, preActivationDelta, deltaCost, fromPreActivation } from './net.js';

/**
 * @param {object} model - parsed model (net.js).
 * @param {object} opts
 * @param {() => number} opts.rng - for the random samples of the round end.
 * @param {number} opts.roundEndSamples - samples when many face-down cards are left at the round end.
 * @param {number} opts.roundEndExact - up to this many face-down cards, every combination is scored.
 * @param {string} [opts.objective] - what the AI maximizes (OBJECTIVES), default roundDiff.
 * @param {number} [opts.winWeight] - weight of the game in the mixed objective, in round points.
 * @param {boolean} [opts.incremental] - false: always compute the first layer from scratch (tests).
 */
const MAX_DELTAS = 200;

/**
 * What the AI maximizes:
 *   win       probability of winning the game (network "win" output)
 *   roundDiff round points, opponent's score - mine (network "roundDiff" output)
 *   mixed     roundDiff + winWeight * (2 * win - 1): round points, plus up to winWeight points
 *             for the game (closing to win the game, avoiding a round that loses it...)
 */
export const OBJECTIVES = ['win', 'roundDiff', 'mixed'];

export function createSearch(model, opts) {
  const { rng, roundEndSamples, roundEndExact } = opts;
  const incremental = opts.incremental !== false;
  const objective = opts.objective || 'roundDiff';
  const winWeight = opts.winWeight ?? 0;
  if (!OBJECTIVES.includes(objective)) throw new TypeError('createSearch: objective must be one of ' + OBJECTIVES.join(', '));
  /** Value of a move from a win probability and round points (see OBJECTIVES). */
  const valueOf = (win, diff) => objective === 'win' ? win : objective === 'roundDiff' ? diff : diff + winWeight * (2 * win - 1);
  if (typeof rng !== 'function') throw new TypeError('createSearch: rng required');
  if (!(Number.isInteger(roundEndSamples) && roundEndSamples >= 1)) throw new TypeError('createSearch: roundEndSamples must be an integer >= 1');
  if (!(Number.isInteger(roundEndExact) && roundEndExact >= 0)) throw new TypeError('createSearch: roundEndExact must be an integer >= 0');
  const checked = new WeakSet(); // rules objects already checked against the model
  let inputs = null;       // round-over evaluations
  let cur = null, prev = null; // in-round evaluations: current and previous inputs
  let havePrev = false;
  let deltas = 0;          // incremental updates since the last full computation
  const pre = new Float64Array(model.layers[0].nOut); // first layer of the previous position
  let evals = 0;
  let roundOverCache = new Map();

  function prepare(rules) {
    if (checked.has(rules)) return;
    const spec = encoderSpec(rules);
    checkEncoder(model, spec);
    inputs = newInputs(spec);
    cur = newInputs(spec);
    prev = newInputs(spec);
    havePrev = false;
    roundOverCache = new Map();
    checked.add(rules);
  }

  /**
   * Network outputs for my afterstate. Consecutive positions of the search differ in a few inputs:
   * the first layer is then updated from the previous one instead of recomputed (exactly the
   * same result up to rounding; a full computation every MAX_DELTAS updates bounds the drift).
   */
  function netOutputs(p) {
    evals++;
    encodePosition(p, cur);
    const full = cur.cats.length + cur.dense.length; // cost of a full first layer, in rows (at most)
    if (incremental && havePrev && deltas < MAX_DELTAS && deltaCost(prev, cur) < full) {
      preActivationDelta(model, pre, prev, cur);
      deltas++;
    } else {
      preActivation(model, cur, pre);
      havePrev = true;
      deltas = 0;
    }
    const t = prev; prev = cur; cur = t;
    return fromPreActivation(model, pre);
  }

  /** Value of my afterstate for the objective. */
  function netValue(p) {
    const o = netOutputs(p);
    return valueOf(o.win, o.roundDiff);
  }

  /** Network value of the totals between two rounds (cached). */
  function roundOverWin(ctx, a, b) {
    const key = a + ',' + b;
    let v = roundOverCache.get(key);
    if (v === undefined) {
      evals++;
      v = forward(model, encodeRoundOver(ctx, a, b, inputs)).win;
      roundOverCache.set(key, v);
    }
    return v;
  }

  // ---------------------------------------------------------------- end of round

  /** Points of a board whose face-down cards are filled (codes only, no HIDDEN left). */
  function boardScore(ctx, codes) {
    const rules = ctx.rules;
    const clear = rules.columnClear.enabled && rules.columnClear.atFinalCount;
    let t = 0;
    for (const idx of ctx.cols) {
      const c0 = codes[idx[0]];
      if (c0 === GONE) continue;
      let same = clear;
      let s = 0;
      for (const i of idx) {
        if (codes[i] !== c0) same = false;
        s += ctx.values[codes[i] - VALUE0];
      }
      if (!same) t += s;
    }
    return t;
  }

  /** Win value for me once both boards are complete (codes filled). */
  function outcome(p, mine, opp) {
    const ctx = p.ctx, rules = ctx.rules;
    const raw = [boardScore(ctx, mine), boardScore(ctx, opp)];
    const scores = raw.slice();
    const c = p.closer;
    const cp = rules.closerPenalty;
    if (c >= 0 && cp.enabled) {
      const strictlyBest = raw[c] < raw[1 - c];
      if (!strictlyBest && (!cp.onlyIfPositive || raw[c] > 0)) {
        const v = raw[c] * cp.factor;
        scores[c] = cp.rounding === 'up' ? Math.ceil(v) : Math.floor(v);
      }
    }
    const diff = scores[1] - scores[0];
    if (objective === 'roundDiff') return diff;
    const t0 = p.totals[0] + scores[0], t1 = p.totals[1] + scores[1];
    let win;
    if (Math.max(t0, t1) >= rules.endScore || p.round >= rules.guards.maxRounds) win = t0 < t1 ? 1 : t0 === t1 ? 0.5 : 0;
    else win = roundOverWin(ctx, t0, t1);
    return valueOf(win, diff);
  }

  /** Expected win value when my turn ended the round. */
  function roundEndValue(p) {
    const mine = Int16Array.from(p.mine), opp = Int16Array.from(p.opp);
    const slots = [];
    for (let i = 0; i < mine.length; i++) if (mine[i] === HIDDEN) slots.push([mine, i]);
    for (let i = 0; i < opp.length; i++) if (opp[i] === HIDDEN) slots.push([opp, i]);
    if (slots.length === 0) return outcome(p, mine, opp);
    const unseen = Int16Array.from(p.unseen);
    if (slots.length <= roundEndExact) {
      // Every combination of values, with its probability (drawn without replacement)
      const rec = (n, total) => {
        if (n === slots.length) return outcome(p, mine, opp);
        const [board, i] = slots[n];
        let s = 0;
        for (let k = 0; k < unseen.length; k++) {
          const c = unseen[k];
          if (c === 0) continue;
          unseen[k]--;
          board[i] = VALUE0 + k;
          s += c * rec(n + 1, total - 1);
          unseen[k]++;
        }
        board[i] = HIDDEN;
        return s / total;
      };
      return rec(0, p.unseenTotal);
    }
    // Random samples: the first face-down values of a shuffled pool of unseen cards
    const pool = [];
    for (let k = 0; k < unseen.length; k++) for (let j = 0; j < unseen[k]; j++) pool.push(k);
    let s = 0;
    for (let n = 0; n < roundEndSamples; n++) {
      for (let j = 0; j < slots.length; j++) {
        const r = j + Math.floor(rng() * (pool.length - j));
        const tmp = pool[j]; pool[j] = pool[r]; pool[r] = tmp;
        const [board, i] = slots[j];
        board[i] = VALUE0 + pool[j];
      }
      s += outcome(p, mine, opp);
    }
    return s / roundEndSamples;
  }

  // ---------------------------------------------------------------- moves

  /** Value of my position p (mutated) once my move is played. */
  function afterValue(p) {
    if (endMyTurn(p)) return roundEndValue(p);
    return netValue(p);
  }

  /** Average of fn(k) over the value k of an unseen card. */
  function chance(p, fn) {
    let s = 0;
    for (let k = 0; k < p.unseen.length; k++) if (p.unseen[k] > 0) s += p.unseen[k] * fn(k);
    return s / p.unseenTotal;
  }

  /** Put card k on my slot i. */
  function qPlace(base, i, k) {
    if (base.mine[i] === HIDDEN) {
      return chance(base, (x) => { const p = clonePosition(base); placeCard(p, i, k, x); return afterValue(p); });
    }
    const p = clonePosition(base);
    placeCard(p, i, k, -1);
    return afterValue(p);
  }

  /** Discard card k and reveal my slot i (null: no face-down card left). */
  function qReveal(base, k, i) {
    if (i === null) {
      const p = clonePosition(base);
      discardAndReveal(p, k, null, -1);
      return afterValue(p);
    }
    return chance(base, (y) => { const p = clonePosition(base); discardAndReveal(p, k, i, y); return afterValue(p); });
  }

  /** Moves after a draw of card k, with their values (base: card k already drawn). */
  function drawnMoves(base, k) {
    const out = [];
    const reps = hiddenReps(base.ctx, base.mine);
    for (const i of [...visibleSlots(base.mine), ...reps]) {
      out.push({ action: { type: 'swapDrawn', pos: i }, value: qPlace(base, i, k) });
    }
    if (reps.length === 0) out.push({ action: { type: 'discardDrawn', pos: null }, value: qReveal(base, k, null) });
    for (const i of reps) out.push({ action: { type: 'discardDrawn', pos: i }, value: qReveal(base, k, i) });
    return out;
  }

  /** Value of drawing: average over the card drawn of its best move. Null if no card can be drawn. */
  function qDraw(base) {
    let d = base;
    if (d.deckSize <= 0) {
      d = clonePosition(base);
      if (!reshuffle(d)) return null;
    }
    return chance(d, (k) => {
      const p = clonePosition(d);
      drawCardOf(p, k);
      let best = -Infinity;
      for (const m of drawnMoves(p, k)) if (m.value > best) best = m.value;
      return best;
    });
  }

  /**
   * Evaluate every move of the current decision of the view's player.
   * @param {object} view - player view, this player to move (step "choose" or "drawn").
   * @returns {{ candidates: {action: object, value: number}[], evals: number }}
   *   candidates sorted best first; value = probability of winning the game.
   */
  function evaluate(view) {
    if (view.phase !== 'turn' || view.current !== view.you) throw new Error('Neural AI asked to play out of turn');
    prepare(view.rules);
    evals = 0;
    havePrev = false;
    const base = fromView(view);
    let cands;
    if (view.step === 'choose') {
      cands = [];
      if (base.top >= 0) {
        for (const i of [...visibleSlots(base.mine), ...hiddenReps(base.ctx, base.mine)]) {
          cands.push({ action: { type: 'takeDiscard', pos: i }, value: qPlace(base, i, base.top) });
        }
      }
      const v = qDraw(base);
      if (v !== null || cands.length === 0) cands.push({ action: { type: 'draw' }, value: v ?? 0 });
    } else if (view.step === 'drawn') {
      cands = drawnMoves(base, contextFor(view.rules).index.get(view.drawn));
    } else {
      throw new Error('Neural AI: unknown step ' + view.step);
    }
    cands.sort((a, b) => b.value - a.value);
    return { candidates: cands, evals };
  }

  /**
   * Network outputs { win, roundDiff } for the position of a view right after its player's turn
   * (opponent to move), or for the totals when the round is over (roundDiff: 0). Used to record
   * the training data.
   */
  function valueOfView(view) {
    prepare(view.rules);
    if (view.phase === 'roundOver') {
      const me = view.you;
      return { win: roundOverWin(contextFor(view.rules), view.totals[me], view.totals[1 - me]), roundDiff: 0 };
    }
    const o = netOutputs(fromView(view));
    return { win: o.win, roundDiff: o.roundDiff };
  }

  return { evaluate, valueOfView };
}
