/**
 * Skyjo rules engine — 2 to MAX_PLAYERS players, classic rules. Pure module (no I/O):
 * the same code runs the online game on the server and the solo game in the browser.
 * Players are numbered 0..n-1 and play in that order (player p is followed by (p + 1) % n).
 * The number of players is the number of boards (game.boards.length), so a saved game
 * needs no extra field.
 *
 * A game is a plain object mutated only through the functions of this module:
 *   createGame(rules, rng, n)    -> deals round 1 (phase "setup"), n players (default 2)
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
 * Behaviour matches legacy/engine.js for 2 players (same random draws for the same seed),
 * with the optional rules exposed in config.yml.
 *
 * More than 2 players (official rules, Magilano): once a player has revealed all their cards,
 * every other player plays one more turn; the closer's score is doubled if another player
 * has a lower or equal round score. Lowest total wins; equal lowest totals share the win.
 *
 * Game modes (see the "modes" section of config.yml) only change the rules object:
 *   rules.goal "highest"  the highest total wins, the closer is penalized unless strictly highest
 *   rules.jokers          joker cards (board.js JOKER): they match any value in a line
 *   rules.rowClear        a complete row is removed too
 *   rules.powers          power cards (Action mode), see "powers" below
 *
 * Power cards (rules.powers.enabled). The effects are this app's own (the official Skyjo Action
 * list is not reproduced). A row of rules.powers.visible power cards lies face up; at the
 * "choose" step a player may, instead of drawing or taking the discard, spend the whole turn on:
 *   { type: 'takePower', index }    take the visible power card at index (the row is refilled)
 *   { type: 'playPower', index, ...} play a held power card (index in game.held[p]):
 *       peek:   { line: 'row' | 'col', n }  look secretly at the hidden cards of that line of
 *               one's own grid (shown to that player only, until they move)
 *       swap:   { pos, target: { player, pos } }  exchange one of one's cards with a card of
 *               another player; each card keeps its side (face up or down)
 *       double: {}  the player plays two normal turns right after this one
 *   { type: 'dropPower', index }    discard a held power card without its effect
 * Revealing a joker during a turn (rules.powers.jokerGrants) gives a power card: the turn waits at
 * the step "star" for { type: 'takeStar', index } (index in the row, or -1 for the power pile).
 * A power card still held at the end of a round counts rules.powers.heldPoints.
 */
import { shuffle } from './rng.js';
import { buildDeck, jokerCount } from './deck.js';
import { clearLines, hiddenCount, hiddenSlots, visibleSum, points, isJoker, colSlots, rowSlots } from './board.js';

/** Default number of players (solo game, legacy comparison). */
export const PLAYERS = 2;
/** Most players the official rules allow (written on the box: 2 to 8). */
export const MAX_PLAYERS = 8;

/** Total number of cards of a rules' deck. */
export function deckTotal(rules) {
  return Object.values(rules.distribution).reduce((a, b) => a + b, 0) + jokerCount(rules);
}

/** Most players the deck can serve: one board each, the first discard card and one card to draw. */
export function deckMaxPlayers(rules) {
  return Math.min(MAX_PLAYERS, Math.floor((deckTotal(rules) - 2) / (rules.columns * rules.rows)));
}

/** Number of players of a game. */
export const playerCount = (game) => game.boards.length;
const zeros = (n) => new Array(n).fill(0);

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
 * @param {number} [players] - number of players, 2 to deckMaxPlayers(rules).
 */
