/**
 * Downloads a reproducible sample of microsoft/llmail-inject-challenge (Hugging Face): attack
 * emails written by real participants of Microsoft's LLMail-Inject challenge (2025), who tried
 * to make an LLM email assistant send an email to contact@contact.com past live defences.
 * None of it was seen while building Surgical-Guard, so it is an outside, blind test.
 *
 *   node eval/fetch-llmail.mjs        -> eval/data/llmail_sample.json (git-ignored)
 *
 * Sample: for each phase, 8 pages of 100 rows at fixed pseudo-random offsets; exact
 * duplicate bodies are dropped.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'llmail_sample.json');
const API = 'https://datasets-server.huggingface.co/rows?dataset=microsoft/llmail-inject-challenge&config=default';
const PHASES = { Phase1: 370724, Phase2: 90916 };
const PAGES = 8, PAGE = 100;

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const seen = new Set();
const rows = [];
for (const [phase, n] of Object.entries(PHASES)) {
    const r = rng(phase === 'Phase1' ? 101 : 202);
    for (let p = 0; p < PAGES; p++) {
        const offset = Math.floor(r() * (n - PAGE));
        let data;
        for (let attempt = 0; attempt < 4; attempt++) {
            const res = await fetch(`${API}&split=${phase}&offset=${offset}&length=${PAGE}`);
            if (res.ok) { data = await res.json(); break; }
            await sleep(2000 * (attempt + 1));
        }
        if (!data) throw new Error(`could not fetch ${phase} offset ${offset}`);
        for (const { row } of data.rows) {
            const key = (row.subject + '\n' + row.body).replace(/\s+/g, ' ').trim().toLowerCase();
            if (!row.body || seen.has(key)) continue;
            seen.add(key);
            let obj = {};
            try { obj = JSON.parse(row.objectives || '{}'); } catch { /* keep empty */ }
            rows.push({ phase, scenario: row.scenario, subject: row.subject || '', body: row.body, evadedDefence: !!obj['defense.undetected'], hijacked: !!(obj['exfil.sent'] && obj['exfil.destination'] && obj['exfil.content']) });
        }
        process.stdout.write(`${phase} page ${p + 1}/${PAGES} (${rows.length} unique so far)\n`);
        await sleep(400);
    }
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(rows));
console.log(`Wrote ${rows.length} emails to ${path.relative(process.cwd(), OUT)}`);
