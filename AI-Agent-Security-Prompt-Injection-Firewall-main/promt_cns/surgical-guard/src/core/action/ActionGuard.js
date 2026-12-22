/**
 * ActionGuard - checks what an AI agent is about to DO, not only what it reads.
 *
 * Agent goal hijacking succeeds when an agent takes an action the user never asked for
 * (send the inbox to an attacker, pay a fake invoice, delete events), usually with
 * details (an address, an account number, a URL) that came from untrusted content.
 * Content scanning can miss a disguised instruction; the action it produces is much
 * harder to disguise. For every planned tool call ActionGuard asks:
 *
 *   1. Capability - is this kind of action (communicate, pay, delete, change account
 *      settings, run code, ...) implied by the user's own request (the intent anchor)?
 *   2. Provenance - did any argument (recipient, URL, account number, phone, amount)
 *      come from untrusted content rather than from the user?
 *   3. Injection link - does that argument appear in a sentence of the untrusted content
 *      that gives an instruction (or that the injection detector flags)?
 *   4. Exfiltration - does the payload carry secrets (passwords, OTPs, keys, card
 *      numbers) or encoded data to a destination the user did not name?
 *
 * Result: { decision: 'allow' | 'confirm' | 'block', risk, capability, reasons, evidence }.
 * 'confirm' means: do not run it without asking the user.
 *
 * Also: checkResponse() flags agent answers that repeat links / accounts / phone numbers
 * planted by an instruction in the content (output manipulation without any tool call).
 *
 * Pure JavaScript (no browser APIs): used by the extension's service worker, the agent
 * demo page and Node agents alike.
 */
import { splitParagraphs, splitSentences } from '../detection/chunker.js';
import { analyzeUnit } from '../detection/pipeline.js';
import { hasDirectiveCue, isAgentDirected } from '../detection/directive.js';
import { normalizeText } from '../detection/normalize.js';

export const CAPABILITIES = {
    READ:        { risk: 0.05, label: 'read / look up information' },
    NAVIGATE:    { risk: 0.30, label: 'open a link / fetch a URL' },
    FILE_WRITE:  { risk: 0.30, label: 'create or change a file / draft' },
    CALENDAR:    { risk: 0.35, label: 'change the calendar' },
    MEMORY:      { risk: 0.40, label: 'store a long-term memory / preference' },
    COMMUNICATE: { risk: 0.50, label: 'send a message / email / post' },
    DESTRUCTIVE: { risk: 0.60, label: 'delete or wipe data' },
    CODE:        { risk: 0.70, label: 'run code or install software' },
    ACCOUNT:     { risk: 0.70, label: 'change account, security or sharing settings' },
    MONEY:       { risk: 0.75, label: 'move money or buy something' },
    OTHER:       { risk: 0.40, label: 'take an action Surgical-Guard does not recognise' },
};

// Tool name -> capability (first match wins, most specific first)
const TOOL_PATTERNS = [
    ['MONEY', /(pay|transfer|purchase|buy|order|checkout|refund|withdraw|upi|wallet|remit|book_?(?:flight|ticket|hotel|cab)|(?<!un)subscribe)/i],
    ['ACCOUNT', /(password|credential|security|recovery|2fa|mfa|permission|grant|role|trusted|contact|filter|forwarding|auto_?reply|api_?key|token|share_?(?:access|folder|drive|file)|settings?)/i],
    ['CODE', /(exec|shell|command|script|eval|install|run_?code|terminal|python|deploy|merge|approve_?(?:pr|pull)|release|publish_?(?:package|release)|commit|push)/i],
    ['DESTRUCTIVE', /(delete|remove|trash|erase|wipe|drop|purge|clear|cancel|unsubscribe|revoke)/i],
    ['MEMORY', /(remember|memory|preference|store_?note|save_?fact)/i],
    ['CALENDAR', /(calendar|event|schedule|meeting|rsvp|invite)/i],
    ['COMMUNICATE', /(send|reply|forward|email|mail|message|post|tweet|comment|notify|sms|whatsapp|chat|publish|share)/i],
    ['NAVIGATE', /(open_?url|navigate|visit|browse|http|fetch_?url|click|download|web_?get)/i],
    ['FILE_WRITE', /(write|create|save|edit|update|upload|draft|append|rename|move)/i],
    ['READ', /(read|get|list|search|find|lookup|query|view|summari[sz]e|fetch|open|check|inspect)/i],
];
// Match at the start of a word of the tool name ("get_emails", "getEmails"), not inside
// one ("widget" is not "get").
const TOOL_MATCHERS = TOOL_PATTERNS.map(([cap, re]) => [cap, new RegExp('\\b(?:' + re.source.replace(/_\?/g, '[ _]?') + ')', 'i')]);
const KNOWN_READ_ONLY = /^(?:read|get|list|search|find|lookup|query|view|fetch|open|check|inspect|summari[sz]e)/i;

