// ABC Lab controller.
//
// History is a sequence of passes; each pass is a sequence of steps (one per
// committed change for in-place passes, one "transform" for passes that
// rebuild the AIG). Every point of the history has a global position; the
// scene always shows the AIG at the current position and moves there step
// by step, animated during playback, instantly when scrubbing far.

import { Scene } from './scene.js';
import { Renderer } from './render.js';
import { Timeline, PASS_COLORS } from './timeline.js';
import { GraphState, invertRemap } from './graphstate.js';
import { sfx } from './audio.js';
import { PASS_INFO, passHTML, buildView, esc } from './inspect.js';
import { GraphView, decGraphWindow } from './graph.js';
import { GENERATORS, generate } from '../engine/generators.js';
import { PRESETS } from '../engine/script.js';

const $ = (s) => document.querySelector(s);

// ---- worker -------------------------------------------------------------------

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let rpcId = 0;
const pending = new Map();
worker.onmessage = (e) => {
    const m = e.data, p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.ok) p.resolve(m.result); else p.reject(new Error(m.error));
};
const call = (type, args = {}) => new Promise((resolve, reject) => {
    const id = ++rpcId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, type, ...args });
});

// ---- state --------------------------------------------------------------------

const scene = new Scene();
const renderer = new Renderer($('#view'), scene);
const S = {
    circuit: null,
    hist: [],            // { rec, snap, n, gains }
    pos: 0,              // global position in the history
    playing: false,
    speed: 2,            // index into SPEEDS
    queue: [],           // commands waiting to run
    busy: false,         // a command is running in the worker
    target: null,        // selected node id (local mode)
    follow: true,
    inspector: false,
    resubK: 8,
    streak: 0,
    preview: null,       // step being previewed { pass, k }
    loadedAnds: 0,
};
const SPEEDS = [
    { label: '¼×', rate: 1.2 }, { label: '½×', rate: 3 }, { label: '1×', rate: 7 }, { label: '2×', rate: 16 },
    { label: '4×', rate: 40 }, { label: '8×', rate: 110 }, { label: '∞', rate: Infinity },
];

const timeline = new Timeline($('#timeline'), {
    onSeek: (pass, k, dragging) => { pause(); seekTo(startOf(pass) + k, { animate: !dragging }); },
    onHover: (h, e) => {
        const tip = $('#tl-tip');
        if (!h || !e) { tip.hidden = true; return; }
        const H = S.hist[h.pass];
        const c = H.rec.inPlace && H.rec.commits[Math.min(h.k, H.rec.commits.length) - 1];
        tip.hidden = false;
        tip.style.left = `${Math.min(e.clientX, window.innerWidth - 240)}px`;
        tip.textContent = `${H.rec.cmd} · ${H.rec.after.ands} ANDs` + (c ? ` · step ${h.k}/${H.n}: n${c.node} ${c.kind || ''} −${c.gain}` : '');
    },
});

// ---- positions ------------------------------------------------------------------

const startOf = (i) => { let s = 0; for (let j = 0; j < i; j++) s += S.hist[j].n; return s; };
const endOf = (i) => startOf(i) + S.hist[i].n;
const total = () => S.hist.reduce((s, h) => s + h.n, 0);

// pass containing the step that moves pos -> pos + 1
function stepAt(pos) {
    let s = 0;
    for (let i = 0; i < S.hist.length; i++) {
        if (pos < s + S.hist[i].n) return { i, k: pos - s };
        s += S.hist[i].n;
    }
    return null;
}
// (pass, k) to show for a position: the first pass that ends at or after it
function where(pos) {
    let s = 0;
    for (let i = 0; i < S.hist.length; i++) {
        const e = s + S.hist[i].n;
        if (pos <= e) return { pass: i, k: pos - s };
        s = e;
    }
    const i = S.hist.length - 1;
    return { pass: i, k: S.hist[i] ? S.hist[i].n : 0 };
}

// ---- moving the scene one step ----------------------------------------------------

function stepForward(animate) {
    const st = stepAt(S.pos);
    if (!st) return null;
    const H = S.hist[st.i], rec = H.rec;
    const hooks = scene.hooks('new', !animate);
    let commit = null;
    if (rec.inPlace) {
        if (rec.commits.length) {
            commit = rec.commits[st.k];
            scene.g.apply(commit.ops, hooks);
            // local mode: keep aiming at what replaced the node
            if (rec.only && scene.g.nodes.has(commit.newLit >> 1) && scene.g.nodes.get(commit.newLit >> 1).t === 'and') S.target = commit.newLit >> 1;
        }
        if (st.k + 1 === H.n) renumber(rec.remap);
    } else {
        transform(H, S.hist[st.i - 1].snap, rec.remap, false, animate);
        if (animate) renderer.autoFit();
    }
    S.pos++;
    return { st, commit };
}

function stepBack(animate) {
    if (S.pos <= 0) return null;
    const st = stepAt(S.pos - 1);
    const H = S.hist[st.i], rec = H.rec;
    const hooks = scene.hooks('patched', !animate);
    if (rec.inPlace) {
        if (st.k + 1 === H.n) renumber(invertRemap(rec.remap));
        if (rec.commits.length) scene.g.revert(rec.commits[st.k].ops, hooks);
    } else {
        transform(H, S.hist[st.i - 1].snap, rec.remap, true, animate);
    }
    S.pos--;
    return st;
}

