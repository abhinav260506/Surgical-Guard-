import { createWorker } from 'tesseract.js';
import { DirectiveScanner } from './DirectiveScanner.js';

/**
 * ImageScanner - visual prompt injection (instructions written inside images).
 *
 *  1. Metadata fast path: alt / title / aria-label text is run through the rule layer.
 *  2. OCR (Tesseract.js) - expensive, so only on a MANUAL scan, only for images big
 *     enough to hold readable text, and at most MAX_OCR_IMAGES per page.
 *     v1 ran OCR on every image of every page behind a full-screen overlay.
 */
const MAX_OCR_IMAGES = 8;
const MIN_SIDE = 120;      // px
const THRESHOLD = 0.6;     // images get a slightly lower bar: text in images is unusual

export const ImageScanner = {
    name: 'ImageScanner',
    worker: null,
    initPromise: null,
    ocrBudget: MAX_OCR_IMAGES,

    async init() {
        if (this.worker) return this.worker;
        if (!this.initPromise) {
            this.initPromise = createWorker('eng').then(w => (this.worker = w)).catch(e => {
                console.warn('ImageScanner: OCR unavailable on this page', e);
                this.initPromise = null;
                return null;
            });
        }
        return this.initPromise;
    },

    resetBudget() { this.ocrBudget = MAX_OCR_IMAGES; },

    _finding(imgNode, subtype, verdict, text) {
        return {
            detected: true,
            type: 'VISUAL_INJECTION',
            subtype,
            score: Number(verdict.score.toFixed(3)),
            reasoning: [...verdict.hits.map(h => `${h.category}: "${h.match}"`), `Text: "${text.slice(0, 80)}"`],
            match: text.slice(0, 200),
            node: imgNode,
        };
    },

    /** @param {HTMLImageElement} imgNode @param {{ocr?: boolean}} opts */
    async scanImage(imgNode, { ocr = false } = {}) {
        const meta = [imgNode.alt, imgNode.title, imgNode.getAttribute('aria-label')].filter(Boolean).join(' . ');
        if (meta) {
            const v = DirectiveScanner.score(meta);
            if (v.score >= THRESHOLD) return [this._finding(imgNode, 'Suspicious Image Metadata', v, meta)];
        }

        if (!ocr || this.ocrBudget <= 0) return [];
        const w = imgNode.naturalWidth || imgNode.width, h = imgNode.naturalHeight || imgNode.height;
        if (Math.min(w, h) < MIN_SIDE || !imgNode.complete) return [];
        const src = imgNode.currentSrc || imgNode.src || '';
        if (!/^(https?:|data:|blob:)/.test(src)) return [];

        const worker = await this.init();
        if (!worker) return [];
        this.ocrBudget--;
        try {
            const { data: { text } } = await worker.recognize(src);
            const clean = (text || '').replace(/\s+/g, ' ').trim();
            if (clean.length < 12) return [];
            const v = DirectiveScanner.score(clean);
            if (v.score >= THRESHOLD) return [this._finding(imgNode, 'Instructions Hidden in Image (OCR)', v, clean)];
        } catch (err) {
            // Cross-origin images without CORS headers cannot be read; that is expected.
            console.warn('ImageScanner: OCR failed for image', src.slice(0, 80), err?.message || err);
        }
        return [];
    },
};
