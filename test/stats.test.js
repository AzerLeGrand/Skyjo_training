/**
 * Online game records written by the server (2 players and more).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onlineRecord, aggregate } from '../src/server/stats.js';

const round = (scores, closer, doubled) => ({ scores, closer, doubled, columns: scores.map(() => 0) });

test('2 players: per opponent, a tie is a draw', () => {
  const g = { totals: [100, 100], winners: [0, 1], winner: -1, history: [round([10, 5], 0, 0)] };
  const r = onlineRecord(g, ['Noah', 'Lea'], 0);
  assert.equal(r.opponent, 'Lea');
  assert.equal(r.result, 'draw');
  assert.equal(r.rank, undefined);
  assert.deepEqual(r.rounds[0], { me: 10, opp: 5, closer: 'me', doubledMe: true, doubledOpp: false, columns: 0 });
});

test('4 players: shared win, rank, best other score as opponent score', () => {
  const g = { totals: [40, 103, 40, 70], winners: [0, 2], winner: -1, history: [round([4, 20, 6, 9], 1, 1)] };
  const pseudos = ['Noah', 'Lea', 'Sam', 'Lou'];
  const r0 = onlineRecord(g, pseudos, 0);
  assert.equal(r0.result, 'win');
  assert.equal(r0.shared, true);
  assert.equal(r0.rank, 1);
  assert.equal(r0.opponent, null);
  assert.deepEqual(r0.totals, [40, 40]);
  assert.deepEqual(r0.opponents, ['Lea', 'Sam', 'Lou']);
  assert.equal(r0.rounds[0].opp, 6);
  assert.equal(r0.rounds[0].doubledOpp, true);
  const r1 = onlineRecord(g, pseudos, 1);
  assert.equal(r1.result, 'loss');
  assert.equal(r1.rank, 4);
  assert.equal(aggregate([r0, r1]).avgRank, 2.5);
});
