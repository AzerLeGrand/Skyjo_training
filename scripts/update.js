#!/usr/bin/env node
/**
 * Updates the app on the server in one command, from the app folder, as the user running pm2:
 *   node scripts/update.js            fetch the new code and restart if anything changed
 *   node scripts/update.js --restart  same, but restart even if the code did not change
 *                                     (for instance after editing config.yml)
 *
 * Steps: refuse if tracked files were edited by hand, git pull --ff-only, stop there if nothing
 * changed (unless --restart), save backupPaths (update section of the configuration), then, run
 * by the NEW version of this file: npm ci if package-lock.json changed since the last install,
 * check the configuration, pm2 restart, wait until the app answers on healthPath. If a step fails after the pull, the code goes back
 * to the previous commit (and the previous version is restarted if it had been stopped).
 *
 * Messages are in French: this tool is run by hand by the server owner.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** Written in node_modules after each npm ci: hash of the package-lock.json it installed. */
const LOCK_STAMP = join(ROOT, 'node_modules', '.skyjo-lock-hash');
/** Names the default configuration file has had in the repository, newest first. */
const DEFAULT_FILE_NAMES = ['config.default.yml', 'config.example.yml'];

/** Error whose message is meant for the user as is. */
class UpdateError extends Error {}

/**
 * Run a command in the app folder.
 * @param {string} cmd
 * @param {string[]} args
 * @param {boolean} [quiet] - capture the output (returned) instead of showing it.
 */
function run(cmd, args, quiet = false) {
  try {
    const out = execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
    return quiet ? out.trim() : '';
  } catch (err) {
    if (err.code === 'ENOENT') throw new UpdateError(`Commande introuvable : ${cmd}`);
    const detail = quiet && err.stderr ? `\n${String(err.stderr).trim()}` : '';
    throw new UpdateError(`Échec de « ${cmd} ${args.join(' ')} »${detail}`);
  }
}

const git = (...args) => run('git', args, true);
const short = (hash) => hash.slice(0, 7);
const step = (msg) => console.log(`\n== ${msg}`);

/** Configuration loaded with the version of the code currently on disk. */
async function loadCurrentConfig() {
  const { readConfigData, validateConfig } = await import('../src/server/config.js');
  const info = readConfigData();
  return { info, cfg: validateConfig(info.data) };
}

/** Local time as a sortable folder name: 2026-12-11_01-35-10 */
function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

/**
 * Copy the backup paths into a new dated folder, then delete the oldest backups beyond `keep`.
 * @returns {string} folder of this backup.
 */
function backup(u) {
  const base = resolve(ROOT, u.backupDir);
  const dir = join(base, stamp());
  mkdirSync(dir, { recursive: true });
  const saved = [];
  for (const p of u.backupPaths) {
    const src = resolve(ROOT, p);
    if (!existsSync(src)) continue;
    cpSync(src, join(dir, p), { recursive: true });
    saved.push(p);
  }
  console.log(saved.length ? `Sauvegardé : ${saved.join(', ')} -> ${dir}` : `Rien à sauvegarder (aucun de : ${u.backupPaths.join(', ')}).`);
  const all = readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  for (const old of all.slice(0, Math.max(0, all.length - u.backupKeep))) rmSync(join(base, old), { recursive: true, force: true });
  return dir;
}

/** Hash of package-lock.json. */
const lockHash = () => createHash('sha256').update(readFileSync(join(ROOT, 'package-lock.json'))).digest('hex');

/** npm ci if package-lock.json changed since the last install made by this script. */
function installDependencies() {
  const hash = lockHash();
  if (existsSync(LOCK_STAMP) && readFileSync(LOCK_STAMP, 'utf8').trim() === hash) {
    console.log('Dépendances déjà à jour.');
    return;
  }
  run('npm', ['ci', '--omit=dev']);
  writeFileSync(LOCK_STAMP, hash, 'utf8');
}