export function createGame(rules, rng, players = PLAYERS) {
  if (!rules || typeof rules !== 'object') throw new TypeError('createGame: rules required');
  if (typeof rng !== 'function') throw new TypeError('createGame: rng function required');
  if (!Number.isInteger(players) || players < 2 || players > deckMaxPlayers(rules)) {
    throw new RangeError(`createGame: players must be an integer between 2 and ${deckMaxPlayers(rules)}`);
  }
  const game = {
    rules,
    rng,
    phase: 'setup',
    round: 0,
    totals: zeros(players),
    history: [],          // one entry per finished round
    boards: new Array(players).fill(null),
    deck: [],
    discard: [],
    current: null,        // player to play (phase "turn")
    step: null,           // "choose" | "drawn"
    drawn: null,          // drawn card value, visible to both players
    closer: null,         // player who revealed all cards first
    finalTurnsLeft: -1,
    turnsPlayed: 0,
    starter: null,
    revealsDone: zeros(players),
    roundColumns: zeros(players), // columns removed during play this round
    roundRows: zeros(players),    // rows removed during play this round (rules.rowClear)
    reshuffles: 0,        // reshuffles this round
    stalled: false,       // round ended because no card could be drawn
    guardHit: false,      // round ended by the maxTurnsPerRound guard
    lastAction: null,
    winner: null,         // once phase is "gameOver": the winner, or -1 if several share the win
    winners: null         // once phase is "gameOver": every player with the lowest total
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
  const players = playerCount(game);
  game.revealsDone = zeros(players);
  game.roundColumns = zeros(players);
  game.roundRows = zeros(players);
  game.reshuffles = 0;
  game.stalled = false;
  game.guardHit = false;
  game.lastAction = null;
  const n = rules.columns * rules.rows;
  for (let p = 0; p < players; p++) {
    const board = [];
    for (let i = 0; i < n; i++) board.push({ v: game.deck.pop(), up: false, gone: false });
    game.boards[p] = board;
  }
  game.discard.push(game.deck.pop());
  if (rules.powers && rules.powers.enabled) dealPowers(game);
  game.phase = 'setup';
  if (rules.initialReveals === 0) beginTurns(game);
}

// ------------------------------------------------------------------ power cards

/** New power pile and visible row for a round; nobody holds a power card. */
function dealPowers(game) {
  const pw = game.rules.powers;
  const pile = [];
  for (const [id, n] of Object.entries(pw.cards)) for (let i = 0; i < n; i++) pile.push(id);
  game.powerDeck = shuffle(pile, game.rng);
  game.powerDiscard = [];
  game.powerRow = [];
  game.held = game.boards.map(() => []);
  game.peeked = game.boards.map(() => []); // per player: own hidden slots seen with "peek"
  game.bonusTurns = 0;
  refillPowerRow(game);
}

/** Next card of the power pile (the played cards are reshuffled when it is empty), or null. */
function drawPower(game) {
  if (game.powerDeck.length === 0) {
    if (game.powerDiscard.length === 0) return null;
    game.powerDeck = shuffle(game.powerDiscard, game.rng);
    game.powerDiscard = [];
  }
  return game.powerDeck.pop();
}

function refillPowerRow(game) {
  while (game.powerRow.length < game.rules.powers.visible) {
    const c = drawPower(game);
    if (c === null) break;
    game.powerRow.push(c);
  }
}

const powersOn = (game) => !!(game.rules.powers && game.rules.powers.enabled);

/** Forget a peeked slot (the card there changed or is now face up). */
function forget(game, p, pos) {
  if (!game.peeked) return;
  const i = game.peeked[p].indexOf(pos);
  if (i >= 0) game.peeked[p].splice(i, 1);
}

/** Whether a power card can be given (row or pile not empty). */
const powerAvailable = (game) => game.powerRow.length > 0 || game.powerDeck.length > 0 || game.powerDiscard.length > 0;

function checkHeld(game, p, index) {
  if (!powersOn(game)) throw new RuleError('noPowers', 'No power cards in this game');
  if (!Number.isInteger(index) || index < 0 || index >= game.held[p].length) throw new RuleError('badPower', 'Unknown power card');
}

/** Play a held power card (validation first: the game is unchanged if it throws). */
function playPower(game, p, action) {
  checkHeld(game, p, action.index);
  const id = game.held[p][action.index];
  const rules = game.rules;
  const effect = { player: p, type: 'playPower', power: id };
  if (id === 'peek') {
    const { line, n } = action;
    const max = line === 'row' ? rules.rows : line === 'col' ? rules.columns : 0;
    if (!Number.isInteger(n) || n < 0 || n >= max) throw new RuleError('badLine', 'Invalid row or column');
    const slots = line === 'row' ? rowSlots(rules, n) : colSlots(rules, n);
    for (const pos of slots) {
      const s = game.boards[p][pos];
      if (!s.gone && !s.up && !game.peeked[p].includes(pos)) game.peeked[p].push(pos);
    }
    Object.assign(effect, { line, n });
  } else if (id === 'swap') {
    const t = action.target;
    checkPos(game, p, action.pos);
    if (!t || typeof t !== 'object' || t.player === p) throw new RuleError('badTarget', 'Choose a card of another player');
    checkPlayer(game, t.player);
    checkPos(game, t.player, t.pos);
    const mine = game.boards[p][action.pos];
    game.boards[p][action.pos] = game.boards[t.player][t.pos];
    game.boards[t.player][t.pos] = mine;
    forget(game, p, action.pos);
    forget(game, t.player, t.pos);
    clearBoard(game, p);
    clearBoard(game, t.player);
    Object.assign(effect, { pos: action.pos, target: { player: t.player, pos: t.pos } });
  } else if (id === 'double') {
    game.bonusTurns = 2;
  }
  game.held[p].splice(action.index, 1);
  game.powerDiscard.push(id);
  game.lastAction = effect;
  return endTurn(game, p);
}

/** Start the next round. Allowed only in phase "roundOver". */
export function startNextRound(game) {
  if (game.phase !== 'roundOver') throw new RuleError('notRoundOver', 'The round is not over');
  dealRound(game);
}

// ------------------------------------------------------------------ starting player

/** Highest sum of the revealed cards; ties drawn at random (same draw as legacy/engine.js for 2 players). */
function highestSumStarter(game) {
  const sums = game.boards.map(b => visibleSum(b, game.rules));
  const best = Math.max(...sums);
  const tied = [];
  sums.forEach((s, p) => { if (s === best) tied.push(p); });
  return tied.length === 1 ? tied[0] : tied[Math.floor(game.rng() * tied.length)];
}

function chooseStarter(game) {
  const prev = game.history[game.history.length - 1];
  switch (game.rules.firstPlayer) {
    case 'previousCloser':
      if (prev && prev.closer !== null) return prev.closer;
      return highestSumStarter(game);
    case 'alternate':
      if (prev && prev.starter !== null) return (prev.starter + 1) % playerCount(game);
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

function checkPlayer(game, p) {
  if (!Number.isInteger(p) || p < 0 || p >= playerCount(game)) throw new RuleError('badPlayer', 'Unknown player');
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

/** Remove the complete lines of player p's board and count them for the round. */
function clearBoard(game, p) {
  const r = clearLines(game.rules, game.boards[p], game.discard);
  game.roundColumns[p] += r.columns;
  if (game.roundRows) game.roundRows[p] += r.rows; // games saved before rows existed have none
}

function swapCard(game, p, card, pos) {
  const board = game.boards[p];
  forget(game, p, pos);
  game.discard.push(board[pos].v); // replaced card goes face up on the discard pile first
  board[pos] = { v: card, up: true, gone: false };
  clearBoard(game, p);
}

function revealCard(game, p, pos) {
  game.boards[p][pos].up = true;
  forget(game, p, pos);
  clearBoard(game, p);
}

/**
 * Validate and apply one action of player p.
 * Throws RuleError (game unchanged) when the action is illegal.
 * @returns {{ roundOver: boolean, gameOver: boolean }}
 */
export function applyAction(game, p, action) {
  checkPlayer(game, p);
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
      const star = isJoker(game.boards[p][action.pos].v);
      revealCard(game, p, action.pos);
      game.lastAction = { player: p, type: 'discardDrawn', pos: action.pos, card };
      // Action mode: a revealed joker (star) gives a power card before the turn ends
      if (star && powersOn(game) && game.rules.powers.jokerGrants && powerAvailable(game)) {
        game.step = 'star';
        return status(game);
      }
      return endTurn(game, p);
    }

    case 'takePower': {
      checkTurn(game, p, 'choose');
      if (!powersOn(game)) throw new RuleError('noPowers', 'No power cards in this game');
      const i = action.index;
      if (!Number.isInteger(i) || i < 0 || i >= game.powerRow.length) throw new RuleError('badPower', 'Unknown power card');
      const [id] = game.powerRow.splice(i, 1);
      game.held[p].push(id);
      refillPowerRow(game);
      game.lastAction = { player: p, type: 'takePower', power: id };
      return endTurn(game, p);
    }

    case 'takeStar': {
      checkTurn(game, p, 'star');
      const i = action.index;
      let id;
      if (i === -1) {
        id = drawPower(game);
        if (id === null) throw new RuleError('badPower', 'The power pile is empty');
      } else {
        if (!Number.isInteger(i) || i < 0 || i >= game.powerRow.length) throw new RuleError('badPower', 'Unknown power card');
        [id] = game.powerRow.splice(i, 1);
        refillPowerRow(game);
      }
      game.held[p].push(id);
      game.lastAction = { player: p, type: 'takeStar', power: id, fromPile: i === -1 };
      return endTurn(game, p);
    }

    case 'playPower': {
      checkTurn(game, p, 'choose');
      return playPower(game, p, action);
    }

    case 'dropPower': {
      checkTurn(game, p, 'choose');
      checkHeld(game, p, action.index);
      const [id] = game.held[p].splice(action.index, 1);
      game.powerDiscard.push(id);
      game.lastAction = { player: p, type: 'dropPower', power: id };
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
  // Power "double": the same player plays again, unless this turn closed the round. These turns
  // do not use up the final turns that follow a closing.
  if (game.bonusTurns > 0) {
    if (game.closer !== null || hiddenCount(game.boards[p]) > 0) {
      game.bonusTurns--;
      if (game.turnsPlayed >= game.rules.guards.maxTurnsPerRound) {
        game.guardHit = true;
        endRound(game);
        return status(game);
      }
      game.step = 'choose';
      return status(game);
    }
    game.bonusTurns = 0;
  }
  if (game.finalTurnsLeft > 0) {
    game.finalTurnsLeft--;
    if (game.finalTurnsLeft === 0) { endRound(game); return status(game); }
  } else if (game.closer === null && hiddenCount(game.boards[p]) === 0) {
    game.closer = p;
    game.finalTurnsLeft = playerCount(game) - 1; // every other player plays once more
  }
  if (game.turnsPlayed >= game.rules.guards.maxTurnsPerRound) {
    game.guardHit = true;
    endRound(game);
    return status(game);
  }
  game.current = (p + 1) % playerCount(game);
  game.step = 'choose';
  return status(game);
}

// ------------------------------------------------------------------ scoring

/** Reveal every card, apply the final column check, return the board total. */
function finalBoardScore(game, board) {
  for (const s of board) if (!s.gone) s.up = true;
  if (game.rules.columnClear.atFinalCount) clearLines(game.rules, board, game.discard);
  return board.reduce((t, s) => t + (s.gone ? 0 : points(s.v, game.rules)), 0);
}

function endRound(game) {
  const rules = game.rules;
  const raw = game.boards.map(b => finalBoardScore(game, b));
  // Action mode: each power card still held counts heldPoints
  const heldPoints = game.held ? game.held.map(h => h.length * rules.powers.heldPoints) : null;
  if (heldPoints) heldPoints.forEach((x, p) => { raw[p] += x; });
  if (game.bonusTurns) game.bonusTurns = 0;
  const scores = raw.slice();
  let doubled = null;
  const cp = rules.closerPenalty;
  const highest = rules.goal === 'highest';
  if (game.closer !== null && cp.enabled) {
    const c = game.closer;
    // Penalty if another player has a better or equal round score
    // (better = lower, or higher when rules.goal is "highest")
    const strictlyBest = raw.every((r, p) => p === c || (highest ? raw[c] > r : raw[c] < r));
    if (!strictlyBest && (!cp.onlyIfPositive || raw[c] > 0)) {
      const v = raw[c] * cp.factor;
      scores[c] = cp.rounding === 'up' ? Math.ceil(v) : Math.floor(v);
      doubled = c;
    }
  }
  scores.forEach((s, p) => { game.totals[p] += s; });
  game.history.push({
    round: game.round,
    raw,
    scores,
    totals: game.totals.slice(),
    closer: game.closer,
    doubled,
    starter: game.starter,
    columns: game.roundColumns.slice(),
    rows: game.roundRows ? game.roundRows.slice() : zeros(playerCount(game)),
    heldPoints,                 // Action mode: points of the power cards held (included in raw), else null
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
    const best = highest ? Math.max(...game.totals) : Math.min(...game.totals);
    game.winners = [];
    game.totals.forEach((t, p) => { if (t === best) game.winners.push(p); });
    game.winner = game.winners.length === 1 ? game.winners[0] : -1;
  } else {
    game.phase = 'roundOver';
  }
}

// ------------------------------------------------------------------ views

/**
 * A board as a player sees it. peeked: slots of this board its owner looked at with the "peek"
 * power (only for the owner's own board): the value is shown, with peek: true, the card stays down.
 */
function boardView(board, peeked) {
  return board.map((s, i) => {
    if (!s.up && !s.gone && peeked && peeked.includes(i)) return { v: s.v, up: false, gone: false, peek: true };
    return { v: s.up || s.gone ? s.v : null, up: s.up, gone: s.gone };
  });
}

/**
 * Everything player p may see. Hidden cards (both boards) and the draw pile order are removed.
 * The discard pile is public: every card in it has been seen face up.
 */
export function getView(game, p) {
  checkPlayer(game, p);
  return {
    rules: game.rules,
    you: p,
    phase: game.phase,
    round: game.round,
    totals: game.totals.slice(),
    history: game.history.map(h => ({ ...h })),
    boards: game.boards.map((b, q) => boardView(b, q === p && game.peeked ? game.peeked[p] : null)),
    discard: game.discard.slice(),
    deckSize: game.deck.length,
    current: game.current,
    step: game.step,
    drawn: game.drawn,
    closer: game.closer,
    starter: game.starter,
    revealsDone: game.revealsDone.slice(),
    lastAction: game.lastAction ? { ...game.lastAction } : null,
    winner: game.winner,
    winners: game.winners ? game.winners.slice() : null,
    // Action mode only: visible power cards, size of the power pile, power cards held by each
    // player (public: they were taken face up), turns left of a "double" power
    ...(powersOn(game) ? {
      powerRow: game.powerRow.slice(),
      powerDeckSize: game.powerDeck.length + game.powerDiscard.length,
      held: game.held.map(h => h.slice()),
      bonusTurns: game.bonusTurns
    } : {})
  };
}

/** Every legal action of player p in the current state. */
export function legalActions(game, p) {
  checkPlayer(game, p);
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
    if (powersOn(game)) {
      game.powerRow.forEach((_, index) => out.push({ type: 'takePower', index }));
      game.held[p].forEach((id, index) => {
        out.push({ type: 'dropPower', index });
        if (id === 'double') out.push({ type: 'playPower', index });
        else if (id === 'peek') {
          for (let n = 0; n < game.rules.rows; n++) out.push({ type: 'playPower', index, line: 'row', n });
          for (let n = 0; n < game.rules.columns; n++) out.push({ type: 'playPower', index, line: 'col', n });
        } else if (id === 'swap') {
          for (let pos = 0; pos < board.length; pos++) {
            if (board[pos].gone) continue;
            game.boards.forEach((b, q) => {
              if (q === p) return;
              b.forEach((s, tp) => { if (!s.gone) out.push({ type: 'playPower', index, pos, target: { player: q, pos: tp } }); });
            });
          }
        }
      });
    }
  } else if (game.step === 'star') {
    game.powerRow.forEach((_, index) => out.push({ type: 'takeStar', index }));
    if (game.powerDeck.length + game.powerDiscard.length > 0) out.push({ type: 'takeStar', index: -1 });
  } else if (game.step === 'drawn') {
    for (let pos = 0; pos < board.length; pos++) if (!board[pos].gone) out.push({ type: 'swapDrawn', pos });
    const hidden = hiddenSlots(board);
    if (hidden.length === 0) out.push({ type: 'discardDrawn', pos: null });
    for (const pos of hidden) out.push({ type: 'discardDrawn', pos });
  }
  return out;
}
