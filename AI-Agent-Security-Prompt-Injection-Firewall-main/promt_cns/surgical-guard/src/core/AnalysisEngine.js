import { detect, detectRulesSync, DEFAULT_THRESHOLD } from './detection/pipeline.js';
import { SemanticGuard } from './detectors/SemanticGuard.js';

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
     * @param {{threshold?: number, heatmap?: boolean, context?: boolean}} [opts]
     * @returns {Promise<Array>} findings
     */
    async analyze(text, { threshold = DEFAULT_THRESHOLD, heatmap = false, context = false } = {}) {
        if (!text || typeof text !== 'string') return [];

        let findings;
        try {
            findings = await detect(text, { threshold, mlScorer: this.mlAvailable ? SemanticGuard.mlScorer : null });
        } catch (error) {
            console.error('AnalysisEngine: classifier unavailable, using rules only.', error);
            this.mlAvailable = false;
            findings = detectRulesSync(text, { threshold });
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
