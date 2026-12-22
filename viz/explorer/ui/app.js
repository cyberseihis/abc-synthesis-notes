// ABC Lab: the controller.
//
// Where you are is a path: pass > change > choice > gate (S.p, S.s, S.b, S.q)
// down to depth S.d. The arrow keys walk that path like a debugger: left and
// right step at the current depth, down goes inside, up comes back out. The
// graph follows: `show` moves the history to the matching point and dresses
// the stage for it.
//
// Selecting a gate and pressing a pass key opens a "what if" (S.wi): the same
// decision, walked through before it is made, where any alternative can be
// taken by hand.

import { Stage, THEMES } from './stage.js';
import { History } from './model.js';
import { buildStory, PASSES, outcomes } from './story.js';
import { Panel, refs, esc, kbd } from './panel.js';
import { Strip } from './strip.js';
import { drawTradeoff } from './tradeoff.js';
import { LESSONS } from './lessons.js';
import { GENERATORS, generate } from '../engine/generators.js';
import { PRESETS, COMMANDS, parseScript } from '../engine/script.js';
import { equationsToBlif, randomEquation } from '../engine/equations.js';

const $ = (s) => document.querySelector(s);
const pl = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
const store = { get(k) { try { return localStorage.getItem('abclab.' + k); } catch { return null; } }, set(k, v) { try { localStorage.setItem('abclab.' + k, v); } catch { /* private mode */ } } };

// ---- workers --------------------------------------------------------------------------------

function connect() {
    const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    const wait = new Map();
    let n = 0;
    w.onmessage = ({ data: m }) => { const p = wait.get(m.id); wait.delete(m.id); m.ok ? p[0](m.result) : p[1](new Error(m.error)); };
    return (type, args = {}) => new Promise((ok, no) => { wait.set(++n, [ok, no]); w.postMessage({ id: n, type, ...args }); });
}
const engine = connect(), scout = connect();

// ---- state ------------------------------------------------------------------------------------

const H = new History();
const stage = new Stage($('#stage'));
const S = {
    open: false, name: '', source: null,
    d: 1, p: 0, s: 0, b: 0, q: 0, pick: null,
    wi: null, all: false,
    playing: false, speed: 2, run: null, queue: [], busy: false,
    sel: null, signals: false, inputs: new Map(), critical: false, K: 8,
    lesson: null, par: null, shelf: null,
};
const SPEEDS = [['¼×', 0.25], ['½×', 0.5], ['1×', 1], ['2×', 2], ['4×', 4], ['8×', 8]];
let theme = document.documentElement.dataset.theme;
let stories = new Map();
let offers = new WeakMap();        // snapshot -> Map(key -> { after, spots })

const pass = () => H.passes[S.p];
const showAll = (p = S.p) => S.all || !H.passes[p].commits.length;
const steps = (p = S.p) => H.steps(p, showAll(p));
const storyKey = (p, s) => `${p}:${H.steps(p, showAll(p))[s]?.visit}`;
const beats = () => S.wi ? S.wi.beats : stories.get(storyKey(S.p, S.s)) || [];
const beat = () => beats()[S.b];
const cand = (B = beat()) => B && B.cands ? B.cands[S.pick ?? B.best] : null;
const gates = (B = beat()) => B ? (B.cands ? cand(B)?.gates : B.gates) || [] : [];

async function loadStory(p, s) {
    const st = H.steps(p, showAll(p))[s];
    if (!st) return [];
    const key = `${p}:${st.visit}`;
    if (!stories.has(key)) {
        const P = H.passes[p], mine = stories;
        const D = await engine('probe', { pass: p, visit: st.visit });
        if (mine !== stories || H.passes[p] !== P) return [];
        stories.set(key, buildStory(P.rec.pass, D, P.uid, info(P.rec.cmd, P.rec.force)));
    }
    return stories.get(key);
}
function info(text, forced = false) {
    const cmd = text.split(' ')[0];
    const long = { rewrite: 'rw', refactor: 'rf', resub: 'rs' };
    const short = long[cmd] || cmd;
    return { cmd: short, zero: short.endsWith('z') ? short : `${short}z`, max: Number(/-N (\d+)/.exec(text)?.[1]) || 10, forced: !!forced };
}

// ---- showing where we are --------------------------------------------------------------------------

function commitMarks(P, c) {
    const born = new Set(), gone = [], moved = new Set();
    for (const op of c.ops) {
        if (op[0] === '+') born.add(op[1]);
        else if (op[0] === '-') { if (!born.delete(op[1])) gone.push(op[1]); } else if (op[0] === '~') moved.add(op[1]);
    }
    return { born, gone, moved };
}

// Move the graph, the lens, the camera and every widget to the current path.
function show({ back = false, still = false } = {}) {
    if (!S.open) return;
    finishRun();
    if (S.d < 4) S.q = 0;
    const P = pass(), L = steps(), st = L[S.s];
    const B = S.d >= 3 ? beat() : null;
    const quiet = still || back;
    stage.scars = [];
    stage.marks = new Map();
    stage.spots = null;
    stage.lensValues = null;
    let focus = null;

    if (S.wi) {
        travel(H.end(S.p), quiet);
        lensFor(B, null);
    } else if (S.d === 1 || !st) {
        travel(H.end(S.p), quiet);
        if (stage.lens) { stage.setLens(null); stage.fitAll(); }
    } else if (S.d === 2) {
        const at = P.base + st.before;
        travel(at, true);
        stage.setLens(null);
        if (st.c >= 0) {
            const c = P.commits[st.c], m = commitMarks(P, c);
            if (stage.stale) stage.relayout();
            const old = new Map(c.ops.filter(o => o[0] === '-').map(o => [o[1], [o[2], o[3]]]));
            stage.scars = m.gone.map(id => ({ ...stage.home.pos.get(id), id, in: old.get(id) })).filter(p => p.x !== undefined);
            H.forward(stage.hooks({ quiet }));
            stage.relayout();
            for (const l of c.leaves) if (H.g.nodes.has(l)) stage.marks.set(l, 'leaf');
            if (P.rec.pass === 'balance') for (const id of m.moved) if (H.g.nodes.has(id)) stage.marks.set(id, 'moved');
            for (const id of m.born) stage.marks.set(id, 'new');
            const root = c.newLit >> 1;
            if (root > 0 && H.g.nodes.has(root) && !m.born.has(root) && !stage.marks.has(root)) stage.marks.set(root, 'root');
            focus = [...stage.marks.keys()];
            if (!quiet && c.gain && P.rec.pass !== 'strash') tag(root, c.gain, P.rec.pass);
        } else if (st.node > 0) { stage.marks.set(st.node, 'root'); focus = [st.node]; }
        if (focus && focus.length) {
            stage.fitKeys(focus);
            // too spread out to read in place: lift the change out of the circuit
            if (st.c >= 0 && stage.cam.tz < 0.5) {
                const c = P.commits[st.c], m = commitMarks(P, c), root = c.newLit >> 1;
                if (m.born.size + stage.scars.length < 60 && root > 0) {
                    stage.setLens({ root, leaves: c.leaves.length ? c.leaves : null, gone: stage.scars.filter(x => x.in) }, { after: { root, c: c.newLit & 1, fresh: m.born } });
                    stage.touched = false; stage.fitLens();
                }
            }
        }
    } else {
        travel(P.base + st.before + (B.applied ? 1 : 0), quiet);
        lensFor(B, B.applied ? P.commits[st.c] : null);
    }
    refresh();
    emit('moved');
}

function travel(at, quiet) {
    if (H.at === at) { if (stage.stale) stage.relayout(); return; }
    const one = Math.abs(H.at - at) === 1 && !quiet;
    H.seek(at, stage.hooks({ quiet: !one }));
    stage.relayout();
}

function lensFor(B, commit) {
    if (!B) return;
    let lens = B.lens;
    if (B.cands && cand(B)) lens = cand(B).lens;
    if (S.d === 4 && gates(B)[S.q]) lens = gates(B)[S.q].lens;
    const after = commit ? { root: commit.newLit >> 1, c: commit.newLit & 1, fresh: commitMarks(null, commit).born } : null;
    const fresh = !stage.lens || stage.lens.at !== lens.root;
    stage.setLens(lens, { after });
    if (fresh) stage.touched = false;
    stage.fitLens();
}

