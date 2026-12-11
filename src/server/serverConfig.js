/**
 * Validation of the "server", "pseudo", "ui", "online", "tv" and "update" sections of the configuration.
 */
import { ConfigError } from '../shared/rulesConfig.js';

const posInt = (v) => Number.isInteger(v) && v >= 1;
const nonNegInt = (v) => Number.isInteger(v) && v >= 0;

function req(cond, path, expected) {
  if (!cond) throw new ConfigError(`Invalid config "${path}": expected ${expected}`);
}

export function validateServer(s, path = 'server') {
  req(s && typeof s === 'object', path, 'an object');
  req(typeof s.host === 'string' && s.host.length > 0, `${path}.host`, 'a host name or IP address');
  req(posInt(s.port) && s.port <= 65535, `${path}.port`, 'a port number (1-65535)');
  req(typeof s.statsFile === 'string' && s.statsFile.length > 0, `${path}.statsFile`, 'a file path');
  req(posInt(s.maxBodyBytes), `${path}.maxBodyBytes`, 'an integer >= 1');
  req(posInt(s.statsMaxGamesPerPlayer), `${path}.statsMaxGamesPerPlayer`, 'an integer >= 1');
  req(typeof s.trustProxy === 'boolean', `${path}.trustProxy`, 'a boolean');
  return { ...s };
}

export function validatePseudo(p, path = 'pseudo') {
  req(p && typeof p === 'object', path, 'an object');
  req(posInt(p.minLength), `${path}.minLength`, 'an integer >= 1');
  req(posInt(p.maxLength) && p.maxLength >= p.minLength, `${path}.maxLength`, 'an integer >= minLength');
  req(typeof p.pattern === 'string', `${path}.pattern`, 'a regular expression string');
  try { new RegExp(p.pattern, 'u'); } catch { req(false, `${path}.pattern`, 'a valid regular expression'); }
  return { ...p };
}

export function validateUi(u, path = 'ui') {
  req(u && typeof u === 'object', path, 'an object');
  req(nonNegInt(u.aiStepDelayMs), `${path}.aiStepDelayMs`, 'an integer >= 0 (milliseconds)');
  req(typeof u.confirmAbandon === 'boolean', `${path}.confirmAbandon`, 'a boolean');
  req(Array.isArray(u.cardColors) && u.cardColors.length > 0, `${path}.cardColors`, 'a non-empty list');
  let prev = -Infinity;
  u.cardColors.forEach((c, i) => {
    req(c && typeof c.max === 'number' && c.max > prev, `${path}.cardColors[${i}].max`, 'increasing numbers');
    req(typeof c.cls === 'string' && /^[a-z0-9-]+$/.test(c.cls), `${path}.cardColors[${i}].cls`, 'a CSS class suffix');
    prev = c.max;
  });
  req(u.joker && typeof u.joker.text === 'string' && u.joker.text.length > 0 && typeof u.joker.cls === 'string'
    && /^[a-z0-9-]+$/.test(u.joker.cls), `${path}.joker`, '{ text: a text, cls: a CSS class suffix }');
  const a = u.animations;
  const ap = `${path}.animations`;
  req(a && typeof a === 'object', ap, 'an object');
  req(typeof a.enabled === 'boolean', `${ap}.enabled`, 'a boolean');
  req(typeof a.respectReducedMotion === 'boolean', `${ap}.respectReducedMotion`, 'a boolean');
  for (const k of ['flipMs', 'moveMs', 'clearMs']) req(posInt(a[k]), `${ap}.${k}`, 'an integer >= 1 (milliseconds)');
  for (const k of ['revealStaggerMs', 'roundEndPauseMs']) req(nonNegInt(a[k]), `${ap}.${k}`, 'an integer >= 0 (milliseconds)');
  req(typeof a.easing === 'string' && /^[a-z0-9(),.\s-]+$/.test(a.easing), `${ap}.easing`, 'a CSS easing (e.g. ease-out)');
  validateSounds(u.sounds, `${path}.sounds`);
  return JSON.parse(JSON.stringify(u));
}

const SOUND_NAMES = ['flip', 'draw', 'place', 'discard', 'clear', 'yourTurn', 'roundEnd', 'gameWin', 'gameLose'];
const NOTE_TYPES = ['sine', 'triangle', 'square', 'sawtooth', 'noise'];
const unit = (v) => typeof v === 'number' && v >= 0 && v <= 1;
const hz = (v) => typeof v === 'number' && v >= 20 && v <= 20000;

