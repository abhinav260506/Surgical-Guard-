import { useState, useEffect } from 'react';
import './App.css';

function App() {
    const [status, setStatus] = useState('secure'); // secure, warning, danger
    const [threats, setThreats] = useState([]);
    const [scanning, setScanning] = useState(false);
    const [activeTabId, setActiveTabId] = useState(null);
    const [userIntent, setUserIntent] = useState("");
    const [logs, setLogs] = useState([]);
    const [scanError, setScanError] = useState("");

    useEffect(() => {
        // Load saved intent + activity log, clear the badge
        chrome.storage.local.get(['userIntent', 'activityLog'], (result) => {
            if (result.userIntent) setUserIntent(result.userIntent);
            if (result.activityLog) setLogs(result.activityLog);
        });
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            if (tabs[0]?.id !== undefined) chrome.action.setBadgeText({ text: '', tabId: tabs[0].id });
        });
    }, []);

    const handleClearLogs = () => {
        chrome.storage.local.set({ activityLog: [] }, () => setLogs([]));
    };

    const handleIntentChange = (e) => {
        const value = e.target.value;
        setUserIntent(value);
        chrome.storage.local.set({ userIntent: value });
    };

    useEffect(() => {
        // 1. Get the current active tab ID
        if (typeof chrome !== 'undefined' && chrome.tabs) {
            chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
                if (tabs[0]?.id) {
                    setActiveTabId(tabs[0].id);
                }
            });
        }

        // 2. Listen for messages, but filter by tab ID
        if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
            const listener = (message, sender, sendResponse) => {
                // Ignore messages from other tabs (or background tasks not related to this tab)
                if (activeTabId && sender.tab && sender.tab.id !== activeTabId) {
                    return;
                }

                if (message.type === 'THREATS_DETECTED') {
                    setStatus('danger');
                    setThreats(message.payload.matches);
                    setScanning(false);
                } else if (message.type === 'SAFE') {
                    setStatus('secure');
                    setThreats([]);
                    setScanning(false);
                }
            };

            chrome.runtime.onMessage.addListener(listener);
            return () => chrome.runtime.onMessage.removeListener(listener);
        }
    }, [activeTabId]); // Re-bind listener when activeTabId is set

    const showResults = (response) => {
        setScanning(false);
        if (chrome.runtime.lastError || !response) {
            setScanError("Could not reach this page. Reload the tab and try again (browser pages like chrome:// cannot be scanned).");
            return;
        }
        const found = response.matches || [];
        setThreats(found);
        setStatus(found.length ? 'danger' : 'secure');
        chrome.storage.local.get(['activityLog'], (r) => setLogs(r.activityLog || []));
    };

    const handleScan = () => {
        setScanning(true);
        setThreats([]);
        setScanError("");
        setStatus('secure');
        const send = (tabId) => chrome.tabs.sendMessage(tabId, { type: "MANUAL_SCAN" }, showResults);
        if (activeTabId) send(activeTabId);
        else chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => { if (tabs[0]?.id) send(tabs[0].id); else showResults(null); });
    };

    return (
        <div className="w-80 min-h-[450px] bg-slate-900 text-white p-5 font-sans flex flex-col">
            <header className="flex items-center justify-between mb-6 border-b border-slate-700 pb-4">
                <h1 className="text-xl font-bold bg-gradient-to-r from-blue-400 to-cyan-300 bg-clip-text text-transparent">
                    Surgical-Guard
                </h1>
                <div className={`w-3 h-3 rounded-full ${status === 'secure' ? 'bg-green-500 shadow-[0_0_10px_#22c55e]' : 'bg-red-500 shadow-[0_0_10px_#ef4444]'}`}></div>
            </header>

            {/* User Intent Anchor */}
            <div className="mb-4 p-3 bg-slate-800/50 rounded-xl border border-blue-500/20">
                <label className="text-[10px] text-blue-400 font-bold uppercase tracking-widest block mb-1.5">
                    🎯 Session Intent Anchor
                </label>
                <input 
                    type="text" 
                    placeholder="e.g., Summarise my unread emails" 
                    value={userIntent}
                    onChange={handleIntentChange}
                    className="w-full bg-black/40 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/30 placeholder:text-slate-600 transition-all"
                />
                <p className="text-[9px] text-slate-500 mt-1 italic">Agent actions outside this goal (sending, paying, deleting...) are blocked or held, and page instructions asking for them are flagged.</p>
            </div>

            <div className="status-card mb-6 text-center flex-grow">
                {status === 'secure' ? (
                    <div className="p-4 bg-slate-800/50 rounded-xl border border-slate-700 backdrop-blur-sm transition-all duration-300">
                        <div className="text-5xl mb-2">{scanning ? '🔍' : '🛡️'}</div>
                        <h2 className="text-lg font-semibold text-green-400">{scanning ? 'Analyzing...' : 'System Secure'}</h2>
                        <p className="text-sm text-slate-400 mt-1">
                            {scanning ? 'Scanning semantic context...' : 'No active threats detected.'}
                        </p>
                    </div>
                ) : (
                    <div className="p-4 bg-red-900/20 rounded-xl border border-red-500/50 backdrop-blur-sm transition-all duration-300 animate-pulse">
                        <div className="text-5xl mb-2">⚠️</div>
                        <h2 className="text-lg font-semibold text-red-400">Threat Detected</h2>
                        <p className="text-sm text-red-200 mt-1">{threats.length} potential injection attempt(s) found{threats.some(t => t.sanitized) ? ' and neutralised' : ''}.</p>
                    </div>
                )}
            </div>

            <button
                onClick={handleScan}
                disabled={scanning}
                className="w-full py-3 mb-6 bg-blue-600 hover:bg-blue-500 disabled:bg-slate-700 rounded-lg font-bold shadow-lg transition-all"
            >
                {scanning ? 'Surgically Scanning...' : 'Scan Page (incl. images)'}
            </button>
            {scanError && <p className="text-xs text-yellow-300 -mt-4 mb-4">{scanError}</p>}

            <div className="log-section max-h-40 overflow-y-auto">
                <h3 className="text-xs font-uppercase tracking-wider text-slate-500 mb-3 sticky top-0 bg-slate-900 pb-2">ACTIVITY LOG</h3>
                <div className="space-y-2">
                    {!scanning && threats.length === 0 && (
                        <div className="text-sm text-slate-600 italic text-center py-2">Ready to scan.</div>
                    )}
                    {threats.map((t, i) => (
                        <div key={i} className="text-xs bg-slate-800 p-2 rounded border-l-2 border-red-500 text-left mb-2">
                            <span className="font-bold text-red-300 block">{t.type}</span>
                            <span className="text-slate-400 block mb-1" title={t.subtype}>{t.subtype}{typeof t.score === 'number' ? ` · score ${t.score.toFixed(2)}` : ''}</span>
                            {Array.isArray(t.reasoning) && t.reasoning.length > 0 && (
                                <ul className="text-[10px] text-slate-500 mb-1 list-disc list-inside">
                                    {t.reasoning.slice(0, 3).map((reason, k) => <li key={k} className="truncate" title={reason}>{reason}</li>)}
                                </ul>
                            )}
                            
                            {/* XAI Heatmap Section */}
                            {t.heatmap && (
                                <div className="mt-2 mb-2 p-2 bg-black/40 rounded border border-slate-700">
                                    <div className="text-[10px] text-slate-500 uppercase mb-1 font-bold">Classifier Heatmap (XAI) - redder words push towards "injection"</div>
                                    <div className="flex flex-wrap gap-1">
                                        {t.heatmap.map((h, j) => (
                                            <span 
                                                key={j} 
                                                style={{ 
                                                    backgroundColor: `rgba(239, 68, 68, ${Math.max(0, h.score)})`,
                                                    color: h.score > 0.4 ? 'white' : 'inherit'
                                                }}
                                                className="px-1 rounded transition-colors"
                                                title={`Similarity: ${(h.score * 100).toFixed(1)}%`}
                                            >
                                                {h.word}
                                            </span>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {t.match && !t.heatmap && (
                                <div className="bg-black/30 p-1 rounded text-slate-500 font-mono break-all leading-tight">
                                    "{t.match.substring(0, 60)}{t.match.length > 60 ? '...' : ''}"
                                </div>
                            )}
                        </div>
                    ))}
                </div>
            </div>
            <div className="mt-4 border-t border-slate-700 pt-3">
                <div className="flex justify-between items-center mb-2">
                    <h3 className="text-xs tracking-wider text-slate-500">HISTORY</h3>
                    {logs.length > 0 && <button onClick={handleClearLogs} className="text-[10px] text-red-400 underline">Clear</button>}
                </div>
                <div className="max-h-32 overflow-y-auto space-y-1">
                    {logs.length === 0 && <div className="text-xs text-slate-600 italic">No threats recorded yet.</div>}
                    {logs.map(log => (
                        <div key={log.id} className={`text-[11px] bg-slate-800/60 p-2 rounded border-l-2 ${String(log.threatType || '').startsWith('ACTION_BLOCK') ? 'border-red-500' : String(log.threatType || '').startsWith('ACTION') || log.threatType === 'RESPONSE_WARN' ? 'border-yellow-400' : 'border-orange-400'}`}>
                            <div className="flex justify-between gap-2">
                                <span className="truncate text-slate-200" title={log.title}>{log.title || 'Unknown page'}</span>
                                <span className="text-slate-500 whitespace-nowrap">{log.threatCount}</span>
                            </div>
                            <div className="text-slate-500 truncate" title={log.details}>{log.details}</div>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}

export default App;