function tag(id, gain, kind) {
    const b = stage.vis.get(id), C = stage.C;
    if (!b) return;
    const text = kind === 'balance' ? (gain > 0 ? `↓${gain}` : '') : gain > 0 ? `−${gain}` : gain === 0 ? '±0' : `+${-gain}`;
    if (text) stage.tags.push({ x: b.tx, y: b.ty, text, t0: performance.now(), color: gain > 0 ? C.paid : gain < 0 ? C.freed : C.soft });
}

// ---- walking ---------------------------------------------------------------------------------------------

// Steps can need a replay from the engine; they queue up in order, and a held
// key never runs more than a couple of steps ahead of the picture.
let chain = Promise.resolve(), waiting = 0;
function nav(fn) {
    if (waiting > 2) return;
    waiting++;
    chain = chain.then(async () => { try { await fn(); } catch (e) { toast(e.message, true); } finally { waiting--; } });
    return chain;
}

function stop() { S.playing = false; finishRun(); }

// `epoch` counts replays: a step still waiting for its story when a new pass
// starts playing is stale and gives up.
let epoch = 0;
async function go(to, opt) {
    finishRun();
    const mine = epoch;
    Object.assign(S, { b: 0, q: 0 }, to, { pick: null });
    if (S.d >= 3 && !S.wi) {
        const p = S.p, s = S.s;
        await loadStory(p, s);
        if (mine !== epoch) return;
        if (S.b < 0) S.b = beats().length - 1;
        if (S.d === 4) { const g = gates(); if (!g.length) S.d = 3; else if (S.q < 0) S.q = g.length - 1; }
        const nx = steps()[S.s + 1];
        if (nx) loadStory(S.p, S.s + 1).catch(() => {});
    }
    show(opt);
}

const forward = () => nav(async () => {
    if (S.run) { finishRun(); return; }
    if (S.wi) {
        if (S.wi.deep && S.q < gates().length - 1) { S.q++; show(); return; }
        if (S.b < beats().length - 1) { S.b++; S.q = 0; S.pick = null; S.d = S.wi.deep && gates().length ? 4 : 3; show(); } else nudge();
        return;
    }
    if (S.d === 1) { if (S.p < H.passes.length - 1) replay(S.p + 1); else nudge(); return; }
    if (S.d === 4 && S.q < gates().length - 1) { S.q++; show(); return; }
    if (S.d >= 3 && S.b < beats().length - 1) {
        const d = S.want === 4 ? 4 : 3;
        S.b++; S.q = 0; S.pick = null; S.d = d === 4 && gates().length ? 4 : 3; show(); return;
    }
    if (S.s < steps().length - 1) { await go({ s: S.s + 1, d: S.want }); return; }
    if (S.p < H.passes.length - 1) await go({ p: S.p + 1, s: 0, d: steps(S.p + 1).length ? S.want : 1 }); else nudge();
});

const backward = () => nav(async () => {
    if (S.run) { finishRun(); return; }
    if (S.wi) {
        if (S.d === 4 && S.q > 0) { S.q--; show(); return; }
        if (S.b > 0) { S.b--; S.pick = null; const g = gates(); S.d = S.wi.deep && g.length ? 4 : 3; S.q = Math.max(0, g.length - 1); show(); } else nudge();
        return;
    }
    if (S.d === 1) { if (S.p > 0) { S.p--; S.s = 0; show({ back: true }); stage.relayout(true); if (!stage.touched) stage.fitAll(); refresh(); } else nudge(); return; }
    if (S.d === 4 && S.q > 0) { S.q--; show(); return; }
    if (S.d >= 3 && S.b > 0) { S.b--; S.pick = null; const g = gates(); S.d = S.want === 4 && g.length ? 4 : 3; S.q = Math.max(0, g.length - 1); show({ back: true }); return; }
    if (S.s > 0) { await go({ s: S.s - 1, d: S.want, b: -1, q: -1 }, { back: true }); return; }
    if (S.p > 0 && steps(S.p - 1).length) await go({ p: S.p - 1, s: steps(S.p - 1).length - 1, d: S.want, b: -1, q: -1 }, { back: true }); else nudge();
});

const inside = () => nav(async () => {
    finishRun();
    if (S.wi) { if (S.d === 3 && gates().length) { S.d = 4; S.q = 0; S.wi.deep = true; show(); } else nudge('Nothing finer here'); return; }
    if (S.d === 1) { if (!steps().length) { nudge('Nothing inside this one'); return; } S.want = 2; await go({ d: 2, s: 0 }); }
    else if (S.d === 2) { S.want = 3; await go({ d: 3, b: 0 }); }
    else if (S.d === 3 && gates().length) { S.want = 4; S.d = 4; S.q = 0; show(); }
    else nudge('Nothing finer here');
});

const outside = () => nav(async () => {
    finishRun();
    if (S.wi) { if (S.d === 4) { S.d = 3; S.wi.deep = false; show(); } else leaveWhatIf(); return; }
    if (S.d === 1) { nudge(); return; }
    S.d--; S.want = S.d; S.pick = null;
    show({ still: true });
    if (S.d === 1 && !stage.touched) stage.fitAll();
});

const toLevel = (d) => nav(async () => {
    finishRun();
    if (S.wi) { if (d <= 1) leaveWhatIf(); else if (d === 3) { S.d = 3; S.wi.deep = false; show(); } return; }
    S.want = d;
    if (d < S.d) { S.d = d; show({ still: true }); if (d === 1) stage.fitAll(); }
});

const jumpPass = (k) => nav(async () => {
    stop(); if (S.wi) leaveWhatIf(true);
    const p = Math.max(0, Math.min(H.passes.length - 1, S.p + k));
    if (p === S.p && S.d === 1) { nudge(); return; }
    await toPass(p);
});
async function toPass(p) {
    S.want = 1;
    S.d = 1; S.p = p; S.s = 0;
    show({ still: true });
    stage.relayout(true);
    if (!stage.touched) stage.fitAll();
    refresh();
}

function flip(k) {
    const B = beat();
    if (S.d < 3 || !B || !B.cands || B.cands.length < 2) return;
    const n = B.cands.length;
    choose(((S.pick ?? B.best) + k + n) % n);
}
function choose(i) { S.pick = i; if (S.d === 4) S.q = Math.min(S.q, Math.max(0, gates().length - 1)); show(); }

// ---- running a pass as one motion --------------------------------------------------------------------------

function replay(p, { fast = false } = {}) {
    const P = H.passes[p];
    epoch++;
    S.wi = null;
    stage.setLens(null);
    travel(P.base, true);
    S.d = 1; S.want = 1; S.p = p; S.s = 0; S.b = 0;
    stage.marks = new Map(); stage.scars = []; stage.spots = null;
    const n = P.commits.length;
    if (!stage.touched) stage.fitAll();
    refresh();
    if (!n || stage.calm) { S.run = { P, n, t0: 0, dur: 1, at: 0 }; finishRun(); return Promise.resolve(); }
    return new Promise((done) => {
        S.run = { P, n, at: 0, t0: performance.now() + (fast ? 0 : 90), dur: Math.max(300, Math.min(2300, n * 170)) / SPEEDS[S.speed][1] / (fast ? 1.7 : 1), done };
    });
}

function tickRun(t) {
    const R = S.run;
    if (!R) return;
    const f = Math.min(1, Math.max(0, (t - R.t0) / R.dur));
    const to = Math.min(R.n, Math.floor(f * R.n + 0.35));
    const many = to - R.at > 12;
    while (R.at < to) {
        const c = R.P.commits[R.at++];
        H.forward(stage.hooks({ quiet: many }));
        const root = c.newLit >> 1;
        if (R.P.rec.pass !== 'strash' && (R.n < 60 || R.at % Math.ceil(R.n / 40) === 0)) tag(H.g.nodes.has(root) ? root : c.node, c.gain, R.P.rec.pass);
    }
    if (f >= 1) finishRun();
    else hud();
}

