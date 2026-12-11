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
 * is shown for a moment over the board of the player who sent it, on every phone.
 * More than 2 players (online): the other boards are shown small in a grid, in turn order
 * after this phone's player; the player to move is outlined; a tap enlarges a board.
 * Action mode (view.powerRow present): a row of power cards under the piles (tap one to take it
 * instead of drawing), this phone's power cards (tap one to play it or discard it), and after a
 * revealed star, a power card to take.
 */
import { h, mount } from '../dom.js';
import { t } from '../i18n/fr.js';
import { cardEl, boardEl, colorClass, cardText, penaltyWords, powerEl, powerName, lineText } from '../render.js';
import { counterData, reviewSummary, costText } from '../aids.js';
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
  let zoomSeat = null;        // more than 2 players: seat whose board is shown enlarged
  // Action mode: power card being played, { index, id, stage, pos }; stage: menu | peekRow |
  // peekCol (tap a card of the line) | swapMine (tap my card) | swapTheirs (tap another player's card)
  let power = null;
  // End-of-round review: what the player opened, { round, open: null | 'list' | turn number }
  let reviewUi = { round: null, open: null };
  const reactCfg = cfg.online && cfg.online.reactions;
  const reactionsOn = controller.mode === 'online' && !!reactCfg && reactCfg.enabled && typeof controller.react === 'function';
  // Online: reactions received from the other player are shown over their board
  if (reactionsOn) controller.onReaction = (text, from) => showReaction(isMulti() && from !== null ? 'seat' + from : 'opp', text);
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

  // ---------------------------------------------------------------- players (2 or more)

  /** More than 2 players in the current game. */
  function isMulti(view = controller.view()) { return !!view && view.boards.length > 2; }

  /** Pseudo of a seat (the controller's names give [mine, opponent's] for 2 players). */
  function seatName(view, p) {
    if (p === view.you) return controller.names[0];
    if (isMulti(view) && controller.seatNames) return controller.seatNames()[p] || t('opponent');
    return controller.names[1];
  }

  /** Customization of a seat, or null. */
  function seatProfile(view, p) {
    if (isMulti(view) && controller.seatProfiles) {
      const list = controller.seatProfiles();
      return list ? list[p] : null;
    }
    const prof = profiles() || [null, null];
    return p === view.you ? prof[0] : prof[1];
  }

  /** Name of a seat in its chosen colour. */
  function coloredSeat(view, p) {
    const el = h('span', seatName(view, p));
    const prof = seatProfile(view, p);
    if (prof) el.style.color = colorOf(cfg, prof);
    return el;
  }

  /** The other seats, in turn order after this phone's player. */
  function otherSeats(view) {
    const n = view.boards.length;
    const out = [];
    for (let i = 1; i < n; i++) out.push((view.you + i) % n);
    return out;
  }

  /** Names joined for a sentence: "A", "A et B", "A, B et C". */
  function joinNames(list) {
    return list.length <= 1 ? (list[0] || '') : `${list.slice(0, -1).join(', ')} ${t('and')} ${list[list.length - 1]}`;
  }

  /** Text of a card value (a joker is shown as ui.joker.text). */
  const cv = (v) => cardText(cfg, v);

  function describeAction(a, view) {
    if (!a) return '';
    // More than 2 players: the other players are named ("_name" texts)
    const sfx = a.player === view.you ? '_you' : isMulti(view) ? '_name' : '_opp';
    const name = seatName(view, a.player);
    const board = view.boards[a.player];
    switch (a.type) {
      case 'reveal': return t('actReveal' + sfx, { v: cv(board[a.pos].v), name });
      case 'takeDiscard': return t('actTakeDiscard' + sfx, { card: cv(a.card), replaced: cv(a.replaced), name });
      case 'draw': return t('actDraw' + sfx, { card: cv(a.card), name });
      case 'swapDrawn': return t('actSwapDrawn' + sfx, { card: cv(a.card), replaced: cv(a.replaced), name });
      case 'discardDrawn': return a.pos === null
        ? t('actDiscardOnly' + sfx, { card: cv(a.card), name })
        : t('actDiscardDrawn' + sfx, { card: cv(a.card), v: cv(board[a.pos].v), name });
      case 'stalled': return t('actStalled');
      case 'takePower': return t('actTakePower' + sfx, { power: powerName(a.power), name });
      case 'takeStar': return t('actTakeStar' + sfx, { power: powerName(a.power), name });
      case 'dropPower': return t('actDropPower' + sfx, { power: powerName(a.power), name });
      case 'playPower':
        if (a.power === 'peek') return t('actPeek' + sfx, { line: lineText(a), name });
        if (a.power === 'swap') return t('actSwap' + sfx, { target: a.target.player === view.you ? t('swapTargetYou') : seatName(view, a.target.player), name });
        return t('actDouble' + sfx, { name });
      default: return '';
    }
  }

  function instruction(view) {
    const me = view.you;
    if (view.phase === 'setup') {
      const left = cfg.rules.initialReveals - view.revealsDone[me];
      return left > 0 ? t('setupYou', { n: left }) : t(isMulti(view) ? 'setupWaitMulti' : 'setupWait');
    }
    if (view.phase !== 'turn') return '';
    if (view.current !== me || !controller.canAct()) {
      return isMulti(view) && view.current !== me ? t('playerTurn', { name: seatName(view, view.current) }) : t('opponentTurn');
    }
    if (view.step === 'star') return t('starYou');
    if (power) {
      const stageText = { peekRow: 'peekPickRow', peekCol: 'peekPickCol', swapMine: 'swapPickMine', swapTheirs: 'swapPickTheirs' }[power.stage];
      if (stageText) return t(stageText);
      return t('powerDesc_' + power.id);
    }
    const top = view.discard[view.discard.length - 1];
    const bonus = view.bonusTurns > 0 ? ' ' + t('bonusLeft', { n: view.bonusTurns }) : '';
    if (view.step === 'choose' && selection !== 'discard' && view.powerRow) return t('takePowerHint') + bonus;
    if (view.step === 'choose') return (selection === 'discard' ? t('discardSelected', { v: cv(top) }) : t('chooseYou')) + bonus;
    if (view.step === 'drawn') return selection === 'discardDrawn' ? t('revealAfterDiscard') : t('drawnYou', { v: cv(view.drawn) });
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
    if (power && view.step === 'choose') {
      if (power.stage === 'peekRow') return playPower({ line: 'row', n: pos % view.rules.rows });
      if (power.stage === 'peekCol') return playPower({ line: 'col', n: Math.floor(pos / view.rules.rows) });
      if (power.stage === 'swapMine' || power.stage === 'swapTheirs') {
        power = { ...power, stage: 'swapTheirs', pos };
        message = null;
        return render();
      }
      return;
    }
    if (view.step === 'choose' && selection === 'discard') return act({ type: 'takeDiscard', pos });
    if (view.step === 'drawn') {
      if (selection === 'discardDrawn') return act({ type: 'discardDrawn', pos });
      return act({ type: 'swapDrawn', pos });
    }
  }

  // ---------------------------------------------------------------- power cards (Action mode)

  /** Play the selected power card with its parameters. */
  function playPower(params) {
    const p = power;
    power = null;
    act({ type: 'playPower', index: p.index, ...params });
  }

  /** Another player's card tapped while choosing the card to take with "swap". */
  function onTheirSlot(player, pos) {
    if (!power || power.stage !== 'swapTheirs') return;
    playPower({ pos: power.pos, target: { player, pos } });
  }

  const myChoose = (view) => view.phase === 'turn' && view.current === view.you && controller.canAct() && view.step === 'choose';

  /** Power row, power pile (after a star) and this phone's power cards; null outside Action mode. */
  function powersSection(view) {
    if (!view.powerRow) return null;
    const me = view.you;
    const canTake = myChoose(view) && !power && !selection;
    const star = view.phase === 'turn' && view.current === me && controller.canAct() && view.step === 'star';
    const row = view.powerRow.map((id, index) => powerEl(id, {
      onTap: canTake ? () => act({ type: 'takePower', index }) : star ? () => act({ type: 'takeStar', index }) : undefined,
      highlight: canTake || star
    }));
    const pile = powerEl(null, {
      label: t('powerPile', { n: view.powerDeckSize }),
      onTap: star && view.powerDeckSize > 0 ? () => act({ type: 'takeStar', index: -1 }) : undefined,
      highlight: star && view.powerDeckSize > 0
    });
    const mine = view.held[me];
    const canPlay = myChoose(view) && !selection;
    const held = mine.map((id, index) => powerEl(id, {
      onTap: canPlay ? () => { power = power && power.index === index ? null : { index, id, stage: 'menu' }; message = null; render(); } : undefined,
      selected: power && power.index === index,
      highlight: canPlay && !power
    }));
    return h('section.powers',
      // The power pile only matters after a star (a card can be taken from it)
      h('div.power-line', { 'aria-label': t('powersRow') }, row, star && view.powerDeckSize > 0 ? pile : null),
      mine.length ? h('div.power-line', h('span.power-label', t('yourPowers')), held) : null,
      powerPanel(view));
  }

  /** Buttons of the selected power card. */
  function powerPanel(view) {
    if (!power || !myChoose(view)) return null;
    const cancel = h('button', { type: 'button', on: { click: () => { power = null; render(); } } }, t('powerCancel'));
    const drop = h('button', { type: 'button', on: { click: () => { const p = power; power = null; act({ type: 'dropPower', index: p.index }); } } }, t('powerDrop'));
    const stage = (s) => () => { power = { ...power, stage: s }; render(); };
    let buttons;
    if (power.stage !== 'menu') buttons = [cancel];
    else if (power.id === 'peek') buttons = [h('button', { type: 'button', on: { click: stage('peekRow') } }, t('peekRow')),
      h('button', { type: 'button', on: { click: stage('peekCol') } }, t('peekCol')), drop, cancel];
    else if (power.id === 'swap') buttons = [h('button', { type: 'button', on: { click: stage('swapMine') } }, t('powerPlay')), drop, cancel];
    else buttons = [h('button', { type: 'button', on: { click: () => playPower({}) } }, t('powerPlay')), drop, cancel];
    return h('div.power-panel', h('div.power-buttons', buttons),
      power.stage === 'menu' ? h('p.held-line', t('heldNote', { n: view.rules.powers.heldPoints })) : null);
  }

  /** Power cards held by another player (they were taken face up), or null. */
  function heldLine(view, p) {
    if (!view.held || !view.held[p].length) return null;
    return h('p.held-line', t('heldBy', { list: view.held[p].map(powerName).join(', ') }));
  }

  /** True while choosing the card to take with "swap" (the other boards are shown even when a TV watches). */
  const choosingTarget = (view) => !!power && power.stage === 'swapTheirs' && myChoose(view);

  /** Options making another player's board tappable while choosing the card to take with "swap". */
  function swapTargetOpts(view, p) {
    if (!choosingTarget(view)) return {};
    return { onTap: (pos) => onTheirSlot(p, pos), isTappable: (pos) => !view.boards[p][pos].gone, highlightTappable: true };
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
    if (power && view.step === 'choose') return ['peekRow', 'peekCol', 'swapMine', 'swapTheirs'].includes(power.stage);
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
      // More than 2 players: each total is shown above its board
      isMulti(view) ? h('span.tot', coloredName(0), ` ${view.totals[me]}`)
        : h('span.tot', coloredName(0), ` ${view.totals[me]} · `, coloredName(1), ` ${view.totals[opp]}`));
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
    const others = controller.someoneConnected ? controller.someoneConnected() : controller.opponentConnected();
    const off = !controller.connected() || !others;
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
    const selector = side === 'opp' ? '.player.opp' : side === 'me' ? '.player.me' : `.opp-box[data-seat="${side.slice(4)}"]`;
    const anchor = header && header.isConnected ? root.querySelector(selector) : null;
    if (anchor) {
      const r = anchor.getBoundingClientRect();
      bubble.style.left = `${r.left + r.width / 2}px`;
      bubble.style.top = `${r.top + r.height / 2}px`;
    } else {
      bubble.style.left = '50%';
      bubble.style.top = side === 'me' ? '75%' : '25%';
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
        data.map(d => h('div.chip.' + colorClass(cfg, d.v), h('b', cv(d.v)), `${d.left}/${d.total}`))),
      h('p.counter-title', t('tapToClose'))));
  }

  /** One reviewed decision: severity badge, cost, the two moves, the position, the reasons. */
  function reviewCard(it, rv) {
    const sev = it.severity;
    const badge = h('span.rv-badge', { style: `background:${sev ? sev.color : rv.display.okColor}` }, sev ? sev.label : t('reviewOk'));
    const head = h('div.rv-head', badge, h('span.rv-turn', t('reviewTurn', { turn: it.turn })), sev ? h('b.rv-cost', costText(it.cost, rv)) : null);
    // Position at that moment: red = the slot played, green = the AI's choice
    // (a move played like the AI: the slot played in green)
    const marks = (pos) => [it.mineMarks.includes(pos) ? (sev ? 'rv-bad' : 'rv-good') : '', it.bestMarks.includes(pos) ? 'rv-good' : '']
      .filter((x, i, a) => x && a.indexOf(x) === i).join(' ');
    const hand = it.hand.v === null ? null : h('div.rv-hand',
      cardEl(cfg, { v: it.hand.v, up: true, gone: false }),
      h('span.muted', t(it.hand.from === 'drawn' ? 'reviewHandDrawn' : 'reviewHandDiscard')));
    return h('div.rv-card',
      head,
      h('p.rv-move', t('reviewYou', { what: it.chose })),
      sev ? h('p.rv-move.rv-best', t('reviewBest', { what: it.best })) : null,
      h('div.rv-pos', h('div.rv-mini', boardEl(cfg, it.board, { mine: true, marks })), hand),
      it.reasons.map(r => h('p.rv-why', r.text)));
  }

  function reviewSection() {
    if (controller.mode !== 'solo') return null;
    const r = controller.review();
    if (!r) return null;
    if (r.status === 'running') return h('div.review', h('p.muted', t('reviewRunning', { done: r.done, total: r.total })));
    if (r.status === 'error') return h('div.review', h('p.error', t('reviewError', { msg: r.error })));
    const rv = cfg.ai.review;
    const sum = reviewSummary(r.result, rv);
    if (reviewUi.round !== r.round) reviewUi = { round: r.round, open: rv.display.collapsed || !sum.mistakes.length ? null : 'list' };

    // Summary line: turns played like the AI, then the mistakes by severity
    const nTurns = sum.turns.length;
    const parts = [t(sum.sameTurns === 1 || sum.sameTurns === 0 ? 'reviewSame1' : 'reviewSameN', { same: sum.sameTurns, turns: nTurns })];
    for (const c of sum.counts) parts.push(`${c.n} ${c.n === 1 ? c.severity.label.toLowerCase() : c.severity.plural}`);

    // The detail (list of mistakes or one turn) is rebuilt in place, so the panel keeps its scroll
    const detail = h('div.rv-detail');
    const cells = [];
    const toggle = h('button.link', { type: 'button' });
    function fill() {
      const open = reviewUi.open;
      let nodes = [];
      if (open === 'list') {
        const shown = sum.mistakes.slice(0, rv.topMoves);
        nodes = shown.map(it => reviewCard(it, rv));
        if (sum.mistakes.length > shown.length) nodes.push(h('p.muted', t('reviewMore', { n: shown.length })));
      } else if (open !== null) {
        const g = sum.turns.find(x => x.turn === open);
        if (g) nodes = g.items.map(it => reviewCard(it, rv));
      }
      detail.replaceChildren(...nodes);
      cells.forEach(c => c.el.classList.toggle('selected', c.turn === open));
      toggle.textContent = open === null ? t('reviewShow', { n: sum.mistakes.length }) : t('reviewHide');
    }
    const setOpen = (v) => { reviewUi.open = reviewUi.open === v ? null : v; fill(); };
    toggle.addEventListener('click', () => setOpen(reviewUi.open === null ? 'list' : reviewUi.open));

    // Timeline: one cell per turn, coloured by the worst mistake of the turn
    const timeline = h('div.rv-timeline', { role: 'group', 'aria-label': t('reviewTimeline') }, sum.turns.map((g) => {
      const label = g.severity ? t('reviewTurnBad', { turn: g.turn, label: g.severity.label, cost: costText(g.cost, rv) }) : t('reviewTurnOk', { turn: g.turn });
      const el = h('button.rv-cell', {
        type: 'button', title: label, 'aria-label': label,
        style: `background:${g.severity ? g.severity.color : rv.display.okColor}`,
        on: { click: () => setOpen(g.turn) }
      }, String(g.turn));
      cells.push({ turn: g.turn, el });
      return el;
    }));
    fill();

    return h('div.review', h('h3', t('reviewTitle')),
      h('p.rv-summary', parts.join(' · ')),
      timeline,
      sum.recurring.map(x => h('p.rv-recurring', t('reviewRecurring', { text: x }))),
      sum.mistakes.length ? toggle : h('p.muted', t('reviewNone')),
      detail,
      sum.mistakes.length ? h('p.muted.rv-total', t('reviewTotal', { cost: costText(r.result.cost, rv).replace(/^-/, '') })) : null);
  }

  /**
   * Score table of a round with more than 2 players: one row per player, best total first
   * (lowest, or highest when the game's rules say the highest total wins).
   * A doubled round score is marked.
   */
  function multiScoreRows(view, last) {
    const sign = view.rules.goal === 'highest' ? -1 : 1;
    const seats = view.boards.map((_, p) => p).sort((a, b) => sign * (last.totals[a] - last.totals[b]) || a - b);
    return [
      h('tr', h('th', ''), h('th', t('scoreRound')), h('th', t('total'))),
      ...seats.map(p => h('tr' + (p === view.you ? '.me-row' : ''),
        h('td', coloredSeat(view, p)),
        h('td', last.doubled === p ? t('doubledScore', { score: last.scores[p], mark: penaltyWords(view.rules).mark }) : String(last.scores[p])),
        h('td', last.totals[p])))
    ];
  }

  /** End of game verdict: win, loss, draw (2 players) or shared win (more players). */
  function verdictText(view) {
    const me = view.you;
    if (!isMulti(view) || !view.winners) return view.winner === -1 ? t('draw') : view.winner === me ? t('youWin') : t('youLose');
    const w = view.winners;
    if (w.includes(me)) return t(w.length > 1 ? 'youWinShared' : 'youWin');
    const names = w.map(p => seatName(view, p));
    return w.length > 1 ? t('winnersShared', { names: joinNames(names) }) : t('winnerIs', { name: names[0] });
  }

  function roundOverlay(view) {
    const last = view.history[view.history.length - 1];
    if (!last) return null;
    const me = view.you, opp = 1 - me;
    const multi = isMulti(view);
    const sfx = (p) => (p === me ? '_you' : multi ? '_name' : '_opp');
    const rows = multi ? multiScoreRows(view, last) : [
      h('tr', h('th', ''), h('th', controller.names[0]), h('th', controller.names[1])),
      h('tr', h('td', t('scoreRaw')), h('td', last.raw[me]), h('td', last.raw[opp])),
      h('tr', h('td', t('scoreRound')), h('td', last.scores[me]), h('td', last.scores[opp])),
      h('tr', h('td', t('total')), h('td', last.totals[me]), h('td', last.totals[opp]))
    ];
    const notes = [];
    if (last.closer !== null) notes.push(h('p', t('closerNote' + sfx(last.closer), { name: seatName(view, last.closer) })));
    if (last.doubled !== null) notes.push(h('p.warn', t('doubledNote' + sfx(last.doubled), { name: seatName(view, last.doubled), ...penaltyWords(view.rules) })));
    // Action mode: power cards kept until the end of the round (already counted in the cards' points)
    if (last.heldPoints && last.heldPoints.some(x => x > 0)) {
      const list = last.heldPoints.map((n, p) => (n > 0 ? t('heldScoreItem', { name: seatName(view, p), n }) : null)).filter(Boolean).join(', ');
      notes.push(h('p', t('heldScore', { list })));
    }
    const over = view.phase === 'gameOver';
    let title = t('roundOver', { n: last.round });
    let verdict = null;
    if (over) {
      title = t('gameOver');
      verdict = h('p.verdict', verdictText(view));
    }
    const peekBtn = h('button', { type: 'button', on: { click: () => { peek = true; render(); } } }, t('seeBoards'));
    const actions = over
      ? [peekBtn, h('button.primary', { type: 'button', on: { click: nav.playAgain } }, t('playAgain')),
         h('button', { type: 'button', on: { click: nav.home } }, t('home'))]
      : [peekBtn, h('button.primary', { type: 'button', on: { click: () => { peek = false; tryNext(); } } }, t('nextRound'))];
    if (controller.waitingReady && controller.waitingReady()) actions[actions.length - (over ? 2 : 1)] = h('button', { type: 'button', disabled: true }, t(multi ? 'waitingOthers' : 'waitingReady'));
    if (over && controller.mode === 'online') return onlineGameOver(title, verdict, rows, notes, peekBtn);
    const react = reactButton();
    if (react) actions.push(react);
    return h('div.overlay', h('div.panel', h('h2', title), verdict, h('table.scores', rows), notes, reviewSection(), h('div.actions', actions)));
  }

  /** Series score line of an online room (rematches), or null. */
  function seriesLine() {
    const s = controller.series && controller.series();
    if (!s) return null;
    const view = controller.view();
    if (isMulti(view) && s.wins) {
      // More than 2 players: games won by each player, this phone's player first
      const list = [view.you, ...otherSeats(view)].map(p => `${seatName(view, p)} ${s.wins[p]}`).join(' · ');
      return h('p.series', t('seriesMulti', { list }));
    }
    const draws = s.draws ? t('seriesDraws', { n: s.draws, s: s.draws > 1 ? 's' : '' }) : '';
    return h('p.series', t('series', { me: controller.names[0], a: s.me, opp: controller.names[1], b: s.opp }) + draws);
  }

  /**
   * End of an online game: rematch in the same room (both players accept), or leave the room.
   * Shows whether the opponent already asked for a rematch, or left.
   */
  function onlineGameOver(title, verdict, rows, notes, peekBtn) {
    const view = controller.view();
    const multi = isMulti(view);
    const others = multi ? otherSeats(view) : [];
    // 2 players: the opponent's name; more: the names of the players concerned
    const leftNames = others.filter(p => controller.seatLeft(p)).map(p => seatName(view, p));
    const readyNames = others.filter(p => controller.seatReady(p)).map(p => seatName(view, p));
    const opp = multi ? joinNames(leftNames) : controller.names[1];
    const left = controller.opponentLeft();
    let info = null;
    let rematchBtn;
    if (left) {
      info = h('p.warn', t(multi && leftNames.length > 1 ? 'playersLeft' : 'opponentLeft', { name: opp }));
      rematchBtn = null;
    } else if (controller.waitingReady()) {
      rematchBtn = h('button', { type: 'button', disabled: true }, multi ? t('waitingOthers') : t('rematchWaiting', { name: opp }));
    } else {
      if (multi && readyNames.length) info = h('p.rematch-offer', t('rematchOfferedMulti', { names: joinNames(readyNames) }));
      else if (!multi && controller.opponentReady()) info = h('p.rematch-offer', t('rematchOffered', { name: opp }));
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
    const multi = isMulti(view);
    if (view.phase !== 'turn') selection = null;
    if (!myChoose(view)) power = null;
    let lastTurn = null;
    if (view.phase === 'turn' && view.closer !== null) {
      if (!multi) lastTurn = view.closer === me ? t('lastTurnOpp') : t('lastTurnYou');
      else lastTurn = view.closer === me ? t('lastTurnOthers') : t('lastTurnName', { name: seatName(view, view.closer) });
    }
    const ended = view.phase === 'roundOver' || view.phase === 'gameOver';
    const online = controller.mode === 'online';
    // End of round: the score panel waits until the last cards have been turned over
    const showOverlay = ended && !peek && !animator.holding();
    const boardOpts = (p) => ({ animKey: (pos) => slotKey(p, pos), isHidden: (pos) => animator.hidden(slotKey(p, pos)) });
    header = scoreBar(view);
    const prof = profiles() || [null, null];
    // The end-of-round panel keeps its scroll position across re-renders (review progress, etc.)
    const oldPanel = root.querySelector('.overlay .panel');
    const panelScroll = oldPanel ? oldPanel.scrollTop : 0;
    mount(root,
      header,
      // Game mode other than the default one: its name, so nobody forgets the rules changed
      cfg.gameMode && cfg.gameMode.id !== cfg.modes.default ? h('p.mode-line', h('span.mode-tag', cfg.gameMode.label)) : null,
      online && !controller.connected() ? h('p.banner', t('offlineBanner')) : null,
      online && controller.connected() && !controller.opponentConnected() && !controller.opponentLeft() ? offlineBanner(view) : null,
      // Each board shows its owner's avatar, colour and card back
      multi ? othersGrid(view, boardOpts)
        : applyBack(h('section.player.opp' + (choosingTarget(view) ? '.swap-target' : ''), h('h3.name-tag', nameTag(cfg, controller.names[1], prof[1])), heldLine(view, opp),
          boardEl(cfg, view.boards[opp], { ...boardOpts(opp), ...swapTargetOpts(view, opp) })), cfg, prof[1]),
      piles(view),
      powersSection(view),
      ended && peek
        ? h('button.primary.peek', { type: 'button', on: { click: () => { peek = false; render(); } } }, t('seeScores'))
        : h('p.status', instruction(view)),
      lastTurn ? h('p.warn', lastTurn) : null,
      message ? h('p.error', message) : (adviceBox() || h('p.last', describeAction(view.lastAction, view))),
      applyBack(h('section.player.me', boardEl(cfg, view.boards[me], {
        mine: true,
        onTap: ended ? undefined : onMySlot,
        isTappable: (pos) => myTappable(view, pos),
        // Action mode: the card of mine chosen for a swap, else the advised slot (solo)
        markPos: power && power.stage === 'swapTheirs' ? power.pos : advisedPos(),
        highlightTappable: true,
        ...boardOpts(me)
      }), h('div.me-name', h('h3.name-tag', nameTag(cfg, controller.names[0], prof[0])), reactButton('.react-inline'))), cfg, prof[0]),
      counterPanel(view),
      abandonPanel(),
      zoomPanel(view),
      reactPanel(),
      showOverlay ? roundOverlay(view) : null);
    const newPanel = panelScroll ? root.querySelector('.overlay .panel') : null;
    if (newPanel) newPanel.scrollTop = panelScroll;
    animator.play(root);
  }

  /** "The opponent is offline" banner; more than 2 players: who is offline. */
  function offlineBanner(view) {
    if (!isMulti(view)) return h('p.banner', t('oppOfflineBanner'));
    const names = otherSeats(view).filter(p => !controller.seatConnected(p)).map(p => seatName(view, p));
    return h('p.banner', t(names.length > 1 ? 'playersOfflineBanner' : 'playerOfflineBanner', { name: joinNames(names) }));
  }

  /** True when a seat must act now (its turn, or initial reveals not done). */
  function mustAct(view, p) {
    if (view.phase === 'setup') return view.revealsDone[p] < cfg.rules.initialReveals;
    return view.phase === 'turn' && view.current === p;
  }

  /**
   * More than 2 players: the other boards, small, in a grid (turn order after this phone's
   * player). Each box shows the name, the total and the board; a tap enlarges the board.
   */
  function othersGrid(view, boardOpts) {
    const seats = otherSeats(view);
    // Up to 3 boards side by side, otherwise two rows
    const perRow = seats.length <= 3 ? seats.length : Math.ceil(seats.length / 2);
    const grid = h('section.opps' + (choosingTarget(view) ? '.swap-target' : ''));
    grid.style.setProperty('--per-row', perRow);
    grid.style.setProperty('--cols', cfg.rules.columns);
    for (const p of seats) {
      const prof = seatProfile(view, p);
      const away = controller.mode === 'online' && (controller.seatLeft(p) || !controller.seatConnected(p));
      // While choosing the card to take with "swap", a tap picks a card instead of enlarging the board
      const target = swapTargetOpts(view, p);
      const box = h('div.opp-box' + (mustAct(view, p) ? '.active' : '') + (away ? '.away' : ''), {
        'data-seat': p, role: 'button', tabindex: '0', 'aria-label': t('zoomBoard', { name: seatName(view, p) }),
        on: { click: () => { if (target.onTap) return; zoomSeat = p; render(); } }
      },
      h('div.opp-head', h('span.name-tag', nameTag(cfg, seatName(view, p), prof)), h('b.opp-total', String(view.totals[p]))),
      heldLine(view, p),
      boardEl(cfg, view.boards[p], { ...boardOpts(p), ...target }));
      grid.append(applyBack(box, cfg, prof));
    }
    return grid;
  }

  /** More than 2 players: one board enlarged (tap anywhere to close). */
  function zoomPanel(view) {
    if (zoomSeat === null || !isMulti(view) || zoomSeat >= view.boards.length) return null;
    const p = zoomSeat;
    const close = () => { zoomSeat = null; render(); };
    const prof = seatProfile(view, p);
    return h('div.sheet.zoom-sheet', { role: 'dialog', 'aria-modal': 'true', on: { click: close } },
      applyBack(h('div.sheet-panel.player.zoom',
        h('h3.name-tag', nameTag(cfg, seatName(view, p), prof), ` · ${t('total')} ${view.totals[p]}`),
        boardEl(cfg, view.boards[p]),
        h('button', { type: 'button' }, t('close'))), cfg, prof));
  }

  /** Show an error coming from outside an action (e.g. a server answer). */
  function showError(err) { message = errorText(err); render(); }

  return { render, showError };
}