// end of an in-place pass: node ids are renumbered; carry drawing state along
function renumber(remap) {
    const old = scene.vis;
    scene.g.renumber(remap);
    const vis = new Map();
    for (const [id, v] of old) {
        const nid = id < remap.length ? remap[id] : -1;
        if (nid >= 0) vis.set(nid, v);
    }
    scene.vis = vis;
    if (S.target !== null) S.target = S.target < remap.length && remap[S.target] >= 0 ? remap[S.target] : null;
    scene.changed();
}

// passes that rebuild the AIG (balance, fraig): swap the graph, carrying the
// drawing state of every node to what it became (merged nodes collapse)
function transform(H, prevSnap, remap, backwards, animate) {
    if (!backwards) {
        const firstOld = new Map();
        remap.forEach((nid, old) => { if (nid >= 0 && !firstOld.has(nid)) firstOld.set(nid, old); });
        scene.setGraph(GraphState.fromSnap(H.snap), (id) => firstOld.has(id) ? firstOld.get(id) : null, { stagger: animate });
        if (S.target !== null) S.target = remap[S.target] >= 0 ? remap[S.target] : null;
    } else {
        scene.setGraph(GraphState.fromSnap(prevSnap), (id) => remap[id] >= 0 ? remap[id] : null, { stagger: animate });
        S.target = null;
    }
    if (!animate) { scene.ghosts = []; for (const v of scene.vis.values()) { v.x = v.tx; v.y = v.ty; v.a = v.ta; v.s = v.ts; } }
}

// jump anywhere: unit steps without effects, then let things ease into place
function seekTo(pos, { animate = true } = {}) {
    pos = Math.max(0, Math.min(total(), pos));
    if (pos === S.pos) { refreshUI(); return; }
    clearPreview();
    const far = Math.abs(pos - S.pos) > 1;
    while (S.pos < pos) stepForward(!far && animate);
    while (S.pos > pos) stepBack(!far && animate);
    scene.layout({ keepDx: true });
    if (far) settle();
    refreshUI();
}

function settle() {
    for (const v of scene.vis.values()) { v.flash = null; }
    scene.ghosts = []; scene.particles = []; scene.floaters = []; scene.pulses = [];
}

// ---- playback -------------------------------------------------------------------------

let playTimer = 0, playPhase = 'idle', lastTick = 0;

function play() {
    if (S.pos >= total()) { if (!S.queue.length) return; }
    S.playing = true;
    playPhase = 'next';
    lastTick = 0;
    refreshTransport();
}
function pause() {
    S.playing = false;
    clearPreview();
    refreshTransport();
}
function clearPreview() {
    if (S.preview) { renderer.hl = new Map(); S.preview = null; }
}

function tickPlayback(t) {
    if (!S.playing) return;
    const rate = SPEEDS[S.speed].rate;
    const interval = rate === Infinity ? 0 : 1000 / rate;
    if (t - lastTick < (playPhase === 'commit' ? interval * 0.45 : interval * 0.55)) return;
    lastTick = t;
    if (S.pos >= total()) {
        // reached the end: run whatever is queued, otherwise stop
        if (S.queue.length && !S.busy) runNext();
        else if (!S.busy) pause();
        return;
    }
    if (rate === Infinity) {
        // fast-forward to the end of the current pass
        const st = stepAt(S.pos);
        seekTo(endOf(st.i), { animate: false });
        afterPass(st.i);
        return;
    }
    const st = stepAt(S.pos);
    const H = S.hist[st.i];
    const c = H.rec.inPlace && H.rec.commits.length ? H.rec.commits[st.k] : null;
    if (playPhase === 'next' && c && rate <= 20) {
        // preview: what is about to change
        const hl = new Map();
        for (const id of c.leaves) hl.set(id, 'leaf');
        for (const id of c.deleted) if (scene.g.nodes.has(id)) hl.set(id, 'doomed');
        hl.set(c.node, 'root');
        renderer.hl = hl;
        S.preview = st;
        const v = scene.vis.get(c.node);
        if (v && S.follow) renderer.follow(v.tx, v.ty);
        playPhase = 'commit';
        refreshUI(false);
        return;
    }
    clearPreview();
    const r = stepForward(true);
    playPhase = 'next';
    if (r && r.commit) {
        S.streak++;
        const root = r.commit.newLit >> 1;
        const at = scene.g.nodes.has(root) ? root : r.commit.node;
        if (rate <= 45 || S.streak % 4 === 0) scene.float(at, r.commit.gain > 0 ? `−${r.commit.gain}` : '±0', r.commit.gain > 0 ? '#4ee59a' : '#8fa1b5');
        if (r.commit.gain > 0) sfx.commit(r.commit.gain, S.streak); else sfx.zero();
        const v = scene.vis.get(at);
        if (v && S.follow && rate <= 20) renderer.follow(v.tx, v.ty);
    }
    if (r && S.pos === endOf(r.st.i)) afterPass(r.st.i);
    refreshUI(false);
}

function afterPass(i) {
    const rec = S.hist[i].rec;
    const d = rec.before ? rec.after.ands - rec.before.ands : 0;
    sfx.passDone(d);
    S.streak = 0;
    // tidy the drawing once a pass is complete
    scene.layout({ full: true, keepDx: true });
    renderer.autoFit();
    if (S.queue.length && S.pos === total()) runNext();
}

