/**
 * Merge of the default configuration with the personal overrides (config.yml).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeConfig, diffEntries, buildFromEntries, unknownPaths, formatPath } from '../src/server/configMerge.js';

const defaults = {
  server: { host: '127.0.0.1', port: 3000 },
  delays: [500, 1000],
  levels: [{ id: 'facile', menu: true, worlds: 10 }, { id: 'expert', menu: false, worlds: 600 }]
};

test('overrides change only the given keys, id lists are merged by id', () => {
  const over = { server: { port: 3001 }, delays: [200], levels: [{ id: 'expert', menu: true }] };
  const m = mergeConfig(defaults, over);
  assert.deepEqual(m.server, { host: '127.0.0.1', port: 3001 });
  assert.deepEqual(m.delays, [200]);
  assert.deepEqual(m.levels, [{ id: 'facile', menu: true, worlds: 10 }, { id: 'expert', menu: true, worlds: 600 }]);
  assert.equal(defaults.levels[1].menu, false, 'defaults are not modified');
});

test('diffEntries keeps only the differences and buildFromEntries rebuilds them', () => {
  const full = mergeConfig(defaults, { server: { port: 3001 }, levels: [{ id: 'expert', worlds: 400 }] });
  const entries = diffEntries(defaults, full);
  assert.deepEqual(entries.map((e) => formatPath(e.path)), ['server.port', 'levels[expert].worlds']);
  const over = buildFromEntries(entries);
  assert.deepEqual(over, { server: { port: 3001 }, levels: [{ id: 'expert', worlds: 400 }] });
  assert.deepEqual(mergeConfig(defaults, over), full);
});

test('unknown settings are reported, new id items are not', () => {
  const over = { server: { prot: 1 }, nope: true, levels: [{ id: 'new', menu: true }, { id: 'facile', typo: 1 }] };
  assert.deepEqual(unknownPaths(defaults, over).map(formatPath), ['server.prot', 'nope', 'levels[facile].typo']);
});
