/**
 * Game screen, shared by solo and online modes. It reads a controller
 * (view(), act(), nextRound(), canAct(), names) and keeps only local selection state.
 *
 * Interaction:
 *  - setup: tap own hidden cards to reveal them;
 *  - "choose" step: tap the draw pile to draw, or tap the discard pile then one of your cards;
 *  - "drawn" step: tap one of your cards to swap the drawn card, or tap the discard pile
 *    then a hidden card to discard the drawn card and reveal that card.
 * Online: a "Réagir" button opens the quick reactions (cfg.online.reactions); a reaction
 * is shown for a moment over the board of the player who sent it, on both phones.
 */
import { h, mount } from '../dom.js';
import { t } from '../i18n/fr.js';
import { cardEl, boardEl, colorClass } from '../render.js';
import { counterData, reviewLines } from '../aids.js';
import { createAnimator, slotKey } from '../animations.js';
import { nameTag, colorOf, applyBack } from '../profile.js';
import { playSound, soundOn, setSoundOn, soundAvailable } from '../sounds.js';

// Speaker icons of the sound button (stroke in the text colour of the button)
const SPEAKER = '<path d="M4 9h3l5-4v14l-5-4H4z" fill="currentColor" stroke="none"/>';
const svgIcon = (inner) => `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">${SPEAKER}${inner}</svg>`;
const SPEAKER_ON = svgIcon('<path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>');
const SPEAKER_OFF = svgIcon('<path d="M16 9.5l5 5M21 9.5l-5 5"/>');

/**
 * @param {HTMLElement} root
 * @param {object} cfg - public configuration.
 * @param {object} controller
 * @param {object} nav - { home(), playAgain(), leave() (online: leave the room for good) }
 */
