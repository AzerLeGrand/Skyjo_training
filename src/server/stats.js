/**
 * Game statistics per pseudo, kept in a JSON file (small volume: two players).
 * Writes are serialized and atomic (temporary file + rename) so a crash never leaves
 * a half-written file.
 */
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { log } from './logger.js';

export const MODES = ['solo', 'online'];
export const RESULTS = ['win', 'loss', 'draw'];

/** Error for an invalid stats payload. */
export class StatsError extends Error {
  constructor(msg) { super(msg); this.name = 'StatsError'; this.status = 400; }
}

const keyOf = (pseudo) => pseudo.trim().toLocaleLowerCase('fr');
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Per-round summary of a finished game, from the point of view of seat p. */
export function roundsFor(history, p) {
  return history.map(h => ({
    me: h.scores[p],
    opp: h.scores[1 - p],
    closer: h.closer === null ? null : h.closer === p ? 'me' : 'opp',
    doubledMe: h.doubled === p,
    columns: h.columns[p]
  }));
}

/**
 * Validate a game record sent by a client (solo games) and return a clean copy.
 * @param {object} body
 * @param {object} cfg
 */
export function validateRecord(body, cfg) {
  if (!body || typeof body !== 'object') throw new StatsError('body');
  const { mode, level, result, totals, rounds, review } = body;
  if (mode !== 'solo') throw new StatsError('mode'); // online games are recorded by the server itself
  if (!cfg.ai.levels.some(l => l.id === level)) throw new StatsError('level');
  if (!RESULTS.includes(result)) throw new StatsError('result');
  if (!Array.isArray(totals) || totals.length !== 2 || !totals.every(isNum)) throw new StatsError('totals');
  if (!Array.isArray(rounds) || rounds.length < 1 || rounds.length > cfg.rules.guards.maxRounds) throw new StatsError('rounds');
  const clean = rounds.map((r) => {
    if (!r || !isNum(r.me) || !isNum(r.opp) || !Number.isInteger(r.columns) || typeof r.doubledMe !== 'boolean' ||
      ![null, 'me', 'opp'].includes(r.closer)) throw new StatsError('round');
    return { me: r.me, opp: r.opp, closer: r.closer, doubledMe: r.doubledMe, columns: r.columns };
  });
  let rev = null;
  if (review !== undefined && review !== null) {
    if (!isNum(review.cost) || !Number.isInteger(review.moves) || review.moves < 0) throw new StatsError('review');
    rev = { cost: review.cost, moves: review.moves };
  }
  return { mode, level, result, totals: totals.slice(), rounds: clean, review: rev };
}

/** Aggregate a list of game records. */
export function aggregate(games) {
  const a = { games: games.length, wins: 0, losses: 0, draws: 0, rounds: 0, myPoints: 0, oppPoints: 0,
    closes: 0, doubled: 0, columns: 0, reviewCost: 0, reviewMoves: 0 };
  for (const g of games) {
    if (g.result === 'win') a.wins++; else if (g.result === 'loss') a.losses++; else a.draws++;
    for (const r of g.rounds) {
      a.rounds++;
      a.myPoints += r.me; a.oppPoints += r.opp; a.columns += r.columns;
      if (r.closer === 'me') a.closes++;
      if (r.doubledMe) a.doubled++;
    }
    if (g.review) { a.reviewCost += g.review.cost; a.reviewMoves += g.review.moves; }
  }
  const R = a.rounds || 1, G = a.games || 1;
  return {
    games: a.games, wins: a.wins, losses: a.losses, draws: a.draws,
    winRate: a.wins / G,
    avgRoundScore: a.myPoints / R,
    avgOppRoundScore: a.oppPoints / R,
    closeRate: a.closes / R,
    doubledRate: a.doubled / R,
    columnsPerRound: a.columns / R,
    avgMoveCost: a.reviewMoves ? a.reviewCost / a.reviewMoves : null
  };
}

/**
 * Create the stats store.
 * @param {object} cfg - validated configuration.
 */
export async function createStatsStore(cfg) {
  const file = cfg.server.statsFile;
  let data = { version: 1, players: {} };
  try {
    data = JSON.parse(await readFile(file, 'utf8'));
    if (!data || typeof data.players !== 'object') throw new Error('unexpected content');
  } catch (err) {
    if (err.code !== 'ENOENT') {
      // Keep the unreadable file aside rather than overwrite it.
      const aside = `${file}.broken-${Date.now()}`;
      await rename(file, aside).catch(() => {});
      log.warn(`Stats file unreadable (${err.message}), moved to ${aside}`);
    }
    data = { version: 1, players: {} };
  }

  let chain = Promise.resolve();
  function save() {
    chain = chain.then(async () => {
      await mkdir(dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      await writeFile(tmp, JSON.stringify(data));
      await rename(tmp, file);
    }).catch(err => log.error('Cannot save stats:', err.message));
    return chain;
  }

  return {
    /** Add a game record for a pseudo. */
    add(pseudo, record) {
      const k = keyOf(pseudo);
      const p = data.players[k] || (data.players[k] = { name: pseudo.trim(), games: [] });
      p.games.push({ at: new Date().toISOString(), ...record });
      const max = cfg.server.statsMaxGamesPerPlayer;
      if (p.games.length > max) p.games.splice(0, p.games.length - max);
      return save();
    },
    /** Aggregated stats of a pseudo: solo per level, online per opponent. */
    summary(pseudo) {
      const p = data.players[keyOf(pseudo)];
      const games = p ? p.games : [];
      const groups = {};
      for (const g of games) {
        const key = g.mode === 'solo' ? `solo:${g.level}` : `online:${g.opponent}`;
        (groups[key] || (groups[key] = [])).push(g);
      }
      const out = { pseudo: p ? p.name : pseudo.trim(), solo: {}, online: {} };
      for (const [key, list] of Object.entries(groups)) {
        const [mode, name] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
        out[mode][name] = aggregate(list);
      }
      return out;
    },
    flush: () => chain
  };
}