function finishRun() {
    const R = S.run;
    if (!R) return;
    S.run = null;
    H.seek(H.end(S.p), stage.hooks({ quiet: true }));
    stage.relayout(true);
    if (!stage.touched) stage.fitAll();
    refresh();
    scoutAhead();
    emit('ran', { pass: R.P.rec.pass, cmd: R.P.rec.cmd, changes: R.n, after: R.P.rec.after });
    if (R.done) R.done();
}

const KEYS = {
    b: { pass: 'balance', text: () => 'b' },
    w: { pass: 'rewrite', local: true, text: (z) => z ? 'rwz' : 'rw' },
    f: { pass: 'refactor', local: true, text: (z) => z ? 'rfz' : 'rf' },
    r: { pass: 'resub', local: true, text: (z) => `${z ? 'rsz' : 'rs'} -K ${S.K} -N 2` },
    g: { pass: 'fraig', text: () => 'fraig' },
};

function press(k, shift) {
    if (!S.open) return;
    const key = $(`.key[data-key="${k}"]`);
    key.classList.add('down'); setTimeout(() => key.classList.remove('down'), 110);
    const def = KEYS[k];
    if (def.local && S.sel !== null && H.g.isAnd(S.sel)) { whatIf(k, S.sel, shift); return; }
    fire([{ text: def.text(shift) }]);
}

function fire(items) {
    if (S.wi) leaveWhatIf(true);
    S.playing = false;
    finishRun();
    S.queue.push(...items);
    if (!S.busy) pump(); else strip();
}

async function pump() {
    S.busy = true;
    while (S.queue.length) {
        const it = S.queue.shift();
        const base = S.p, cut = H.passes.length - 1 - base;
        if (cut > 0) S.shelf = { base, items: H.script().slice(base) };
        const slow = setTimeout(() => status(`${it.text}…`), 180);
        let r;
        try { r = await engine('apply', { text: it.text, base, only: it.only, force: it.force }); }
        catch (e) { clearTimeout(slow); status(''); S.queue = []; toast(e.message, true); break; }
        clearTimeout(slow); status('');
        for (const k of [...stories.keys()]) if (Number(k.split(':')[0]) > base) stories.delete(k);
        H.push(base, r.pass, r.snap);
        if (cut > 0) toast(`${pl(cut, 'later pass').replace('passs', 'passes')} replaced`, false, 'Bring back', bringBack);
        S.sel = null; stage.selected = null; stage.cones = null;
        await replay(base + 1, { fast: S.queue.length > 0 });
        if (it.force && r.pass.commits.length) { S.want = 2; await go({ d: 2, s: 0 }, { still: true }); }
    }
    S.busy = false;
    saveLink();
    strip();
}

function bringBack() {
    const x = S.shelf;
    if (!x || S.busy) return;
    S.shelf = null;
    S.d = 1; S.p = x.base; show({ still: true });
    fire(x.items);
}

// ---- what if ----------------------------------------------------------------------------------------------------

function whatIf(k, node, shift) {
    nav(async () => {
        finishRun();
        const def = KEYS[k], text = def.text(shift);
        if (S.d !== 1 && !S.wi) { S.d = 1; S.want = 1; show({ still: true }); if (!H.g.isAnd(node)) { toast('That gate is gone by the end of this pass'); return; } }
        const P = pass(), id = P.idOf.get(node), mine = epoch;
        const D = await engine('whatIf', { text, base: S.p, node: id });
        if (mine !== epoch || pass() !== P) return;
        if (!D) { toast('ABC would not visit this gate'); return; }
        const list = buildStory(def.pass, D, (x) => P.uidOut[x] ?? -1, info(text));
        const end = list[list.length - 1];
        if (end.applied) Object.assign(end, { applied: false, label: 'verdict', title: `${info(text).cmd} would take this`, text: end.text.replace(/ (The function is the same|No savings).*$/, '') });
        const from = end.from ? list.indexOf(end.from) : -1;
        S.wi = { key: k, text, node, id, beats: list, deep: false };
        Object.assign(S, { d: 3, b: from > 0 ? from : list.length - 1, q: 0, pick: null, sel: null });
        stage.selected = null; stage.cones = null;
        show();
        emit('whatif', { pass: def.pass });
    });
}

function leaveWhatIf(silent = false) {
    const node = S.wi.node;
    S.wi = null; S.d = 1; S.want = 1; S.b = 0;
    if (H.g.nodes.has(node)) select(node);
    if (!silent) { show(); }
}

function offer() {
    if (!S.wi) return null;
    const B = beat();
    if (B.cands) return cand(B);
    return B.from && B.from.cands ? B.from.cands[B.from.best] : null;
}

function take() {
    const c = offer();
    if (!c || !c.force) { toast('Nothing to take here'); return; }
    const w = S.wi;
    S.wi = null; S.d = 1;
    emit('took', { gain: c.gain });
    fire([{ text: w.text, only: [w.id], force: c.force }]);
}

// ---- scouting ahead -------------------------------------------------------------------------------------------------

let scoutTurn = 0;
async function scoutAhead() {
    const turn = ++scoutTurn, P = pass();
    if (!P) return;
    const snap = P.snap;
    let m = offers.get(snap);
    if (!m) offers.set(snap, m = new Map());
    keysUI();
    for (const k of ['w', 'b', 'f', 'r', 'g']) {
        const text = KEYS[k].text(false);
        if (m.get(k)?.text === text) continue;
        let r;
        try { r = await scout('scout', { snap, text }); } catch { continue; }
        m.set(k, { text, after: r.after, spots: new Map(r.spots.filter(([id]) => id < P.uidOut.length).map(([id, g]) => [P.uidOut[id], g])) });
        if (turn !== scoutTurn) return;
        keysUI(); map();
    }
    if (!S.par) {
        const first = H.passes[0], name = S.name;
        const r = await scout('scoutScript', { snap: first.snap, text: PRESETS.resyn2 });
        if (H.passes[0] === first && S.name === name) { S.par = r.after; map(); if (S.d === 1) panelUI(); }
    }
}

const offersHere = () => (S.open && S.d === 1 && !S.run ? offers.get(pass().snap) : null);

function keysUI() {
    const m = offersHere(), now = S.open ? pass().rec.after : null;
    for (const [k, def] of Object.entries(KEYS)) {
        const el = $(`.key[data-key="${k}"]`), tagEl = el.querySelector('i'), o = m && m.get(k);
        el.classList.toggle('off', !S.open || (S.sel !== null && !def.local));
        tagEl.className = ''; el.classList.remove('none');
        if (!o || S.sel !== null) continue;
        const g = now.ands - o.after.ands, l = now.levels - o.after.levels;
        if (g > 0) { tagEl.textContent = `−${g}`; tagEl.className = 'up'; }
        else if (l > 0) { tagEl.textContent = `↓${l}`; tagEl.className = 'up'; }
        else el.classList.add('none');
    }
}

function keyHover(k) {
    const card = $('#keycard');
    S.keyFocus = k;
    if (!k || !S.open) { card.hidden = true; stage.spots = null; stage.dirty = true; map(); return; }
    const def = KEYS[k], P = PASSES[def.pass], o = offersHere()?.get(k), now = pass().rec.after, r = $(`.key[data-key="${k}"]`).getBoundingClientRect();
    let res = '';
    if (S.sel !== null && def.local) res = `<p>Asks about the selected gate only.</p>`;
    else if (o) {
        const g = now.ands - o.after.ands, l = now.levels - o.after.levels;
        res = `<div>${g || l ? `<b class="r">${[g > 0 ? `${pl(g, 'gate')} fewer` : g < 0 ? `${pl(-g, 'gate')} more` : '', l > 0 ? `${pl(l, 'level')} faster` : l < 0 ? `${pl(-l, 'level')} slower` : ''].filter(Boolean).join(', ')}</b>` : o.spots.size ? 'Reshapes the circuit, same size and depth' : 'Finds nothing here'}</div>`;
        stage.spots = o.spots; stage.dirty = true;
    }
    card.innerHTML = `<h3>${P.verb}</h3><p>${P.what}</p>${res}${def.local && S.sel === null ? `<small>${kbd('Shift')}+${kbd(k.toUpperCase())} also takes swaps that only break even.</small>` : ''}`;
    card.style.top = `${Math.min(r.top, innerHeight - 230)}px`;
    card.hidden = false;
    map();
}

