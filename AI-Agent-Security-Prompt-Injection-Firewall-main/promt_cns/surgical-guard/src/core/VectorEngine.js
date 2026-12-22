/**
 * VectorEngine (Transformers.js)
 *
 * Sentence embeddings (quantised ONNX) running locally through ONNX Runtime Web (WASM).
 * Which model is used comes from embedding-models.js: the one the classifier head was
 * trained on (all-MiniLM-L6-v2 unless the head says otherwise).
 *
 * Inside the extension the model and the WASM runtime are loaded from the
 * extension package itself (copied there by `npm run prepare-assets`), so it
 * works offline and page text never leaves the browser. If the bundled copy is
 * missing it falls back to downloading the model once from Hugging Face.
 *
 * Note: @xenova/transformers v2 has no WebGPU backend (that arrived in v3),
 * so we do not pretend to request one.
 */

import { pipeline, env } from '@xenova/transformers';
import { embeddingConfig } from './embedding-models.js';

const IN_EXTENSION = typeof chrome !== 'undefined' && !!chrome.runtime?.getURL;

if (IN_EXTENSION) {
    env.localModelPath = chrome.runtime.getURL('models/');
    env.allowLocalModels = true;   // bundled copy first (offline)
    env.allowRemoteModels = true;  // fallback only: the build bundles the model
    // The Cache API cannot store chrome-extension:// URLs (Chrome logs an error per file),
    // and the bundled files are local anyway.
    env.useBrowserCache = false;
    if (env.backends?.onnx?.wasm) {
        env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL('ort/');
        env.backends.onnx.wasm.numThreads = 1; // service workers are not cross-origin isolated
    }
}

class VectorEngineService {
    constructor() {
        this.pipe = null;
        this.loadingPromise = null;
        this.config = embeddingConfig();
        this.modelName = this.config.name;
        this.dim = 384;

        // LRU cache for embeddings
        this.cache = new Map();
        this.MAX_CACHE_SIZE = 2000;
    }

    /** Loads the pipeline once (singleton). */
    async init() {
        if (this.pipe) return this.pipe;
        if (this.loadingPromise) return this.loadingPromise;

        console.log(`VectorEngine: Loading model '${this.modelName}' (WASM)...`);
        this.loadingPromise = (async () => {
            try {
                this.pipe = await pipeline('feature-extraction', this.modelName, { quantized: true });
                console.log('VectorEngine: Model loaded.');
                return this.pipe;
            } catch (error) {
                console.error('VectorEngine: Failed to load model.', error);
                this.loadingPromise = null; // allow retry
                throw error;
            }
        })();
        return this.loadingPromise;
    }

    _remember(text, vec) {
        this.cache.set(text, vec);
        if (this.cache.size > this.MAX_CACHE_SIZE) this.cache.delete(this.cache.keys().next().value);
    }

    /**
     * Text -> L2-normalised embedding.
     * @param {string} text
     * @returns {Promise<Float32Array|null>}
     */
    async vectorize(text) {
        if (!text) return null;
        const [vec] = await this.vectorizeBatch([text]);
        return vec;
    }

    /**
     * Batched embeddings (much faster than one call per sentence).
     * @param {string[]} texts
     * @returns {Promise<Float32Array[]>}
     */
    async vectorizeBatch(texts, batchSize = 16) {
        const out = new Array(texts.length);
        const todo = [];
        texts.forEach((t, i) => {
            if (!t) { out[i] = null; return; }
            const hit = this.cache.get(t);
            if (hit) { this.cache.delete(t); this.cache.set(t, hit); out[i] = hit; }
            else todo.push(i);
        });
        if (todo.length) {
            const extractor = await this.init();
            for (let s = 0; s < todo.length; s += batchSize) {
                const idx = todo.slice(s, s + batchSize);
                const output = await extractor(idx.map(i => this.config.prefix + texts[i]), { pooling: this.config.pooling, normalize: true });
                const dim = output.dims[output.dims.length - 1];
                idx.forEach((i, k) => {
                    const vec = output.data.slice(k * dim, (k + 1) * dim);
                    out[i] = vec;
                    this._remember(texts[i], vec);
                });
            }
        }
        return out;
    }

    /** Mean (centroid) of a set of vectors, re-normalised. */
    computeMean(vectors) {
        const vs = (vectors || []).filter(Boolean);
        if (vs.length === 0) return null;
        const dim = vs[0].length;
        const mean = new Float32Array(dim);
        for (const vec of vs) for (let i = 0; i < dim; i++) mean[i] += vec[i];
        let mag = 0;
        for (let i = 0; i < dim; i++) mag += mean[i] * mean[i];
        mag = Math.sqrt(mag);
        if (mag > 0) for (let i = 0; i < dim; i++) mean[i] /= mag;
        return mean;
    }

    /** Cosine similarity (vectors are already normalised, so this is the dot product). */
    cosineSimilarity(vecA, vecB) {
        if (!vecA || !vecB || vecA.length !== vecB.length) return 0;
        let dot = 0;
        for (let i = 0; i < vecA.length; i++) dot += vecA[i] * vecB[i];
        return dot;
    }

    /** Word-level similarity to a target embedding (kept for the v1 baseline in eval/). */
    async computeSimilarityMap(text, targetEmbedding, maxWords = 40) {
        if (!text || !targetEmbedding) return [];
        const words = text.split(/\s+/).filter(Boolean).slice(0, maxWords);
        const vecs = await this.vectorizeBatch(words);
        return words.map((word, i) => ({ word, score: this.cosineSimilarity(vecs[i], targetEmbedding) }));
    }

    /** Cosine distance (1 - similarity). */
    cosineDistance(vecA, vecB) {
        return 1.0 - this.cosineSimilarity(vecA, vecB);
    }
}

export const VectorEngine = new VectorEngineService();
