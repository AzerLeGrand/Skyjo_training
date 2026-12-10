/**
 * Skyjo rules engine — 2 players, classic rules. Pure module (no I/O):
 * the same code runs the online game on the server and the solo game in the browser.
 *
 * A game is a plain object mutated only through the functions of this module:
 *   createGame(rules, rng)       -> deals round 1 (phase "setup")
 *   applyAction(game, p, action) -> validates and plays one action of player p
 *   startNextRound(game)         -> after a round ends (phase "roundOver")
 *   getView(game, p)             -> what player p is allowed to see (hidden cards removed)
 *   legalActions(game, p)        -> every action p may play now
 *
 * Phases: "setup" (each player reveals the configured number of cards, in any order),
 *         "turn", "roundOver", "gameOver".
 * Turn steps: "choose" (take the discard top card OR draw), then, after a draw,
 *             "drawn" (swap the drawn card OR discard it and reveal a hidden card).
 *
 * Actions:
 *   { type: 'reveal', pos }        setup only
 *   { type: 'takeDiscard', pos }   take the discard top card and swap it with slot pos
 *   { type: 'draw' }               draw the top card of the draw pile
 *   { type: 'swapDrawn', pos }     put the drawn card on slot pos (old card is discarded)
 *   { type: 'discardDrawn', pos }  discard the drawn card and reveal hidden slot pos
 *                                  (pos must be null only if no hidden card is left)
 *
 * Behaviour matches legacy/engine.js (same random draws for the same seed),
 * with the optional rules exposed in config.yml.
 */
import { shuffle } from './rng.js';
import { buildDeck } from './deck.js';
import { clearColumns, hiddenCount, hiddenSlots, visibleSum } from './board.js';

export const PLAYERS = 2;

/** Error raised for an illegal action. `code` is stable and can be translated by the UI. */
export class RuleError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'RuleError';
    this.code = code;
  }
}

// ------------------------------------------------------------------ creation

/**
 * Create a game and deal its first round.
 * @param {object} rules - validated rules (see rulesConfig.js).
 * @param {() => number} rng - seeded PRNG (see rng.js).
 */
export function createGame(rules, rng) {
  if (!rules || typeof rules !== 'object') throw new TypeError('createGame: rules required');
  if (typeof rng !== 'function') throw new TypeError('createGame: rng function required');
  const game = {
    rules,
    rng,
    phase: 'setup',
    round: 0,
    totals: [0, 0],
    history: [],          // one entry per finished round
    boards: [null, null],
    deck: [],
    discard: [],
    current: null,        // player to play (phase "turn")
    step: null,           // "choose" | "drawn"
    drawn: null,          // drawn card value, visible to both players
    closer: null,         // player who revealed all cards first
    finalTurnsLeft: -1,
    turnsPlayed: 0,
    starter: null,
    revealsDone: [0, 0],
    roundColumns: [0, 0], // columns removed during play this round
    reshuffles: 0,        // reshuffles this round
    stalled: false,       // round ended because no card could be drawn
    guardHit: false,      // round ended by the maxTurnsPerRound guard
    lastAction: null,
    winner: null          // 0 | 1 | -1 (draw) once phase is "gameOver"
  };
  dealRound(game);
  return game;
}

function dealRound(game) {
  const rules = game.rules;
  game.round++;
  game.deck = shuffle(buildDeck(rules), game.rng);
  game.discard = [];
  game.closer = null;
  game.finalTurnsLeft = -1;
  game.turnsPlayed = 0;
  game.current = null;
  game.step = null;
  game.drawn = null;
  game.starter = null;
  game.revealsDone = [0, 0];
  game.roundColumns = [0, 0];
  game.reshuffles = 0;
  game.stalled = false;
  game.guardHit = false;
  game.lastAction = null;
  const n = rules.columns * rules.rows;
  for (let p = 0; p < PLAYERS; p++) {
    const board = [];
    for (let i = 0; i < n; i++) board.push({ v: game.deck.pop(), up: false, gone: false });
    game.boards[p] = board;
  }
  game.discard.push(game.deck.pop());
  game.phase = 'setup';
  if (rules.initialReveals === 0) beginTurns(game);
}

/** Start the next round. Allowed only in phase "roundOver". */
export function startNextRound(game) {
  if (game.phase !== 'roundOver') throw new RuleError('notRoundOver', 'The round is not over');
  dealRound(game);
}

// ------------------------------------------------------------------ starting player

function highestSumStarter(game) {
  const s0 = visibleSum(game.boards[0]);
  const s1 = visibleSum(game.boards[1]);
  return s0 > s1 ? 0 : s1 > s0 ? 1 : (game.rng() < 0.5 ? 0 : 1);
}

function chooseStarter(game) {
  const prev = game.history[game.history.length - 1];
  switch (game.rules.firstPlayer) {
    case 'previousCloser':
      if (prev && prev.closer !== null) return prev.closer;
      return highestSumStarter(game);
    case 'alternate':
      if (prev && prev.starter !== null) return 1 - prev.starter;
      return highestSumStarter(game);
    case 'highestSum':
    default:
      return highestSumStarter(game);
  }
}