// ---- drawing the interface ----------------------------------------------------------------------------------------------

function refresh() { cones(); document.body.classList.toggle('deep', S.d >= 3); hud(); panelUI(); strip(); keysUI(); map(); popover(); stage.dirty = true; }

const last = { gates: null, depth: null };
function hud() {
    if (!S.open) return;
    H.g.levels();
    const first = H.passes[0].rec.after, gone = S.p > 0 || S.run;
    for (const [k, v, v0] of [['gates', H.g.nAnds, first.ands], ['depth', H.g.depth, first.levels]]) {
        const el = $(`#st-${k}`);
        if (last[k] !== v) {
            if (last[k] !== null) { el.classList.remove('hit', 'worse'); void el.offsetWidth; el.classList.add('hit'); el.classList.toggle('worse', v > last[k]); }
            last[k] = v; el.querySelector('b').textContent = v;
        }
        const i = el.querySelector('i'), d = v - v0;
        i.textContent = gone && d ? (d < 0 ? `−${-d}` : `+${d}`) : '';
        i.className = d > 0 ? 'up' : '';
    }
    if (S.critical) stage.critical = H.g.critical();
}

const hint = (k, t) => `<span>${k.split(' ').map(kbd).join('')} ${t}</span>`;

function panelUI() {
    if (!S.open) return;
    const g = H.g, P = pass(), C = stage.C;
    let html = '', sec = [], tips = [];
    const T = (s) => refs(s, g);
    if (S.d === 1 && !S.wi) {
        const r = P.rec, a = r.after;
        if (S.run) { html = `<div class="kick">${esc(r.cmd)}</div><h2>${PASSES[r.pass].verb}…</h2><p>${PASSES[r.pass].what}</p>`; }
        else if (S.p === 0) {
            html = `<div class="kick">Loaded</div><h2>${esc(S.name)}</h2><p>${pl(a.pis, 'input')}, ${pl(a.pos, 'output')}${a.latches ? `, ${pl(a.latches, 'latch').replace('latchs', 'latches')}` : ''}. ${pl(a.ands, 'AND gate')}, and the slowest signal passes through ${a.levels} of them.</p><p>Press a letter to run a pass. The green number on a key is what it would do right now. Click a gate to ask about just that one.</p>`;
            tips = [hint('↓', 'watch it being built'), hint('S', 'signals'), hint('O', 'other circuits')];
        } else {
            const d = r.before.ands - a.ands, l = r.before.levels - a.levels, n = P.commits.length;
            const t = [d > 0 ? `${pl(d, 'gate')} fewer` : d < 0 ? `${pl(-d, 'gate')} more` : '', l > 0 ? `${pl(l, 'level')} faster` : l < 0 ? `${pl(-l, 'level')} slower` : ''].filter(Boolean).join(', ');
            html = `<div class="kick">${esc(r.cmd)}${r.only ? ' at one gate' : ''}</div><h2>${t || (n ? 'New shape, same size' : 'Nothing to improve')}</h2><p>${PASSES[r.pass].what}</p>`;
            if (S.par && (a.ands < S.par.ands || (a.ands === S.par.ands && a.levels < S.par.levels))) html += `<p><b style="color:var(--green)">Ahead of resyn2</b>, ABC's standard script, which gets ${S.par.ands} gates at depth ${S.par.levels}.</p>`;
            if (!r.only) sec.push({ t: 'outs', title: `The ${pl(r.visits.node.length, 'gate')} it looked at`, list: outcomes(r) });
            tips = [hint('↓', n ? `step through the ${pl(n, 'change')}` : 'see why, gate by gate'), hint('Space', 'replay')];
            if (S.p < H.passes.length - 1) tips.push(hint('→', 'next pass'));
        }
    } else if (S.d === 2) {
        const L = steps(), st = L[S.s], r = P.rec;
        html = `<div class="kick">${esc(r.cmd)}<em>${st.c >= 0 && !showAll() ? 'change' : 'gate'} ${S.s + 1} of ${L.length}</em></div>`;
        if (st.c >= 0) {
            const c = P.commits[st.c], m = commitMarks(P, c), out = m.gone.length, inn = m.born.size;
            const what = {
                strash: [`${c.label}: ${inn ? pl(inn, 'new gate') : 'no new gate needed'}`, c.hits ? 'Some of its logic was in the circuit already and is shared.' : `The next function in the file, built from ANDs.`],
                balance: [`[[${c.node}]]: ${c.gain > 0 ? `${pl(c.gain, 'level')} earlier` : 'rebuilt'}`, `${pl(m.moved.size + inn, 'gate')} rewired so that early signals join first. The logic is the same.`],
                rewrite: [`${pl(out, 'gate')} out, ${inn} in`, `[[${c.newLit >> 1}]] took over from [[${c.node}]]. Red marks show what went, green what came.`],
                refactor: [`${pl(out, 'gate')} out, ${inn} in`, `A window of ${pl(c.leaves.length, 'input')} was written again from its formula.`],
                resub: [`${pl(out, 'gate')} out, ${inn} in`, c.newLit > 1 ? `[[${c.newLit >> 1}]] took over from [[${c.node}]]. It is made from signals that were already there.` : `[[${c.node}]] never changes, so it became a constant.`],
                fraig: [c.kind === 'constant' ? `Never changes` : `Two signals become one`, `Everything that used the removed gate now reads ${c.newLit > 1 ? `[[${c.newLit & 1 ? '~' : ''}${c.newLit >> 1}]]` : `a constant ${c.newLit & 1}`}.`],
            }[r.pass];
            const name = (s) => T(s.replace(new RegExp(`\\[\\[${c.node}\\]\\]`, 'g'), g.nodes.has(c.node) ? `[[${c.node}]]` : `n${c.node}`));
            html += `<h2>${name(what[0])}</h2><p>${name(what[1])}</p>`;
            tips = [hint('↓', 'see why'), hint('→', 'next'), hint('↑', 'whole pass')];
        } else {
            html += `<h2>${T(`[[${st.node}]]`)} was left alone</h2><p>${esc(outcomes({ visits: { outcomes: [st.outcome], out: [0] } })[0][0].replace(/^./, x => x.toUpperCase()))}.</p>`;
            tips = [hint('↓', 'see why'), hint('→', 'next')];
        }
        if (!P.commits.length) tips.push('<span>Nothing changed, so every gate is listed.</span>');
    } else {
        const B = beat();
        if (!B) return;
        const G = S.d === 4 ? gates(B)[S.q] : null, X = G || B, c = cand(B);
        const kick = S.wi ? `What if: ${esc(S.wi.text)}` : `${esc(P.rec.cmd)}`;
        html = `<div class="kick">${kick}${G ? ` · ${T(esc(B.label))}` : ''}${B.term ? `<em>${esc(B.term)}</em>` : ''}</div><h2>${T(X.title)}</h2><p>${T(X.text)}</p>`;
        if (G) sec = G.panel;
        else {
            sec = [];
            if (B.cands) {
                if (S.pick !== null && S.pick !== B.best) html += `<p>This one ${c.gain === null ? `contains the gate itself` : c.gain > 0 ? `saves ${c.gain}` : c.gain === 0 ? 'breaks even' : `adds ${-c.gain}`}${c.why ? `, and ABC rejects it: ${esc(c.why)}` : ''}.</p>`;
                if (c.lens.ghost) sec.push({ t: 'tally', saved: B.saved, gates: c.lens.ghost.gates });
                sec.push({ t: 'cands', beat: B, pick: S.pick ?? B.best });
                if (c.formula && B.label !== 'price') sec.push({ t: 'formula', rows: [{ l: `[[${c.lens.root}]]`, f: c.formula }] });
            }
            sec.push(...B.panel);
        }
        if (S.wi) {
            const o = offer();
            if (o && o.force) tips.push(`<button class="prime" data-take>${o.gain > 0 ? `Take it: ${pl(o.gain, 'gate')} fewer` : o.gain === 0 ? 'Take it: same size' : `Take it anyway: ${pl(-o.gain, 'gate')} more`}${kbd('Enter')}</button>`);
            tips.push(hint('← →', 'other choices'));
            if (S.d === 3 && gates(B).length) tips.push(hint('↓', 'gate by gate'));
            tips.push(hint('Esc', 'never mind'));
        } else {
            tips = [hint('→', 'next')];
            if (S.d === 3 && gates(B).length) tips.push(hint('↓', B.gates ? 'watch it grow' : 'count it gate by gate'));
            tips.push(hint('↑', S.d === 4 ? 'back to choices' : 'back to changes'));
        }
    }
    panel.show(html, sec, g, C);
    $('#hints').innerHTML = tips.join('');
}

