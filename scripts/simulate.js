#!/usr/bin/env node
/**
 * Run heuristic strategy simulations from the command line.
 * Usage: node scripts/simulate.js <strategyA> <strategyB> <games> [seed]
 * Strategy names are keys of the "strategies" section of config.yml.
 */
import { loadConfig, ConfigError } from '../src/server/config.js';
import { simulateStrategies } from '../src/ai/simulate.js';
import { randomSeed } from '../src/shared/rng.js';

function usage(msg) {
  if (msg) console.error(msg);
  console.error('Usage: node scripts/simulate.js <strategyA> <strategyB> <games> [seed]');
  process.exit(2);
}

function main() {
  const [nameA, nameB, gamesArg, seedArg] = process.argv.slice(2);
  if (!nameA || !nameB || !gamesArg) usage();
  const games = Number(gamesArg);
  if (!Number.isInteger(games) || games < 1) usage('games must be a positive integer');
  const seed = seedArg === undefined ? randomSeed() : Number(seedArg);
  if (!Number.isFinite(seed)) usage('seed must be a number');

  const cfg = loadConfig();
  const a = cfg.strategies[nameA], b = cfg.strategies[nameB];
  if (!a || !b) usage(`Unknown strategy. Available: ${Object.keys(cfg.strategies).join(', ')}`);

  const t0 = Date.now();
  const r = simulateStrategies(cfg.rules, a, b, games, seed);
  const pct = (x) => (100 * x).toFixed(1).replace('.', ',') + ' %';
  const num = (x) => x.toFixed(2).replace('.', ',');
  console.log(`${nameA} vs ${nameB}: ${games} games, seed ${seed}, ${Date.now() - t0} ms`);
  console.log(`  wins          ${pct(r.winRate[0])} / ${pct(r.winRate[1])}   draws ${pct(r.drawRate)}`);
  console.log(`  rounds/game   ${num(r.avgRounds)}`);
  console.log(`  round score   ${num(r.avgRoundScore[0])} / ${num(r.avgRoundScore[1])}`);
  console.log(`  closes        ${pct(r.closeRate[0])} / ${pct(r.closeRate[1])}`);
  console.log(`  doubled       ${pct(r.doubledRate[0])} / ${pct(r.doubledRate[1])}`);
  console.log(`  columns/round ${num(r.columnsPerRound[0])} / ${num(r.columnsPerRound[1])}`);
}

try {
  main();
} catch (err) {
  console.error(err instanceof ConfigError ? err.message : err);
  process.exit(1);
}
