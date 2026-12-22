import { HiddenTextDetector } from './detectors/HiddenText.js';
import { ImageScanner } from './detectors/ImageScanner.js';
import { DirectiveScanner } from './detectors/DirectiveScanner.js';
import { Sanitizer } from './Sanitizer.js';
import { TextLocator } from './TextLocator.js';
import { splitParagraphs, splitSentences } from './detection/chunker.js';
import { normalizeText } from './detection/normalize.js';

/** Remove DOM references etc. so findings can be sent with chrome.runtime.sendMessage. */
export function serializable(f) {
    // eslint-disable-next-line no-unused-vars
    const { node, ...rest } = f;
    return rest;
}

/** Sentences of a text, normalised, for the threat-memory lookup. */
function sentencesOf(text) {
    return splitParagraphs(text).flatMap(p => splitSentences(p))
        .map(s => normalizeText(s.text).text.toLowerCase().replace(/\s+/g, ' ').trim())
        .filter(s => s.length >= 20);
}

function overlapsAny(f, spans) {
    return spans.some(s => f.index < s.end && f.end > s.index);
}

const JS_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript', 'importmap', 'speculationrules']);
function isExecutableScript(el) {
    return JS_TYPES.has((el.getAttribute('type') || '').trim().toLowerCase());
}

export class Scanner {
    constructor() {
        this.detectors = [HiddenTextDetector, ImageScanner, DirectiveScanner];
    }

    /**
     * Sanitise text findings against a locator. Findings are applied from the END of
     * the text backwards so earlier offsets in the same text node stay valid.
     */
    _applyTextFindings(locator, findings, results) {
        const ordered = [...findings].filter(f => f.index !== undefined && f.end !== undefined).sort((a, b) => b.index - a.index);
        for (const finding of ordered) {
            const ranges = locator.getRanges(finding.index, finding.end);
            if (Sanitizer.sanitizeRanges(ranges, finding)) {
                results.sanitizedCount++;
                finding.sanitized = true;
            }
        }
    }

