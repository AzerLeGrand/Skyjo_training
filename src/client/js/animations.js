/**
 * Card animations of the game screen (config ui.animations).
 *
 * The game view re-renders the whole screen on every change, so animations never touch the
 * board elements themselves. Instead, each animation is a "sprite": a copy of a card drawn in a
 * fixed layer above the page, moved with the Web Animations API (transform and opacity only,
 * cheap on phones). While a sprite travels to a slot, the real slot is hidden; while cards
 * travel to the discard pile, the pile keeps showing the card underneath. Re-renders in the
 * middle of an animation therefore do not interrupt it.
 *
 * What is animated is derived from the difference between two successive player views and
 * view.lastAction, so the same code serves solo (the AI's moves) and online (the opponent's).
 *
 * Element keys (data-anim attributes set by the view): 'deck', 'discard', 'drawn' and
 * 'b<player>-<pos>' for a board slot (absolute player index).
 */
import { h } from './dom.js';
import { cardEl } from './render.js';

const PERSPECTIVE = 'perspective(800px)';
const CLEAR_PULSE_SCALE = 1.12;   // pulse of a removed column before it leaves
const CLEAR_PULSE_AT = 0.3;       // fraction of clearMs spent on the pulse
const CLEAR_END_OPACITY = 0.3;    // opacity of a removed card when it reaches the discard pile

export const slotKey = (player, pos) => `b${player}-${pos}`;

/**
 * @param {object} cfg - public configuration (ui.animations, rules).
 * @param {object} hooks - { rerender() } called when a hidden slot or the discard pile must be
 *   shown again, and when the end-of-round pause is over; optional { sound(name, delayMs, gain) }
 *   told which sound goes with each step of a move, in time with the animations (sounds also
 *   work when animations are off: every delay is then 0).
 */
