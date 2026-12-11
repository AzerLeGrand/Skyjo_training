/**
 * Action mode: power cards, stars (jokers that give a power card), rows of 4.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/server/config.js';
import { findMode } from '../src/server/modes.js';
import { makeRng } from '../src/shared/rng.js';
import { createGame, applyAction, getView, legalActions, startNextRound, deckTotal, RuleError } from '../src/shared/rules.js';
import { JOKER } from '../src/shared/board.js';

const cfg = loadConfig(null);
const rules = findMode(cfg.modes, 'action').rules;
const up = (v) => ({ v, up: true, gone: false });
const down = (v) => ({ v, up: false, gone: false });
const powerTotal = Object.values(rules.powers.cards).reduce((a, b) => a + b, 0);

/** Game in turn phase, player 0 to choose. */
function turnGame(players = 2, seed = 1) {
  const g = createGame(rules, makeRng(seed), players);
  for (let p = 0; p < players; p++) for (const a of legalActions(g, p).slice(0, rules.initialReveals)) applyAction(g, p, a);
  g.current = 0; g.step = 'choose';
  return g;
}

/** Every card and every power card is somewhere, exactly once. */
function checkConservation(g) {
  let cards = g.deck.length + g.discard.length + (g.drawn !== null ? 1 : 0);
  for (const b of g.boards) for (const s of b) if (!s.gone) cards++;
  assert.equal(cards, deckTotal(rules));
  const powers = g.powerDeck.length + g.powerDiscard.length + g.powerRow.length + g.held.reduce((a, h) => a + h.length, 0);
  assert.equal(powers, powerTotal);
}

test('random legal games run to the end with every card accounted for (2 and 4 players)', () => {
  for (const players of [2, 4]) {
    for (let seed = 1; seed <= 15; seed++) {
      const rng = makeRng(seed * 31);
      const g = createGame(rules, makeRng(seed), players);
      let guard = 0;
      while (g.phase !== 'gameOver' && guard++ < 20000) {
        if (g.phase === 'roundOver') { startNextRound(g); continue; }
        const p = g.phase === 'setup' ? g.revealsDone.findIndex(n => n < rules.initialReveals) : g.current;
        const acts = legalActions(g, p);
        applyAction(g, p, acts[Math.floor(rng() * acts.length)]);
        if (g.phase !== 'gameOver') checkConservation(g);
      }
      assert.equal(g.phase, 'gameOver', `players ${players}, seed ${seed}`);
    }
  }
});

test('taking a power card ends the turn and refills the row', () => {
  const g = turnGame();
  const id = g.powerRow[1];
  applyAction(g, 0, { type: 'takePower', index: 1 });
  assert.deepEqual(g.held[0], [id]);
  assert.equal(g.powerRow.length, rules.powers.visible);
  assert.equal(g.current, 1);
  assert.deepEqual(getView(g, 1).held, [[id], []]);
});

test('peek shows a line of hidden cards to its owner only, until they change', () => {
  const g = turnGame();
  g.held[0] = ['peek'];
  g.boards[0] = [down(1), down(2), down(3), down(4), down(5), down(6), down(7), down(8), down(9), down(10), down(11), up(12)];
  applyAction(g, 0, { type: 'playPower', index: 0, line: 'row', n: 0 }); // slots 0, 3, 6, 9
  const mine = getView(g, 0).boards[0];
  assert.deepEqual([0, 3, 6, 9].map(i => mine[i].v), [1, 4, 7, 10]);
  assert.ok(mine[3].peek && !mine[3].up);
  assert.equal(mine[1].v, null);
  assert.equal(getView(g, 1).boards[0][0].v, null); // not for the opponent
  assert.deepEqual(g.powerDiscard, ['peek']);
  // The peeked card replaced: forgotten
  g.current = 0; g.step = 'choose';
  applyAction(g, 0, { type: 'takeDiscard', pos: 3 });
  assert.ok(!g.peeked[0].includes(3));
});

test('swap exchanges two cards of two players, each keeping its side', () => {
  const g = turnGame();
  g.held[0] = ['swap'];
  g.boards[0][0] = up(12);
  g.boards[1][5] = down(-2);
  applyAction(g, 0, { type: 'playPower', index: 0, pos: 0, target: { player: 1, pos: 5 } });
  assert.deepEqual(g.boards[0][0], down(-2));
  assert.deepEqual(g.boards[1][5], up(12));
  assert.throws(() => { g.current = 0; g.step = 'choose'; g.held[0] = ['swap']; applyAction(g, 0, { type: 'playPower', index: 0, pos: 0, target: { player: 0, pos: 1 } }); },
    (e) => e instanceof RuleError && e.code === 'badTarget');
});

test('double: two more turns for the same player, then the next player', () => {
  const g = turnGame();
  g.held[0] = ['double'];
  applyAction(g, 0, { type: 'playPower', index: 0 });
  assert.equal(g.current, 0);
  applyAction(g, 0, { type: 'draw' });
  applyAction(g, 0, { type: 'swapDrawn', pos: 0 });
  assert.equal(g.current, 0);
  applyAction(g, 0, { type: 'draw' });
  applyAction(g, 0, { type: 'swapDrawn', pos: 1 });
  assert.equal(g.current, 1);
});

test('revealing a star gives a power card before the turn ends', () => {
  const g = turnGame();
  g.boards[0][4] = down(JOKER);
  applyAction(g, 0, { type: 'draw' });
  applyAction(g, 0, { type: 'discardDrawn', pos: 4 });
  assert.equal(g.step, 'star');
  assert.equal(g.current, 0);
  const deckBefore = g.powerDeck.length;
  applyAction(g, 0, { type: 'takeStar', index: -1 });
  assert.equal(g.held[0].length, 1);
  assert.equal(g.powerDeck.length, deckBefore - 1);
  assert.equal(g.current, 1);
});

test('a row of 4 identical cards (star included) is removed, held power cards count at the end', () => {
  const g = turnGame();
  // Row 0 = slots 0, 3, 6, 9
  g.boards[0] = [up(5), up(1), up(2), up(5), up(3), up(4), up(JOKER), up(6), up(7), down(5), up(8), up(9)];
  g.held[0] = ['double', 'swap'];
  applyAction(g, 0, { type: 'draw' });
  applyAction(g, 0, { type: 'discardDrawn', pos: 9 }); // reveals the last card: row removed, round closed
  assert.deepEqual([0, 3, 6, 9].map(i => g.boards[0][i].gone), [true, true, true, true]);
  assert.equal(g.roundRows[0], 1);
  while (g.phase === 'turn') { applyAction(g, g.current, { type: 'draw' }); applyAction(g, g.current, legalActions(g, g.current).find(a => a.type === 'swapDrawn')); }
  const h = g.history[0];
  assert.equal(h.heldPoints[0], 2 * rules.powers.heldPoints);
  assert.equal(h.raw[0], 1 + 2 + 3 + 4 + 6 + 7 + 8 + 9 + 20);
  assert.equal(h.rows[0], 1);
});
