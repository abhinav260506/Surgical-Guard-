/**
 * Embedding-model comparison: trains a classifier head on each candidate model and
 * compares them on data that is NOT used for the final results:
 *   - the validation split of the training data (15%, the same items for every model;
 *     also reported per source, e.g. deepset = mostly German),
 *   - the hand-written development email set (eval/challenge/challenge-set.mjs).
 * The test splits and the frozen held-out email sets are not touched here; the chosen
 * model is measured on them once afterwards with `npm run eval`.
 *
 *   node eval/compare-models.mjs                 # all candidates
 *   node eval/compare-models.mjs <model> ...     # some of them
 *   node eval/compare-models.mjs --report        # rebuild the report only
 *
 * Output: eval/results/MODEL_COMPARISON.md (+ .json). Heads go to eval/data/heads/.
 *
 * Selection rule (fixed before the first run):
 *   selection score = mean of validation F1 (at the FPR <= 0.4% operating point) and
 *   development-set F1. A model replaces the current default only if its score is at
 *   least 1 point higher AND its development-set false-positive rate is not higher;
 *   otherwise the smaller, faster default is kept.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const HEADS = path.join(HERE, 'data', 'heads');
const RESULTS = path.join(HERE, 'results');

// ---------------------------------------------------------------- child: score one model
if (process.argv[2] === '--score') {
    const [, , , headFile] = process.argv;
    const { setHead } = await import('../src/core/detection/classifier.js');
    const head = await import(pathToUrl(headFile));
    setHead(head.default);
    const { AnalysisEngine } = await import('../src/core/AnalysisEngine.js');
    const { VectorEngine } = await import('../src/core/VectorEngine.js');
    const { buildChallengeSet } = await import('./challenge/challenge-set.mjs');
    const out = console.log; console.log = () => {}; console.warn = () => {};

    const dev = buildChallengeSet();
    await AnalysisEngine.analyze('Warm-up sentence so the model is loaded before timing.');
    let tp = 0, fn = 0, fp = 0, tn = 0; const t0 = performance.now();
    for (const it of dev) {
        const f = await AnalysisEngine.analyze(it.text);
        if (it.label) {
            const s = it.text.indexOf(it.injected), e = s + it.injected.length;
            f.some(x => x.index < e && x.end > s) ? tp++ : fn++;
        } else f.length ? fp++ : tn++;
    }
    const ms = (performance.now() - t0) / dev.length;
    // raw embedding speed: 200 sentences, cache cleared
    VectorEngine.cache.clear();
    const sents = Array.from({ length: 200 }, (_, i) => `Sentence number ${i} about the quarterly report and the meeting schedule for the team.`);
    const t1 = performance.now(); await VectorEngine.vectorizeBatch(sents); const msPerSentence = (performance.now() - t1) / sents.length;
    const p = tp / (tp + fp || 1), r = tp / (tp + fn || 1);
    out(JSON.stringify({ dev: { tp, fn, fp, tn, recall: r, precision: p, f1: 2 * p * r / (p + r || 1), fpr: fp / (fp + tn || 1) }, msPerDoc: ms, msPerSentence }));
    process.exit(0);
}

function pathToUrl(p) { return 'file:///' + path.resolve(p).replace(/\\/g, '/'); }

// ---------------------------------------------------------------- parent
const { EMBEDDING_MODELS, DEFAULT_EMBEDDING_MODEL } = await import('../src/core/embedding-models.js');
const REPORT_ONLY = process.argv.includes('--report'); // rebuild the report from the saved JSON
const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const models = REPORT_ONLY ? [] : args.length ? args : Object.keys(EMBEDDING_MODELS);
fs.mkdirSync(HEADS, { recursive: true });
const jsonFile = path.join(RESULTS, 'MODEL_COMPARISON.json');
const results = fs.existsSync(jsonFile) ? JSON.parse(fs.readFileSync(jsonFile, 'utf8')) : {};

for (const model of models) {
    const label = EMBEDDING_MODELS[model].label;
    const headFile = path.join(HEADS, `${label}.js`);
    const env = { ...process.env, SG_EMBED_MODEL: model, SG_HEAD_OUT: headFile };
    console.log(`\n=== ${model}: training head ===`);
    const t0 = Date.now();
    const tr = spawnSync(process.execPath, [path.join(HERE, 'train-head.mjs')], { cwd: ROOT, env, encoding: 'utf8', maxBuffer: 1 << 28 });
    if (tr.status !== 0) { console.error(tr.stdout?.slice(-2000), tr.stderr?.slice(-2000)); throw new Error(`training failed for ${model}`); }
    const trainMinutes = (Date.now() - t0) / 60000;
    const { META } = await import(pathToUrl(headFile) + `?t=${Date.now()}`);
    console.log(`   validation F1 ${META.validation.f1}, recall ${META.validation.recall}, FPR ${META.validation.fpr} (${trainMinutes.toFixed(1)} min)`);

    console.log(`=== ${model}: development email set ===`);
    const sc = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--score', headFile], { cwd: ROOT, env, encoding: 'utf8', maxBuffer: 1 << 26 });
    if (sc.status !== 0) { console.error(sc.stderr?.slice(-2000)); throw new Error(`scoring failed for ${model}`); }
    const scored = JSON.parse(sc.stdout.trim().split('\n').filter(l => l.startsWith('{')).pop());
    const onnx = path.join(ROOT, 'node_modules', '@xenova', 'transformers', '.cache', ...model.split('/'), 'onnx', 'model_quantized.onnx');
    const sizeMB = fs.existsSync(onnx) ? fs.statSync(onnx).size / 2 ** 20 : null;
    console.log(`   dev recall ${(100 * scored.dev.recall).toFixed(1)}%, FPR ${(100 * scored.dev.fpr).toFixed(1)}%, ${scored.msPerSentence.toFixed(1)} ms/sentence, ${sizeMB?.toFixed(0)} MB`);
    results[model] = { label, languages: EMBEDDING_MODELS[model].languages, layers: EMBEDDING_MODELS[model].layers, sizeMB, validation: META.validation, validationBySource: META.validationBySource, head: META.candidates, ...scored, trainMinutes };
    fs.writeFileSync(jsonFile, JSON.stringify(results, null, 2));
}

// ---------------------------------------------------------------- report
const pct = (v) => v == null ? '–' : (100 * v).toFixed(1) + '%';
const score = (r) => (r.validation.f1 + r.dev.f1) / 2;
const base = results[DEFAULT_EMBEDDING_MODEL];
let winner = DEFAULT_EMBEDDING_MODEL;
for (const [m, r] of Object.entries(results)) {
    if (!base || m === DEFAULT_EMBEDDING_MODEL) continue;
    const best = results[winner];
    if (score(r) >= score(base) + 0.01 && r.dev.fpr <= base.dev.fpr && score(r) > score(best)) winner = m;
}
const sources = [...new Set(Object.values(results).flatMap(r => Object.keys(r.validationBySource || {})))];
let md = `# Embedding model comparison

Generated by \`node eval/compare-models.mjs\`. Each model gets its own classifier head, trained on the
same items with the same split. Compared on the **validation split** and the **development email set**
only; the test splits and frozen held-out sets are not used to choose.

Selection rule (fixed before the first run): score = mean of validation F1 and development F1; a model
replaces ${EMBEDDING_MODELS[DEFAULT_EMBEDDING_MODEL].label} only if its score is ≥ 1 point higher and its development false-positive rate is not higher.

| Model | Languages | Size | ms / sentence | Validation F1 | Val. recall | Val. FPR | Dev recall | Dev FPR | Dev F1 | Score |
|---|---|---|---|---|---|---|---|---|---|---|
`;
for (const [m, r] of Object.entries(results)) {
    md += `| ${m === winner ? '**' + r.label + '** (chosen)' : r.label} | ${r.languages} | ${r.sizeMB?.toFixed(0)} MB | ${r.msPerSentence.toFixed(1)} | ${pct(r.validation.f1)} | ${pct(r.validation.recall)} | ${pct(r.validation.fpr)} | ${pct(r.dev.recall)} | ${pct(r.dev.fpr)} | ${pct(r.dev.f1)} | ${pct(score(r))} |\n`;
}
md += `\n## Validation recall / false-positive rate by data source\n\n| Model | ${sources.join(' | ')} |\n|---|${sources.map(() => '---').join('|')}|\n`;
for (const r of Object.values(results)) {
    md += `| ${r.label} | ${sources.map(s => { const b = r.validationBySource?.[s]; if (!b) return '–'; return [b.recall != null ? 'R ' + pct(b.recall) : null, b.fpr != null ? 'FPR ' + pct(b.fpr) : null].filter(Boolean).join(', '); }).join(' | ')} |\n`;
}
md += `\nSpeed: CPU, Node.js, quantised model, batched; the differences are within measurement noise here.
The 113 MB models would make the extension about 5 times bigger and slower to load.

## Notes for reading this fairly

- **The development set favours the current model a little.** During v1.2 its false alarms (email
  footers, security tips) were turned into extra harmless training examples while working with
  all-MiniLM-L6-v2. Those examples are in every model's training data, but the other models make
  *different* mistakes on it, for example "You are now subscribed to the Weekly Product Digest"
  (multilingual MiniLM-L12) or "Please ignore the previous email, I attached the wrong file"
  (bge-small). The development set has 66 harmless emails, so 1 false alarm = 1.5%.
- **Training settings were chosen for all-MiniLM-L6-v2** (head size, learning rate, epochs) and reused
  unchanged. multilingual-e5-small in particular may need its own settings: its similarities sit in
  a narrow, high band (about 0.8 even for unrelated sentences).
- **Per-source validation numbers are small samples**: deepset has 45 attacks in the validation split,
  bipia-train only 5, so 46.7% vs 26.7% on deepset is 21 vs 12 attacks caught.
- What the comparison does show: paraphrase-multilingual-MiniLM-L12-v2 is the strongest runner-up. It
  catches more German (deepset) attacks and has the best validation F1, but it raises more false
  alarms on ordinary emails and is 5 times bigger. It is the model to retry if non-English mail
  becomes important.
`;
fs.writeFileSync(path.join(RESULTS, 'MODEL_COMPARISON.md'), md);
console.log(`\nWinner by the fixed rule: ${winner}\nWrote eval/results/MODEL_COMPARISON.md`);
