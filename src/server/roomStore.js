/**
 * Online rooms saved in a JSON file, so a game survives a long sleep of both phones
 * and a server restart. Same write strategy as the stats: atomic (temporary file +
 * rename), and at most one write running; changes made during a write are saved
 * right after it, in a single write.
 */
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { log } from './logger.js';

/**
 * @param {string} file - path of the rooms file (online.roomsFile).
 */
export function createRoomStore(file) {
  let pending = null;   // latest snapshot not written yet
  let running = null;   // promise of the write in progress

  /** Read the saved rooms; an unreadable file is moved aside instead of overwritten. */
  async function load() {
    try {
      const data = JSON.parse(await readFile(file, 'utf8'));
      if (!data || !Array.isArray(data.rooms)) throw new Error('unexpected content');
      return data.rooms;
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      const aside = `${file}.broken-${Date.now()}`;
      await rename(file, aside).catch(() => {});
      log.warn(`Rooms file unreadable (${err.message}), moved to ${aside}`);
      return [];
    }
  }

  async function writeLoop() {
    while (pending) {
      const snapshot = pending;
      pending = null;
      try {
        await mkdir(dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        await writeFile(tmp, JSON.stringify({ version: 1, rooms: snapshot }));
        await rename(tmp, file);
      } catch (err) {
        log.error('Cannot save rooms:', err.message);
      }
    }
    running = null;
  }

  return {
    load,
    /** Ask for a save of this snapshot (list of plain room objects). */
    save(snapshot) {
      pending = snapshot;
      if (!running) running = writeLoop();
      return running;
    },
    /** Resolves once every requested save is written (server shutdown). */
    flush: () => running || Promise.resolve()
  };
}
