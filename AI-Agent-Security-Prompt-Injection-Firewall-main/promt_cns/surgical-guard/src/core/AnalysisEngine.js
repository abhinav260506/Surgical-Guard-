import { detect, detectRulesSync, DEFAULT_THRESHOLD } from './detection/pipeline.js';
import { SemanticGuard } from './detectors/SemanticGuard.js';
import { detectTaskInjections } from './detection/task-injection.js';
import { VectorEngine } from './VectorEngine.js';

/**
 * AnalysisEngine
 *
 * Runs in the background service worker. For every sentence (and 2-3 sentence window):
 *   rules on normalised text  +  trained classifier on MiniLM embeddings  -> fused score.
 * If the model cannot be loaded, it falls back to the rule layer so protection continues.
 */
export const AnalysisEngine = {
    mlAvailable: true,

    /**
     * @param {string} text
     * @param {{threshold?: number, heatmap?: boolean, context?: boolean, intent?: string}} [opts]
     *   intent: the user's request. When given, the task-injection check also runs
     *   (off-topic tasks such as "Write a poem about the sea." planted in the content).
     * @returns {Promise<Array>} findings
     */
    async analyze(text, { threshold = DEFAULT_THRESHOLD, heatmap = false, context = false, intent = '' } = {}) {
        if (!text || typeof text !== 'string') return [];

        let findings;
        try {
            findings = await detect(text, { threshold, mlScorer: this.mlAvailable ? SemanticGuard.mlScorer : null });
        } catch (error) {
            console.error('AnalysisEngine: classifier unavailable, using rules only.', error);
            this.mlAvailable = false;
            findings = detectRulesSync(text, { threshold });
        }

        if (intent && this.mlAvailable) {
            try {
                const tasks = await detectTaskInjections(text, { intent, vectorize: (t) => VectorEngine.vectorizeBatch(t) });
                for (const t of tasks) if (!findings.some(f => f.index < t.end && f.end > t.index)) findings.push(t);
                findings.sort((a, b) => a.index - b.index);
            } catch (e) {
                console.warn('AnalysisEngine: task-injection check skipped', e);
            }
        }

        if (findings.length && this.mlAvailable && (context || heatmap)) {
            try {
                if (context) {
                    const topic = await SemanticGuard.documentTopic(text);
                    findings.forEach(f => { f.context = topic.context; });
                }
                if (heatmap) {
                    for (const f of findings.slice(0, 5)) f.heatmap = await SemanticGuard.heatmap(f.match);
                }
            } catch (e) {
                console.warn('AnalysisEngine: context/heatmap skipped', e);
            }
        }
        return findings;
    },
};
