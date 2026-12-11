/**
 * Node only: read models of the neural AI from disk (models/ folder at the project root).
 * Never imported by the browser.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseModel } from './net.js';
import { registerModel, hasModel, getModel, MODEL_ID } from './models.js';

/** Versioned models folder. */
export const MODELS_DIR = fileURLToPath(new URL('../../../models/', import.meta.url));

/**
 * Read and parse a model from <dir>/<id>.json and <dir>/<id>.bin.
 * @returns {object} parsed model (not registered).
 */
export function readModel(id, dir = MODELS_DIR) {
  if (!MODEL_ID.test(id)) throw new Error('Invalid model id: ' + id);
  const read = (ext) => {
    try {
      return readFileSync(join(dir, id + ext));
    } catch (err) {
      throw new Error(`Cannot read model file ${join(dir, id + ext)}: ${err.message}`);
    }
  };
  const meta = JSON.parse(read('.json').toString('utf8'));
  const bin = read('.bin');
  return parseModel(meta, bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
}

/** Read and register a model unless it is already loaded. */
export function loadModel(id, dir = MODELS_DIR) {
  if (!hasModel(id)) registerModel(id, readModel(id, dir));
  return getModel(id);
}

/** Load the model of every neural level of a validated configuration. */
export function loadLevelModels(cfg, dir = MODELS_DIR) {
  for (const lv of cfg.ai.levels) if (lv.type === 'neural') loadModel(lv.model, dir);
}

/** Write a model (description + weights) as <file>.json and <file>.bin. */
export function writeModel(file, meta, buffer) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file + '.json', JSON.stringify(meta, null, 2) + '\n');
  writeFileSync(file + '.bin', Buffer.from(buffer));
}
