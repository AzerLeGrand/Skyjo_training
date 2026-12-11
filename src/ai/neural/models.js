/**
 * Loaded models of the neural AI, by id (file name without extension, e.g. "pito-v1").
 * Models are loaded once, before the AI players are created:
 *   - Node: nodeModels.js reads them from the models/ folder;
 *   - browser: loadModelFromUrl() fetches /models/<id>.json and /models/<id>.bin.
 * Pure module (fetch is the only I/O), shared by Node and the browser.
 */
import { parseModel } from './net.js';

const registry = new Map();

/** Model ids are file names: letters, digits, dot, dash, underscore. */
export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Register a parsed model under an id. */
export function registerModel(id, model) {
  if (!MODEL_ID.test(id)) throw new Error('Invalid model id: ' + id);
  registry.set(id, model);
}

/** Parsed model of an id, or null if it was not loaded. */
export function getModel(id) {
  return registry.get(id) || null;
}

/** Whether a model id is loaded. */
export const hasModel = (id) => registry.has(id);

/**
 * Fetch, parse and register a model (browser, or any runtime with fetch).
 * @param {string} baseUrl - folder URL, e.g. "/models/".
 * @param {string} id
 */
export async function loadModelFromUrl(baseUrl, id) {
  if (hasModel(id)) return getModel(id);
  if (!MODEL_ID.test(id)) throw new Error('Invalid model id: ' + id);
  const [metaRes, binRes] = await Promise.all([fetch(baseUrl + id + '.json'), fetch(baseUrl + id + '.bin')]);
  if (!metaRes.ok || !binRes.ok) throw new Error(`Model ${id} not found (${metaRes.status}, ${binRes.status})`);
  const model = parseModel(await metaRes.json(), await binRes.arrayBuffer());
  registerModel(id, model);
  return model;
}
