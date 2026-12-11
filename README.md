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
node scripts/bench.js [niveau ...] [--games N] [--mode id]     # force des niveaux d'IA (dans un mode de jeu)
node scripts/update.js [--restart]                             # mise à jour sur le VPS (docs/INSTALL.md)
```

## Organisation

- `src/shared/` : moteur de règles pur (aucune entrée/sortie), utilisé tel quel par le serveur et le navigateur.
- `src/ai/` : stratégies heuristiques (reprises d'`engine.js`), IA Monte-Carlo, niveaux, simulations.
- `src/server/` : Express (pages, `/api/config`, `/api/stats`, `/api/achievements`, `/api/profile`, `/health`), WebSocket des salons (`/ws`),
  statistiques, succès et personnalisations dans des fichiers JSON (`data/`).
- `src/client/` : HTML, CSS et JavaScript sans framework ni compilation ; l'IA tourne dans un Web Worker.
- `legacy/engine.cjs` : moteur d'origine, conservé comme référence de non-régression.

## Niveaux d'IA

`ai.levels` dans `config.default.yml` (à surcharger dans `config.yml`, niveau repéré par son `id`). `menu: true` affiche le niveau dans le menu solo.
Mesure du 10/12/2026 (`scripts/bench.js`, 200 parties par niveau contre la stratégie recommandée, places alternées, graine 2026) :

| Niveau | Victoires | Intervalle de confiance à 95 % |
|---|---|---|
| Facile (profil « prudente ») | 10,5 % | 6,3 % à 14,7 % |
| Moyen (stratégie recommandée) | 48,0 % | 41,1 % à 54,9 % |
| Difficile (Monte-Carlo, 100 mondes) | 89,0 % | 84,7 % à 93,3 % |
| Expert (Monte-Carlo, 400 mondes) | 96,5 % | 94,0 % à 99,0 % |

Dans les autres modes (11/12/2026, `--mode`, contre la même stratégie recommandée, qui joue elle aussi le mode) :
Difficile gagne 91 % des parties en Jokers et 100 % en Inversé (100 parties chacun). En Inversé, l'IA heuristique
(Facile, Moyen) joue en « miroir » (`src/ai/adapt.js`) : c'est une approximation, plus faible qu'en Classique.

Cette mesure utilise le nombre maximal de mondes, sans limite de temps. Sur un téléphone lent, la limite
`thinkMs` peut arrêter l'IA avant ce nombre : elle est alors un peu moins forte.
Le conseil et la revue de fin de manche utilisent le niveau `expert` (réglable dans `ai.advice` et `ai.review`).
