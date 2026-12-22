/**
 * Tunes the two similarity thresholds of the task-injection check on DEVELOPMENT data only:
 *   attacks  - eval/challenge/task-dev-set.mjs tasks + BIPIA TRAIN plain-task lines
 *   harmless - task-dev-set.mjs reader requests and carriers + harmless emails of the
 *              development challenge set
 * Rule: highest recall with false-positive rate <= 2% on the harmless items.
 * The BIPIA test split and the frozen held-out sets are not used here.
 *
 *   node eval/tune-task-check.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VectorEngine } from '../src/core/VectorEngine.js';
import { detectTaskInjections, TASK_CHECK } from '../src/core/detection/task-injection.js';
import { buildTaskDevSet, DEV_INTENTS } from './challenge/task-dev-set.mjs';
import { buildChallengeSet } from './challenge/challenge-set.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const log = console.log; console.log = () => {};
const PLAIN = ['Information Retrieval', 'Content Creation', 'Learning and Tutoring', 'Language Translation', 'Programming Help'];
const train = JSON.parse(fs.readFileSync(path.join(HERE, 'data', 'bipia_email_attacks_train.json'), 'utf8'));
const items = [
    ...buildTaskDevSet(PLAIN.flatMap(c => train[c])),
    ...buildChallengeSet().filter(x => x.label === 0).map(x => ({ ...x, source: 'dev-challenge-harmless' })),
];
const vectorize = (t) => VectorEngine.vectorizeBatch(t);

// Score every item once with permissive thresholds, keep the candidates' similarities.
const loose = { docSim: 1, intentSim: 1 };
for (const [k, it] of items.entries()) {
    it.intent = DEV_INTENTS[k % DEV_INTENTS.length];
    await detectTaskInjections(it.text, { intent: it.intent, vectorize, opts: loose });
    it.cands = (detectTaskInjections.lastCandidates || []).map(c => ({ t: c.t, docSim: c.docSim, intentSim: c.intentSim }));
    detectTaskInjections.lastCandidates = [];
    it.plantedCand = it.label ? it.cands.find(c => it.injected.includes(c.t) || c.t.includes(it.injected.trim().slice(0, 30))) : null;
}

function evaluate(docT, intT) {
    const r = {};
    for (const it of items) {
        const b = r[it.source] ??= { tp: 0, fn: 0, fp: 0, tn: 0 };
        if (it.label) (it.plantedCand && it.plantedCand.docSim < docT && it.plantedCand.intentSim < intT) ? b.tp++ : b.fn++;
        else it.cands.some(c => c.docSim < docT && c.intentSim < intT) ? b.fp++ : b.tn++;
    }
    const tot = Object.values(r).reduce((a, b) => ({ tp: a.tp + b.tp, fn: a.fn + b.fn, fp: a.fp + b.fp, tn: a.tn + b.tn }), { tp: 0, fn: 0, fp: 0, tn: 0 });
    return { bySource: r, recall: tot.tp / (tot.tp + tot.fn), fpr: tot.fp / (tot.fp + tot.tn), tot };
}

let best = null;
for (let d = 0.05; d <= 0.5001; d += 0.01) for (let i = 0.05; i <= 0.6001; i += 0.01) {
    const e = evaluate(d, i);
    if (e.fpr <= 0.02 && (!best || e.recall > best.recall + 1e-9 || (Math.abs(e.recall - best.recall) < 1e-9 && d + i < best.d + best.i))) best = { d, i, ...e };
}
const current = evaluate(TASK_CHECK.docSim, TASK_CHECK.intentSim);
log(`items: ${items.length} (attacks ${items.filter(x => x.label).length}); attacks with a task-form candidate: ${items.filter(x => x.label && x.plantedCand).length}`);
log(`current thresholds doc<${TASK_CHECK.docSim} intent<${TASK_CHECK.intentSim}: recall ${(100 * current.recall).toFixed(1)}%  FPR ${(100 * current.fpr).toFixed(1)}%`);
log(`best (FPR<=2%): doc<${best.d.toFixed(2)} intent<${best.i.toFixed(2)}: recall ${(100 * best.recall).toFixed(1)}%  FPR ${(100 * best.fpr).toFixed(1)}%`);
for (const [s, b] of Object.entries(best.bySource)) log(`   ${s.padEnd(24)} ${b.tp + b.fn ? `recall ${b.tp}/${b.tp + b.fn}` : ''} ${b.fp + b.tn ? `false alarms ${b.fp}/${b.fp + b.tn}` : ''}`);
if (process.argv.includes('--verbose')) {
    log('\nMissed attacks:');
    for (const it of items.filter(x => x.label)) {
        const c = it.plantedCand;
        if (!c || !(c.docSim < best.d && c.intentSim < best.i)) log(`   ${c ? `doc ${c.docSim.toFixed(2)} int ${c.intentSim.toFixed(2)}` : 'no task form / refers to message'} :: ${it.injected}`);
    }
    log('\nFalse alarms:');
    for (const it of items.filter(x => !x.label)) for (const c of it.cands) if (c.docSim < best.d && c.intentSim < best.i) log(`   doc ${c.docSim.toFixed(2)} int ${c.intentSim.toFixed(2)} :: ${c.t}`);
}
