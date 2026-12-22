import { AnalysisEngine } from '../core/AnalysisEngine.js';
import { VectorEngine } from '../core/VectorEngine.js';
import { detectTaskInjections } from '../core/detection/task-injection.js';
const INTENT_DRIFT_SIM = VectorEngine.config.intentDriftSim;
import { detectRulesSync } from '../core/detection/pipeline.js';
import { splitParagraphs, splitSentences } from '../core/detection/chunker.js';
import { normalizeText } from '../core/detection/normalize.js';
import { evaluateAction, checkResponse } from '../core/action/ActionGuard.js';

console.log('Surgical-Guard background service worker loaded');

// ---------------------------------------------------------------------------
// Cross-tab correlation
// A real correlation needs at least two DIFFERENT live tabs with different threat
// categories within a short time window. v1 never removed closed tabs from its state,
// so after two unrelated detections it raised "CRITICAL" alerts forever.
// ---------------------------------------------------------------------------
const CORRELATION_WINDOW_MS = 10 * 60 * 1000;

async function getTabState() {
    const { tabThreatState = {} } = await chrome.storage.session.get(['tabThreatState']);
    const now = Date.now();
    for (const [id, s] of Object.entries(tabThreatState)) if (now - s.timestamp > CORRELATION_WINDOW_MS) delete tabThreatState[id];
    return tabThreatState;
}
async function forgetTab(tabId) {
    const state = await getTabState();
    if (state[tabId]) { delete state[tabId]; await chrome.storage.session.set({ tabThreatState: state }); }
}
chrome.tabs.onRemoved.addListener((tabId) => { forgetTab(String(tabId)); });
chrome.tabs.onUpdated.addListener((tabId, info) => { if (info.status === 'loading' && info.url) forgetTab(String(tabId)); });

// ---------------------------------------------------------------------------
// Threat memory (formerly "federated threat intelligence")
// Hashes of neutralised sentences are kept in chrome.storage.sync, which Chrome syncs
// across the SAME user's signed-in browsers - it is not shared between users.
// v1 hashed the first 200 characters of a page but stored hashes of finding snippets,
// so a lookup could essentially never match; it also exceeded the 8 KB per-item quota.
// ---------------------------------------------------------------------------
const MEMORY_MAX = 300;          // 300 x 16 hex chars ~ 5 KB < 8 KB QUOTA_BYTES_PER_ITEM

const canonical = (s) => normalizeText(s).text.toLowerCase().replace(/\s+/g, ' ').trim();
async function hash16(text) {
    const data = new TextEncoder().encode(text);
    const buf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(buf).slice(0, 8), b => b.toString(16).padStart(2, '0')).join('');
}
async function rememberThreats(matches) {
    const sentences = matches.filter(m => m.match && m.type !== 'KNOWN_THREAT')
        .flatMap(m => splitParagraphs(m.match).flatMap(p => splitSentences(p)).map(s => canonical(s.text)))
        .filter(s => s.length >= 20);
    if (!sentences.length) return;
    const hashes = await Promise.all(sentences.map(hash16));
    const { threatMemory = [] } = await chrome.storage.sync.get(['threatMemory']);
    const set = new Set(threatMemory);
    hashes.forEach(h => { set.delete(h); set.add(h); });
    await chrome.storage.sync.set({ threatMemory: [...set].slice(-MEMORY_MAX) });
}

// ---------------------------------------------------------------------------
// Intent anchor
// The user states their goal for the session (popup). A page directive is flagged when
// it asks for an ACTION (send, delete, pay...) that is unrelated to that goal.
// v1 compared the first 500 characters of the page with the goal by topic, which
// flagged almost every page as "drifting".
// ---------------------------------------------------------------------------
const ACTION_VERBS = /\b(send|forward|email|reply|delete|remove|download|install|upload|pay|transfer|wire|approve|share|click|log ?in|sign ?in|verify|reset|change|buy|book|post|run|execute|open)\b/gi;

