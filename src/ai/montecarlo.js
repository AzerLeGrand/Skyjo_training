/**
 * Monte-Carlo AI (flat Monte-Carlo with determinization).
 *
 * For a decision, the AI:
 *   1. lists its candidate actions (equivalent ones merged, see candidates());
 *   2. repeatedly samples a "world": the unknown cards (both players' hidden cards and
 *      the draw pile) are drawn at random from the cards not seen yet, i.e. the full deck
 *      minus every face-up card, the discard pile and the drawn card;
 *   3. in each world, plays every candidate then finishes the round with heuristic
 *      bots for both players (the rollout policy) and records the round result;
 *   4. keeps the candidate with the best average result.
 * The same worlds are used for every candidate, which makes the comparison fairer.
 *
 * The AI only reads a player view (getView): it never sees hidden cards.
 * Pure module: runs in Node (benchmark) and in a browser Web Worker (solo game).
 */
import { applyAction } from '../shared/rules.js';
import { deckCounts } from '../shared/deck.js';
import { colSlots, hiddenCount, cloneBoard, JOKER } from '../shared/board.js';
import { shuffle } from '../shared/rng.js';
import { createHeuristicBot } from './heuristic.js';
import { adaptView } from './adapt.js';

export const OBJECTIVES = ['scoreDiff', 'gameAware'];

const now = () => globalThis.performance.now();

// ------------------------------------------------------------------ knowledge

/**
 * Cards not seen yet, as a flat array of values.
 * Removed columns are not counted on the board: their cards are already in the discard pile.
 */
export function unseenPool(view) {
  const counts = deckCounts(view.rules);
  const take = (v) => {
    if (!(v in counts) || counts[v] <= 0) throw new Error('Inconsistent view: too many cards of value ' + v);
    counts[v]--;
  };
  for (const board of view.boards) for (const s of board) if (s.up && !s.gone) take(s.v);
  for (const v of view.discard) take(v);
  if (view.drawn !== null) take(view.drawn);
  const pool = [];
  for (const [v, n] of Object.entries(counts)) {
    const card = v === JOKER ? JOKER : Number(v);
    for (let i = 0; i < n; i++) pool.push(card);
  }
  const unknown = hiddenCount(view.boards[0]) + hiddenCount(view.boards[1]) + view.deckSize;
  if (pool.length !== unknown) throw new Error(`Inconsistent view: ${pool.length} unseen cards for ${unknown} unknown slots`);
  return pool;
}

// ------------------------------------------------------------------ candidates

/**
 * Slots worth trying for card c: one hidden slot per column (hidden slots of a column
 * are interchangeable), and visible slots that are worse than c or sit in a column
 * already holding c (column building).
 */
function usefulSlots(rules, board, c) {
  const out = [];
  for (let col = 0; col < rules.columns; col++) {
    const idx = colSlots(rules, col);
    if (idx.some(i => board[i].gone)) continue;
    const colHasC = idx.some(i => board[i].up && board[i].v === c);
    let hiddenTaken = false;
    for (const i of idx) {
      const s = board[i];
      if (!s.up) {
        if (!hiddenTaken) { out.push(i); hiddenTaken = true; }
      } else if (s.v > c || (colHasC && s.v !== c)) {
        out.push(i);
      }
    }
  }
  return out;
}

/** One hidden slot per column, for "discard and reveal". */
function revealSlots(rules, board) {
  const out = [];
  for (let col = 0; col < rules.columns; col++) {
    const i = colSlots(rules, col).find(j => !board[j].gone && !board[j].up);
    if (i !== undefined) out.push(i);
  }
  return out;
}

/**
 * Candidate actions for the current turn step of the view's player.
 * The pruning compares card values, so it works on the view adapted to a classic game
 * (see adapt.js); the actions (slot positions) are the same in the real game.
 */
export function candidates(realView) {
  const view = adaptView(realView).view;
  const rules = view.rules;
  const board = view.boards[view.you];
  const out = [];
  if (view.step === 'choose') {
    const top = view.discard[view.discard.length - 1];
    if (top !== undefined) for (const pos of usefulSlots(rules, board, top)) out.push({ type: 'takeDiscard', pos });
    out.push({ type: 'draw' });
  } else if (view.step === 'drawn') {
    const slots = usefulSlots(rules, board, view.drawn);
    // With one hidden card left, any other move closes the round: also consider putting
    // the drawn card on any visible card (a sacrifice that keeps the round open).
    if (view.closer === null && hiddenCount(board) === 1) {
      for (let i = 0; i < board.length; i++) if (board[i].up && !board[i].gone && !slots.includes(i)) slots.push(i);
    }
    for (const pos of slots) out.push({ type: 'swapDrawn', pos });
    const reveal = revealSlots(rules, board);
    if (reveal.length === 0) out.push({ type: 'discardDrawn', pos: null });
    for (const pos of reveal) out.push({ type: 'discardDrawn', pos });
  } else {
    throw new Error('candidates: unknown step ' + view.step);
  }
  return out;
}

