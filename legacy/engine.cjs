/*
 * Skyjo simulation engine — 2 players, official classic rules.
 *
 * Rules implemented (official rulebook, Magilano):
 *  - 150 cards: 5x -2, 10x -1, 15x 0, 10x each value 1..12.
 *  - 12 cards per player, 4 columns x 3 rows, face down; each player reveals 2.
 *  - Highest sum of the 2 revealed cards starts the round (ties: random).
 *    Assumption: applied to every round (the rule only describes round 1).
 *  - Turn: take the discard top card and swap it with any own card, OR draw:
 *    swap the drawn card, or discard it and reveal one hidden card.
 *  - 3 identical face-up values in a column are removed (also at final count).
 *  - A player revealing all cards ends the round; the other player plays once more.
 *  - Closer's positive round score is doubled unless strictly lowest.
 *  - Game ends when a player reaches the end threshold (100); lowest total wins.
 *  - Empty draw pile: discard pile (minus its top card) is reshuffled.
 *
 * Works in Node (module.exports) and in the browser (window.SkyjoEngine).
 */
(function (root) {
  'use strict';

  /** Default engine configuration — every value is overridable. */
  const DEFAULT_CONFIG = {
    // Card distribution: value -> number of copies
    distribution: { '-2': 5, '-1': 10, '0': 15, '1': 10, '2': 10, '3': 10, '4': 10, '5': 10,
      '6': 10, '7': 10, '8': 10, '9': 10, '10': 10, '11': 10, '12': 10 },
    columns: 4,
    rows: 3,
    initialReveals: 2,
    endScore: 100,      // game stops when a player reaches this total
    maxRounds: 60,      // safety guard against infinite games
    maxTurnsPerRound: 400 // safety guard against infinite rounds
  };

  /** Default bot parameters (documented in the UI). */
  const DEFAULT_STRATEGY = {
    discardMax: 3,      // take the discard onto a hidden slot if value <= this
    drawKeepMax: 4,     // keep a drawn card onto a hidden slot if value <= this
    minSwapGain: 2,     // replace a visible card only if it saves at least this
    colMode: 'complete',// 'never' | 'complete' | 'chase'
    chaseMin: 5,        // chase mode: only build pairs with values >= this
    chaseBonus: 4,      // chase mode: virtual points granted for building a pair
    closeMode: 'safe',  // 'always' | 'safe'
    closeMargin: 3,     // safe mode: close only if my score + margin <= opponent estimate
    maxSacrifice: 4,    // safe mode: max points accepted to avoid an unsafe close
    deny: false,        // keep a card instead of discarding it when it would help the opponent
    denyMinGain: 6      // deny only if the opponent would gain at least this
  };

  // ---------------------------------------------------------------- RNG
  /** Seeded PRNG (mulberry32) so runs are reproducible. */
  function makeRng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffle(arr, rng) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
    return arr;
  }

  function buildDeck(cfg) {
    const deck = [];
    for (const key of Object.keys(cfg.distribution)) {
      const n = cfg.distribution[key];
      if (!Number.isInteger(n) || n < 0) throw new Error('Invalid card count for value ' + key);
      for (let i = 0; i < n; i++) deck.push(Number(key));
    }
    return deck;
  }

  /** Mean value of a card in the full deck: estimate of an unknown card. */
  function deckMean(cfg) {
    const deck = buildDeck(cfg);
    return deck.reduce((s, v) => s + v, 0) / deck.length;
  }

  // ---------------------------------------------------------------- board helpers
  // Slot index = col * rows + row. Slot: { v: number, up: boolean, gone: boolean }

  function colSlots(g, col) {
    const out = [];
    for (let r = 0; r < g.cfg.rows; r++) out.push(col * g.cfg.rows + r);
    return out;
  }

  function hiddenCount(board) {
    let n = 0;
    for (const s of board) if (!s.gone && !s.up) n++;
    return n;
  }

  function visibleSum(board) {
    let t = 0;
    for (const s of board) if (!s.gone && s.up) t += s.v;
    return t;
  }

  /** Estimated value of a slot: real value if visible, deck mean if hidden. */
  function slotEst(s, ev) { return s.up ? s.v : ev; }

  /**
   * Remove every column made of identical face-up values.
   * The removed cards go on top of the discard pile (after the swapped card).
   * Returns the number of columns removed.
   */
  function clearColumns(g, board) {
    let removed = 0;
    for (let c = 0; c < g.cfg.columns; c++) {
      const idx = colSlots(g, c);
      const slots = idx.map(i => board[i]);
      if (slots.some(s => s.gone || !s.up)) continue;
      const v = slots[0].v;
      if (slots.every(s => s.v === v)) {
        for (const s of slots) { s.gone = true; g.discard.push(s.v); }
        removed++;
      }
    }
    return removed;
  }

  // ---------------------------------------------------------------- piles
  function drawCard(g) {
    if (g.deck.length === 0) {
      // Official FAQ: reshuffle the discard pile, keeping its top card in place
      if (g.discard.length <= 1) return null;
      const top = g.discard.pop();
      g.deck = shuffle(g.discard, g.rng);
      g.discard = [top];
      g.stats.reshuffles++;
    }
    return g.deck.pop();
  }

  // ---------------------------------------------------------------- decision helpers

  /**
   * Enumerate placements of card c on the board, each with an estimated gain
   * (points saved on the expected final score, plus strategic bonuses).
   * opts.hiddenLimit: max value allowed onto a hidden slot.
   * opts.lastTurn: final turn after the opponent closed — accept any positive gain.
   */
  function placements(g, board, c, st, opts) {
    const ev = g.ev;
    const rows = g.cfg.rows;
    const cands = [];

    for (let col = 0; col < g.cfg.columns; col++) {
      const idx = colSlots(g, col);
      const slots = idx.map(i => board[i]);
      if (slots.some(s => s.gone)) continue;
      const visEq = idx.filter(i => board[i].up && board[i].v === c);

      // 1) Completing a column: two visible c + one other slot
      if (st.colMode !== 'never' && visEq.length === 2) {
        const third = idx.find(i => !(board[i].up && board[i].v === c));
        const gain = 2 * c + slotEst(board[third], ev); // whole column disappears
        if (gain > 0) cands.push({ pos: third, gain, kind: 'complete' });
      }

      // 2) Chasing: one visible c in the column, build a pair
      if (st.colMode === 'chase' && visEq.length === 1 && c >= st.chaseMin) {
        let best = null;
        for (const i of idx) {
          if (i === visEq[0]) continue;
          const s = board[i];
          if (s.up && s.v === c) continue;
          const val = slotEst(s, ev);
          if (!best || val > best.val) best = { i, val };
        }
        if (best) cands.push({ pos: best.i, gain: best.val - c + st.chaseBonus, kind: 'chase' });
      }
    }

    // Pair membership (used to avoid breaking a visible pair when columns matter)
    const inPair = new Array(board.length).fill(false);
    for (let col = 0; col < g.cfg.columns; col++) {
      const idx = colSlots(g, col).filter(i => !board[i].gone && board[i].up);
      for (const i of idx) {
        if (idx.filter(j => board[j].v === board[i].v).length >= 2) inPair[i] = true;
      }
    }

    // 3) Replacing a visible card
    for (let i = 0; i < board.length; i++) {
      const s = board[i];
      if (s.gone || !s.up) continue;
      let gain = s.v - c;
      if (st.colMode !== 'never' && inPair[i]) gain -= st.chaseBonus;
      const ok = opts.lastTurn ? gain > 0 : gain >= st.minSwapGain;
      if (ok) cands.push({ pos: i, gain, kind: 'swapVisible' });
    }

    // 4) Replacing a hidden card (prefer a column already holding c)
    if (opts.lastTurn ? c < ev : c <= opts.hiddenLimit) {
      let pos = -1;
      for (let i = 0; i < board.length && pos < 0; i++) {
        const s = board[i];
        if (s.gone || s.up) continue;
        const col = Math.floor(i / rows);
        if (colSlots(g, col).some(j => board[j].up && !board[j].gone && board[j].v === c)) pos = i;
      }
      if (pos < 0) pos = board.findIndex(s => !s.gone && !s.up);
      if (pos >= 0) cands.push({ pos, gain: ev - c, kind: 'swapHidden' });
    }

    cands.sort((a, b) => b.gain - a.gain);
    return cands;
  }

  /** Board score after a hypothetical swap of c at pos (columns cleared), all visible assumed. */
  function scoreIfSwap(g, board, c, pos) {
    const copy = board.map(s => ({ v: s.v, up: s.up, gone: s.gone }));
    copy[pos] = { v: c, up: true, gone: false };
    const fake = { cfg: g.cfg, discard: [] };
    clearColumns(fake, copy);
    return copy.reduce((t, s) => t + (s.gone ? 0 : s.v), 0);
  }

  function wouldClose(board, pos) {
    // A swap closes when it hits the last hidden slot
    return !board[pos].up && hiddenCount(board) === 1;
  }

  /** Is closing acceptable with a final score of myScore? */
  function closeOK(g, p, st, myScore) {
    if (g.closer !== null) return true; // round already ending
    if (st.closeMode === 'always') return true;
    if (myScore <= 0) return true;      // no doubling on non-positive scores
    const opp = g.boards[1 - p];
    const oppEst = visibleSum(opp) + hiddenCount(opp) * g.ev;
    return myScore + st.closeMargin <= oppEst;
  }

  /** Opponent's gain if card c sits on top of the discard pile. */
  function oppGainFromDiscard(g, p, c) {
    const opp = g.boards[1 - p];
    const ost = g.strategies[1 - p];
    const cands = placements(g, opp, c, ost, { hiddenLimit: ost.discardMax, lastTurn: false });
    return cands.length ? cands[0].gain : 0;
  }

  // ---------------------------------------------------------------- actions

  function doSwap(g, p, c, pos) {
    const board = g.boards[p];
    const old = board[pos];
    g.discard.push(old.v); // replaced card goes face up on the discard pile first
    board[pos] = { v: c, up: true, gone: false };
    g.stats.columns[p] += clearColumns(g, board);
  }

  function doReveal(g, p, pos) {
    const board = g.boards[p];
    board[pos].up = true;
    g.stats.columns[p] += clearColumns(g, board);
  }

  /** Pick a hidden slot to reveal (random, to stay neutral). */
  function pickReveal(g, board) {
    const hidden = [];
    for (let i = 0; i < board.length; i++) if (!board[i].gone && !board[i].up) hidden.push(i);
    return hidden.length ? hidden[Math.floor(g.rng() * hidden.length)] : -1;
  }

  /** One full turn for player p. */
  function playTurn(g, p) {
    const st = g.strategies[p];
    const board = g.boards[p];
    const lastTurn = g.closer !== null;

    // --- Option A: take the discard top card
    const top = g.discard[g.discard.length - 1];
    if (top !== undefined) {
      const cands = placements(g, board, top, st, { hiddenLimit: st.discardMax, lastTurn });
      for (const cand of cands) {
        if (wouldClose(board, cand.pos) && !closeOK(g, p, st, scoreIfSwap(g, board, top, cand.pos))) continue;
        g.discard.pop();
        doSwap(g, p, top, cand.pos);
        return;
      }
    }

    // --- Option B: draw
    const c = drawCard(g);
    if (c === null) { g.stalled = true; return; }
    const cands = placements(g, board, c, st, { hiddenLimit: st.drawKeepMax, lastTurn });
    for (const cand of cands) {
      if (wouldClose(board, cand.pos) && !closeOK(g, p, st, scoreIfSwap(g, board, c, cand.pos))) continue;
      doSwap(g, p, c, cand.pos);
      return;
    }

    // No placement wanted: denial check before discarding
    if (st.deny && !lastTurn) {
      const oppGain = oppGainFromDiscard(g, p, c);
      if (oppGain >= st.denyMinGain) {
        const any = placements(g, board, c, Object.assign({}, st, { minSwapGain: -99 }),
          { hiddenLimit: 99, lastTurn: false });
        const keep = any.find(k => !(wouldClose(board, k.pos) &&
          !closeOK(g, p, st, scoreIfSwap(g, board, c, k.pos))));
        if (keep && -keep.gain < oppGain / 2) {
          g.stats.denials[p]++;
          doSwap(g, p, c, keep.pos);
          return;
        }
      }
    }

    // Discard and reveal a hidden card
    const pos = pickReveal(g, board);
    if (pos < 0) { g.discard.push(c); return; }

    if (hiddenCount(board) === 1 && !lastTurn) {
      // Revealing closes the round. In safe mode, check the risk with the expected value.
      const est = visibleSum(board) + g.ev;
      if (!closeOK(g, p, st, est)) {
        // Avoid closing: put the drawn card on the visible card where it hurts least
        let best = null;
        for (let i = 0; i < board.length; i++) {
          const s = board[i];
          if (s.gone || !s.up) continue;
          const gain = s.v - c;
          if (!best || gain > best.gain) best = { i, gain };
        }
        if (best && best.gain >= -st.maxSacrifice) {
          doSwap(g, p, c, best.i);
          return;
        }
      }
    }
    g.discard.push(c);
    doReveal(g, p, pos);
  }

  // ---------------------------------------------------------------- round / game

  function dealRound(g) {
    const cfg = g.cfg;
    g.deck = shuffle(buildDeck(cfg), g.rng);
    g.discard = [];
    g.closer = null;
    g.stalled = false;
    const n = cfg.columns * cfg.rows;
    for (let p = 0; p < 2; p++) {
      const board = [];
      for (let i = 0; i < n; i++) board.push({ v: g.deck.pop(), up: false, gone: false });
      // Random initial reveals
      const order = shuffle([...Array(n).keys()], g.rng);
      for (let k = 0; k < cfg.initialReveals; k++) board[order[k]].up = true;
      g.boards[p] = board;
    }
    g.discard.push(g.deck.pop());
  }

  function finalScore(g, board) {
    for (const s of board) if (!s.gone) s.up = true;
    clearColumns(g, board); // the rule also applies at the final count
    return board.reduce((t, s) => t + (s.gone ? 0 : s.v), 0);
  }

  function playRound(g) {
    dealRound(g);
    const s0 = visibleSum(g.boards[0]), s1 = visibleSum(g.boards[1]);
    let p = s0 > s1 ? 0 : s1 > s0 ? 1 : (g.rng() < 0.5 ? 0 : 1);
    let finalTurnsLeft = -1;
    let turns = 0;

    while (turns++ < g.cfg.maxTurnsPerRound) {
      playTurn(g, p);
      if (g.stalled) break;
      if (finalTurnsLeft > 0) {
        finalTurnsLeft--;
        if (finalTurnsLeft === 0) break;
      } else if (g.closer === null && hiddenCount(g.boards[p]) === 0) {
        g.closer = p;
        finalTurnsLeft = 1; // 2 players: the other one plays once more
      }
      p = 1 - p;
    }
    g.stats.turns += turns;
    if (turns > g.cfg.maxTurnsPerRound) g.stats.guardHits++;

    const scores = [finalScore(g, g.boards[0]), finalScore(g, g.boards[1])];
    if (g.closer !== null) {
      const c = g.closer, o = 1 - c;
      g.stats.closes[c]++;
      if (!(scores[c] < scores[o]) && scores[c] > 0) {
        scores[c] *= 2;
        g.stats.doubled[c]++;
      }
    }
    return scores;
  }

  /** Play one full game. Returns { winner: 0|1|-1, totals, rounds }. */
  function playGame(strategies, cfg, rng, stats) {
    const g = {
      cfg, rng, stats,
      strategies,
      ev: deckMean(cfg),
      boards: [null, null], deck: [], discard: [], closer: null, stalled: false
    };
    const totals = [0, 0];
    let rounds = 0;
    while (rounds < cfg.maxRounds && totals[0] < cfg.endScore && totals[1] < cfg.endScore) {
      const sc = playRound(g);
      totals[0] += sc[0]; totals[1] += sc[1];
      stats.roundScore[0] += sc[0]; stats.roundScore[1] += sc[1];
      rounds++;
    }
    stats.rounds += rounds;
    const winner = totals[0] < totals[1] ? 0 : totals[1] < totals[0] ? 1 : -1;
    return { winner, totals, rounds };
  }

  /**
   * Incremental runner: lets the UI play games in chunks and show progress.
   * runner.step(n) plays n more games; runner.result() returns the summary so far.
   */
  function createRunner(stratA, stratB, seed, cfgOverride) {
    const cfg = Object.assign({}, DEFAULT_CONFIG, cfgOverride || {});
    const strategies = [Object.assign({}, DEFAULT_STRATEGY, stratA), Object.assign({}, DEFAULT_STRATEGY, stratB)];
    const rng = makeRng(seed === undefined ? 12345 : seed);
    const stats = {
      games: 0, wins: [0, 0], draws: 0, rounds: 0,
      roundScore: [0, 0], closes: [0, 0], doubled: [0, 0], columns: [0, 0], denials: [0, 0],
      reshuffles: 0, turns: 0, guardHits: 0
    };
    return {
      step(n) {
        for (let i = 0; i < n; i++) {
          const r = playGame(strategies, cfg, rng, stats);
          stats.games++;
          if (r.winner === -1) stats.draws++; else stats.wins[r.winner]++;
        }
      },
      get played() { return stats.games; },
      result() { return summarize(stats); }
    };
  }

  /** Simulate `games` games between strategy A (player 0) and B (player 1). */
  function simulate(stratA, stratB, games, seed, cfgOverride) {
    const runner = createRunner(stratA, stratB, seed, cfgOverride);
    runner.step(games);
    return runner.result();
  }

  function summarize(s) {
    const n = s.games || 1, R = s.rounds || 1;
    return {
      games: n,
      winRate: [s.wins[0] / n, s.wins[1] / n],
      drawRate: s.draws / n,
      avgRounds: s.rounds / n,
      avgRoundScore: [s.roundScore[0] / R, s.roundScore[1] / R],
      closeRate: [s.closes[0] / R, s.closes[1] / R],
      doubledRate: [s.doubled[0] / R, s.doubled[1] / R],
      columnsPerRound: [s.columns[0] / R, s.columns[1] / R],
      denialsPerRound: [s.denials[0] / R, s.denials[1] / R],
      turnsPerRound: s.turns / R,
      guardHits: s.guardHits,
      raw: s
    };
  }

  const api = { DEFAULT_CONFIG, DEFAULT_STRATEGY, simulate, createRunner, deckMean, makeRng };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SkyjoEngine = api;
})(typeof window !== 'undefined' ? window : this);
