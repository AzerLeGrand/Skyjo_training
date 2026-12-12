/**
 * Neural network of the neural AI, computed in plain JavaScript (no library): a small
 * multilayer perceptron, fast enough for thousands of evaluations per move on a phone.
 *
 * Model = description (JSON) + weights (binary, Float32 little-endian):
 *   {
 *     format: "skyjo-net", version: 1,
 *     encoder: <encoderSpec (encode.js)>,
 *     layers: [inputSize, hidden1, ..., outputs],   ReLU between layers, none on the outputs
 *     heads: ["win", "roundDiff"],                  outputs, in order
 *     roundDiffScale: number,                       roundDiff output * scale = points
 *     ...free information (name, date, training settings)
 *   }
 *   Weights, for each layer in order: W (in x out, row i = weights from input i), then b (out).
 *   PyTorch's nn.Linear stores W as out x in: the export transposes it.
 *
 * The first layer reads its inputs as categories (one-hot) and dense values (encode.js):
 * it adds one row of W per category instead of multiplying a mostly-zero vector. As it is linear,
 * a position close to the previous one is computed from it by adding only the inputs that differ
 * (preActivationDelta): the search evaluates many such neighbouring positions.
 *
 * Pure module, shared by Node and the browser.
 */
import { inputOffsets } from './encode.js';

export const MODEL_FORMAT = 'skyjo-net';
export const MODEL_VERSION = 1;
const HEADS = ['win', 'roundDiff'];

/** Structural equality of plain data (encoder specs). */
function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Check a model description and cut its weights into layers.
 * @param {object} meta - JSON description.
 * @param {ArrayBuffer} buffer - weights.
 * @returns {object} model ready for forward().
 */
export function parseModel(meta, buffer) {
  if (!meta || meta.format !== MODEL_FORMAT) throw new Error('Not a Skyjo model');
  if (meta.version !== MODEL_VERSION) throw new Error(`Unsupported model version ${meta.version}`);
  const sizes = meta.layers;
  if (!Array.isArray(sizes) || sizes.length < 2 || !sizes.every(n => Number.isInteger(n) && n >= 1)) {
    throw new Error('Model: invalid layers');
  }
  const enc = meta.encoder;
  if (!enc || sizes[0] !== enc.inputSize) throw new Error('Model: first layer does not match the encoder');
  if (!same(meta.heads, HEADS) || sizes[sizes.length - 1] !== HEADS.length) throw new Error('Model: unexpected outputs');
  if (!(typeof meta.roundDiffScale === 'number' && meta.roundDiffScale > 0)) throw new Error('Model: invalid roundDiffScale');
  let floats = 0;
  for (let l = 1; l < sizes.length; l++) floats += sizes[l - 1] * sizes[l] + sizes[l];
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== floats * 4) {
    throw new Error(`Model: ${floats * 4} bytes of weights expected, ${buffer && buffer.byteLength} found`);
  }
  // Float32 little-endian: copy through a DataView so the byte order is right on any machine
  const view = new DataView(buffer);
  const all = new Float64Array(floats); // doubles: faster than Float32 in JavaScript engines
  for (let i = 0; i < floats; i++) all[i] = view.getFloat32(i * 4, true);
  const layers = [];
  let at = 0;
  for (let l = 1; l < sizes.length; l++) {
    const nIn = sizes[l - 1], nOut = sizes[l];
    const W = all.subarray(at, at + nIn * nOut); at += nIn * nOut;
    const b = all.subarray(at, at + nOut); at += nOut;
    layers.push({ nIn, nOut, W, b });
  }
  const { offsets, dense } = inputOffsets(enc);
  // Scratch buffers, one per layer output (forward is not re-entrant: one call at a time)
  const scratch = layers.map(L => new Float64Array(L.nOut));
  const pre = new Float64Array(layers[0].nOut);
  return Object.freeze({ meta, layers, offsets, denseOffset: dense, scratch, pre });
}

/** Check that a model was trained for these inputs. */
export function checkEncoder(model, spec) {
  if (!same(model.meta.encoder, spec)) {
    throw new Error('Model trained for other rules or another encoding version');
  }
}

/**
 * First layer before its activation, computed from scratch into `out` (Float64Array of the first
 * layer's size): bias + the rows of the active categories + the weighted dense inputs.
 */
export function preActivation(model, x, out) {
  const L0 = model.layers[0];
  const n0 = L0.nOut, W0 = L0.W, offsets = model.offsets;
  out.set(L0.b);
  const cats = x.cats;
  for (let f = 0; f < cats.length; f++) {
    const row = (offsets[f] + cats[f]) * n0;
    for (let j = 0; j < n0; j++) out[j] += W0[row + j];
  }
  const dense = x.dense, d0 = model.denseOffset;
  for (let d = 0; d < dense.length; d++) {
    const v = dense[d];
    if (v === 0) continue;
    const row = (d0 + d) * n0;
    for (let j = 0; j < n0; j++) out[j] += v * W0[row + j];
  }
  return out;
}

/**
 * Number of first-layer rows preActivationDelta would touch to go from inputs a to inputs b
 * (a changed category costs 2 rows, a changed dense value 1), to choose it over preActivation.
 */