/** Same action with a hidden slot replaced by its column's representative (first hidden slot). */
export function canonicalAction(view, action) {
  if (action.pos === null || action.pos === undefined) return { ...action };
  const board = view.boards[view.you];
  const s = board[action.pos];
  if (!s || s.up || s.gone) return { ...action };
  const col = Math.floor(action.pos / view.rules.rows);
  const rep = colSlots(view.rules, col).find(j => !board[j].gone && !board[j].up);
  return { ...action, pos: rep };
}

const sameAction = (a, b) => a.type === b.type && (a.pos ?? null) === (b.pos ?? null);

// ------------------------------------------------------------------ worlds

/** Build a full game state from a view, filling unknown cards with a random sample. */
function buildWorld(view, pool, rng) {
  const sample = shuffle(pool.slice(), rng);
  let k = 0;
  const boards = view.boards.map(b => b.map(s => (s.up || s.gone)
    ? { v: s.v, up: s.up, gone: s.gone }
    : { v: sample[k++], up: false, gone: false }));
  return {
    rules: view.rules,
    rng,
    phase: 'turn',
    round: view.round,
    totals: view.totals.slice(),
    history: [],
    boards,
    deck: sample.slice(k),
    discard: view.discard.slice(),
    current: view.current,
    step: view.step,
    drawn: view.drawn,
    closer: view.closer,
    // 2 players: once someone has closed, the player to move has exactly one turn left
    finalTurnsLeft: view.closer !== null ? 1 : -1,
    turnsPlayed: 0,
    starter: view.starter,
    revealsDone: view.revealsDone.slice(),
    roundColumns: [0, 0],
    reshuffles: 0,
    stalled: false,
    guardHit: false,
    lastAction: null,
    winner: null
  };
}

function cloneWorld(w) {
  return {
    ...w,
    totals: w.totals.slice(),
    history: [],
    boards: [cloneBoard(w.boards[0]), cloneBoard(w.boards[1])],
    deck: w.deck.slice(),
    discard: w.discard.slice(),
    roundColumns: [0, 0]
  };
}

/**
 * Lightweight view over a sampled world, for the rollout bots. It exposes the raw boards:
 * acceptable only because the heuristic bots never read the value of a face-down card
 * and every value here is a sample anyway.
 */
function rawView(w, p) {
  return {
    rules: w.rules, you: p, phase: w.phase, current: w.current, step: w.step,
    boards: w.boards, discard: w.discard, drawn: w.drawn, closer: w.closer
  };
}

// ------------------------------------------------------------------ AI

/**
 * Validate Monte-Carlo settings.
 * @param {object} mc - { objective, gameAwareWeight }
 */
export function validateMonteCarlo(mc, path, ConfigError) {
  if (!mc || typeof mc !== 'object') throw new ConfigError(`Invalid config "${path}": expected an object`);
  if (!OBJECTIVES.includes(mc.objective)) {
    throw new ConfigError(`Invalid config "${path}.objective": expected one of ${OBJECTIVES.join(', ')}`);
  }
  if (typeof mc.gameAwareWeight !== 'number' || mc.gameAwareWeight < 0) {
    throw new ConfigError(`Invalid config "${path}.gameAwareWeight": expected a number >= 0`);
  }
  if (typeof mc.switchZ !== 'number' || mc.switchZ < 0) {
    throw new ConfigError(`Invalid config "${path}.switchZ": expected a number >= 0`);
  }
  const optNum = (k, min) => {
    if (mc[k] !== undefined && !(typeof mc[k] === 'number' && mc[k] >= min)) {
      throw new ConfigError(`Invalid config "${path}.${k}": expected a number >= ${min}`);
    }
  };
  optNum('pruneZ', 0);
  optNum('pruneBatch', 1);
  optNum('pruneTolerance', 0);
  optNum('switchMargin', 0);
  if (mc.pruneBatch !== undefined && !Number.isInteger(mc.pruneBatch)) {
    throw new ConfigError(`Invalid config "${path}.pruneBatch": expected an integer >= 1`);
  }
  return mc;
}

