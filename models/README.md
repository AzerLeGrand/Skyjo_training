# Modèles de l'IA par réseau de neurones

Chaque modèle tient en deux fichiers, `<id>.json` (description) et `<id>.bin` (poids). Un niveau de type
`neural` de `config.yml` le désigne par son id (`model: pito-v1`). Le serveur envoie ce dossier sous `/models`.

- `<id>.json` : `format: "skyjo-net"`, `version`, `encoder` (description des entrées, écrite par
  `src/ai/neural/encode.js` : un modèle ne sert que pour les règles et la version d'encodage avec lesquelles
  il a été entraîné), `layers` (tailles des couches), `heads` (`win`, `roundDiff`), `roundDiffScale`, puis des
  informations libres (date, réglages d'entraînement).
- `<id>.bin` : nombres à virgule sur 32 bits (Float32, petit-boutiste), couche après couche : la matrice W
  (entrées x sorties, ligne i = poids partant de l'entrée i) puis le biais b.

Le calcul est fait en JavaScript pur (`src/ai/neural/net.js`), dans le navigateur pour le solo.
