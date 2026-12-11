/**
 * Neural AI player ("Pito le robot"): same interface as the other AI players
 *   chooseInitialReveals(view) -> [pos, ...]
 *   decide(view)               -> action
 *   choose(view)               -> { action, candidates: [{ action, mean, value }], evals, ms }
 * Each move is evaluated by search.js (one turn of look-ahead + the network).
 *
 * Exploration (training games only): with probability explore.epsilon, a decision plays one of
 * the explore.topK best moves at random instead of the best one; result.explored tells whether
 * the move played differs from the best one.
 *
 * Pure module, shared by Node and the browser.
 */
import { createSearch } from './search.js';
import { hiddenSlots } from '../../shared/board.js';
import { shuffle } from '../../shared/rng.js';

const now = () => globalThis.performance.now();

/**
 * @param {object} opts
 * @param {object} opts.model - parsed model (net.js).
 * @param {() => number} opts.rng
 * @param {number} opts.roundEndSamples - see search.js.
 * @param {number} opts.roundEndExact - see search.js.
 * @param {{ epsilon: number, topK: number }} [opts.explore] - training only.
 */
export function createNeuralAI(opts) {
  const { model, rng, explore } = opts;
  if (!model) throw new TypeError('createNeuralAI: model required');
  if (explore && !(explore.epsilon >= 0 && explore.epsilon <= 1 && Number.isInteger(explore.topK) && explore.topK >= 1)) {
    throw new TypeError('createNeuralAI: explore expects { epsilon in [0, 1], topK >= 1 }');
  }
  const search = createSearch(model, opts);

  const api = {
    /** Random initial reveals: every face-down card is unknown, no choice is better at this point. */
    chooseInitialReveals(view) {
      const n = Math.max(0, view.rules.initialReveals - view.revealsDone[view.you]);
      return shuffle(hiddenSlots(view.boards[view.you]), rng).slice(0, n);
    },

    choose(view) {
      const t0 = now();
      const { candidates, evals } = search.evaluate(view);
      let pick = 0;
      if (explore && explore.epsilon > 0 && candidates.length > 1 && rng() < explore.epsilon) {
        pick = Math.floor(rng() * Math.min(explore.topK, candidates.length));
      }
      return {
        action: candidates[pick].action,
        explored: pick !== 0 && candidates[pick].value < candidates[0].value,
        // mean: in percent, like the other levels' analysis values (higher is better)
        candidates: candidates.map(c => ({ action: c.action, value: c.value, mean: 100 * c.value })),
        evals,
        ms: now() - t0
      };
    },

    decide(view) { return api.choose(view).action; },

    /** Network value of a view right after its player's turn (training data). */
    valueOfView: search.valueOfView
  };
  return api;
}
