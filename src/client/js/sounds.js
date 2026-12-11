/**
 * Discreet game sounds (config ui.sounds), synthesized with the Web Audio API: no sound file,
 * nothing to download, no copyright. Each sound is a list of short notes described in the
 * configuration (an oscillator, or a filtered noise burst for the card noises).
 *
 * Phone constraints (Safari on iPhone):
 *  - audio can only start after a tap: the AudioContext is created and resumed on the first
 *    tap anywhere in the page, and resumed again after the app comes back from the background
 *    (iOS suspends it, state "interrupted");
 *  - with ui.sounds.ambient, the audio session is set to "ambient" (Safari 16.4+): the silent
 *    switch mutes the sounds and the music of another app keeps playing.
 *
 * ui.sounds.enabled: false removes the sounds and the sound button. The player's choice (on/off)
 * is kept on the phone (localStorage); ui.sounds.defaultOn applies to a phone that never used
 * the sound button.
 */
import { store } from './store.js';

const ATTACK_S = 0.005;     // fade-in of every note, avoids a click at the start
const SILENT = 0.0001;      // exponential ramps cannot reach 0: "silent" gain value
const UNLOCK_EVENTS = ['touchend', 'click', 'keydown']; // gestures that allow audio (not touchstart on iOS)

let ctx = null;     // AudioContext, created at the first gesture
let master = null;  // master gain node (ui.sounds.volume)
let noise = null;   // one second of white noise, shared by every noise note
let opt = null;     // ui.sounds

/** True when the player wants sounds on this phone. */
export function soundOn() {
  if (!opt || !opt.available) return false;
  const saved = store.getSound();
  return saved === null ? opt.defaultOn : saved;
}

/** Switch sounds on or off on this phone (also counts as a gesture to unlock audio). */
export function setSoundOn(on) {
  store.setSound(!!on);
  unlock();
}

/** False when the browser has no Web Audio or sounds are off in the configuration. */
export const soundAvailable = () => !!(opt && opt.available);

/**
 * Install the sound system once the configuration is known.
 * @param {object} cfg - public configuration.
 */
export function initSounds(cfg) {
  const AC = window.AudioContext || window.webkitAudioContext;
  opt = { ...cfg.ui.sounds, available: !!AC && cfg.ui.sounds.enabled };
  if (!opt.available) return;
  if (opt.ambient && navigator.audioSession) {
    try { navigator.audioSession.type = 'ambient'; } catch { /* older Safari: default session */ }
  }
  for (const ev of UNLOCK_EVENTS) document.addEventListener(ev, unlock, { capture: true, passive: true });
}

/** Create or resume the AudioContext. Must run inside a user gesture to work on iPhone. */
function unlock() {
  if (!opt || !opt.available || !soundOn()) return;
  try {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = opt.volume;
      master.connect(ctx.destination);
      noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      // Older iOS versions only unlock after something was actually played during the gesture
      const s = ctx.createBufferSource();
      s.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      s.connect(ctx.destination);
      s.start(0);
    }
    if (ctx.state !== 'running') ctx.resume().catch(() => { /* not allowed yet: next gesture */ });
  } catch (err) {
    console.warn('Audio unavailable:', err);
    opt.available = false;
  }
}

/** Schedule one note of a sound at time `at` (AudioContext seconds). */
function playNote(n, at, gainScale) {
  const start = at + n.at / 1000;
  const end = start + n.ms / 1000;
  const env = ctx.createGain();
  env.gain.setValueAtTime(SILENT, start);
  env.gain.linearRampToValueAtTime(n.gain * gainScale, start + ATTACK_S);
  env.gain.exponentialRampToValueAtTime(SILENT, end);
  env.connect(master);
  let src;
  if (n.type === 'noise') {
    src = ctx.createBufferSource();
    src.buffer = noise;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = n.q;
    filter.frequency.setValueAtTime(n.freq, start);
    if (n.to) filter.frequency.exponentialRampToValueAtTime(n.to, end);
    src.connect(filter);
    filter.connect(env);
    src.start(start, Math.random() * 0.5); // random offset: two noises never sound identical
  } else {
    src = ctx.createOscillator();
    src.type = n.type;
    src.frequency.setValueAtTime(n.freq, start);
    if (n.to) src.frequency.exponentialRampToValueAtTime(n.to, end);
    src.connect(env);
    src.start(start);
  }
  src.stop(end + 0.02);
  src.onended = () => env.disconnect(); // free the nodes once the note is over
}

/**
 * Play a sound of ui.sounds.library.
 * @param {string} name - key of the library (flip, draw, place, discard, clear, yourTurn, ...).
 * @param {number} [delayMs=0] - delay before the sound (to follow an animation).
 * @param {number} [gainScale=1] - extra volume factor (e.g. quieter end-of-round flips).
 */
export function playSound(name, delayMs = 0, gainScale = 1) {
  if (gainScale <= 0 || !soundOn() || !ctx || ctx.state !== 'running' || document.hidden) return;
  const notes = opt.library[name];
  if (!notes || !notes.length) return; // empty list in the configuration: this sound is off
  try {
    const at = ctx.currentTime + Math.max(0, delayMs) / 1000;
    for (const n of notes) playNote(n, at, gainScale);
  } catch (err) {
    console.warn('Sound not played:', name, err);
  }
}
