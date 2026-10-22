// Explorer controller: loads circuits, runs scripts in the worker, and lets
// you move between four levels of detail:
//   script    — one row per pass, sizes over the script
//   pass      — every node one pass visited, before/after of the whole AIG
//   visit     — one node visit: the decision and the AIG around it
//   cand      — one candidate (cut, stage, SAT call) inside that decision

import { GraphView } from './graph.js';
import { PASS_INFO, passHTML, buildView, esc } from './inspect.js';
import { GENERATORS, generate } from '../engine/generators.js';
import { PRESETS } from '../engine/script.js';

const $ = (s) => document.querySelector(s);

// ---- worker RPC -------------------------------------------------------------

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let rpcId = 0;
const pending = new Map();
worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'progress') { onProgress(m.pass); return; }
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.ok) p.resolve(m.result); else p.reject(new Error(m.error));
};
worker.onerror = (e) => setStatus(`Worker error: ${e.message}`, 'error');
function call(type, args = {}, transfer = []) {
    const id = ++rpcId;
    return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, type, ...args }, transfer);
    });
}

// ---- state ------------------------------------------------------------------

const state = {
    circuit: null,       // {name, model, kind, stats}
    passes: [],
    level: 'script',
    pass: -1,
    visit: -1,
    cand: -1,
    sub: 0,
    detail: null,
    view: null,
    commitsOnly: true,
    busy: false,
};
const detailCache = new Map();
const snapCache = new Map();

const paneA = new GraphView($('#pane-a .graph'), { onNodeClick: (n) => onGraphClick(n, paneA) });
const paneB = new GraphView($('#pane-b .graph'), { onNodeClick: (n) => onGraphClick(n, paneB) });

function setStatus(text, cls = '') {
    const s = $('#status');
    s.textContent = text;
    s.className = cls;
}

// ---- circuit catalogue ------------------------------------------------------

const EXAMPLES = [
    ['Walkthrough examples', [
        ['aoi3.blif', 'aoi3 — f = ab + ad + cd'], ['maj.blif', 'maj — 3-input majority'], ['maj4.blif', 'maj4 — 4-input majority SOP'],
        ['chain.blif', 'chain — 5-input AND chain'], ['refactor_win.blif', 'refactor_win'], ['resub_win.blif', 'resub_win'],
        ['fraig_eq.blif', 'fraig_eq — duplicate logic'], ['seq.blif', 'seq — with latches'],
    ].map(([f, l]) => ({ id: `ex:${f}`, label: l, url: `explorer/examples/${f}` }))],
    ['EPFL benchmarks (real designs)', [
        ['ctrl', 174], ['int2float', 260], ['router', 257], ['dec', 304], ['cavlc', 693], ['priority', 978], ['adder', 1020], ['i2c', 1342], ['max', 2865], ['bar', 3336],
    ].map(([f, n]) => ({ id: `epfl:${f}`, label: `${f} (${n} ANDs)`, url: `explorer/examples/epfl/${f}.aig` }))],
    ['Generated', Object.entries(GENERATORS).map(([k, g]) => ({ id: `gen:${k}`, label: g.label, gen: k }))],
];

function fillSelectors() {
    const sel = $('#circuit-select');
    for (const [group, items] of EXAMPLES) {
        const og = document.createElement('optgroup');
        og.label = group;
        for (const it of items) {
            const o = document.createElement('option');
            o.value = it.id; o.textContent = it.label;
            og.appendChild(o);
        }
        sel.appendChild(og);
    }
    const up = document.createElement('option');
    up.value = 'file'; up.textContent = '(opened file)'; up.hidden = true;
    sel.appendChild(up);
    const ps = $('#preset-select');
    ps.innerHTML = '<option value="">presets…</option>' + Object.entries(PRESETS).map(([k, v]) => `<option value="${esc(v)}">${esc(k)}</option>`).join('');
}

function findItem(id) {
    for (const [, items] of EXAMPLES) for (const it of items) if (it.id === id) return it;
    return null;
}