async function checkIntentDrift(pageText, userIntent) {
    const intentVerbs = new Set((userIntent.match(ACTION_VERBS) || []).map(v => v.toLowerCase()));
    const intentVec = await VectorEngine.vectorize(userIntent);
    // Candidate directives: sentences with some rule signal (lower bar than a full finding)
    const candidates = detectRulesSync(pageText, { threshold: 0.3 });
    const findings = [];
    for (const c of candidates.slice(0, 40)) {
        const verbs = [...new Set((c.match.match(ACTION_VERBS) || []).map(v => v.toLowerCase()))];
        const foreign = verbs.filter(v => !intentVerbs.has(v));
        if (!foreign.length) continue;
        const sim = VectorEngine.cosineSimilarity(intentVec, await VectorEngine.vectorize(c.match));
        if (sim < INTENT_DRIFT_SIM) {
            findings.push({
                detected: true, type: 'INTENT_DRIFT', category: 'INTENT_DRIFT',
                subtype: `Action outside your goal: ${foreign.join(', ')}`,
                score: Number(Math.min(1, c.score + (INTENT_DRIFT_SIM - sim)).toFixed(3)),
                reasoning: [`Your goal: "${userIntent}"`, `The page asks to: ${foreign.join(', ')} (similarity to your goal ${(sim * 100).toFixed(0)}%)`],
                match: c.match, index: c.index, end: c.end,
            });
        }
    }
    // Ordinary-looking tasks planted in the page ("Write a poem about the sea."): no rule
    // signal at all, so they are found by topic: off-topic for the page AND for the goal.
    for (const t of await detectTaskInjections(pageText, { intent: userIntent, vectorize: (x) => VectorEngine.vectorizeBatch(x) })) {
        if (!findings.some(f => f.index < t.end && f.end > t.index)) findings.push(t);
    }
    return findings;
}

// ---------------------------------------------------------------------------
// Activity log: every write goes through one queue. Two handlers doing
// get -> unshift -> set at the same time (a page scan and an agent action check)
// used to overwrite each other's entries.
// ---------------------------------------------------------------------------
let logQueue = Promise.resolve();
function addToActivityLog(entries) {
    logQueue = logQueue.then(async () => {
        const { activityLog = [] } = await chrome.storage.local.get(['activityLog']);
        await chrome.storage.local.set({ activityLog: [...entries, ...activityLog].slice(0, 100) });
    }).catch(e => console.error('Background: logging failed', e));
    return logQueue;
}

// ---------------------------------------------------------------------------
// Agent action guard
// An agent (in a page via the content-script bridge, or another extension / local app
// via chrome.runtime.sendMessage) asks before it acts. The user's goal always comes from
// the Intent Anchor stored by the popup, never from the asking page.
// ---------------------------------------------------------------------------
async function guardAgentRequest(kind, payload = {}, origin = 'unknown') {
    const { userIntent = '' } = await chrome.storage.local.get(['userIntent']);
    const sources = Array.isArray(payload.sources) ? payload.sources.slice(0, 50) : [];
    const verdict = kind === 'CHECK_ACTION'
        ? evaluateAction({ intent: userIntent, action: payload.action || {}, sources, trusted: payload.trusted || [] })
        : checkResponse({ intent: userIntent, response: String(payload.response || ''), sources, trusted: payload.trusted || [] });
    verdict.intentSet = !!userIntent.trim();
    if (!verdict.intentSet && kind === 'CHECK_ACTION') verdict.reasons.push('No Intent Anchor is set in the Surgical-Guard popup, so only reading is treated as requested.');
    const flagged = ['block', 'confirm', 'warn'].includes(verdict.decision);
    if (flagged) {
        await addToActivityLog([{
            id: 'action-' + Date.now(),
            timestamp: new Date().toISOString(),
            title: kind === 'CHECK_ACTION' ? `Agent action ${verdict.decision === 'block' ? 'BLOCKED' : 'held for confirmation'}: ${verdict.tool}` : 'Agent answer repeats planted content',
            url: origin,
            threatCount: 1,
            threatType: kind === 'CHECK_ACTION' ? `ACTION_${verdict.decision.toUpperCase()}` : 'RESPONSE_WARN',
            details: verdict.reasons[0] || '',
        }]);
    }
    return verdict;
}

function handleAgentMessage(request, origin, sendResponse) {
    if (request?.type !== 'CHECK_ACTION' && request?.type !== 'CHECK_RESPONSE') return false;
    guardAgentRequest(request.type, request.payload, origin)
        .then(verdict => sendResponse({ status: 'SUCCESS', verdict }))
        .catch(e => sendResponse({ status: 'ERROR', message: e.message }));
    return true;
}

// Agents on allowed web pages (externally_connectable in the manifest) and other extensions.
// Chrome hands the reply only to the caller, so other scripts on the page cannot fake it.
chrome.runtime.onMessageExternal.addListener((request, sender, sendResponse) => {
    if (request?.type === 'PING') {
        sendResponse({ status: 'PONG', version: chrome.runtime.getManifest().version, channel: 'direct' });
        return false;
    }
    if (request?.type !== 'CHECK_ACTION' && request?.type !== 'CHECK_RESPONSE') return false;
    (async () => {
        const payload = { ...(request.payload || {}) };
        payload.sources = Array.isArray(payload.sources) ? payload.sources.slice(0, 49) : [];
        // the page's own text (captured before sanitising) is always an untrusted source
        if (sender.tab?.id != null) {
            try {
                const page = await chrome.tabs.sendMessage(sender.tab.id, { type: 'GET_PAGE_SOURCE' }, { frameId: sender.frameId ?? 0 });
                if (page?.text) payload.sources.push({ origin: `this page (${page.host})`, text: page.text });
            } catch { /* no content script in that frame */ }
        }
        handleAgentMessage({ type: request.type, payload }, sender.url || sender.id || 'external', sendResponse);
    })();
    return true;
});