function beginTurns(game) {
  game.starter = chooseStarter(game);
  game.current = game.starter;
  game.step = 'choose';
  game.phase = 'turn';
}

// ------------------------------------------------------------------ piles

/** Draw a card, reshuffling the discard pile if allowed. Returns null when impossible. */
function drawCard(game) {
  if (game.deck.length === 0) {
    if (game.rules.emptyDrawPile === 'endRound') return null;
    // Reshuffle the discard pile, keeping its top card in place.
    if (game.discard.length <= 1) return null;
    const top = game.discard.pop();
    game.deck = shuffle(game.discard, game.rng);
    game.discard = [top];
    game.reshuffles++;
  }
  return game.deck.pop();
}

// ------------------------------------------------------------------ validation helpers

function checkPlayer(p) {
  if (p !== 0 && p !== 1) throw new RuleError('badPlayer', 'Unknown player');
}

function checkPos(game, p, pos) {
  const board = game.boards[p];
  if (!Number.isInteger(pos) || pos < 0 || pos >= board.length) throw new RuleError('badPos', 'Invalid slot');
  if (board[pos].gone) throw new RuleError('slotGone', 'This slot has been removed');
}

function checkTurn(game, p, step) {
  if (game.phase !== 'turn') throw new RuleError('wrongPhase', 'Not in the turn phase');
  if (game.current !== p) throw new RuleError('notYourTurn', 'Not your turn');
  if (game.step !== step) throw new RuleError('wrongStep', 'Action not allowed at this step');
}

// ------------------------------------------------------------------ actions

function swapCard(game, p, card, pos) {
  const board = game.boards[p];
  game.discard.push(board[pos].v); // replaced card goes face up on the discard pile first
  board[pos] = { v: card, up: true, gone: false };
  game.roundColumns[p] += clearColumns(game.rules, board, game.discard);
}

function revealCard(game, p, pos) {
  game.boards[p][pos].up = true;
  game.roundColumns[p] += clearColumns(game.rules, game.boards[p], game.discard);
}

/**
 * Validate and apply one action of player p.
 * Throws RuleError (game unchanged) when the action is illegal.
 * @returns {{ roundOver: boolean, gameOver: boolean }}
 */
export function applyAction(game, p, action) {
  checkPlayer(p);
  if (!action || typeof action !== 'object') throw new RuleError('badAction', 'Action must be an object');

  switch (action.type) {
    case 'reveal': {
      if (game.phase !== 'setup') throw new RuleError('wrongPhase', 'Initial reveals are over');
      if (game.revealsDone[p] >= game.rules.initialReveals) throw new RuleError('revealsDone', 'Already revealed');
      checkPos(game, p, action.pos);
      if (game.boards[p][action.pos].up) throw new RuleError('alreadyUp', 'Card already face up');
      revealCard(game, p, action.pos);
      game.revealsDone[p]++;
      game.lastAction = { player: p, type: 'reveal', pos: action.pos };
      if (game.revealsDone.every(n => n >= game.rules.initialReveals)) beginTurns(game);
      return status(game);
    }

    case 'takeDiscard': {
      checkTurn(game, p, 'choose');
      if (game.discard.length === 0) throw new RuleError('emptyDiscard', 'The discard pile is empty');
      checkPos(game, p, action.pos);
      const card = game.discard.pop();
      const replaced = game.boards[p][action.pos].v;
      swapCard(game, p, card, action.pos);
      game.lastAction = { player: p, type: 'takeDiscard', pos: action.pos, card, replaced };
      return endTurn(game, p);
    }

    case 'draw': {
      checkTurn(game, p, 'choose');
      const card = drawCard(game);
      if (card === null) {
        game.stalled = true;
        game.turnsPlayed++;
        game.lastAction = { player: p, type: 'stalled' };
        endRound(game);
        return status(game);
      }
      game.drawn = card;
      game.step = 'drawn';
      game.lastAction = { player: p, type: 'draw', card };
      return status(game);
    }

    case 'swapDrawn': {
      checkTurn(game, p, 'drawn');
      checkPos(game, p, action.pos);
      const card = game.drawn;
      const replaced = game.boards[p][action.pos].v;
      game.drawn = null;
      swapCard(game, p, card, action.pos);
      game.lastAction = { player: p, type: 'swapDrawn', pos: action.pos, card, replaced };
      return endTurn(game, p);
    }

    case 'discardDrawn': {
      checkTurn(game, p, 'drawn');
      const card = game.drawn;
      if (hiddenCount(game.boards[p]) === 0) {
        if (action.pos !== null && action.pos !== undefined) throw new RuleError('noHidden', 'No hidden card left');
        game.drawn = null;
        game.discard.push(card);
        game.lastAction = { player: p, type: 'discardDrawn', pos: null, card };
        return endTurn(game, p);
      }
      checkPos(game, p, action.pos);
      if (game.boards[p][action.pos].up) throw new RuleError('alreadyUp', 'Card already face up');
      game.drawn = null;
      game.discard.push(card);
      revealCard(game, p, action.pos);
      game.lastAction = { player: p, type: 'discardDrawn', pos: action.pos, card };
      return endTurn(game, p);
    }

    default:
      throw new RuleError('badAction', 'Unknown action type');
  }
}

