#!/usr/bin/env node
/**
 * Training games of the neural AI, played in parallel worker threads, recorded as training data.
 *
 * Usage:
 *   node training/selfplay/run.js --out <folder> [--model <file>] [--random] [--warmup]
 *                                 [--games N] [--cycle N] [--keep]
 *   --model <file>  model to play (path without .json/.bin, e.g. models/pito-v1)
 *   --random        play a network with random weights (speed measurement, tests)
 *   --warmup        warm-up games: both players use selfplay.warmup.strategy, no network
 *   --games N       number of games (default: selfplay.games of training/config.yml)
 *   --cycle N       cycle number of the training loop (changes the seeds)
 *   --keep          add to an existing folder instead of refusing it
 * Writes <folder>/shard-<worker>.bin (records.js) and <folder>/meta.json (layout, encoder spec,
 * settings, speed). Prints the speed: games per second, time per decision.
 */
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join, resolve } from 'node:path';
import { openSync, writeSync, closeSync, mkdirSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { loadConfig, ConfigError } from '../../src/server/config.js';
import { findMode } from '../../src/server/modes.js';
import { makeRng } from '../../src/shared/rng.js';
import { createGame, applyAction, getView, startNextRound, legalActions } from '../../src/shared/rules.js';
import { createHeuristicBot } from '../../src/ai/heuristic.js';
import { createNeuralAI } from '../../src/ai/neural/neuralAi.js';
import { contextFor, fromView } from '../../src/ai/neural/position.js';
import { encoderSpec, encodePosition, encodeRoundOver, newInputs } from '../../src/ai/neural/encode.js';
import { parseModel, randomModel } from '../../src/ai/neural/net.js';
import { readModel } from '../../src/ai/neural/nodeModels.js';
import { loadTrainingSettings } from './settings.js';
import { FLAGS, recordLayout, writeRecord } from './records.js';

const now = () => globalThis.performance.now();

// ------------------------------------------------------------------ worker side

/** Players of a worker: the network (both seats share it) or the warm-up strategy. */
function makePlayers(job, cfg, settings, spec, rng) {
  if (job.policy === 'warmup') {
    const st = cfg.strategies[settings.selfplay.warmup.strategy];
    return {
      neural: null,
      seats: [0, 1].map(() => createHeuristicBot(st, { rng, opponentModel: st })),
      warmupEpsilon: settings.selfplay.warmup.epsilon,
      keep: settings.selfplay.warmup.keep,
      rng
    };
  }
  const m = job.model
    ? readModel(basename(job.model), dirname(job.model))
    : (() => { const r = randomModel(spec, settings.network.hidden, makeRng(settings.selfplay.seed)); return parseModel(r.meta, r.buffer); })();
  const ai = createNeuralAI({ model: m, rng, ...settings.selfplay.search, explore: settings.selfplay.explore });
  return { neural: ai, seats: [ai, ai], keep: 1 };
}

/**
 * Play one game and return its records (outcome and round points filled in).
 */
function playGame(rules, ctx, spec, players, gameRng, gameIndex, stats) {
  const game = createGame(rules, gameRng);
  const records = [];
  let roundStart = 0;
  const x = newInputs(spec);
  const NONE = { win: NaN, roundDiff: NaN }; // no network (warm-up games)
  const add = (seat, flags, pred, encodeFn) => {
    encodeFn(x);
    records.push({
      cats: x.cats.slice(), dense: x.dense.slice(), outcome: 0, roundDiff: 0,
      pred: pred.win, predDiff: pred.roundDiff, game: gameIndex, ply: records.length, flags, seat
    });
  };
  for (;;) {
    if (game.phase === 'setup') {
      for (let p = 0; p < 2; p++) {
        for (const pos of players.seats[p].chooseInitialReveals(getView(game, p))) applyAction(game, p, { type: 'reveal', pos });
      }
    }
    let explored = false;
    while (game.phase === 'turn') {
      const p = game.current;
      const view = getView(game, p);
      let action;
      if (players.neural) {
        const t0 = now();
        const res = players.neural.choose(view);
        stats.ms += now() - t0;
        stats.evals += res.evals;
        stats.decisions++;
        action = res.action;
        if (res.explored) explored = true;
      } else {
        // Warm-up: sometimes a random legal move, so that the data also shows bad moves and
        // what they lead to (the network must rank every move, not only the strategy's ones)
        const eps = players.warmupEpsilon;
        if (eps > 0 && players.rng() < eps) {
          const legal = legalActions(game, p);
          action = legal[Math.floor(players.rng() * legal.length)];
          explored = true;
        } else {
          action = players.seats[p].decide(view);
        }
        stats.decisions++;
      }
      applyAction(game, p, action);
      const turnOver = game.phase !== 'turn' || game.current !== p || game.step === 'choose';
      if (!turnOver) continue;
      const flags = explored ? FLAGS.EXPLORED : 0;
      explored = false;
      if (game.phase === 'turn') {
        // Warm-up: only a share of the positions is kept (positions of a game are much alike)
        if (players.keep < 1 && players.rng() >= players.keep) continue;
        const after = getView(game, p);
        const pred = players.neural ? players.neural.valueOfView(after) : NONE;
        add(p, flags, pred, (out) => encodePosition(fromView(after), out));
      } else if (game.phase === 'roundOver') {
        for (const q of [p, 1 - p]) {
          const v = getView(game, q);
          const pred = players.neural ? players.neural.valueOfView(v) : NONE;
          add(q, flags | FLAGS.ROUND_OVER | (q === p ? 0 : FLAGS.TWIN), pred,
            (out) => encodeRoundOver(ctx, game.totals[q], game.totals[1 - q], out));
        }
      }
    }
    // Round points of the round just played, for its in-round records
    const h = game.history[game.history.length - 1];
    for (let i = roundStart; i < records.length; i++) {
      const r = records[i];
      if (!(r.flags & FLAGS.ROUND_OVER)) r.roundDiff = h.scores[1 - r.seat] - h.scores[r.seat];
    }
    roundStart = records.length;
    if (game.phase === 'gameOver') break;
    startNextRound(game);
  }
  for (const r of records) r.outcome = game.winner === -1 ? 0.5 : (game.winner === r.seat ? 1 : 0);
  stats.rounds += game.round;
  return records;
}

function runWorker(job) {
  const cfg = loadConfig();
  const settings = loadTrainingSettings();
  const rules = findMode(cfg.modes, settings.selfplay.mode).rules;
  const ctx = contextFor(rules);
  const spec = encoderSpec(rules);
  const layout = recordLayout(spec);
  const rng = makeRng(job.seed);
  const players = makePlayers(job, cfg, settings, spec, rng);
  const fd = openSync(job.file, 'a');
  const stats = { games: 0, records: 0, rounds: 0, decisions: 0, ms: 0, evals: 0 };
  try {
    for (let i = 0; i < job.games; i++) {
      const records = playGame(rules, ctx, spec, players, makeRng(job.seed * 31 + i), i + job.firstGame, stats);
      const buf = Buffer.alloc(records.length * layout.size);
      const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      records.forEach((r, k) => writeRecord(view, k * layout.size, layout, r));
      writeSync(fd, buf);
      stats.games++;
      stats.records += records.length;
      parentPort.postMessage({ progress: 1, records: records.length });
    }
  } finally {
    closeSync(fd);
  }
  return stats;
}

if (!isMainThread) {
  try {
    parentPort.postMessage({ result: runWorker(workerData) });
  } catch (err) {
    parentPort.postMessage({ error: err.stack || err.message });
  }
}

// ------------------------------------------------------------------ main side

function parseArgs(argv) {
  const out = { out: null, model: null, random: false, warmup: false, games: null, cycle: 0, keep: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new ConfigError(`${a} expects a value`);
      return argv[++i];
    };
    if (a === '--out') out.out = resolve(value());
    else if (a === '--model') out.model = resolve(value());
    else if (a === '--random') out.random = true;
    else if (a === '--warmup') out.warmup = true;
    else if (a === '--keep') out.keep = true;
    else if (a === '--games' || a === '--cycle') {
      const n = Number(value());
      if (!Number.isInteger(n) || n < (a === '--games' ? 1 : 0)) throw new ConfigError(`${a} expects an integer`);
      out[a.slice(2)] = n;
    } else throw new ConfigError('Unknown option: ' + a);
  }
  if (!out.out) throw new ConfigError('--out <folder> is required');
  if ([out.model !== null, out.random, out.warmup].filter(Boolean).length !== 1) {
    throw new ConfigError('Choose exactly one of --model <file>, --random, --warmup');
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = loadConfig();
  const settings = loadTrainingSettings();
  const sp = settings.selfplay;
  const mode = findMode(cfg.modes, sp.mode);
  if (!mode) throw new ConfigError(`Unknown or disabled game mode in training setting selfplay.mode: ${sp.mode}`);
  if (!cfg.strategies[sp.warmup.strategy]) throw new ConfigError(`Unknown strategy in selfplay.warmup.strategy: ${sp.warmup.strategy}`);
  const spec = encoderSpec(mode.rules); // throws if the rules are not supported
  const layout = recordLayout(spec);
  if (args.model) readModel(basename(args.model), dirname(args.model)); // fail early on a bad model

  if (existsSync(args.out) && readdirSync(args.out).some(f => f.startsWith('shard-')) && !args.keep) {
    throw new ConfigError(`${args.out} already holds training data (use --keep to add to it)`);
  }
  mkdirSync(args.out, { recursive: true });
  const games = args.games ?? sp.games;
  const workers = Math.min(games, sp.workers || Math.max(1, availableParallelism() - 1));
  const policy = args.warmup ? 'warmup' : 'neural';
  const what = args.warmup ? `warm-up (${sp.warmup.strategy})` : args.model ? `model ${args.model}` : 'random network';
  console.log(`Self-play: ${games} games, ${what}, mode ${sp.mode}, ${workers} workers -> ${args.out}`);

  const t0 = Date.now();
  const file = fileURLToPath(import.meta.url);
  const stamp = Date.now() % 1e6; // with --keep, new shards do not overwrite the old ones' game numbers
  let done = 0, records = 0, shown = 0;
  const jobs = [];
  let firstGame = 0;
  for (let w = 0; w < workers; w++) {
    const n = Math.floor(games / workers) + (w < games % workers ? 1 : 0);
    const job = {
      policy, model: args.model, games: n, firstGame,
      seed: Math.floor(sp.seed) * 1000003 + args.cycle * 7919 + w * 104729 + (args.keep ? stamp : 0),
      file: join(args.out, `shard-${String(w).padStart(2, '0')}${args.keep ? '-' + stamp : ''}.bin`)
    };
    firstGame += n;
    jobs.push(new Promise((resolveJob, reject) => {
      const worker = new Worker(file, { workerData: job });
      worker.on('message', (m) => {
        if (m.progress) {
          done++;
          records += m.records;
          // Progress line, refreshed at most once per second
          if (Date.now() - shown >= 1000 || done === games) {
            shown = Date.now();
            const s = (Date.now() - t0) / 1000;
            process.stdout.write(`\r  ${done}/${games} games, ${records} states, ${(done / s).toFixed(2)} games/s   `);
          }
        } else if (m.error) reject(new Error(m.error));
        else if (m.result) resolveJob(m.result);
      });
      worker.on('error', reject);
      worker.on('exit', (code) => { if (code !== 0) reject(new Error('worker exited with code ' + code)); });
    }));
  }
  const parts = await Promise.all(jobs);
  const total = parts.reduce((a, b) => { for (const k of Object.keys(a)) a[k] += b[k]; return a; });
  const seconds = (Date.now() - t0) / 1000;
  const speed = {
    seconds: Math.round(seconds),
    gamesPerSecond: total.games / seconds,
    statesPerGame: total.records / total.games,
    roundsPerGame: total.rounds / total.games,
    msPerDecision: total.decisions && total.ms ? total.ms / total.decisions : null,
    evalsPerDecision: total.decisions && total.evals ? total.evals / total.decisions : null
  };
  process.stdout.write('\n');
  console.log(`  ${total.games} games, ${total.records} states in ${speed.seconds} s: ${speed.gamesPerSecond.toFixed(2)} games/s`);
  if (speed.msPerDecision !== null) {
    console.log(`  ${speed.msPerDecision.toFixed(2)} ms and ${Math.round(speed.evalsPerDecision)} network evaluations per decision (per thread)`);
  }
  const meta = {
    format: 'skyjo-selfplay', version: 1,
    encoder: spec, record: layout, flags: FLAGS,
    policy, model: args.model, cycle: args.cycle, mode: sp.mode,
    settings: { network: settings.network, selfplay: sp },
    games: total.games, records: total.records, speed,
    createdAt: new Date().toISOString()
  };
  delete meta.record.byField;
  writeFileSync(join(args.out, args.keep ? `meta-${stamp}.json` : 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
}

if (isMainThread) {
  main().catch((err) => {
    console.error(err instanceof ConfigError ? err.message : err);
    process.exit(1);
  });
}