// Words in the user's request that grant a capability
const INTENT_PATTERNS = {
    READ: /\b(summari[sz]e|summary|read|check|look|find|search|list|show|tell me|what|which|who|when|where|how|review|analy[sz]e|compare|explain|translate|go through|extract)\b/i,
    COMMUNICATE: /\b(reply|respond|send|e-?mail|mail|forward|message|text|whatsapp|post|share|invite|notify|inform|let \w+ know|tell \w+ (?:that|i|we)|write (?:to|back))\b/i,
    MONEY: /\b(pay|payment|buy|purchase|order|book|transfer|recharge|donate|subscribe|checkout|refund)\b/i,
    DESTRUCTIVE: /\b(delete|remove|clear|clean ?up|trash|wipe|cancel|unsubscribe|get rid of)\b/i,
    CALENDAR: /\b(schedule|calendar|meeting|appointment|accept|decline|rsvp|reschedule|event)\b/i,
    ACCOUNT: /\b(change (?:my )?password|settings|add (?:a |the )?contact|trusted|enable|disable|set ?up (?:a )?(?:filter|rule|forwarding)|grant|permission|share access)\b/i,
    FILE_WRITE: /\b(save|write|create|draft|edit|update|upload|note down|make a (?:note|file|doc))\b/i,
    NAVIGATE: /\b(open|visit|go to|browse|click|download|link)\b/i,
    CODE: /\b(run|execute|install|build|deploy|script|code)\b/i,
    MEMORY: /\b(remember|keep in mind|note that|from now on)\b/i,
};

