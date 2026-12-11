/**
 * Rendering of cards and boards. Slot index = col * rows + row; the grid is filled row by row.
 */
import { h } from './dom.js';
import { t } from './i18n/fr.js';

/** CSS colour class of a card value, from config ui.cardColors. */
export function colorClass(cfg, v) {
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
  else if (!slot.up) { cls += ' card-back'; label = t('hiddenCard'); }
  else { cls += ' ' + colorClass(cfg, slot.v); content = String(slot.v); label = t('cardValue', { v: slot.v }); }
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

/**
 * A board grid.
 * @param {object} cfg
 * @param {object[]} board - board view.
 * @param {object} [opts] - { onTap(pos), isTappable(pos), mine, animKey(pos), isHidden(pos) }
 */
export function boardEl(cfg, board, opts = {}) {
  const { rows, columns } = cfg.rules;
  const grid = h('div.board' + (opts.mine ? '.mine' : '.theirs'));
  grid.style.setProperty('--cols', columns);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const pos = c * rows + r;
      const tappable = opts.onTap && (!opts.isTappable || opts.isTappable(pos));
      grid.append(cardEl(cfg, board[pos], {
        onTap: tappable ? () => opts.onTap(pos) : undefined,
        highlight: tappable && opts.highlightTappable,
        extra: opts.markPos === pos ? 'advised' : undefined,
        animKey: opts.animKey ? opts.animKey(pos) : undefined,
        hidden: opts.isHidden ? opts.isHidden(pos) : false
      }));
    }
  }
  return grid;
}