export function createGameView(root, cfg, controller, nav) {
  let selection = null; // null | 'discard' (take discard) | 'discardDrawn' (throw drawn card)
  let message = null;   // transient error message
  let peek = false;     // end of round: overlay hidden to look at the boards
  let showCounter = false;
  let confirmAbandon = false; // solo: abandon confirmation panel shown
  let header = null;    // score bar of the last render: tells whether the game screen is still shown
  let reactSheet = false;     // online: reaction picker shown
  let lastReactAt = 0;        // online: time of the last reaction sent (client side of the anti-spam)
  const reactCfg = cfg.online && cfg.online.reactions;
  const reactionsOn = controller.mode === 'online' && !!reactCfg && reactCfg.enabled && typeof controller.react === 'function';
  // Online: reactions received from the other player are shown over their board
  if (reactionsOn) controller.onReaction = (text) => showReaction('opp', text);
  const animator = createAnimator(cfg, {
    // Delayed re-render (end of an animation): only if the player has not left the game screen
    rerender: () => { if (header && header.isConnected) render(); },
    // "Your turn" is only useful online (in solo the AI answers at once), unless configured
    sound: (name, delayMs, gain) => {
      if (name === 'yourTurn' && controller.mode !== 'online' && !cfg.ui.sounds.yourTurnSolo) return;
      playSound(name, delayMs, gain);
    }
  });
  // Solo: the AI waits for the animations of the previous move before playing
  controller.animationWait = () => animator.idle();

  function describeAction(a, view) {
    if (!a) return '';
    const sfx = a.player === view.you ? '_you' : '_opp';
    const board = view.boards[a.player];
    switch (a.type) {
      case 'reveal': return t('actReveal' + sfx, { v: board[a.pos].v });
      case 'takeDiscard': return t('actTakeDiscard' + sfx, { card: a.card, replaced: a.replaced });
      case 'draw': return t('actDraw' + sfx, { card: a.card });
      case 'swapDrawn': return t('actSwapDrawn' + sfx, { card: a.card, replaced: a.replaced });
      case 'discardDrawn': return a.pos === null
        ? t('actDiscardOnly' + sfx, { card: a.card })
        : t('actDiscardDrawn' + sfx, { card: a.card, v: board[a.pos].v });
      case 'stalled': return t('actStalled');
      default: return '';
    }
  }

  function instruction(view) {
    const me = view.you;
    if (view.phase === 'setup') {
      const left = cfg.rules.initialReveals - view.revealsDone[me];
      return left > 0 ? t('setupYou', { n: left }) : t('setupWait');
    }
    if (view.phase !== 'turn') return '';
    if (view.current !== me || !controller.canAct()) return t('opponentTurn');
    const top = view.discard[view.discard.length - 1];
    if (view.step === 'choose') return selection === 'discard' ? t('discardSelected', { v: top }) : t('chooseYou');
    if (view.step === 'drawn') return selection === 'discardDrawn' ? t('revealAfterDiscard') : t('drawnYou', { v: view.drawn });
    return '';
  }

  function act(action) {
    message = null;
    try {
      controller.act(action);
      selection = null;
    } catch (err) {
      message = errorText(err);
    }
    render();
  }

  function tryNext() {
    message = null;
    try { controller.nextRound(); } catch (err) { message = errorText(err); }
    render();
  }

  function errorText(err) {
    const key = 'err_' + err.code;
    const txt = err.code ? t(key) : key;
    return txt === key ? t('err_generic', { msg: err.message }) : txt;
  }

  function onMySlot(pos) {
    const view = controller.view();
    if (view.phase === 'setup') return act({ type: 'reveal', pos });
    if (view.step === 'choose' && selection === 'discard') return act({ type: 'takeDiscard', pos });
    if (view.step === 'drawn') {
      if (selection === 'discardDrawn') return act({ type: 'discardDrawn', pos });
      return act({ type: 'swapDrawn', pos });
    }
  }

  function onDiscard() {
    const view = controller.view();
    if (view.step === 'choose') selection = selection === 'discard' ? null : 'discard';
    else if (view.step === 'drawn') {
      const hasHidden = view.boards[view.you].some(s => !s.up && !s.gone);
      if (!hasHidden) return act({ type: 'discardDrawn', pos: null });
      selection = selection === 'discardDrawn' ? null : 'discardDrawn';
    }
    message = null;
    render();
  }

  function onDeck() {
    selection = null;
    act({ type: 'draw' });
  }

  function myTappable(view, pos) {
    const s = view.boards[view.you][pos];
    if (s.gone || !controller.canAct()) return false;
    if (view.phase === 'setup') return !s.up;
    if (view.step === 'choose') return selection === 'discard';
    if (view.step === 'drawn') return selection === 'discardDrawn' ? !s.up : true;
    return false;
  }

  function scoreBar(view) {
    const [me, opp] = [view.you, 1 - view.you];
    // Solo: abandon button while the game is not over (an online game is left from the home screen)
    const canAbandon = controller.mode === 'solo' && controller.abandon && view.phase !== 'gameOver';
    return h('header.scorebar',
      h('span.bar-actions',
        h('button.link', { type: 'button', on: { click: nav.home } }, t('home')),
        canAbandon ? h('button.link.abandon', { type: 'button', on: { click: askAbandon } }, t('abandon')) : null,
        soundButton()),
      h('span.round', controller.mode === 'online' ? `${t('roundCode', { code: controller.code() })} · ${t('round', { n: view.round })}` : t('round', { n: view.round })),
      h('span.tot', coloredName(0), ` ${view.totals[me]} · `, coloredName(1), ` ${view.totals[opp]}`));
  }

  /** Customization [mine, opponent's], or null when it is off. */
  const profiles = () => (controller.profiles ? controller.profiles() : null);

  /** Name of player i (0 = me, 1 = opponent) in its chosen colour. */
  function coloredName(i) {
    const p = profiles();
    const el = h('span', controller.names[i]);
    if (p && p[i]) el.style.color = colorOf(cfg, p[i]);
    return el;
  }

  /** Sound on/off switch (speaker icon), remembered on the phone. Hidden when sounds are off in the configuration. */
  function soundButton() {
    if (!soundAvailable()) return null;
    const on = soundOn();
    const label = t(on ? 'soundMute' : 'soundUnmute');
    const btn = h('button.link.sound', {
      type: 'button', 'aria-pressed': String(on), 'aria-label': label, title: label,
      on: { click: () => { setSoundOn(!on); render(); } }
    });
    btn.innerHTML = on ? SPEAKER_ON : SPEAKER_OFF; // fixed markup, no user data
    return btn;
  }

  function piles(view) {
    const myMove = view.phase === 'turn' && view.current === view.you && controller.canAct();
    const shown = animator.discardShown(view.discard); // cards still flying to the pile are not on it yet
    const top = shown.length ? { v: shown[shown.length - 1], up: true, gone: false } : null;
    const deckBtn = cardEl(cfg, view.deckSize > 0 || view.discard.length > 1 ? { v: null, up: false, gone: false } : null, {
      label: t('deck'),
      animKey: 'deck',
      onTap: myMove && view.step === 'choose' ? onDeck : undefined,
      highlight: myMove && view.step === 'choose' && !selection
    });
    const discardBtn = cardEl(cfg, top, {
      label: t('discard'),
      animKey: 'discard',
      onTap: myMove ? onDiscard : undefined,
      selected: !!selection,
      highlight: myMove && !selection
    });
    const drawn = view.drawn !== null
      ? cardEl(cfg, { v: view.drawn, up: true, gone: false }, { label: t('drawn'), extra: 'drawn', animKey: 'drawn', hidden: animator.hidden('drawn') })
      : null;
    // The draw pile shows my card back
    return applyBack(h('section.piles',
      h('div.pile', deckBtn, h('small', t('cardsLeft', { n: view.deckSize }))),
      h('div.pile', discardBtn, h('small', t('discard'))),
      h('div.pile.drawn-slot', drawn || h('div.card.card-placeholder', { 'data-anim': 'drawn' }), h('small' + (drawn ? '' : '.anim-hidden'), t('drawn'))),
      tools(view)), cfg, (profiles() || [])[0]);
  }

  /** Solo training tools: advice button, card counter. */
  function tools(view) {
    if (controller.mode !== 'solo' || view.phase !== 'turn') return null;
    const myMove = view.current === view.you && controller.canAct();
    return h('div.tools',
      h('button.tool-advice', { type: 'button', disabled: !myMove, on: { click: () => controller.askAdvice() } }, t('adviceBtn')),
      h('button.tool-counter', { type: 'button', 'aria-pressed': String(showCounter), on: { click: () => { showCounter = !showCounter; render(); } } }, t('counterBtn')));
  }

  function askAbandon() {
    if (!cfg.ui.confirmAbandon) return doAbandon();
    confirmAbandon = true;
    render();
  }

  function doAbandon() {
    confirmAbandon = false;
    controller.abandon();
    nav.home();
  }

  /** Confirmation panel before abandoning (in-page, no browser dialog). */
  function abandonPanel() {
    if (!confirmAbandon) return null;
    const close = () => { confirmAbandon = false; render(); };
    return h('div.sheet', { role: 'dialog', 'aria-modal': 'true', on: { click: (e) => { if (e.target === e.currentTarget) close(); } } },
      h('div.sheet-panel',
        h('h3', t('abandonTitle')),
        h('p.muted', t('abandonText')),
        h('button.danger', { type: 'button', on: { click: doAbandon } }, t('abandonConfirm')),
        h('button', { type: 'button', on: { click: close } }, t('abandonCancel'))));
  }

  /** Online: button opening the reaction picker (disabled while one of the two players is offline). */
  function reactButton(extraClass = '') {
    if (!reactionsOn) return null;
    const off = !controller.connected() || !controller.opponentConnected();
    return h('button.react-btn' + extraClass, { type: 'button', disabled: off, on: { click: () => { reactSheet = true; render(); } } }, t('reactBtn'));
  }

  /** Online: reaction picker, emojis then short phrases; one tap sends and closes. */
  function reactPanel() {
    if (!reactionsOn || !reactSheet) return null;
    const close = () => { reactSheet = false; render(); };
    const pick = (text) => h('button', { type: 'button', on: { click: () => sendReaction(text) } }, text);
    return h('div.sheet.react-sheet', { role: 'dialog', 'aria-modal': 'true', on: { click: (e) => { if (e.target === e.currentTarget) close(); } } },
      h('div.sheet-panel',
        h('h3', t('reactTitle')),
        reactCfg.emojis.length ? h('div.react-emojis', reactCfg.emojis.map(pick)) : null,
        reactCfg.phrases.length ? h('div.react-phrases', reactCfg.phrases.map(pick)) : null,
        h('button', { type: 'button', on: { click: close } }, t('reactClose'))));
  }

  function sendReaction(text) {
    reactSheet = false;
    const now = Date.now();
    if (now - lastReactAt >= reactCfg.cooldownMs) {
      try {
        controller.react(text);
        lastReactAt = now;
        showReaction('me', text);
      } catch (err) {
        message = errorText(err);
      }
    }
    render();
  }

  /**
   * Show a reaction for cfg.online.reactions.showMs over the board of its sender
   * ('me' or 'opp'), in a fixed layer that the game re-renders do not touch.
   */
  function showReaction(side, text) {
    let layer = document.querySelector('.react-layer');
    if (!layer) {
      layer = h('div.react-layer', { 'aria-live': 'polite' });
      document.body.append(layer);
    }
    const old = layer.querySelector(`.react-bubble[data-side="${side}"]`);
    if (old) old.remove();
    const isEmoji = reactCfg.emojis.includes(text);
    const bubble = h('div.react-bubble' + (isEmoji ? '.emoji' : ''), { 'data-side': side }, text);
    // Centred over the sender's board; if the game screen is not shown, top or bottom of the screen
    const anchor = header && header.isConnected ? root.querySelector(side === 'opp' ? '.player.opp' : '.player.me') : null;
    if (anchor) {
      const r = anchor.getBoundingClientRect();
      bubble.style.left = `${r.left + r.width / 2}px`;
      bubble.style.top = `${r.top + r.height / 2}px`;
    } else {
      bubble.style.left = '50%';
      bubble.style.top = side === 'opp' ? '25%' : '75%';
    }
    bubble.style.animationDuration = `${reactCfg.showMs}ms`;
    layer.append(bubble);
    setTimeout(() => bubble.remove(), reactCfg.showMs);
  }

  function advisedPos() {
    const a = controller.mode === 'solo' ? controller.advice() : null;
    return a && a.status === 'done' && Number.isInteger(a.action.pos) ? a.action.pos : undefined;
  }

  function adviceBox() {
    const a = controller.mode === 'solo' ? controller.advice() : null;
    if (!a) return null;
    if (a.status === 'running') return h('p.advice', t('thinking'));
    if (a.status === 'error') return h('p.error', t('err_generic', { msg: a.error }));
    return h('p.advice', a.text, h('small', a.margin));
  }

  function counterPanel(view) {
    if (controller.mode !== 'solo' || !showCounter || view.phase !== 'turn') return null;
    let data;
    try { data = counterData(view); } catch { return null; }
    const close = () => { showCounter = false; render(); };
    return h('div.sheet', { role: 'dialog', on: { click: close } },
      h('div.sheet-panel', h('p.counter-title', t('counterTitle')), h('div.counter',
        data.map(d => h('div.chip.' + colorClass(cfg, d.v), h('b', d.v), `${d.left}/${d.total}`))),
      h('p.counter-title', t('tapToClose'))));
  }

  function reviewSection() {
    if (controller.mode !== 'solo') return null;
    const r = controller.review();
    if (!r) return null;
    if (r.status === 'running') return h('div.review', h('p.muted', t('reviewRunning', { done: r.done, total: r.total })));
    if (r.status === 'error') return h('div.review', h('p.error', t('reviewError', { msg: r.error })));
    const lines = reviewLines(r.result, cfg.ai.review.topMoves);
    const num = (x) => x.toFixed(1).replace('.', ',');
    return h('div.review', h('h3', t('reviewTitle')),
      lines.length ? h('ol', lines.map(l => h('li', l))) : h('p.muted', t('reviewNone')),
      h('p.muted', t('reviewTotal', { cost: num(r.result.cost), moves: r.result.moves })));
  }

  function roundOverlay(view) {
    const last = view.history[view.history.length - 1];
    if (!last) return null;
    const me = view.you, opp = 1 - me;
    const sfx = (p) => (p === me ? '_you' : '_opp');
    const rows = [
      h('tr', h('th', ''), h('th', controller.names[0]), h('th', controller.names[1])),
      h('tr', h('td', t('scoreRaw')), h('td', last.raw[me]), h('td', last.raw[opp])),
      h('tr', h('td', t('scoreRound')), h('td', last.scores[me]), h('td', last.scores[opp])),
      h('tr', h('td', t('total')), h('td', last.totals[me]), h('td', last.totals[opp]))
    ];
    const notes = [];
    if (last.closer !== null) notes.push(h('p', t('closerNote' + sfx(last.closer))));
    if (last.doubled !== null) notes.push(h('p.warn', t('doubledNote' + sfx(last.doubled))));
    const over = view.phase === 'gameOver';
    let title = t('roundOver', { n: last.round });
    let verdict = null;
    if (over) {
      title = t('gameOver');
      verdict = h('p.verdict', view.winner === -1 ? t('draw') : view.winner === me ? t('youWin') : t('youLose'));
    }
    const peekBtn = h('button', { type: 'button', on: { click: () => { peek = true; render(); } } }, t('seeBoards'));
    const actions = over
      ? [peekBtn, h('button.primary', { type: 'button', on: { click: nav.playAgain } }, t('playAgain')),
         h('button', { type: 'button', on: { click: nav.home } }, t('home'))]
      : [peekBtn, h('button.primary', { type: 'button', on: { click: () => { peek = false; tryNext(); } } }, t('nextRound'))];
    if (controller.waitingReady && controller.waitingReady()) actions[actions.length - (over ? 2 : 1)] = h('button', { type: 'button', disabled: true }, t('waitingReady'));
    if (over && controller.mode === 'online') return onlineGameOver(title, verdict, rows, notes, peekBtn);
    const react = reactButton();
    if (react) actions.push(react);
    return h('div.overlay', h('div.panel', h('h2', title), verdict, h('table.scores', rows), notes, reviewSection(), h('div.actions', actions)));
  }

  /** Series score line of an online room (rematches), or null. */
  function seriesLine() {
    const s = controller.series && controller.series();
    if (!s) return null;
    const draws = s.draws ? t('seriesDraws', { n: s.draws, s: s.draws > 1 ? 's' : '' }) : '';
    return h('p.series', t('series', { me: controller.names[0], a: s.me, opp: controller.names[1], b: s.opp }) + draws);
  }

  /**
   * End of an online game: rematch in the same room (both players accept), or leave the room.
   * Shows whether the opponent already asked for a rematch, or left.
   */
  function onlineGameOver(title, verdict, rows, notes, peekBtn) {
    const opp = controller.names[1];
    const left = controller.opponentLeft();
    let info = null;
    let rematchBtn;
    if (left) {
      info = h('p.warn', t('opponentLeft', { name: opp }));
      rematchBtn = null;
    } else if (controller.waitingReady()) {
      rematchBtn = h('button', { type: 'button', disabled: true }, t('rematchWaiting', { name: opp }));
    } else {
      if (controller.opponentReady()) info = h('p.rematch-offer', t('rematchOffered', { name: opp }));
      rematchBtn = h('button.primary', { type: 'button', on: { click: () => { peek = false; tryNext(); } } }, t('rematch'));
    }
    const leaveBtn = h('button', { type: 'button', on: { click: nav.leave } }, t('leaveRoom'));
    const homeBtn = left ? null : h('button.link', { type: 'button', on: { click: nav.home } }, t('home'));
    return h('div.overlay', h('div.panel', h('h2', title), verdict, seriesLine(), h('table.scores', rows), notes, info,
      h('div.actions', peekBtn, rematchBtn, left ? null : reactButton(), leaveBtn, homeBtn)));
  }

  function render() {
    const view = controller.view();
    animator.update(view);
    const me = view.you, opp = 1 - me;
    if (view.phase !== 'turn') selection = null;
    let lastTurn = null;
    if (view.phase === 'turn' && view.closer !== null) lastTurn = view.closer === me ? t('lastTurnOpp') : t('lastTurnYou');
    const ended = view.phase === 'roundOver' || view.phase === 'gameOver';
    const online = controller.mode === 'online';
    // End of round: the score panel waits until the last cards have been turned over
    const showOverlay = ended && !peek && !animator.holding();
    const boardOpts = (p) => ({ animKey: (pos) => slotKey(p, pos), isHidden: (pos) => animator.hidden(slotKey(p, pos)) });
    header = scoreBar(view);
    const prof = profiles() || [null, null];
    mount(root,
      header,
      online && !controller.connected() ? h('p.banner', t('offlineBanner')) : null,
      online && controller.connected() && !controller.opponentConnected() && !controller.opponentLeft() ? h('p.banner', t('oppOfflineBanner')) : null,
      // Each board shows its owner's avatar, colour and card back
      applyBack(h('section.player.opp', h('h3.name-tag', nameTag(cfg, controller.names[1], prof[1])), boardEl(cfg, view.boards[opp], boardOpts(opp))), cfg, prof[1]),
      piles(view),
      ended && peek
        ? h('button.primary.peek', { type: 'button', on: { click: () => { peek = false; render(); } } }, t('seeScores'))
        : h('p.status', instruction(view)),
      lastTurn ? h('p.warn', lastTurn) : null,
      message ? h('p.error', message) : (adviceBox() || h('p.last', describeAction(view.lastAction, view))),
      applyBack(h('section.player.me', boardEl(cfg, view.boards[me], {
        mine: true,
        onTap: ended ? undefined : onMySlot,
        isTappable: (pos) => myTappable(view, pos),
        markPos: advisedPos(),
        highlightTappable: true,
        ...boardOpts(me)
      }), h('div.me-name', h('h3.name-tag', nameTag(cfg, controller.names[0], prof[0])), reactButton('.react-inline'))), cfg, prof[0]),
      counterPanel(view),
      abandonPanel(),
      reactPanel(),
      showOverlay ? roundOverlay(view) : null);
    animator.play(root);
  }

  /** Show an error coming from outside an action (e.g. a server answer). */
  function showError(err) { message = errorText(err); render(); }

  return { render, showError };
}
