/**
 * French strings of the big screen page (TV mode). Kept apart from fr.js: the TV talks about
 * the players by their names, never "you" / "the opponent".
 * {name} placeholders are replaced by tt(key, params).
 */
export const tvFr = {
  title: 'Skyjo sur grand écran',
  intro: 'Cet écran affiche la table. Chacun joue depuis son téléphone.',
  howMany: 'Combien de joueurs ?',
  whichMode: 'Quel mode de jeu ?',
  create: 'Créer le salon',
  orWatch: 'Ou regarder un salon déjà créé sur un téléphone :',
  codePlaceholder: 'Code',
  watch: 'Regarder',
  codeInvalid: 'Le code fait {n} caractères.',
  connecting: 'Connexion au serveur…',
  offline: 'Connexion perdue, reconnexion en cours…',
  closed: 'Tous les joueurs ont quitté le salon.',

  // Waiting room
  joinTitle: 'Rejoignez la partie',
  joinSteps: 'Sur chaque téléphone : ouvre {host}, choisis « Jouer en ligne », puis « Rejoindre » avec ce code.',
  freeSeat: 'Place libre',
  startsWhenFull: 'La partie commence quand les {n} joueurs sont là.',

  // Toolbar
  room: 'Salon {code}',
  round: 'Manche {n}',
  fullscreen: 'Plein écran',
  quit: 'Quitter',
  soundOn: 'Couper le son',
  soundOff: 'Activer le son',

  // Status line
  setup: 'Chacun retourne {n} cartes sur son téléphone.',
  turnChoose: 'À {name} de jouer : défausse ou pioche.',
  turnDrawn: '{name} a pioché un {v}.',
  lastTurn: 'Dernier tour : {name} a tout retourné.',
  deck: 'Pioche',
  discard: 'Défausse',
  drawnBy: 'Pioché par {name}',
  cardsLeft: '{n} cartes',

  // Last action
  actReveal: '{name} retourne un {v}.',
  actTakeDiscard: '{name} prend le {card} de la défausse et jette un {replaced}.',
  actDraw: '{name} pioche un {card}.',
  actSwapDrawn: '{name} garde le {card} et jette un {replaced}.',
  actDiscardDrawn: '{name} jette le {card} et retourne un {v}.',
  actDiscardOnly: '{name} jette le {card}.',
  actStalled: 'Plus de carte à piocher : la manche s\'arrête.',
  powersRow: 'Pouvoirs',
  powerPile: 'Pioche pouvoir : {n}',
  heldBy: 'Pouvoirs : {list}',
  starTurn: 'Étoile ! {name} prend une carte pouvoir.',
  bonusLeft: 'Double tour de {name} : encore {n} tour(s).',
  actTakePower: '{name} prend la carte {power}.',
  actTakeStar: 'Étoile : {name} prend la carte {power}.',
  actDropPower: '{name} défausse {power} sans effet.',
  actPeek: 'Coup d\'œil : {name} regarde {line} de sa grille.',
  actSwap: 'Échange : {name} échange une carte avec {target}.',
  actDouble: 'Double tour : {name} rejoue deux fois.',

  // Player badges
  points: '{n} pts',
  playing: 'joue',
  closer: 'a fermé',
  offlineBadge: 'hors ligne',
  leftBadge: 'a quitté',
  readyBadge: 'prêt',

  // Round / game end
  roundOver: 'Fin de la manche {n}',
  gameOver: 'Partie terminée',
  scoreRaw: 'Cartes',
  scoreRound: 'Manche',
  total: 'Total',
  closerNote: '{name} a fermé la manche.',
  doubledNote: '{name} a fermé sans avoir le {best} score : ses points sont {effect}.',
  winner: '{name} gagne !',
  winners: 'Victoire partagée : {names}.',
  draw: 'Match nul.',
  series: 'Série',
  seriesDraws: 'Nuls : {n}',
  waitingNext: 'Manche suivante quand tout le monde est prêt. En attente : {names}.',
  waitingRematch: 'Revanche si tout le monde la demande. Prêts : {names}.',
  noRematchYet: 'Revanche si tout le monde la demande sur son téléphone.',
  playerLeft: '{name} a quitté le salon.',
  and: ' et ',

  // Errors (server codes)
  err_roomNotFound: 'Salon introuvable (code faux ou salon expiré).',
  err_tooManyRooms: 'Trop de salons ouverts, réessaie plus tard.',
  err_noCodeAvailable: 'Aucun code libre, réessaie.',
  err_badPlayers: 'Nombre de joueurs invalide.',
  err_tooManyScreens: 'Trop d\'écrans regardent déjà ce salon.',
  err_tvOff: 'Le mode TV est désactivé sur ce serveur.',
  err_generic: 'Erreur : {msg}'
};

/** Translate a key with {param} substitution; unknown keys are returned as-is. */
export function tt(key, params = {}) {
  const s = tvFr[key];
  if (s === undefined) return key;
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
}

/** "A", "A et B", "A, B et C". */
export function listNames(names) {
  if (names.length <= 1) return names.join('');
  return names.slice(0, -1).join(', ') + tvFr.and + names[names.length - 1];
}
