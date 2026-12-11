/**
 * Player customization on screen: avatar (emoji or initial) on a coloured disc,
 * coloured name, and card back. A profile is { color, avatar, back } with ids from
 * cfg.profile; anything unknown falls back to the defaults.
 */
import { h } from './dom.js';
import { store } from './store.js';

/** Profile completed with the defaults (unknown ids replaced). */
export function normalize(cfg, raw) {
  const p = cfg.profile;
  const d = p.defaults;
  const s = raw || {};
  return {
    color: p.colors.some(c => c.id === s.color) ? s.color : d.color,
    avatar: typeof s.avatar === 'string' ? s.avatar : d.avatar,
    back: p.cardBacks.some(b => b.id === s.back) ? s.back : d.back
  };
}

/** Colour value (#rrggbb) of a profile. */
export function colorOf(cfg, raw) {
  const id = normalize(cfg, raw).color;
  return cfg.profile.colors.find(c => c.id === id).value;
}

/** Card back { background, border } of a profile. */
export function backOf(cfg, raw) {
  const id = normalize(cfg, raw).back;
  return cfg.profile.cardBacks.find(b => b.id === id);
}

/** Avatar disc: the chosen emoji, or the initial of the name. */
export function avatarEl(cfg, name, raw, extraClass = '') {
  const prof = normalize(cfg, raw);
  const initial = [...(name || '?').trim()][0] || '?';
  const el = h('span.avatar' + extraClass, { 'aria-hidden': 'true' }, prof.avatar || initial.toLocaleUpperCase('fr'));
  el.style.background = colorOf(cfg, raw);
  return el;
}

/** Avatar followed by the coloured name (null profile: name only). */
export function nameTag(cfg, name, raw) {
  if (!raw || !cfg.profile.enabled) return [name];
  const label = h('span.name', name);
  label.style.color = colorOf(cfg, raw);
  return [avatarEl(cfg, name, raw), label];
}

/** Give an element (board, pile...) the card back of a profile: its hidden cards use it. */
export function applyBack(el, cfg, raw) {
  if (!raw || !cfg.profile.enabled) return el;
  const b = backOf(cfg, raw);
  el.style.setProperty('--back-bg', b.background);
  el.style.setProperty('--back-border', b.border);
  return el;
}

/** This phone's profile for the current pseudo (saved locally, defaults if none). */
export function myProfile(cfg) {
  return normalize(cfg, store.getProfile(store.getPseudo()));
}
