/**
 * Game modes (section "modes" of config.yml).
 * A mode is a named variant of the rules: its "rules" mapping gives only the rule values that
 * differ from the "rules" section, merged over it key by key (like config.yml over
 * config.default.yml), and the result is validated like the classic rules.
 * The mode is chosen when a solo game or an online room is created, and saved with it.
 */
import { validateRules, ConfigError } from '../shared/rulesConfig.js';
import { deckMaxPlayers } from '../shared/rules.js';
import { mergeConfig, isMap } from './configMerge.js';

const ID = /^[a-z0-9_-]+$/;

/**
 * Validate the "modes" section.
 * @param {object} m - { default, list: [...] }
 * @param {object} rulesData - the merged "rules" section (not yet validated: plain data).
 * @param {object[]} levels - validated AI levels (soloLevels must name some of them).
 * @param {string} [path]
 * @returns {{ default: string, list: object[] }} modes, only the enabled ones, each with its
 *          validated rules and the most players its deck can serve (maxPlayers).
 */
export function validateModes(m, rulesData, levels, path = 'modes') {
  if (!isMap(m)) throw new ConfigError(`Invalid config "${path}": expected an object`);
  if (!Array.isArray(m.list) || m.list.length === 0) {
    throw new ConfigError(`Invalid config "${path}.list": expected a non-empty list of modes`);
  }
  const levelIds = new Set(levels.filter(l => l.menu).map(l => l.id));
  const seen = new Set();
  const list = [];
  m.list.forEach((x, i) => {
    const p = `${path}.list[${x && x.id !== undefined ? x.id : i}]`;
    if (!isMap(x)) throw new ConfigError(`Invalid config "${p}": expected an object`);
    if (typeof x.id !== 'string' || !ID.test(x.id)) throw new ConfigError(`Invalid config "${p}.id": expected lowercase letters, digits, - or _`);
    if (seen.has(x.id)) throw new ConfigError(`Invalid config "${p}.id": duplicate id`);
    seen.add(x.id);
    for (const k of ['enabled', 'solo', 'stats']) {
      if (typeof x[k] !== 'boolean') throw new ConfigError(`Invalid config "${p}.${k}": expected true or false`);
    }
    for (const k of ['label', 'description']) {
      if (typeof x[k] !== 'string' || (k === 'label' && !x[k].trim())) throw new ConfigError(`Invalid config "${p}.${k}": expected a text`);
    }
    if (!Array.isArray(x.soloLevels) || !x.soloLevels.every(id => levelIds.has(id))) {
      throw new ConfigError(`Invalid config "${p}.soloLevels": expected a list of ids of ai.levels shown in the menu ([] = every level of the menu)`);
    }
    if (x.rules !== undefined && x.rules !== null && !isMap(x.rules)) {
      throw new ConfigError(`Invalid config "${p}.rules": expected a mapping of rule values`);
    }
    if (!x.enabled) return; // a disabled mode is still checked above, but not offered
    const rules = validateRules(mergeConfig(rulesData, x.rules || {}), `${p}.rules`);
    if (x.solo && rules.powers.enabled) throw new ConfigError(`Invalid config "${p}.solo": the AI cannot play the power cards, expected false`);
    list.push(Object.freeze({
      id: x.id,
      label: x.label,
      description: x.description,
      solo: x.solo,
      soloLevels: Object.freeze(x.soloLevels.slice()),
      stats: x.stats,
      maxPlayers: deckMaxPlayers(rules),
      rules
    }));
  });
  if (list.length === 0) throw new ConfigError(`Invalid config "${path}.list": at least one mode must be enabled`);
  if (!list.some(x => x.solo)) throw new ConfigError(`Invalid config "${path}.list": at least one enabled mode must have solo: true`);
  if (!list.some(x => x.id === m.default)) {
    throw new ConfigError(`Invalid config "${path}.default": expected the id of an enabled mode`);
  }
  return Object.freeze({ default: m.default, list: Object.freeze(list) });
}

/**
 * Find a mode by id.
 * @param {object} modes - validated modes.
 * @param {string|undefined} id - absent = the default mode.
 * @returns {object|null} the mode, or null if it does not exist (or is disabled).
 */
export function findMode(modes, id) {
  return modes.list.find(x => x.id === (id === undefined || id === null ? modes.default : id)) || null;
}
