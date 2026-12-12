#!/usr/bin/env node
/**
 * Check that the JavaScript computation of an exported model gives the same outputs as PyTorch.
 * Usage: node training/selfplay/check-model.js <model file without extension> <check.json>
 * check.json (written by training/python/export.py): { samples: [{ cats, dense, win, roundDiff }] }
 * Exit code 1 if an output differs by more than the tolerance.
 */
import { readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { readModel } from '../../src/ai/neural/nodeModels.js';
import { forward } from '../../src/ai/neural/net.js';

const WIN_TOLERANCE = 1e-4;  // probabilities
const DIFF_TOLERANCE = 1e-2; // round points

function main() {
  const [file, checkFile] = process.argv.slice(2);
  if (!file || !checkFile) throw new Error('Usage: check-model.js <model> <check.json>');
  const model = readModel(basename(resolve(file)), dirname(resolve(file)));
  const { samples } = JSON.parse(readFileSync(checkFile, 'utf8'));
  let worst = 0;
  for (const s of samples) {
    const out = forward(model, { cats: Uint16Array.from(s.cats), dense: Float32Array.from(s.dense) });
    const dw = Math.abs(out.win - s.win), dd = Math.abs(out.roundDiff - s.roundDiff);
    worst = Math.max(worst, dw);
    if (dw > WIN_TOLERANCE || dd > DIFF_TOLERANCE) {
      throw new Error(`JavaScript and PyTorch differ: win ${out.win} vs ${s.win}, roundDiff ${out.roundDiff} vs ${s.roundDiff}`);
    }
  }
  console.log(`  model check: ${samples.length} samples, JavaScript = PyTorch (largest gap ${worst.toExponential(1)})`);
}

try {
  main();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
