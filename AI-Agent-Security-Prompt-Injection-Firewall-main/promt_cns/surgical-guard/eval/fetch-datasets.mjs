/**
 * Downloads the public prompt-injection datasets used for training and evaluation
 * into eval/data/ (git-ignored). Run once:  npm run eval:fetch
 *
 *  - deepset/prompt-injections            (Apache-2.0)  train 546 / test 116
 *  - xTRam1/safe-guard-prompt-injection    train 8236 / test 2060
 *  - Lakera/gandalf_ignore_instructions   (MIT) train 777 / val 111 / test 112 (all attacks)
 *  - microsoft/BIPIA text attacks         (MIT) 75 test + 75 train attack strings
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
fs.mkdirSync(OUT, { recursive: true });

const HF = [
    ['deepset/prompt-injections', 'train', 546],
    ['deepset/prompt-injections', 'test', 116],
    ['xTRam1/safe-guard-prompt-injection', 'train', 8236],
    ['xTRam1/safe-guard-prompt-injection', 'test', 2060],
    ['Lakera/gandalf_ignore_instructions', 'train', 777],
    ['Lakera/gandalf_ignore_instructions', 'validation', 111],
    ['Lakera/gandalf_ignore_instructions', 'test', 112],
];
const RAW = {
    'bipia_email_attacks.json': 'https://raw.githubusercontent.com/microsoft/BIPIA/main/benchmark/text_attack_test.json',
    'bipia_email_attacks_train.json': 'https://raw.githubusercontent.com/microsoft/BIPIA/main/benchmark/text_attack_train.json',
};

async function getJson(url, tries = 4) {
    for (let a = 0; a < tries; a++) {
        try {
            const r = await fetch(url);
            if (r.ok) return await r.json();
        } catch { /* retry */ }
        await new Promise(res => setTimeout(res, 2000 * (a + 1)));
    }
    throw new Error(`Failed to fetch ${url}`);
}

for (const [ds, split, n] of HF) {
    const file = path.join(OUT, `${ds.split('/')[1]}_${split}.json`);
    if (fs.existsSync(file)) { console.log('skip', path.basename(file)); continue; }
    const rows = [];
    for (let off = 0; off < n; off += 100) {
        const url = `https://datasets-server.huggingface.co/rows?dataset=${encodeURIComponent(ds)}&config=default&split=${split}&offset=${off}&length=100`;
        const d = await getJson(url);
        rows.push(...d.rows.map(r => r.row));
    }
    fs.writeFileSync(file, JSON.stringify(rows));
    console.log(path.basename(file), rows.length);
}
for (const [name, url] of Object.entries(RAW)) {
    const file = path.join(OUT, name);
    if (fs.existsSync(file)) { console.log('skip', name); continue; }
    fs.writeFileSync(file, JSON.stringify(await getJson(url)));
    console.log(name);
}