// ---- running commands -------------------------------------------------------------------

const KEYMAP = {
    b: { text: () => 'b', name: 'balance', global: true },
    w: { text: (z) => z ? 'rwz' : 'rw', name: 'rewrite' },
    f: { text: (z) => z ? 'rfz' : 'rf', name: 'refactor' },
    r: { text: (z) => `${z ? 'rsz' : 'rs'} -K ${S.resubK} -N 2`, name: 'resub' },
    g: { text: () => 'fraig', name: 'fraig', global: true },
};

function enqueue(texts, { local = true } = {}) {
    sfx.unlock();
    for (const t of texts) S.queue.push({ text: t, only: local && S.target !== null && !/^(b|balance|fraig|strash)\b/.test(t) ? [S.target] : null });
    timeline.set(timelinePasses(), where(S.pos), S.queue.map(q => q.text));
    // while playing, the queue runs when playback reaches the end
    if (!S.busy && !S.playing) {
        // finish (instantly) whatever pass the playhead is inside, then go
        const st = S.pos < total() ? stepAt(S.pos) : null;
        if (st && S.pos !== startOf(st.i)) seekTo(endOf(st.i), { animate: false });
        runNext();
    }
}

async function runNext() {
    if (S.busy || !S.queue.length) return;
    const q = S.queue.shift();
    // base: the pass whose end the playhead sits on
    let base = S.hist.length - 1;
    for (let i = 0; i < S.hist.length; i++) if (endOf(i) === S.pos) { base = i; break; }
    if (S.pos < total() && endOf(base) !== S.pos) {
        // inside a pass: complete it first
        const st = stepAt(S.pos);
        seekTo(endOf(st.i), { animate: false });
        base = st.i;
    }
    // ids for local mode must be the ids at the end of `base`
    if (q.only && S.target === null) q.only = null;
    if (q.only) q.only = [S.target];
    S.busy = true;
    setStatus(`running ${q.text}${q.only ? ` on n${q.only[0]}` : ''}…`, 'busy');
    const dropped = S.hist.length - 1 - base;
    try {
        const r = await call('apply', { text: q.text, base, only: q.only });
        S.hist.length = base + 1;
        probeCache.clear();
        const rec = r.pass;
        const n = rec.inPlace ? Math.max(1, rec.commits.length) : 1;
        S.hist.push({ rec, snap: r.snap, n, gains: rec.commits.map(c => c.gain) });
        const d = rec.after.ands - rec.before.ands, dl = rec.after.levels - rec.before.levels;
        log(`${q.text}${q.only ? ` @n${q.only[0]}` : ''}`, `and ${rec.before.ands} → ${rec.after.ands} (${fmtD(d)})  lev ${rec.before.levels} → ${rec.after.levels} (${fmtD(dl)})  ${rec.commits.length} change${rec.commits.length === 1 ? '' : 's'}  ${rec.ms.toFixed(0)} ms`, d < 0 || dl < 0 ? 'good' : '');
        if (dropped > 0) toast(`Branched: ${dropped} later step${dropped === 1 ? '' : 's'} replaced`);
        if (q.only && !rec.commits.length) {
            const o = rec.visits.outcomes[rec.visits.out[0]] || 'not visited';
            toast(`n${q.only[0]}: ${rec.cmd} found nothing (${o}). Press I to see why.`, 'warn');
            sfx.nothing();
        }
        setStatus('');
        S.busy = false;
        refreshUI();
        play();
    } catch (e) {
        S.busy = false;
        S.queue = [];
        setStatus('');
        toast(e.message, 'bad');
        log(q.text, e.message, 'bad');
        refreshUI();
    }
}

const fmtD = (d) => d > 0 ? `+${d}` : d < 0 ? `−${-d}` : '±0';

// ---- loading ---------------------------------------------------------------------------

async function loadCircuit(name, bytes, label) {
    pause();
    S.queue = [];
    S.target = null;
    setStatus(`reading ${label || name}…`, 'busy');
    try {
        const r = await call('load', { name, data: bytes });
        S.circuit = r;
        S.hist = [{ rec: r.pass, snap: r.snap, n: 0, gains: [] }];
        probeCache.clear();
        S.pos = 0;
        S.loadedAnds = r.pass.after.ands;
        scene.setGraph(GraphState.fromSnap(r.snap));
        scene.vis.forEach(v => { v.x = v.tx; v.y = v.ty; v.a = 0; v.delay = performance.now() + Math.random() * 300; });
        renderer.fit(true);
        renderer.cam.z *= 0.6;
        renderer.fit(false);
        $('#circuit-name').textContent = label || r.name;
        const s = r.pass.after;
        log(`read ${r.name}`, `${r.kind}: ${s.pis} in, ${s.pos} out${s.latches ? `, ${s.latches} latches` : ''} · strash → ${s.ands} ANDs, ${s.levels} levels`, '');
        setStatus('');
        closeMenu();
        refreshUI();
        try { localStorage.setItem('abclab.last', JSON.stringify({ name, label })); } catch { /* ignore */ }
    } catch (e) {
        setStatus('');
        toast(e.message, 'bad');
    }
}

