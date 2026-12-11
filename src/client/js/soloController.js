/**
 * Solo game controller: the whole game runs in the browser with the shared engine.
 * The human is player 0, the AI is player 1 (AI computed in a Web Worker).
 * The game is saved in localStorage after every change, so it survives a reload.
 *
 * Controller interface (shared with the online controller):
 *   view() -> player view, act(action), nextRound(), canAct(), names, destroy()
 */
import { createGame, applyAction, getView, startNextRound } from '/shared/rules.js';
import { makeRng, randomSeed } from '/shared/rng.js';
import { store } from './store.js';
import { t } from './i18n/fr.js';
import { reviewDecisions, adviceFromChoice } from './aids.js';
import { roundsFor } from './statsShape.js';
import { sendStats } from './api.js';
import { announceAchievements } from './achievements.js';
import { myProfile } from './profile.js';

const HUMAN = 0;
const AI = 1;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** Saved form of a game: everything except the frozen rules and the RNG function. */
function serialize(game) {
  const { rules, rng, ...rest } = game;
  return rest;
}

/**
 * @param {object} cfg - public configuration.
 * @param {object} opts - { levelId, gameMode, saved, ai, analyzer, onChange(), onError(err) }
 *   gameMode: the game mode (an item of cfg.modes.list); ai: worker client for the opponent;
 *   analyzer: second worker for advice and reviews
 */
