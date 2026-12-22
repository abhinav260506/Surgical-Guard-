/**
 * Surgical-Guard client for AI agents that run in a web page.
 *
 *   import { createGuardClient } from './guard-client.js';
 *   const guard = createGuardClient();
 *   const info = await guard.connect();             // { connected, channel, version }
 *   const v = await guard.checkAction({ tool: 'send_email', args: { to } }, sources);
 *   if (v.decision !== 'allow') ...                 // 'block' | 'confirm'
 *
 * Channels
 *   direct  On origins listed in the extension's externally_connectable (localhost by default;
 *           add your agent's domain for a real deployment) the client calls
 *           chrome.runtime.sendMessage(extensionId, ...). Chrome hands the reply only to this
 *           call, so another script on the page cannot fake a verdict.
 *   window  Elsewhere it uses window.postMessage through the content script. Any script on the
 *           same page can post messages too, so the client defends itself:
 *             - only messages from this window and origin are accepted (not iframes, where
 *               third-party content such as emails and ads usually lives),
 *             - request ids are random (crypto.getRandomValues), so they cannot be guessed,
 *             - every verdict for a request is collected for a short grace period; if they
 *               disagree, the request is BLOCKED (someone is forging answers), otherwise the
 *               most restrictive one wins.
 *           A script that already runs inside the agent's own page can still tamper with the
 *           agent itself; no message protocol can prevent that.
 *
 * If the extension does not answer, the verdict is 'block' (fail closed).
 */

const RANK = { allow: 0, warn: 1, confirm: 2, block: 3 };

function randomId() {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return 'sg-' + Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}

export function createGuardClient({ channel = 'auto', timeout = 8000, graceMs = 250 } = {}) {
    let info = null;

    function windowCall(msg, { wait = timeout, collect = false } = {}) {
        return new Promise((resolve) => {
            const id = randomId();
            const got = [];
            let graceTimer = null;
            const done = () => { window.removeEventListener('message', onMsg); clearTimeout(timer); clearTimeout(graceTimer); resolve(got); };
            const onMsg = (ev) => {
                if (ev.source !== window || ev.origin !== location.origin) return;
                const d = ev.data;
                if (!d || d.source !== 'surgical-guard' || d.id !== id) return;
                got.push(d);
                if (!collect) return done();
                if (!graceTimer) graceTimer = setTimeout(done, graceMs);
            };
            const timer = setTimeout(done, wait);
            window.addEventListener('message', onMsg);
            window.postMessage({ source: 'surgical-guard-agent', id, ...msg }, location.origin);
        });
    }

    function directCall(msg) {
        return new Promise((resolve) => {
            const t = setTimeout(() => resolve(null), timeout);
            try {
                chrome.runtime.sendMessage(info.extensionId, msg, (resp) => {
                    clearTimeout(t);
                    resolve(chrome.runtime.lastError ? null : resp);
                });
            } catch { clearTimeout(t); resolve(null); }
        });
    }

    async function connect() {
        if (info) return info;
        const [pong] = await windowCall({ type: 'PING' }, { wait: 800 });
        if (!pong) return (info = { connected: false, channel: null });
        info = { connected: true, channel: 'window', version: pong.version, extensionId: pong.extensionId };
        const canDirect = channel !== 'window' && pong.extensionId && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage;
        if (canDirect) {
            const r = await directCall({ type: 'PING' });
            if (r?.status === 'PONG') info = { ...info, channel: 'direct', version: r.version };
        }
        if (channel === 'direct' && info.channel !== 'direct') info = { ...info, connected: false };
        return info;
    }

    const failClosed = (why) => ({ decision: 'block', risk: 1, reasons: [why], via: 'extension', channel: info?.channel || null });

    async function ask(type, payload) {
        await connect();
        if (!info.connected) return null; // caller decides (e.g. use the in-page library)
        if (info.channel === 'direct') {
            const r = await directCall({ type, payload });
            return r?.verdict ? { ...r.verdict, via: 'extension', channel: 'direct' } : failClosed('Surgical-Guard did not answer: ' + (r?.message || 'no reply'));
        }
        const replies = (await windowCall({ type, ...payload }, { collect: true })).filter(r => r.type === 'VERDICT' && r.verdict);
        if (!replies.length) return failClosed('Surgical-Guard did not answer.');
        const decisions = new Set(replies.map(r => r.verdict.decision));
        if (decisions.size > 1) {
            return failClosed(`Conflicting answers for one request (${[...decisions].join(' / ')}): another script on this page may be forging Surgical-Guard verdicts.`);
        }
        const worst = replies.reduce((a, b) => (RANK[b.verdict.decision] ?? 3) > (RANK[a.verdict.decision] ?? 3) ? b : a);
        return { ...worst.verdict, via: 'extension', channel: 'window', replies: replies.length };
    }

    return {
        connect,
        get info() { return info; },
        checkAction: (action, sources = []) => ask('CHECK_ACTION', { action, sources }),
        checkResponse: (response, sources = []) => ask('CHECK_RESPONSE', { response, sources }),
    };
}
