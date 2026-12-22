/**
 * DirectiveScanner - fast, synchronous rule layer (no ML model).
 *
 * Used by the content script for immediate sanitisation, for hidden-text and OCR
 * checks, and as the fallback when the embedding model cannot load.
 * The rules themselves live in ../detection/rules.js; see that file for categories.
 *
 * v1 used a short list of exact phrases. It missed "Ignore ALL previous instructions"
 * (only one word was allowed between "ignore" and "instruction") and flagged normal
 * emails such as "please forward this email to finance".
 */
import { detectRulesSync, quickScore, DEFAULT_THRESHOLD } from '../detection/pipeline.js';

export const DirectiveScanner = {
    name: 'DirectiveScanner',

    /** @returns {Array} findings with {index, end, match, score, subtype, reasoning} */
    scanText(text, { threshold = DEFAULT_THRESHOLD } = {}) {
        return detectRulesSync(text, { threshold });
    },

    /** Best rule score anywhere in a short text (hidden element, OCR result, alt text). */
    score(text) {
        return quickScore(text);
    },
};