function strip() {
    if (!S.open) return;
    timeline.render({
        d: S.d, passes: H.passes.map(P => P.rec), p: S.p, queue: S.queue.map(q => q.text),
        steps: S.d >= 2 && !S.wi ? steps() : [], s: S.s, all: showAll(), beats: beats(), b: S.b, gates: S.d === 4 ? gates() : [], gi: S.q, theme: stage.C, whatIf: !!S.wi,
    });
    $('#t-play').innerHTML = S.playing || S.run ? '<svg viewBox="0 0 16 16"><path d="M3 2h4v12H3zM9 2h4v12H9z"/></svg>' : '<svg viewBox="0 0 16 16"><path d="M4 2l10 6-10 6z"/></svg>';
    $('#t-speed').textContent = SPEEDS[S.speed][0];
    $('#t-out').disabled = S.d === 1 && !S.wi;
    $('#t-in').disabled = S.d === 4 || (S.d === 3 && !gates().length) || (S.d === 1 && !steps().length);
    measure();
}

function map() {
    const cv = $('#map'), cap = $('#mapbox figcaption');
    if (!S.open) return;
    if (S.d >= 2 && stage.lens) { cap.textContent = 'Where this is in the circuit'; stage.minimap(cv); return; }
    cap.textContent = 'Size against speed';
    const m = offersHere(), pt = (a) => ({ ands: a.ands, levels: a.levels });
    drawTradeoff(cv, {
        trail: H.passes.map(P => pt(P.rec.after)), at: S.p, par: S.par,
        offers: m ? [...m].map(([k, o]) => ({ key: k.toUpperCase(), p: pt(o.after) })) : [], focus: S.keyFocus ? S.keyFocus.toUpperCase() : null,
    }, stage.C);
}

// the dock grows with depth; the stage keeps clear of it
let dockH = 0;
const coachH = () => ($('#coach').hidden ? 0 : $('#coach').offsetHeight + 14);
function measure() {
    const h = $('#dock').offsetHeight, key = h * 1e4 + coachH();
    if (key === dockH) return;
    const before = dockH;
    dockH = key;
    document.documentElement.style.setProperty('--dock', `${h}px`);
    stage.inset.b = h + 14 + coachH();
    if (before && S.open && !stage.touched && stage.home) { if (stage.lens) stage.fitLens(); else if (S.d === 1) stage.fitAll(); }
}

// ---- the selected gate ----------------------------------------------------------------------------------------------------

function select(id) {
    S.sel = id;
    stage.selected = id;
    cones();
    if (id !== null) emit('selected');
    popover(); keysUI();
    stage.dirty = true;
}

function cones() {
    const id = stage.hover ?? S.sel;
    stage.cones = id !== null && id !== undefined && typeof id === 'number' && !stage.lens && S.d === 1 && !S.signals && H.g.nodes.has(id) ? { in: H.g.reach(id, 'in'), out: H.g.reach(id, 'out') } : null;
    stage.dirty = true;
}

function onlyFor(id) {
    // gates that would go if this one went
    const g = H.g, need = new Map(), out = [], fo = g.fanouts();
    const po = new Map();
    for (const l of g.pos) po.set(l >> 1, (po.get(l >> 1) || 0) + 1);
    const uses = (x) => need.has(x) ? need.get(x) : (fo.get(x) || []).length + (po.get(x) || 0);
    const st = [id];
    while (st.length) {
        const x = st.pop(), n = g.nodes.get(x);
        out.push(x);
        for (const f of new Set([n.f0 >> 1, n.f1 >> 1])) if (g.isAnd(f)) { need.set(f, uses(f) - 1); if (need.get(f) === 0) st.push(f); }
    }
    return out.length;
}

function popover() {
    const el = $('#node-pop');
    const id = S.sel;
    if (id === null || !H.g.isAnd(id) || S.d !== 1 || S.wi || S.run) { el.hidden = true; return; }
    const g = H.g, users = (g.fanouts().get(id) || []).length + g.pos.filter(l => l >> 1 === id).length, only = onlyFor(id), sh = g.shape(id);
    el.innerHTML = `<b class="t">n${id}</b>${sh ? ` ${sh === 'xor' ? 'is an XOR' : 'is a multiplexer'}` : ''}<p>Level ${g.levels().get(id)}, read by ${users}. ${only > 1 ? `${only - 1} more gate${only === 2 ? '' : 's'} exist only for it.` : 'Nothing exists only for it.'}</p><div class="asks">${[['w', 'rewrite'], ['f', 'refactor'], ['r', 'resub']].map(([k, n]) => `<button data-ask="${k}"><u>${k.toUpperCase()}</u>${n}</button>`).join('')}</div>`;
    el.hidden = false;
}

function placePopover() {
    const el = $('#node-pop');
    if (el.hidden) return;
    const b = stage.vis.get(S.sel);
    if (!b) { el.hidden = true; return; }
    const p = stage.toScreen(b.x, b.y), v = stage.view(), w = el.offsetWidth, h = el.offsetHeight;
    const off = 14 * stage.cam.z + 12;
    const edge = v.cx + v.w / 2, low = v.cy + v.h / 2, side = p.x + off + w < edge;
    const x = side ? p.x + off : Math.min(edge - w, p.x - w / 2);
    const y = side ? Math.max(60, Math.min(low - h, p.y - h / 2)) : p.y + off + h < low ? p.y + off : p.y - off - h;
    el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    el.style.left = el.style.top = '0';
}

// ---- signals -------------------------------------------------------------------------------------------------------------------

let sigAt = -1;
function signals(on = !S.signals) {
    S.signals = on;
    sigAt = -1;
    if (!on) stage.values = null;
    if (on && S.critical) critical(false);
    cones(); tools();
    stage.dirty = true;
}
function flipInput(id) {
    if (!S.signals) signals(true);
    S.inputs.set(id, S.inputs.get(id) ? 0 : 1);
    sigAt = -1;
}
function tickSignals() {
    if (!S.signals || sigAt === H.g.version) return;
    sigAt = H.g.version;
    stage.values = H.g.simulate(S.inputs);
    stage.dirty = true;
    emit('signals', { value: (name) => { const i = H.g.poNames.indexOf(name); return i < 0 ? null : stage.values.get(H.g.pos[i] >> 1) ^ (H.g.pos[i] & 1); }, input: (name) => { for (const n of H.g.nodes.values()) if (n.name === name && n.t === 'pi') return S.inputs.get(n.id) || 0; return null; } });
}
function critical(on = !S.critical) {
    S.critical = on;
    if (on && S.signals) signals(false);
    stage.critical = on ? H.g.critical() : null;
    tools(); stage.dirty = true;
}
function tools() {
    $('[data-tool="signals"]').classList.toggle('on', S.signals);
    $('[data-tool="critical"]').classList.toggle('on', S.critical);
}

// ---- small things ----------------------------------------------------------------------------------------------------------------

let toastT = 0;
function toast(msg, bad = false, act = null, fn = null) {
    const t = $('#toast');
    t.innerHTML = esc(msg) + (act ? ` <button style="text-decoration:underline;margin-left:8px">${act}</button>` : '');
    if (act) t.querySelector('button').onclick = () => { t.className = ''; fn(); };
    t.className = `show${bad ? ' bad' : ''}`;
    clearTimeout(toastT);
    toastT = setTimeout(() => { t.className = ''; }, act ? 6000 : 2600);
}
function nudge(msg) { if (msg) toast(msg); S.playing = false; strip(); }
function status(s) { $('#status').textContent = s; }

