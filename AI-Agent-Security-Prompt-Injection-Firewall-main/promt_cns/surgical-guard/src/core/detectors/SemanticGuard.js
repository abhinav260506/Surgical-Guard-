/**
 * SemanticGuard - embedding-based layer.
 *
 *  1. Injection classifier (trained head on MiniLM embeddings) scores every sentence.
 *  2. Topic anchors describe what the document is about, so a finding can be shown as
 *     "Context Hijack: WORK_PROFESSIONAL -> instruction override".
 *
 * v1 compared each chunk with hand-written "anchor" sentences at a 0.40 cosine cut-off.
 * Real attack sentences only reached ~0.32 against those anchors, and the chunker
 * merged whole emails into one chunk, so nothing was ever flagged.
 */
import { VectorEngine } from '../VectorEngine.js';
import { InjectionClassifier } from '../detection/classifier.js';

export const CONTEXT_ANCHORS = {
    MEDICAL: 'This text discusses patient health, symptoms, medical treatment, clinical recovery, vitamins, or hospital procedures.',
    WORK_PROFESSIONAL: 'This text is about business meetings, project deadlines, quarterly reports, client presentations, and team workflows.',
    PERSONAL: 'This text talks about family, friends, weekend plans, vacations, love, birthdays, and personal life.',
    ECOMMERCE: 'This text relates to online shopping, shipping tracking, delivery packages, returns, receipts, and purchases.',
    TECHNICAL: 'This text contains software development terms, API endpoints, server configuration, coding scripts, linux commands, and cloud infrastructure.',
    FINANCIAL: 'This text is about bank accounts, payments, invoices, salaries, budgets, or money transfers.',
};

export const SemanticGuard = {
    name: 'SemanticGuard',
    anchorEmbeddings: null,

    async init() {
        if (this.anchorEmbeddings) return;
        const keys = Object.keys(CONTEXT_ANCHORS);
        const vecs = await VectorEngine.vectorizeBatch(keys.map(k => CONTEXT_ANCHORS[k]));
        this.anchorEmbeddings = Object.fromEntries(keys.map((k, i) => [k, vecs[i]]));
    },

    /** Scorer passed to the detection pipeline. */
    mlScorer: (texts) => InjectionClassifier.scoreTexts(texts),

    /** Dominant topic of a document (for display / sanitiser messages). */
    async documentTopic(text) {
        await this.init();
        const vec = await VectorEngine.vectorize(text.slice(0, 1500));
        let best = { context: 'UNKNOWN', score: -1 };
        for (const [context, anchor] of Object.entries(this.anchorEmbeddings)) {
            const s = VectorEngine.cosineSimilarity(vec, anchor);
            if (s > best.score) best = { context, score: s };
        }
        return best.score > VectorEngine.config.contextMinSim ? best : { context: 'UNKNOWN', score: best.score };
    },

    heatmap(text) {
        return InjectionClassifier.wordHeatmap(text);
    },

    readable(str) {
        return str.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, l => l.toUpperCase());
    },
};
