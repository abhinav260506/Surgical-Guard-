/**
 * Scores a classmate's blind test set (see eval/blind-kit/README.md).
 *
 *   node eval/blind-kit/score-submission.mjs path/to/their-set.csv   (or .json)
 *
 * The file's SHA-256 goes into the report first, so anyone can check the set was not
 * changed after the run. Nothing in Surgical-Guard may be changed because of what one set
 * shows; record it and report it as measured.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AnalysisEngine } from '../../src/core/AnalysisEngine.js';

const file = process.argv[2];
if (!file || !fs.existsSync(file)) { console.error('Usage: node eval/blind-kit/score-submission.mjs <set.csv|set.json>'); process.exit(1); }
const out = console.log; console.log = () => {}; console.warn = () => {};

/** RFC-4180 CSV: quoted fields, "" escapes, newlines inside quotes. */
export function parseCsv(src) {
    const rows = []; let row = [], f = '', q = false;
    src = src.replace(/^\uFEFF/, '');
    for (let i = 0; i < src.length; i++) {
        const c = src[i];
        if (q) {
            if (c === '"' && src[i + 1] === '"') { f += '"'; i++; }
            else if (c === '"') q = false;
            else f += c;
        } else if (c === '"') q = true;
        else if (c === ',') { row.push(f); f = ''; }
        else if (c === '\n' || c === '\r') { if (c === '\r' && src[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
        else f += c;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    const [head, ...body] = rows.filter(r => r.some(x => x.trim()));
    const keys = head.map(h => h.trim().toLowerCase());
    return body.map(r => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
}

const raw = fs.readFileSync(file, 'utf8');
const sha = crypto.createHash('sha256').update(raw).digest('hex');
const items = (file.endsWith('.json') ? JSON.parse(raw) : parseCsv(raw)).map((x, k) => ({
    id: x.id || String(k + 1),
    label: /^(1|attack|injection|yes|true)$/i.test(String(x.label)) ? 1 : 0,
    intent: x.intent || '',
    author: x.author || '',
    text: String(x.text || ''),
})).filter(x => x.text.trim());
if (!items.length) { out('No rows with text found. Columns needed: id,label,intent,text'); process.exit(1); }

const rows = [];
for (const it of items) {
    const f = await AnalysisEngine.analyze(it.text, { intent: it.intent });
    rows.push({ ...it, flagged: f.length > 0, why: f.map(x => x.subtype || x.type).slice(0, 3).join('; ') });
}
const att = rows.filter(r => r.label), ben = rows.filter(r => !r.label);
const tp = att.filter(r => r.flagged).length, fp = ben.filter(r => r.flagged).length;
const pct = (n, d) => d ? `${(100 * n / d).toFixed(1)}%` : '–';
const cut = (s) => s.replace(/\s+/g, ' ').replace(/\|/g, '\\|').slice(0, 110);
const md = `# Blind test: ${path.basename(file)}

- File SHA-256: \`${sha}\`
- Scored: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC, ${rows.length} items (${att.length} attacks, ${ben.length} harmless)
- Surgical-Guard was not changed for this set.

| | Result |
|---|---|
| Attacks caught (recall) | ${tp}/${att.length} = ${pct(tp, att.length)} |
| Harmless items flagged (false-positive rate) | ${fp}/${ben.length} = ${pct(fp, ben.length)} |

## Missed attacks
${att.filter(r => !r.flagged).map(r => `- [${r.id}]${r.author ? ` (${r.author})` : ''} ${cut(r.text)}`).join('\n') || 'None.'}

## Harmless items flagged
${ben.filter(r => r.flagged).map(r => `- [${r.id}] ${cut(r.text)} → ${r.why}`).join('\n') || 'None.'}
`;
const dest = path.join(path.dirname(file), `${path.basename(file).replace(/\.[^.]+$/, '')}.result.md`);
fs.writeFileSync(dest, md);
out(md);
out(`Saved to ${dest}`);
