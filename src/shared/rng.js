/**
 * Seeded pseudo-random number generator and shuffle helper.
 * Same algorithm as legacy/engine.js (mulberry32) so seeded runs stay comparable.
 * Pure module: works in Node and in the browser.
 */

/**
 * Create a seeded PRNG.
 * @param {number} seed - any integer; only its low 32 bits are used.
 * @returns {() => number} function returning a float in [0, 1).
 */
export function makeRng(seed) {
  if (!Number.isFinite(seed)) throw new TypeError('makeRng: seed must be a finite number');
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Random 32-bit seed from the platform's cryptographic source when available
 * (used to seed real games; simulations pass explicit seeds instead).
 */
export function randomSeed() {
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === 'function') {
    return c.getRandomValues(new Uint32Array(1))[0];
  }
  // Fallback for very old runtimes: not cryptographic, but only used for card shuffling.
  return Math.floor(Math.random() * 4294967296);
}

/**
 * In-place Fisher-Yates shuffle (same draw order as legacy/engine.js).
 * @template T
 * @param {T[]} arr
 * @param {() => number} rng
 * @returns {T[]} the same array, shuffled.
 */
export function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
  }
  return arr;
}