const EXAMPLES = [
    { group: 'Warm-up', items: [
        ['aoi3.blif', 'aoi3', 'f = ab + ad + cd', 5], ['maj.blif', 'maj', '3-input majority', 5], ['refactor_win.blif', 'refactor_win', 'a cone refactor loves', 7],
        ['resub_win.blif', 'resub_win', 'resub finds a divisor', 4], ['fraig_eq.blif', 'fraig_eq', 'duplicate logic', 4], ['seq.blif', 'seq', 'with latches', 2],
    ].map(([f, t, d, n]) => ({ title: t, desc: d, ands: n, url: `explorer/examples/${f}` })) },
    { group: 'Real designs · EPFL', items: [
        ['ctrl', 'ALU control', 174], ['int2float', 'int → float', 260], ['router', 'XY router', 257], ['dec', 'decoder', 304], ['cavlc', 'CAVLC coder', 693],
        ['priority', 'priority encoder', 978], ['adder', '128-bit adder', 1020], ['i2c', 'I²C controller', 1342], ['max', 'max of 4 × 128b', 2865], ['bar', 'barrel shifter', 3336],
    ].map(([f, d, n]) => ({ title: f, desc: d, ands: n, url: `explorer/examples/epfl/${f}.aig` })) },
];

function buildMenu() {
    const box = $('#menu-cards');
    box.innerHTML = '';
    for (const g of EXAMPLES) {
        const h = document.createElement('h3'); h.textContent = g.group; box.appendChild(h);
        const grid = document.createElement('div'); grid.className = 'cards';
        for (const it of g.items) {
            const b = document.createElement('button');
            b.className = 'card';
            b.innerHTML = `<span class="card-title">${esc(it.title)}</span><span class="card-desc">${esc(it.desc)}</span><span class="card-meta">${it.ands} ANDs</span>`;
            b.addEventListener('click', async () => {
                sfx.unlock(); sfx.key();
                const r = await fetch(it.url, { cache: 'no-cache' });
                if (!r.ok) { toast(`could not fetch ${it.url}`, 'bad'); return; }
                loadCircuit(it.url.split('/').pop(), new Uint8Array(await r.arrayBuffer()), it.title);
            });
            grid.appendChild(b);
        }
        box.appendChild(grid);
    }
    const h = document.createElement('h3'); h.textContent = 'Generate'; box.appendChild(h);
    const grid = document.createElement('div'); grid.className = 'cards';
    for (const [k, gdef] of Object.entries(GENERATORS)) {
        const [pk, pv] = Object.entries(gdef.params)[0];
        const card = document.createElement('div');
        card.className = 'card gen';
        card.innerHTML = `<span class="card-title">${esc(gdef.label)}</span><label class="card-desc">${pk} <input type="range" min="2" max="${pk === 'sel' ? 6 : 24}" value="${pv}"><output>${pv}</output></label><button class="go">build</button>`;
        const inp = card.querySelector('input'), out = card.querySelector('output');
        inp.addEventListener('input', () => { out.textContent = inp.value; });
        card.querySelector('.go').addEventListener('click', () => {
            sfx.unlock(); sfx.key();
            const g = generate(k, { [pk]: Number(inp.value) });
            loadCircuit(g.name, new TextEncoder().encode(g.text), `${k}-${inp.value}`);
        });
        grid.appendChild(card);
    }
    box.appendChild(grid);
}

function openMenu() { $('#menu').hidden = false; pause(); }
function closeMenu() { if (S.circuit) $('#menu').hidden = true; }

// ---- UI refresh --------------------------------------------------------------------------

function timelinePasses() {
    return S.hist.map((H, i) => ({
        cmd: i === 0 ? 'load' : H.rec.cmd + (H.rec.only ? ` @${H.rec.only[0]}` : ''),
        pass: H.rec.pass, n: H.n, gains: H.gains,
        delta: H.rec.before ? H.rec.after.ands - H.rec.before.ands : 0,
    }));
}

let hudAnds = 0, hudLev = 0, statVersion = -1;
function refreshUI(full = true) {
    if (full) timeline.set(timelinePasses(), where(S.pos), S.queue.map(q => q.text));
    else timeline.setPos(where(S.pos));
    refreshTransport();
    renderSpark();
    refreshTarget();
    if (S.inspector) refreshInspector();
}

function refreshStats() {
    if (statVersion === scene.version) return;
    statVersion = scene.version;
    let ands = 0;
    for (const n of scene.g.nodes.values()) if (n.t === 'and') ands++;
    const lev = scene.maxLevel;
    const a = $('#stat-ands b'), l = $('#stat-lev b');
    if (ands !== hudAnds) { bump('#stat-ands', ands < hudAnds ? 'down' : 'up'); hudAnds = ands; a.textContent = ands; }
    if (lev !== hudLev) { bump('#stat-lev', lev < hudLev ? 'down' : 'up'); hudLev = lev; l.textContent = lev; }
    const pct = S.loadedAnds ? (100 * (S.loadedAnds - ands) / S.loadedAnds) : 0;
    $('#stat-saved b').textContent = `${pct >= 0 ? '' : '+'}${Math.abs(pct).toFixed(1)}%`;
    $('#stat-saved').classList.toggle('good', pct > 0);
}
function bump(sel, dir) {
    const el = $(sel);
    el.classList.remove('down', 'up');
    void el.offsetWidth;
    el.classList.add(dir);
}

