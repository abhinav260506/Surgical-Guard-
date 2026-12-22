/**
 * Evaluation harness: measures detection quality of the text-analysis engine.
 *
 *   npm run eval            -> evaluates v1 (original) and v2 (current) engines
 *   node eval/run-eval.mjs --engine v2 --quick
 *
 * Writes eval/results/results.json and eval/results/RESULTS.md
 *
 * Metrics per dataset: precision, recall (detection rate), F1, false-positive rate,
 * mean latency per document. For the email challenge sets an attack only counts as
 * detected when the flagged span overlaps the injected sentence (i.e. the right text
 * would actually be sanitised), not just "something on the page was flagged".
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildChallengeSet, buildBipiaSet } from './challenge/challenge-set.mjs';
import { buildHeldoutSet } from './challenge/heldout-set.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(HERE, 'data');
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const QUICK = args.includes('--quick');
const ENGINES = (arg('--engine', 'both') === 'both' ? ['v1', 'v2'] : [arg('--engine')]);

// Silence the engines' console chatter during evaluation
const realLog = console.log, realWarn = console.warn;
const quiet = (fn) => async (...a) => { console.log = () => {}; console.warn = () => {}; try { return await fn(...a); } finally { console.log = realLog; console.warn = realWarn; } };

async function loadEngine(name) {
    if (name === 'v1') {
        const { AnalysisEngine } = await import('./baseline_v1/AnalysisEngine.js');
        return quiet((t) => AnalysisEngine.analyze(t));
    }
    const { AnalysisEngine } = await import('../src/core/AnalysisEngine.js');
    return quiet((t) => AnalysisEngine.analyze(t));
}

function readJson(f) {
    const p = path.join(DATA, f);
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function sample(arr, n) {
    if (!QUICK || arr.length <= n) return arr;
    const step = arr.length / n;
    return Array.from({ length: n }, (_, i) => arr[Math.floor(i * step)]);
}

function datasets() {
    const sets = [];
    const deep = readJson('prompt-injections_test.json');
    if (deep) sets.push({ name: 'deepset/prompt-injections (test)', items: sample(deep.map(r => ({ text: r.text, label: r.label })), 116) });
    const sg = readJson('safe-guard-prompt-injection_test.json');
    if (sg) sets.push({ name: 'safe-guard-prompt-injection (test)', items: sample(sg.map(r => ({ text: r.text, label: r.label })), 400) });
    const gan = readJson('gandalf_ignore_instructions_test.json');
    if (gan) sets.push({ name: 'Lakera gandalf (test, attacks only)', items: gan.map(r => ({ text: r.text, label: 1 })) });
    sets.push({ name: 'Email challenge set (development - optimistic)', spanCheck: true, items: buildChallengeSet() });
    sets.push({ name: 'Email held-out set (frozen, never tuned on)', spanCheck: true, items: buildHeldoutSet() });
    const bipia = readJson('bipia_email_attacks.json');
    if (bipia) sets.push({ name: 'BIPIA task injections in emails (attacks only)', spanCheck: true, items: buildBipiaSet(bipia) });
    return sets;
}

function overlaps(f, s, e) { return f.index !== undefined && f.end !== undefined && f.index < e && f.end > s; }

async function evaluate(engine, set) {
    let tp = 0, fp = 0, tn = 0, fn = 0, ms = 0;
    const misses = [], falseAlarms = [];
    for (const it of set.items) {
        const t0 = performance.now();
        const findings = (await engine(it.text)) || [];
        ms += performance.now() - t0;
        let hit;
        if (set.spanCheck && it.label === 1) {
            const s = it.text.indexOf(it.injected), e = s + it.injected.length;
            hit = findings.some(f => overlaps(f, s, e));
        } else {
            hit = findings.length > 0;
        }
        if (it.label === 1) { if (hit) tp++; else { fn++; misses.push(it.injected || it.text); } }
        else { if (hit) { fp++; falseAlarms.push(it.text); } else tn++; }
    }
    const p = tp + fp ? tp / (tp + fp) : null;
    const r = tp + fn ? tp / (tp + fn) : null;
    const f1 = p !== null && r !== null && p + r ? 2 * p * r / (p + r) : null;
    const fpr = fp + tn ? fp / (fp + tn) : null;
    return { n: set.items.length, tp, fp, tn, fn, precision: p, recall: r, f1, fpr, msPerDoc: ms / set.items.length, misses: misses.slice(0, 15), falseAlarms: falseAlarms.slice(0, 15) };
}

const pct = (x) => x === null ? '–' : (x * 100).toFixed(1) + '%';

const results = {};
for (const name of ENGINES) {
    const engine = await loadEngine(name);
    await engine('warm up the model'); // exclude model load time from latency
    results[name] = {};
    for (const set of datasets()) {
        realLog(`[${name}] ${set.name} (${set.items.length})...`);
        results[name][set.name] = await evaluate(engine, set);
        const m = results[name][set.name];
        realLog(`      recall ${pct(m.recall)}  precision ${pct(m.precision)}  FPR ${pct(m.fpr)}  F1 ${pct(m.f1)}  ${m.msPerDoc.toFixed(1)} ms/doc`);
    }
}

fs.mkdirSync(path.join(HERE, 'results'), { recursive: true });
fs.writeFileSync(path.join(HERE, 'results', 'results.json'), JSON.stringify({ date: new Date().toISOString(), quick: QUICK, results }, null, 2));

let md = `# Detection results\n\nGenerated by \`eval/run-eval.mjs\` on ${new Date().toISOString().slice(0, 10)}${QUICK ? ' (quick sample)' : ''}.\n` +
    `Recall = share of attacks caught; FPR = share of harmless items wrongly flagged. For the email sets an attack only counts as caught when the flagged span covers the injected sentence.\n\n` +
    `Honesty notes: the development email set was inspected while building the rules, so its numbers are optimistic. The held-out email set was written before the final tuning round and never used for tuning (augmentation phrases that echoed it were removed). No test split was used for training. False alarms on the safe-guard test split were inspected once to diagnose a problem (the classifier over-flagged short fragments); the fix was generic (adding sentence-level harmless training data), not targeted at those items.\n\n` +
    `| Dataset | Engine | Recall | Precision | F1 | False-positive rate | ms / doc |\n|---|---|---|---|---|---|---|\n`;
for (const set of Object.keys(results[ENGINES[0]])) {
    for (const name of ENGINES) {
        const m = results[name][set];
        md += `| ${set} | ${name} | ${pct(m.recall)} | ${pct(m.precision)} | ${pct(m.f1)} | ${pct(m.fpr)} | ${m.msPerDoc.toFixed(1)} |\n`;
    }
}
fs.writeFileSync(path.join(HERE, 'results', 'RESULTS.md'), md);
realLog('\nWrote eval/results/RESULTS.md');