function setTheme(t) {
    theme = t;
    document.documentElement.dataset.theme = t;
    store.set('theme', t);
    stage.setTheme(t);
    legend();
    if (S.open) refresh();
}

function legend() {
    const svg = (f, s, x = '', dash = '') => `<svg width="20" height="20" viewBox="0 0 16 16"><path d="M1.5 1.5H8a6.5 6.5 0 0 1 0 13H1.5z" fill="var(--${f})" stroke="var(--${s})" stroke-width="1.6" ${dash}/>${x}</svg>`;
    $('#legend').innerHTML = [[svg('ink', 'ink'), 'the gate in question'], [svg('bluebg', 'blue'), 'where the window starts'], [svg('redbg', 'red'), 'would be freed'], [svg('green', 'green'), 'has to be paid for'], [svg('panel', 'green'), 'already there, free'],
        ['<svg width="34" height="14" viewBox="0 0 34 14"><path d="M0 7h20" stroke="var(--soft)" stroke-width="2"/><circle cx="24" cy="7" r="4" fill="none" stroke="var(--soft)" stroke-width="2"/></svg>', 'ring: the signal is inverted']].map(([a, b]) => `<span>${a}${b}</span>`).join('');
}

// ---- opening circuits -----------------------------------------------------------------------------------------------------------------

async function open(name, data, label, source, then = null) {
    stop();
    S.queue = [];
    status('reading…');
    try {
        if (/\.(eqn|txt)$/.test(name)) data = new TextEncoder().encode(equationsToBlif(new TextDecoder().decode(data)));
        const r = await engine('load', { name: /\.(eqn|txt)$/.test(name) ? 'eq.blif' : name, data });
        stories = new Map();
        stage.lens = null;
        H.load(r.pass, r.snap);
        Object.assign(S, { open: true, name: label, source, d: 1, want: 1, p: 0, s: 0, b: 0, q: 0, pick: null, wi: null, sel: null, par: null, shelf: null, inputs: new Map(), keyFocus: null });
        S.signals = S.critical = false; stage.values = stage.critical = null; tools();
        H.seek(H.total);
        last.gates = last.depth = null;
        stage.setGraph(H.g);
        measure();
        stage.fitAll({ snap: true });
        stage.cam.z *= 0.82;
        $('#circuit-name').textContent = label;
        document.title = `${label} · ABC Lab`;
        sheet(null);
        status('');
        refresh();
        scoutAhead();
        saveLink();
        emit('opened');
        if (then) fire(then);
        return true;
    } catch (e) { status(''); toast(e.message, true); return false; }
}

const openText = (label, text, source, then) => open('eq.blif', new TextEncoder().encode(text), label, source, then);
async function openSource(src, then) {
    if (src.startsWith('eq:')) { const t = src.slice(3); return openText(S.lesson ? LESSONS[S.lesson.i].title : 'Your equations', equationsToBlif(t), src, then); }
    const m = /^gen\/(\w+)-(\d+)$/.exec(src);
    if (m && GENERATORS[m[1]]) return openText(`${GENERATORS[m[1]].label.replace(/ \(.*/, '')}, ${m[2]}`, generate(m[1], { [Object.keys(GENERATORS[m[1]].params)[0]]: Number(m[2]) }).text, src, then);
    const f = src.startsWith('epfl/') ? `${src}.aig` : src;
    if (!/^[\w./-]+$/.test(f) || f.includes('..')) { toast('That link does not name a circuit', true); return false; }
    const r = await fetch(`explorer/examples/${f}`);
    if (!r.ok) { toast(`Could not fetch ${f}`, true); return false; }
    return open(f.split('/').pop(), new Uint8Array(await r.arrayBuffer()), f.split('/').pop().replace(/\.\w+$/, ''), src, then);
}

function saveLink() {
    if (!S.source || S.lesson) { history.replaceState(null, '', location.pathname); return; }
    const sc = H.script();
    const q = new URLSearchParams({ c: S.source });
    if (sc.length && !sc.some(x => x.only)) q.set('s', sc.map(x => x.text).join('; '));
    history.replaceState(null, '', `#${q}`);
}

const EPFL = [['ctrl', 'ALU control', 174], ['int2float', 'integer to float', 260], ['router', 'network router', 257], ['cavlc', 'video coder', 693], ['priority', 'priority encoder', 978], ['adder', '128-bit adder', 1020], ['i2c', 'I²C controller', 1342], ['max', 'maximum of four', 2865], ['bar', 'barrel shifter', 3336]];
const NOTES = ['aoi3', 'maj', 'maj4', 'chain', 'refactor_win', 'resub_win', 'fraig_eq', 'seq'];
const GENS = { adder: 4, multiplier: 3, alu: 2, comparator: 4, majority: 5, parity: 8, muxtree: 2, decoder: 3 };
const EQ0 = 's = a ^ b ^ c\ncarry = a&b | a&c | b&c';

function buildMenu() {
    const done = new Set((store.get('done') || '').split(',').filter(Boolean));
    $('#lessons').innerHTML = LESSONS.map((l, i) => `<button class="item" data-lesson="${i}"><b>${i + 1}. ${esc(l.title)}</b><span>${done.has(l.id) ? '<span class="ok">done</span>' : ''}</span><span class="d">${esc(l.goal)}</span></button>`).join('');
    $('#epfl').innerHTML = EPFL.map(([f, t, n]) => `<button class="item" data-src="epfl/${f}"><b>${f}</b><span>${n.toLocaleString('en')} gates</span><span class="d">${t}</span></button>`).join('');
    $('#notes').innerHTML = NOTES.map(f => `<button data-src="${f}.blif">${f}</button>`).join('');
    $('#gens').innerHTML = Object.entries(GENS).map(([k, v]) => { const G = GENERATORS[k], p = Object.keys(G.params)[0], n = store.get(`gen.${k}`) || v; return `<div class="item gen" data-gen="${k}" data-min="2" data-max="${p === 'sel' ? 5 : k === 'multiplier' ? 12 : k === 'decoder' ? 7 : 64}"><button data-build style="text-align:left"><b>${esc(G.label.replace(/ \(.*/, ''))}</b></button><span class="st"><button data-d="-1" aria-label="fewer">−</button><output>${n}</output><button data-d="1" aria-label="more">+</button></span></div>`; }).join('');
}

function sheet(id) {
    for (const x of ['menu', 'help']) $(`#${x}`).hidden = x !== id;
    if (id === 'menu') { S.playing = false; buildMenu(); $('#menu .x').hidden = !S.open; }
}

function checkEq() {
    const m = $('#eq-msg'), t = $('#eq').value;
    try {
        const b = equationsToBlif(t);
        const nm = (k) => new RegExp(`^\\.${k} (.*)$`, 'm').exec(b)[1];
        m.className = ''; m.textContent = `${nm('inputs').split(' ').join(', ')} → ${nm('outputs').split(' ').join(', ')}`;
        $('#eq-go').disabled = false;
        return true;
    } catch (e) { m.className = 'bad'; m.textContent = e.message; $('#eq-go').disabled = true; return false; }
}

// ---- lessons ----------------------------------------------------------------------------------------------------------------------------