function status(game) {
  return { roundOver: game.phase === 'roundOver' || game.phase === 'gameOver', gameOver: game.phase === 'gameOver' };
}

/** End of a complete turn: closing detection, final turn, guard, next player. */
function endTurn(game, p) {
  game.turnsPlayed++;
  if (game.finalTurnsLeft > 0) {
    game.finalTurnsLeft--;
    if (game.finalTurnsLeft === 0) { endRound(game); return status(game); }
  } else if (game.closer === null && hiddenCount(game.boards[p]) === 0) {
    game.closer = p;
    game.finalTurnsLeft = PLAYERS - 1; // every other player plays once more
  }
  if (game.turnsPlayed >= game.rules.guards.maxTurnsPerRound) {
    game.guardHit = true;
    endRound(game);
    return status(game);
  }
  game.current = 1 - p;
  game.step = 'choose';
  return status(game);
}

// ------------------------------------------------------------------ scoring

/** Reveal every card, apply the final column check, return the board total. */
function finalBoardScore(game, board) {
  for (const s of board) if (!s.gone) s.up = true;
  if (game.rules.columnClear.atFinalCount) clearColumns(game.rules, board, game.discard);
  return board.reduce((t, s) => t + (s.gone ? 0 : s.v), 0);
}

function endRound(game) {
  const rules = game.rules;
  const raw = [finalBoardScore(game, game.boards[0]), finalBoardScore(game, game.boards[1])];
  const scores = raw.slice();
  let doubled = null;
  const cp = rules.closerPenalty;
  if (game.closer !== null && cp.enabled) {
    const c = game.closer, o = 1 - c;
    const strictlyLowest = raw[c] < raw[o];
    if (!strictlyLowest && (!cp.onlyIfPositive || raw[c] > 0)) {
      scores[c] *= cp.factor;
      doubled = c;
    }
  }
  game.totals[0] += scores[0];
  game.totals[1] += scores[1];
  game.history.push({
    round: game.round,
    raw,
    scores,
    totals: game.totals.slice(),
    closer: game.closer,
    doubled,
    starter: game.starter,
    columns: game.roundColumns.slice(),
    reshuffles: game.reshuffles,
    turns: game.turnsPlayed,
    stalled: game.stalled,
    guardHit: game.guardHit
  });
  game.current = null;
  game.step = null;
  game.drawn = null;

  const reached = game.totals.some(t => t >= rules.endScore);
  if (reached || game.round >= rules.guards.maxRounds) {
    game.phase = 'gameOver';
    const [a, b] = game.totals;
    game.winner = a < b ? 0 : b < a ? 1 : -1;
  } else {
    game.phase = 'roundOver';
  }
}

// ------------------------------------------------------------------ views

function boardView(board) {
  return board.map(s => ({ v: s.up || s.gone ? s.v : null, up: s.up, gone: s.gone }));
}

/**
 * Everything player p may see. Hidden cards (both boards) and the draw pile order are removed.
 * The discard pile is public: every card in it has been seen face up.
 */
export function getView(game, p) {
  checkPlayer(p);
  return {
    rules: game.rules,
    you: p,
    phase: game.phase,
    round: game.round,
    totals: game.totals.slice(),
    history: game.history.map(h => ({ ...h })),
    boards: [boardView(game.boards[0]), boardView(game.boards[1])],
    discard: game.discard.slice(),
    deckSize: game.deck.length,
    current: game.current,
    step: game.step,
    drawn: game.drawn,
    closer: game.closer,
    starter: game.starter,
    revealsDone: game.revealsDone.slice(),
    lastAction: game.lastAction ? { ...game.lastAction } : null,
    winner: game.winner
  };
}

/** Every legal action of player p in the current state. */
export function legalActions(game, p) {
  checkPlayer(p);
  const board = game.boards[p];
  const out = [];
  if (game.phase === 'setup') {
    if (game.revealsDone[p] < game.rules.initialReveals) {
      for (const pos of hiddenSlots(board)) out.push({ type: 'reveal', pos });
    }
    return out;
  }
  if (game.phase !== 'turn' || game.current !== p) return out;
  if (game.step === 'choose') {
    if (game.discard.length > 0) {
      for (let pos = 0; pos < board.length; pos++) if (!board[pos].gone) out.push({ type: 'takeDiscard', pos });
    }
    out.push({ type: 'draw' });
  } else if (game.step === 'drawn') {
    for (let pos = 0; pos < board.length; pos++) if (!board[pos].gone) out.push({ type: 'swapDrawn', pos });
    const hidden = hiddenSlots(board);
    if (hidden.length === 0) out.push({ type: 'discardDrawn', pos: null });
    for (const pos of hidden) out.push({ type: 'discardDrawn', pos });
  }
  return out;
}
