# Skyjo en ligne

Skyjo classique à deux joueurs : entraînement en solo contre une IA, et partie à distance par code de salon.
Interface en français, code et commentaires en anglais.

## État

- Lot 1 (fait) : moteur de règles partagé (`src/shared/`), bots heuristiques repris d'`engine.js` (`src/ai/heuristic.js`), simulations.
- À venir : IA Monte-Carlo, serveur et client, mode en ligne, aides, guide VPS.

## Utilisation

```
npm install
cp config.example.yml config.yml     # toute la configuration est dans ce fichier
npm test                             # règles + non-régression contre legacy/engine.cjs
node scripts/simulate.js recommandee prudente 20000 [graine]
```

## Organisation

- `src/shared/` : moteur pur (aucune entrée/sortie), utilisé tel quel par le serveur et le navigateur.
  `rules.js` contient l'état de partie, la validation des coups et la vue filtrée par joueur.
- `src/ai/` : stratégies heuristiques et simulations.
- `src/server/config.js` : lecture et validation de `config.yml`.
- `legacy/engine.cjs` : moteur d'origine, conservé comme référence. Le test `test/regression.test.js`
  vérifie qu'à graine égale on obtient exactement les mêmes statistiques.
