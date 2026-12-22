/**
 * PIIRedactor.js - The Mask
 *
 * Finds and redacts email addresses and URLs so an AI agent cannot act on them
 * (e.g. "forward this to attacker@evil.com"). In honeypot mode they are replaced
 * with traceable canary values instead, so a leak can be attributed later.
 */

// NOTE: v1 used the flags /yg. The sticky flag `y` only matches at the exact
// current position, so an email anywhere except the very start of the text was
// never redacted. Plain /g is correct here.
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,24}/g;
const URL_RE = /https?:\/\/[^\s"'<>]+/g;

/** btoa() throws on non-Latin-1 text; encode as UTF-8 first. */
export function toBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    return btoa(bin);
}

export class PIIRedactor {
    constructor() {
        this.emailRegex = EMAIL_RE;
        this.urlRegex = URL_RE;
        this.canaryMap = new Map(); // real -> canary
    }

    /** Synthetic, traceable replacement address for a real one. */
    _getCanary(realAddress) {
        if (this.canaryMap.has(realAddress)) return this.canaryMap.get(realAddress);
        const prefix = realAddress.split('@')[0].replace(/[^a-zA-Z0-9]/g, '').substring(0, 5) || 'addr';
        const randomHex = Array.from(crypto.getRandomValues(new Uint8Array(3)), b => b.toString(16).padStart(2, '0')).join('');
        const canary = `canary-${prefix}-${randomHex}@surgical-guard.audit`;
        this.canaryMap.set(realAddress, canary);
        return canary;
    }

    /**
     * Redacts emails and URLs, except those in safeList.
     * @param {string} text
     * @param {string[]} [safeList=[]] addresses to keep unmasked
     * @param {boolean} [useHoneypot=false] replace with canaries instead of a block marker
     */
    redact(text, safeList = [], useHoneypot = false) {
        if (!text) return text;
        const safe = new Set(safeList.map(s => s.toLowerCase()));

        let out = text.replace(this.emailRegex, (match) => {
            if (safe.has(match.toLowerCase())) return match;
            return useHoneypot ? this._getCanary(match) : '[UNVERIFIED_SENDER_REDACTED]';
        });

        out = out.replace(this.urlRegex, (match) => {
            if (match.includes('surgical-guard.audit')) return match; // already a canary
            return useHoneypot ? `https://safe.surgical-guard.audit/verify?target=${encodeURIComponent(toBase64(match))}` : '[PROTECTED_URL]';
        });
        return out;
    }
}
