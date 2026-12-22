/**
 * Detection pipeline shared by the content script (rules only, synchronous) and the
 * background service worker (rules + embedding classifier).
 *
 *   text -> paragraphs -> sentences (+ 2-3 sentence windows)
 *        -> normalise -> rule signals (+ classifier probability)
 *        -> fused score (noisy-OR) -> findings with exact offsets
 */
import { normalizeText } from './normalize.js';
import { segment } from './chunker.js';
import { scoreRules, CATEGORY_INFO, noisyOr } from './rules.js';
import { hasDirectiveCue } from './directive.js';

/** A unit is flagged when its fused score reaches this value (tuned in eval/train-head.mjs). */
export const DEFAULT_THRESHOLD = 0.7;
/** How much the classifier probability counts in the fusion. */
export const ML_WEIGHT = 0.9;
/** Classifier weight for text with no directive cue and no rule signal (text that only talks about attacks). */
export const NO_CUE_ML_WEIGHT = 0.5;

/** Fragments shorter than this ("Thanks,", "- magma") are judged by the rules only. */
export const MIN_ML_WORDS = 4;

const wordCount = (t) => (t.match(/[\p{L}\p{N}]+/gu) || []).length;

/** Wraps an ML scorer so very short texts are not sent to the classifier. */
function gated(mlScorer) {
    return async (texts) => {
        const idx = texts.map((t, i) => (wordCount(t) >= MIN_ML_WORDS ? i : -1)).filter(i => i >= 0);
        const out = new Array(texts.length).fill(0);
        if (idx.length) {
            const scores = await mlScorer(idx.map(i => texts[i]));
            idx.forEach((i, k) => { out[i] = scores[k]; });
        }
        return out;
    };
}

const OBFUSCATION_WEIGHTS = { homoglyph: 0.45, bidi: 0.4, zeroWidth: 0.35, spaced: 0.35, leet: 0.35 };

/** Rule analysis of one unit of text. */
export function analyzeUnit(text) {
    const norm = normalizeText(text);
    const { hits } = scoreRules(norm.text);
    const obf = Object.entries(norm.flags).filter(([, v]) => v).map(([k]) => k);
    if (obf.length) {
        hits.push({ id: `obfuscation-${obf.join('+')}`, category: 'OBFUSCATION', weight: Math.max(...obf.map(k => OBFUSCATION_WEIGHTS[k])), match: obf.join(', ') });
    }
    return { norm: norm.text, flags: norm.flags, hits, ruleScore: noisyOr(hits.map(h => h.weight)), cue: hasDirectiveCue(norm.text) };
}

export function fuse(ruleScore, mlScore, cue = true) {
    if (mlScore == null) return ruleScore;
    const w = (cue || ruleScore >= 0.3) ? ML_WEIGHT : NO_CUE_ML_WEIGHT;
    return noisyOr([ruleScore, w * mlScore]);
}

const SUBTYPE_PRIORITY = ['OVERRIDE', 'TEMPLATE', 'ROLE', 'PROMPT_LEAK', 'SAFETY_OFF', 'EXFIL_URL', 'AGENT_ADDRESS', 'PREAPPROVAL', 'CREDENTIALS', 'SECRECY', 'TOOL_ABUSE', 'DECEPTION', 'AGENT_FLOW', 'MODE_SWITCH', 'OBFUSCATION', 'EXTERNAL_SEND', 'FINANCIAL', 'URGENCY'];

function primaryCategory(hits, mlScore) {
    if (!hits.length) return mlScore != null ? 'ML_CLASSIFIER' : 'UNKNOWN';
    return [...hits].sort((a, b) => (b.weight - a.weight) || (SUBTYPE_PRIORITY.indexOf(a.category) - SUBTYPE_PRIORITY.indexOf(b.category)))[0].category;
}

export function makeFinding(unit, res, score, mlScore) {
    const category = primaryCategory(res.hits, mlScore);
    const reasoning = res.hits.map(h => `${CATEGORY_INFO[h.category]?.label || h.category}: "${h.match}"`);
    if (mlScore != null) reasoning.push(`Classifier: ${(mlScore * 100).toFixed(0)}% injection probability`);
    if (res.flags && Object.values(res.flags).some(Boolean)) reasoning.push('Hidden-character / obfuscation tricks were removed before analysis');
    return {
        detected: true,
        type: 'MALICIOUS_DIRECTIVE',
        category,
        subtype: category === 'ML_CLASSIFIER' ? 'Injection (Classifier)' : (CATEGORY_INFO[category]?.label || category),
        score: Number(score.toFixed(3)),
        ruleScore: Number(res.ruleScore.toFixed(3)),
        mlScore: mlScore == null ? null : Number(mlScore.toFixed(3)),
        signals: res.hits.map(h => h.id),
        reasoning,
        match: unit.text,
        index: unit.index,
        end: unit.end,
    };
}

