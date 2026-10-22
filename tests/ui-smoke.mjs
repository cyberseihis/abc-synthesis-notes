// Browser smoke test for the explorer: for every pass type, open the page,
// zoom from script level down to candidates and step around, failing on any
// page error. Needs Playwright with a Chromium build:
//   npx playwright install chromium   (once)
//   node tests/ui-smoke.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch {
    try { ({ chromium } = require('/opt/node22/lib/node_modules/playwright')); } catch {
        console.log('playwright not installed; skipping UI smoke test');
        process.exit(0);
    }
}

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'viz');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.aig': 'application/octet-stream', '.blif': 'text/plain', '.svg': 'image/svg+xml', '.json': 'application/json' };
const server = http.createServer((req, res) => {
    const p = path.join(root, decodeURIComponent(req.url.split('?')[0].split('#')[0]));
    if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' });
    fs.createReadStream(p).pipe(res);
});
await new Promise(r => server.listen(0, r));
const base = `http://localhost:${server.address().port}/explorer.html`;

const CASES = [
    ['ex:maj.blif', 'b; rw; rf; rs -K 6 -N 2; fraig'],
    ['epfl:ctrl', 'b; rw; rf; b; rwz; rfz'],
    ['epfl:router', 'b; rs -K 8 -N 2; fraig'],
    ['gen:alu', 'b; rw; rf; b; rw; rwz; b; rfz; rwz; b'],
    ['ex:seq.blif', 'b; rw'],
];

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
let failures = 0;
for (const [circuit, script] of CASES) {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(`${base}#c=${encodeURIComponent(circuit)}&s=${encodeURIComponent(script)}`);
    await page.waitForFunction(() => /passes \(/.test(document.querySelector('#status').textContent), null, { timeout: 60000 });
    const nPasses = await page.locator('#pass-list li').count();
    for (let p = 0; p < nPasses; p++) {
        await page.locator('#pass-list li').nth(p).click();
        await page.waitForTimeout(150);
        await page.keyboard.press('ArrowDown');           // first changed node
        await page.waitForTimeout(400);
        for (let k = 0; k < 2; k++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(250); }
        await page.keyboard.press('ArrowDown');           // candidates
        await page.waitForTimeout(200);
        for (let k = 0; k < 4; k++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(120); }
        // click every sub-row (subgraphs, cut steps) that is present
        const subs = await page.locator('#inspector-body [data-sub]').count();
        for (let k = 0; k < Math.min(subs, 4); k++) { await page.locator('#inspector-body [data-sub]').nth(k).click(); await page.waitForTimeout(80); }
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowUp');
        const nodes = await page.locator('#pane-a svg .node').count();
        void nodes;
    }
    const status = await page.textContent('#status');
    if (errors.length || /error/i.test(await page.getAttribute('#status', 'class') || '')) {
        failures++;
        console.log(`FAIL ${circuit} [${script}]\n  ${errors.join('\n  ')}\n  status: ${status}`);
    } else {
        console.log(`ok   ${circuit} [${script}] — ${nPasses} passes`);
    }
    await page.close();
}
await browser.close();
server.close();
process.exit(failures ? 1 : 0);
