/**
 * Copies the files the extension needs to run fully offline into public/
 * (Vite copies public/ into dist/ on build). Runs automatically before `npm run build`.
 *
 *   public/ort/     ONNX Runtime WASM binaries (from node_modules/@xenova/transformers/dist)
 *   public/models/  the sentence-embedding model the classifier head was trained on
 *                   (src/core/embedding-models.js), quantised, + tokenizer
 *
 * The model is taken from the local transformers.js cache if present (created by
 * `npm run train` / `npm test`), otherwise downloaded once from Hugging Face.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const TJS = path.join(ROOT, 'node_modules', '@xenova', 'transformers');
import { ACTIVE_EMBEDDING_MODEL } from '../src/core/embedding-models.js';
const MODEL = ACTIVE_EMBEDDING_MODEL;
const FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx'];

// 1. WASM runtime
const ortOut = path.join(PUBLIC, 'ort');
fs.mkdirSync(ortOut, { recursive: true });
// Only the single-threaded builds: VectorEngine sets numThreads = 1 (a service worker is
// not cross-origin isolated, so the threaded builds could not be used anyway).
for (const f of fs.readdirSync(ortOut)) if (f.includes('threaded')) fs.rmSync(path.join(ortOut, f));
for (const f of fs.readdirSync(path.join(TJS, 'dist')).filter(f => f.endsWith('.wasm') && !f.includes('threaded'))) {
    fs.copyFileSync(path.join(TJS, 'dist', f), path.join(ortOut, f));
}
console.log('prepare-assets: copied ONNX Runtime WASM files to public/ort/');

// 2. Model files (only the active model is shipped)
const modelsDir = path.join(PUBLIC, 'models');
if (fs.existsSync(modelsDir)) {
    for (const org of fs.readdirSync(modelsDir)) {
        for (const name of fs.readdirSync(path.join(modelsDir, org))) {
            if (`${org}/${name}` !== MODEL) fs.rmSync(path.join(modelsDir, org, name), { recursive: true, force: true });
        }
    }
}
const modelOut = path.join(PUBLIC, 'models', ...MODEL.split('/'));
const cache = path.join(TJS, '.cache', ...MODEL.split('/'));
for (const f of FILES) {
    const dest = path.join(modelOut, ...f.split('/'));
    if (fs.existsSync(dest) && fs.statSync(dest).size > 0) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const cached = path.join(cache, ...f.split('/'));
    if (fs.existsSync(cached)) {
        fs.copyFileSync(cached, dest);
        continue;
    }
    const url = `https://huggingface.co/${MODEL}/resolve/main/${f}`;
    process.stdout.write(`prepare-assets: downloading ${f} ... `);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Download failed (${res.status}) for ${url}`);
    fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
    console.log('done');
}
console.log(`prepare-assets: model ready in public/models/${MODEL}/`);
