# Entraînement de Pito le robot (IA par réseau de neurones)

Pito apprend en jouant contre lui-même. Chaque *cycle* de la boucle :

1. **apprentissage** : PyTorch entraîne le réseau sur les parties récentes (au tout début, sur des parties
   d'échauffement jouées par la stratégie `comptage`) ;
2. **export** : le réseau est écrit au format lu par le JavaScript, puis Node vérifie qu'il donne exactement
   les mêmes résultats que PyTorch ;
3. **parties** : Node joue `selfplay.games` parties de Pito contre lui-même, sur tous les fils du processeur ;
4. **mesure** : Pito joue contre un niveau de l'appli (`evaluation`), le résultat va dans `progress.csv`.

Le réseau a deux sorties : les points de la manche (score de l'adversaire moins le sien) et les chances de gagner
la partie. Pito joue pour l'instant avec les points de la manche (`objective: roundDiff`) : les chances de gagner
la partie sont bien plus difficiles à apprendre avec précision, et les viser seules donnait un jeu très mauvais
lors des essais. La cible d'apprentissage d'une position mélange l'estimation du réseau pour la position suivante
et le résultat réel (méthode TD(lambda), réglage `training.lambda`).

Les parties d'échauffement sont jouées par la stratégie `comptage`, avec 15 % de coups au hasard
(`selfplay.warmup.epsilon`) : le réseau doit aussi apprendre ce que donnent les mauvais coups, puisqu'il compare
tous les coups possibles. Le processeur fait l'essentiel du travail (les parties) ; la carte graphique accélère
l'apprentissage.

## Installation (une fois, sur Windows)

Toutes les commandes se tapent dans un terminal (PowerShell) ouvert dans le dossier du dépôt.

1. **Python** 3.11 ou plus récent (PyTorch l'exige). Vérifier : `python --version`. Sinon, l'installer depuis
   python.org en cochant « Add python.exe to PATH ».
2. **Environnement Python du projet** (un dossier `.venv` qui garde les bibliothèques à part, ignoré par git) :
   ```
   python -m venv .venv
   .venv\Scripts\Activate.ps1
   ```
   Si PowerShell refuse d'exécuter le script : `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`, puis
   relancer la deuxième ligne. Le début de la ligne de commande affiche alors `(.venv)`. Il faut refaire
   l'activation (deuxième ligne) dans chaque nouveau terminal.
3. **PyTorch avec la carte graphique** : sur pytorch.org, page « Get Started », choisir Stable, Windows, Pip,
   Python et la version de CUDA la plus récente proposée (la RTX 5060 Ti demande CUDA 12.8 ou plus récent),
   puis copier et lancer la commande affichée.
4. **Autres bibliothèques** : `pip install -r training/requirements.txt`
5. **Vérification** :
   ```
   python -c "import torch; print(torch.cuda.is_available(), torch.cuda.get_device_name(0))"
   ```
   doit afficher `True NVIDIA GeForce RTX 5060 Ti`. Sinon, mettre à jour le pilote NVIDIA et refaire l'étape 3.
6. Dépendances Node à jour : `npm ci`

## Lancer, arrêter, reprendre

```
python training/python/train.py
```

- `Ctrl+C` arrête la boucle. La même commande reprend là où elle s'était arrêtée (fichier `state.json`).
- Pendant un long entraînement, désactiver la mise en veille dans les paramètres d'alimentation de Windows.
- Tout est rangé dans `training/runs/<run>/` (hors git) : données, modèles de chaque cycle, `progress.csv`.

## Réglages

Valeurs par défaut commentées dans `training/config.default.yml`. Pour en changer, créer `training/config.yml`
avec seulement les valeurs modifiées, par exemple :

```yaml
selfplay:
  workers: 14          # fils de calcul pour les parties (0 = tous sauf un)
training:
  run: pito-essai2     # nouveau nom = nouvel entraînement depuis le début
  cycles: 50           # s'arrêter après 50 cycles (0 = jusqu'à Ctrl+C)
```

Changer la taille du réseau (`network.hidden`) ou les règles impose un nouveau nom de `run`.

## Suivi

`training/runs/<run>/progress.csv`, une ligne par cycle :

| Colonne | Signification |
|---|---|
| `records` | positions utilisées pour apprendre |
| `lossWin`, `lossAux` | erreurs d'apprentissage (chances de gagner, points de la manche), plus bas = mieux |
| `selfplayGames`, `selfplaySeconds`, `msPerDecision` | parties jouées, durée, temps de réflexion par coup |
| `quickWinRate` (`quickCiLow` à `quickCiHigh`) | victoires contre `evaluation.quick.opponent`, intervalle de confiance à 95 % |
| `fullWinRate` (`fullCiLow` à `fullCiHigh`) | idem contre `evaluation.full.opponent` (l'Expert par défaut, plus long) |

## Mettre un modèle dans l'appli

```
python training/python/export.py --run pito --cycle 12 --id pito-v1
```

copie le modèle du cycle 12 dans `models/pito-v1.json` et `.bin`, et vérifie le calcul JavaScript. Le niveau
« Pito le robot » de `config.default.yml` le désigne par `model: pito-v1`.

## Outils séparés

```
node training/selfplay/run.js --out <dossier> --warmup|--random|--model <fichier> [--games N]   # parties seules
node training/selfplay/evaluate.js --model <fichier> [--vs niveau] [--games N]                   # mesure seule
```
