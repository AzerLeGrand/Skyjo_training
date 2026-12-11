/**
 * localStorage helpers. Storage can be unavailable (private mode): every call is guarded.
 */
const KEYS = { pseudo: 'skyjo.pseudo', solo: 'skyjo.soloGame', online: 'skyjo.onlineSeat', sound: 'skyjo.sound' };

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
  getSound: () => read(KEYS.sound),         // null = never chosen on this phone
  setSound: (on) => write(KEYS.sound, on)
};
