#!/usr/bin/env node
/**
 * One-time migration: reduces a full config.yml (old system, copy of the whole model) to the
 * personal settings only, so that later changes of config.default.yml apply automatically.
 *
 * For every value of config.yml:
 *  - equal to the current default            -> removed (nothing to override);
 *  - equal to a former default (git history) -> removed: it is a default that the old update
 *    script never refreshed, not a personal choice (listed, so it can be put back by hand);
 *  - anything else                           -> kept as a personal setting.
 * A copy of the previous file is written to config.yml.bak first.
 *
 * Usage (from the app folder): node scripts/slim-config.js [--dry-run]
 * Messages are in French: this tool is run by hand by the server owner.
 */
import { writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { parse, stringify } from 'yaml';
import { readYaml, configPath, DEFAULTS_FILE, ConfigError } from '../src/server/config.js';
import {
  diffEntries, buildFromEntries, getAt, deepEqual, formatPath, unknownPaths, isMap, isIdList
} from '../src/server/configMerge.js';

/** Names the default file has had in the repository, newest first. */
const DEFAULT_FILE_NAMES = ['config.default.yml', 'config.example.yml'];

const HEADER = `# Personal settings: only the values that differ from config.default.yml.
# Everything else comes from config.default.yml and follows the updates of the code.
# Items of ai.levels are matched by id: give the id and only the keys you change.
`;

/**
 * Every version of the default file found in the git history (parsed), oldest included.
 * @param {string} repo - repository folder.
 * @returns {object[]} parsed versions; empty if git is unavailable.
 */
function formerDefaults(repo) {
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  let hashes;
  try {
    hashes = git('log', '--format=%H', '--', ...DEFAULT_FILE_NAMES).split('\n').filter(Boolean);
  } catch {
    console.warn("Historique git indisponible : les anciennes valeurs par défaut ne peuvent pas être reconnues.");
    return [];
  }
  const versions = [];
  for (const h of hashes) {
    for (const name of DEFAULT_FILE_NAMES) {
      try {
        const data = parse(git('show', `${h}:${name}`));
        if (isMap(data)) { versions.push(data); break; }
      } catch { /* file absent under this name in this commit, or unreadable: try the next one */ }
    }
  }
  return versions;
}

/** Ids of the default id lists (e.g. ai.levels) missing from the user's lists. */
function missingIds(base, user, path = []) {
  if (!isMap(base) || !isMap(user)) return [];
  return Object.entries(user).flatMap(([k, v]) => {
    if (!Object.hasOwn(base, k)) return [];
    if (isIdList(base[k]) && isIdList(v)) {
      return base[k].filter((b) => !v.some((x) => x.id === b.id)).map((b) => formatPath([...path, k, { id: b.id }]));
    }
    return missingIds(base[k], v, [...path, k]);
  });
}

const show = (v) => JSON.stringify(v);

function main() {
  const dryRun = process.argv.includes('--dry-run');
  const file = configPath();
  if (!existsSync(file)) {
    console.log(`${file} n'existe pas : les valeurs par défaut s'appliquent, rien à migrer.`);
    return;
  }
  const defaults = readYaml(DEFAULTS_FILE);
  const user = readYaml(file);
  const history = formerDefaults(dirname(DEFAULTS_FILE));

  const kept = [];
  const stale = [];
  let same = 0;
  for (const entry of diffEntries(defaults, user)) {
    const wasDefault = history.some((v) => deepEqual(getAt(v, entry.path), entry.value));
    (wasDefault ? stale : kept).push(entry);
  }
  // Count the values equal to the default, for the summary only
  const countLeaves = (v) => (isMap(v) ? Object.values(v).reduce((n, x) => n + countLeaves(x), 0)
    : isIdList(v) ? v.reduce((n, x) => n + countLeaves(x), 0) : 1);
  same = Math.max(0, countLeaves(user) - kept.length - stale.length);

  console.log(`${same} valeur(s) identique(s) à la valeur par défaut actuelle : retirée(s).`);
  if (stale.length) {
    console.log(`${stale.length} ancienne(s) valeur(s) par défaut, jamais rafraîchie(s) par l'ancien script : retirée(s), la nouvelle valeur par défaut s'applique :`);
    for (const e of stale) console.log(`  ${formatPath(e.path)}: ${show(e.value)} -> ${show(getAt(defaults, e.path))}`);
  }
  if (kept.length) {
    console.log(`${kept.length} réglage(s) perso conservé(s) :`);
    for (const e of kept) console.log(`  ${formatPath(e.path)}: ${show(e.value)} (défaut ${show(getAt(defaults, e.path))})`);
  } else {
    console.log('Aucun réglage perso : config.yml ne contiendra que des commentaires.');
  }
  for (const p of unknownPaths(defaults, user)) console.warn(`Attention : ${formatPath(p)} n'existe pas dans config.default.yml (conservé, mais ignoré par l'appli).`);
  for (const p of missingIds(defaults, user)) console.warn(`Attention : ${p} manquait dans ta liste ; il revient avec ses valeurs par défaut (menu: false pour masquer un niveau).`);

  if (dryRun) {
    console.log('\n--dry-run : rien n\'est écrit. Le nouveau config.yml serait :\n');
    console.log(HEADER + (kept.length ? stringify(buildFromEntries(kept)) : ''));
    return;
  }
  copyFileSync(file, `${file}.bak`);
  writeFileSync(file, HEADER + (kept.length ? stringify(buildFromEntries(kept)) : ''), 'utf8');
  console.log(`\n${file} réécrit. Ancien fichier : ${file}.bak`);
}

try {
  main();
} catch (err) {
  console.error(err instanceof ConfigError ? err.message : err);
  process.exit(1);
}