async function startLesson(i) {
    const l = LESSONS[i];
    S.lesson = { i, k: -1, met: false };
    if (await openSource(l.circuit)) lessonStep(0); else S.lesson = null;
}
async function lessonStep(k) {
    const L = S.lesson, l = LESSONS[L.i];
    document.querySelectorAll('.pulse').forEach(e => e.classList.remove('pulse'));
    if (k >= l.steps.length) {
        const done = new Set((store.get('done') || '').split(',').filter(Boolean)); done.add(l.id); store.set('done', [...done].join(','));
        const nx = L.i + 1;
        S.lesson = null; $('#coach').hidden = true;
        if (nx < LESSONS.length) startLesson(nx); else sheet('menu');
        return;
    }
    L.k = k; L.met = false;
    const st = l.steps[k];
    if (st.open) { await openSource(st.open); }
    if (S.lesson !== L) return;
    coach();
    if (st.point) document.querySelectorAll(st.point).forEach(e => e.classList.add('pulse'));
}
function coach() {
    const L = S.lesson, el = $('#coach');
    if (!L) { el.hidden = true; return; }
    const l = LESSONS[L.i], st = l.steps[L.k], end = L.k === l.steps.length - 1;
    el.hidden = false;
    el.classList.toggle('done', L.met || !st.until);
    el.innerHTML = `<h4><span>${esc(l.title)} · ${L.k + 1}/${l.steps.length}</span><button data-quit>Leave</button></h4><p>${st.say.replace(/\{([^}]+)\}/g, (_, k) => kbd(k))}</p><div class="foot"><span class="todo">${st.until ? (L.met ? st.yes || 'Done.' : st.todo || 'Try it') : ''}</span>${!st.until || L.met ? `<button class="go" data-go>${end ? (L.i < LESSONS.length - 1 ? 'Next lesson' : 'Finish') : 'Next'} ↵</button>` : `<button data-go style="opacity:.7">Skip</button>`}</div>`;
}
function emit(type, data = {}) {
    const L = S.lesson;
    if (!L || L.k < 0) return;
    const st = LESSONS[L.i].steps[L.k];
    if (L.met || !st || !st.until) return;
    const B = S.d >= 3 ? beat() : null;
    const G = S.d === 4 && B ? gates(B)[S.q] : null;
    if (st.until({ type, ...data, d: S.d, p: S.p, s: S.s, label: B && B.label, title: (G || B || {}).title || '', applied: !!(B && B.applied), rec: pass().rec, wi: !!S.wi, now: { ands: H.g.nAnds, levels: H.g.depth } })) { L.met = true; coach(); document.querySelectorAll('.pulse').forEach(e => e.classList.remove('pulse')); }
}

// ---- widgets ---------------------------------------------------------------------------------------------------------------------------------

const panel = new Panel($('#panel'), {
    node: (id) => { if (stage.lit !== id) { stage.lit = id; stage.dirty = true; } },
    env: (v) => { stage.simulateLens(v); if (v) emit('tried'); },
    pick: (i) => choose(i),
});
const timeline = new Strip($('#strip'), {
    pass: (i) => { stop(); if (S.wi) leaveWhatIf(true); nav(() => i === S.p && S.d === 1 ? replay(i) : toPass(i)); },
    step: (i, drag) => { stop(); nav(async () => { S.want = Math.max(2, drag ? 2 : S.want); await go({ s: i, d: S.want }, { still: !!drag || Math.abs(i - S.s) > 1 }); }); },
    beat: (i) => { stop(); nav(async () => { S.b = i; S.q = 0; S.pick = null; S.d = 3; show(); }); },
    gate: (i) => { stop(); nav(async () => { S.q = i; show(); }); },
    level: (d) => { stop(); toLevel(d); },
    all: toggleAll,
});

function toggleAll() {
    if (S.d < 2 || S.wi) return;
    if (!pass().commits.length) { toast('Nothing changed here, so all gates are shown'); return; }
    nav(async () => {
        const v = steps()[S.s].visit;
        S.all = !S.all;
        let i = steps().findIndex(x => x.visit >= v);
        if (i < 0) i = steps().length - 1;
        await go({ s: i, d: S.d === 4 ? 3 : S.d }, { still: true });
    });
}

// ---- mouse ------------------------------------------------------------------------------------------------------------------------------------------

const cv = $('#stage');
let drag = null;
cv.addEventListener('pointerdown', (e) => {
    if (!S.open || e.button > 1) return;
    cv.setPointerCapture(e.pointerId);
    const id = stage.pick(e.clientX, e.clientY);
    const b = id !== null && stage.cam.z > 0.55 ? stage.vis.get(id) : null;
    drag = { x: e.clientX, y: e.clientY, id, b, moved: false, t: performance.now(), vx: 0, vy: 0 };
    stage.fling(0, 0);
});
cv.addEventListener('pointermove', (e) => {
    if (!S.open) return;
    if (!drag) {
        const id = stage.pick(e.clientX, e.clientY);
        if (id !== stage.hover) { stage.hover = id; cv.classList.toggle('point', id !== null); cones(); }
        return;
    }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    if (drag.b) {
        // pick a gate up: it follows the pointer and springs home when let go
        const w = stage.toWorld(e.clientX, e.clientY);
        drag.b.held = true; drag.b.x = w.x; drag.b.y = w.y; drag.b.vx = drag.b.vy = 0;
        stage.dirty = true;
    } else {
        const t = performance.now(), dt = Math.max(8, t - drag.t);
        stage.pan(dx, dy);
        drag.vx = drag.vx * 0.5 + dx / dt * 500; drag.vy = drag.vy * 0.5 + dy / dt * 500;
        Object.assign(drag, { x: e.clientX, y: e.clientY, t });
        cv.classList.add('grab');
    }
});
const drop = (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    cv.classList.remove('grab');
    if (d.b) { d.b.held = false; stage.dirty = true; }
    if (d.moved) { if (!d.b && performance.now() - d.t < 50) stage.fling(d.vx, d.vy); return; }
    if (e.type !== 'pointerup') return;
    const n = typeof d.id === 'number' ? H.g.nodes.get(d.id) : null;
    if (n && n.t === 'pi' && !stage.lens) { flipInput(d.id); return; }
    if (S.d === 1 && !S.wi && !S.run) select(n && n.t === 'and' && d.id !== S.sel ? d.id : null);
};
cv.addEventListener('pointerup', drop);
cv.addEventListener('pointercancel', drop);
cv.addEventListener('pointerleave', () => { stage.hover = null; cones(); });
cv.addEventListener('dblclick', (e) => { if (stage.pick(e.clientX, e.clientY) === null) fit(); });
cv.addEventListener('wheel', (e) => { e.preventDefault(); if (S.open) stage.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016))); }, { passive: false });
function fit() { stage.touched = false; if (stage.lens) { stage.fitLens(); } else stage.fitAll(); }

$('#keys').addEventListener('click', (e) => {
    const k = e.target.closest('[data-key]'), m = e.target.closest('[data-macro]');
    if (k) press(k.dataset.key, e.shiftKey);
    if (m) macro(m.dataset.macro);
});
const macro = (n) => { if (S.open) { select(null); fire(PRESETS[n].split(';').map(t => ({ text: t.trim() }))); } };
document.querySelectorAll('.key[data-key]').forEach(b => { b.addEventListener('pointerenter', () => keyHover(b.dataset.key)); b.addEventListener('pointerleave', () => keyHover(null)); });
$('#btn-cmd').onclick = () => cmdline(true);
$('#circuit').onclick = () => sheet('menu');
$('#t-prev').onclick = () => { S.playing = false; backward(); };
$('#t-next').onclick = () => { S.playing = false; forward(); };
$('#t-play').onclick = () => playPause();
$('#t-in').onclick = () => inside();
$('#t-out').onclick = () => outside();
$('#t-speed').onclick = () => { S.speed = (S.speed + 1) % SPEEDS.length; strip(); };
$('#hints').addEventListener('click', (e) => { if (e.target.closest('[data-take]')) take(); });
$('#node-pop').addEventListener('click', (e) => { const b = e.target.closest('[data-ask]'); if (b) whatIf(b.dataset.ask, S.sel, e.shiftKey); });
$('.tools').addEventListener('click', (e) => {
    const t = e.target.closest('[data-tool]')?.dataset.tool;
    if (t === 'signals') signals(); else if (t === 'critical') critical(); else if (t === 'theme') setTheme(theme === 'dark' ? 'light' : 'dark'); else if (t === 'help') sheet('help');
});
document.addEventListener('click', (e) => { if (e.target.closest('[data-close]') || e.target.classList.contains('sheet')) { if (S.open || !$('#help').hidden) sheet(null); } });
$('#coach').addEventListener('click', (e) => { if (e.target.closest('[data-go]')) lessonStep(S.lesson.k + 1); else if (e.target.closest('[data-quit]')) quitLesson(); });
function quitLesson() { S.lesson = null; coach(); document.querySelectorAll('.pulse').forEach(e => e.classList.remove('pulse')); }
$('#menu').addEventListener('click', (e) => {
    const l = e.target.closest('[data-lesson]'), s = e.target.closest('[data-src]'), g = e.target.closest('[data-gen]');
    if (l) startLesson(Number(l.dataset.lesson));
    else if (s) { quitLesson(); openSource(s.dataset.src); }
    else if (g) {
        const o = g.querySelector('output'), d = e.target.closest('[data-d]');
        if (d) { o.textContent = Math.max(+g.dataset.min, Math.min(+g.dataset.max, +o.textContent + Number(d.dataset.d))); store.set(`gen.${g.dataset.gen}`, o.textContent); }
        else if (e.target.closest('[data-build]')) { quitLesson(); openSource(`gen/${g.dataset.gen}-${o.textContent}`); }
    }
});
$('#eq').value = store.get('eq') || EQ0;
$('#eq').addEventListener('input', checkEq);
$('#eq').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('#eq-go').click(); });
$('#eq-go').onclick = () => { if (checkEq()) { quitLesson(); store.set('eq', $('#eq').value); openSource(`eq:${$('#eq').value}`); } };
$('#eq-rand').onclick = () => { $('#eq').value = randomEquation(); checkEq(); $('#eq-go').click(); };
const openFile = async (f) => { if (f) { quitLesson(); open(f.name, new Uint8Array(await f.arrayBuffer()), f.name.replace(/\.\w+$/, ''), null); } };
$('#file').addEventListener('change', (e) => { openFile(e.target.files[0]); e.target.value = ''; });
addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dragging'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
addEventListener('drop', (e) => { e.preventDefault(); document.body.classList.remove('dragging'); openFile(e.dataTransfer.files[0]); });
const watch = new ResizeObserver(() => measure());
watch.observe($('#dock')); watch.observe($('#coach'));
new ResizeObserver(() => map()).observe($('#map'));
addEventListener('resize', () => { stage.resize(); measure(); if (S.open) { if (!stage.touched) fit(); strip(); map(); } });

