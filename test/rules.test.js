/**
 * A few targeted rule checks (paths the legacy comparison does not cover well).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/server/config.js';
import { validateRules } from '../src/shared/rulesConfig.js';
import { makeRng } from '../src/shared/rng.js';
import { createGame, applyAction, getView, legalActions, RuleError } from '../src/shared/rules.js';

const cfg = loadConfig(null);
const up = (v) => ({ v, up: true, gone: false });
const down = (v) => ({ v, up: false, gone: false });

/** Game in turn phase with player 0 to play, boards replaced by the given slots. */
function gameWith(b0, b1, rules = cfg.rules) {
  const g = createGame(rules, makeRng(1));
  g.boards = [b0, b1];
  g.phase = 'turn'; g.current = 0; g.step = 'choose'; g.starter = 0;
  return g;
}

test('view hides face-down cards of both players and the draw pile', () => {
  const g = createGame(cfg.rules, makeRng(3));
  const v = getView(g, 0);
  assert.ok(v.boards[0].every(s => s.v === null) && v.boards[1].every(s => s.v === null));
  assert.equal(v.deck, undefined);
  assert.equal(v.deckSize, g.deck.length);
});

test('illegal actions are rejected without changing the game', () => {
  const g = createGame(cfg.rules, makeRng(3));
  assert.throws(() => applyAction(g, 0, { type: 'draw' }), RuleError);
  applyAction(g, 0, { type: 'reveal', pos: 0 });
  assert.throws(() => applyAction(g, 0, { type: 'reveal', pos: 0 }), (e) => e.code === 'alreadyUp');
  assert.throws(() => applyAction(g, 0, { type: 'reveal', pos: 99 }), (e) => e.code === 'badPos');
  assert.equal(g.revealsDone[0], 1);
});

test('three identical face-up cards in a column are removed', () => {
  const b0 = [up(7), up(7), down(3), ...Array(9).fill(0).map(() => down(1))];
  const g = gameWith(b0, Array(12).fill(0).map(() => down(2)));
  g.discard = [7];
  applyAction(g, 0, { type: 'takeDiscard', pos: 2 });
  assert.ok(g.boards[0].slice(0, 3).every(s => s.gone));
  assert.deepEqual(g.discard.slice(-4), [3, 7, 7, 7]); // replaced card first, column on top
  assert.equal(g.roundColumns[0], 1);
});

test('closer not strictly lowest is doubled; opponent plays one last turn', () => {
  // Player 0 has one hidden card left; player 1 has a low board.
  const b0 = [down(5), ...[1, 2, 3, 1, 2, 3, 1, 2, 3, 1, 2].map(up)]; // no identical column
  const b1 = [down(0), ...Array(11).fill(0).map(() => up(0))];
  const g = gameWith(b0, b1);
  g.deck.push(2);
  applyAction(g, 0, { type: 'draw' });
  applyAction(g, 0, { type: 'swapDrawn', pos: 0 }); // player 0 closes
  assert.equal(g.closer, 0);
  assert.equal(g.current, 1);
  g.deck.push(12);
  applyAction(g, 1, { type: 'draw' });
  applyAction(g, 1, { type: 'discardDrawn', pos: 0 });
  const h = g.history[0];
  assert.deepEqual(h.raw, [23, 0]);
  assert.deepEqual(h.scores, [46, 0]);
  assert.equal(h.doubled, 0);
});

test('empty draw pile: reshuffle keeps the discard top card', () => {
  const g = gameWith(Array(12).fill(0).map(() => down(4)), Array(12).fill(0).map(() => down(4)));
  g.deck = [];
  g.discard = [1, 2, 3, 9];
  applyAction(g, 0, { type: 'draw' });
  assert.deepEqual(g.discard, [9]);
  assert.equal(g.deck.length, 2);
  assert.equal(g.reshuffles, 1);
});

test('empty draw pile with endRound rule ends the round', () => {
  const rules = validateRules({ ...cfg.rules, emptyDrawPile: 'endRound' });
  const g = gameWith(Array(12).fill(0).map(() => down(4)), Array(12).fill(0).map(() => down(4)), rules);
  g.deck = [];
  applyAction(g, 0, { type: 'draw' });
  assert.equal(g.phase, 'roundOver');
  assert.equal(g.history[0].stalled, true);
});

test('alternate first player switches starter between rounds', () => {
  const rules = validateRules({ ...cfg.rules, firstPlayer: 'alternate' });
  const g = createGame(rules, makeRng(5));
  g.history.push({ starter: 1, closer: null });
  for (const p of [0, 1]) for (const a of legalActions(g, p).slice(0, 2)) applyAction(g, p, a);
  assert.equal(g.current, 0);
});

// ------------------------------------------------------------------ more than 2 players

const line = (vals, hiddenFirst) => [hiddenFirst === undefined ? null : down(hiddenFirst), ...vals.map(up)].filter(Boolean);
const noColumn = [1, 2, 3, 1, 2, 3, 1, 2, 3, 1, 2]; // 11 face-up cards, no identical column

