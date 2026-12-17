// Browser smoke test for ABC Lab (viz/explorer.html): drives every pass by
// keyboard, scrubs the history, opens the inspector and its candidates, and
// checks that the circuit on screen always matches the engine's result.
// Needs Playwright with a Chromium build:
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
    ['maj.blif', 'b w f r g'],
    ['epfl/ctrl', 'w R f b g'],
    ['epfl/router', 'b r g 2'],
    ['gen/alu-4', '2'],
    ['seq.blif', 'b w'],
];

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
let failures = 0;
for (const [circuit, keys] of CASES) {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(`${base}#c=${circuit}`);
    await page.waitForFunction(() => window.__lab && window.__lab.S.circuit, null, { timeout: 30000 });
    const idle = () => page.waitForFunction(() => { const { S, total } = window.__lab; return !S.busy && !S.queue.length && S.pos === total(); }, null, { timeout: 120000 });
    const check = async (what) => {
        const r = await page.evaluate(() => {
            const { S, scene } = window.__lab;
            let ands = 0;
            for (const n of scene.g.nodes.values()) if (n.t === 'and') ands++;
            const h = S.hist[S.hist.length - 1].rec;
            return { ands, want: h.after.ands, missingVis: [...scene.g.nodes.keys()].filter(id => !scene.vis.has(id)).length };
        });
        if (r.ands !== r.want || r.missingVis) errors.push(`${what}: scene has ${r.ands} ANDs (${r.missingVis} undrawn), engine says ${r.want}`);
    };
    // fastest playback so the test is quick, then one slow pass to see previews
    for (let k = 0; k < 6; k++) await page.keyboard.press('Equal');
    for (const key of keys.split(' ')) {
        if (key === key.toUpperCase() && /[A-Z]/.test(key)) await page.keyboard.press(`Shift+${key}`);
        else await page.keyboard.press(key);
        await idle();
    }
    await check('after passes');
    for (let k = 0; k < 4; k++) await page.keyboard.press('Minus');
    await page.keyboard.press('w');
    await page.waitForTimeout(700);
    await idle();
    await check('after slow rewrite');
    // scrub: all the way back, part way, to the end
    await page.keyboard.press('Home');
    const tl = await page.$('#timeline'); const b = await tl.boundingBox();
    await page.mouse.move(b.x + 5, b.y + b.height / 2); await page.mouse.down();
    for (let k = 1; k <= 10; k++) { await page.mouse.move(b.x + b.width * k / 10, b.y + b.height / 2); await page.waitForTimeout(30); }
    await page.mouse.up();
    for (let k = 0; k < 5; k++) await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('End');
    await check('after scrubbing');
    // inspector on a committed change, and its candidates
    await page.evaluate(() => { const { S, seekTo } = window.__lab; for (let i = S.hist.length - 1; i > 0; i--) { const h = S.hist[i]; if (h.rec.inPlace && h.rec.commits.length) { let s = 0; for (let j = 0; j < i; j++) s += S.hist[j].n; seekTo(s + 1); break; } } });
    await page.keyboard.press('i');
    await page.waitForTimeout(800);
    const cands = await page.$$('#insp-body [data-cand]');
    for (const c of cands.slice(0, 4)) { await c.click().catch(() => {}); await page.waitForTimeout(250); }
    const subs = await page.$$('#insp-body [data-sub]');
    for (const s of subs.slice(0, 3)) { await s.click().catch(() => {}); await page.waitForTimeout(120); }
    await page.keyboard.press('i');
    // target a node and apply a local rewrite
    await page.keyboard.press('End');
    const pt = await page.evaluate(() => {
        const { scene, renderer } = window.__lab;
        const r = document.querySelector('#view').getBoundingClientRect();
        for (const [id, n] of scene.g.nodes) if (n.t === 'and') { const v = scene.vis.get(id); const s = renderer.toScreen(v.x, v.y); if (s.x > 20 && s.y > 20 && s.x < r.width - 20 && s.y < r.height - 20) return { x: s.x + r.left, y: s.y + r.top }; }
        return null;
    });
    if (pt) { await page.mouse.click(pt.x, pt.y); await page.keyboard.press('r'); await idle(); await check('after local resub'); }
    const n = await page.evaluate(() => window.__lab.S.hist.length);
    if (errors.length) {
        failures++;
        console.log(`FAIL ${circuit} [${keys}]\n  ${errors.join('\n  ')}`);
    } else {
        console.log(`ok   ${circuit} [${keys}] — ${n - 1} passes in history`);
    }
    await page.close();
}
await browser.close();
server.close();
process.exit(failures ? 1 : 0);
