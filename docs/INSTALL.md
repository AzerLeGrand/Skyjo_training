# Installation sur un VPS (Debian 13, IONOS)

Ce guide installe l'appli Skyjo sur un VPS vide, accessible en HTTPS sur `https://skyjo.azerlegrand.fr`.
Chaque commande est donnée seule, à taper dans l'ordre. Chaque bloc de code est une commande ou un petit groupe de commandes à copier-coller.

Point de départ : le VPS existe, tu peux t'y connecter en SSH avec l'utilisateur `root`, et l'enregistrement DNS `skyjo.azerlegrand.fr` (type A) pointe vers l'adresse IP du VPS.

Vocabulaire, défini une fois :

- **VPS** : serveur virtuel loué, sur lequel tu as les droits d'administration (`root`).
- **SSH** : connexion à distance en ligne de commande vers le VPS.
- **Reverse proxy** : un programme (ici nginx) qui reçoit les visites sur les ports 80 et 443 et les transmet à l'appli, qui écoute sur un port local non exposé.
- **WebSocket** : connexion qui reste ouverte entre le navigateur et le serveur, utilisée ici pour le mode en ligne. Le reverse proxy doit être configuré pour la laisser passer.
- **HTTPS / certificat** : chiffrement de la connexion. Le certificat est délivré gratuitement par Let's Encrypt et renouvelé automatiquement par certbot.
- **pm2** : gestionnaire de processus Node.js. Il lance l'appli, la relance si elle plante et la redémarre au démarrage du VPS.
- **Pare-feu** : filtre qui n'autorise que certains ports entrants. Il y en a deux ici : celui du panneau IONOS (en dehors du VPS) et `ufw` (sur le VPS).

Schéma final :

```
navigateur --HTTPS (443)--> nginx --HTTP, local (127.0.0.1:3000)--> appli Node.js (gérée par pm2)
```

Toutes les commandes sont à taper sur le VPS, sauf indication contraire.

---

## Étape 1 : se connecter et mettre le système à jour

Sur ton PC, ouvre un terminal et connecte-toi :

```
ssh root@skyjo.azerlegrand.fr
```

Mets à jour la liste des paquets, puis installe les mises à jour :

```
apt update
```

```
apt full-upgrade -y
```

Installe les outils dont la suite a besoin (`curl` pour télécharger, `git` pour récupérer le code, `xz-utils` pour décompresser Node.js) :

```
apt install -y curl git xz-utils ca-certificates
```

Si le système a mis à jour le noyau (le cœur du système), redémarre le VPS pour l'appliquer :

```
reboot
```

La connexion SSH se coupe. Attends environ une minute, puis reconnecte-toi avec la même commande `ssh`.

## Étape 2 : installer Node.js

Debian 13 ne fournit pas une version de Node.js assez récente pour cette appli (elle demande Node 22 ou plus, voir `engines` dans `package.json`). On installe donc la version officielle depuis nodejs.org, dans `/usr/local`, pour tous les utilisateurs.

Au 10/12/2026, la version LTS (support à long terme) affichée sur <https://nodejs.org/en/download> est la 26.15.0. Si une 26.x plus récente est affichée quand tu fais ce guide, remplace le numéro ci-dessous : le principe ne change pas.

Vérifie d'abord l'architecture du VPS (le résultat attendu est `x86_64`) :

```
uname -m
```

Si le résultat est `aarch64`, remplace `x64` par `arm64` dans les noms de fichiers ci-dessous. Sinon, continue.

Note le numéro de version dans une variable (elle ne vit que le temps de cette session SSH) :

```
NODE_VERSION=26.15.0
```

Télécharge l'archive et le fichier des empreintes de contrôle (SHA-256) :

```
cd /tmp && curl -fsSLO https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz && curl -fsSLO https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt
```

Vérifie que l'archive n'est pas corrompue. Le résultat attendu se termine par `OK` :

```
grep node-v$NODE_VERSION-linux-x64.tar.xz SHASUMS256.txt | sha256sum -c
```

Décompresse dans `/usr/local` :

```
tar -xJf node-v$NODE_VERSION-linux-x64.tar.xz -C /usr/local --strip-components=1 --no-same-owner --exclude=CHANGELOG.md --exclude=LICENSE --exclude=README.md
```

Vérifie (résultats attendus : `v26.15.0` puis `11.21.3`, ou les versions que tu as choisies) :