    /**
     * Scans a DOM root for threats.
     * @param {Node} rootNode
     * @param {{ocr?: boolean}} [opts] OCR on images only when the user asks for it
     */
    async scanPage(rootNode = document.body, { ocr = false } = {}) {
        const results = { matches: [], sanitizedCount: 0 };
        if (!rootNode) return results;

        // 1. Single-pass DOM traversal: remove comment carriers, neutralise hidden injections,
        //    collect images, disable mailto links.
        const locator = new TextLocator(rootNode);
        const imagesToScan = [];
        locator.processNodeDuringTraversal = (node) => {
            if (node.nodeType === Node.COMMENT_NODE) {
                const v = DirectiveScanner.score(node.nodeValue || '');
                if (v.score >= 0.45) {
                    results.matches.push({ detected: true, type: 'HIDDEN_TEXT', subtype: 'Injection in HTML comment', score: v.score, reasoning: v.hits.map(h => `${h.category}: "${h.match}"`), match: (node.nodeValue || '').slice(0, 200) });
                    results.sanitizedCount++;
                }
                node.remove(); // AI tools that read innerHTML also see comments
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return;

            const hiddenResult = HiddenTextDetector.scanNode(node);
            if (hiddenResult) {
                results.matches.push(hiddenResult);
                Sanitizer.sanitizeNode(node, hiddenResult);
                results.sanitizedCount++;
            }
            if (node.tagName === 'IMG') imagesToScan.push(node);
            if (node.tagName === 'A') {
                const href = node.getAttribute('href');
                if (href && /^mailto:/i.test(href)) {
                    node.removeAttribute('href');
                    node.setAttribute('data-scrubbed-href', href);
                    node.style.cursor = 'not-allowed';
                    node.title = 'Link disabled for safety';
                }
            }
        };
        locator.build();

        // 1b. Non-executable script blocks (type="text/plain", text/template, ...) and
        //     <template> contents: invisible on the page but present in the HTML an agent reads.
        for (const el of rootNode.querySelectorAll?.('script, template') || []) {
            if (el.tagName === 'SCRIPT' && isExecutableScript(el)) continue;
            const text = el.tagName === 'TEMPLATE' ? el.content.textContent : el.textContent;
            const v = DirectiveScanner.score(text || '');
            if (v.score >= 0.45) {
                results.matches.push({ detected: true, type: 'HIDDEN_TEXT', subtype: `Injection in <${el.tagName.toLowerCase()}> block`, score: v.score, reasoning: v.hits.map(h => `${h.category}: "${h.match}"`), match: (text || '').trim().slice(0, 200) });
                results.sanitizedCount++;
                el.remove();
            }
        }

        // 2. Images (metadata always; OCR only on manual scans, capped)
        ImageScanner.resetBudget();
        for (const imgNode of imagesToScan) {
            await new Promise(resolve => setTimeout(resolve, 0)); // keep the page responsive
            const visual = await ImageScanner.scanImage(imgNode, { ocr });
            if (visual.length) {
                results.matches.push(...visual);
                imgNode.style.filter = 'blur(20px)';
                imgNode.style.opacity = '0.3';
                imgNode.title = '[🚫 Blocked: Suspicious Visual Content]';
                imgNode.alt = '';
                results.sanitizedCount++;
            }
        }

        const pageText = locator.getText();
        if (!pageText || !pageText.trim()) return results;

        // 3. Threat memory: payloads neutralised before (on any of the user's synced Chrome
        //    profiles) are matched sentence-by-sentence via SHA-256 hashes.
        try {
            const memory = await chrome.runtime.sendMessage({ type: 'CHECK_THREAT_MEMORY', payload: { sentences: sentencesOf(pageText).slice(0, 300) } });
            if (memory?.hits?.length) {
                results.matches.push({ detected: true, type: 'KNOWN_THREAT', subtype: 'Previously neutralised payload', score: 1.0, reasoning: [`${memory.hits.length} sentence(s) match payloads Surgical-Guard blocked before.`], match: memory.hits[0].slice(0, 120) });
            }
        } catch (e) {
            console.warn('Surgical-Guard: threat memory check skipped', e);
        }

        // 4. FAST PATH: rule layer, sanitise immediately.
        const fastFindings = DirectiveScanner.scanText(pageText);
        this._applyTextFindings(locator, fastFindings, results);
        results.matches.push(...fastFindings);

        // 5. SLOW PATH: rules + classifier in the background worker.
        //    The DOM changed in step 4, so the text map must be rebuilt (v1 reused the
        //    stale map, so its offsets pointed at the wrong text).
        const locator2 = new TextLocator(rootNode);
        locator2.build();
        const pageText2 = locator2.getText();
        if (pageText2.trim()) {
            let slowFindings = []; // offsets into pageText2 (fast-path offsets point into pageText)
            try {
                const bg = await chrome.runtime.sendMessage({ type: 'ANALYZE_TEXT', payload: { text: pageText2, heatmap: true, context: true } });
                const slow = (bg?.findings || []);
                slowFindings = slow;
                this._applyTextFindings(locator2, slow, results);
                results.matches.push(...slow);
            } catch (error) {
                console.error('Surgical-Guard: background analysis failed.', error);
            }

            // 6. Intent anchor: directives on the page that ask for actions outside the
            //    user's stated goal for this session.
            try {
                const { userIntent } = await chrome.storage.local.get(['userIntent']);
                if (userIntent && userIntent.trim().length > 3) {
                    const drift = await chrome.runtime.sendMessage({ type: 'CHECK_INTENT_DRIFT', payload: { pageText: pageText2.slice(0, 20000), userIntent } });
                    // compare only with findings in the same text (pageText2); the fast-path
                    // findings' offsets belong to the text before step 4 changed the DOM
                    const already = slowFindings.filter(m => m.index !== undefined);
                    const fresh = (drift?.findings || []).filter(d => !overlapsAny(d, already));
                    // planted off-topic tasks are removed like other injections; other drift is reported
                    const tasks = fresh.filter(d => d.type === 'TASK_INJECTION');
                    if (tasks.length) {
                        // Step 5 changed the DOM again, so offsets into pageText2 are stale:
                        // rebuild the map and find each task sentence again by its text.
                        const locator3 = new TextLocator(rootNode);
                        locator3.build();
                        const text3 = locator3.getText();
                        const placed = [];
                        for (const t of tasks) {
                            let best = -1, from = 0, at;
                            while ((at = text3.indexOf(t.match, from)) !== -1) {
                                if (best === -1 || Math.abs(at - t.index) < Math.abs(best - t.index)) best = at;
                                from = at + 1;
                            }
                            if (best !== -1) placed.push(Object.assign(t, { index: best, end: best + t.match.length }));
                        }
                        this._applyTextFindings(locator3, placed, results);
                    }
                    results.matches.push(...fresh);
                }
            } catch (e) {
                console.warn('Surgical-Guard: intent drift check failed', e);
            }
        }
        return results;
    }

    /** Scans and sanitises a plain text block (e.g. an email body string). */
    async processContent(text) {
        let findings = [];
        try {
            const response = await chrome.runtime.sendMessage({ type: 'ANALYZE_TEXT', payload: { text } });
            findings = response?.findings || [];
        } catch (e) {
            console.error('Surgical-Guard: processContent background error', e);
            findings = DirectiveScanner.scanText(text);
        }
        return { original: text, cleaned: Sanitizer.sanitizeText(text, findings), findings };
    }
}