export function createAnimator(cfg, hooks) {
  const opt = cfg.ui.animations;
  const reduced = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

  let prev = null;         // last view seen
  let pending = [];        // planned sprites, created at the next play() (needs the new DOM)
  let active = [];         // { anim, el, end, key, toDiscard }
  let holdUntil = 0;       // end of the end-of-round pause (performance.now() time)
  let timers = [];
  let layer = null;

  const enabled = () => opt.enabled && !(opt.respectReducedMotion && reduced && reduced.matches);

  function getLayer() {
    if (!layer || !layer.isConnected) {
      layer = document.querySelector('.anim-layer'); // shared by successive games
      if (!layer) {
        layer = h('div.anim-layer', { 'aria-hidden': 'true' });
        document.body.append(layer);
      }
    }
    return layer;
  }

  /** Stop every running animation at once (new move, new round, leaving the game). */
  function cancelAll() {
    for (const a of active) { try { a.anim.cancel(); } catch { /* already gone */ } a.el.remove(); }
    active = [];
    pending = [];
    for (const id of timers) clearTimeout(id);
    timers = [];
    holdUntil = 0;
  }

  /** Call hooks.rerender() at time t (performance.now() scale), once per distinct time. */
  function rerenderAt(t) {
    const delay = Math.max(0, t - performance.now()) + 20; // small margin: the sprite is gone
    timers.push(setTimeout(() => {
      active = active.filter(a => a.end > performance.now());
      hooks.rerender();
    }, delay));
  }

  // ------------------------------------------------------------------ planning

  /**
   * Work out the animations between the previous view and this one.
   * Must be called before the view is rendered (it decides what is hidden).
   */
  function update(view) {
    const before = prev;
    prev = view;
    if (!view || !before) return;
    if (before.round !== view.round) { cancelAll(); return; }
    const a = view.lastAction;
    if (!a || JSON.stringify(a) === JSON.stringify(before.lastAction)) return;
    if (typeof document !== 'undefined' && document.hidden) return; // phone asleep: no animation
    if (before.phase !== 'setup' && before.phase !== 'turn') return;
    cancelAll();
    plan(before, view, a);
  }

  function plan(before, view, a) {
    const p = a.player;
    const k = (pos) => slotKey(p, pos);
    const wasHidden = (pos) => !before.boards[p][pos].up;
    const sprites = [];
    const move = opt.moveMs;

    switch (a.type) {
      case 'reveal':
        sprites.push({ kind: 'flip', key: k(a.pos), v: view.boards[p][a.pos].v, start: 0, dur: opt.flipMs });
        break;
      case 'draw':
        sprites.push({ kind: 'fly', from: 'deck', key: 'drawn', v: a.card, flip: true, start: 0, dur: move });
        break;
      case 'takeDiscard':
        sprites.push({ kind: 'fly', from: 'discard', key: k(a.pos), v: a.card, start: 0, dur: move });
        sprites.push({ kind: 'fly', from: k(a.pos), key: 'discard', v: a.replaced, flip: wasHidden(a.pos), start: 0, dur: move, toDiscard: true, hide: false });
        break;
      case 'swapDrawn':
        sprites.push({ kind: 'fly', from: 'drawn', key: k(a.pos), v: a.card, start: 0, dur: move });
        sprites.push({ kind: 'fly', from: k(a.pos), key: 'discard', v: a.replaced, flip: wasHidden(a.pos), start: 0, dur: move, toDiscard: true, hide: false });
        break;
      case 'discardDrawn':
        sprites.push({ kind: 'fly', from: 'drawn', key: 'discard', v: a.card, start: 0, dur: move, toDiscard: true, hide: false });
        if (a.pos !== null) sprites.push({ kind: 'flip', key: k(a.pos), v: view.boards[p][a.pos].v, start: 0, dur: opt.flipMs });
        break;
      default:
        break;
    }
    const actionPos = Number.isInteger(a.pos) ? a.pos : null;
    let t = sprites.reduce((m, s) => Math.max(m, s.start + s.dur), 0);

    // End of round: every card still hidden is turned over, one after the other.
    const ended = view.phase === 'roundOver' || view.phase === 'gameOver';
    if (ended) {
      let i = 0;
      // This phone's player first, then the others in seat order
      for (const pl of [view.you, ...view.boards.map((_, i) => i).filter(i => i !== view.you)]) {
        before.boards[pl].forEach((s, pos) => {
          if (s.up || s.gone || (pl === p && pos === actionPos)) return;
          sprites.push({ kind: 'flip', key: slotKey(pl, pos), v: view.boards[pl][pos].v, start: t + i * opt.revealStaggerMs, dur: opt.flipMs });
          i++;
        });
      }
      t = sprites.reduce((m, s) => Math.max(m, s.start + s.dur), t);
    }

    // Removed columns: a short pulse, then the cards go onto the discard pile.
    for (let pl = 0; pl < view.boards.length; pl++) {
      view.boards[pl].forEach((s, pos) => {
        if (!s.gone || before.boards[pl][pos].gone) return;
        // Visible before the move (and not covered by another sprite): shown during the wait.
        const shownBefore = before.boards[pl][pos].up && !(pl === p && pos === actionPos);
        sprites.push({ kind: 'clear', from: slotKey(pl, pos), key: 'discard', v: s.v, start: t, dur: opt.clearMs, toDiscard: true, hide: false, shownBefore });
      });
    }

    const end = sprites.reduce((m, s) => Math.max(m, s.start + s.dur), 0);
    const holdEnd = ended ? end + opt.roundEndPauseMs : end; // when the score panel appears
    emitSounds(before, view, a, sprites, end, holdEnd);
    if (!enabled()) return; // sounds only
    const now = performance.now();
    for (const s of sprites) { s.planned = now; s.end = now + s.start + s.dur; }
    pending = sprites;
    if (ended) holdUntil = now + holdEnd;
    for (const tEnd of new Set(sprites.filter(s => s.hide !== false || s.toDiscard).map(s => s.end))) rerenderAt(tEnd);
    if (ended) rerenderAt(holdUntil);
  }

  /**
   * Sounds of a move, timed on the planned sprites: the move itself, the cards turned over at
   * the end of the round, removed columns, the end of the round or game, and the player's turn.
   */
  function emitSounds(before, view, a, sprites, end, holdEnd) {
    if (!hooks.sound) return;
    const list = [];
    const ACTION_SOUND = { reveal: 'flip', draw: 'draw', takeDiscard: 'place', swapDrawn: 'place', discardDrawn: 'discard' };
    if (ACTION_SOUND[a.type]) list.push([ACTION_SOUND[a.type], 0, 1]);
    if (a.type === 'discardDrawn' && a.pos !== null) list.push(['flip', 0, 1]);
    for (const s of sprites) {
      if (s.kind === 'flip' && s.start > 0) list.push(['flip', s.start, cfg.ui.sounds.roundEndFlipGain]);
    }
    const clear = sprites.find(s => s.kind === 'clear');
    if (clear) list.push(['clear', clear.start, 1]);
    if (view.phase === 'roundOver') list.push(['roundEnd', holdEnd, 1]);
    if (view.phase === 'gameOver') {
      list.push([view.winner === view.you ? 'gameWin' : view.winner === -1 ? 'roundEnd' : 'gameLose', holdEnd, 1]);
    }
    const myTurnNow = view.phase === 'turn' && view.current === view.you;
    const myTurnBefore = before.phase === 'turn' && before.current === view.you;
    if (myTurnNow && !myTurnBefore) list.push(['yourTurn', end, 1]);

    if (enabled()) {
      for (const [name, delay, gain] of list) hooks.sound(name, delay, gain);
    } else {
      // No animation: everything happens at once, each sound is played only once
      const seen = new Set();
      for (const [name, , gain] of list) {
        if (!seen.has(name)) { seen.add(name); hooks.sound(name, 0, gain); }
      }
    }
  }

  // ------------------------------------------------------------------ queries used by the view

  /** True while the real element with this key must stay hidden (a sprite is on its way). */
  function hidden(key) {
    const now = performance.now();
    return pending.concat(active).some(s => s.key === key && s.hide !== false && s.end > now);
  }

  /** Discard pile to display: cards still travelling to it are not shown yet. */
  function discardShown(discard) {
    const now = performance.now();
    const inFlight = pending.concat(active).filter(s => s.toDiscard && s.end > now).length;
    return discard.slice(0, Math.max(0, discard.length - inFlight));
  }

  /** Resolves when every planned animation has finished (the AI waits for it before moving). */
  function idle() {
    const end = pending.concat(active).reduce((m, s) => Math.max(m, s.end), 0);
    const wait = end - performance.now();
    return wait > 0 ? new Promise(r => setTimeout(r, wait)) : Promise.resolve();
  }

  /** True during the end-of-round animations and pause: the score panel waits. */
  const holding = () => performance.now() < holdUntil;

  // ------------------------------------------------------------------ sprites

  function rectOf(root, key) {
    const el = root.querySelector(`[data-anim="${key}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return r.width > 0 ? r : null;
  }

  /** Transform that brings a sprite placed on rect `at` onto rect `r`. */
  function transformTo(at, r, extraScale = 1, rot = 0) {
    const dx = (r.left + r.width / 2) - (at.left + at.width / 2);
    const dy = (r.top + r.height / 2) - (at.top + at.height / 2);
    const sc = (r.width / at.width) * extraScale;
    return `${PERSPECTIVE} translate(${dx}px, ${dy}px) scale(${sc}) rotateY(${rot}deg)`;
  }

  /**
   * @param {DOMRect} at - where the sprite is drawn.
   * @param {number} v - card value.
   * @param {boolean} withBack - the card is turned over during the move.
   * @param {Element|null} owner - element whose card back the sprite copies (player customization).
   */
  function makeSprite(at, v, withBack, owner) {
    const front = cardEl(cfg, { v, up: true, gone: false }, { extra: 'face' });
    const back = withBack ? cardEl(cfg, { v: null, up: false, gone: false }, { extra: 'face face-back' }) : null;
    const el = h('div.sprite', front, back);
    if (back && owner) {
      const css = getComputedStyle(owner);
      for (const k of ['--back-bg', '--back-border']) {
        const val = css.getPropertyValue(k).trim();
        if (val) el.style.setProperty(k, val);
      }
    }
    Object.assign(el.style, {
      left: at.left + 'px', top: at.top + 'px', width: at.width + 'px', height: at.height + 'px',
      fontSize: (at.width * 0.42) + 'px'
    });
    el.style.setProperty('--r', (at.width * 0.1) + 'px'); // corner radius in proportion to the size
    getLayer().append(el);
    return el;
  }

  /** Create the planned sprites. Must be called right after the view is mounted. */
  function play(root) {
    if (!pending.length) return;
    const list = pending;
    pending = [];
    const now = performance.now();
    for (const s of list) {
      const remaining = s.end - now;
      if (remaining <= 0) continue;
      const target = rectOf(root, s.key);
      const source = s.from ? rectOf(root, s.from) : target;
      if (!target || !source) continue;
      let at, frames, fill = 'both';
      if (s.kind === 'flip') {
        at = target;
        frames = [{ transform: transformTo(at, at, 1, 180) }, { transform: transformTo(at, at) }];
      } else if (s.kind === 'fly') {
        at = target;
        frames = [{ transform: transformTo(at, source, 1, s.flip ? 180 : 0) }, { transform: transformTo(at, at) }];
      } else { // clear: from the slot to the discard pile
        at = source;
        frames = [
          { transform: transformTo(at, at), opacity: 1 },
          { transform: transformTo(at, at, CLEAR_PULSE_SCALE), opacity: 1, offset: CLEAR_PULSE_AT },
          { transform: transformTo(at, target), opacity: CLEAR_END_OPACITY }
        ];
        if (!s.shownBefore) fill = 'forwards';
      }
      // The hidden face comes from the slot or pile the card leaves (or turns over on)
      const owner = root.querySelector(`[data-anim="${s.from || s.key}"]`);
      const el = makeSprite(at, s.v, s.kind === 'flip' || s.flip, owner);
      if (fill === 'forwards') el.style.opacity = '0'; // invisible until its turn comes
      const anim = el.animate(frames, { duration: s.dur, delay: s.start, easing: opt.easing, fill });
      // Rendered a little after planning: start where the animation should be by now.
      anim.currentTime = Math.max(0, now - s.planned);
      anim.onfinish = () => el.remove();
      active.push({ ...s, anim, el });
    }
  }

  function destroy() {
    cancelAll();
    prev = null;
    layer = null;
  }

  return { update, play, hidden, discardShown, holding, idle, destroy };
}
