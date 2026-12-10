/**
 * Loads and validates config.yml (Node only).
 * The path comes from the SKYJO_CONFIG environment variable, else ./config.yml.
 * Any invalid value stops the program with an explicit message.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { validateRules, ConfigError } from '../shared/rulesConfig.js';
import { validateStrategies } from '../ai/strategy.js';

export { ConfigError };

/** Default location of the configuration file. */
export function configPath() {
  return resolve(process.env.SKYJO_CONFIG || 'config.yml');
}

/**
 * Read, parse and validate a configuration file.
 * @param {string} [file] - path; defaults to configPath().
 * @returns {object} frozen configuration.
 */
export function loadConfig(file = configPath()) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new ConfigError(`Configuration file not found: ${file} (copy config.example.yml to config.yml)`);
    }
    throw new ConfigError(`Cannot read configuration file ${file}: ${err.message}`);
  }
  let data;
  try {
    data = parse(text);
  } catch (err) {
    throw new ConfigError(`Invalid YAML in ${file}: ${err.message}`);
  }
  if (!data || typeof data !== 'object') throw new ConfigError(`Empty configuration file: ${file}`);
  return Object.freeze({
    rules: validateRules(data.rules),
    strategies: validateStrategies(data.strategies)
  });
}
