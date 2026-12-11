/**
 * Game statistics per pseudo, kept in a JSON file (small volume: two players).
 * Writes are serialized and atomic (temporary file + rename) so a crash never leaves
 * a half-written file.
 */
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { log } from './logger.js';
import { evaluate, mergeUnlocks, publicList } from './achievements.js';

export const MODES = ['solo', 'online'];
export const RESULTS = ['win', 'loss', 'draw'];

/** Error for an invalid stats payload. */
export class StatsError extends Error {
  constructor(msg) { super(msg); this.name = 'StatsError'; this.status = 400; }
}

export const keyOf = (pseudo) => pseudo.trim().toLocaleLowerCase('fr');
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Per-round summary of a finished game, from the point of view of seat p.
 * With more than 2 players, "opp" is the best (lowest) round score of the other players,
 * so a record keeps the same shape for the stats and the achievements.
 */
export function roundsFor(history, p) {
  return history.map(h => ({
    me: h.scores[p],
    opp: Math.min(...h.scores.filter((_, i) => i !== p)),
    closer: h.closer === null ? null : h.closer === p ? 'me' : 'opp',
    doubledMe: h.doubled === p,
    doubledOpp: h.doubled !== null && h.doubled !== p,
    columns: h.columns[p]
  }));
}

/**
 * Online game record of seat p, written by the server at the end of the game.
 * 2 players: per opponent, a tie is a draw. More players: grouped under "multi",
 * a shared win is a win for each winner; rank = 1 + players with a strictly lower total;
 * totals = [my total, best total of the others].
 * @param {object} game - finished game (phase "gameOver").
 * @param {string[]} pseudos - pseudo of each seat.
 * @param {number} p - seat.
 */
export function onlineRecord(game, pseudos, p) {
  const n = pseudos.length;
  const winners = game.winners || (game.winner === -1 ? [] : [game.winner]); // games saved before winners existed
  const others = game.totals.filter((_, i) => i !== p);
  let result;
  if (n === 2) result = winners.length !== 1 ? 'draw' : winners[0] === p ? 'win' : 'loss';
  else result = winners.includes(p) ? 'win' : 'loss';
  const record = {
    mode: 'online',
    opponent: n === 2 ? pseudos[1 - p] : null,
    result,
    totals: [game.totals[p], Math.min(...others)],
    rounds: roundsFor(game.history, p),
    review: null
  };
  if (n > 2) {
    record.players = n;
    record.opponents = pseudos.filter((_, i) => i !== p);
    record.rank = 1 + others.filter(t => t < game.totals[p]).length;
    record.shared = winners.length > 1 && winners.includes(p);
  }
  return record;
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
    // doubledOpp: optional, absent from records sent by a page loaded before the achievements
    if (r.doubledOpp !== undefined && typeof r.doubledOpp !== 'boolean') throw new StatsError('round');
    return { me: r.me, opp: r.opp, closer: r.closer, doubledMe: r.doubledMe, doubledOpp: r.doubledOpp === true, columns: r.columns };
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
    closes: 0, doubled: 0, columns: 0, reviewCost: 0, reviewMoves: 0, ranks: 0, ranked: 0 };
  for (const g of games) {
    if (Number.isInteger(g.rank)) { a.ranks += g.rank; a.ranked++; }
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
    avgMoveCost: a.reviewMoves ? a.reviewCost / a.reviewMoves : null,
    avgRank: a.ranked ? a.ranks / a.ranked : null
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

  /**
   * Re-evaluate the achievements of a player over its stored games and keep the new
   * unlocks in p.achievements ({ id: ISO date }). Returns the ids unlocked now.
   */
  function refreshAchievements(p) {
    if (!cfg.achievements.enabled) return [];
    p.achievements = p.achievements || {};
    return mergeUnlocks(p.achievements, evaluate(cfg.achievements.list, p.games));
  }

  // At startup, unlock silently what the stored games already earned: games played before
  // this version, or achievements added to the configuration since the last start.
  let silent = 0;
  for (const p of Object.values(data.players)) silent += refreshAchievements(p).length;
  if (silent) { log.info(`${silent} achievement(s) unlocked from the games already played`); save(); }

  return {
    /** Add a game record for a pseudo. The achievements it unlocks are kept to be announced. */
    add(pseudo, record) {
      const k = keyOf(pseudo);
      const p = data.players[k] || (data.players[k] = { name: pseudo.trim(), games: [] });
      p.games.push({ at: new Date().toISOString(), ...record });
      const max = cfg.server.statsMaxGamesPerPlayer;
      if (p.games.length > max) p.games.splice(0, p.games.length - max);
      const added = refreshAchievements(p);
      if (added.length) p.newAchievements = [...(p.newAchievements || []), ...added];
      return save();
    },
    /** Achievements of a pseudo, in the configuration order (see achievements.js publicList). */
    achievements(pseudo) {
      if (!cfg.achievements.enabled) return [];
      const p = data.players[keyOf(pseudo)];
      const list = cfg.achievements.list;
      return publicList(list, (p && p.achievements) || {}, evaluate(list, p ? p.games : []));
    },
    /** Achievements unlocked by the last games and not announced yet; they are then forgotten. */
    takeNew(pseudo) {
      const p = data.players[keyOf(pseudo)];
      if (!p || !p.newAchievements || !p.newAchievements.length) return [];
      const ids = p.newAchievements;
      delete p.newAchievements;
      save();
      if (!cfg.achievements.enabled) return [];
      return cfg.achievements.list.filter(d => ids.includes(d.id)).map(d => ({ id: d.id, label: d.label, description: d.description }));
    },
    /**
     * Aggregated stats of a pseudo: solo per level, online per opponent (2 players),
     * multi = every online game with more than 2 players (null if none).
     */
    summary(pseudo) {
      const p = data.players[keyOf(pseudo)];
      const games = p ? p.games : [];
      const groups = {};
      const isMulti = (g) => g.mode === 'online' && g.players > 2;
      const multi = games.filter(isMulti);
      for (const g of games) {
        if (isMulti(g)) continue;
        const key = g.mode === 'solo' ? `solo:${g.level}` : `online:${g.opponent}`;
        (groups[key] || (groups[key] = [])).push(g);
      }
      const out = { pseudo: p ? p.name : pseudo.trim(), solo: {}, online: {}, multi: multi.length ? aggregate(multi) : null };
      for (const [key, list] of Object.entries(groups)) {
        const [mode, name] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
        out[mode][name] = aggregate(list);
      }
      return out;
    },
    flush: () => chain
  };
}