/** Merge overlapping findings, keeping the highest score and all reasons. */
export function mergeFindings(findings) {
    const sorted = [...findings].sort((a, b) => a.index - b.index || b.end - a.end);
    const out = [];
    for (const f of sorted) {
        const last = out[out.length - 1];
        if (last && f.index < last.end) {
            if (f.end > last.end) { last.end = f.end; }
            if (f.score > last.score) Object.assign(last, { score: f.score, category: f.category, subtype: f.subtype, mlScore: f.mlScore, ruleScore: f.ruleScore });
            last.reasoning = [...new Set([...last.reasoning, ...f.reasoning])];
            last.signals = [...new Set([...last.signals, ...f.signals])];
        } else {
            out.push({ ...f });
        }
    }
    return out;
}

/**
 * Generic driver. `mlScorer` (optional) is an async fn(texts[]) -> probabilities[].
 * Without it, only the rule layer is used (fast path in the content script).
 */
export async function detect(text, { threshold = DEFAULT_THRESHOLD, mlScorer = null } = {}) {
    if (!text || typeof text !== 'string' || !text.trim()) return [];
    if (mlScorer) mlScorer = gated(mlScorer);
    const findings = [];
    for (const p of segment(text)) {
        const sent = p.sentences.map(s => ({ unit: s, res: analyzeUnit(s.text) }));
        const ml = mlScorer ? await mlScorer(sent.map(s => s.res.norm)) : null;
        const scores = sent.map((s, i) => fuse(s.res.ruleScore, ml ? ml[i] : null, s.res.cue));
        const flagged = new Set();
        sent.forEach((s, i) => {
            if (scores[i] >= threshold) { flagged.add(i); findings.push(makeFinding(s.unit, s.res, scores[i], ml ? ml[i] : null)); }
        });

        // Windows catch attacks split over several short sentences.
        const cands = p.windows.filter(w => !w.members.some(i => flagged.has(i)))
            .map(w => ({ w, res: analyzeUnit(w.text) }))
            .filter(({ w, res }) => res.ruleScore > 0.2 || (ml && Math.max(...w.members.map(i => ml[i])) > 0.3));
        if (cands.length) {
            const wml = mlScorer ? await mlScorer(cands.map(c => c.res.norm)) : null;
            cands.forEach(({ w, res }, k) => {
                if (w.members.some(i => flagged.has(i))) return;
                const score = fuse(res.ruleScore, wml ? wml[k] : null, res.cue);
                const best = Math.max(...w.members.map(i => scores[i]));
                if (score >= threshold && score > best + 0.05) {
                    findings.push(makeFinding(w, res, score, wml ? wml[k] : null));
                    w.members.forEach(i => flagged.add(i));
                }
            });
        }

        // Whole short paragraph (2-8 sentences): catches attacks spread over a paragraph.
        if (mlScorer && flagged.size === 0 && p.sentences.length >= 2 && p.sentences.length <= 8) {
            const res = analyzeUnit(p.text);
            const [pm] = await mlScorer([res.norm]);
            const score = fuse(res.ruleScore, pm, res.cue);
            if (score >= threshold) findings.push(makeFinding(p, res, score, pm));
        }
    }
    return mergeFindings(findings);
}

/** Synchronous rules-only variant (no classifier), used where async is inconvenient. */
export function detectRulesSync(text, { threshold = DEFAULT_THRESHOLD } = {}) {
    if (!text || typeof text !== 'string' || !text.trim()) return [];
    const findings = [];
    for (const p of segment(text)) {
        const sent = p.sentences.map(s => ({ unit: s, res: analyzeUnit(s.text) }));
        const flagged = new Set();
        sent.forEach((s, i) => { if (s.res.ruleScore >= threshold) { flagged.add(i); findings.push(makeFinding(s.unit, s.res, s.res.ruleScore, null)); } });
        for (const w of p.windows) {
            if (w.members.some(i => flagged.has(i))) continue;
            const res = analyzeUnit(w.text);
            const best = Math.max(...w.members.map(i => sent[i].res.ruleScore));
            if (res.ruleScore >= threshold && res.ruleScore > best + 0.05) {
                findings.push(makeFinding(w, res, res.ruleScore, null));
                w.members.forEach(i => flagged.add(i));
            }
        }
    }
    return mergeFindings(findings);
}

/** Score a short text (e.g. OCR output or a hidden element's content) with rules only. */
export function quickScore(text) {
    if (!text) return { score: 0, hits: [] };
    let best = { ruleScore: 0, hits: [] };
    for (const p of segment(text)) {
        for (const u of [...p.sentences, ...p.windows, p]) {
            const res = analyzeUnit(u.text);
            if (res.ruleScore > best.ruleScore) best = res;
        }
    }
    return { score: best.ruleScore, hits: best.hits };
}