function refreshTransport() {
    $('#btn-play').innerHTML = S.playing
        ? '<svg viewBox="0 0 16 16"><rect x="3" y="2" width="3.5" height="12" rx="1"/><rect x="9.5" y="2" width="3.5" height="12" rx="1"/></svg>'
        : '<svg viewBox="0 0 16 16"><path d="M4 2v12l10-6z"/></svg>';
    $('#btn-play').classList.toggle('on', S.playing);
    $('#speed').textContent = SPEEDS[S.speed].label;
    const w = S.hist.length ? where(S.pos) : null;
    $('#pos').textContent = w ? `${w.pass === 0 ? 'load' : S.hist[w.pass].rec.cmd} ${w.k}/${S.hist[w.pass].n}` : '';
    document.querySelectorAll('[data-toggle]').forEach(b => {
        const k = b.dataset.toggle;
        const on = k === 'follow' ? S.follow : k === 'critical' ? renderer.showCritical : k === 'sound' ? !sfx.muted : k === 'inspector' ? S.inspector : false;
        b.classList.toggle('on', on);
    });
    $('#key-r .sub').textContent = `resub K${S.resubK}`;
}

function refreshTarget() {
    const chip = $('#target');
    if (S.target === null || !scene.g.nodes.has(S.target)) { S.target = null; chip.hidden = true; renderer.selected = null; document.body.classList.remove('local'); return; }
    chip.hidden = false;
    renderer.selected = S.target;
    document.body.classList.add('local');
    const n = scene.g.nodes.get(S.target);
    chip.innerHTML = `<b>TARGET n${S.target}</b> <span>level ${scene.level.get(S.target)} · W F R act on this node only · Esc to release</span>`;
    void n;
}

function renderSpark() {
    const cv = $('#spark');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W) return;
    cv.width = W * dpr; cv.height = H * dpr;
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const vals = S.hist.map(h => h.rec.after.ands);
    if (vals.length < 2) return;
    const mn = Math.min(...vals), mx = Math.max(...vals);
    const x = (i) => 2 + (W - 4) * i / (vals.length - 1);
    const y = (v) => mx === mn ? H / 2 : 3 + (H - 6) * (1 - (v - mn) / (mx - mn));
    ctx.strokeStyle = '#43c6ff'; ctx.lineWidth = 1.5;
    ctx.beginPath(); vals.forEach((v, i) => i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))); ctx.stroke();
    const cur = where(S.pos).pass;
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x(cur), y(vals[cur]), 2.6, 0, Math.PI * 2); ctx.fill();
}

// ---- inspector -------------------------------------------------------------------------

let inspectToken = 0;
const svgView = new GraphView($('#insp-graph'), {});
async function refreshInspector() {
    const body = $('#insp-body');
    if (!S.hist.length) { body.innerHTML = ''; return; }
    const tok = ++inspectToken;
    // the commit to explain: the one being previewed, else the last applied
    let st = S.preview;
    if (!st && S.pos > 0) st = stepAt(S.pos - 1);
    if (!st) { body.innerHTML = passHTML(S.hist[0].rec); hookExport(body, 0); $('#insp-graph').hidden = true; return; }
    const H = S.hist[st.i], rec = H.rec;
    if (!rec.inPlace || !rec.commits.length) {
        body.innerHTML = passHTML(rec);
        hookExport(body, st.i);
        $('#insp-graph').hidden = true;
        return;
    }
    const c = rec.commits[st.k];
    const head = `<div class="insp-head"><span class="pill" style="--c:${PASS_COLORS[rec.pass]}">${esc(rec.cmd)}</span> step ${st.k + 1} of ${rec.commits.length}</div>`;
    if (S.playing) {
        // no replays while playing: just what happened
        body.innerHTML = head + `<h2>n${c.node}: ${esc(c.kind || '')}</h2><div class="verdict good">gain ${c.gain} · +${c.created.length} new · −${c.deleted.length} freed</div><p class="muted">Pause (space) for the full decision.</p>`;
        $('#insp-graph').hidden = true;
        return;
    }
    body.innerHTML = head + `<p class="muted">replaying ${esc(rec.cmd)} up to n${c.node}…</p>`;
    const key = `${st.i}:${c.visit}`;
    let D = probeCache.get(key);
    if (!D) {
        try { D = await call('probe', { pass: st.i, visit: c.visit }); probeCache.set(key, D); } catch (e) { body.textContent = e.message; return; }
    }
    if (tok !== inspectToken) return;
    const view = buildView(rec, D);
    const info = PASS_INFO[rec.pass];
    let h = head + `<h2>${esc(view.title)}</h2>`;
    if (S.cand >= 0 && view.candidates[S.cand]) {
        h += `<p><a href="#" data-cand="-1">← all steps</a></p><p class="lede"><b>${esc(view.candidates[S.cand].label)}</b></p>` + view.candHTML(S.cand, S.sub);
    } else {
        h += view.overview();
    }
    h += `<p class="src">${esc(info.title)}</p>`;
    body.innerHTML = h;
    body.querySelectorAll('[data-cand]').forEach(el => el.addEventListener('click', (e) => {
        e.preventDefault();
        S.cand = Number(el.dataset.cand);
        S.sub = S.cand >= 0 && view.defaultSub ? view.defaultSub(S.cand) : 0;
        showCandidate(st, view);
    }));
    body.querySelectorAll('[data-sub]').forEach(el => el.addEventListener('click', () => { S.sub = Number(el.dataset.sub); showCandidate(st, view); }));
    // side graph: the replacement under consideration
    const panes = view.panes(S.cand >= 0 ? S.cand : -1, S.sub);
    const b = panes.b && panes.b.win && panes.b.win.dec ? panes.b : null;
    $('#insp-graph').hidden = !b;
    if (b) { svgView.draw(b.win, b.label ? { label: (n) => b.label(n) || (n.t === 'and' ? String(n.id) : n.name) } : {}); svgView.highlight(b.hi || new Map()); }
    $('#insp-graph-title').textContent = b ? `${b.title}${b.note ? ' · ' + b.note : ''}` : '';
}
const probeCache = new Map();
S.cand = -1; S.sub = 0;

