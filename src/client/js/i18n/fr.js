/**
 * French interface strings. Every visible text lives here.
 * {name} placeholders are replaced by t(key, params).
 */
export const fr = {
  appTitle: 'Skyjo',
  loading: 'Chargement…',
  loadError: 'Impossible de charger la configuration du serveur. Vérifie la connexion puis recharge la page.',
  retry: 'Réessayer',

  // Home
  pseudoLabel: 'Ton pseudo',
  pseudoPlaceholder: 'ex. Noah',
  pseudoInvalid: 'Pseudo invalide : {min} à {max} caractères, lettres, chiffres, espace, _ ou -.',
  playSolo: 'Jouer contre l\'IA',
  playOnline: 'Jouer en ligne',
  resumeSolo: 'Reprendre la partie en cours',
  chooseLevel: 'Choisis le niveau',
  back: 'Retour',
  home: 'Accueil',
  installHint: 'Installer l\'appli : sur iPhone, bouton Partager puis « Sur l\'écran d\'accueil » ; sur Android, menu ⋮ puis « Installer l\'appli ».',

  // Online lobby
  createRoom: 'Créer un salon',
  joinRoom: 'Rejoindre',
  codeLabel: 'Code du salon',
  codePlaceholder: 'ex. NC7D',
  codeInvalid: 'Le code fait {n} caractères.',
  shareCode: 'Donne ce code à ton adversaire :',
  waitingOpponent: 'En attente de l\'autre joueur…',
  cancel: 'Annuler',
  resumeOnline: 'Reprendre la partie en ligne ({code})',
  forgetOnline: 'Quitter ce salon',
  connecting: 'Connexion…',
  offlineBanner: 'Connexion perdue, reconnexion en cours…',
  oppOfflineBanner: 'L\'adversaire est déconnecté. La partie reprendra à son retour.',
  waitingReady: 'En attente de l\'adversaire…',
  roundCode: 'Salon {code}',

  // Players
  you: 'Toi',
  opponent: 'Adversaire',
  ai: 'IA',
  aiLevel: 'IA ({level})',

  // Board and piles
  deck: 'Pioche',
  discard: 'Défausse',
  drawn: 'Carte piochée',
  cardsLeft: '{n} cartes',
  round: 'Manche {n}',
  total: 'Total',
  hiddenCard: 'Carte cachée',
  removedSlot: 'Colonne retirée',
  cardValue: 'Carte {v}',

  // Instructions
  setupYou: 'Retourne {n} de tes cartes.',
  setupWait: 'L\'adversaire retourne ses cartes…',
  chooseYou: 'À toi : prends la défausse ou pioche.',
  discardSelected: 'Touche la carte à remplacer par le {v} de la défausse. Retouche la défausse pour annuler.',
  drawnYou: 'Tu as pioché un {v} : touche une de tes cartes pour l\'échanger, ou la défausse pour la jeter.',
  revealAfterDiscard: 'Touche une carte cachée à retourner. Retouche la défausse pour annuler.',
  opponentTurn: 'L\'adversaire joue…',
  lastTurnYou: 'Dernier tour : l\'adversaire a tout retourné.',
  lastTurnOpp: 'Tu as tout retourné : dernier tour de l\'adversaire.',

  // Last action (_you: player, _opp: opponent)
  actReveal_you: 'Tu retournes un {v}.',
  actReveal_opp: 'L\'adversaire retourne un {v}.',
  actTakeDiscard_you: 'Tu prends le {card} de la défausse et jettes un {replaced}.',
  actTakeDiscard_opp: 'L\'adversaire prend le {card} de la défausse et jette un {replaced}.',
  actDraw_you: 'Tu pioches un {card}.',
  actDraw_opp: 'L\'adversaire pioche un {card}.',
  actSwapDrawn_you: 'Tu gardes le {card} et jettes un {replaced}.',
  actSwapDrawn_opp: 'L\'adversaire garde le {card} et jette un {replaced}.',
  actDiscardDrawn_you: 'Tu jettes le {card} et retournes un {v}.',
  actDiscardDrawn_opp: 'L\'adversaire jette le {card} et retourne un {v}.',
  actDiscardOnly_you: 'Tu jettes le {card}.',
  actDiscardOnly_opp: 'L\'adversaire jette le {card}.',
  actStalled: 'Plus de carte à piocher : la manche s\'arrête.',
  whoYou: 'Toi',
  whoOpp: 'L\'adversaire',

  // Round / game end
  roundOver: 'Fin de la manche {n}',
  scoreRaw: 'Cartes',
  scoreRound: 'Manche',
  doubledNote_you: 'Tu as fermé sans avoir le plus petit score : tes points sont doublés.',
  doubledNote_opp: 'L\'adversaire a fermé sans avoir le plus petit score : ses points sont doublés.',
  closerNote_you: 'Tu as fermé la manche.',
  closerNote_opp: 'L\'adversaire a fermé la manche.',
  nextRound: 'Manche suivante',
  seeBoards: 'Voir les cartes',
  seeScores: 'Voir les scores',
  gameOver: 'Partie terminée',
  youWin: 'Tu gagnes !',
  youLose: 'Tu perds.',
  draw: 'Match nul.',
  playAgain: 'Rejouer',

  // Training aids
  adviceBtn: 'Conseil',
  counterBtn: 'Cartes',
  thinking: 'L\'IA réfléchit…',
  adviceIntro: 'L\'IA jouerait : {what}.',
  adviceMargin: 'Avantage estimé sur le 2e meilleur choix : {d} point(s) sur la manche.',
  adviceOnly: 'C\'est le seul choix sensé ici.',
  adviceClose: 'D\'autres coups se valent presque ici.',
  advTakeDiscard: 'prendre le {card} de la défausse et le poser sur {slot}',
  advDraw: 'piocher',
  advSwapDrawn: 'garder le {card} à la place de {slot}',
  advDiscardDrawn: 'jeter le {card} et retourner {slot}',
  advDiscardOnly: 'jeter le {card}',
  slotVisible: 'ton {v} (colonne {col})',
  slotHidden: 'une carte cachée de la colonne {col}',
  counterTitle: 'Cartes pas encore vues (sur le total)',
  tapToClose: 'Touche pour fermer',
  reviewTitle: 'Tes coups les plus coûteux',
  reviewRunning: 'Analyse de la manche… {done}/{total}',
  reviewNone: 'Aucun coup coûteux repéré : l\'IA aurait joué comme toi.',
  reviewError: 'Analyse impossible : {msg}',
  reviewLine: 'Tour {turn} : tu as choisi de {chose} ; l\'IA aurait choisi de {best}. Coût estimé : {cost} point(s).',
  reviewTotal: 'Coût total estimé sur la manche : {cost} point(s) en {moves} décisions.',

  // Statistics
  statsBtn: 'Statistiques',
  statsTitle: 'Statistiques de {pseudo}',
  statsSolo: 'Contre l\'IA',
  statsOnline: 'En ligne',
  statsEmpty: 'Aucune partie enregistrée.',
  statsVs: 'contre {name}',
  stGames: 'Parties',
  stWins: 'Victoires',
  stAvgRound: 'Score moyen par manche',
  stAvgOpp: 'Score moyen adverse',
  stClose: 'Manches fermées',
  stDoubled: 'Manches doublées',
  stColumns: 'Colonnes par manche',
  stMoveCost: 'Coût moyen par décision',
  statsError: 'Statistiques indisponibles (serveur injoignable).',

  // Errors (RuleError codes)
  err_notYourTurn: 'Ce n\'est pas ton tour.',
  err_wrongStep: 'Action impossible maintenant.',
  err_wrongPhase: 'Action impossible maintenant.',
  err_alreadyUp: 'Cette carte est déjà visible.',
  err_slotGone: 'Cette colonne a été retirée.',
  err_revealsDone: 'Tu as déjà retourné tes cartes.',
  err_badPos: 'Case invalide.',
  err_offline: 'Pas de connexion au serveur.',
  err_roomNotFound: 'Salon introuvable (code faux ou salon expiré).',
  err_roomFull: 'Ce salon est complet.',
  err_badToken: 'Ta place dans ce salon n\'existe plus.',
  err_badPseudo: 'Pseudo invalide.',
  err_tooManyRooms: 'Trop de salons ouverts, réessaie plus tard.',
  err_noCodeAvailable: 'Aucun code libre, réessaie.',
  err_waitingOpponent: 'L\'autre joueur n\'est pas encore arrivé.',
  err_notRoundOver: 'La manche n\'est pas finie.',
  err_alreadyInRoom: 'Tu es déjà dans un salon.',
  err_notInRoom: 'Tu n\'es dans aucun salon.',
  err_badMessage: 'Message invalide.',
  err_serverError: 'Erreur du serveur.',
  err_generic: 'Erreur : {msg}',
  aiError: 'L\'IA a rencontré une erreur : {msg}'
};

/** Translate a key with {param} substitution; unknown keys are returned as-is. */
export function t(key, params = {}) {
  const s = fr[key];
  if (s === undefined) return key;
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
}