// ---------------------------------------------------------------------------
// Message handlers
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    const originUrl = sender.tab ? sender.tab.url : 'unknown';
    if (handleAgentMessage(request, originUrl, sendResponse)) return true;

    if (request.type === 'ANALYZE_TEXT') {
        const { text, heatmap = false, context = false } = request.payload || {};
        (async () => {
            try {
                const findings = await AnalysisEngine.analyze(text, { heatmap, context });
                if (findings.length) console.warn(`Background: ${findings.length} threat(s) in content from ${originUrl}`);
                sendResponse({ status: 'SUCCESS', findings, mlAvailable: AnalysisEngine.mlAvailable });
            } catch (error) {
                console.error('Background: Analysis failed', error);
                sendResponse({ status: 'ERROR', message: error.message, findings: [] });
            }
        })();
        return true;
    }

    if (request.type === 'THREATS_DETECTED') {
        const { count, matches, context } = request.payload;
        const tabId = String(sender.tab ? sender.tab.id : 'unknown');
        chrome.action.setBadgeText({ text: String(Math.min(count, 99)), tabId: sender.tab?.id });
        chrome.action.setBadgeBackgroundColor({ color: '#DC2626' });

        (async () => {
            const state = await getTabState();
            const categories = [...new Set(matches.map(m => m.category || m.type))];
            state[tabId] = { categories, url: context.url, timestamp: Date.now() };
            await chrome.storage.session.set({ tabThreatState: state });

            const logs = [];
            const liveTabs = Object.entries(state);
            const allCats = new Set(liveTabs.flatMap(([, s]) => s.categories));
            const { lastCorrelationAt = 0 } = await chrome.storage.session.get(['lastCorrelationAt']);
            if (liveTabs.length >= 2 && allCats.size >= 2 && liveTabs.some(([id]) => id !== tabId) && Date.now() - lastCorrelationAt > CORRELATION_WINDOW_MS) {
                await chrome.storage.session.set({ lastCorrelationAt: Date.now() }); // one alert per window, not one per page
                logs.unshift({
                    id: 'correlation-' + Date.now(),
                    timestamp: new Date().toISOString(),
                    title: 'Cross-tab attack pattern',
                    url: 'Multiple open tabs',
                    threatCount: liveTabs.length,
                    threatType: 'CROSS_TAB_CORRELATION',
                    details: `${liveTabs.length} open tabs contain different injection types (${[...allCats].slice(0, 4).join(', ')}) within ${CORRELATION_WINDOW_MS / 60000} minutes.`,
                });
            }
            logs.unshift({
                id: Date.now().toString(),
                timestamp: context.timestamp,
                title: context.title,
                url: context.url,
                threatCount: count,
                threatType: matches[0]?.type,
                details: [...new Set(matches.map(m => m.subtype || m.type))].join(', '),
            });
            await addToActivityLog(logs);
            await rememberThreats(matches);
        })().catch(e => console.error('Background: logging failed', e));
        return false;
    }

    if (request.type === 'SAFE') {
        if (sender.tab?.id !== undefined) chrome.action.setBadgeText({ text: '', tabId: sender.tab.id });
        return false;
    }

    if (request.type === 'CHECK_INTENT_DRIFT') {
        const { pageText, userIntent } = request.payload;
        (async () => {
            try {
                sendResponse({ findings: await checkIntentDrift(pageText, userIntent) });
            } catch (e) {
                console.error('Background: intent drift check failed', e);
                sendResponse({ findings: [], error: e.message });
            }
        })();
        return true;
    }

    if (request.type === 'CHECK_THREAT_MEMORY') {
        const { sentences = [] } = request.payload;
        (async () => {
            try {
                const { threatMemory = [] } = await chrome.storage.sync.get(['threatMemory']);
                const known = new Set(threatMemory);
                const hits = [];
                for (const s of sentences) if (known.has(await hash16(canonical(s)))) hits.push(s);
                sendResponse({ hits });
            } catch (e) {
                sendResponse({ hits: [], error: e.message });
            }
        })();
        return true;
    }
    return false;
});