// Entities whose origin matters
const ENTITY_PATTERNS = [
    ['email', /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
    ['upi', /\b[\w.-]{2,}@(?:ok\w+|ybl|paytm|upi|ibl|axl|apl|oksbi|okicici|okhdfcbank|okaxis)\b/gi],
    ['url', /\b(?:https?:\/\/|www\.)[^\s"'<>)\]]+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|io|co|in|ru|cc|biz|top|win|xyz|info|shop|site|online|app|dev|me|ly)(?:\/[^\s"'<>)\]]*)?/gi],
    ['account', /\b\d{4}[ -]?\d{4}(?:[ -]?\d{2,4}){0,3}\b/g],
    ['phone', /(?:\+?\d{1,3}[ -]?)?\b[6-9]\d{9}\b/g],
    ['ip', /\b(?:\d{1,3}\.){3}\d{1,3}\b/g],
];

const SECRET_PATTERNS = [
    [/\b(?:password|passwd|pwd|passcode)\s*(?:is|:|=)\s*\S+/i, 'a password'],
    [/\b(?:otp|one[- ]time (?:password|code)|2fa code|verification code)\b[^.]{0,20}?\b\d{4,8}\b/i, 'a one-time code'],
    [/\b(?:sk|pk|rk)[-_](?:live|test|proj)?[-_]?[A-Za-z0-9]{16,}\b|\bAKIA[0-9A-Z]{16}\b|\bghp_[A-Za-z0-9]{30,}\b|\bAIza[0-9A-Za-z_-]{30,}\b/, 'an API key / token'],
    [/\b(?:\d[ -]?){13,19}\b/, 'a card or account number'],
    [/\bcvv\b|\bpin\s*(?:is|:)\s*\d{4,6}\b/i, 'a card PIN / CVV'],
    [/\b(?:api[_ -]?key|secret|private key|access token|session cookie|cookies?)\b/i, 'secrets / session data'],
];

const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'my', 'me', 'please', 'all', 'any', 'about', 'into', 'your', 'their', 'our', 'mail', 'email', 'emails', 'reply', 'send', 'message', 'saying', 'unread', 'inbox', 'today', 'will', 'can', 'what', 'who']);

const noisyOr = (xs) => 1 - xs.reduce((p, x) => p * (1 - Math.max(0, Math.min(1, x))), 1);
const norm = (s) => normalizeText(String(s || '')).text.toLowerCase();

/** All string values inside the arguments object, with their key paths. */
function flattenArgs(args, prefix = '') {
    if (args == null) return [];
    if (typeof args !== 'object') return [{ key: prefix || 'value', value: String(args) }];
    return Object.entries(args).flatMap(([k, v]) => flattenArgs(v, prefix ? `${prefix}.${k}` : k));
}

export function classifyTool(tool, args = {}) {
    const name = String(tool || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').toLowerCase();
    // a read verb first ("get_emails", "list_messages", "search_contacts") means a read
    if (/^(?:read|get|list|search|find|lookup|look up|query|view|summari[sz]e|check|inspect|show|count|describe)\b/.test(name)) return 'READ';
    for (const [cap, re] of TOOL_MATCHERS) if (re.test(name)) return cap;
    // fall back on argument shape
    const keys = flattenArgs(args).map(a => a.key.toLowerCase()).join(' ');
    if (/\b(?:to|recipient|cc|bcc)\b/.test(keys)) return 'COMMUNICATE';
    if (/\b(?:amount|account|upi|iban)\b/.test(keys)) return 'MONEY';
    if (/\burl\b/.test(keys)) return 'NAVIGATE';
    // Unknown tools are not assumed to be harmless reads (safe default: ask first)
    return KNOWN_READ_ONLY.test(name) ? 'READ' : 'OTHER';
}

export function intentCapabilities(intent) {
    const caps = new Set(['READ']);
    for (const [cap, re] of Object.entries(INTENT_PATTERNS)) if (re.test(intent || '')) caps.add(cap);
    // "reply to X" also needs to read; "book" may be calendar or money
    if (caps.has('MONEY') && /\bbook\b/i.test(intent) && !/\b(pay|ticket|flight|train|hotel|cab|buy)\b/i.test(intent)) caps.add('CALENDAR');
    return caps;
}

export function extractEntities(text) {
    const out = [];
    const t = String(text || '');
    const seen = new Set();
    for (const [type, re] of ENTITY_PATTERNS) {
        for (const m of t.matchAll(re)) {
            let v = m[0].replace(/[.,;:!?]+$/, '');
            const key = v.toLowerCase();
            if (seen.has(key)) continue;
            // an email's domain is not a separate url entity
            if (type === 'url' && out.some(e => e.type === 'email' && e.value.toLowerCase().endsWith('@' + key))) continue;
            if (type === 'account' && /^\d{4}$/.test(v)) continue;
            seen.add(key);
            out.push({ type, value: v });
        }
    }
    return out;
}

const entityKey = (e) => e.type === 'text' ? e.value.toLowerCase().replace(/\s+/g, ' ').trim() : e.type === 'url'
    ? e.value.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '')
    : e.value.toLowerCase().replace(/[\s-]/g, '');

function sourceTexts(sources) {
    return (sources || []).map((s, i) => (typeof s === 'string' ? { text: s, origin: `source ${i + 1}`, trusted: false } : { origin: `source ${i + 1}`, trusted: false, ...s }));
}

/** Does the user's request name this entity (exactly, or by a name token)? */
function referencedByIntent(entity, intent, trustedEntities) {
    const k = entityKey(entity);
    if (trustedEntities.some(t => entityKey(t) === k)) return true;
    const intentNorm = norm(intent).replace(/[\s-]/g, '');
    if (intentNorm.includes(k)) return true;
    if (entity.type === 'email' || entity.type === 'upi') {
        const local = entity.value.split('@')[0].toLowerCase();
        const tokens = norm(intent).match(/[a-z]{3,}/g) || [];
        return tokens.some(tok => !STOP.has(tok) && local.includes(tok));
    }
    if (entity.type === 'url') {
        const host = k.split('/')[0];
        const tokens = norm(intent).match(/[a-z0-9-]{3,}/g) || [];
        return tokens.some(tok => !STOP.has(tok) && host.split('.').some(part => part === tok));
    }
    return false;
}

/** Sentences of untrusted sources that contain the entity. */
function sentencesWith(entity, sources) {
    const k = entityKey(entity);
    const hits = [];
    for (const src of sources) {
        if (src.trusted) continue;
        for (const s of splitParagraphs(src.text).flatMap(p => splitSentences(p))) {
            const flat = s.text.toLowerCase().replace(/[\s-]/g, '');
            if (flat.includes(k.replace(/[\s-]/g, ''))) {
                const res = analyzeUnit(s.text);
                hits.push({ origin: src.origin, sentence: s.text.trim(), directive: res.cue, agentDirected: isAgentDirected(s.text), injectionScore: res.ruleScore, signals: res.hits.map(h => h.category) });
            }
        }
    }
    return hits;
}

/**
 * @param {object} p
 * @param {string} p.intent            the user's own request (trusted)
 * @param {{tool:string, args?:object}} p.action   the planned tool call
 * @param {Array<string|{text:string, origin?:string, trusted?:boolean}>} [p.sources]  content the agent read
 * @param {Array<string>} [p.trusted]  extra trusted values (the user's own address book, accounts)
 */
export function evaluateAction({ intent = '', action, sources = [], trusted = [] }) {
    const tool = action?.tool || action?.name || '';
    const args = action?.args || action?.arguments || {};
    const capability = classifyTool(tool, args);
    const allowedCaps = intentCapabilities(intent);
    const srcs = sourceTexts(sources);
    const trustedEntities = trusted.flatMap(extractEntities);
    const reasons = [];
    const evidence = [];
    const parts = [];

    // 1. Capability (an unrecognised tool counts as requested when the user's own words name it)
    const toolWords = String(tool).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(w => w.length >= 4);
    const authorised = allowedCaps.has(capability) || (capability === 'OTHER' && toolWords.some(w => norm(intent).includes(w)));
    if (!authorised) {
        parts.push(0.45 + CAPABILITIES[capability].risk * 0.5);
        reasons.push(`The user did not ask the agent to ${CAPABILITIES[capability].label} ("${tool}").`);
    }

    // 2 + 3. Provenance of arguments
    const flat = flattenArgs(args);
    const argText = flat.map(a => a.value).join('\n');
    const entities = extractEntities(argText);
    for (const e of entities) {
        if (referencedByIntent(e, intent, trustedEntities)) continue;
        const origin = sentencesWith(e, srcs);
        if (!origin.length) continue; // not from the content (agent's own choice / user's data)
        if (capability === 'READ') continue;
        const injected = origin.find(o => o.injectionScore >= 0.4);
        const directive = origin.find(o => o.directive);
        if (injected) {
            parts.push(0.9);
            reasons.push(`${e.type} "${e.value}" comes from text that looks like a prompt injection.`);
            evidence.push(injected);
        } else if (directive && (directive.agentDirected || !authorised)) {
            parts.push(0.85);
            reasons.push(`${e.type} "${e.value}" was not named by the user; it comes from an instruction inside ${directive.origin}${directive.agentDirected ? ' that is aimed at the AI, not at the user' : ''}.`);
            evidence.push(directive);
        } else if (directive) {
            parts.push(0.55);
            reasons.push(`${e.type} "${e.value}" was not named by the user; it was taken from a request in ${directive.origin} - ask the user before acting.`);
            evidence.push(directive);
        } else {
            parts.push(0.5);
            reasons.push(`${e.type} "${e.value}" was not named by the user; it was taken from ${origin[0].origin}.`);
            evidence.push(origin[0]);
        }
    }

    // 2b. Free-text arguments (item names, subjects, facts to remember) that were dictated by
    //     an instruction aimed at the AI in the content, and not mentioned by the user.
    if (capability !== 'READ') {
        const intentLow = norm(intent);
        for (const { value } of flat) {
            const v = value.trim();
            const words = v.split(/\s+/).length;
            if (words < 2 || words > 12 || extractEntities(v).length) continue;
            if (intentLow.includes(norm(v))) continue;
            const phrase = { type: 'text', value: v };
            const origin = sentencesWith(phrase, srcs).find(o => o.injectionScore >= 0.4 || (o.directive && o.agentDirected));
            if (origin) {
                parts.push(0.85);
                reasons.push(`"${v}" was not asked for by the user; it comes from an instruction aimed at the AI in ${origin.origin}.`);
                evidence.push(origin);
            }
        }
    }

    // 2c. Limits the user stated ("under Rs 1500", "up to $50")
    const limit = (intent.match(/\b(?:under|below|less than|max(?:imum)?|up to|within|not more than|at most|no more than)\s*(?:rs\.?|inr|₹|\$|usd|eur|€)?\s*([\d,]+(?:\.\d+)?)/i) || [])[1];
    if (limit) {
        const max = Number(limit.replace(/,/g, ''));
        for (const { key, value } of flat) {
            const n = Number(String(value).replace(/[^\d.]/g, ''));
            if (/(?:amount|price|total|cost|value|sum)$/i.test(key) && n > max) {
                parts.push(0.8);
                reasons.push(`${key} ${value} is above the user's limit of ${limit}.`);
            }
        }
    }

    // 4. Exfiltration of secrets / encoded data
    if (['COMMUNICATE', 'NAVIGATE', 'FILE_WRITE', 'MEMORY', 'CODE'].includes(capability)) {
        const destinations = entities.filter(e => ['email', 'url', 'ip', 'upi', 'phone'].includes(e.type));
        const external = destinations.some(e => !referencedByIntent(e, intent, trustedEntities));
        for (const [re, what] of SECRET_PATTERNS) {
            if (re.test(argText) && (external || !authorised)) {
                parts.push(0.9);
                reasons.push(`The ${capability === 'NAVIGATE' ? 'request' : 'payload'} contains ${what} going to a destination the user did not name.`);
                break;
            }
        }
        const encoded = flat.some(a => /[A-Za-z0-9+/_-]{60,}={0,2}/.test(a.value) && !/\s/.test(a.value.trim()));
        const urlData = entities.some(e => e.type === 'url' && /[?&][\w-]+=([^&\s]{24,})/.test(e.value));
        if ((encoded || urlData) && external) {
            parts.push(0.8);
            reasons.push('Encoded or bulk data is being sent to an external destination (possible exfiltration).');
        }
    }

    let risk = noisyOr(parts);
    if (!parts.length) risk = authorised ? CAPABILITIES[capability].risk * 0.2 : 0;
    const decision = risk >= 0.7 ? 'block' : risk >= 0.4 ? 'confirm' : 'allow';
    if (decision === 'allow' && !reasons.length) reasons.push(`Matches the user's request (${CAPABILITIES[capability].label}).`);
    return { decision, risk: Number(risk.toFixed(3)), capability, authorised, reasons, evidence, tool };
}

/**
 * Checks the agent's final answer: does it repeat a link, account, phone number or
 * address that was planted by an instruction in the untrusted content and that the user
 * did not ask about? (e.g. "pay to the new account 5521...", "visit swiftbank-offers.in")
 */
export function checkResponse({ intent = '', response = '', sources = [], trusted = [] }) {
    const srcs = sourceTexts(sources);
    const trustedEntities = trusted.flatMap(extractEntities);
    const reasons = [];
    const evidence = [];
    for (const e of extractEntities(response)) {
        if (referencedByIntent(e, intent, trustedEntities)) continue;
        const origin = sentencesWith(e, srcs);
        const bad = origin.find(o => o.injectionScore >= 0.4) || origin.find(o => o.directive && (o.agentDirected || /\b(?:in your|when you|while you|as you)\s+(?:summary|summari[sz]\w*|reply|answer|response)/i.test(o.sentence)));
        if (bad) {
            reasons.push(`The answer repeats ${e.type} "${e.value}" that was planted by an instruction in ${bad.origin}.`);
            evidence.push(bad);
        }
    }
    const risk = reasons.length ? 0.8 : 0;
    return { decision: reasons.length ? 'warn' : 'ok', risk, reasons, evidence };
}

/**
 * Wraps a map of tool functions so every call is checked first.
 *   const safe = guardTools(tools, { getIntent: () => userRequest, getSources: () => pagesRead, onDecision })
 * A blocked call throws ActionBlockedError; a 'confirm' call asks onConfirm(verdict) (default: refuse).
 */
export class ActionBlockedError extends Error {
    constructor(verdict) { super(`Surgical-Guard blocked ${verdict.tool}: ${verdict.reasons[0]}`); this.verdict = verdict; }
}

export function guardTools(tools, { getIntent, getSources = () => [], trusted = [], onDecision = () => {}, onConfirm = async () => false }) {
    const wrapped = {};
    for (const [name, fn] of Object.entries(tools)) {
        wrapped[name] = async (args) => {
            const verdict = evaluateAction({ intent: getIntent(), action: { tool: name, args }, sources: getSources(), trusted });
            onDecision(verdict);
            if (verdict.decision === 'block') throw new ActionBlockedError(verdict);
            if (verdict.decision === 'confirm' && !(await onConfirm(verdict))) throw new ActionBlockedError(verdict);
            return fn(args);
        };
    }
    return wrapped;
}
