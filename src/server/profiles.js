/**
 * Player customization (avatar, colour, card back), kept per pseudo in a JSON file,
 * like the stats: no account, the pseudo is the key (case-insensitive).
 * A profile only holds ids taken from the "profile" section of the configuration;
 * a saved id that is no longer in the configuration falls back to the default value.
 */
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { keyOf } from './stats.js';
import { log } from './logger.js';

/** Error for an invalid profile payload. */
export class ProfileError extends Error {
  constructor(field) { super(field); this.name = 'ProfileError'; this.field = field; }
}

/**
 * Clean copy of a profile sent by a phone, or ProfileError.
 * @param {object} body - { color, avatar, back }
 * @param {object} p - cfg.profile
 */
export function validateProfile(body, p) {
  if (!body || typeof body !== 'object') throw new ProfileError('body');
  const { color, avatar, back } = body;
  if (!p.colors.some(c => c.id === color)) throw new ProfileError('color');
  if (avatar !== '' && !p.avatars.includes(avatar)) throw new ProfileError('avatar');
  if (!p.cardBacks.some(b => b.id === back)) throw new ProfileError('back');
  return { color, avatar, back };
}

/** Saved profile completed with the defaults (unknown or missing ids replaced). */
export function normalizeProfile(saved, p) {
  const d = p.defaults;
  const s = saved || {};
  return {
    color: p.colors.some(c => c.id === s.color) ? s.color : d.color,
    avatar: s.avatar === '' || p.avatars.includes(s.avatar) ? s.avatar : d.avatar,
    back: p.cardBacks.some(b => b.id === s.back) ? s.back : d.back
  };
}

/**
 * @param {object} cfg - validated configuration (profile section).
 */
export async function createProfileStore(cfg) {
  const p = cfg.profile;
  const file = p.file;
  let data = { version: 1, players: {} };
  try {
    data = JSON.parse(await readFile(file, 'utf8'));
    if (!data || typeof data.players !== 'object') throw new Error('unexpected content');
  } catch (err) {
    if (err.code !== 'ENOENT') {
      const aside = `${file}.broken-${Date.now()}`;
      await rename(file, aside).catch(() => {});
      log.warn(`Profiles file unreadable (${err.message}), moved to ${aside}`);
    }
    data = { version: 1, players: {} };
  }

  // Writes are chained and atomic (temporary file + rename), as for the stats
  let chain = Promise.resolve();
  function save() {
    chain = chain.then(async () => {
      await mkdir(dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      await writeFile(tmp, JSON.stringify(data));
      await rename(tmp, file);
    }).catch(err => log.error('Cannot save profiles:', err.message));
    return chain;
  }

  return {
    /** Profile of a pseudo (defaults if never customized). */
    get: (pseudo) => normalizeProfile(data.players[keyOf(pseudo)], p),
    /** Save an already validated profile. */
    set(pseudo, profile) {
      data.players[keyOf(pseudo)] = { name: pseudo.trim(), ...profile };
      return save();
    },
    flush: () => chain
  };
}