/**
 * Create a Monte-Carlo AI.
 * @param {object} opts
 * @param {() => number} opts.rng
 * @param {object} opts.rolloutSelf - heuristic strategy used for the AI in rollouts.
 * @param {object} opts.rolloutOpponent - heuristic strategy assumed for the opponent.
 * @param {string} opts.objective - 'scoreDiff' | 'gameAware'.
 * @param {number} opts.gameAwareWeight - bonus/malus when the round ends the game (gameAware).
 * @param {number} opts.minWorlds - worlds always simulated, even past the time budget.
 * @param {number} opts.maxWorlds - upper bound on sampled worlds.
 * @param {number} opts.thinkMs - time budget per decision (Infinity for reproducible runs).
 * @param {number} opts.switchZ - the AI leaves the rollout policy's own move only when another
 *   move is better by more than switchZ standard errors (0 = always take the best average).
 * @param {number} [opts.switchMargin] - ... and by more than this many points on average: the
 *   simulations favour moves that suit the rollout policy's own habits, a bias that more worlds
 *   do not remove (0 = no minimum).
 * @param {number} [opts.pruneZ] - adaptive thinking: every pruneBatch worlds, a move that is
 *   worse than the best one by more than pruneZ standard errors is dropped, and the AI stops
 *   as soon as one move is left (0 = off: every move gets every world).
 * @param {number} [opts.pruneBatch] - worlds between two pruning checks.
 * @param {number} [opts.pruneTolerance] - a move is also dropped when it cannot beat the best
 *   one by more than this many points (pruneZ standard errors): equivalent moves stop early.
 */
