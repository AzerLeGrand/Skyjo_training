/**
 * AI Web Worker: runs the AI away from the page thread so the screen never freezes.
 * Messages: { id, type: 'init' | 'reveals' | 'decide' | 'analyze', ... } -> { id, result | error }
 * On 'init', the models of the neural levels are downloaded (/models/); every request waits
 * for them.
 */
import { createAiPlayer } from '/ai/levels.js';
import { loadModelFromUrl } from '/ai/neural/models.js';
import { makeRng, randomSeed } from '/shared/rng.js';

let config = null;
let ready = Promise.resolve();
const players = new Map(); // levelId -> AI player (one RNG per level)

/**
 * Download the model of each neural level that can be played in some mode. A model that fails
 * does not stop the other levels: its own level reports "not loaded" when asked to play.
 */
async function loadModels(cfg) {
  const neural = cfg.ai.levels.filter(l => l.type === 'neural' && (!l.modes || l.modes.length > 0));
  const results = await Promise.allSettled(neural.map(l => loadModelFromUrl('/models/', l.model)));
  results.forEach((r, i) => { if (r.status === 'rejected') console.error(`Model ${neural[i].model}: ${r.reason.message}`); });
}

function player(levelId) {
  if (!config) throw new Error('AI not initialized');
  if (!players.has(levelId)) players.set(levelId, createAiPlayer(config, levelId, makeRng(randomSeed())));
  return players.get(levelId);
}

self.onmessage = async ({ data }) => {
  const { id, type } = data;
  try {
    if (type === 'init') {
      config = data.config;
      players.clear();
      ready = loadModels(config);
      await ready;
      self.postMessage({ id, result: null });
      return;
    }
    await ready;
    let result = null;
    switch (type) {
      case 'reveals': result = player(data.levelId).chooseInitialReveals(data.view); break;
      case 'decide': result = player(data.levelId).decide(data.view); break;
      case 'choose': {
        const p = player(data.levelId);
        if (!p.choose) throw new Error('This level cannot give advice');
        result = p.choose(data.view);
        break;
      }
      case 'analyze': {
        const p = player(data.levelId);
        if (!p.analyze) throw new Error('This level cannot analyze');
        result = p.analyze(data.view, data.budget || {}, data.extra || []);
        break;
      }
      default: throw new Error('Unknown request: ' + type);
    }
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: err.message || String(err) });
  }
};