/** Parsed default configuration as it was at a commit (undefined if not found). */
async function defaultsAt(commit) {
  const { parse } = await import('yaml');
  for (const name of DEFAULT_FILE_NAMES) {
    try { return parse(git('show', `${commit}:${name}`)); } catch { /* try the older name */ }
  }
  return undefined;
}

/** Tell the user which of their settings now hide a changed default value. */
async function reportSettings(info, oldCommit, newCommit) {
  const { readYaml, DEFAULTS_FILE } = await import('../src/server/config.js');
  const { diffEntries, getAt, deepEqual, formatPath } = await import('../src/server/configMerge.js');
  console.log(`Réglages perso dans ${info.file} : ${info.overrides.length ? info.overrides.join(', ') : 'aucun'}`);
  for (const p of info.unknown) console.log(`Attention : ${p} n'existe pas dans config.default.yml, l'appli l'ignore (faute de frappe, ou réglage supprimé).`);
  if (oldCommit === newCommit) return;
  const before = await defaultsAt(oldCommit);
  if (!before) return;
  const now = readYaml(DEFAULTS_FILE);
  for (const e of diffEntries(now, info.file ? readYaml(info.file, true) : {})) {
    const a = getAt(before, e.path);
    const b = getAt(now, e.path);
    if (a !== undefined && !deepEqual(a, b)) {
      console.log(`Info : la valeur par défaut de ${formatPath(e.path)} est passée de ${JSON.stringify(a)} à ${JSON.stringify(b)} ; ta valeur ${JSON.stringify(e.value)} reste appliquée.`);
    }
  }
}

/** Poll http://host:port/healthPath until it answers 200 or the delay is over. */
async function waitHealthy(cfg) {
  const host = ['0.0.0.0', '::', ''].includes(cfg.server.host) ? '127.0.0.1' : cfg.server.host;
  const url = `http://${host.includes(':') ? `[${host}]` : host}:${cfg.server.port}${cfg.update.healthPath}`;
  const end = Date.now() + cfg.update.healthTimeoutMs;
  while (Date.now() < end) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(cfg.update.healthIntervalMs) });
      if (res.ok) return true;
    } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, cfg.update.healthIntervalMs));
  }
  return false;
}

/**
 * Phase 1, run by the version installed before the update.
 * @returns {number} exit code.
 */
async function prepare(forceRestart) {
  step('Vérifications');
  try { git('rev-parse', '--is-inside-work-tree'); } catch {
    throw new UpdateError(`${ROOT} n'est pas un dépôt git.`);
  }
  const edited = git('status', '--porcelain', '--untracked-files=no');
  if (edited) {
    throw new UpdateError(`Des fichiers du dépôt ont été modifiés à la main sur ce serveur :\n${edited}\n` +
      'Tes réglages vont dans config.yml, pas dans ces fichiers. Pour annuler ces modifications : git checkout -- <fichier>');
  }
  let current;
  try {
    current = await loadCurrentConfig();
  } catch (err) {
    throw new UpdateError(`Configuration actuelle invalide, corrige-la d'abord : ${err.message}`);
  }
  const oldCommit = git('rev-parse', 'HEAD');
  console.log(`Version actuelle : ${short(oldCommit)}`);

  step('Récupération du code (git pull)');
  try {
    run('git', ['pull', '--ff-only']);
  } catch {
    throw new UpdateError('git pull a échoué (réseau, ou historique local différent de GitHub). Rien n\'a été modifié, l\'appli tourne toujours.');
  }
  const newCommit = git('rev-parse', 'HEAD');
  if (newCommit === oldCommit && !forceRestart) {
    console.log(`\nDéjà à jour (${short(newCommit)}). Rien à redémarrer.`);
    console.log('Pour redémarrer quand même (par exemple après avoir modifié config.yml) : node scripts/update.js --restart');
    return 0;
  }
  if (newCommit !== oldCommit) console.log(git('log', '--oneline', `${oldCommit}..${newCommit}`));

  // config.yml and the data are not touched by git: saving them before the restart is enough
  step('Sauvegarde');
  const saved = backup(current.cfg.update);

  // The rest runs with the new version of this script, which may know new steps
  try {
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--finish', oldCommit, saved], { cwd: ROOT, stdio: 'inherit' });
    return 0;
  } catch (err) {
    return typeof err.status === 'number' ? err.status : 1;
  }
}

