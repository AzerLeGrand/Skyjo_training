/**
 * localStorage helpers. Storage can be unavailable (private mode): every call is guarded.
 */
const KEYS = { pseudo: 'skyjo.pseudo', solo: 'skyjo.soloGame', online: 'skyjo.onlineSeat', profiles: 'skyjo.profiles', sound: 'skyjo.sound', gameMode: 'skyjo.gameMode' };

// Pseudos are case-insensitive, as on the server
const pkey = (pseudo) => String(pseudo || '').trim().toLocaleLowerCase('fr');

function read(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}
function write(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* storage full or unavailable: the app keeps working without saving */ }
}

export const store = {
  getPseudo: () => read(KEYS.pseudo) || '',
  setPseudo: (p) => write(KEYS.pseudo, p),
  getSoloGame: () => read(KEYS.solo),
  setSoloGame: (g) => write(KEYS.solo, g),
  getOnlineSeat: () => read(KEYS.online),
  setOnlineSeat: (s) => write(KEYS.online, s),
  /** Customization of a pseudo saved on this phone (copy of the server's), or null. */
  getProfile: (pseudo) => (read(KEYS.profiles) || {})[pkey(pseudo)] || null,
  setProfile: (pseudo, profile) => write(KEYS.profiles, { ...(read(KEYS.profiles) || {}), [pkey(pseudo)]: profile }),
  getSound: () => read(KEYS.sound),         // null = never chosen on this phone
  setSound: (on) => write(KEYS.sound, on),
  getGameMode: () => read(KEYS.gameMode),   // id of the last game mode chosen on this phone
  setGameMode: (id) => write(KEYS.gameMode, id)
};