export function deltaCost(a, b) {
  let n = 0;
  for (let f = 0; f < a.cats.length; f++) if (a.cats[f] !== b.cats[f]) n += 2;
  for (let d = 0; d < a.dense.length; d++) if (a.dense[d] !== b.dense[d]) n++;
  return n;
}

/**
 * Update in place a first-layer pre-activation computed for inputs a, so that it matches inputs b
 * (the first layer is linear: only the inputs that differ are added or removed).
 */
export function preActivationDelta(model, pre, a, b) {
  const L0 = model.layers[0];
  const n0 = L0.nOut, W0 = L0.W, offsets = model.offsets;
  for (let f = 0; f < a.cats.length; f++) {
    if (a.cats[f] === b.cats[f]) continue;
    const r0 = (offsets[f] + a.cats[f]) * n0, r1 = (offsets[f] + b.cats[f]) * n0;
    for (let j = 0; j < n0; j++) pre[j] += W0[r1 + j] - W0[r0 + j];
  }
  const d0 = model.denseOffset;
  for (let d = 0; d < a.dense.length; d++) {
    const dv = b.dense[d] - a.dense[d];
    if (dv === 0) continue;
    const row = (d0 + d) * n0;
    for (let j = 0; j < n0; j++) pre[j] += dv * W0[row + j];
  }
  return pre;
}

/**
 * Rest of the network from a first-layer pre-activation (left unchanged).
 * @returns {{ win: number, roundDiff: number }} win probability for "me", round points
 *   (opponent round score - mine, estimated).
 */
export function fromPreActivation(model, pre) {
  const { layers, scratch } = model;
  let h = scratch[0];
  for (let j = 0; j < h.length; j++) h[j] = pre[j] > 0 ? pre[j] : 0; // ReLU
  for (let l = 1; l < layers.length; l++) {
    const L = layers[l];
    const out = scratch[l];
    out.set(L.b);
    const W = L.W, nOut = L.nOut;
    for (let i = 0; i < L.nIn; i++) {
      const v = h[i];
      if (v === 0) continue;
      const row = i * nOut;
      for (let o = 0; o < nOut; o++) out[o] += v * W[row + o];
    }
    if (l < layers.length - 1) for (let o = 0; o < nOut; o++) if (out[o] < 0) out[o] = 0;
    h = out;
  }
  return { win: 1 / (1 + Math.exp(-h[0])), roundDiff: h[1] * model.meta.roundDiffScale };
}

/**
 * Evaluate encoded inputs.
 * @param {object} model - parseModel result.
 * @param {{cats: Uint16Array, dense: Float32Array}} x - encode.js output.
 * @returns {{ win: number, roundDiff: number }} see fromPreActivation.
 */
export function forward(model, x) {
  return fromPreActivation(model, preActivation(model, x, model.pre));
}

/**
 * Plain dense computation of the same network (reference for the tests).
 * @param {Float32Array} input - full input vector (one-hot + dense).
 */
export function forwardDense(model, input) {
  let h = Array.from(input);
  model.layers.forEach((L, l) => {
    const out = Array.from(L.b);
    for (let i = 0; i < L.nIn; i++) for (let o = 0; o < L.nOut; o++) out[o] += h[i] * L.W[i * L.nOut + o];
    h = l < model.layers.length - 1 ? out.map(v => Math.max(0, v)) : out;
  });
  return { win: 1 / (1 + Math.exp(-h[0])), roundDiff: h[1] * model.meta.roundDiffScale };
}

/** Full input vector of encoded inputs (for tests and debugging). */
export function denseInput(model, x) {
  const v = new Float32Array(model.meta.encoder.inputSize);
  for (let f = 0; f < x.cats.length; f++) v[model.offsets[f] + x.cats[f]] += 1; // shared groups add up
  for (let d = 0; d < x.dense.length; d++) v[model.denseOffset + d] = x.dense[d];
  return v;
}

/**
 * Model with random weights (He initialisation), for tests and speed measurements.
 * @param {object} spec - encoderSpec.
 * @param {number[]} hidden - hidden layer sizes.
 * @param {() => number} rng
 * @returns {{ meta: object, buffer: ArrayBuffer }}
 */
export function randomModel(spec, hidden, rng, extra = {}) {
  const sizes = [spec.inputSize, ...hidden, HEADS.length];
  const meta = { format: MODEL_FORMAT, version: MODEL_VERSION, encoder: spec, layers: sizes, heads: HEADS.slice(), roundDiffScale: 20, ...extra };
  let floats = 0;
  for (let l = 1; l < sizes.length; l++) floats += sizes[l - 1] * sizes[l] + sizes[l];
  const buffer = new ArrayBuffer(floats * 4);
  const view = new DataView(buffer);
  let at = 0;
  // Gaussian by Box-Muller
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
  for (let l = 1; l < sizes.length; l++) {
    // Sparse first layer: about spec.features + dense inputs are active, not inputSize
    const fanIn = l === 1 ? spec.features + spec.dense.length : sizes[l - 1];
    const std = Math.sqrt(2 / fanIn);
    for (let i = 0; i < sizes[l - 1] * sizes[l]; i++) view.setFloat32(4 * at++, gauss() * std, true);
    for (let i = 0; i < sizes[l]; i++) view.setFloat32(4 * at++, 0, true);
  }
  return { meta, buffer };
}
