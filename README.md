# Skyjo en ligne

Skyjo classique, pensé pour le téléphone :
- **solo** contre l'IA, entièrement dans le navigateur, avec les aides à l'entraînement
  (conseil, revue de fin de manche, compteur de cartes, statistiques) ;
- **en ligne** de 2 à 8 joueurs (règle officielle, maximum réglable par `online.maxPlayers`), avec un code
  de salon court, sans compte. Le créateur choisit le nombre de joueurs, la partie démarre quand le salon est plein. Le serveur garde la partie,
  vérifie chaque coup et n'envoie jamais une carte cachée à l'adversaire ;
  bouton « Réagir » pour envoyer un emoji ou une phrase courte prédéfinis (`online.reactions`) ;
  revanche en un clic dans le même salon, avec le score de la série (`online.showSeries`) ;
- **personnalisation** : avatar (emoji ou initiale), couleur et dos des cartes, mémorisés par pseudo
  sur le serveur et visibles par l'adversaire (`profile`).
- **succès** à débloquer par pseudo (solo et en ligne), définis dans la section `achievements` de la config.
- **mode TV** : sur la télé ou un ordinateur branché dessus, ouvrir `/tv` (réglable par `tv.path`). L'écran crée
  un salon et affiche son code en grand ; chacun le rejoint depuis son téléphone. La TV montre toute la table
  (plateaux, pioche, défausse, scores, réactions, animations) sans jamais une carte cachée et ne compte pas comme
  joueur ; elle peut aussi regarder un salon créé sur un téléphone. Pendant qu'un écran regarde, chaque téléphone
  n'affiche que son propre plateau (`tv.phoneHidesOpponents`). Réglages dans la section `tv` de la config.
- **modes de jeu**, choisis à la création d'une partie solo, d'un salon ou depuis la TV (section `modes` de la config) :
  Classique, Partie rapide (fin à 50 points), Mini grille (3 colonnes), Jokers (7 jokers à 0 point qui complètent
  une colonne), Inversé (le plus haut total gagne, fin à 1000 points, score du fermeur divisé par 2 s'il n'a pas le
  plus haut score), Action (en ligne seulement : cartes pouvoir, 5 Étoiles, lignes de 4 retirées, voir plus bas).
  Seules les parties en Classique comptent dans les statistiques et les succès (`stats`).

### Mode Action

Inspiré de Skyjo Action. Ce qui est repris de la règle publiée (source : regles2jeux.fr) : 4 cartes pouvoir visibles,
prendre une carte pouvoir ou en jouer une occupe le tour, une carte pouvoir gardée vaut 10 points en fin de manche,
révéler une Étoile (joker à 0 point) donne une carte pouvoir, les lignes de 4 cartes identiques sont retirées.
La liste officielle des effets n'est pas reprise : les effets sont ceux de l'appli (`rules.powers`) :
- **Coup d'œil** : regarder en secret une ligne ou une colonne de sa grille ;
- **Échange** : échanger une de ses cartes avec une carte d'un autre joueur, chaque carte garde sa face ;
- **Double tour** : jouer deux tours normaux juste après.