test('3 players: turn order, closer then every other player plays once more', () => {
  const g = createGame(cfg.rules, makeRng(7), 3);
  g.boards = [line(noColumn, 5), line(Array(11).fill(4), 4), line(Array(11).fill(0), 0)];
  g.phase = 'turn'; g.current = 1; g.step = 'choose'; g.starter = 1;
  // Player 1 discards a drawn card: next is player 2, then player 0
  g.deck.push(9);
  applyAction(g, 1, { type: 'draw' });
  applyAction(g, 1, { type: 'discardDrawn', pos: 0 });
  assert.equal(g.closer, 1); // player 1 revealed the last hidden card
  assert.equal(g.current, 2);
  g.deck.push(9);
  applyAction(g, 2, { type: 'draw' });
  applyAction(g, 2, { type: 'discardDrawn', pos: 0 });
  assert.equal(g.phase, 'turn');
  assert.equal(g.current, 0);
  g.deck.push(9);
  applyAction(g, 0, { type: 'draw' });
  applyAction(g, 0, { type: 'discardDrawn', pos: 0 });
  assert.equal(g.phase, 'roundOver'); // player 1 does not play again
  assert.equal(g.history[0].turns, 3);
});

test('3 players: closer doubled when another player has an equal score (official example)', () => {
  // Official example: A closes with 10, B has 24, C has 10 -> A scores 20
  const g = createGame(cfg.rules, makeRng(8), 3);
  const ten = [0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0, 4]; // sum 10, columns not identical
  g.boards = [[down(4), ...[0, 1, 0, 0, 2, 0, 0, 3, 0, 0, 0].map(up)], ten.map(up).map((s, i) => (i === 0 ? down(s.v) : s)), [up(12), up(12), down(0), ...[0, 0, 0, 0, 0, 0, 0, 0, 0].map(up)]];
  g.boards[2][3] = up(0);
  g.phase = 'turn'; g.current = 0; g.step = 'choose'; g.starter = 0;
  g.deck.push(4);
  applyAction(g, 0, { type: 'draw' });
  applyAction(g, 0, { type: 'swapDrawn', pos: 0 }); // player 0 closes with 10
  g.deck.push(12);
  applyAction(g, 1, { type: 'draw' });
  applyAction(g, 1, { type: 'discardDrawn', pos: 0 }); // player 1 reveals its 0: total 10
  g.deck.push(12);
  applyAction(g, 2, { type: 'draw' });
  applyAction(g, 2, { type: 'discardDrawn', pos: 2 }); // player 2 reveals its 0: total 24
  const h = g.history[0];
  assert.deepEqual(h.raw, [10, 10, 24]);
  assert.deepEqual(h.scores, [20, 10, 24]);
  assert.equal(h.doubled, 0);
});

test('3 players: closer strictly lowest is not doubled', () => {
  const g = createGame(cfg.rules, makeRng(9), 3);
  g.boards = [line(Array(11).fill(0), 1), line(Array(11).fill(5), 5), line(Array(11).fill(4), 4)];
  g.boards[1][1] = up(6); g.boards[2][1] = up(6); // break the identical columns
  g.boards[0][1] = up(-1); g.boards[1][4] = up(7); g.boards[2][4] = up(7);
  g.phase = 'turn'; g.current = 0; g.step = 'choose'; g.starter = 0;
  g.deck.push(9);
  applyAction(g, 0, { type: 'draw' });
  applyAction(g, 0, { type: 'discardDrawn', pos: 0 });
  for (const p of [1, 2]) {
    g.deck.push(9);
    applyAction(g, p, { type: 'draw' });
    applyAction(g, p, { type: 'discardDrawn', pos: 0 });
  }
  const h = g.history[0];
  assert.equal(h.doubled, null);
  assert.deepEqual(h.scores, h.raw);
});

test('4 players: deal, views and actions of every seat', () => {
  const g = createGame(cfg.rules, makeRng(10), 4);
  assert.equal(g.boards.length, 4);
  assert.equal(g.deck.length, 150 - 4 * 12 - 1);
  for (let p = 0; p < 4; p++) for (const a of legalActions(g, p).slice(0, 2)) applyAction(g, p, a);
  assert.equal(g.phase, 'turn');
  const v = getView(g, 3);
  assert.equal(v.boards.length, 4);
  assert.equal(v.totals.length, 4);
  assert.throws(() => applyAction(g, 4, { type: 'draw' }), (e) => e.code === 'badPlayer');
});

test('game over: equal lowest totals share the win', () => {
  const g = createGame(cfg.rules, makeRng(11), 3);
  g.totals = [40, 95, 41]; // player 0 closes with 1 and is doubled (player 2 also has 1): 42 each
  g.boards = [line(Array(11).fill(0), 0), line(Array(11).fill(10), 10), line(Array(11).fill(0), 0)];
  g.boards[1][1] = up(11); g.boards[1][4] = up(12);
  g.boards[0][1] = up(1); g.boards[2][1] = up(1);
  g.phase = 'turn'; g.current = 0; g.step = 'choose'; g.starter = 0;
  for (const p of [0, 1, 2]) {
    g.deck.push(-2);
    applyAction(g, p, { type: 'draw' });
    applyAction(g, p, { type: 'discardDrawn', pos: 0 });
  }
  assert.equal(g.phase, 'gameOver');
  assert.deepEqual(g.winners, [0, 2]);
  assert.equal(g.winner, -1);
});

test('player count is limited by the deck and the official maximum', () => {
  assert.throws(() => createGame(cfg.rules, makeRng(1), 1), RangeError);
  assert.throws(() => createGame(cfg.rules, makeRng(1), 9), RangeError);
  assert.ok(createGame(cfg.rules, makeRng(1), 8));
});
