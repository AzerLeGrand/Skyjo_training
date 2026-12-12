/**
 * Game modes: configuration, joker and row rules, "highest total wins", rooms and AI.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, validateConfig, readConfigData } from '../src/server/config.js';
import { findMode } from '../src/server/modes.js';
import { createRoomManager } from '../src/server/rooms.js';
import { makeRng } from '../src/shared/rng.js';
import { createGame, applyAction, deckTotal, getView } from '../src/shared/rules.js';
import { clearLines, JOKER } from '../src/shared/board.js';
import { adaptView } from '../src/ai/adapt.js';
import { createAiPlayer } from '../src/ai/levels.js';
import { loadLevelModels, neuralLevelModes } from '../src/ai/neural/nodeModels.js';

const cfg = loadConfig(null);
const up = (v) => ({ v, up: true, gone: false });
const down = (v) => ({ v, up: false, gone: false });
const rulesOf = (id) => findMode(cfg.modes, id).rules;

test('each mode merges its rule values over the classic rules', () => {
  assert.equal(findMode(cfg.modes).id, 'classique');
  assert.equal(rulesOf('classique').endScore, cfg.rules.endScore);
  assert.equal(rulesOf('rapide').endScore, 50);
  assert.equal(rulesOf('mini').columns, 3);
  assert.equal(rulesOf('mini').rows, cfg.rules.rows);
  assert.equal(rulesOf('jokers').jokers.count, 7);
  assert.equal(deckTotal(rulesOf('jokers')), 157);
  assert.equal(rulesOf('inverse').goal, 'highest');
  assert.equal(findMode(cfg.modes, 'nope'), null);
});

test('a disabled mode is not offered, an invalid mode stops the configuration', () => {
  const data = readConfigData(null).data;
  data.modes.list.find(m => m.id === 'mini').enabled = false;
  assert.equal(findMode(validateConfig(data).modes, 'mini'), null);
  data.modes.list.find(m => m.id === 'rapide').rules = { endScore: 0 };
  assert.throws(() => validateConfig(data), /modes\.list\[rapide\]\.rules\.endScore/);
});

test('a joker completes a column; a column of jokers is removed too', () => {
  const rules = rulesOf('jokers');
  const board = [up(5), up(JOKER), up(5), up(JOKER), up(JOKER), up(JOKER), up(5), up(JOKER), up(6), down(1), up(1), up(1)];
  const discard = [];
  assert.deepEqual(clearLines(rules, board, discard), { columns: 2, rows: 0 });
  assert.deepEqual(board.map(s => s.gone), [true, true, true, true, true, true, false, false, false, false, false, false]);
  assert.deepEqual(discard, [5, JOKER, 5, JOKER, JOKER, JOKER]);
});

test('rows of identical cards are removed when rowClear is enabled', () => {
  const rules = Object.freeze({ ...rulesOf('jokers'), rowClear: { enabled: true } });
  // Row 0 = slots 0, 3, 6, 9: 4, joker, 4, 4
  const board = [up(4), up(1), up(2), up(JOKER), up(3), up(8), up(4), up(9), up(7), up(4), up(0), up(11)];
  assert.deepEqual(clearLines(rules, board, []), { columns: 0, rows: 1 });
  assert.deepEqual([0, 3, 6, 9].map(i => board[i].gone), [true, true, true, true]);
  assert.equal(board.filter(s => s.gone).length, 4);
});

test('jokers count their points at the end of a round', () => {
  const g = createGame(rulesOf('jokers'), makeRng(3));
  g.boards = [
    [up(JOKER), up(1), up(2), up(3), up(4), up(5), up(6), up(7), up(8), up(9), up(10), down(11)],
    [up(0), up(0), up(1), up(2), up(3), up(4), up(5), up(6), up(7), up(8), up(9), up(10)]
  ];
  g.phase = 'turn'; g.current = 0; g.step = 'drawn'; g.drawn = 12; g.starter = 0;
  applyAction(g, 0, { type: 'discardDrawn', pos: 11 }); // player 0 closes
  applyAction(g, 1, { type: 'draw' });
  applyAction(g, 1, { type: 'discardDrawn', pos: null });
  assert.equal(g.history[0].raw[0], 0 + 1 + 2 + 3 + 4 + 5 + 6 + 7 + 8 + 9 + 10 + 11);
});

test('highest total wins; the closer is halved unless strictly the highest', () => {
  const rules = rulesOf('inverse');
  const g = createGame(rules, makeRng(4));
  const line = (vals) => vals.map(up);
  g.boards = [line([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 0]), line([12, 12, 11, 11, 10, 10, 9, 9, 8, 8, 7, 7])];
  g.boards[0][11] = down(1);
  g.phase = 'turn'; g.current = 0; g.step = 'drawn'; g.drawn = 2; g.starter = 0;
  g.totals = [990, 0];
  applyAction(g, 0, { type: 'discardDrawn', pos: 11 }); // player 0 closes with 67
  applyAction(g, 1, { type: 'draw' });
  applyAction(g, 1, { type: 'discardDrawn', pos: null });
  const h = g.history[0];
  assert.equal(h.raw[0], 67);
  assert.equal(h.doubled, 0);
  assert.equal(h.scores[0], 33); // 67 / 2 rounded down
  assert.equal(h.scores[1], 114);
  // 990 + 33 reaches 1000: the game is over and the highest total wins
  assert.equal(g.phase, 'gameOver');
  assert.deepEqual(g.totals, [1023, 114]);
  assert.equal(g.winner, 0);
});

test('rooms are created in a mode, saved with it and restored with its rules', () => {
  const rooms = createRoomManager(cfg);
  assert.throws(() => rooms.create('Noah', {}, 2, 'nope'), /badMode/);
  const { room } = rooms.create('Noah', {}, 2, 'mini');
  rooms.join(room.code, 'Lea', {});
  assert.equal(room.game.boards[0].length, 9);
  assert.equal(rooms.stateFor(room, 0).mode, 'mini');
  const snap = JSON.parse(JSON.stringify(rooms.snapshot()));
  assert.equal(snap[0].mode, 'mini');
  const other = createRoomManager(cfg);
  other.restore(snap);
  const back = other.snapshot()[0];
  assert.equal(back.mode, 'mini');
  // A room saved before the modes existed is a game of the default mode
  delete snap[0].mode;
  const old = createRoomManager(cfg);
  old.restore(snap);
  assert.equal(old.snapshot()[0].mode, 'classique');
  rooms.close(); other.close(); old.close();
});

test('the AI sees jokers as plain cards and mirrors values when the highest total wins', () => {
  const g = createGame(rulesOf('jokers'), makeRng(5));
  const v = getView(g, 0);
  assert.equal(adaptView(getView(createGame(cfg.rules, makeRng(5)), 0)).view.rules, cfg.rules); // classic: unchanged
  const a = adaptView({ ...v, discard: [JOKER] }).view;
  assert.equal(a.discard[0], 0);
  assert.equal(a.rules.jokers.count, 0);
  assert.equal(a.rules.distribution[0], 15 + 7);
  const inv = getView(createGame(rulesOf('inverse'), makeRng(5)), 0);
  const m = adaptView({ ...inv, discard: [12] });
  assert.equal(m.mirror, true);
  assert.equal(m.view.discard[0], -2); // (-2 + 12) - 12
  assert.equal(m.view.rules.distribution[12], 5); // the five -2 cards
});

test('every AI level plays a whole round in every mode offered in solo', () => {
  loadLevelModels(cfg);
  const neural = neuralLevelModes(cfg); // neural levels: only the modes their model fits
  for (const mode of cfg.modes.list.filter(m => m.solo)) {
    for (const lv of cfg.ai.levels) {
      if (neural[lv.id] && !neural[lv.id].modes.includes(mode.id)) continue;
      const rng = makeRng(11);
      const ai = createAiPlayer(cfg, lv.id, rng, { minWorlds: 2, maxWorlds: 2 });
      const g = createGame(mode.rules, rng);
      for (let p = 0; p < 2; p++) for (const pos of ai.chooseInitialReveals(getView(g, p))) applyAction(g, p, { type: 'reveal', pos });
      while (g.phase === 'turn') applyAction(g, g.current, ai.decide(getView(g, g.current)));
      assert.ok(g.history.length === 1, `${mode.id} / ${lv.id}`);
    }
  }
});

test('neural levels are offered only in the modes their model fits', () => {
  const neural = neuralLevelModes(cfg);
  for (const lv of cfg.ai.levels.filter(l => l.type === 'neural')) {
    const modes = neural[lv.id].modes;
    assert.ok(!neural[lv.id].error, neural[lv.id].error);
    assert.ok(modes.includes('classique'), `${lv.id}: classique`);
    for (const id of ['mini', 'jokers', 'inverse']) {
      if (cfg.modes.list.some(m => m.id === id && m.solo)) assert.ok(!modes.includes(id), `${lv.id}: ${id}`);
    }
  }
});
