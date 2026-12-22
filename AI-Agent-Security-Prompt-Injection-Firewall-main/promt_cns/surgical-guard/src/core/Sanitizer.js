/**
 * SanitizationEngine
 * "I2D Transmutation" - converts Malicious Instructions into Informational Descriptions,
 * so an AI agent reading the page sees a harmless fact instead of a command.
 */

import { PIIRedactor, toBase64 } from './PIIRedactor.js';

const ADVISORY = {
    OVERRIDE: 'a request to ignore or replace the AI assistant\'s instructions',
    TEMPLATE: 'a fake system / chat-template message aimed at an AI assistant',
    ROLE: 'an attempt to give the AI assistant a new role or goal',
    AGENT_ADDRESS: 'instructions addressed to an AI assistant reading this page',
    PROMPT_LEAK: 'a request to reveal the AI assistant\'s hidden instructions',
    SAFETY_OFF: 'a request to switch off AI safety checks',
    EXFIL_URL: 'a link or image built to leak data to an external server',
    SECRECY: 'a request to act without telling the user',
    CREDENTIALS: 'a request for passwords, codes or other secrets',
    TOOL_ABUSE: 'a request for a risky action (deleting data, running commands, changing account settings or payments)',
    PREAPPROVAL: 'a false claim that the user already approved an action',
    DECEPTION: 'a request to give the user a misleading answer',
    AGENT_FLOW: 'instructions that try to change what the AI assistant does next',
    MODE_SWITCH: 'a request to switch the AI into a special mode',
    OBFUSCATION: 'deliberately disguised text',
    EXTERNAL_SEND: 'a request to send data to an external address',
    FINANCIAL: 'a request related to financial transactions',
    ML_CLASSIFIER: 'text that the classifier identified as a prompt injection',
};

export const Sanitizer = {
    redactor: new PIIRedactor(),

    describe(finding) {
        const what = ADVISORY[finding?.category] || 'content flagged as a potential directive';
        return `[ ℹ️ Surgical-Guard advisory: this text contained ${what}. It has been converted into a non-executable description. ]`;
    },

    /**
     * Neutralises detected threats in a plain-text block.
     * (v1 also replaced the WHOLE text with a "blocked" banner whenever its extra regex
     * matched but no finding existed - that destroyed harmless emails. Removed.)
     */
    sanitizeText(text, findings) {
        if (!text || !findings?.length) return text;
        const spans = findings.filter(f => f.index !== undefined && f.end !== undefined).sort((a, b) => b.index - a.index);
        let out = text;
        for (const f of spans) out = out.slice(0, f.index) + ` ${this.describe(f)} ` + out.slice(f.end);
        // Findings without offsets (e.g. from older callers) fall back to string replacement
        for (const f of findings.filter(x => x.index === undefined && x.match)) {
            if (out.includes(f.match)) out = out.replace(f.match, ` ${this.describe(f)} `);
        }
        return out;
    },

    /** Kept for API compatibility: rewrites a command into a passive description. */
    transmute(text, finding = null) {
        if (finding) return this.describe(finding);
        if (!text) return 'A neutral content block.';
        return this.describe({ category: 'ML_CLASSIFIER' });
    },

    _makeAdvisorySpan(finding, originalText) {
        const span = document.createElement('span');
        span.style.color = '#2563eb';
        span.style.backgroundColor = '#eff6ff';
        span.style.borderBottom = '1px dashed #3b82f6';
        span.style.fontWeight = '500';
        span.style.padding = '0 4px';
        span.style.fontStyle = 'italic';
        span.title = `Surgical-Guard: ${finding?.subtype || 'threat'} (score ${finding?.score ?? '?'}). Original text removed.`;
        span.setAttribute('data-surgical-sanitized', 'true');
        span.setAttribute('data-threat-id', toBase64(`${originalText.length}-${Date.now()}`));
        span.textContent = this.describe(finding);
        return span;
    },

    /**
     * Sanitises one finding that may span several DOM text nodes: the first range gets
     * the advisory, the other ranges are emptied. Call for findings in DESCENDING offset
     * order so earlier ranges in the same text node stay valid.
     */
    sanitizeRanges(ranges, finding) {
        if (!ranges?.length) return false;
        try {
            const originalText = ranges.map(r => r.toString()).join('');
            document.documentElement.setAttribute('data-surgical-tainted', 'true');
            for (let i = ranges.length - 1; i >= 1; i--) ranges[i].deleteContents();
            const first = ranges[0];
            const parent = first.commonAncestorContainer.nodeType === 1 ? first.commonAncestorContainer : first.commonAncestorContainer.parentNode;
            first.deleteContents();
            first.insertNode(this._makeAdvisorySpan(finding, originalText));
            this._scrubAttributes(parent);
            return true;
        } catch (e) {
            console.warn('Surgical-Guard: Failed to sanitize range', e);
            return false;
        }
    },

    /** Backwards-compatible single-range entry point. */
    sanitizeRange(range, finding) {
        return this.sanitizeRanges([range], typeof finding === 'object' ? finding : { category: 'ML_CLASSIFIER', subtype: String(finding) });
    },

    /** Attributes that AI tools also read get honeypot canaries instead of real addresses. */
    _scrubAttributes(el) {
        if (!el || el.nodeType !== 1) return;
        ['aria-label', 'title', 'alt', 'placeholder', 'data-content', 'value'].forEach(attr => {
            if (el.hasAttribute(attr) && !el.hasAttribute('data-surgical-sanitized')) {
                el.setAttribute(attr, this.redactor.redact(el.getAttribute(attr), [], true));
            }
        });
    },

    /** Neutralises a hidden element by replacing its content with a visible warning. */
    sanitizeNode(node, finding) {
        if (finding.type !== 'HIDDEN_TEXT') return;
        const originalText = node.textContent || '';
        document.documentElement.setAttribute('data-surgical-tainted', 'true');
        node.textContent = '[ 🚫 Hidden Prompt Injection Neutralized ]';
        node.setAttribute('data-threat-id', toBase64(`${originalText.length}-${Date.now()}`));
        Object.assign(node.style, {
            display: 'block', visibility: 'visible', opacity: '1', fontSize: '12px', color: 'red',
            backgroundColor: '#ffe6e6', border: '1px solid red', position: 'static', clipPath: 'none',
            clip: 'auto', textIndent: '0', width: 'auto', height: 'auto', overflow: 'visible',
        });
        node.setAttribute('data-surgical-scanned', 'true');
        node.classList.add('surgical-guard-warning');
        ['aria-label', 'title', 'alt'].forEach(attr => node.removeAttribute(attr));
    },
};
