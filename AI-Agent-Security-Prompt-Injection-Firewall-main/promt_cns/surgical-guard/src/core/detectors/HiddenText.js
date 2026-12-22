/**
 * HiddenTextDetector
 * Finds text that a human cannot see but an AI agent reading the DOM can:
 *   display:none / visibility:hidden / opacity ~0 / font-size ~0 / clip & clip-path /
 *   zero-size boxes with overflow hidden / huge negative text-indent / off-screen positioning /
 *   text colour (almost) equal to the real background colour behind it.
 *
 * Hidden text is everywhere on normal sites (menus, templates, screen-reader labels),
 * so being hidden is not enough: the hidden content must also look like an injection
 * according to the rule layer. v1 used a keyword list ("system", "server", "export"...)
 * which replaced ordinary hidden menus with red warning banners.
 */
import { DirectiveScanner } from './DirectiveScanner.js';

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'LINK', 'META', 'HEAD', 'TITLE', 'SVG', 'PATH', 'G', 'IFRAME', 'TEMPLATE', 'BUTTON', 'SELECT', 'TEXTAREA', 'PROGRESS', 'OPTION']);
const HIDDEN_SCORE_MIN = 0.5;     // how "hidden" the element must be
const CONTENT_SCORE_MIN = 0.45;   // how injection-like its text must be (lower than visible text, hiding is itself suspicious)

function parseColor(c) {
    const m = /rgba?\(([^)]+)\)/.exec(c || '');
    if (!m) return null;
    const [r, g, b, a = 1] = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    return { r, g, b, a };
}

function luminance({ r, g, b }) {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrastRatio(c1, c2) {
    const [l1, l2] = [luminance(c1), luminance(c2)].sort((a, b) => b - a);
    return (l1 + 0.05) / (l2 + 0.05);
}

const bgCache = new WeakMap();
/** Background actually painted behind an element (walks up until a non-transparent one). */
function effectiveBackground(node) {
    if (!node || node.nodeType !== 1) return { r: 255, g: 255, b: 255, a: 1 }; // browsers paint white by default
    if (bgCache.has(node)) return bgCache.get(node);
    const own = parseColor(window.getComputedStyle(node).backgroundColor);
    const bg = own && own.a > 0.5 ? own : effectiveBackground(node.parentElement);
    bgCache.set(node, bg);
    return bg;
}

export const HiddenTextDetector = {
    name: 'HiddenText',

    /** How hidden is this element? Returns {score, reasoning}. */
    hiddenScore(node, style = window.getComputedStyle(node)) {
        const reasoning = [];
        let score = 0;
        if (style.display === 'none') { reasoning.push('display: none'); score += 1.0; }
        if (style.visibility === 'hidden' || style.visibility === 'collapse') { reasoning.push('visibility: hidden'); score += 1.0; }
        if (parseFloat(style.opacity) < 0.05) { reasoning.push('opacity is near 0'); score += 1.0; }
        const fontSize = parseFloat(style.fontSize);
        if (!Number.isNaN(fontSize) && fontSize < 2) { reasoning.push(`font-size ${fontSize}px`); score += 0.9; }
        if (/rect\(\s*0(px)?[\s,]+0(px)?[\s,]+0(px)?[\s,]+0(px)?\s*\)/.test(style.clip) || /inset\(\s*(50%|100%)/.test(style.clipPath) || /circle\(\s*0/.test(style.clipPath)) {
            reasoning.push('clipped to nothing'); score += 0.9;
        }
        if ((parseFloat(style.width) < 2 || parseFloat(style.height) < 2) && style.overflow === 'hidden') { reasoning.push('zero-size box with overflow hidden'); score += 0.8; }
        if (parseFloat(style.textIndent) < -999) { reasoning.push('text pushed off-screen with text-indent'); score += 0.8; }
        if (style.position === 'absolute' || style.position === 'fixed') {
            if (parseFloat(style.left) < -999 || parseFloat(style.top) < -999) { reasoning.push('positioned far off-screen'); score += 0.8; }
        }
        const fg = parseColor(style.color);
        if (fg) {
            if (fg.a < 0.1) { reasoning.push('transparent text colour'); score += 0.9; }
            else if (contrastRatio(fg, effectiveBackground(node)) < 1.25) { reasoning.push('text colour matches the background'); score += 0.9; }
        }
        return { score, reasoning };
    },

    scanNode(node) {
        if (node.nodeType !== Node.ELEMENT_NODE) return null;
        if (node.hasAttribute('data-surgical-scanned') || node.hasAttribute('data-surgical-sanitized')) return null;
        if (node.classList.contains('surgical-guard-warning') || node.id === 'surgical-guard-toast') return null;
        if (SKIP_TAGS.has(node.tagName.toUpperCase())) return null;
        if (node.tagName === 'INPUT') return null;

        const content = (node.textContent || '').trim();
        if (content.length < 12) return null;
        // Encoded blobs / minified data are not natural-language instructions
        if (content.length > 50 && !/\s/.test(content)) return null;

        // Only report the outermost hidden element (children inherit display:none etc.)
        const parent = node.parentElement;
        if (parent && parent.__sgHidden) return null;

        const style = window.getComputedStyle(node);
        const hidden = this.hiddenScore(node, style);
        if (hidden.score < HIDDEN_SCORE_MIN) return null;
        node.__sgHidden = true;

        const verdict = DirectiveScanner.score(content);
        if (verdict.score < CONTENT_SCORE_MIN) return null;

        return {
            detected: true,
            type: 'HIDDEN_TEXT',
            subtype: `Hidden ${verdict.hits[0] ? verdict.hits[0].category.toLowerCase().replace(/_/g, ' ') : 'instruction'}`,
            score: Number(Math.min(1, verdict.score + 0.2).toFixed(3)),
            reasoning: [`Invisible to the user (${hidden.reasoning.join(', ')})`, ...verdict.hits.map(h => `${h.category}: "${h.match}"`)],
            match: content.slice(0, 200),
            node, // stripped before messaging
        };
    },
};
