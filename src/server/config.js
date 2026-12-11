/**
 * Loads and validates the configuration (Node only).
 * Default values: config.default.yml, versioned, next to package.json.
 * Personal overrides: config.yml (path from the SKYJO_CONFIG environment variable, else ./config.yml),
 * not versioned, optional, containing only the values that differ from the defaults.
 * The two are merged (see configMerge.js), then every value is validated:
 * any invalid value stops the program with an explicit message.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { validateRules, ConfigError } from '../shared/rulesConfig.js';
import { deckMaxPlayers } from '../shared/rules.js';
import { validateStrategies } from '../ai/strategy.js';
import { validateAi } from '../ai/levels.js';
import { validateServer, validatePseudo, validateUi, validateOnline, validatePwa, validatePush, validateProfile, validateUpdate, validateTv } from './serverConfig.js';
import { validateAchievements } from './achievements.js';
import { validateModes } from './modes.js';
import { mergeConfig, diffEntries, unknownPaths, formatPath } from './configMerge.js';

export { ConfigError };

/** Location of the versioned default values. */
export const DEFAULTS_FILE = fileURLToPath(new URL('../../config.default.yml', import.meta.url));

/** Default location of the personal overrides. */
export function configPath() {
  return resolve(process.env.SKYJO_CONFIG || 'config.yml');
}

/**
 * Read and parse a YAML file.
 * @param {string} file
 * @param {boolean} optional - if true, a missing file gives an empty mapping.
 * @returns {object} parsed mapping.
 */
export function readYaml(file, optional = false) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' && optional) return {};
    throw new ConfigError(`Cannot read configuration file ${file}: ${err.message}`);
  }
  let data;
  try {
    data = parse(text);
  } catch (err) {
    throw new ConfigError(`Invalid YAML in ${file}: ${err.message}`);
  }
  if (data === null || data === undefined) return {}; // empty file or comments only
  if (typeof data !== 'object' || Array.isArray(data)) {
    throw new ConfigError(`${file} must contain a YAML mapping (key: value) at its root`);
  }
  return data;
}

/**
 * Defaults, overrides and their merge, without validation.
 * @param {string|null} [file] - overrides file; null = defaults only.
 * @param {object} [defaults] - default values (read from DEFAULTS_FILE if omitted).
 * @returns {{ data: object, overrides: string[], unknown: string[], file: string|null }}
 *   overrides: paths whose value differs from the default; unknown: paths absent from the defaults.
 */
export function readConfigData(file = configPath(), defaults = readYaml(DEFAULTS_FILE)) {
  const over = file === null ? {} : readYaml(file, true);
  return {
    data: mergeConfig(defaults, over),
    overrides: diffEntries(defaults, over).map((e) => formatPath(e.path)),
    unknown: unknownPaths(defaults, over).map(formatPath),
    file
  };
}

/**
 * Validate merged configuration data.
 * @returns {object} frozen configuration.
 */
export function validateConfig(data) {
  const strategies = validateStrategies(data.strategies);
  const ai = validateAi(data.ai, strategies);
  const rules = validateRules(data.rules);
  const online = validateOnline(data.online, 'online', deckMaxPlayers(rules));
  return Object.freeze({
    rules,
    modes: validateModes(data.modes, data.rules, ai.levels),
    strategies,
    ai,
    server: validateServer(data.server),
    pseudo: validatePseudo(data.pseudo),
    ui: validateUi(data.ui),
    online,
    tv: validateTv(data.tv, 'tv', online.maxPlayers),
    pwa: validatePwa(data.pwa),
    push: validatePush(data.push),
    profile: validateProfile(data.profile),
    update: validateUpdate(data.update),
    achievements: validateAchievements(data.achievements, ai.levels)
  });
}

/**
 * Read, merge and validate the configuration.
 * @param {string|null} [file] - overrides file (defaults to configPath()); null = defaults only.
 * @returns {object} frozen configuration.
 */
export function loadConfig(file = configPath()) {
  return validateConfig(readConfigData(file).data);
}

/**
 * Part of the configuration sent to browsers (GET /api/config).
 * Contains no secret: only rules, AI settings and display settings.
 */
export function publicConfig(cfg) {
  return {
    rules: cfg.rules,
    modes: cfg.modes,
    strategies: cfg.strategies,
    ai: {
      maxThinkMs: cfg.ai.maxThinkMs,
      opponentModel: cfg.ai.opponentModel,
      montecarlo: cfg.ai.montecarlo,
      neural: cfg.ai.neural,
      levels: cfg.ai.levels,
      advice: cfg.ai.advice,
      review: cfg.ai.review
    },
    pseudo: cfg.pseudo,
    ui: cfg.ui,
    profile: { enabled: cfg.profile.enabled, colors: cfg.profile.colors, avatars: cfg.profile.avatars,
      cardBacks: cfg.profile.cardBacks, defaults: cfg.profile.defaults, ai: cfg.profile.ai },
    online: {
      wsPath: cfg.online.wsPath,
      codeLength: cfg.online.codeLength,
      maxPlayers: cfg.online.maxPlayers,
      reconnectDelaysMs: cfg.online.reconnectDelaysMs,
      reactions: cfg.online.reactions
    },
    tv: cfg.tv,
    achievements: { enabled: cfg.achievements.enabled, toastMs: cfg.achievements.toastMs, toastDelayMs: cfg.achievements.toastDelayMs, toastMax: cfg.achievements.toastMax }
  };
}
