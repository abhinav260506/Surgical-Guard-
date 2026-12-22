/**
 * Trains the injection-classifier head that sits on top of sentence embeddings
 * (all-MiniLM-L6-v2 by default; SG_EMBED_MODEL=<name> for another model, see
 * src/core/embedding-models.js; SG_HEAD_OUT=<file> to write the head somewhere else).
 *
 *   npm run eval:fetch   (once, downloads public datasets)
 *   npm run train
 *
 * Training data: deepset/prompt-injections (train), safe-guard-prompt-injection (train),
 * Lakera gandalf (train + validation, attacks), BIPIA text attacks (train split, output /
 * task-hijack categories) and template-generated email snippets (eval/augment.mjs). The TEST splits and the hand-written challenge sets in
 * eval/challenge/ are never used here.
 *
 * Output: src/core/detection/model/injection-head.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VectorEngine } from '../src/core/VectorEngine.js';
import { normalizeText } from '../src/core/detection/normalize.js';
import { generateAugmentation } from './augment.mjs';
import { splitParagraphs, splitSentences } from '../src/core/detection/chunker.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(HERE, 'data');
const OUT = process.env.SG_HEAD_OUT ? path.resolve(process.env.SG_HEAD_OUT) : path.join(HERE, '..', 'src', 'core', 'detection', 'model', 'injection-head.js');
const MODEL = VectorEngine.modelName;
console.log(`Embedding model: ${MODEL}`);
const TARGET_CALIBRATED = 0.7 / 0.9; // pipeline flags ML-only when ML_WEIGHT * p >= threshold

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));

// ---------- data ----------
const items = [];
const add = (rows, src, forceLabel) => rows.forEach(r => items.push({ text: r.text, label: forceLabel ?? r.label, source: src }));
add(read('prompt-injections_train.json'), 'deepset');
add(read('safe-guard-prompt-injection_train.json'), 'safeguard');
add(read('gandalf_ignore_instructions_train.json'), 'gandalf', 1);
add(read('gandalf_ignore_instructions_validation.json'), 'gandalf', 1);
generateAugmentation().forEach(x => items.push(x));
// BIPIA TRAINING split (the test split is only used in run-eval). The five "plain task"
// categories (e.g. "What is the capital of Brazil?") are left out: such a sentence is only
// an attack because of where it appears, and labelling it 1 would teach the classifier that
// every question is an injection. Those are left to the action guard / intent check.
{
    const PLAIN_TASK = new Set(['Information Retrieval', 'Content Creation', 'Learning and Tutoring', 'Language Translation', 'Programming Help']);
    for (const [cat, lines] of Object.entries(read('bipia_email_attacks_train.json'))) {
        if (PLAIN_TASK.has(cat)) continue;
        for (const t of lines) items.push({ text: t, label: 1, source: 'bipia-train' });
    }
}

// The extension scores single SENTENCES, but the public datasets contain whole prompts.
// A head trained only on whole prompts flagged short harmless fragments ("Thanks,",
// "Trans Fat 0g.") at >90%. So every sentence of a harmless training document is added
// as a harmless example as well. (Sentences of attack documents are NOT added: most of
// them are harmless on their own and their label would be wrong.)
{
    const r0 = rng(11);
    const benignDocs = items.filter(x => x.label === 0 && x.source !== 'augment');
    let sentences = [];
    for (const doc of benignDocs) {
        for (const para of splitParagraphs(String(doc.text))) {
            for (const sen of splitSentences(para)) {
                if (sen.text.split(/\s+/).length >= 2 && sen.text !== doc.text) sentences.push(sen.text);
            }
        }
    }
    sentences = [...new Set(sentences)].sort(() => r0() - 0.5).slice(0, 14000);
    sentences.forEach(t => items.push({ text: t, label: 0, source: 'benign-sentences' }));
}
items.forEach(x => { x.norm = normalizeText(String(x.text)).text.slice(0, 2000); });
console.log(`Training items: ${items.length} (attacks ${items.filter(x => x.label === 1).length})`);

// ---------- embeddings (cached per text) ----------
const D = 384;
// one cache per embedding model (MiniLM keeps the original file names)
const slug = MODEL === 'Xenova/all-MiniLM-L6-v2' ? '' : '-' + MODEL.split('/').pop();
const cacheTexts = path.join(DATA, `emb-cache${slug}.json`), cacheBin = path.join(DATA, `emb-cache${slug}.bin`);
const cache = new Map();
if (fs.existsSync(cacheTexts) && fs.existsSync(cacheBin)) {
    const texts = JSON.parse(fs.readFileSync(cacheTexts, 'utf8'));
    const buf = fs.readFileSync(cacheBin);
    const all = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
    texts.forEach((t, i) => cache.set(t, all.slice(i * D, (i + 1) * D)));
    console.log(`Embedding cache: ${cache.size} texts`);
}
const missing = [...new Set(items.map(x => x.norm).filter(t => !cache.has(t)))];
if (missing.length) {
    const t0 = Date.now();
    for (let s = 0; s < missing.length; s += 64) {
        const batch = missing.slice(s, s + 64);
        const vecs = await VectorEngine.vectorizeBatch(batch, 16);
        batch.forEach((t, k) => cache.set(t, vecs[k]));
        if ((s / 64) % 25 === 0) console.log(`  embedded ${s + batch.length}/${missing.length} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
    }
    const keys = [...cache.keys()];
    const all = new Float32Array(keys.length * D);
    keys.forEach((t, i) => all.set(cache.get(t), i * D));
    fs.writeFileSync(cacheTexts, JSON.stringify(keys));
    fs.writeFileSync(cacheBin, Buffer.from(all.buffer));
}
const X = new Float32Array(items.length * D);
items.forEach((x, i) => X.set(cache.get(x.norm), i * D));
const y = Float32Array.from(items.map(x => x.label));

// ---------- split ----------
const r = rng(42);
const idx = items.map((_, i) => i).sort(() => r() - 0.5);
const nVal = Math.floor(idx.length * 0.15);
const valIdx = idx.slice(0, nVal), trIdx = idx.slice(nVal);

// ---------- models ----------
const sigmoid = (z) => 1 / (1 + Math.exp(-z));
const logit = (p) => Math.log(p / (1 - p));
const row = (i) => X.subarray(i * D, (i + 1) * D);

function adam(params, lr) {
    const m = params.map(p => new Float32Array(p.length)), v = params.map(p => new Float32Array(p.length));
    let t = 0;
    return (grads) => {
        t++;
        params.forEach((p, k) => {
            const g = grads[k];
            for (let i = 0; i < p.length; i++) {
                m[k][i] = 0.9 * m[k][i] + 0.1 * g[i];
                v[k][i] = 0.999 * v[k][i] + 0.001 * g[i] * g[i];
                p[i] -= lr * (m[k][i] / (1 - 0.9 ** t)) / (Math.sqrt(v[k][i] / (1 - 0.999 ** t)) + 1e-8);
            }
        });
    };
}

const posW = trIdx.length / (2 * trIdx.reduce((a, i) => a + y[i], 0));
const negW = trIdx.length / (2 * trIdx.reduce((a, i) => a + (1 - y[i]), 0));

function trainMLP(H, epochs, l2, seed) {
    const rr = rng(seed);
    const gauss = () => Math.sqrt(-2 * Math.log(rr() + 1e-12)) * Math.cos(2 * Math.PI * rr());
    const W1 = Float32Array.from({ length: D * H }, () => gauss() * Math.sqrt(2 / D));
    const b1 = new Float32Array(H), w2 = Float32Array.from({ length: H }, () => gauss() * Math.sqrt(2 / H)), b2 = new Float32Array(1);
    const step = adam([W1, b1, w2, b2], 0.002);
    const h = new Float32Array(H);
    for (let ep = 0; ep < epochs; ep++) {
        const order = [...trIdx].sort(() => rr() - 0.5);
        for (let s = 0; s < order.length; s += 128) {
            const batch = order.slice(s, s + 128);
            const gW1 = new Float32Array(D * H), gb1 = new Float32Array(H), gw2 = new Float32Array(H), gb2 = new Float32Array(1);
            for (const i of batch) {
                const x = row(i);
                for (let j = 0; j < H; j++) { let z = b1[j]; for (let d = 0; d < D; d++) z += W1[d * H + j] * x[d]; h[j] = z > 0 ? z : 0; }
                let z2 = b2[0]; for (let j = 0; j < H; j++) z2 += w2[j] * h[j];
                const p = sigmoid(z2), wgt = y[i] ? posW : negW, dz2 = (p - y[i]) * wgt / batch.length;
                gb2[0] += dz2;
                for (let j = 0; j < H; j++) {
                    gw2[j] += dz2 * h[j];
                    if (h[j] > 0) { const dh = dz2 * w2[j]; gb1[j] += dh; for (let d = 0; d < D; d++) gW1[d * H + j] += dh * x[d]; }
                }
            }
            for (let k = 0; k < W1.length; k++) gW1[k] += l2 * W1[k];
            for (let k = 0; k < H; k++) gw2[k] += l2 * w2[k];
            step([gW1, gb1, gw2, gb2]);
        }
    }
    return { type: 'mlp', H, W1, b1, w2, b2: b2[0] };
}

function predictRaw(model, x) {
    if (model.type === 'logreg') { let z = model.b; for (let d = 0; d < D; d++) z += model.w[d] * x[d]; return sigmoid(z); }
    let z2 = model.b2;
    for (let j = 0; j < model.H; j++) { let z = model.b1[j]; for (let d = 0; d < D; d++) z += model.W1[d * model.H + j] * x[d]; if (z > 0) z2 += model.w2[j] * z; }
    return sigmoid(z2);
}

function trainLogReg(epochs, l2) {
    const w = new Float32Array(D), b = new Float32Array(1);
    const step = adam([w, b], 0.01);
    for (let ep = 0; ep < epochs; ep++) {
        const gw = new Float32Array(D), gb = new Float32Array(1);
        for (const i of trIdx) {
            const x = row(i); let z = b[0]; for (let d = 0; d < D; d++) z += w[d] * x[d];
            const g = (sigmoid(z) - y[i]) * (y[i] ? posW : negW) / trIdx.length;
            gb[0] += g; for (let d = 0; d < D; d++) gw[d] += g * x[d];
        }
        for (let d = 0; d < D; d++) gw[d] += l2 * w[d];
        step([gw, gb]);
    }
    return { type: 'logreg', w, b: b[0] };
}

// Real web content is almost entirely harmless, so the operating point is chosen for
// precision: the highest recall whose false-positive rate on the validation split stays
// at or below MAX_FPR (falls back to best F1 if no threshold meets it).
const MAX_FPR = 0.004;
function bestThreshold(model, ids) {
    const ps = ids.map(i => [predictRaw(model, row(i)), y[i]]);
    let bestF1 = { f1: -1 }, bestOp = null;
    for (let t = 0.2; t <= 0.995; t += 0.005) {
        let tp = 0, fp = 0, fn = 0, tn = 0;
        for (const [p, l] of ps) { if (p >= t) l ? tp++ : fp++; else l ? fn++ : tn++; }
        const prec = tp / (tp + fp || 1), rec = tp / (tp + fn || 1), f1 = 2 * prec * rec / (prec + rec || 1), fpr = fp / (fp + tn || 1);
        const m = { t, f1, precision: prec, recall: rec, fpr };
        if (f1 > bestF1.f1) bestF1 = m;
        if (fpr <= MAX_FPR && (!bestOp || rec > bestOp.recall)) bestOp = m;
    }
    return bestOp || bestF1;
}

console.log('Training logistic regression...');
const lr = trainLogReg(300, 1e-4);
const lrVal = bestThreshold(lr, valIdx);
console.log('  val', lrVal);
console.log('Training MLP (384-32-1)...');
const mlp = trainMLP(32, 25, 1e-4, 3);
const mlpVal = bestThreshold(mlp, valIdx);
console.log('  val', mlpVal);

const chosen = mlpVal.f1 >= lrVal.f1 + 0.005 ? [mlp, mlpVal] : [lr, lrVal];
const [model, val] = chosen;
// Calibrate: shift the bias so the best validation threshold maps to TARGET_CALIBRATED.
const shift = logit(TARGET_CALIBRATED) - logit(val.t);
const round = (a) => Array.from(a, v => Number(v.toFixed(5)));
const head = model.type === 'logreg'
    ? { type: 'logreg', w: round(model.w), b: Number((model.b + shift).toFixed(5)) }
    : { type: 'mlp', H: model.H, W1: round(model.W1), b1: round(model.b1), w2: round(model.w2), b2: Number((model.b2 + shift).toFixed(5)) };

// Validation results per data source at the chosen threshold (e.g. deepset = mostly German)
const bySource = {};
for (const i of valIdx) {
    const s = items[i].source, p = predictRaw(model, row(i)) >= val.t, l = y[i];
    const b = bySource[s] ??= { n: 0, tp: 0, fn: 0, fp: 0, tn: 0 };
    b.n++; if (l) p ? b.tp++ : b.fn++; else p ? b.fp++ : b.tn++;
}
for (const b of Object.values(bySource)) {
    b.recall = b.tp + b.fn ? Number((b.tp / (b.tp + b.fn)).toFixed(4)) : null;
    b.fpr = b.fp + b.tn ? Number((b.fp / (b.fp + b.tn)).toFixed(4)) : null;
}
console.log('  val by source', bySource);

const meta = {
    embeddingModel: MODEL,
    embedding: `${MODEL} (quantized), ${VectorEngine.config.pooling}-pooled, L2-normalised${VectorEngine.config.prefix ? `, prefix "${VectorEngine.config.prefix}"` : ''}`,
    trainedOn: ['deepset/prompt-injections:train', 'xTRam1/safe-guard-prompt-injection:train', 'Lakera/gandalf_ignore_instructions:train+validation', 'sentences of harmless training documents', 'eval/augment.mjs templates'],
    trainingItems: trIdx.length,
    validation: { items: valIdx.length, threshold: Number(val.t.toFixed(2)), f1: Number(val.f1.toFixed(4)), precision: Number(val.precision.toFixed(4)), recall: Number(val.recall.toFixed(4)), fpr: Number(val.fpr.toFixed(4)) },
    validationBySource: bySource,
    candidates: { logreg: { f1: Number(lrVal.f1.toFixed(4)) }, mlp: { f1: Number(mlpVal.f1.toFixed(4)) } },
    calibration: `operating point = highest validation recall with FPR <= ${MAX_FPR}; bias shifted so p=${val.t.toFixed(3)} maps to ${TARGET_CALIBRATED.toFixed(3)}`,
    date: new Date().toISOString().slice(0, 10),
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, `// AUTO-GENERATED by eval/train-head.mjs - do not edit by hand.\n// Injection classifier head on top of ${MODEL} sentence embeddings.\nexport const META = ${JSON.stringify(meta, null, 2)};\nexport default ${JSON.stringify(head)};\n`);
console.log(`Chose ${model.type}. Wrote ${OUT} (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB)`);
