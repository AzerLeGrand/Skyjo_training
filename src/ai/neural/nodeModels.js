/**
 * Node only: read models of the neural AI from disk (models/ folder at the project root).
 * Never imported by the browser.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseModel, checkEncoder } from './net.js';
import { encoderSpec } from './encode.js';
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

/**
 * Game modes each neural level can play: solo modes (enabled ones: the validated list holds no
 * other) whose rules match its model (classic-like
 * rules with the grid and card values it was trained for). A level whose model cannot be read
 * plays none (error given).
 * @returns {Object<string, { modes: string[], error?: string }>} by level id.
 */
export function neuralLevelModes(cfg, dir = MODELS_DIR) {
  const out = {};
  for (const lv of cfg.ai.levels) {
    if (lv.type !== 'neural') continue;
    let model;
    try {
      model = readModel(lv.model, dir);
    } catch (err) {
      out[lv.id] = { modes: [], error: err.message };
      continue;
    }
    const fits = (rules) => {
      try {
        checkEncoder(model, encoderSpec(rules)); // throws for unsupported or different rules
        return true;
      } catch {
        return false;
      }
    };
    out[lv.id] = { modes: cfg.modes.list.filter(m => m.solo && fits(m.rules)).map(m => m.id) };
  }
  return out;
}
