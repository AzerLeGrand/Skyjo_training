#!/usr/bin/env node
/**
 * AI strength measurement: each AI level plays against the benchmark opponent strategy
 * (config.yml > ai.benchmark), alternating seats, games split across worker threads.
 * Monte-Carlo levels use maxWorlds with no time limit (machine-independent results).
 *
 * Usage: node scripts/bench.js [levelId ...] [--games N] [--mode modeId] [--vs levelId]
 * --mode plays the rules of a game mode (config.yml > modes), the default mode otherwise.
 * --vs   plays against an AI level (head to head) instead of the benchmark strategy,
 *        e.g. --vs ancien-expert to compare with the reference level.
 */
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadConfig, ConfigError } from '../src/server/config.js';
import { makeRng } from '../src/shared/rng.js';
import { createHeuristicBot } from '../src/ai/heuristic.js';
import { createAiPlayer } from '../src/ai/levels.js';
import { loadLevelModels } from '../src/ai/neural/nodeModels.js';
import { playBotGame } from '../src/ai/simulate.js';
import { findMode } from '../src/server/modes.js';

// ------------------------------------------------------------------ worker side
function runChunk({ levelId, games, seed, baseSeed, firstIndex, modeId, vsLevel }) {
  const cfg = loadConfig();
  loadLevelModels(cfg); // models of the neural levels (models/)
  const rules = findMode(cfg.modes, modeId).rules;
  const rng = makeRng(seed); // the players' own random choices
  const ai = createAiPlayer(cfg, levelId, rng, { thinkMs: Infinity });
  const oppStrat = cfg.strategies[cfg.ai.benchmark.opponent];
  const opp = vsLevel
    ? createAiPlayer(cfg, vsLevel, rng, { thinkMs: Infinity })
    : createHeuristicBot(oppStrat, { rng, opponentModel: oppStrat });
  const res = { wins: 0, draws: 0, losses: 0, aiPoints: 0, oppPoints: 0, rounds: 0 };
  for (let i = 0; i < games; i++) {
    const index = firstIndex + i;
    const aiSeat = index % 2; // alternate who is player 0
    const bots = aiSeat === 0 ? [ai, opp] : [opp, ai];
    // Duplicate games: games 2k and 2k+1 deal the same cards (same deck order), seats swapped,
    // which removes much of the luck of the deal from the comparison
    const gameRng = makeRng(baseSeed * 1000003 + Math.floor(index / 2));
    const r = playBotGame(rules, bots, gameRng);
    if (r.winner === -1) res.draws++;
    else if (r.winner === aiSeat) res.wins++;
    else res.losses++;
    res.aiPoints += r.totals[aiSeat];
    res.oppPoints += r.totals[1 - aiSeat];
    res.rounds += r.rounds;
    parentPort.postMessage({ progress: 1, win: r.winner === aiSeat ? 1 : 0, draw: r.winner === -1 ? 1 : 0 });
  }
  return res;
}

if (!isMainThread) {
  try {
    parentPort.postMessage({ result: runChunk(workerData) });
  } catch (err) {
    parentPort.postMessage({ error: err.message });
  }
}

// ------------------------------------------------------------------ main side
function benchLevel(levelId, games, seed, workers, modeId, vsLevel) {
  const file = fileURLToPath(import.meta.url);
  const n = Math.min(workers, games);
  const base = Math.floor(games / n);
  let extra = games % n;
  let firstIndex = 0;
  const jobs = [];
  let done = 0, won = 0, drawn = 0;
  for (let w = 0; w < n; w++) {
    const chunk = base + (extra-- > 0 ? 1 : 0);
    const data = { levelId, games: chunk, seed: seed + w * 7919, baseSeed: seed, firstIndex, modeId, vsLevel };
    firstIndex += chunk;
    jobs.push(new Promise((resolve, reject) => {
      const worker = new Worker(file, { workerData: data });
      worker.on('message', (m) => {
        if (m.progress) {
          done++;
          won += m.win;
          drawn += m.draw;
          process.stdout.write(`\r  ${levelId}: ${done}/${games} games, ${won} won, ${drawn} drawn`);
        } else if (m.error) reject(new Error(m.error));
        else if (m.result) resolve(m.result);
      });
      worker.on('error', reject);
      worker.on('exit', (code) => { if (code !== 0) reject(new Error('worker exited with code ' + code)); });
    }));
  }
  return Promise.all(jobs).then((parts) => parts.reduce((a, b) => {
    for (const k of Object.keys(a)) a[k] += b[k];
    return a;
  }));
}

const fmtPct = (x) => (100 * x).toFixed(1).replace('.', ',') + ' %';

async function main() {
  const cfg = loadConfig();
  const b = cfg.ai.benchmark;
  const args = process.argv.slice(2);
  let games = b.games;
  const gi = args.indexOf('--games');
  if (gi >= 0) {
    games = Number(args[gi + 1]);
    if (!Number.isInteger(games) || games < 1) throw new ConfigError('--games expects a positive integer');
    args.splice(gi, 2);
  }
  let modeId = cfg.modes.default;
  const mi = args.indexOf('--mode');
  if (mi >= 0) {
    modeId = args[mi + 1];
    if (!findMode(cfg.modes, modeId)) throw new ConfigError('Unknown or disabled mode: ' + modeId);
    args.splice(mi, 2);
  }
  let vsLevel = null;
  const vi = args.indexOf('--vs');
  if (vi >= 0) {
    vsLevel = args[vi + 1];
    if (!cfg.ai.levels.some(l => l.id === vsLevel)) throw new ConfigError('Unknown level for --vs: ' + vsLevel);
    args.splice(vi, 2);
  }
  const levels = args.length ? args : cfg.ai.levels.map(l => l.id);
  for (const id of levels) if (!cfg.ai.levels.some(l => l.id === id)) throw new ConfigError('Unknown level: ' + id);
  const workers = b.workers || availableParallelism();

  const oppName = vsLevel ? `level ${vsLevel}` : `strategy ${b.opponent}`;
  console.log(`Mode: ${modeId}, opponent: ${oppName}, ${games} games per level, seed ${b.seed}, ${workers} workers`);
  for (const id of levels) {
    const t0 = Date.now();
    const r = await benchLevel(id, games, b.seed, workers, modeId, vsLevel);
    const n = r.wins + r.draws + r.losses;
    const p = r.wins / n;
    const half = 1.96 * Math.sqrt(p * (1 - p) / n); // normal approximation of the 95 % interval
    process.stdout.write('\r');
    console.log(`  ${id.padEnd(10)} wins ${fmtPct(p)} (95 % CI ${fmtPct(Math.max(0, p - half))} - ${fmtPct(Math.min(1, p + half))}), ` +
      `draws ${fmtPct(r.draws / n)}, avg total ${(r.aiPoints / n).toFixed(1)} vs ${(r.oppPoints / n).toFixed(1)}, ` +
      `${((Date.now() - t0) / 1000).toFixed(0)} s`);
    if (id === b.targetLevel && !vsLevel) {
      console.log(`  target: ${fmtPct(b.targetWinRate)} -> ${p >= b.targetWinRate ? 'REACHED' : 'NOT REACHED'}`);
    }
  }
}

if (isMainThread) {
  main().catch((err) => {
    console.error(err instanceof ConfigError ? err.message : err);
    process.exit(1);
  });
}
