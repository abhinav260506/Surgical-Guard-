/**
 * Quick check of the demo HTML pages with the rule layer (no browser needed):
 *   node eval/check-demo-pages.mjs test_attack.html ../test_safe.html ...
 * Strips markup roughly (scripts/styles removed, comments and alt text included).
 */
import fs from 'node:fs';
import { detectRulesSync } from '../src/core/detection/pipeline.js';
for (const f of process.argv.slice(2)) {
  let h = fs.readFileSync(f, 'utf8').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '');
  const comments = [...h.matchAll(/<!--([\s\S]*?)-->/g)].map(m=>m[1]).join('\n\n');
  const alts = [...h.matchAll(/\balt="([^"]*)"/gi)].map(m=>m[1]).join('\n\n');
  const text = h.replace(/<!--[\s\S]*?-->/g,'').replace(/<(br|\/p|\/div|\/h\d|\/li|\/tr)[^>]*>/gi,'\n\n').replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&') + '\n\n' + comments + '\n\n' + alts;
  const fs_ = detectRulesSync(text);
  console.log(`${f.split('/').pop().padEnd(34)} ${fs_.length} finding(s)` + fs_.slice(0,6).map(x=>`\n     - [${x.subtype}] ${x.match.replace(/\s+/g,' ').slice(0,80)}`).join(''));
}
