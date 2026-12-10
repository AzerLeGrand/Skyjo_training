/**
 * AI Web Worker: runs the AI away from the page thread so the screen never freezes.
 * Messages: { id, type: 'init' | 'reveals' | 'decide' | 'analyze', ... } -> { id, result | error }
 */
import { createAiPlayer } from '/ai/levels.js';
import { makeRng, randomSeed } from '/shared/rng.js';

let config = null;
const players = new Map(); // levelId -> AI player (one RNG per level)

function player(levelId) {
  if (!config) throw new Error('AI not initialized');
  if (!players.has(levelId)) players.set(levelId, createAiPlayer(config, levelId, makeRng(randomSeed())));
  return players.get(levelId);
}

self.onmessage = ({ data }) => {
  const { id, type } = data;
  try {
    let result = null;
    switch (type) {
      case 'init': config = data.config; players.clear(); break;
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