```
node -v
```

```
npm -v
```

Nettoie le téléchargement :

```
rm /tmp/node-v$NODE_VERSION-linux-x64.tar.xz /tmp/SHASUMS256.txt
```

Installe pm2 (`-g` : disponible pour tout le système) :

```
npm install pm2@latest -g
```

## Étape 3 : créer un utilisateur dédié à l'appli

L'appli tournera sous un utilisateur sans pouvoirs particuliers, pas sous `root`. Si elle avait une faille, l'attaquant n'aurait pas la main sur tout le VPS.

Crée l'utilisateur `skyjo` avec son dossier personnel (pas de mot de passe : on y accède depuis `root` avec `su`) :

```
useradd -m -s /bin/bash skyjo
```

## Étape 4 : récupérer le code et le configurer

Passe sur l'utilisateur `skyjo` (l'invite de commande change et affiche `skyjo@...`) :

```
su - skyjo
```

Clone le dépôt (il est public, aucun identifiant n'est demandé) :

```
git clone https://github.com/AzerLeGrand/Skyjo_training.git
```

```
cd Skyjo_training
```

Installe les dépendances (`npm ci` installe exactement les versions du fichier `package-lock.json`, `--omit=dev` saute les outils de développement) :

```
npm ci --omit=dev
```

Configuration : les valeurs par défaut sont dans `config.default.yml`, qui est versionné et suit les mises à jour du code. Ne le modifie pas sur le VPS. Tes réglages perso vont dans `config.yml`, qui n'est pas versionné, n'est jamais touché par une mise à jour et ne contient que les valeurs que tu veux changer. Sans `config.yml`, l'appli tourne avec les valeurs par défaut, qui conviennent au VPS :

- `server.host` vaut `127.0.0.1` et `server.port` vaut `3000` : l'appli n'est joignable que par nginx, jamais directement depuis Internet. Si tu changes le port, reporte le même numéro dans la configuration nginx de l'étape 6.
- `server.trustProxy` vaut `true` : l'appli est derrière nginx et lit l'adresse du visiteur dans les en-têtes qu'il transmet.
- `server.statsFile` vaut `data/stats.json` (relatif au dossier de l'appli, créé automatiquement).
- `update.pm2Name` vaut `skyjo` : le nom du processus pm2 de l'étape 5, utilisé par le script de mise à jour.

Pour changer une valeur, crée `config.yml` (`Ctrl+O` puis Entrée pour enregistrer, `Ctrl+X` pour quitter) :

```
nano config.yml
```

et mets-y seulement ce qui change, avec la même structure que `config.default.yml`. Exemple :

```
ui:
  aiStepDelayMs: 500
ai:
  levels:
    - id: expert
      thinkMs: 600
```

Dans `ai.levels`, les niveaux sont repérés par leur `id` : seules les clés que tu donnes changent, le reste du niveau garde ses valeurs par défaut. Toute autre liste donnée dans `config.yml` remplace entièrement la liste par défaut. L'appli refuse de démarrer, avec un message explicite, si une valeur est invalide, et signale dans ses messages (`pm2 logs skyjo`) un réglage inconnu (faute de frappe).

## Étape 5 : lancer l'appli avec pm2

Toujours sous l'utilisateur `skyjo`, dans le dossier `Skyjo_training`, lance l'appli (`--name` donne un nom à retrouver dans les commandes pm2) :

```
pm2 start "npm run start" --name skyjo
```

Vérifie que l'état est `online` :

```
pm2 list
```

Regarde les derniers messages de l'appli. Tu dois voir une ligne `Skyjo server listening on http://127.0.0.1:3000` (`Ctrl+C` pour quitter le suivi) :

```
pm2 logs skyjo --lines 30
```

Teste l'appli depuis le VPS lui-même. Tu dois recevoir `{"ok":true}` :

```
curl http://127.0.0.1:3000/health
```

Enregistre la liste des applis pm2 pour qu'elles soient relancées après un redémarrage :

```
pm2 save
```

Reviens sur `root` :

```
exit
```

Active le lancement de pm2 au démarrage du VPS. Cette commande demande les droits `root`, d'où le retour à `root` juste avant. Elle crée un service système (`systemd`, le gestionnaire de services de Debian) nommé `pm2-skyjo` :

```
env PATH=$PATH:/usr/local/bin pm2 startup systemd -u skyjo --hp /home/skyjo
```

Vérifie que le service est actif (`active (running)`, puis `q` pour quitter) :

```
systemctl status pm2-skyjo
```

## Étape 6 : installer nginx et le configurer en reverse proxy

Installe nginx :

```
apt install -y nginx
```

Supprime le site d'exemple fourni par défaut :

```
rm /etc/nginx/sites-enabled/default
```

Crée le fichier de configuration du site :

```
nano /etc/nginx/sites-available/skyjo
```

Colle ce contenu (clic droit dans le terminal pour coller), puis enregistre et quitte :

```nginx
# Cette ligne choisit la valeur de l'en-tete "Connection" :
# "upgrade" pour une connexion WebSocket, "close" pour une requete normale.
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 80;
    listen [::]:80;
    server_name skyjo.azerlegrand.fr;

    location / {
        proxy_pass http://127.0.0.1:3000;

        # Necessaire pour les WebSockets (le mode en ligne)
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;

        # Transmet les informations de la visite d'origine a l'appli
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Le serveur envoie un ping toutes les 25 s (online.pingIntervalMs),
        # donc le delai par defaut de nginx (60 s sans donnees) n'est jamais atteint.
    }
}
```

Active le site (nginx lit les fichiers du dossier `sites-enabled`, qui contient des liens vers `sites-available`) :

```
ln -s /etc/nginx/sites-available/skyjo /etc/nginx/sites-enabled/skyjo
```

Vérifie la syntaxe (résultat attendu : `syntax is ok` et `test is successful`) :

```
nginx -t
```

Recharge nginx :

```
systemctl reload nginx
```

## Étape 7 : ouvrir les ports (pare-feu IONOS, puis ufw)

Il faut laisser entrer le trafic sur le port 22 (SSH), le port 80 (HTTP, nécessaire à certbot pour prouver que le domaine est à toi) et le port 443 (HTTPS).

### 7.1 Pare-feu du panneau IONOS

Il s'applique avant même que le trafic atteigne le VPS. Source : documentation IONOS, pages « Firewall Policies » (<https://www.ionos.com/help/server-cloud-infrastructure/firewall-vps/overview-firewall-policies-vps-and-migrated-cloud-servers/> et <https://www.ionos.com/help/server-cloud-infrastructure/firewall-vps/editing-a-firewall-policy-vps-migrated-cloud-servers-and-vps/>). Les noms de menus ci-dessous sont ceux de la documentation en anglais ; ils peuvent être traduits dans ton interface.

1. Connecte-toi à ton compte IONOS, ouvre le menu du bandeau supérieur et choisis **Servers & Cloud**.
2. Clique sur ton VPS pour ouvrir ses propriétés, et regarde la section **Firewall policies**.
3. Si une politique est assignée, ouvre-la depuis **Network > Firewall Policies**. Si aucune n'est assignée, le panneau ne bloque rien : passe au 7.2.
4. Dans la section **Configuration**, il faut des règles entrantes (incoming) pour le protocole TCP sur les ports 22, 80 et 443.
   Le port 22 est normalement déjà présent, puisque ta connexion SSH fonctionne. Ajoute les ports 80 et 443 : dans la dernière ligne du tableau, choisis le protocole TCP, entre le port, une description (par exemple `HTTP` et `HTTPS`), puis clique sur la coche pour valider.
   Pour « Allowed IP », laisse vide si le panneau l'accepte (la documentation IONOS ne précise pas ce cas). Sinon, le bouton **Insert Default Values** propose une règle HTTP (port 80) déjà remplie, que tu peux dupliquer en changeant le port.
5. Enregistre et attends quelques minutes : la documentation indique que la prise en compte peut prendre un moment.

### 7.2 Pare-feu du VPS (ufw)

`ufw` (Uncomplicated Firewall) est une interface simple pour le pare-feu de Debian. Installe-le :

```
apt install -y ufw
```

Autorise d'abord SSH, sinon tu te couperais toi-même l'accès à l'activation :

```
ufw allow 22/tcp
```

```
ufw allow 80/tcp
```

```
ufw allow 443/tcp
```

Active le pare-feu (réponds `y` à la question) :

```
ufw enable
```

Vérifie que les trois règles sont présentes, pour IPv4 et IPv6 :

```
ufw status
```

Le port 3000 de l'appli n'est volontairement pas ouvert : seul nginx, sur la même machine, s'y connecte.

## Étape 8 : activer HTTPS avec Let's Encrypt

Vérifie d'abord que le nom de domaine pointe bien vers ce VPS. Le résultat doit afficher l'adresse IP de ton VPS (visible dans le panneau IONOS) :

```
getent hosts skyjo.azerlegrand.fr
```

Si l'adresse est différente ou absente, attends la propagation du DNS (quelques minutes à quelques heures) avant de continuer.

Installe certbot et son extension pour nginx. On utilise les paquets de Debian 13 (certbot 4.0.0), qui incluent déjà le renouvellement automatique. L'EFF, qui édite certbot, recommande plutôt `snap` ; ce n'est pas nécessaire ici.

```
apt install -y certbot python3-certbot-nginx
```

Demande le certificat et laisse certbot modifier la configuration nginx :

```
certbot --nginx -d skyjo.azerlegrand.fr
```

Certbot pose quelques questions : ton adresse mail (pour les alertes d'expiration), l'acceptation des conditions d'utilisation, et si tu veux recevoir des mails de l'EFF (réponds `N` si tu ne veux pas). S'il propose de rediriger automatiquement HTTP vers HTTPS, accepte.

Vérifie que le renouvellement automatique fonctionnera (simulation, sans rien modifier) :

```
certbot renew --dry-run
```

Vérifie que la tâche planifiée de renouvellement existe :

```
systemctl list-timers certbot.timer
```

## Étape 9 : vérifier

Depuis ton PC, ouvre `https://skyjo.azerlegrand.fr` dans un navigateur : l'appli doit s'afficher avec le cadenas.
L'adresse `https://skyjo.azerlegrand.fr/health` doit afficher `{"ok":true}`.
Teste le mode en ligne en créant un salon depuis un téléphone et en le rejoignant depuis un autre navigateur : si la partie démarre, les WebSockets passent bien par nginx.

Enfin, redémarre le VPS pour vérifier que tout repart seul :

```
reboot
```

Après une minute, reconnecte-toi en SSH et vérifie que l'appli répond toujours dans le navigateur. En cas de souci, voir la fin du guide.

---

## Mettre l'appli à jour

À chaque nouvelle version du code. Connecte-toi en SSH, passe sur `skyjo` et va dans le dossier :

```
su - skyjo
```

```
cd Skyjo_training
```

Lance la mise à jour :

```
node scripts/update.js
```

Le script enchaîne :

1. il refuse de continuer si un fichier du dépôt a été modifié à la main sur le VPS (tes réglages vont dans `config.yml`) ;
2. `git pull` ; s'il n'y a rien de nouveau, il s'arrête là sans redémarrer l'appli ;
3. une sauvegarde de `config.yml` et du dossier `data/` dans `backups/<date>_<heure>/` (les 10 dernières sont gardées, réglable dans `update`) ;
4. `npm ci --omit=dev` si les dépendances ont changé depuis la dernière installation ;
5. la vérification de la configuration avec le nouveau code. Il liste tes réglages perso et te prévient si le dépôt a changé la valeur par défaut d'un réglage que tu as fixé (ta valeur reste appliquée) ;
6. `pm2 restart skyjo`, puis il attend que l'appli réponde sur `/health` (20 secondes au plus).

Si l'étape 4, 5 ou 6 échoue, le code revient tout seul à la version précédente, relancée si elle avait été arrêtée, et le message dit quoi faire. Les parties en ligne en cours sont gardées (`data/rooms.json`) : les téléphones se reconnectent seuls après le redémarrage.

Après avoir modifié `config.yml`, pour appliquer le changement (vérification, redémarrage et contrôle compris) :

```
node scripts/update.js --restart
```

### Une seule fois : passer de l'ancien config.yml complet aux réglages perso

Jusqu'au 11/12/2026, `config.yml` était une copie complète du modèle (`config.example.yml`, devenu `config.default.yml`). Pour que les changements du dépôt s'appliquent, il ne doit plus garder que tes vrais réglages. Fais-le une fois, avec l'ancienne méthode pour récupérer le nouveau code :

```
git pull
```

Regarde ce que le script de migration ferait, sans rien écrire :

```
node scripts/slim-config.js --dry-run
```

Il retire de `config.yml` les valeurs identiques aux valeurs par défaut actuelles, et aussi les anciennes valeurs par défaut que l'ancien script ne rafraîchissait jamais (repérées dans l'historique git, par exemple `maxWorlds: 150` et `600` des niveaux Difficile et Expert, ou `online.roomExpiryMs: 300000`, passé à 7 jours). Tout le reste est gardé comme réglage perso. Si un réglage de la liste « retirée(s) » était voulu, remets-le à la main dans `config.yml` après la migration.

Applique la migration (l'ancien fichier est copié dans `config.yml.bak`) :

```
node scripts/slim-config.js
```

Relance l'appli avec le nouveau script :

```
node scripts/update.js --restart
```

Les statistiques des joueurs sont dans le fichier `data/stats.json` du dossier de l'appli (valeur de `server.statsFile`), les parties en ligne en cours dans `data/rooms.json` (valeur de `online.roomsFile`). Les clés du serveur pour les notifications sont dans `data/vapid.json` (valeur de `push.keysFile`), créées au premier démarrage : si ce fichier est perdu, chaque joueur doit réactiver les notifications. Ces fichiers ne sont pas touchés par `git pull` : le dossier `data/` est ignoré par git. Le script de mise à jour en garde aussi une copie dans `backups/`.

Pour en faire une sauvegarde sur ton PC, tape cette commande sur ton PC (pas sur le VPS). L'utilisateur `skyjo` n'a pas de mot de passe, on passe donc par `root` :

```
scp root@skyjo.azerlegrand.fr:/home/skyjo/Skyjo_training/data/stats.json .
```

## Mettre à jour le système et Node.js

Mises à jour de Debian, en `root`, de temps en temps :

```
apt update && apt full-upgrade -y
```

Pour Node.js, refais les commandes de l'étape 2 avec la nouvelle version, puis, en tant que `skyjo`, `pm2 restart skyjo`.
Si tu changes de version majeure de Node, pm2 doit regénérer son service de démarrage : en `root`, lance `pm2 unstartup systemd` puis refais la commande `pm2 startup` de l'étape 5 (conseil de la documentation de pm2).

## Dépannage

- **Le site affiche « 502 Bad Gateway »** : nginx fonctionne mais l'appli ne répond pas sur le port 3000. Sous `skyjo`, `pm2 list` doit montrer `online` ; `pm2 logs skyjo` montre l'erreur (souvent une valeur invalide dans `config.yml`). Vérifie aussi que le port (`server.port`, 3000 par défaut) est le même que dans `/etc/nginx/sites-available/skyjo`.
- **Les parties en ligne se coupent ou ne démarrent pas, alors que le reste marche** : l'en-tête WebSocket n'est pas transmis. Le WebSocket passe par le chemin `/ws`. Revérifie les lignes `proxy_http_version`, `Upgrade` et `Connection` de l'étape 6, puis `nginx -t` et `systemctl reload nginx`.
- **Certbot échoue** : le plus souvent, le DNS ne pointe pas encore vers le VPS (voir `getent hosts` à l'étape 8) ou le port 80 est bloqué par un des deux pare-feu (étape 7).
- **Plus d'accès SSH après `ufw enable`** : tu n'avais pas autorisé le port 22. Depuis le panneau IONOS, utilise la console du serveur (accès direct) pour lancer `ufw allow 22/tcp`.
- **L'appli ne revient pas après un redémarrage du VPS** : en `root`, `systemctl status pm2-skyjo`. Si le service est absent ou en échec, refais la commande `pm2 startup` de l'étape 5 ; en tant que `skyjo`, refais `pm2 save` quand l'appli tourne.
- **Voir les erreurs de nginx** : `tail -n 50 /var/log/nginx/error.log` en `root`.

## Sources

- Node.js, page de téléchargement : <https://nodejs.org/en/download> (archives et empreintes dans <https://nodejs.org/dist/>)
- pm2, démarrage rapide et lancement au démarrage : <https://pm2.keymetrics.io/docs/usage/quick-start/>, <https://pm2.keymetrics.io/docs/usage/startup/>
- nginx, proxy WebSocket : <https://nginx.org/en/docs/http/websocket.html>
- certbot : <https://eff-certbot.readthedocs.io/en/latest/install.html>, paquet Debian : <https://packages.debian.org/trixie/certbot>
- IONOS, politiques de pare-feu : voir les liens de l'étape 7.1
