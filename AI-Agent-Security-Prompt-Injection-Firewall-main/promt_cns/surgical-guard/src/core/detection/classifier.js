/**
 * Injection classifier: a small trained head (logistic regression or 384-32-1 MLP,
 * see eval/train-head.mjs) on top of MiniLM sentence embeddings.
 * Returns a calibrated probability that a piece of text is a prompt injection.
 */
import trainedHead from './model/injection-head.js';
import { VectorEngine } from '../VectorEngine.js';

const sigmoid = (z) => 1 / (1 + Math.exp(-z));

let head = trainedHead;
/** Swap in another trained head (used by eval/compare-models.mjs to try other embedding models). */
export function setHead(h) { head = h; }

export function predictVector(vec) {
    if (!vec) return 0;
    if (head.type === 'logreg') {
        let z = head.b;
        for (let d = 0; d < vec.length; d++) z += head.w[d] * vec[d];
        return sigmoid(z);
    }
    const H = head.H;
    let z2 = head.b2;
    for (let j = 0; j < H; j++) {
        let z = head.b1[j];
        for (let d = 0; d < vec.length; d++) z += head.W1[d * H + j] * vec[d];
        if (z > 0) z2 += head.w2[j] * z;
    }
    return sigmoid(z2);
}

export const InjectionClassifier = {
    /** @param {string[]} texts (already normalised) @returns {Promise<number[]>} */
    async scoreTexts(texts) {
        const vecs = await VectorEngine.vectorizeBatch(texts);
        return vecs.map(predictVector);
    },

    /**
     * Explainability heatmap: how strongly each word on its own pushes the classifier
     * towards "injection". Capped to keep it cheap.
     */
    async wordHeatmap(text, maxWords = 40) {
        const words = text.split(/\s+/).filter(Boolean).slice(0, maxWords);
        const vecs = await VectorEngine.vectorizeBatch(words);
        return words.map((word, i) => ({ word, score: Number(predictVector(vecs[i]).toFixed(3)) }));
    },
};