function genParams(kind) {
    const g = GENERATORS[kind];
    const box = $('#gen-params');
    box.innerHTML = '';
    for (const [k, v] of Object.entries(g.params)) {
        const lab = document.createElement('label');
        lab.textContent = k;
        const inp = document.createElement('input');
        inp.type = 'number'; inp.min = 1; inp.max = k === 'sel' ? 8 : 64; inp.value = v; inp.dataset.param = k;
        inp.addEventListener('change', () => loadSelected());
        lab.appendChild(inp);
        box.appendChild(lab);
    }
    box.hidden = false;
}

async function loadSelected() {
    const id = $('#circuit-select').value;
    const it = findItem(id);
    if (!it) return;
    try {
        if (it.gen) {
            if ($('#gen-params').dataset.kind !== it.gen) { genParams(it.gen); $('#gen-params').dataset.kind = it.gen; }
            const params = {};
            $('#gen-params').querySelectorAll('input').forEach(i => { params[i.dataset.param] = Math.max(1, Math.min(Number(i.max), Number(i.value) || 1)); });
            const g = generate(it.gen, params);
            await loadData(g.name, new TextEncoder().encode(g.text));
        } else {
            $('#gen-params').hidden = true; $('#gen-params').dataset.kind = '';
            setStatus(`Fetching ${it.label}…`, 'busy');
            const r = await fetch(it.url, { cache: 'no-cache' });
            if (!r.ok) throw new Error(`could not fetch ${it.url} (${r.status})`);
            await loadData(it.url.split('/').pop(), new Uint8Array(await r.arrayBuffer()));
        }
    } catch (e) {
        setStatus(e.message, 'error');
    }
}

async function loadData(name, bytes) {
    setStatus(`Reading ${name}…`, 'busy');
    const info = await call('load', { name, data: bytes });
    state.circuit = info;
    state.passes = [];
    detailCache.clear();
    snapCache.clear();
    const s = info.stats;
    setStatus(`${info.name}: ${info.kind}, ${s.inputs} inputs, ${s.outputs} outputs${s.latches ? `, ${s.latches} latches` : ''}, ${s.nodes} nodes. Running…`, 'busy');
    await runScript();
}

// ---- running ----------------------------------------------------------------

async function runScript() {
    if (!state.circuit) return;
    const script = $('#script-input').value.trim();
    state.busy = true;
    $('#run-button').disabled = true;
    state.passes = [];
    detailCache.clear();
    snapCache.clear();
    renderPassList();
    const t0 = performance.now();
    try {
        const res = await call('run', { script });
        state.passes = res.passes;
        const last = state.passes[state.passes.length - 1].after;
        const first = state.passes[0].after;
        setStatus(`${state.circuit.name}: ${first.ands} → ${last.ands} ANDs, ${first.levels} → ${last.levels} levels in ${state.passes.length} passes (${((performance.now() - t0) / 1000).toFixed(1)} s).`);
        writeHash();
        const restore = pendingHash;
        pendingHash = null;
        if (restore && restore.pass !== undefined && restore.pass < state.passes.length) {
            await goPass(restore.pass);
            if (restore.visit !== undefined && restore.visit >= 0) {
                await goVisit(restore.visit);
                if (restore.cand !== undefined && restore.cand >= 0) goCand(restore.cand);
            }
        } else {
            goScript();
        }
    } catch (e) {
        setStatus(e.message, 'error');
        renderPassList();
    } finally {
        state.busy = false;
        $('#run-button').disabled = false;
    }
}

function onProgress(p) {
    state.passes[p.index] = p;
    setStatus(`Running… pass ${p.index + 1}: ${p.cmd} → ${p.after.ands} ANDs`, 'busy');
    renderPassList();
}

// ---- left panel: passes and chart -------------------------------------------

function renderPassList() {
    const ol = $('#pass-list');
    ol.innerHTML = '';
    state.passes.forEach((p, i) => {
        if (!p) return;
        const li = document.createElement('li');
        li.className = (i === state.pass && state.level !== 'script' ? 'current ' : '') + (p.implicit ? 'implicit' : '');
        const d = p.before ? p.after.ands - p.before.ands : 0;
        const dl = p.before ? p.after.levels - p.before.levels : 0;
        li.innerHTML = `<span class="idx">${i}</span><span class="cmd" title="${esc(p.cmd)}">${esc(p.implicit ? 'strash' : p.cmd)}</span>`
            + `<span class="num">${p.after.ands}<span class="delta ${d < 0 ? 'good' : ''}"> ${p.before ? (d > 0 ? '+' : '') + d : ''}</span> / ${p.after.levels}<span class="delta ${dl < 0 ? 'good' : ''}"> ${p.before && dl ? (dl > 0 ? '+' : '') + dl : ''}</span></span>`;
        li.title = `${p.cmd}: ${p.after.ands} ANDs, ${p.after.levels} levels, ${p.commits.length} changes, ${p.ms.toFixed(0)} ms`;
        li.addEventListener('click', () => goPass(i));
        ol.appendChild(li);
    });
    renderChart();
}

