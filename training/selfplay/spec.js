#!/usr/bin/env node
/**
 * Print the encoder spec (src/ai/neural/encode.js) of the training game mode, as JSON.
 * Used by training/python/train.py to build an untrained network when there is no warm-up data.
 */
import { loadConfig, ConfigError } from '../../src/server/config.js';
import { findMode } from '../../src/server/modes.js';
import { encoderSpec } from '../../src/ai/neural/encode.js';
import { loadTrainingSettings } from './settings.js';

try {
  const cfg = loadConfig();
  const mode = findMode(cfg.modes, loadTrainingSettings().selfplay.mode);
  if (!mode) throw new ConfigError('Unknown or disabled game mode in selfplay.mode');
  console.log(JSON.stringify(encoderSpec(mode.rules)));
} catch (err) {
  console.error(err instanceof ConfigError ? err.message : err.message || err);
  process.exit(1);
}