/**
 * Phase 2, run by the version just pulled.
 * @param {string} oldCommit - commit to go back to on failure.
 * @param {string} saved - backup folder of this update.
 * @returns {number} exit code.
 */
async function finish(oldCommit, saved) {
  const newCommit = git('rev-parse', 'HEAD');
  const changed = newCommit !== oldCommit;
  let restarted = false;
  let pm2Name = null;
  let current = null; // configuration loaded with the new version

  /** Go back to the previous commit and, if needed, restart it. */
  const rollback = async (reason) => {
    console.error(`\nÉCHEC : ${reason}`);
    if (!changed) {
      console.error('Le code n\'a pas changé, il n\'y a pas de version précédente à remettre.');
      if (restarted) console.error(`Regarde l'erreur avec : pm2 logs ${pm2Name} --lines 50`);
      return 1;
    }
    console.error(`Retour à la version précédente (${short(oldCommit)})...`);
    try {
      git('reset', '--hard', oldCommit);
      installDependencies();
      if (restarted) {
        run('pm2', ['restart', pm2Name, '--update-env']);
        // Same address as the new version: server.host/port are read before the restart
        const ok = await waitHealthy(current.cfg);
        console.error(ok ? 'Version précédente relancée, l\'appli répond.' : `La version précédente ne répond pas non plus : pm2 logs ${pm2Name} --lines 50`);
      } else {
        console.error('Version précédente remise. L\'appli n\'a pas été redémarrée : elle tourne toujours sur cette version.');
      }
    } catch (err) {
      console.error(`Le retour en arrière a échoué : ${err.message}`);
      console.error(`À faire à la main : git reset --hard ${short(oldCommit)} puis npm ci --omit=dev puis pm2 restart ${pm2Name ?? '<nom pm2>'}`);
    }
    console.error(`Sauvegarde de config.yml et des données : ${saved}`);
    return 1;
  };

  step('Dépendances');
  try { installDependencies(); } catch (err) { return rollback(`installation des dépendances : ${err.message}`); }

  step('Configuration');
  try {
    current = await loadCurrentConfig();
  } catch (err) {
    return rollback(`la configuration ne passe pas avec la nouvelle version : ${err.message}\n` +
      'Corrige config.yml (ou retire le réglage en cause pour reprendre la valeur par défaut), puis relance la mise à jour.');
  }
  pm2Name = current.cfg.update.pm2Name;
  await reportSettings(current.info, oldCommit, newCommit);

  step(`Redémarrage (pm2 restart ${pm2Name})`);
  try {
    restarted = true; // pm2 may have stopped the app even if the command fails
    run('pm2', ['restart', pm2Name, '--update-env']);
  } catch (err) {
    return rollback(`${err.message}. Vérifie le nom du processus avec : pm2 list`);
  }
  if (!(await waitHealthy(current.cfg))) {
    return rollback(`l'appli ne répond pas sur ${current.cfg.update.healthPath} après ${current.cfg.update.healthTimeoutMs} ms.`);
  }
  console.log(changed ? `\nMise à jour terminée : ${short(oldCommit)} -> ${short(newCommit)}. L'appli répond.`
    : `\nRedémarrage terminé (version ${short(newCommit)}). L'appli répond.`);
  console.log(`Sauvegarde : ${saved}`);
  return 0;
}

async function main() {
  const args = process.argv.slice(2);
  const i = args.indexOf('--finish');
  return i >= 0 ? finish(args[i + 1], args[i + 2]) : prepare(args.includes('--restart'));
}

main().then((code) => process.exit(code), (err) => {
  console.error(err instanceof UpdateError ? `\nÉCHEC : ${err.message}` : err);
  process.exit(1);
});
