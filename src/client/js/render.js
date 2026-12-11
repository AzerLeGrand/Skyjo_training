/**
 * Rendering of cards and boards. Slot index = col * rows + row; the grid is filled row by row.
 */
import { h } from './dom.js';
import { t } from './i18n/fr.js';
import { JOKER } from '/shared/board.js';

/** Text of a card value: the number, or ui.joker.text for a joker. */
export function cardText(cfg, v) {
  return v === JOKER ? cfg.ui.joker.text : String(v);
}

const fmtNum = (x) => String(Math.round(x * 100) / 100).replace('.', ',');

/**
 * Words describing the closer's penalty of a game's rules (classic: "plus petit", "doublés", "×2").
 * @returns {{ best: string, effect: string, mark: string }}
 */
export function penaltyWords(rules) {
  const f = rules.closerPenalty.factor;
  const best = t(rules.goal === 'highest' ? 'bestHighest' : 'bestLowest');
  if (f >= 1) return { best, effect: f === 2 ? t('effectDouble') : t('effectMultiply', { f: fmtNum(f) }), mark: '×' + fmtNum(f) };
  const d = f > 0 ? 1 / f : 0;
  return { best, effect: d === 2 ? t('effectHalve') : t('effectDivide', { f: fmtNum(d) }), mark: '÷' + fmtNum(d) };
}

/** CSS colour class of a card value, from config ui.cardColors (ui.joker for a joker). */
export function colorClass(cfg, v) {
  if (v === JOKER) return 'card-' + cfg.ui.joker.cls;
  for (const c of cfg.ui.cardColors) if (v <= c.max) return 'card-' + c.cls;
  return 'card-' + cfg.ui.cardColors[cfg.ui.cardColors.length - 1].cls;
}

/**
 * One card element.
 * @param {object} cfg
 * @param {{v:number|null, up:boolean, gone:boolean}|null} slot - null for an empty pile.
 * @param {object} [opts] - { onTap, selected, highlight, label, extra, animKey, hidden }
 *   animKey: data-anim key used by the animations; hidden: keep the place but draw nothing
 */
export function cardEl(cfg, slot, opts = {}) {
  let cls = 'card';
  let content = '';
  let label;
  if (!slot) { cls += ' card-empty'; label = opts.label || ''; }
  else if (slot.gone) { cls += ' card-gone'; label = t('removedSlot'); }
  else if (!slot.up && slot.peek) {
    // Action mode: a hidden card of mine seen with "peek": the back, with its value in small
    cls += ' card-back card-peek'; content = cardText(cfg, slot.v); label = t('peekedCard', { v: content });
  }
  else if (!slot.up) { cls += ' card-back'; label = t('hiddenCard'); }
  else { cls += ' ' + colorClass(cfg, slot.v); content = cardText(cfg, slot.v); label = t('cardValue', { v: content }); }
  if (opts.selected) cls += ' selected';
  if (opts.highlight) cls += ' highlight';
  if (opts.extra) cls += ' ' + opts.extra;
  if (opts.hidden) cls += ' anim-hidden';
  const tag = opts.onTap ? 'button' : 'div';
  return h(tag + '.' + cls.split(' ').join('.'), {
    type: opts.onTap ? 'button' : undefined,
    'aria-label': opts.label ? `${opts.label} : ${label}` : label,
    'data-anim': opts.animKey,
    on: opts.onTap ? { click: opts.onTap } : undefined
  }, content);
}

// ------------------------------------------------------------------ power cards (Action mode)

/** Name of a power card. */
export const powerName = (id) => t('powerName_' + id);

/** "la ligne 2" / "la colonne 3" for a "peek" action (numbers from 1). */
export const lineText = (a) => t(a.line === 'row' ? 'lineRow' : 'lineCol', { n: a.n + 1 });

/**
 * A power card (small, its name written on it).
 * @param {string|null} id - null for the power pile (face down).
 * @param {object} [opts] - { onTap, selected, highlight, label }
 */
export function powerEl(id, opts = {}) {
  let cls = 'power-card' + (id ? ' power-' + id : ' power-back');
  if (opts.selected) cls += ' selected';
  if (opts.highlight) cls += ' highlight';
  const tag = opts.onTap ? 'button' : 'div';
  return h(tag + '.' + cls.split(' ').join('.'), {
    type: opts.onTap ? 'button' : undefined,
    title: id ? t('powerDesc_' + id) : undefined,
    on: opts.onTap ? { click: opts.onTap } : undefined
  }, opts.label || (id ? powerName(id) : ''));
}

/**
 * A board grid.
 * @param {object} cfg
 * @param {object[]} board - board view.
 * @param {object} [opts] - { onTap(pos), isTappable(pos), mine, animKey(pos), isHidden(pos), markPos,
 *   marks(pos) -> extra CSS classes of a slot (e.g. the review's red and green marks) }
 */
export function boardEl(cfg, board, opts = {}) {
  const { rows, columns } = cfg.rules; // the game's rules (see gameConfig in app.js)
  const grid = h('div.board' + (opts.mine ? '.mine' : '.theirs'));
  grid.style.setProperty('--cols', columns);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const pos = c * rows + r;
      const tappable = opts.onTap && (!opts.isTappable || opts.isTappable(pos));
      grid.append(cardEl(cfg, board[pos], {
        onTap: tappable ? () => opts.onTap(pos) : undefined,
        highlight: tappable && opts.highlightTappable,
        extra: [opts.markPos === pos ? 'advised' : '', opts.marks ? opts.marks(pos) : ''].filter(Boolean).join(' ') || undefined,
        animKey: opts.animKey ? opts.animKey(pos) : undefined,
        hidden: opts.isHidden ? opts.isHidden(pos) : false
      }));
    }
  }
  return grid;
}
