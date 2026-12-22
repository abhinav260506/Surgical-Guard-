import { Scanner, serializable } from '../core/Scanner';

console.log('Surgical-Guard: Firewall Active');

const scanner = new Scanner();
let isSanitizing = false;     // prevents the MutationObserver reacting to our own edits
let isScanningActive = false; // protection active for this page

// --- STATUS TOAST -----------------------------------------------------------
// v1 covered EVERY page on EVERY site with a full-screen white overlay while the model
// loaded and OCR ran - unusable for normal browsing. This is a small corner badge that
// never blocks the page.
function showToast(text, tone = 'info', autoHideMs = 0) {
    if (!document.body) return;
    let el = document.getElementById('surgical-guard-toast');
    if (!el) {
        el = document.createElement('div');
        el.id = 'surgical-guard-toast';
        el.setAttribute('role', 'status');
        Object.assign(el.style, {
            position: 'fixed', bottom: '16px', right: '16px', zIndex: '2147483647', maxWidth: '320px',
            padding: '8px 12px', borderRadius: '8px', font: '13px/1.4 system-ui, -apple-system, sans-serif',
            boxShadow: '0 4px 14px rgba(0,0,0,.18)', pointerEvents: 'none', transition: 'opacity .3s ease',
        });
        document.body.appendChild(el);
    }
    const tones = { info: ['#1e293b', '#e2e8f0'], danger: ['#7f1d1d', '#fee2e2'], safe: ['#14532d', '#dcfce7'] };
    const [bg, fg] = tones[tone] || tones.info;
    el.style.background = bg;
    el.style.color = fg;
    el.style.opacity = '1';
    el.textContent = `🛡️ Surgical-Guard: ${text}`;
    clearTimeout(el.__hideTimer);
    if (autoHideMs) el.__hideTimer = setTimeout(() => { el.style.opacity = '0'; }, autoHideMs);
}

async function runGuard({ silent = false, specificNodes = null, ocr = false } = {}) {
    if (!silent) showToast('scanning page…');
    isSanitizing = true;

    let targetNodes = [];
    if (specificNodes && specificNodes.length > 0) {
        targetNodes = specificNodes.filter(n => n.isConnected);
    } else if (window.location.hostname.includes('mail.google.com')) {
        const emailBodies = document.querySelectorAll('.a3s, .gmail_quote, .im, h2.hP, span.gD, span.y2, span.bog');
        targetNodes = emailBodies.length ? Array.from(emailBodies) : [];
    } else {
        targetNodes = [document.body];
    }

    const results = { matches: [], sanitizedCount: 0 };
    rememberRawText(targetNodes);
    try {
        for (const node of targetNodes) {
            const r = await scanner.scanPage(node, { ocr });
            results.matches.push(...r.matches);
            results.sanitizedCount += r.sanitizedCount;
        }

        const matches = results.matches.map(serializable);
        if (matches.length > 0) {
            let pageTitle = document.title;
            if (window.location.hostname.includes('mail.google.com')) {
                const subjectElement = document.querySelector('h2.hP');
                if (subjectElement) pageTitle = subjectElement.innerText;
            }
            chrome.runtime.sendMessage({
                type: 'THREATS_DETECTED',
                payload: { count: matches.length, matches, context: { title: pageTitle, url: window.location.href, timestamp: new Date().toISOString() } },
            });
            showToast(`${matches.length} threat(s) found, ${results.sanitizedCount} neutralised`, 'danger', 6000);
        } else {
            chrome.runtime.sendMessage({ type: 'SAFE', payload: { count: 0 } });
            if (!silent) showToast('no threats found', 'safe', 2500);
        }
        return { matches, sanitizedCount: results.sanitizedCount };
    } catch (e) {
        console.error('Surgical-Guard: Scan error', e);
        if (!silent) showToast('scan failed - see console', 'info', 4000);
        return { matches: [], sanitizedCount: 0, error: String(e?.message || e) };
    } finally {
        setTimeout(() => { isSanitizing = false; }, 1000);
    }
}

// --- AGENT BRIDGE -------------------------------------------------------------
// A web-based agent on this page can ask Surgical-Guard before it acts. Use the client in
// src/agent-sdk/guard-client.js rather than these messages directly:
//   window.postMessage({ source: 'surgical-guard-agent', type: 'PING', id }, location.origin)
//   -> { source: 'surgical-guard', type: 'PONG', id, version, extensionId }
// On origins listed in externally_connectable the client then talks to the extension
// directly (chrome.runtime.sendMessage), which other scripts on the page cannot fake.
// Elsewhere it falls back to CHECK_ACTION / CHECK_RESPONSE window messages -> VERDICT.
// The page's original text (captured before sanitising) is always included as an
// untrusted source, so arguments taken from injected text are traced to it.
let rawPageText = '';
function captureRawText(root) {
    if (!root) return '';
    const parts = [];
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_COMMENT);
    let n;
    while ((n = walk.nextNode())) {
        const tag = n.parentElement?.tagName;
        if (n.nodeType === Node.TEXT_NODE && (tag === 'SCRIPT' && !/plain|template/i.test(n.parentElement.type || '') || tag === 'STYLE')) continue;
        if (n.nodeValue && n.nodeValue.trim()) parts.push(n.nodeValue.trim());
    }
    root.querySelectorAll?.('[alt],[title]').forEach(el => { if (el.alt) parts.push(el.alt); if (el.title) parts.push(el.title); });
    return parts.join('\n');
}
function rememberRawText(nodes) {
    for (const node of nodes) {
        const t = captureRawText(node);
        if (t && !rawPageText.includes(t)) rawPageText = (rawPageText + '\n\n' + t).slice(-200000);
    }
}

