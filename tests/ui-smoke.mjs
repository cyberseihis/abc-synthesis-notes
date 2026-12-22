// Drives ABC Lab in headless Chromium and checks after every move that the
// circuit on screen is the circuit the engine computed.
//
//   node tests/ui-smoke.mjs [scenario ...]      needs Playwright

import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'viz');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' };
const server = http.createServer((q, r) => {
    const f = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]));
    if (!f.startsWith(ROOT)) { r.writeHead(403); r.end(); return; }
    fs.readFile(f, (e, d) => { r.writeHead(e ? 404 : 200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); r.end(d); });
});
await new Promise(r => server.listen(0, r));
const base = `http://localhost:${server.address().port}/explorer.html`;
const browser = await chromium.launch();

// Runs in the page: compares the picture's graph with the engine's record.
function inspect() {
    const { S, H, stage, beats, gates } = window.__lab, bad = [];
    const P = H.passes[S.p], g = H.g;
    if (S.d === 1 && !S.wi) {
        if (g.nAnds !== P.rec.after.ands) bad.push(`${g.nAnds} gates drawn, engine says ${P.rec.after.ands}`);
        g.levels();
        if (g.depth !== P.rec.after.levels) bad.push(`depth ${g.depth}, engine says ${P.rec.after.levels}`);
        // every pass has to leave the outputs alone
        const pis = [...g.nodes.values()].filter(n => n.t === 'pi').map(n => n.id);
        const sig = [];
        for (let k = 0; k < 24; k++) {
            const v = g.simulate(new Map(pis.map((id, i) => [id, (Math.imul(id * 2654435761 + k * 40503 + i, 2246822519) >>> 13) & 1])));
            sig.push(g.pos.map(l => v.get(l >> 1) ^ (l & 1)).join(''));
        }
        const s = sig.join('|');
        window.__out = window.__out && window.__out.H === P0() ? window.__out : { H: P0(), s };
        if (window.__out.s !== s) bad.push('outputs changed');
    }
    function P0() { return H.passes[0]; }
    for (const id of g.nodes.keys()) if (id !== 0 && !stage.vis.has(id)) bad.push(`gate ${id} is not drawn`);
    for (const k of stage.vis.keys()) if (typeof k === 'number' && k !== 0 && !g.nodes.has(k)) bad.push(`gate ${k} is drawn but gone`);
    if (S.d >= 3) {
        const B = beats()[S.b];
        if (!B) bad.push('no choice on screen');
        else if (!stage.lens) bad.push('no lens');
        if (S.d === 4 && !gates()[S.q]) bad.push('no gate on screen');
        if (!document.querySelector('#panel h2')?.textContent.trim()) bad.push('panel is empty');
        if (/undefined|NaN|\[\[/.test(document.querySelector('#panel').textContent)) bad.push('panel text is broken: ' + document.querySelector('#panel').textContent.slice(0, 200));
    }
    return { bad: bad.slice(0, 5), d: S.d, p: S.p, s: S.s, b: S.b, q: S.q, passes: H.passes.length };
}

async function lab(name, hash = '') {
    const page = await browser.newPage({ viewport: { width: 1380, height: 820 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.stack));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    const t = {
        page, name,
        idle: () => page.waitForFunction(() => window.__lab && window.__lab.S.open && window.__lab.idle(), null, { timeout: 60000 }),
        async check(where) {
            const r = await page.evaluate(inspect);
            if (errors.length) throw new Error(`${name}, ${where}: ${errors[0]}`);
            if (r.bad.length) throw new Error(`${name}, ${where}: ${r.bad.join('; ')} at ${JSON.stringify(r)}`);
            return r;
        },
        async key(...ks) { let r; for (const k of ks) { await page.keyboard.press(k); await t.idle(); r = await t.check(k); } return r; },
        async open(h) { await page.goto('about:blank'); await page.goto(base + h); if (h) { await t.idle(); await t.check('open'); } },
    };
    await t.open(hash);
    return t;
}
const must = (ok, msg) => { if (!ok) throw new Error(msg); };
const hash = (c, s) => '#' + new URLSearchParams({ c, ...(s ? { s } : {}) });

const SCENARIOS = {
    async 'every pass, every depth, both directions'() {
        const t = await lab('depths', hash('gen/alu-2'));
        for (const k of ['b', 'w', 'f', 'r', 'g', 'Shift+W', 'Shift+F', 'Shift+R']) {
            await t.key(k);
            let r = await t.key('ArrowDown', 'ArrowDown', 'ArrowDown');
            must(r.d >= 3, `${k}: could not go inside`);
            for (let i = 0; i < 14; i++) await t.key('ArrowRight');
            for (let i = 0; i < 9; i++) await t.key('ArrowLeft');
            r = await t.key('Shift+ArrowLeft', 'End');
            must(r.d === 1, 'jumping lands on a pass');
        }
        await t.key('Home', 'ArrowRight', 'ArrowRight', 'ArrowLeft');
    },
    async 'walk a whole history gate by gate and back'() {
        const t = await lab('walk', hash('eq:s = a^b^c\nk = a&b | a&c | b&c', 'rs -K 6; rwz; b'));
        await t.key('Home', 'ArrowDown', 'ArrowDown');
        const at = [];
        for (let i = 0; i < 400; i++) { const r = await t.key('ArrowRight'); const k = [r.d, r.p, r.s, r.b, r.q].join(); if (at.at(-1) === k) break; at.push(k); }
        must(at.length > 30, `walk was only ${at.length} steps`);
        at.pop();
        for (let i = 0; i < 25; i++) { const r = await t.key('ArrowLeft'); must([r.d, r.p, r.s, r.b, r.q].join() === at.pop(), 'stepping back does not retrace the way'); }
    },
    async 'mashing keys'() {
        const t = await lab('mash', hash('gen/multiplier-3'));
        const ks = ['w', 'ArrowRight', 'b', 'ArrowDown', 'r', 'ArrowDown', 'ArrowRight', 'Space', 'f', 'ArrowLeft', 'ArrowUp', 'z', 'Tab', 'g', 'Escape', 'x', 's', 'p', 'a', 'ArrowDown', '0', 'ArrowRight', 'Enter', 'Shift+W'];
        let x = 7;
        for (let i = 0; i < 160; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; await t.page.keyboard.press(ks[(x >> 8) % ks.length]); if (i % 20 === 19) { await t.page.keyboard.press('Escape'); await t.idle(); await t.check(`mash ${i}`); } }
        await t.key('Escape', 'Escape', 'End');
    },
    async 'ask one gate, flip through options, take one'() {
        const t = await lab('what if', hash('gen/adder-4'));
        for (const [k, name] of [['w', 's1'], ['f', 's2'], ['r', 's3']]) {
            await t.page.waitForTimeout(800);
            const at = await t.page.evaluate((nm) => { const { H, stage } = window.__lab, b = stage.vis.get(H.g.pos[H.g.poNames.indexOf(nm)] >> 1); return stage.toScreen(b.tx, b.ty); }, name);
            await t.page.mouse.click(at.x, at.y);
            must(await t.page.evaluate(() => window.__lab.S.sel) !== null, `could not select ${name}`);
            if ((await t.key(k, 'Tab', 'ArrowLeft', 'ArrowRight', 'ArrowDown')).d === 4) await t.key('ArrowUp');
            must(await t.page.evaluate(() => !!window.__lab.S.wi), 'not in a what-if');
            const n = await t.page.evaluate(() => window.__lab.H.passes.length);
            if (await t.page.locator('[data-take]').count()) { await t.key('Enter', 'Escape'); must(await t.page.evaluate(() => window.__lab.H.passes.length) === n + 1, 'the choice was not kept'); } else await t.key('Escape');
            await t.page.mouse.move(5, 5);
        }
        await t.key('Home', 'End');
    },
    async 'menu, equations, files, signals, script, branching'() {
        const t = await lab('page');
        const p = t.page;
        await p.fill('#eq', 'f = a &');
        must(await p.locator('#eq-go').isDisabled(), 'broken equations must not build');
        await p.fill('#eq', 'f = a&b | a&c'); await p.click('#eq-go'); await t.idle(); await t.check('equations');
        await p.keyboard.press('s'); await p.waitForTimeout(100);
        must(await p.evaluate(() => window.__lab.stage.values?.size > 0), 'no signals');
        await p.keyboard.press('/'); await p.keyboard.type('rf; b; rw'); await p.keyboard.press('Enter'); await t.idle(); await t.check('script');
        must(/s=rf/.test(await p.evaluate(() => location.hash)), 'the link does not hold the script');
        const r = await t.key('z', 'z', 'w');
        must(r.passes === 3, `branching left ${r.passes} passes`);
        await p.keyboard.press('o');
        await p.setInputFiles('#file', path.join(ROOT, 'explorer/examples/epfl/ctrl.aig')); await p.waitForFunction(() => window.__lab.S.name === 'ctrl'); await t.idle(); await t.check('file');
        await t.key('1');
        await p.keyboard.press('t'); await p.keyboard.press('?'); must(await p.locator('#help').isVisible(), 'no help'); await p.keyboard.press('Escape');
        await p.keyboard.press('o'); await p.setInputFiles('#file', { name: 'bad.aig', mimeType: 'x', buffer: Buffer.from('not a circuit') }); await p.waitForSelector('#toast.bad.show'); await t.check('bad file');
    },
    async 'every lesson can be finished'() {
        const t = await lab('lessons');
        const p = t.page;
        const state = () => p.evaluate(() => { const L = window.__lab.S.lesson; return { i: L?.i, k: L?.k, met: L?.met, wait: !!document.querySelector('#coach .todo')?.textContent }; });
        const until = async (k) => { for (let i = 0; i < 40 && !(await state()).met; i++) await t.key(k); };
        const click = async (f) => { await p.waitForTimeout(600); const q = await p.evaluate(f); await p.mouse.click(q.x, q.y); await p.waitForTimeout(120); };
        const pi = (n) => click(`(() => { const { H, stage } = window.__lab; for (const x of H.g.nodes.values()) if (x.name === '${n}') { const b = stage.vis.get(x.id); return stage.toScreen(b.x, b.y); } })()`);
        const inside = async () => { await t.key('ArrowDown', 'ArrowDown'); await until('ArrowRight'); };
        const DO = {
            '0.1': () => pi('c'), '0.3': async () => { await pi('c'); await pi('a'); },
            '1.0': () => until('ArrowDown'), '1.1': () => until('ArrowRight'), '1.3': () => until('ArrowUp'),
            '2.1': () => t.key('b'), '2.2': inside, '2.3': () => until('ArrowRight'), '2.4': async () => { await t.key('b'); await inside(); },
            '3.1': () => t.key('w'), '3.2': () => t.key('ArrowDown'), '3.3': async () => { await t.key('ArrowDown'); await until('ArrowRight'); },
            '3.4': async () => { const b = await p.locator('.tt canvas').boundingBox(); await p.mouse.move(b.x + 50, b.y + 10); await p.mouse.move(b.x + 80, b.y + 12); }, '3.5': () => t.key('ArrowDown'),
            '4.1': () => t.key('f'), '4.2': inside, '4.3': () => until('ArrowRight'),
            '5.1': () => t.key('r'), '5.2': inside, '5.3': () => until('ArrowRight'), '6.1': () => t.key('g'), '6.2': inside,
            '7.0': () => click(`(() => { const { H, stage } = window.__lab, b = stage.vis.get(H.g.pos[1] >> 1); return stage.toScreen(b.x, b.y); })()`), '7.1': () => t.key('f'), '7.2': () => t.key('Enter'), '7.3': () => t.key('z'),
            '8.0': () => t.key('Shift+R', 'r', 'Shift+F', 'Shift+R'),
        };
        await p.click('[data-lesson="0"]'); await t.idle();
        for (let n = 0; n < 60; n++) {
            const s = await state();
            if (s.i === undefined) break;
            const id = `${s.i}.${s.k}`;
            if (s.wait && !s.met && DO[id]) { await DO[id](); must((await state()).met, `lesson step ${id} does not complete`); }
            await p.click('#coach [data-go]'); await p.waitForTimeout(60); await t.idle(); await t.check(id);
        }
        must((await p.evaluate(() => localStorage.getItem('abclab.done'))).split(',').length === 9, 'not all lessons finished');
    },
    async 'large designs stay responsive'() {
        for (const c of ['epfl/bar', 'epfl/max']) {
            const t = await lab(c, hash(c));
            const t0 = Date.now();
            await t.key('b', 'r', 'ArrowDown', 'ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowUp', 'ArrowRight', 'ArrowUp');
            must(Date.now() - t0 < 25000, `${c} took ${Date.now() - t0} ms`);
            await t.page.close();
        }
    },
};

const pick = process.argv.slice(2);
const names = Object.keys(SCENARIOS).filter(n => !pick.length || pick.some(q => n.includes(q)));
let failed = 0;
// three pages at a time
const queue = names.slice();
await Promise.all([0, 1, 2].map(async () => {
    while (queue.length) {
        const n = queue.shift(), t0 = Date.now();
        try { await SCENARIOS[n](); console.log(`ok    ${n} (${((Date.now() - t0) / 1000).toFixed(1)} s)`); } catch (e) { failed++; console.log(`FAIL  ${n}\n      ${e.message.split('\n').slice(0, 6).join('\n      ')}`); }
    }
}));
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