function renderChart() {
    const box = $('#chart');
    const ps = state.passes.filter(Boolean);
    if (ps.length < 2) { box.innerHTML = ''; return; }
    const W = 230, H = 110, L = 30, R = 28, T = 14, B = 18;
    const ands = ps.map(p => p.after.ands), levs = ps.map(p => p.after.levels);
    const aMin = Math.min(...ands), aMax = Math.max(...ands), lMin = Math.min(...levs), lMax = Math.max(...levs);
    const x = (i) => L + (W - L - R) * (ps.length === 1 ? 0.5 : i / (ps.length - 1));
    const ya = (v) => T + (H - T - B) * (aMax === aMin ? 0.5 : 1 - (v - aMin) / (aMax - aMin));
    const yl = (v) => T + (H - T - B) * (lMax === lMin ? 0.5 : 1 - (v - lMin) / (lMax - lMin));
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="ANDs and levels after each pass">`;
    s += `<text class="chart-axis" x="${L - 4}" y="${T + 3}" text-anchor="end">${aMax}</text><text class="chart-axis" x="${L - 4}" y="${H - B + 3}" text-anchor="end">${aMin}</text>`;
    s += `<text class="chart-axis" x="${W - R + 4}" y="${T + 3}">${lMax}</text><text class="chart-axis" x="${W - R + 4}" y="${H - B + 3}">${lMin}</text>`;
    s += `<polyline class="chart-line ands" points="${ands.map((v, i) => `${x(i)},${ya(v)}`).join(' ')}"/>`;
    s += `<polyline class="chart-line levels" points="${levs.map((v, i) => `${x(i)},${yl(v)}`).join(' ')}"/>`;
    ps.forEach((p, i) => {
        s += `<circle class="chart-dot ${i === state.pass && state.level !== 'script' ? 'current' : ''}" data-pass="${i}" cx="${x(i)}" cy="${ya(p.after.ands)}" r="3.5" fill="#34495e"><title>${esc(p.cmd)}: ${p.after.ands} ANDs, ${p.after.levels} levels</title></circle>`;
    });
    s += `<text class="chart-key" x="${L}" y="${H - 3}" fill="#34495e">— ANDs</text><text class="chart-key" x="${L + 70}" y="${H - 3}" fill="#d35400">- - levels</text></svg>`;
    box.innerHTML = s;
    box.querySelectorAll('.chart-dot').forEach(d => d.addEventListener('click', () => goPass(Number(d.dataset.pass))));
}

// ---- navigation -------------------------------------------------------------

function goScript() {
    state.level = 'script';
    state.visit = -1; state.cand = -1;
    render();
}

async function goPass(i) {
    if (!state.passes[i]) return;
    state.level = 'pass';
    state.pass = i;
    state.visit = -1; state.cand = -1;
    render();
}

async function goVisit(v) {
    const p = state.passes[state.pass];
    if (!p || v < 0 || v >= p.visits.node.length) return;
    state.level = 'visit';
    state.visit = v;
    state.cand = -1;
    await loadDetail();
    render();
}

function goCand(k) {
    if (!state.view || k < 0 || k >= state.view.candidates.length) return;
    state.level = 'cand';
    state.cand = k;
    state.sub = state.view.defaultSub ? state.view.defaultSub(k) : 0;
    render();
}

async function loadDetail() {
    const key = `${state.pass}:${state.visit}`;
    let D = detailCache.get(key);
    if (!D) {
        setStatus(`Replaying ${state.passes[state.pass].cmd} up to visit ${state.visit + 1}…`, 'busy');
        try {
            D = await call('probe', { pass: state.pass, visit: state.visit });
            detailCache.set(key, D);
            setStatus('');
        } catch (e) {
            setStatus(e.message, 'error');
            D = null;
        }
    }
    state.detail = D;
    state.view = D ? buildView(state.passes[state.pass], D) : null;
}

function visitFilter(i) {
    const p = state.passes[state.pass];
    return !state.commitsOnly || p.visits.commit[i] >= 0;
}

async function step(dir) {
    if (state.busy) return;
    if (state.level === 'script' || state.level === 'pass') {
        const n = state.passes.length;
        const next = state.level === 'script' ? (dir > 0 ? 0 : n - 1) : state.pass + dir;
        if (next >= 0 && next < n) goPass(next);
        return;
    }
    if (state.level === 'visit') {
        const p = state.passes[state.pass];
        let v = state.visit + dir;
        while (v >= 0 && v < p.visits.node.length && !visitFilter(v)) v += dir;
        if (v >= 0 && v < p.visits.node.length) await goVisit(v);
        return;
    }
    if (state.level === 'cand') {
        const k = state.cand + dir;
        if (k >= 0 && k < state.view.candidates.length) goCand(k);
    }
}

async function zoomIn() {
    if (state.level === 'script') { if (state.passes.length) goPass(Math.max(0, state.pass)); return; }
    if (state.level === 'pass') {
        const p = state.passes[state.pass];
        let v = 0;
        while (v < p.visits.node.length && !visitFilter(v)) v++;
        if (v >= p.visits.node.length) v = 0;
        if (p.visits.node.length) await goVisit(v);
        return;
    }
    if (state.level === 'visit' && state.view && state.view.candidates.length) {
        const best = state.view.candidates.findIndex(c => c.cls === 'best');
        goCand(Math.max(0, best));
    }
}

function zoomOut() {
    if (state.level === 'cand') { state.level = 'visit'; state.cand = -1; render(); }
    else if (state.level === 'visit') goPass(state.pass);
    else if (state.level === 'pass') goScript();
}

async function goLevel(level) {
    if (level === state.level) return;
    const order = ['script', 'pass', 'visit', 'cand'];
    while (order.indexOf(level) < order.indexOf(state.level)) zoomOut();
    let guard = 0;
    while (order.indexOf(level) > order.indexOf(state.level) && guard++ < 3) await zoomIn();
}

// Clicking a node jumps to that node's visit in the current pass. Only panes
// whose node ids are the pass's own ids are navigable (`view.nav`).
async function onGraphClick(n, view) {
    if (state.pass < 0 || !n || n.t !== 'and' || !view.nav) return;
    const p = state.passes[state.pass];
    if (p.pass === 'strash') return;
    const nodes = p.visits.node;
    for (let i = 0; i < nodes.length; i++) {
        if (nodes[i] === n.id) { await goVisit(i); return; }
    }
    setStatus(`n${n.id} was not visited by this pass (it was created during the pass, or is outside it).`);
}

// ---- rendering --------------------------------------------------------------

function render() {
    document.querySelectorAll('.seg button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.level === state.level)));
    renderPassList();
    renderCrumbs();
    renderStepLabel();
    if (!state.passes.length) { renderEmpty(); return; }
    if (state.level === 'script') renderScriptLevel();
    else if (state.level === 'pass') renderPassLevel();
    else renderVisitLevel();
    drawTimeline();
    writeHash();
}

function renderEmpty() {
    $('#inspector-body').innerHTML = `<div class="empty-state"><h2>Load a circuit</h2><p>Pick an example, generate one, or open your own AIGER / BLIF / BENCH file (you can also drop it on the page). The script runs in your browser; then zoom from the whole script down to single node decisions.</p></div>`;
    paneA.clear(''); paneB.clear('');
    $('#panes').classList.add('single');
    setPaneHead('#pane-a', '', '');
    $('#legend').innerHTML = '';
    $('#timeline').hidden = true;
}

function renderCrumbs() {
    const c = $('#crumbs');
    const parts = [];
    const name = state.circuit ? state.circuit.name : 'no circuit';
    parts.push(state.level === 'script' ? `<span class="here">${esc(name)}</span>` : `<a data-go="script">${esc(name)}</a>`);
    if (state.level !== 'script' && state.pass >= 0) {
        const p = state.passes[state.pass];
        const t = `pass ${state.pass}: ${esc(p.implicit ? 'strash' : p.cmd)}`;
        parts.push(state.level === 'pass' ? `<span class="here">${t}</span>` : `<a data-go="pass">${t}</a>`);
    }
    if ((state.level === 'visit' || state.level === 'cand') && state.visit >= 0) {
        const p = state.passes[state.pass];
        const label = p.visits.labels && p.visits.labels[state.visit] ? esc(p.visits.labels[state.visit]) : `n${p.visits.node[state.visit]}`;
        const t = `visit ${state.visit + 1}: ${label}`;
        parts.push(state.level === 'visit' ? `<span class="here">${t}</span>` : `<a data-go="visit">${t}</a>`);
    }
    if (state.level === 'cand' && state.view) parts.push(`<span class="here">${esc(state.view.candidates[state.cand].label)}</span>`);
    c.innerHTML = parts.join('<span class="sep">›</span>');
    c.querySelectorAll('a[data-go]').forEach(a => a.addEventListener('click', () => goLevel(a.dataset.go)));
}

function renderStepLabel() {
    const lab = $('#step-label');
    if (!state.passes.length) { lab.textContent = ''; return; }
    if (state.level === 'script') lab.textContent = `${state.passes.length} passes`;
    else if (state.level === 'pass') lab.textContent = `pass ${state.pass} / ${state.passes.length - 1}`;
    else if (state.level === 'visit') {
        const p = state.passes[state.pass];
        lab.textContent = `visit ${state.visit + 1} / ${p.visits.node.length}`;
    } else lab.textContent = `step ${state.cand + 1} / ${state.view.candidates.length}`;
}

function setPaneHead(sel, title, note) {
    $(`${sel} .pane-title`).textContent = title || '';
    $(`${sel} .pane-note`).textContent = note || '';
}

function legend(keys) {
    const names = { root: 'node being optimised', leaf: 'cut leaf / input', mffc: 'MFFC (freed if replaced)', cone: 'cone', new: 'new node', reuse: 'reused (already existed)', divisor: 'divisor', removed: 'removed by the pass', bad: 'rejected', focus: 'current step' };
    $('#legend').innerHTML = keys.map(k => `<span class="key"><span class="sw ${k}"></span>${names[k]}</span>`).join('') + '<span class="key"><span class="sw edge-neg"></span>inverted edge</span><span class="key hint">scroll to zoom · drag to pan · double-click to fit</span>';
}

async function snapshot(pass, which) {
    const key = `${pass}:${which}`;
    if (!snapCache.has(key)) snapCache.set(key, call('snapshot', { pass, which }));
    return snapCache.get(key);
}

async function renderScriptLevel() {
    const ps = state.passes;
    const first = ps[0].after, last = ps[ps.length - 1].after;
    let h = `<h2>${esc(state.circuit.name)}</h2><p class="lede">${esc(state.circuit.kind)} · ${first.pis} inputs · ${first.pos} outputs${first.latches ? ` · ${first.latches} latches` : ''}</p>`;
    h += `<div class="verdict good">${first.ands} → <b>${last.ands}</b> ANDs (${(100 * (first.ands - last.ands) / Math.max(1, first.ands)).toFixed(1)}% smaller), ${first.levels} → <b>${last.levels}</b> levels</div>`;
    h += '<h3>Passes <span class="hint">(click one, or press ↓)</span></h3><table class="t"><thead><tr><th>#</th><th>command</th><th>ANDs</th><th>levels</th><th>changes</th><th>ms</th></tr></thead><tbody>';
    ps.forEach((p, i) => {
        const d = p.before ? p.after.ands - p.before.ands : null;
        h += `<tr class="click" data-pass="${i}"><td>${i}</td><td>${esc(p.implicit ? 'strash' : p.cmd)}</td><td>${p.after.ands}${d ? ` (${d > 0 ? '+' : ''}${d})` : ''}</td><td>${p.after.levels}</td><td>${p.commits.length}</td><td>${p.ms.toFixed(0)}</td></tr>`;
    });
    h += '</tbody></table>';
    h += '<h3>How to read this</h3><p class="hint">Each pass is a whole-AIG transformation. Zoom into a pass to see every node it visited and what it decided there; zoom into a node to see the candidates (cuts, factored forms, divisors, SAT calls) it weighed, with the AIG before and after.</p>';
    $('#inspector-body').innerHTML = h;
    $('#inspector-body').querySelectorAll('tr[data-pass]').forEach(tr => tr.addEventListener('click', () => goPass(Number(tr.dataset.pass))));
    $('#panes').classList.add('single');
    $('#timeline').hidden = true;
    setPaneHead('#pane-a', 'Final AIG', `after pass ${ps.length - 1}`);
    legend([]);
    const sv = await snapshot(ps.length - 1, 'after');
    if (state.level !== 'script') return;
    paneA.nav = false;
    drawSnapshot(paneA, sv, new Map());
}

function drawSnapshot(view, sv, hi) {
    if (!sv) { view.clear('<p>—</p>'); return; }
    if (sv.graph) {
        view.draw(sv.graph);
        view.highlight(hi);
        return;
    }
    // too large to draw: show the level profile instead
    const max = Math.max(...sv.profile, 1);
    const step = Math.max(1, Math.ceil(sv.profile.length / 60));
    let rows = '';
    for (let l = 1; l < sv.profile.length; l += step) {
        let c = 0;
        for (let k = l; k < Math.min(sv.profile.length, l + step); k++) c += sv.profile[k];
        rows += `<span class="mono hint">${step > 1 ? `${l}–${Math.min(sv.profile.length - 1, l + step - 1)}` : l}</span><div class="bar" style="width:${Math.max(1, 100 * c / (max * step))}%" title="level ${l}${step > 1 ? `–${l + step - 1}` : ''}: ${c} ANDs"></div><span class="mono hint">${c}</span>`;
    }
    view.clear(`<h3>${sv.stats.ands} ANDs, ${sv.stats.levels} levels: too large to draw whole</h3><p>Pick a node (timeline, the table, or ▶) to see the AIG around it. ANDs per level:</p><div class="bars">${rows}</div>`);
}

async function renderPassLevel() {
    const p = state.passes[state.pass];
    $('#inspector-body').innerHTML = passHTML(p);
    $('#inspector-body').querySelectorAll('tr[data-visit]').forEach(tr => tr.addEventListener('click', () => goVisit(Number(tr.dataset.visit))));
    $('#inspector-body').querySelectorAll('button[data-export]').forEach(b => b.addEventListener('click', () => exportPass(b.dataset.export)));
    $('#timeline').hidden = false;
    const single = !p.before;
    $('#panes').classList.toggle('single', single);
    legend(single ? [] : ['removed', 'new']);
    setPaneHead('#pane-a', single ? 'AIG after strash' : 'Before', single ? '' : `${p.before.ands} ANDs`);
    setPaneHead('#pane-b', 'After', `${p.after.ands} ANDs`);
    const pass = state.pass;
    const [before, after] = await Promise.all([single ? null : snapshot(pass, 'before'), snapshot(pass, 'after')]);
    if (state.level !== 'pass' || state.pass !== pass) return;
    const hiA = new Map(), hiB = new Map();
    if (p.diff) {
        for (const id of p.diff.removed) hiA.set(id, 'removed');
        for (const id of p.diff.added) hiB.set(id, 'new');
    }
    paneA.nav = !single;
    paneB.nav = false;
    if (single) drawSnapshot(paneA, after, new Map());
    else { drawSnapshot(paneA, before, hiA); drawSnapshot(paneB, after, hiB); }
}

function renderVisitLevel() {
    const p = state.passes[state.pass];
    const D = state.detail, V = state.view;
    $('#timeline').hidden = false;
    if (!D || !V) {
        $('#inspector-body').innerHTML = '<p>No detail available for this visit.</p>';
        return;
    }
    const k = state.level === 'cand' ? state.cand : -1;
    const info = PASS_INFO[p.pass];
    let h = `<h2>${esc(V.title)}</h2>`;
    if (k < 0) {
        h += V.overview();
        h += `<p class="src">${esc(info.title)} · <a href="#" data-up>back to the pass</a></p>`;
    } else {
        const c = V.candidates[k];
        h += `<p class="lede"><b>${esc(c.label)}</b>${c.sub ? ` — ${esc(c.sub)}` : ''}</p>`;
        h += V.candHTML(k, state.sub);
    }
    const body = $('#inspector-body');
    body.innerHTML = h;
    body.querySelectorAll('[data-cand]').forEach(el => el.addEventListener('click', () => goCand(Number(el.dataset.cand))));
    body.querySelectorAll('[data-sub]').forEach(el => el.addEventListener('click', () => { state.sub = Number(el.dataset.sub); render(); }));
    body.querySelectorAll('[data-up]').forEach(el => el.addEventListener('click', (e) => { e.preventDefault(); goPass(state.pass); }));
    const panes = V.panes(k, state.sub);
    const a = panes.a, b = panes.b;
    $('#panes').classList.toggle('single', !b || !a);
    const inPlace = ['rewrite', 'refactor', 'resub'].includes(p.pass);
    const first = a || b;
    paneA.nav = !!a;
    paneB.nav = inPlace && !!b && !(b.win && b.win.dec);
    drawPane(paneA, '#pane-a', first);
    if (a && b) drawPane(paneB, '#pane-b', b);
    legend(V.legend || []);
}

function drawPane(view, sel, spec) {
    if (!spec || !spec.win) { setPaneHead(sel, spec ? spec.title : '', ''); view.clear('<p>Nothing to show here.</p>'); return; }
    setPaneHead(sel, spec.title, spec.note);
    view.draw(spec.win, spec.label ? { label: (n) => spec.label(n) || (n.t === 'and' ? String(n.id) : (n.name || String(n.id))) } : {});
    const hi = spec.hi || new Map();
    view.highlight(hi);
    // whole-AIG windows (small designs): zoom onto what is highlighted
    if (spec.focus) view.focusOn(spec.focus);
    else if (spec.win.full && hi.size) view.focusOn([...hi.keys()]);
}

// ---- timeline ---------------------------------------------------------------

const COLORS = { commit: '#27ae60', reject: '#aab4be', skip: '#dfe4e8', current: '#d35400' };

function drawTimeline() {
    const cv = $('#timeline-canvas');
    if ($('#timeline').hidden || state.pass < 0) return;
    const p = state.passes[state.pass];
    const n = p.visits.node.length;
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth || 600, H = 34;
    cv.width = W * dpr; cv.height = H * dpr;
    const ctx = cv.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, W, H);
    if (!n) return;
    const cols = Math.min(W, n);
    const per = n / cols;
    const colW = W / cols;
    for (let c = 0; c < cols; c++) {
        const a = Math.floor(c * per), b = Math.max(a + 1, Math.floor((c + 1) * per));
        let commit = false, skip = true, maxGain = 0;
        for (let i = a; i < b; i++) {
            if (p.visits.commit[i] >= 0) { commit = true; maxGain = Math.max(maxGain, p.visits.gain[i]); }
            if (!/^skip/.test(p.visits.outcomes[p.visits.out[i]])) skip = false;
        }
        ctx.fillStyle = commit ? COLORS.commit : skip ? COLORS.skip : COLORS.reject;
        const h = commit ? Math.min(H - 6, 12 + 5 * maxGain) : 8;
        ctx.fillRect(c * colW, H - h, Math.max(1, colW - (colW > 3 ? 1 : 0)), h);
    }
    if (state.visit >= 0 && state.level !== 'pass') {
        const x = (state.visit + 0.5) / n * W;
        ctx.fillStyle = COLORS.current;
        ctx.fillRect(x - 1, 0, 2, H);
        ctx.beginPath(); ctx.moveTo(x - 5, 0); ctx.lineTo(x + 5, 0); ctx.lineTo(x, 6); ctx.fill();
    }
    const commits = p.commits.length;
    $('#timeline-info').textContent = `${n} visits · ${commits} changed · green bars = committed (taller = bigger gain)`;
}

$('#timeline-canvas').addEventListener('click', (e) => {
    const p = state.passes[state.pass];
    if (!p) return;
    const r = e.currentTarget.getBoundingClientRect();
    const n = p.visits.node.length;
    let v = Math.min(n - 1, Math.max(0, Math.floor((e.clientX - r.left) / r.width * n)));
    // snap to a nearby commit when filtering
    if (state.commitsOnly && p.visits.commit[v] < 0) {
        const span = Math.max(2, Math.ceil(n / r.width * 3));
        for (let d = 1; d <= span; d++) {
            if (v + d < n && p.visits.commit[v + d] >= 0) { v += d; break; }
            if (v - d >= 0 && p.visits.commit[v - d] >= 0) { v -= d; break; }
        }
    }
    goVisit(v);
});
$('#timeline-canvas').addEventListener('mousemove', (e) => {
    const p = state.passes[state.pass];
    if (!p) return;
    const r = e.currentTarget.getBoundingClientRect();
    const n = p.visits.node.length;
    const v = Math.min(n - 1, Math.max(0, Math.floor((e.clientX - r.left) / r.width * n)));
    const label = p.visits.labels && p.visits.labels[v] ? p.visits.labels[v] : `n${p.visits.node[v]}`;
    e.currentTarget.title = `visit ${v + 1}: ${label} — ${p.visits.outcomes[p.visits.out[v]]}${p.visits.gain[v] ? ` (gain ${p.visits.gain[v]})` : ''}`;
});
window.addEventListener('resize', () => drawTimeline());

// ---- export -------------------------------------------------------------------

async function exportPass(format) {
    const r = await call('export', { pass: state.pass, format });
    const blob = new Blob([r.data], { type: r.mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = r.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---- URL state ----------------------------------------------------------------

let pendingHash = null;
function writeHash() {
    const sel = $('#circuit-select').value;
    if (!sel || sel === 'file') return;
    const q = new URLSearchParams();
    q.set('c', sel);
    if (sel.startsWith('gen:')) $('#gen-params').querySelectorAll('input').forEach(i => q.set(`p.${i.dataset.param}`, i.value));
    q.set('s', $('#script-input').value.trim());
    if (state.level !== 'script' && state.pass >= 0) q.set('pass', state.pass);
    if ((state.level === 'visit' || state.level === 'cand') && state.visit >= 0) q.set('visit', state.visit);
    if (state.level === 'cand' && state.cand >= 0) q.set('cand', state.cand);
    history.replaceState(null, '', '#' + q.toString());
}

function readHash() {
    const q = new URLSearchParams(location.hash.slice(1));
    if (!q.get('c')) return false;
    const it = findItem(q.get('c'));
    if (!it) return false;
    $('#circuit-select').value = it.id;
    if (q.get('s')) $('#script-input').value = q.get('s');
    if (it.gen) {
        genParams(it.gen);
        $('#gen-params').dataset.kind = it.gen;
        $('#gen-params').querySelectorAll('input').forEach(i => { const v = q.get(`p.${i.dataset.param}`); if (v) i.value = v; });
    }
    pendingHash = {
        pass: q.has('pass') ? Number(q.get('pass')) : undefined,
        visit: q.has('visit') ? Number(q.get('visit')) : undefined,
        cand: q.has('cand') ? Number(q.get('cand')) : undefined,
    };
    return true;
}

// ---- wiring -------------------------------------------------------------------

fillSelectors();
$('#circuit-select').addEventListener('change', () => loadSelected());
$('#run-button').addEventListener('click', () => runScript());
$('#script-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') runScript(); });
$('#preset-select').addEventListener('change', (e) => { if (e.target.value) { $('#script-input').value = e.target.value; e.target.value = ''; runScript(); } });
$('#file-input').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    $('#circuit-select').value = 'file';
    $('#gen-params').hidden = true;
    await loadData(f.name, new Uint8Array(await f.arrayBuffer()));
    e.target.value = '';
});
document.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dragover'); });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dragover'); });
document.addEventListener('drop', async (e) => {
    e.preventDefault();
    document.body.classList.remove('dragover');
    const f = e.dataTransfer.files[0];
    if (!f) return;
    $('#circuit-select').value = 'file';
    $('#gen-params').hidden = true;
    await loadData(f.name, new Uint8Array(await f.arrayBuffer()));
});
document.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => goLevel(b.dataset.level)));
$('#step-prev').addEventListener('click', () => step(-1));
$('#step-next').addEventListener('click', () => step(1));
$('#commits-only').addEventListener('change', (e) => { state.commitsOnly = e.target.checked; });
document.addEventListener('keydown', (e) => {
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
    else if (e.key === 'ArrowUp' || e.key === 'Escape') { e.preventDefault(); zoomOut(); }
    else if (e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); zoomIn(); }
});

renderEmpty();
if (readHash()) loadSelected();
else { $('#circuit-select').value = 'epfl:ctrl'; loadSelected(); }