function validateSounds(s, path) {
  req(s && typeof s === 'object', path, 'an object');
  for (const k of ['enabled', 'defaultOn', 'ambient', 'yourTurnSolo']) req(typeof s[k] === 'boolean', `${path}.${k}`, 'a boolean');
  req(unit(s.volume), `${path}.volume`, 'a number between 0 and 1');
  req(unit(s.roundEndFlipGain), `${path}.roundEndFlipGain`, 'a number between 0 and 1');
  req(s.library && typeof s.library === 'object', `${path}.library`, 'an object');
  for (const name of Object.keys(s.library)) {
    req(SOUND_NAMES.includes(name), `${path}.library.${name}`, `one of ${SOUND_NAMES.join(', ')}`);
  }
  for (const name of SOUND_NAMES) {
    const lp = `${path}.library.${name}`;
    const notes = s.library[name];
    req(Array.isArray(notes), lp, 'a list of notes ([] for no sound)');
    notes.forEach((n, i) => {
      const np = `${lp}[${i}]`;
      req(n && typeof n === 'object', np, 'a note { type, at, ms, gain, freq }');
      req(NOTE_TYPES.includes(n.type), `${np}.type`, NOTE_TYPES.join(' | '));
      req(nonNegInt(n.at), `${np}.at`, 'an integer >= 0 (milliseconds)');
      req(posInt(n.ms), `${np}.ms`, 'an integer >= 1 (milliseconds)');
      req(unit(n.gain) && n.gain > 0, `${np}.gain`, 'a number between 0 (excluded) and 1');
      req(hz(n.freq), `${np}.freq`, 'a frequency between 20 and 20000 Hz');
      req(n.to === undefined || hz(n.to), `${np}.to`, 'a frequency between 20 and 20000 Hz');
      if (n.type === 'noise') req(typeof n.q === 'number' && n.q > 0, `${np}.q`, 'a number > 0');
    });
  }
}

/**
 * @param {object} o - the "online" section.
 * @param {string} [path]
 * @param {number} [deckMax] - most players the rules' deck can serve (see deckMaxPlayers).
 */
export function validateOnline(o, path = 'online', deckMax = 8) {
  req(o && typeof o === 'object', path, 'an object');
  req(Number.isInteger(o.maxPlayers) && o.maxPlayers >= 2 && o.maxPlayers <= deckMax, `${path}.maxPlayers`,
    `an integer between 2 and ${deckMax} (official rules: 8 at most; the deck must deal 12 cards to each player)`);
  req(typeof o.wsPath === 'string' && o.wsPath.startsWith('/'), `${path}.wsPath`, 'a path starting with /');
  req(posInt(o.codeLength), `${path}.codeLength`, 'an integer >= 1');
  req(typeof o.codeAlphabet === 'string' && /^[A-Z0-9]{2,}$/.test(o.codeAlphabet) &&
    new Set(o.codeAlphabet).size === o.codeAlphabet.length, `${path}.codeAlphabet`,
    'at least 2 distinct uppercase letters or digits');
  req(posInt(o.codeAttempts), `${path}.codeAttempts`, 'an integer >= 1');
  req(posInt(o.tokenBytes) && o.tokenBytes >= 16, `${path}.tokenBytes`, 'an integer >= 16');
  // setTimeout cannot wait longer than 2^31 - 1 ms (about 24.8 days)
  req(posInt(o.roomExpiryMs) && o.roomExpiryMs <= 2147483647, `${path}.roomExpiryMs`,
    'an integer between 1 and 2147483647 (milliseconds, about 24 days at most)');
  req(typeof o.roomsFile === 'string' && o.roomsFile.length > 0, `${path}.roomsFile`, 'a file path');
  req(posInt(o.maxRooms), `${path}.maxRooms`, 'an integer >= 1');
  req(posInt(o.maxMessageBytes), `${path}.maxMessageBytes`, 'an integer >= 1');
  req(posInt(o.pingIntervalMs), `${path}.pingIntervalMs`, 'an integer >= 1 (milliseconds)');
  req(Array.isArray(o.reconnectDelaysMs) && o.reconnectDelaysMs.length > 0 && o.reconnectDelaysMs.every(posInt),
    `${path}.reconnectDelaysMs`, 'a non-empty list of positive integers');
  req(typeof o.showSeries === 'boolean', `${path}.showSeries`, 'true or false');
  return { ...o, reconnectDelaysMs: o.reconnectDelaysMs.slice(), reactions: validateReactions(o.reactions, `${path}.reactions`) };
}