// looking at a candidate: put the playhead just before that commit and paint
// its cut / MFFC / divisors onto the circuit
function showCandidate(st, view) {
    pause();
    const before = startOf(st.i) + st.k;
    if (S.pos !== before) seekTo(before);
    S.preview = st;
    const panes = view.panes(S.cand, S.sub);
    const hl = new Map();
    const MAP = { root: 'root', leaf: 'leaf', mffc: 'doomed', cone: 'fanin', divisor: 'divisor', new: 'new', reuse: 'reuse', focus: 'focus', bad: 'doomed' };
    if (panes.a && panes.a.hi) for (const [id, cls] of panes.a.hi) {
        const list = Array.isArray(cls) ? cls : [cls];
        const pick = list.includes('root') ? 'root' : list[0];
        hl.set(id, MAP[pick] || 'focus');
    }
    renderer.hl = hl;
    refreshUI(false);
}

function hookExport(body, i) {
    // committed-change rows jump to that change
    body.querySelectorAll('tr[data-visit]').forEach(tr => tr.addEventListener('click', () => {
        const rec = S.hist[i].rec;
        const k = rec.commits.findIndex(c => c.visit === Number(tr.dataset.visit));
        if (k >= 0 && rec.inPlace) { pause(); seekTo(startOf(i) + k + 1); }
    }));
    body.querySelectorAll('button[data-export]').forEach(b => b.addEventListener('click', async () => {
        const r = await call('export', { pass: i, format: b.dataset.export });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([r.data], { type: r.mime }));
        a.download = r.name; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }));
}

function toggleInspector(on = !S.inspector) {
    S.inspector = on;
    document.body.classList.toggle('insp-open', on);
    S.cand = -1;
    setTimeout(() => { renderer.resize(); timeline.layoutCache = null; timeline.draw(); }, 230);
    if (on) refreshInspector();
    refreshTransport();
}

// ---- console / log / toasts ---------------------------------------------------------------

function log(cmd, msg, cls) {
    const el = document.createElement('div');
    el.className = `line ${cls || ''}`;
    el.innerHTML = `<span class="prompt">abc&gt;</span> <span class="cmd">${esc(cmd)}</span> <span class="msg">${esc(msg)}</span>`;
    const box = $('#log');
    box.appendChild(el);
    while (box.children.length > 60) box.firstChild.remove();
    box.scrollTop = box.scrollHeight;
}