On peut aussi défausser une carte pouvoir sans effet (c'est son tour). L'IA ne connaît pas les pouvoirs : le mode
n'est pas proposé en solo.

Interface en français, code et commentaires en anglais. Valeurs par défaut dans `config.default.yml` (versionné) ; réglages perso, facultatifs, dans `config.yml` (seulement les valeurs qui changent).

## Démarrage local

```
npm ci
npm start                 # http://127.0.0.1:3000
npm test                  # règles, IA, non-régression contre legacy/engine.cjs
```

Outils :

```
node scripts/simulate.js recommandee prudente 20000 [graine]   # duel de stratégies heuristiques
node scripts/bench.js [niveau ...] [--games N] [--mode id] [--vs niveau]   # force des niveaux d'IA (dans un mode de jeu, ou en tête-à-tête)
node scripts/update.js [--restart]                             # mise à jour sur le VPS (docs/INSTALL.md)
node training/selfplay/run.js --out <dossier> --warmup|--random|--model <fichier> [--games N]   # parties d'entraînement de l'IA neuronale
```

## Organisation

- `src/shared/` : moteur de règles pur (aucune entrée/sortie), utilisé tel quel par le serveur et le navigateur.
- `src/ai/` : stratégies heuristiques (reprises d'`engine.js`), IA Monte-Carlo, niveaux, simulations.
- `src/ai/neural/` : IA par réseau de neurones (« Pito le robot ») ; `models/` : ses modèles entraînés ;
  `training/` : son entraînement (parties jouées par Node, apprentissage en Python).
- `src/server/` : Express (pages, `/api/config`, `/api/stats`, `/api/achievements`, `/api/profile`, `/health`), WebSocket des salons (`/ws`),
  statistiques, succès et personnalisations dans des fichiers JSON (`data/`).
- `src/client/` : HTML, CSS et JavaScript sans framework ni compilation ; l'IA tourne dans un Web Worker.
- `legacy/engine.cjs` : moteur d'origine, conservé comme référence de non-régression.

## Niveaux d'IA

`ai.levels` dans `config.default.yml` (à surcharger dans `config.yml`, niveau repéré par son `id`). `menu: true` affiche le niveau dans le menu solo.

| Niveau | Comment il joue |
|---|---|
| Facile | stratégie heuristique « recommandée » (l'ancien Moyen) |
| Moyen | Monte-Carlo, 100 mondes au plus (l'ancien Difficile) |
| Difficile | Monte-Carlo, 600 mondes au plus, simulations avec comptage des cartes |
| Expert | Monte-Carlo, 1 000 mondes au plus, idem |
| Champion du monde | Monte-Carlo, 4 000 mondes au plus, jusqu'à 4 s de réflexion (caché : `menu: false`) |

Ce qui rend les trois derniers plus forts :
- la stratégie jouée dans les simulations (`strategies.comptage`) compte les cartes (une carte inconnue vaut la moyenne
  des cartes pas encore vues) et ferme la manche plus tôt ; ses réglages ont été trouvés par recherche automatique
  et elle gagne 64 % de ses parties contre la stratégie recommandée ;
- beaucoup plus de mondes simulés ; la réflexion est adaptative (`pruneZ`, `pruneTolerance`) : un coup nettement
  moins bon est abandonné en cours de route, l'IA s'arrête vite sur un coup évident et réfléchit plus quand elle doute ;
- l'IA garde le coup de sa stratégie de simulation sauf si un autre est nettement meilleur (`switchZ`) : laissée
  libre, la recherche favorise les coups qui conviennent aux habitudes de cette stratégie (mesuré : 17,5 % de victoires
  seulement contre l'ancien Difficile avec `switchZ: 0`).

Mesure du 11/12/2026, en tête-à-tête contre l'ancien Expert (niveau caché `ancien-expert`, 400 mondes) :
`node scripts/bench.js <niveau> --vs ancien-expert --games 160`. Les parties vont par deux avec la même donne et les
places inversées, ce qui retire une bonne part de la chance de la comparaison.

| Niveau | Victoires contre l'ancien Expert | Intervalle de confiance à 95 % |
|---|---|---|
| Difficile | 65,0 % | 57,6 % à 72,4 % |
| Expert | 75,6 % | 69,0 % à 82,3 % |
| Champion du monde (caché pour l'instant) | 61,3 % | 53,7 % à 68,8 % |

Au-delà d'environ 1 000 mondes, l'IA ne progresse plus : plus les estimations sont précises, plus elle quitte sa
stratégie pour des coups qui ne conviennent qu'aux habitudes des simulations. Le Champion reste donc caché tant qu'il
ne bat pas l'Expert.

Mesure du 10/12/2026 contre la stratégie recommandée (200 parties) : l'ancien Difficile gagnait 89,0 %, l'ancien Expert 96,5 %.
En Inversé, l'IA heuristique joue en « miroir » (`src/ai/adapt.js`) : c'est une approximation, plus faible qu'en Classique.

Ces mesures utilisent le nombre maximal de mondes, sans limite de temps. Sur un téléphone lent, la limite
`thinkMs` peut arrêter l'IA avant ce nombre : elle est alors un peu moins forte.
Le conseil et la revue de fin de manche utilisent le niveau `expert` (réglable dans `ai.advice` et `ai.review`).

### IA par réseau de neurones : Pito le robot (en entraînement)

Le niveau `pito` (type `neural`) joue avec un réseau de neurones entraîné en jouant contre lui-même (méthode inspirée
de TD-Gammon). Pour chaque coup possible, l'IA estime les points de la manche une fois son tour fini : quand le
coup dépend du hasard (carte piochée, carte cachée retournée), elle fait la moyenne sur toutes les valeurs
possibles, pondérées par le nombre de cartes de chaque valeur pas encore vues ; le réseau évalue la position
atteinte, et une fin de manche est comptée exactement. Elle ne lit que ce que son joueur voit. Réglages :
`ai.neural` (objectif `roundDiff` par défaut ; `win` et `mixed` font aussi intervenir les chances de gagner la
partie, moins bien apprises pour l'instant).

Le modèle est chargé par le navigateur depuis `models/` (environ 1 Mo). Pito n'est proposé que dans les modes dont
les règles correspondent à son modèle (Classique et Partie rapide pour `pito-v0`). Il reste caché (`menu: false`)
tant qu'il ne bat pas l'Expert. `pito-v0` est un modèle provisoire entraîné 30 minutes dans un conteneur, sans
carte graphique ; l'entraînement complet se fait avec `training/` (voir `training/README.md`).