/** Quick reactions of online play: two lists of allowed texts, display time and anti-spam delay. */
function validateReactions(r, path) {
  req(r && typeof r === 'object', path, 'an object');
  req(typeof r.enabled === 'boolean', `${path}.enabled`, 'a boolean');
  for (const k of ['emojis', 'phrases']) {
    req(Array.isArray(r[k]) && r[k].every((x) => typeof x === 'string' && x.trim().length > 0),
      `${path}.${k}`, 'a list of non-empty texts (can be empty: [])');
  }
  const all = [...r.emojis, ...r.phrases];
  req(!r.enabled || all.length > 0, path, 'at least one emoji or phrase when enabled is true');
  req(new Set(all).size === all.length, path, 'no text listed twice');
  req(posInt(r.showMs), `${path}.showMs`, 'an integer >= 1 (milliseconds)');
  req(nonNegInt(r.cooldownMs), `${path}.cooldownMs`, 'an integer >= 0 (milliseconds)');
  return { ...r, emojis: r.emojis.slice(), phrases: r.phrases.slice() };
}

export function validatePwa(p, path = 'pwa') {
  req(p && typeof p === 'object', path, 'an object');
  for (const k of ['name', 'shortName', 'description']) {
    req(typeof p[k] === 'string' && p[k].length > 0, `${path}.${k}`, 'a non-empty text');
  }
  for (const k of ['themeColor', 'backgroundColor']) {
    req(typeof p[k] === 'string' && /^#[0-9a-fA-F]{6}$/.test(p[k]), `${path}.${k}`, 'a colour like "#0d0f2a"');
  }
  req(['portrait', 'landscape', 'any'].includes(p.orientation), `${path}.orientation`, 'portrait, landscape or any');
  return { ...p };
}

export function validatePush(p, path = 'push') {
  req(p && typeof p === 'object', path, 'an object');
  req(typeof p.enabled === 'boolean', `${path}.enabled`, 'true or false');
  req(typeof p.subject === 'string' && /^(https:\/\/|mailto:)\S+$/.test(p.subject), `${path}.subject`,
    'an address starting with https:// or mailto:');
  req(typeof p.keysFile === 'string' && p.keysFile.length > 0, `${path}.keysFile`, 'a file path');
  req(posInt(p.ttlSeconds), `${path}.ttlSeconds`, 'an integer >= 1 (seconds)');
  req(['very-low', 'low', 'normal', 'high'].includes(p.urgency), `${path}.urgency`, 'very-low, low, normal or high');
  return { ...p };
}

const ID = /^[a-z0-9-]+$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
// CSS background value: gradients, colours, sizes. No ; { } < > quotes: it cannot leave the property.
const CSS_BG = /^[#a-zA-Z0-9(),.%\s/-]+$/;

/** Player customization: colours, avatars (emojis), card backs, default and AI profiles. */
export function validateProfile(p, path = 'profile') {
  req(p && typeof p === 'object', path, 'an object');
  req(typeof p.enabled === 'boolean', `${path}.enabled`, 'true or false');
  req(typeof p.file === 'string' && p.file.length > 0, `${path}.file`, 'a file path');
  req(Array.isArray(p.colors) && p.colors.length > 0, `${path}.colors`, 'a non-empty list');
  p.colors.forEach((c, i) => {
    req(c && typeof c.id === 'string' && ID.test(c.id), `${path}.colors[${i}].id`, 'an id (a-z, 0-9, -)');
    req(typeof c.label === 'string' && c.label.length > 0, `${path}.colors[${i}].label`, 'a non-empty text');
    req(typeof c.value === 'string' && COLOR.test(c.value), `${path}.colors[${i}].value`, 'a colour like "#6ea0ff"');
  });
  req(new Set(p.colors.map(c => c.id)).size === p.colors.length, `${path}.colors`, 'distinct ids');
  req(Array.isArray(p.avatars) && p.avatars.every(a => typeof a === 'string' && a.trim().length > 0 && [...a].length <= 8),
    `${path}.avatars`, 'a list of short texts (emojis)');
  req(new Set(p.avatars).size === p.avatars.length, `${path}.avatars`, 'no avatar listed twice');
  req(Array.isArray(p.cardBacks) && p.cardBacks.length > 0, `${path}.cardBacks`, 'a non-empty list');
  p.cardBacks.forEach((b, i) => {
    const bp = `${path}.cardBacks[${i}]`;
    req(b && typeof b.id === 'string' && ID.test(b.id), `${bp}.id`, 'an id (a-z, 0-9, -)');
    req(typeof b.label === 'string' && b.label.length > 0, `${bp}.label`, 'a non-empty text');
    req(typeof b.background === 'string' && CSS_BG.test(b.background), `${bp}.background`, 'a CSS background (gradients, colours)');
    req(typeof b.border === 'string' && COLOR.test(b.border), `${bp}.border`, 'a colour like "#5d63b8"');
  });
  req(new Set(p.cardBacks.map(b => b.id)).size === p.cardBacks.length, `${path}.cardBacks`, 'distinct ids');
  const checkProfile = (x, xp, anyAvatar) => {
    req(x && typeof x === 'object', xp, 'an object');
    req(p.colors.some(c => c.id === x.color), `${xp}.color`, 'an id from profile.colors');
    req(typeof x.avatar === 'string' && (x.avatar === '' || anyAvatar || p.avatars.includes(x.avatar)), `${xp}.avatar`,
      anyAvatar ? 'a text ("" = initial of the name)' : '"" (initial of the pseudo) or an item of profile.avatars');
    req(p.cardBacks.some(b => b.id === x.back), `${xp}.back`, 'an id from profile.cardBacks');
  };
  checkProfile(p.defaults, `${path}.defaults`, false);
  checkProfile(p.ai, `${path}.ai`, true);
  return JSON.parse(JSON.stringify(p));
}

/** Pseudo check shared by the HTTP and WebSocket handlers. */
export function makePseudoValidator(p) {
  const re = new RegExp(p.pattern, 'u');
  return (value) => {
    if (typeof value !== 'string') return false;
    const s = value.trim();
    const len = [...s].length;
    return len >= p.minLength && len <= p.maxLength && re.test(s);
  };
}

/** "update" section: used by scripts/update.js only. */
/**
 * TV mode (big screen watching a room).
 * @param {number} maxPlayers - online.maxPlayers, upper bound of defaultPlayers.
 */
export function validateTv(v, path = 'tv', maxPlayers = 8) {
  req(v && typeof v === 'object', path, 'an object');
  for (const k of ['enabled', 'phoneHidesOpponents', 'wakeLock', 'sounds']) {
    req(typeof v[k] === 'boolean', `${path}.${k}`, 'true or false');
  }
  req(typeof v.path === 'string' && /^\/[A-Za-z0-9_-]+$/.test(v.path), `${path}.path`,
    'a path like /tv (letters, digits, - and _ only)');
  req(Number.isInteger(v.defaultPlayers) && v.defaultPlayers >= 2 && v.defaultPlayers <= maxPlayers,
    `${path}.defaultPlayers`, `an integer between 2 and online.maxPlayers (${maxPlayers})`);
  req(posInt(v.maxScreens), `${path}.maxScreens`, 'an integer >= 1');
  req(posInt(v.boardsPerRow), `${path}.boardsPerRow`, 'an integer >= 1');
  return { ...v };
}

export function validateUpdate(u, path = 'update') {
  req(u && typeof u === 'object', path, 'an object');
  req(typeof u.pm2Name === 'string' && u.pm2Name.length > 0, `${path}.pm2Name`, 'a pm2 process name');
  req(typeof u.backupDir === 'string' && u.backupDir.length > 0, `${path}.backupDir`, 'a folder path');
  req(posInt(u.backupKeep), `${path}.backupKeep`, 'an integer >= 1');
  req(Array.isArray(u.backupPaths) && u.backupPaths.every((p) => typeof p === 'string' && p.length > 0),
    `${path}.backupPaths`, 'a list of file or folder paths');
  req(typeof u.healthPath === 'string' && u.healthPath.startsWith('/'), `${path}.healthPath`, 'a path starting with /');
  req(posInt(u.healthTimeoutMs), `${path}.healthTimeoutMs`, 'an integer >= 1 (milliseconds)');
  req(posInt(u.healthIntervalMs), `${path}.healthIntervalMs`, 'an integer >= 1 (milliseconds)');
  return JSON.parse(JSON.stringify(u));
}