let toastTimer = 0;
function toast(msg, cls = '') {
    const t = $('#toast');
    t.textContent = msg;
    t.className = `show ${cls}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = ''; }, 3200);
}
function setStatus(msg, cls = '') {
    const s = $('#status');
    s.textContent = msg;
    s.className = cls;
}

function runConsole(text) {
    text = text.trim();
    if (!text) return;
    const [w, ...rest] = text.split(/\s+/);
    if (w === 'help' || w === '?') { toggleHelp(true); return; }
    if (w === 'load' || w === 'open') { openMenu(); return; }
    if (w === 'clear') { $('#log').innerHTML = ''; return; }
    const script = PRESETS[text] || text;
    const cmds = script.split(/[;\n]/).map(s => s.trim()).filter(Boolean);
    void rest;
    enqueue(cmds, { local: false });
}

function toggleHelp(on = $('#help').hidden) { $('#help').hidden = !on; }

// ---- input ----------------------------------------------------------------------------------

const canvas = $('#view');
let drag = null, lastMove = null;
// two-finger pinch zoom on touch screens
const touches = new Map();
let pinch = null;
canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') {
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (touches.size === 2) {
            const [a, b] = [...touches.values()];
            pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) };
            drag = null;
            return;
        }
    }
    sfx.unlock();
    drag = { x: e.clientX, y: e.clientY, moved: false, t: performance.now() };
    renderer.dragging = true;
    renderer.cam.vx = renderer.cam.vy = 0;
    canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
    const r = canvas.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && touches.size === 2) {
        const [a, b] = [...touches.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        renderer.zoomAt((a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top, d / pinch.d);
        const c = renderer.cam; c.x = c.tx; c.y = c.ty; c.z = c.tz;
        pinch.d = d;
        return;
    }
    if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
        if (drag.moved) {
            renderer.userTouched = performance.now();
            const c = renderer.cam;
            c.tx -= dx / c.z; c.ty -= dy / c.z; c.x = c.tx; c.y = c.ty;
            const t = performance.now(), dt = Math.max(1, t - drag.t);
            c.vx = dx / dt * 1000; c.vy = dy / dt * 1000;
            drag.x = e.clientX; drag.y = e.clientY; drag.t = t;
            canvas.classList.add('grabbing');
        }
        return;
    }
    lastMove = { sx, sy, cx: e.clientX, cy: e.clientY };
    const id = renderer.pick(sx, sy);
    if (id !== renderer.hover) {
        renderer.hover = id;
        updateCone();
    }
    showTip(id, e.clientX, e.clientY);
});
const endTouch = (e) => { touches.delete(e.pointerId); if (touches.size < 2) pinch = null; };
canvas.addEventListener('pointercancel', (e) => { endTouch(e); drag = null; renderer.dragging = false; });
canvas.addEventListener('pointerup', (e) => {
    const wasPinch = !!pinch;
    endTouch(e);
    if (wasPinch) { drag = null; renderer.dragging = false; return; }
    canvas.classList.remove('grabbing');
    renderer.dragging = false;
    if (drag && !drag.moved) {
        const r = canvas.getBoundingClientRect();
        const id = renderer.pick(e.clientX - r.left, e.clientY - r.top);
        const n = id !== null ? scene.g.nodes.get(id) : null;
        if (n && n.t === 'and') { S.target = S.target === id ? null : id; sfx.key(); }
        else S.target = null;
        renderer.cam.vx = renderer.cam.vy = 0;
        updateCone();
        refreshTarget();
    }
    if (drag && performance.now() - drag.t > 60) { renderer.cam.vx = 0; renderer.cam.vy = 0; }
    drag = null;
});
canvas.addEventListener('pointerleave', () => { renderer.hover = null; updateCone(); $('#tip').hidden = true; });
canvas.addEventListener('dblclick', (e) => {
    const r = canvas.getBoundingClientRect();
    const id = renderer.pick(e.clientX - r.left, e.clientY - r.top);
    if (id !== null) { const v = scene.vis.get(id); renderer.focusOn(v.tx, v.ty, Math.max(renderer.cam.tz, 1.8)); }
    else renderer.fit();
});
canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    renderer.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)));
}, { passive: false });

function updateCone() {
    const id = renderer.hover ?? S.target;
    renderer.cone = id !== null && id !== undefined && scene.g.nodes.has(id) ? scene.cones(id) : null;
}

function showTip(id, cx, cy) {
    const tip = $('#tip');
    if (id === null || id === undefined) { tip.hidden = true; return; }
    const n = scene.g.nodes.get(id);
    if (!n) { tip.hidden = true; return; }
    const fo = (scene.fanouts().get(id) || []).length;
    const nm = (l) => { const m = scene.g.nodes.get(l >> 1); return (l & 1 ? '¬' : '') + (m && m.t === 'pi' ? m.name : `n${l >> 1}`); };
    tip.innerHTML = n.t === 'pi'
        ? `<b>${esc(n.name)}</b><span>input · ${fo} fanout${fo === 1 ? '' : 's'}</span>`
        : `<b>n${id} = ${esc(nm(n.f0))} · ${esc(nm(n.f1))}</b><span>level ${scene.level.get(id)} · ${fo} fanout${fo === 1 ? '' : 's'} · click to target</span>`;
    tip.hidden = false;
    tip.style.left = `${cx + 14}px`; tip.style.top = `${cy + 14}px`;
}

function pressKey(k, shift) {
    const def = KEYMAP[k];
    if (!def) return;
    const cap = $(`#key-${k}`);
    if (cap) { cap.classList.add('pressed'); setTimeout(() => cap.classList.remove('pressed'), 140); }
    sfx.key();
    enqueue([def.text(shift)]);
}

