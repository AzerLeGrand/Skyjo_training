#!/usr/bin/env node
/**
 * Adds to config.yml every key that exists in config.example.yml but not yet in config.yml.
 * Existing values and comments in config.yml are never changed. A backup is written first.
 * Usage: node scripts/update-config.js [--dry-run]
 * Paths: config.yml (or $SKYJO_CONFIG) and config.example.yml, both relative to the current folder.
 */
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument, isMap } from 'yaml';

const dryRun = process.argv.includes('--dry-run');
const userPath = resolve(process.env.SKYJO_CONFIG || 'config.yml');
const examplePath = resolve('config.example.yml');

/** Read and parse a YAML file as a document (keeps comments); exit with a message on any problem. */
function readDoc(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    console.error(`Cannot read ${file}: ${err.message}`);
    process.exit(1);
  }
  const doc = parseDocument(text);
  if (doc.errors.length > 0) {
    console.error(`Invalid YAML in ${file}: ${doc.errors[0].message}`);
    process.exit(1);
  }
  if (!isMap(doc.contents)) {
    console.error(`${file} must contain a YAML mapping at its root`);
    process.exit(1);
  }
  return doc;
}

/** Key of a YAML pair as a plain string. */
const keyOf = pair => String(pair.key?.value ?? pair.key);

/**
 * Copy into `target` the entries of `source` whose key is missing; recurse into shared sub-mappings.
 * @returns {string[]} dotted paths of the keys that were added.
 */
function addMissing(source, target, prefix = '') {
  const added = [];
  for (const pair of source.items) {
    const key = keyOf(pair);
    const path = prefix + key;
    const existing = target.items.find(p => keyOf(p) === key);
    if (!existing) {
      target.items.push(pair);
      added.push(path);
    } else if (isMap(pair.value) && isMap(existing.value)) {
      added.push(...addMissing(pair.value, existing.value, `${path}.`));
    }
  }
  return added;
}

const userDoc = readDoc(userPath);
const exampleDoc = readDoc(examplePath);
const added = addMissing(exampleDoc.contents, userDoc.contents);

if (added.length === 0) {
  console.log('config.yml already has every key of config.example.yml. Nothing to do.');
} else if (dryRun) {
  console.log(`Would add ${added.length} key(s):\n  ${added.join('\n  ')}`);
} else {
  copyFileSync(userPath, `${userPath}.bak`);
  writeFileSync(userPath, String(userDoc), 'utf8');
  console.log(`Added ${added.length} key(s) (default values from config.example.yml):\n  ${added.join('\n  ')}`);
  console.log(`Backup of the previous file: ${userPath}.bak`);
}