export function createSoloController(cfg, opts) {
  const level = cfg.ai.levels.find(l => l.id === opts.levelId);
  if (!level) throw new Error('Unknown level ' + opts.levelId);
  const gameMode = opts.gameMode;
  if (!gameMode) throw new Error('Game mode required');
  let game;
  // Human decisions of the current round, re-evaluated by the end-of-round review
  let decisions = [];
  let turnNo = 0;
  // Review costs of the finished rounds of this game (for the statistics)
  let reviewTotals = { cost: 0, moves: 0 };
  if (opts.saved) {
    game = { ...opts.saved.game, rules: gameMode.rules, rng: makeRng(randomSeed()) };
    decisions = opts.saved.decisions || [];
    turnNo = opts.saved.turnNo || 0;
    reviewTotals = opts.saved.reviewTotals || reviewTotals;
  } else {
    game = createGame(gameMode.rules, makeRng(randomSeed()));
  }
  let aiBusy = false;
  let destroyed = false;
  let review = null;  // { round, status: 'running'|'done'|'error', done, total, result, error }
  let advice = null;  // { status: 'running'|'done'|'error', text, margin, action, key }
  let statsSent = false;

  function changed() {
    if (destroyed) return;
    store.setSoloGame(game.phase === 'gameOver' ? null
      : { levelId: level.id, gameMode: gameMode.id, game: serialize(game), decisions, turnNo, reviewTotals });
    opts.onChange();
  }

  /** Key of the current decision point, to drop stale advice. */
  const decisionKey = () => `${game.round}:${game.turnsPlayed}:${game.step}`;

  /** Review the round that just ended, then send the stats if the game is over. */
  async function reviewRound() {
    const round = game.round;
    const list = decisions;
    const outcome = game.history[game.history.length - 1]; // the round that just ended
    decisions = [];
    turnNo = 0;
    review = { round, status: 'running', done: 0, total: list.length, result: null, error: null };
    opts.onChange();
    try {
      const result = await reviewDecisions(opts.analyzer, cfg, list, (done, total) => {
        if (review && review.round === round) { review.done = done; review.total = total; opts.onChange(); }
      }, outcome);
      if (destroyed) return;
      reviewTotals = { cost: reviewTotals.cost + result.cost, moves: reviewTotals.moves + result.moves };
      if (review && review.round === round) review = { ...review, status: 'done', result };
    } catch (err) {
      if (review && review.round === round) review = { ...review, status: 'error', error: err.message };
    }
    if (game.phase === 'gameOver') postStats();
    changed();
  }

  function postStats() {
    if (statsSent) return;
    statsSent = true;
    if (!gameMode.stats) return; // this game mode is not counted in the statistics
    const pseudo = store.getPseudo();
    const sent = sendStats({
      pseudo,
      gameMode: gameMode.id,
      mode: 'solo',
      level: level.id,
      result: game.winner === -1 ? 'draw' : game.winner === HUMAN ? 'win' : 'loss',
      totals: [game.totals[HUMAN], game.totals[AI]],
      rounds: roundsFor(game.history, HUMAN),
      review: reviewTotals
    });
    sent.then((ok) => { if (ok) announceAchievements(cfg, pseudo, cfg.achievements.toastDelayMs); });
  }

  function afterChange(prevPhase) {
    const ended = (game.phase === 'roundOver' || game.phase === 'gameOver') && prevPhase === 'turn';
    if (ended) reviewRound();
  }

  /** Let the AI play as long as it is its move. */
  async function aiLoop() {
    if (aiBusy || destroyed) return;
    aiBusy = true;
    opts.onChange();
    try {
      for (;;) {
        if (destroyed) return;
        if (game.phase === 'setup' && game.revealsDone[AI] < game.rules.initialReveals) {
          const reveals = await opts.ai.reveals(level.id, getView(game, AI));
          if (destroyed) return;
          for (const pos of reveals) applyAction(game, AI, { type: 'reveal', pos });
          changed();
        } else if (game.phase === 'turn' && game.current === AI) {
          const view = getView(game, AI);
          const [action] = await Promise.all([opts.ai.decide(level.id, view), sleep(cfg.ui.aiStepDelayMs)]);
          if (controller.animationWait) await controller.animationWait(); // set by the game view
          if (destroyed) return;
          const prev = game.phase;
          applyAction(game, AI, action);
          changed();
          afterChange(prev);
        } else {
          break;
        }
      }
    } catch (err) {
      opts.onError(new Error(t('aiError', { msg: err.message })));
    } finally {
      aiBusy = false;
      if (!destroyed) opts.onChange();
    }
  }

  const controller = {
    mode: 'solo',
    names: [t('you'), t('aiLevel', { level: level.label })],
    levelId: level.id,
    gameMode,
    /** Customization [mine, AI's], or null when customization is off. */
    profiles: () => (cfg.profile.enabled ? [myProfile(cfg), cfg.profile.ai] : null),
    view: () => getView(game, HUMAN),
    /** True when the human may act now. */
    canAct() {
      if (aiBusy) return false;
      if (game.phase === 'setup') return game.revealsDone[HUMAN] < game.rules.initialReveals;
      return game.phase === 'turn' && game.current === HUMAN;
    },
    thinking: () => aiBusy,
    animationWait: null, // () => Promise, resolved when the screen's animations are over
    /** Human action; throws RuleError when illegal (game unchanged). */
    act(action) {
      if (aiBusy && game.phase !== 'setup') throw Object.assign(new Error('notYourTurn'), { code: 'notYourTurn' });
      const prev = game.phase;
      const record = game.phase === 'turn' ? { round: game.round, turn: game.step === 'choose' ? ++turnNo : turnNo, view: getView(game, HUMAN), action } : null;
      applyAction(game, HUMAN, action);
      if (record) decisions.push(record);
      advice = null;
      changed();
      afterChange(prev);
      aiLoop();
    },
    nextRound() {
      startNextRound(game);
      review = null;
      changed();
      aiLoop();
    },
    /** Game result for the human: 'win' | 'loss' | 'draw' | null. */
    result() {
      if (game.phase !== 'gameOver') return null;
      return game.winner === -1 ? 'draw' : game.winner === HUMAN ? 'win' : 'loss';
    },
    /** "What would the AI play here?" */
    async askAdvice() {
      if (!controller.canAct() || game.phase !== 'turn') return;
      const key = decisionKey();
      const view = getView(game, HUMAN);
      advice = { status: 'running', key };
      opts.onChange();
      try {
        const res = await opts.analyzer.choose(cfg.ai.advice.level, view);
        if (advice && advice.key === key) advice = { status: 'done', key, ...adviceFromChoice(view, res) };
      } catch (err) {
        if (advice && advice.key === key) advice = { status: 'error', key, error: err.message };
      }
      opts.onChange();
    },
    advice: () => (advice && advice.key === decisionKey() ? advice : null),
    review: () => review,
    /** Give up the current game: the save is deleted and nothing is sent to the stats. */
    abandon() {
      destroyed = true; // stops the AI loop and the pending review, and any later save
      store.setSoloGame(null);
    },
    destroy() {
      if (game.phase === 'gameOver') postStats(); // left before the last review finished
      destroyed = true;
    },
    start() { changed(); aiLoop(); }
  };
  return controller;
}