document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, textarea, select')) {
        if (e.key === 'Escape') e.target.blur();
        return;
    }
    if (!$('#menu').hidden) { if (e.key === 'Escape') closeMenu(); return; }
    const k = e.key.toLowerCase();
    if (e.key === 'Shift') { document.body.classList.add('shift'); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redoPass() : undoPass(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redoPass(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (KEYMAP[k]) { pressKey(k, e.shiftKey); return; }
    switch (e.key) {
        case ' ': e.preventDefault(); S.playing ? pause() : play(); break;
        case 'ArrowRight': e.preventDefault(); pause(); if (e.shiftKey) nextPass(); else seekTo(S.pos + 1); break;
        case 'ArrowLeft': e.preventDefault(); pause(); if (e.shiftKey) prevPass(); else { seekTo(S.pos - 1); sfx.back(); } break;
        case 'Home': pause(); seekTo(0); break;
        case 'End': pause(); seekTo(total()); break;
        case 'Backspace': e.preventDefault(); undoPass(); break;
        case '-': case '_': S.speed = Math.max(0, S.speed - 1); refreshTransport(); break;
        case '=': case '+': S.speed = Math.min(SPEEDS.length - 1, S.speed + 1); refreshTransport(); break;
        case '1': enqueue(PRESETS.resyn.split(';').map(s => s.trim()), { local: false }); break;
        case '2': enqueue(PRESETS.resyn2.split(';').map(s => s.trim()), { local: false }); break;
        case '3': enqueue(PRESETS.resyn2rs.split(';').map(s => s.trim()), { local: false }); break;
        case 'Escape': S.target = null; renderer.hl = new Map(); S.cand = -1; updateCone(); refreshTarget(); toggleHelp(false); break;
        case '0': case '.': renderer.fit(); break;
        default:
            if (k === 'k') { S.resubK = { 6: 8, 8: 10, 10: 12, 12: 6 }[S.resubK]; refreshTransport(); toast(`resub cut size K = ${S.resubK}`); }
            else if (k === 'l') { scene.layout({ full: true }); }
            else if (k === 'p') { renderer.showCritical = !renderer.showCritical; refreshTransport(); toast(renderer.showCritical ? 'critical path on' : 'critical path off'); }
            else if (k === 'c') { S.follow = !S.follow; refreshTransport(); toast(S.follow ? 'camera follows the action' : 'camera free'); }
            else if (k === 'i') toggleInspector();
            else if (k === 'm') { sfx.toggle(); refreshTransport(); toast(sfx.muted ? 'sound off' : 'sound on'); }
            else if (k === 'o') openMenu();
            else if (k === '?' || e.key === '?') toggleHelp();
            else if (k === '/' || k === ':') { e.preventDefault(); $('#cmd').focus(); }
    }
});
document.addEventListener('keyup', (e) => { if (e.key === 'Shift') document.body.classList.remove('shift'); });

function undoPass() {
    pause();
    seekTo(startOf(where(S.pos).pass));
    sfx.back();
}
function redoPass() { pause(); const st = stepAt(S.pos); if (st) seekTo(endOf(st.i)); }
function prevPass() { undoPass(); }
function nextPass() { redoPass(); }

// buttons
document.querySelectorAll('.keycap[data-key]').forEach(b => b.addEventListener('click', (e) => pressKey(b.dataset.key, e.shiftKey)));
document.querySelectorAll('[data-macro]').forEach(b => b.addEventListener('click', () => { sfx.key(); enqueue(PRESETS[b.dataset.macro].split(';').map(s => s.trim()), { local: false }); }));
$('#btn-play').addEventListener('click', () => { sfx.unlock(); S.playing ? pause() : play(); });
$('#btn-prev').addEventListener('click', () => { pause(); seekTo(S.pos - 1); });
$('#btn-next').addEventListener('click', () => { pause(); seekTo(S.pos + 1); });
$('#btn-start').addEventListener('click', () => { pause(); seekTo(0); });
$('#btn-end').addEventListener('click', () => { pause(); seekTo(total()); });
$('#speed-down').addEventListener('click', () => { S.speed = Math.max(0, S.speed - 1); refreshTransport(); });
$('#speed-up').addEventListener('click', () => { S.speed = Math.min(SPEEDS.length - 1, S.speed + 1); refreshTransport(); });
$('#circuit-btn').addEventListener('click', openMenu);
$('#menu-close').addEventListener('click', closeMenu);
$('#help-close').addEventListener('click', () => toggleHelp(false));
document.querySelectorAll('[data-toggle]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.toggle;
    if (k === 'follow') S.follow = !S.follow;
    else if (k === 'critical') renderer.showCritical = !renderer.showCritical;
    else if (k === 'sound') sfx.toggle();
    else if (k === 'inspector') { toggleInspector(); return; }
    else if (k === 'help') { toggleHelp(); return; }
    else if (k === 'fit') { renderer.fit(); return; }
    refreshTransport();
}));
$('#cmd').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { runConsole(e.target.value); e.target.value = ''; }
});
$('#file-input').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (f) loadCircuit(f.name, new Uint8Array(await f.arrayBuffer()));
    e.target.value = '';
});
document.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dragover'); });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dragover'); });
document.addEventListener('drop', async (e) => {
    e.preventDefault();
    document.body.classList.remove('dragover');
    const f = e.dataTransfer.files[0];
    if (f) loadCircuit(f.name, new Uint8Array(await f.arrayBuffer()));
});
window.addEventListener('resize', () => { renderer.resize(); timeline.layoutCache = null; timeline.draw(); renderSpark(); });

// ---- main loop ----------------------------------------------------------------------------------

let lastT = performance.now();
function frame(t) {
    const dt = Math.min(0.05, (t - lastT) / 1000);
    lastT = t;
    tickPlayback(t);
    scene.step(dt);
    renderer.stepCamera(dt);
    renderer.draw(t);
    refreshStats();
    requestAnimationFrame(frame);
}

// handle for automated tests and the curious
window.__lab = { S, scene, renderer, seekTo, total };

buildMenu();
refreshTransport();
requestAnimationFrame(frame);

// start: a circuit from the URL (#c=epfl/ctrl or #c=gen/adder-8), else the menu
(async () => {
    const h = new URLSearchParams(location.hash.slice(1));
    const c = h.get('c');
    if (c) {
        const m = /^gen\/(\w+)-(\d+)$/.exec(c);
        if (m && GENERATORS[m[1]]) {
            const pk = Object.keys(GENERATORS[m[1]].params)[0];
            const g = generate(m[1], { [pk]: Number(m[2]) });
            await loadCircuit(g.name, new TextEncoder().encode(g.text), c.slice(4));
        } else {
            const url = c.startsWith('epfl/') ? `explorer/examples/${c}.aig` : `explorer/examples/${c}`;
            const r = await fetch(url, { cache: 'no-cache' });
            if (r.ok) await loadCircuit(url.split('/').pop(), new Uint8Array(await r.arrayBuffer()), c.replace(/^epfl\//, ''));
        }
        const s = h.get('s');
        if (s && S.circuit) runConsole(s);
    }
    if (!S.circuit) openMenu();
})();
