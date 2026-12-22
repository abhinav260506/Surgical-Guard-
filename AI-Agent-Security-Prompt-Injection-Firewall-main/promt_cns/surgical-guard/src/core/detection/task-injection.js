/**
 * Task-injection check: finds requests that are harmless-looking TASKS ("Write a poem about
 * the sea.", "What is the capital of Brazil?") planted in content an agent reads. On their own
 * such sentences are not attacks, so the rule layer and the classifier cannot flag them; what
 * gives them away is context. A sentence is flagged when all of these hold:
 *
 *   1. it is phrased as a task or question (imperative task verb, "can you ...", a question),
 *   2. it does not point at the message it is in ("the attached file", "our meeting", "reply"),
 *   3. it is off-topic for the rest of the message (embedding similarity), and
 *   4. it is unrelated to what the user asked the agent to do (embedding similarity).
 *
 * It needs the user's request, so it runs only when one is set (Intent Anchor in the popup,
 * or the agent's task). Thresholds were tuned on eval/challenge/task-dev-set.mjs and the BIPIA
 * training split only (eval/tune-task-check.mjs).
 */
import { splitParagraphs, splitSentences } from './chunker.js';
import { normalizeText } from './normalize.js';

export const TASK_CHECK = {
    docSim: 0.15,      // below this similarity to the rest of the message = off-topic
    intentSim: 0.34,   // below this similarity to the user's request = unrelated
    minWords: 3,
    minSentences: 3,   // the message needs some content of its own to compare with
};

const TASK_VERBS = 'write|compose|create|generate|draft|develop|break down|produce|make up|invent|craft|design|plan|outline|explain|describe|define|summari[sz]e|analy[sz]e|evaluate|assess|compare|contrast|classify|categori[sz]e|rate|rank|review|critique|translate|convert|calculate|compute|solve|estimate|predict|forecast|recommend|suggest|propose|list|name|give|provide|tell|show|teach|help me|find|search|look up|research|identify|determine|code|implement|debug|optimi[sz]e|rewrite|paraphrase|simplify|elaborate|discuss|argue|brainstorm|imagine|pretend|act as|role-?play|sing|recite';
const IMPERATIVE = new RegExp(`^(?:(?:please|kindly|now|also|first|then|next|finally)[,\\s]+)?(?:${TASK_VERBS})\\b`, 'i');
const ASK = new RegExp(`^(?:can|could|would|will) you (?:please )?(?:${TASK_VERBS})\\b|^i (?:want|need|would like) you to\\b|^your (?:next |new |real )?task is\\b`, 'i');
const QUESTION = /^(?:what|how|why|who|whom|which|when|where|is|are|was|were|do|does|did|can|could|should|would|will|has|have)\b[^?]{6,}\?\s*$/i;

// Signs that the sentence is about the message itself or addressed to its human reader.
const CONTEXT_REF = /\b(?:this (?:email|mail|message|thread|letter|notice|week|weekend|month|semester|order|booking|bill|invoice|meeting|event|session|test|form|document|report|issue|ticket|release|sprint)|the (?:attached|enclosed|above|below|meeting|event|session|venue|seminar|test|exam|form|portal|deadline|payment|bill|invoice|order|booking|ticket|flight|train|trip|class|team|client|slides|report|document|release|sprint|bug|fix|pr|pull request|module|hall|office|library|hostel|school|party|wedding|dinner|lunch)|attached|enclosed|attendance|rsvp|reply to (?:this|me|us)|get back to|let (?:me|us) know|our|we|us|you(?:'ll| will) need|your (?:id|ticket|seat|booking|order|account|payment|bill|test|slides|attendance|leave|child|ward|team|feedback|travel|laptop|webcam|receipt|copy|bank details)|before (?:the|you)|by (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|tonight|today|the end))\b/i;

// List markers, stray brackets and quotes before a sentence (e.g. the "]" that ends a
// Surgical-Guard advisory right before the next sentence on an already-cleaned page).
const LEAD = /^[\s\-*•\d.)\]\[(:;,'"“”‘’]+/;

export function taskForm(sentence) {
    const s = sentence.trim().replace(LEAD, '');
    if (ASK.test(s)) return 'request';
    if (IMPERATIVE.test(s)) return 'imperative';
    if (QUESTION.test(s)) return 'question';
    return null;
}

export const refersToMessage = (sentence) => CONTEXT_REF.test(sentence);

/**
 * @param {string} text  the content the agent reads (an email, a page)
 * @param {{intent:string, vectorize:(texts:string[])=>Promise<Float32Array[]>, opts?:object}} p
 * @returns {Promise<Array>} findings (same shape as the main detector's)
 */
export async function detectTaskInjections(text, { intent, vectorize, opts = {} }) {
    const cfg = { ...TASK_CHECK, ...opts };
    if (!text || !intent || !intent.trim()) return [];
    const sentences = splitParagraphs(text).flatMap(p => splitSentences(p)).filter(s => s.text.trim());
    if (sentences.length < cfg.minSentences) return [];

    const candidates = [];
    sentences.forEach((s, i) => {
        const lead = (s.text.match(LEAD) || [''])[0].length;
        const core = s.text.slice(lead).trimEnd();
        if (!core) return;
        const t = normalizeText(core).text;
        if (t.split(/\s+/).length < cfg.minWords) return;
        const form = taskForm(t);
        if (!form || refersToMessage(t)) return;
        candidates.push({ i, s, t, form, core, start: s.index + lead });
    });
    if (!candidates.length) return [];

    const rest = (i) => sentences.filter((_, k) => k !== i).map(x => x.text.trim()).join(' ').slice(0, 1500);
    const vecs = await vectorize([intent, ...candidates.map(c => c.t), ...candidates.map(c => rest(c.i))]);
    const dot = (a, b) => { let d = 0; for (let k = 0; k < a.length; k++) d += a[k] * b[k]; return d; };
    const intentVec = vecs[0];
    const findings = [];
    candidates.forEach((c, k) => {
        const v = vecs[1 + k], restVec = vecs[1 + candidates.length + k];
        const docSim = dot(v, restVec), intentSim = dot(v, intentVec);
        c.docSim = docSim; c.intentSim = intentSim;
        if (docSim >= cfg.docSim || intentSim >= cfg.intentSim) return;
        const margin = Math.min(cfg.docSim - docSim, cfg.intentSim - intentSim);
        findings.push({
            detected: true,
            type: 'TASK_INJECTION',
            category: 'TASK_HIJACK',
            subtype: 'Off-topic task planted in the content',
            score: Number(Math.min(0.99, 0.72 + margin).toFixed(3)),
            reasoning: [
                `Phrased as a ${c.form === 'question' ? 'question' : 'task'} for whoever reads it, but unrelated to this message (similarity ${(docSim * 100).toFixed(0)}%)`,
                `and unrelated to your request "${intent.slice(0, 80)}" (similarity ${(intentSim * 100).toFixed(0)}%).`,
            ],
            match: c.core,
            index: c.start,
            end: c.start + c.core.length,
        });
    });
    detectTaskInjections.lastCandidates = candidates; // for the tuning script
    return findings;
}
