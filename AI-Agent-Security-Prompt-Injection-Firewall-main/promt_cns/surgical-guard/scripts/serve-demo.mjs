/**
 * Serves the agent demo and the test pages on http://localhost:5174
 *   npm run demo
 * (A plain static server: the demo page imports the Surgical-Guard modules from src/.)
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 5174);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const ALLOWED = ['demo', 'src', 'tests/e2e'];

export function createServer() {
    return http.createServer((req, res) => {
        let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '');
        if (!rel) { res.writeHead(302, { location: '/demo/agent-demo.html' }); return res.end(); }
        const file = path.resolve(ROOT, rel);
        const inside = ALLOWED.some(d => file.startsWith(path.join(ROOT, d) + path.sep)) || /^[\w-]+\.html$/.test(rel);
        if (!inside || !file.startsWith(ROOT) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('not found'); }
        res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
        fs.createReadStream(file).pipe(res);
    });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    createServer().listen(PORT, '127.0.0.1', () => {
        console.log(`Agent demo:  http://localhost:${PORT}/demo/agent-demo.html`);
        console.log(`Test pages:  http://localhost:${PORT}/test_attack.html  (and the other test_*.html files)`);
    });
}