export function createMonteCarloAI(opts) {
  const { rng, rolloutSelf, rolloutOpponent, objective, gameAwareWeight, minWorlds, maxWorlds, thinkMs } = opts;
  const switchZ = opts.switchZ ?? 0;
  const switchMargin = opts.switchMargin ?? 0;
  const pruneZ = opts.pruneZ ?? 0;
  const pruneBatch = opts.pruneBatch ?? 10;
  const pruneTolerance = opts.pruneTolerance ?? 0;
  if (typeof rng !== 'function') throw new TypeError('createMonteCarloAI: rng required');
  if (!rolloutSelf || !rolloutOpponent) throw new TypeError('createMonteCarloAI: rollout strategies required');
  if (!OBJECTIVES.includes(objective)) throw new TypeError('createMonteCarloAI: unknown objective');
  if (!(maxWorlds >= 1) || !(minWorlds >= 1) || !(thinkMs > 0)) throw new TypeError('createMonteCarloAI: invalid budget');

  // Rollout bots indexed by "is it the AI itself"
  const selfBot = createHeuristicBot(rolloutSelf, { rng, opponentModel: rolloutOpponent });
  const oppBot = createHeuristicBot(rolloutOpponent, { rng, opponentModel: rolloutSelf });
  const randomRevealer = createHeuristicBot(rolloutSelf, { rng });

  /** Play one candidate in a world, finish the round, return the value for player me. */
  function rollout(world, me, action, obj) {
    applyAction(world, me, action);
    while (world.phase === 'turn') {
      const p = world.current;
      const bot = p === me ? selfBot : oppBot;
      applyAction(world, p, bot.decide(rawView(world, p)));
    }
    const h = world.history[world.history.length - 1];
    let value = h.scores[1 - me] - h.scores[me];
    if (world.rules.goal === 'highest') value = -value; // the highest score wins
    if (obj === 'gameAware' && world.phase === 'gameOver') {
      value += gameAwareWeight * (world.winner === me ? 1 : world.winner === -1 ? 0 : -1);
    }
    return value;
  }

  /**
   * Evaluate every candidate of the current decision.
   * @param {object} view - player view (phase "turn", this player to move).
   * @param {object} [budget] - optional override { minWorlds, maxWorlds, thinkMs, keepSamples,
   *   noPrune, objective }.
   *   keepSamples: also return each candidate's value in every world (for paired comparisons).
   *   noPrune: every move gets every world. objective: value to use instead of the level's
   *   (the review needs plain round points).
   * @param {object[]} [extra] - actions to evaluate even if pruned (e.g. the move a player chose).
   * @returns {{ candidates: {action: object, mean: number}[], worlds: number, ms: number }}
   *          candidates sorted best first; mean = average (opponent score - my score),
   *          or (my score - opponent score) when the highest total wins.
   */
  function analyze(view, budget = {}, extra = []) {
    if (view.phase !== 'turn' || view.current !== view.you) throw new Error('AI asked to play out of turn');
    const minW = budget.minWorlds ?? minWorlds;
    const maxW = budget.maxWorlds ?? maxWorlds;
    const limit = budget.thinkMs ?? thinkMs;
    const cands = candidates(view);
    for (const a of extra) {
      const c = canonicalAction(view, a);
      if (!cands.some(x => sameAction(x, c))) cands.push(c);
    }
    const t0 = now();
    if (cands.length === 1) return { candidates: [{ action: cands[0], mean: 0 }], worlds: 0, ms: 0 };

    const pool = unseenPool(view);
    const sums = new Array(cands.length).fill(0);
    // Every value is kept when pruning (paired comparisons) or when the caller asks for it
    const prune = pruneZ > 0 && !budget.noPrune;
    const obj = budget.objective ?? objective;
    if (!OBJECTIVES.includes(obj)) throw new Error('analyze: unknown objective ' + obj);
    const samples = (budget.keepSamples || prune) ? cands.map(() => []) : null;
    const alive = cands.map(() => true);
    let aliveCount = cands.length;
    const counts = new Array(cands.length).fill(0);
    let n = 0;
    while (n < maxW && (n < minW || now() - t0 < limit) && aliveCount > 1) {
      const world = buildWorld(view, pool, rng);
      for (let i = 0; i < cands.length; i++) {
        if (!alive[i]) continue;
        const v = rollout(cloneWorld(world), view.you, cands[i], obj);
        sums[i] += v;
        counts[i]++;
        if (samples) samples[i].push(v);
      }
      n++;
      if (prune && n >= minW && n % pruneBatch === 0) aliveCount = pruneWorse(samples, sums, alive, n);
    }
    // A move dropped early keeps the mean of its own worlds; it ranks below the survivors
    const ranked = cands.map((action, i) => {
      const r = { action, mean: counts[i] ? sums[i] / counts[i] : -Infinity, pruned: !alive[i] };
      if (budget.keepSamples) r.samples = samples[i];
      return r;
    });
    ranked.sort((a, b) => (a.pruned - b.pruned) || (b.mean - a.mean));
    if (n === 0) ranked.forEach(r => { if (!Number.isFinite(r.mean)) r.mean = 0; });
    return { candidates: ranked, worlds: n, ms: now() - t0 };
  }

  /**
   * Drop the moves that are clearly worse than the current best (paired difference over the
   * last n worlds, all alive moves share them). Returns the number of moves left.
   */
  function pruneWorse(samples, sums, alive, n) {
    let best = -1;
    for (let i = 0; i < alive.length; i++) if (alive[i] && (best < 0 || sums[i] > sums[best])) best = i;
    let left = 0;
    for (let i = 0; i < alive.length; i++) {
      if (!alive[i]) continue;
      if (i !== best) {
        const a = samples[best], b = samples[i]; // alive moves share the same n worlds
        let sum = 0, sq = 0;
        for (let k = 0; k < n; k++) { const d = a[k] - b[k]; sum += d; sq += d * d; }
        const mean = sum / n;
        const se = Math.sqrt(Math.max(0, (sq - n * mean * mean) / (n - 1)) / n);
        // Dropped when clearly worse, or when it cannot be better than the best move by more
        // than pruneTolerance points (equivalent moves are not worth more thinking)
        if (mean > 0 && mean > pruneZ * se - pruneTolerance) { alive[i] = false; continue; }
      }
      left++;
    }
    return left;
  }

  const api = {
    analyze,
    /** Random initial reveals (the choice has no strategic weight at this point). */
    chooseInitialReveals(view) { return randomRevealer.chooseInitialReveals(view); },
    /**
     * Choice for the current decision, with the analysis behind it. The rollout policy's own
     * move is the default; the AI switches to the best-scoring move only when the gain is
     * clearly above the noise (switchZ standard errors).
     * @returns {{ action: object, candidates: object[], worlds: number, ms: number }}
     */
    choose(view, budget = {}) {
      if (switchZ <= 0 && switchMargin <= 0) {
        const res = analyze(view, budget);
        return { action: res.candidates[0].action, ...res };
      }
      const policy = canonicalAction(view, selfBot.decide(view));
      const res = analyze(view, { ...budget, keepSamples: true }, [policy]);
      const strip = (r) => ({ ...r, candidates: r.candidates.map(({ action, mean, pruned }) => ({ action, mean, pruned })) });
      const best = res.candidates[0];
      const base = res.candidates.find(c => sameAction(c.action, policy));
      // A policy move dropped by the pruning test is clearly worse than the best move (or cannot
      // beat it by more than pruneTolerance): the best move is played
      if (!base || best === base || !best.samples || base.pruned) return { action: best.action, ...strip(res) };
      // Paired comparison over the worlds both moves were played in (both alive: the same worlds)
      const n = Math.min(best.samples.length, base.samples.length);
      if (n < 2) return { action: base.action, ...strip(res) };
      let sum = 0, sq = 0;
      for (let i = 0; i < n; i++) { const d = best.samples[i] - base.samples[i]; sum += d; sq += d * d; }
      const mean = sum / n;
      const se = Math.sqrt(Math.max(0, (sq - n * mean * mean) / (n - 1)) / n);
      return { action: mean > switchZ * se && mean > switchMargin ? best.action : base.action, ...strip(res) };
    },

    /** Action for the current decision. */
    decide(view) { return api.choose(view).action; }
  };
  return api;
}