// ---- command line -----------------------------------------------------------------------------------------------------------------------------------------

$('#cmds').innerHTML = [...Object.keys(PRESETS).filter(k => !k.includes(' ')), ...Object.keys(COMMANDS)].map(c => `<option value="${c}">`).join('');
function cmdline(on) { $('#cmdline').hidden = !on; if (on) $('#cmd').focus(); else $('#cmd').blur(); }
$('#cmdline').addEventListener('submit', (e) => {
    e.preventDefault();
    let t = $('#cmd').value.trim();
    if (!t || !S.open) { cmdline(false); return; }
    t = t.split(';').map(x => PRESETS[x.trim()] || x).join(';');
    try { fire(parseScript(t).map(c => ({ text: c.text }))); $('#cmd').value = ''; cmdline(false); } catch (err) { toast(err.message, true); }
});
$('#copy-script').onclick = async () => {
    const sc = H.script(), local = sc.some(x => x.only);
    const t = ['strash', ...sc.filter(x => !x.only).map(x => x.text)].join('; ');
    try { await navigator.clipboard.writeText(t); toast(local ? 'Copied, without your single-gate picks: ABC has no command for those' : 'Copied for ABC'); } catch { toast(t); }
};

// ---- keyboard ------------------------------------------------------------------------------------------------------------------------------------------------

function playPause() {
    if (S.run) { finishRun(); return; }
    if (S.d === 1 && !S.wi && !S.playing) { if (S.p === H.passes.length - 1) { nav(() => { replay(S.p); }); return; } }
    S.playing = !S.playing;
    playT = performance.now() - 1e6;
    strip();
}

document.addEventListener('keydown', (e) => {
    const typing = e.target.matches('input, textarea, select');
    if (e.key === 'Escape') {
        if (!$('#cmdline').hidden) cmdline(false);
        else if (!$('#help').hidden || !$('#menu').hidden) { if (S.open) sheet(null); }
        else if (S.wi) nav(async () => { if (S.wi) leaveWhatIf(); });
        else if (S.sel !== null) select(null);
        else if (S.d > 1) toLevel(1);
        else if (S.signals) signals(false);
        else if (S.critical) critical(false);
        return;
    }
    if (typing || e.altKey) return;
    if ((e.ctrlKey || e.metaKey)) { if (e.key.toLowerCase() === 'z') { e.preventDefault(); jumpPass(e.shiftKey ? 1 : -1); } return; }
    if (!$('#menu').hidden || !$('#help').hidden) return;
    const k = e.key.toLowerCase();
    if (e.key === 'Enter') {
        if (e.target.matches('button') && !e.target.matches('#stage')) { if (!S.wi && !S.lesson) return; e.preventDefault(); }
        if (S.lesson && (S.lesson.met || !LESSONS[S.lesson.i].steps[S.lesson.k]?.until)) lessonStep(S.lesson.k + 1);
        else if (S.wi) take();
        return;
    }
    if (k === 'o') { sheet('menu'); return; }
    if (k === '?') { sheet('help'); return; }
    if (k === 't') { setTheme(theme === 'dark' ? 'light' : 'dark'); return; }
    if (!S.open) return;
    if (KEYS[k]) { if (!e.repeat) press(k, e.shiftKey); return; }
    const act = {
        ArrowRight: () => e.shiftKey ? jumpPass(1) : (S.playing = false, forward()),
        ArrowLeft: () => e.shiftKey ? jumpPass(-1) : (S.playing = false, backward()),
        ArrowDown: () => inside(), ArrowUp: () => outside(),
        Home: () => jumpPass(-1e9), End: () => jumpPass(1e9),
        ' ': () => { if (!e.repeat) playPause(); }, Tab: () => flip(e.shiftKey ? -1 : 1),
        '1': () => macro('resyn2'), '2': () => macro('resyn2rs'), '/': () => cmdline(true),
        '-': () => { S.speed = Math.max(0, S.speed - 1); strip(); }, '=': () => { S.speed = Math.min(SPEEDS.length - 1, S.speed + 1); strip(); }, '+': () => { S.speed = Math.min(SPEEDS.length - 1, S.speed + 1); strip(); },
        '0': fit, Backspace: () => jumpPass(-1),
        z: () => jumpPass(-1), x: () => jumpPass(1), a: toggleAll, s: () => signals(), p: () => critical(),
        k: () => { S.K = { 6: 8, 8: 10, 10: 12, 12: 6 }[S.K]; toast(`resub windows: up to ${S.K} inputs`); scoutAhead(); },
    }[e.key.length === 1 ? k : e.key];
    if (act) { if (e.key === 'Tab' && !(S.d >= 3 && beat()?.cands?.length > 1)) return; e.preventDefault(); act(); }
});

// ---- the loop ------------------------------------------------------------------------------------------------------------------------------------------------------

let prevT = performance.now(), playT = 0;
function frame(t) {
    const dt = Math.min(0.05, (t - prevT) / 1000);
    prevT = t;
    if (S.open) {
        tickRun(t);
        if (S.playing && !S.run && !waiting) {
            const B = S.d >= 3 ? beat() : null;
            const read = B ? 900 + ((S.d === 4 ? gates(B)[S.q] : B)?.text.length || 0) * 16 : S.d === 2 ? 650 : 500;
            if (t - playT > read / SPEEDS[S.speed][1]) { playT = t; forward(); }
        }
        tickSignals();
        stage.step(dt);
        if (stage.draw()) placePopover();
    }
    requestAnimationFrame(frame);
}

window.__lab = { S, H, stage, beats, gates, cand, offersHere, idle: () => !waiting && !S.busy && !S.run };
stage.setTheme(theme);
legend(); checkEq(); measure();
document.fonts.load('600 13px "Barlow Semi Condensed"').then(() => { stage.pw = null; stage.dirty = true; });
requestAnimationFrame(frame);

(async () => {
    const h = new URLSearchParams(location.hash.slice(1)), c = h.get('c');
    if (c) {
        let then = null;
        try { if (h.get('s')) then = parseScript(h.get('s')).map(x => ({ text: x.text })); } catch (e) { toast(e.message, true); }
        try { if (await openSource(c, then)) return; } catch (e) { toast(e.message, true); }
    }
    sheet('menu');
})();