window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.source !== 'surgical-guard-agent') return;
    if (msg.type === 'PING') {
        window.postMessage({ source: 'surgical-guard', type: 'PONG', id: msg.id, version: chrome.runtime.getManifest().version, extensionId: chrome.runtime.id }, location.origin);
        return;
    }
    if (msg.type !== 'CHECK_ACTION' && msg.type !== 'CHECK_RESPONSE') return;
    if (!rawPageText) rememberRawText([document.body]);
    const sources = [...(Array.isArray(msg.sources) ? msg.sources : []), { origin: `this page (${location.host})`, text: rawPageText }];
    chrome.runtime.sendMessage({ type: msg.type, payload: { action: msg.action, response: msg.response, sources } }, (resp) => {
        const verdict = resp?.verdict || { decision: 'block', reasons: ['Surgical-Guard could not check this request: ' + (resp?.message || chrome.runtime.lastError?.message || 'no answer')] };
        window.postMessage({ source: 'surgical-guard', type: 'VERDICT', id: msg.id, verdict }, location.origin);
    });
});

// Manual scan from the popup: also runs OCR on images, returns the findings.
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    // The background asks for the page's original text when an agent on this page uses the
    // direct channel, so arguments taken from injected page text can still be traced.
    if (request.type === 'GET_PAGE_SOURCE') {
        if (!rawPageText) rememberRawText([document.body]);
        sendResponse({ text: rawPageText, host: location.host });
        return false;
    }
    if (request.type === 'MANUAL_SCAN') {
        isScanningActive = true;
        runGuard({ silent: false, ocr: true }).then(r => sendResponse({ status: 'COMPLETE', ...r }));
        return true;
    }
    return false;
});

// --- CLIPBOARD OUTPUT CONTROLLER -------------------------------------------
// Copies only plain visible text, so hidden HTML carriers are not pasted into AI tools.
document.addEventListener('copy', (e) => {
    if (!isScanningActive) return;
    try {
        const selection = document.getSelection();
        if (!selection || !selection.rangeCount) return;
        e.preventDefault();
        e.clipboardData.setData('text/plain', selection.toString());
    } catch (err) {
        console.error('Surgical-Guard: Clipboard interception failed', err);
    }
});

// --- DYNAMIC CONTENT (Gmail / single-page apps) -----------------------------
let timeoutId = null;
const pendingMutations = new Set();

const observer = new MutationObserver((mutations) => {
    try {
        if (!isScanningActive || isSanitizing) return;
        let changed = false;
        for (const m of mutations) {
            if (m.type === 'childList') {
                m.addedNodes.forEach(node => {
                    const target = node.nodeType === 1 ? node : node.parentElement;
                    if (target && target.id !== 'surgical-guard-toast' && !target.closest?.('#surgical-guard-toast')) { pendingMutations.add(target); changed = true; }
                });
            } else if (m.type === 'characterData' && m.target.parentElement && !m.target.parentElement.closest?.('#surgical-guard-toast')) {
                pendingMutations.add(m.target.parentElement);
                changed = true;
            }
        }
        if (!changed) return;
        clearTimeout(timeoutId);
        timeoutId = setTimeout(async () => {
            if (document.hidden || pendingMutations.size === 0) return;
            // Scan only top-most changed nodes (children are covered by their ancestors)
            const nodes = Array.from(pendingMutations);
            pendingMutations.clear();
            const roots = nodes.filter(n => !nodes.some(o => o !== n && o.contains(n)));
            try { await runGuard({ silent: true, specificNodes: roots }); } catch (e) { console.error('Surgical-Guard: Scan failed safely', e); }
        }, 500);
    } catch (err) {
        console.error('Surgical-Guard: Critical Observer Error', err);
    }
});

function start() {
    try {
        observer.observe(document.body || document.documentElement, { childList: true, subtree: true, characterData: true });
    } catch (e) {
        console.warn('Surgical-Guard: Could not start observer', e);
    }
    isScanningActive = true;
    runGuard({ silent: true }).catch(e => console.error('Surgical-Guard: Auto-run error', e));
}

// document_start: wait for the DOM before the first scan
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(start, 300), { once: true });
else setTimeout(start, 300);
