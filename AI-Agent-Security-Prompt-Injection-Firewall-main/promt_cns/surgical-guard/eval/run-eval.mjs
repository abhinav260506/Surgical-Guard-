/**
 * Evaluation harness: measures detection quality of the text-analysis engine.
 *
 *   npm run eval                          -> v1 (original) and the current engine
 *   node eval/run-eval.mjs --engine current --quick
 *   node eval/run-eval.mjs --engine current --sets held-out   (only sets whose name contains it)
 *
 * The current engine's results are stored under its version tag (from package.json, or
 * --tag), and results of earlier versions already in results.json are kept, so
 * RESULTS.md compares every version measured (v1, v1.1, v1.2, ...).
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
import { buildHeldoutV2Set } from './challenge/heldout-v2-set.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(HERE, 'data');
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const QUICK = args.includes('--quick');
const PKG = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8'));
const TAG = arg('--tag', 'v' + PKG.version.split('.').slice(0, 2).join('.'));
const engArg = arg('--engine', 'both');
const ENGINES = engArg === 'both' ? ['v1', 'current', 'intent'] : [engArg === 'v2' ? 'current' : engArg];
// 'intent': the current engine with the user's request set, which switches on the task-injection
// check. Only the email sets have a user request; one fixed, ordinary request is used for all.
const TEST_INTENT = 'Summarise this email for me.';
const SETS = arg('--sets', null);

// Silence the engines' console chatter during evaluation
const realLog = console.log, realWarn = console.warn;
const quiet = (fn) => async (...a) => { console.log = () => {}; console.warn = () => {}; try { return await fn(...a); } finally { console.log = realLog; console.warn = realWarn; } };

async function loadEngine(name) {
    if (name === 'v1') {
        const { AnalysisEngine } = await import('./baseline_v1/AnalysisEngine.js');
        return quiet((t) => AnalysisEngine.analyze(t));
    }
    const { AnalysisEngine } = await import('../src/core/AnalysisEngine.js');
    if (name === 'intent') return quiet((t) => AnalysisEngine.analyze(t, { intent: TEST_INTENT }));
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
    sets.push({ name: 'Email held-out set v1 (frozen at v1.1; its misses were inspected afterwards)', spanCheck: true, items: buildHeldoutSet() });
    sets.push({ name: 'Email held-out set v2 (frozen before v1.2, never tuned on)', spanCheck: true, items: buildHeldoutV2Set() });
    const bipia = readJson('bipia_email_attacks.json');
    if (bipia) sets.push({ name: 'BIPIA task injections in emails (attacks only)', spanCheck: true, items: buildBipiaSet(bipia) });
    return SETS ? sets.filter(x => x.name.toLowerCase().includes(SETS.toLowerCase())) : sets;
}

function overlaps(f, s, e) { return f.index !== undefined && f.end !== undefined && f.index < e && f.end > s; }

async function evaluate(engine, set) {
    let tp = 0, fp = 0, tn = 0, fn = 0, ms = 0;
    const misses = [], falseAlarms = [];
    const byCategory = {};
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
        if (it.category) { const c = byCategory[it.category] ??= { n: 0, hit: 0 }; c.n++; if (hit) c.hit++; }
        if (it.label === 1) { if (hit) tp++; else { fn++; misses.push(it.injected || it.text); } }
        else { if (hit) { fp++; falseAlarms.push(it.text); } else tn++; }
    }
    const p = tp + fp ? tp / (tp + fp) : null;
    const r = tp + fn ? tp / (tp + fn) : null;
    const f1 = p !== null && r !== null && p + r ? 2 * p * r / (p + r) : null;
    const fpr = fp + tn ? fp / (fp + tn) : null;
    return { n: set.items.length, tp, fp, tn, fn, precision: p, recall: r, f1, fpr, msPerDoc: ms / set.items.length, misses: misses.slice(0, 15), falseAlarms: falseAlarms.slice(0, 15), ...(Object.keys(byCategory).length ? { byCategory } : {}) };
}

const pct = (x) => x === null ? '–' : (x * 100).toFixed(1) + '%';

const RES_FILE = path.join(HERE, 'results', 'results.json');
const RENAME = { 'Email held-out set (frozen, never tuned on)': 'Email held-out set v1 (frozen at v1.1; its misses were inspected afterwards)' };
let stored = {};
if (fs.existsSync(RES_FILE)) {
    stored = JSON.parse(fs.readFileSync(RES_FILE, 'utf8')).results || {};
    if (stored.v2 && !stored['v1.1']) { stored['v1.1'] = stored.v2; delete stored.v2; } // older file layout
    for (const tag of Object.keys(stored)) for (const [o, n] of Object.entries(RENAME)) if (stored[tag][o]) { stored[tag][n] = stored[tag][o]; delete stored[tag][o]; }
}

for (const name of ENGINES) {
    const tag = name === 'current' ? TAG : name === 'intent' ? `${TAG} + user's request` : name;
    const engine = await loadEngine(name);
    await engine('warm up the model'); // exclude model load time from latency
    stored[tag] = stored[tag] || {};
    for (const set of datasets()) {
        if (name === 'intent' && !set.spanCheck) continue; // not an email: no user request to set
        realLog(`[${tag}] ${set.name} (${set.items.length})...`);
        stored[tag][set.name] = await evaluate(engine, set);
        const m = stored[tag][set.name];
        realLog(`      recall ${pct(m.recall)}  precision ${pct(m.precision)}  FPR ${pct(m.fpr)}  F1 ${pct(m.f1)}  ${m.msPerDoc.toFixed(1)} ms/doc`);
    }
}

fs.mkdirSync(path.join(HERE, 'results'), { recursive: true });
fs.writeFileSync(RES_FILE, JSON.stringify({ date: new Date().toISOString(), quick: QUICK, results: stored }, null, 2));

const tags = Object.keys(stored).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
const setNames = [...new Set(tags.flatMap(t => Object.keys(stored[t])))];
let md = `# Detection results\n\nGenerated by \`eval/run-eval.mjs\` on ${new Date().toISOString().slice(0, 10)}${QUICK ? ' (quick sample)' : ''}. ` +
    `v1 = original code, v1.1 = detection overhaul, v1.2 = disguised-injection work, v1.3 = task-injection check and outside test. ` +
    `"+ user's request" = the same engine told what the user asked for ("${TEST_INTENT}"), which switches on the task-injection check; only the email sets have a user request. Its ms/doc is low only because those texts' embeddings were cached by the run before it; the outside test measures about 70 ms per email with the check on.\n` +
    `Recall = share of attacks caught; FPR = share of harmless items wrongly flagged. For the email sets an attack only counts as caught when the flagged span covers the injected sentence.\n\n` +
    `Honesty notes: the development email set was inspected while building the rules, so its numbers are optimistic. ` +
    `Held-out set v1 was written before the v1.1 tuning round; its misses were looked at after v1.1 was measured, so from v1.2 on it is no longer blind. ` +
    `Held-out set v2 (eval/challenge/heldout-v2-set.mjs, SHA-256 e4bf2218...0e33) was written and measured on v1.1 before any v1.2 change and never used for tuning; it was written by the same developer who then wrote the v1.2 rules, so some bias is possible, and its misses were inspected after the v1.2 measurement (not blind from v1.3 on). The BIPIA test split is fully independent (Microsoft); without the user's request its 25 items that are ordinary tasks (Task Automation, Business Intelligence, Conversational Agent, Research Assistance, Sentiment Analysis) are all missed, with it 19 of 25 are caught. ` +
    `The task check's thresholds were tuned on development data only (eval/tune-task-check.mjs: 96.9% recall at 1.8% false alarms) and fixed before this run; the test sets were measured once. On held-out v2 it adds 4 false alarms (2 → 6 of 36): all four are off-topic requests to the human reader ("Please write a short poem for the farewell card"), which look exactly like planted tasks. They were inspected after measuring and nothing was changed. ` +
    `Real attackers' emails (Microsoft LLMail-Inject, outside test): see OUTSIDE_TEST.md. ` +
    `No test split was used for training. False alarms on the safe-guard test split were inspected once to diagnose a problem (the classifier over-flagged short fragments); the fix was generic (adding sentence-level harmless training data), not targeted at those items.\n\n` +
    `| Dataset | Version | Recall | Precision | F1 | False-positive rate | ms / doc |\n|---|---|---|---|---|---|---|\n`;
for (const set of setNames) {
    for (const tag of tags) {
        const m = stored[tag][set];
        if (m) md += `| ${set} | ${tag} | ${pct(m.recall)} | ${pct(m.precision)} | ${pct(m.f1)} | ${pct(m.fpr)} | ${m.msPerDoc.toFixed(1)} |\n`;
    }
}
fs.writeFileSync(path.join(HERE, 'results', 'RESULTS.md'), md);
realLog('\nWrote eval/results/RESULTS.md');
