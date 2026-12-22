/**
 * Sentence-embedding models Surgical-Guard can run (all have a quantised ONNX build for
 * transformers.js and 384-dimensional output). The model in use is the one the trained
 * classifier head was trained on (META.embeddingModel in detection/model/injection-head.js),
 * so the head and the embeddings can never get out of step.
 *
 * In Node (training / evaluation) SG_EMBED_MODEL overrides it, which is how
 * eval/compare-models.mjs tries each candidate.
 */
import { META } from './detection/model/injection-head.js';

export const EMBEDDING_MODELS = {
    'Xenova/all-MiniLM-L6-v2': {
        label: 'all-MiniLM-L6-v2', languages: 'English', layers: 6, pooling: 'mean', prefix: '',
        // cosine similarity below which a page sentence is "unrelated to the user's goal"
        intentDriftSim: 0.35, contextMinSim: 0.15,
    },
    'Xenova/bge-small-en-v1.5': {
        label: 'bge-small-en-v1.5', languages: 'English', layers: 12, pooling: 'cls', prefix: '',
        intentDriftSim: 0.35, contextMinSim: 0.15,
    },
    'Xenova/multilingual-e5-small': {
        // e5 models expect a "query: " prefix; their cosine similarities sit in a narrow, high band
        label: 'multilingual-e5-small', languages: '~100 languages', layers: 12, pooling: 'mean', prefix: 'query: ',
        intentDriftSim: 0.35, contextMinSim: 0.15,
    },
    'Xenova/paraphrase-multilingual-MiniLM-L12-v2': {
        label: 'paraphrase-multilingual-MiniLM-L12-v2', languages: '50+ languages', layers: 12, pooling: 'mean', prefix: '',
        intentDriftSim: 0.35, contextMinSim: 0.15,
    },
};

export const DEFAULT_EMBEDDING_MODEL = 'Xenova/all-MiniLM-L6-v2';

const envModel = typeof process !== 'undefined' ? process.env?.SG_EMBED_MODEL : undefined;

export const ACTIVE_EMBEDDING_MODEL = envModel || META?.embeddingModel || DEFAULT_EMBEDDING_MODEL;

export function embeddingConfig(name = ACTIVE_EMBEDDING_MODEL) {
    const cfg = EMBEDDING_MODELS[name];
    if (!cfg) throw new Error(`Unknown embedding model "${name}". Known: ${Object.keys(EMBEDDING_MODELS).join(', ')}`);
    return { name, ...cfg };
}
