#!/usr/bin/env node
/**
 * Strength of a model file against an AI level of config.yml, in duplicate games (games 2k and
 * 2k+1 deal the same cards with the seats swapped, as scripts/bench.js), in worker threads.
 * Monte-Carlo levels play their maximum number of worlds, without time limit.
 *
 * Usage: node training/selfplay/evaluate.js --model <file> [--vs levelId] [--games N] [--json <file>]
 *   --model  model to test (path without .json/.bin)
 *   --vs     opponent level (default: evaluation.quick.opponent of training/config.yml)
 *   --games  number of games (default: evaluation.quick.games)
 *   --json   also write the result to this file (used by the training loop)
 * The model plays with the search settings of "ai.neural" in config.yml (as in the real game).
 */
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { basename, dirname, resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import { loadConfig, ConfigError } from '../../src/server/config.js';
import { findMode } from '../../src/server/modes.js';
import { makeRng } from '../../src/shared/rng.js';
import { createAiPlayer } from '../../src/ai/levels.js';
import { playBotGame } from '../../src/ai/simulate.js';
import { createNeuralAI } from '../../src/ai/neural/neuralAi.js';
import { readModel, loadLevelModels } from '../../src/ai/neural/nodeModels.js';
import { loadTrainingSettings } from './settings.js';

// ------------------------------------------------------------------ worker side
function runChunk({ model, vs, games, firstIndex, seed, baseSeed }) {
  const cfg = loadConfig();
  loadLevelModels(cfg);
  const settings = loadTrainingSettings();
  const rules = findMode(cfg.modes, settings.selfplay.mode).rules;
  const rng = makeRng(seed);
  const ai = createNeuralAI({ model: readModel(basename(model), dirname(model)), rng, ...cfg.ai.neural });
  const opp = createAiPlayer(cfg, vs, rng, { thinkMs: Infinity });
  const res = { wins: 0, draws: 0, losses: 0, aiPoints: 0, oppPoints: 0 };
  for (let i = 0; i < games; i++) {
    const index = firstIndex + i;
    const seat = index % 2;
    const r = playBotGame(rules, seat === 0 ? [ai, opp] : [opp, ai], makeRng(baseSeed * 1000003 + Math.floor(index / 2)));
    if (r.winner === -1) res.draws++;
    else if (r.winner === seat) res.wins++;
    else res.losses++;
    res.aiPoints += r.totals[seat];
    res.oppPoints += r.totals[1 - seat];
    parentPort.postMessage({ progress: 1 });
  }
  return res;
}

if (!isMainThread) {
  try {
    parentPort.postMessage({ result: runChunk(workerData) });
  } catch (err) {
    parentPort.postMessage({ error: err.stack || err.message });
  }
}

// ------------------------------------------------------------------ main side
const pct = (x) => (100 * x).toFixed(1).replace('.', ',') + ' %';

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    if (i < 0) return null;
    if (i + 1 >= args.length) throw new ConfigError(`${name} expects a value`);
    return args[i + 1];
  };
  const cfg = loadConfig();
  const settings = loadTrainingSettings();
  const q = settings.evaluation.quick;
  const model = opt('--model') && resolve(opt('--model'));
  if (!model) throw new ConfigError('--model <file> is required');
  readModel(basename(model), dirname(model)); // fail early on a bad model
  const vs = opt('--vs') || q.opponent;
  if (!cfg.ai.levels.some(l => l.id === vs)) throw new ConfigError('Unknown level for --vs: ' + vs);
  const games = opt('--games') ? Number(opt('--games')) : q.games;
  if (!Number.isInteger(games) || games < 2) throw new ConfigError('--games expects an integer >= 2');
  const json = opt('--json');
  const workers = Math.min(games, settings.selfplay.workers || Math.max(1, availableParallelism() - 1));
  const seed = settings.evaluation.seed;
  console.log(`Evaluation: ${model} vs ${vs}, ${games} games, ${workers} workers`);

  const t0 = Date.now();
  const file = fileURLToPath(import.meta.url);
  let done = 0, shown = 0, firstIndex = 0;
  const jobs = [];
  for (let w = 0; w < workers; w++) {
    const n = Math.floor(games / workers) + (w < games % workers ? 1 : 0);
    const data = { model, vs, games: n, firstIndex, seed: seed + w * 7919, baseSeed: seed };
    firstIndex += n;
    jobs.push(new Promise((ok, ko) => {
      const worker = new Worker(file, { workerData: data });
      worker.on('message', (m) => {
        if (m.progress) {
          done++;
          if (Date.now() - shown >= 1000 || done === games) {
            shown = Date.now();
            process.stdout.write(`\r  ${done}/${games} games   `);
          }
        } else if (m.error) ko(new Error(m.error));
        else if (m.result) ok(m.result);
      });
      worker.on('error', ko);
      worker.on('exit', (code) => { if (code !== 0) ko(new Error('worker exited with code ' + code)); });
    }));
  }
  const parts = await Promise.all(jobs);
  const r = parts.reduce((a, b) => { for (const k of Object.keys(a)) a[k] += b[k]; return a; });
  const n = r.wins + r.draws + r.losses;
  const p = r.wins / n;
  const half = 1.96 * Math.sqrt(p * (1 - p) / n); // normal approximation of the 95 % interval
  const out = {
    model, vs, games: n, wins: r.wins, draws: r.draws, losses: r.losses,
    winRate: p, ciLow: Math.max(0, p - half), ciHigh: Math.min(1, p + half),
    avgTotal: r.aiPoints / n, avgOppTotal: r.oppPoints / n, seconds: Math.round((Date.now() - t0) / 1000)
  };
  process.stdout.write('\n');
  console.log(`  wins ${pct(p)} (95 % CI ${pct(out.ciLow)} - ${pct(out.ciHigh)}), draws ${pct(r.draws / n)}, ` +
    `avg total ${out.avgTotal.toFixed(1)} vs ${out.avgOppTotal.toFixed(1)}, ${out.seconds} s`);
  if (json) writeFileSync(json, JSON.stringify(out, null, 2) + '\n');
}

if (isMainThread) {
  main().catch((err) => {
    console.error(err instanceof ConfigError ? err.message : err);
    process.exit(1);
  });
}
