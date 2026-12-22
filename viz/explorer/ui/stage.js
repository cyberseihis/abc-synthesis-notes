// The canvas: the circuit, the lens that pulls one subcircuit out of it, the
// camera, and motion. Every gate is a small spring-driven body with a home in
// the circuit's layout; opening a lens gives the gates it needs a second
// place to be, next to the alternative under discussion, and closing it sends
// them home again.

import { place, GAP } from './layout.js';

const R = 13;                         // gate radius, world units
const TAU = Math.PI * 2;
const now = () => performance.now();

export const THEMES = {
    light: {
        bg: '#edf0f2', dot: '#d3d9de', ink: '#16202b', soft: '#5d6976', wire: '#a4afba', wireDim: '#dde2e6',
        gate: '#ffffff', gateEdge: '#73808e', gateDim: '#e6eaed', edgeDim: '#ced5db', pi: '#d5dde4', piText: '#16202b', out: '#5d6976',
        leaf: '#1c64d9', leafFill: '#d6e5fd', freed: '#d42f41', freedFill: '#fcdde0', paid: '#0d8a57', paidText: '#ffffff', free: '#0d8a57',
        helper: '#7a45d6', helperFill: '#e9dffc', on: '#e08a00', onFill: '#ffe2ad', hot: '#0d8a57', hotGlow: 'rgba(13,138,87,.20)', root: '#16202b', rootText: '#ffffff', late: '#d9660a',
    },
    dark: {
        bg: '#13171c', dot: '#232a32', ink: '#e9eef3', soft: '#8b98a6', wire: '#4c5866', wireDim: '#20262d',
        gate: '#1d242c', gateEdge: '#8d9baa', gateDim: '#191f25', edgeDim: '#2b333c', pi: '#2b3641', piText: '#dbe3ea', out: '#8b98a6',
        leaf: '#69acff', leafFill: '#17325a', freed: '#ff6f7c', freedFill: '#4a1f29', paid: '#33c98a', paidText: '#06150e', free: '#33c98a',
        helper: '#b795ff', helperFill: '#33265c', on: '#ffbe3d', onFill: '#4d3a10', hot: '#33c98a', hotGlow: 'rgba(51,201,138,.22)', root: '#e9eef3', rootText: '#13171c', late: '#ff9a4d',
    },
};

const FONT = '"Barlow Semi Condensed", "Arial Narrow", system-ui, sans-serif';

export class Stage {
    constructor(canvas) {
        this.cv = canvas;
        this.ctx = canvas.getContext('2d');
        this.C = THEMES.light;
        this.cam = { x: 0, y: 0, z: 1, tx: 0, ty: 0, tz: 1, vx: 0, vy: 0 };
        this.inset = { l: 90, r: 370, t: 64, b: 130 };
        this.vis = new Map();        // key -> body (uids, and 'g0', 'o1' ... for ghosts)
        this.home = null;            // { pos, via, dx } of the whole circuit
        this.lens = null;            // see setLens
        this.marks = new Map();      // uid -> 'new' | 'leaf' | 'freed' | 'root'
        this.scars = [];             // where gates were removed by the last change
        this.falling = [];
        this.tags = [];              // numbers floating up from a change
        this.spots = null;           // uid -> gain a pass would make there
        this.hover = null;
        this.cones = null;
        this.selected = null;
        this.values = null;          // uid -> 0/1 when signals are shown
        this.critical = null;
        this.lit = null;             // key currently pointed at from the panel
        this.touched = false;        // the user has steered the camera since the last framing
        this.calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
        this.dirty = true;
        this.stale = false;          // layout out of date
        this.lastLayout = 0;
        this.resize();
    }

    setTheme(name) { this.C = THEMES[name]; this.dirty = true; }

    resize() {
        const r = this.cv.getBoundingClientRect();
        this.dpr = Math.min(2, window.devicePixelRatio || 1);
        this.W = Math.max(1, r.width); this.H = Math.max(1, r.height);
        this.cv.width = Math.round(this.W * this.dpr);
        this.cv.height = Math.round(this.H * this.dpr);
        this.dirty = true;
    }

    // ---- the circuit -----------------------------------------------------------------

    body(x, y, o = {}) { return { x, y, vx: 0, vy: 0, tx: x, ty: y, a: 0, ta: 1, s: 0.3, vs: 0, wait: 0, ...o }; }

    setGraph(g) {
        this.g = g;
        this.vis.clear();
        this.home = null;
        this.lens = null; this.lensL = null;
        this.marks = new Map(); this.scars = []; this.falling = []; this.tags = [];
        this.hover = this.selected = this.cones = null;
        this.relayout(true);
        const t = now();
        for (const [k, v] of this.vis) { v.x = v.tx; v.y = v.ty; v.wait = this.calm ? 0 : t + (this.home.pos.get(k)?.col || 0) * Math.min(60, 700 / this.home.cols); }
    }

    // a circuit's edits, animated (quiet: only keep the books)
    hooks({ quiet = false } = {}) {
        return {
            add: (id) => {
                const n = this.g.nodes.get(id);
                const p = [n.f0 >> 1, n.f1 >> 1].map(f => this.vis.get(f)).filter(Boolean);
                const x = p.length ? Math.max(...p.map(v => v.tx)) + 40 : 0, y = p.length ? p.reduce((s, v) => s + v.ty, 0) / p.length : 0;
                const old = this.vis.get(id);
                this.vis.set(id, old || this.body(x, y, quiet ? { a: 1, s: 1 } : {}));
                this.stale = this.dirty = true;
            },
            remove: (id) => {
                const v = this.vis.get(id);
                if (v && !quiet && !this.calm && this.falling.length < 80) this.falling.push({ x: v.x, y: v.y, vx: (Math.random() - 0.3) * 50, vy: -60 - Math.random() * 60, t0: now(), id });
                this.vis.delete(id);
                this.stale = this.dirty = true;
            },
            rewire: () => { this.stale = this.dirty = true; },
        };
    }

    relayout(full = false) {
        const g = this.g;
        if (!g) return;
        const nodes = [];
        for (const n of g.nodes.values()) {
            if (n.t === 'const') continue;
            nodes.push({ k: n.id, in: n.t === 'and' ? [n.f0 >> 1, n.f1 >> 1].filter(f => f !== 0) : [] });
        }
        // gates the last change removed keep their seats while we look at it
        const seats = !full && this.home ? this.scars : [];
        const was = new Map([...seats].map(s => [`x${s.id}`, s.y]));
        for (const s of seats) nodes.push({ k: `x${s.id}`, in: [], min: s.col });
        const v = this.view();
        const keep = full || !this.home ? null : new Map([...[...this.home.pos].map(([k, p]) => [k, p.y]), ...was]);
        const L = place({ nodes, keep, aspect: v.w / v.h * 0.95, pins: 20, dx: keep ? this.home.dx : null, stretch: keep ? 1 : 1.6 });
        // outputs: labels in the last column, in order of their drivers
        const outs = g.pos.map((l, i) => ({ i, l, y: l >= 0 ? (L.pos.get(l >> 1)?.y ?? 0) : 0 })).filter(o => o.l >= 0).sort((a, b) => a.y - b.y || a.i - b.i);
        let y = -Infinity;
        L.outs = new Map();
        for (const o of outs) { y = Math.max(o.y, y + 17); L.outs.set(o.i, y); }
        const mean = outs.reduce((s, o) => s + L.outs.get(o.i) - o.y, 0) / Math.max(1, outs.length);
        for (const o of outs) L.outs.set(o.i, L.outs.get(o.i) - mean);
        for (const s of seats) { const k = `x${s.id}`, p = L.pos.get(k); if (p) { s.x = p.x; s.y = p.y; } L.pos.delete(k); L.via.delete(k); }
        this.home = L;
        for (const [k, p] of L.pos) {
            let b = this.vis.get(k);
            if (!b) this.vis.set(k, b = this.body(p.x, p.y));
            b.hx = p.x; b.hy = p.y;
        }
        this.retarget();
        this.stale = false;
        this.lastLayout = now();
        this.dirty = true;
    }

    retarget() {
        for (const [k, b] of this.vis) {
            const p = this.lensL && this.lensL.pos.get(k);
            b.tx = p ? p.x : b.hx ?? b.x;
            b.ty = p ? p.y : b.hy ?? b.y;
        }
    }

    // ---- the lens ---------------------------------------------------------------------

    // See story.js for what a lens holds. `after`: the swap has happened; show
    // the new logic where its sketch was.
    setLens(lens, { after = null } = {}) {
        const g = this.g;
        const prev = this.lens;
        this.tags = [];
        if (!lens) {
            if (!prev) return;
            this.lens = this.lensL = null;
            for (const k of [...this.vis.keys()]) if (typeof k === 'string') this.vis.delete(k);
            this.retarget();
            this.dirty = true;
            return;
        }
        const nodes = new Map();      // key -> { k, in, lane, cls }
        const root = after ? after.root : lens.root;
        const leaves = (lens.leaves || []).filter(l => g.nodes.has(l) && l !== 0);
        const isLeaf = new Set(leaves);
        const addReal = (k, cls, lane = 0) => { if (g.nodes.has(k) && k !== 0 && !nodes.has(k)) nodes.set(k, { k, in: [], lane, cls }); };
        for (const l of leaves) addReal(l, 'leaf', 1);
        let gates = null;
        if (root && lens.leaves) gates = g.cone(root, lens.leaves, 160);
        if (root && !gates) {
            // no window given: a neighbourhood of the gate
            gates = [];
            const seen = new Set();
            let ring = [root, lens.twin].filter(x => x && g.nodes.has(x));
            const depth = lens.depth || 2;
            for (let d = 0; d <= depth && gates.length < 60; d++) {
                const nx = [];
                for (const x of ring) { if (seen.has(x)) continue; seen.add(x); gates.push(x); const n = g.nodes.get(x); if (n.t === 'and') nx.push(n.f0 >> 1, n.f1 >> 1); }
                ring = nx;
            }
        }
        const freed = new Set(after ? [] : lens.freed || []);
        const chain = new Set(after ? [] : lens.chain || []);
        const fresh = new Set(after ? after.fresh : []);
        for (const x of gates || []) addReal(x, x === root ? 'root' : freed.has(x) ? 'freed' : fresh.has(x) ? 'new' : chain.has(x) ? 'chain' : 'cone');
        if (after && root && !(gates || []).includes(root)) addReal(root, 'root');
        for (const h of after ? [] : lens.helpers || []) addReal(h, 'helper', 1);
        if (lens.twin && nodes.has(lens.twin)) nodes.get(lens.twin).cls = 'helper';
        for (const n of nodes.values()) {
            const m = g.nodes.get(n.k);
            if (m.t === 'and' && !isLeaf.has(n.k)) n.in = [m.f0 >> 1, m.f1 >> 1].filter(f => nodes.has(f));
        }
        // gates that are already gone, for looking back at a change
        const gone = lens.gone || [];
        for (const x of gone) nodes.set(`x${x.id}`, { k: `x${x.id}`, in: [], lane: 0, cls: 'gone', lits: x.in });
        for (const x of gone) nodes.get(`x${x.id}`).in = x.in.map(l => nodes.has(`x${l >> 1}`) ? `x${l >> 1}` : l >> 1).filter(k => nodes.has(k));
        if (gone.length) for (const m of nodes.values()) if (m.cls === 'new' || m.cls === 'root') m.lane = 2;
        // the alternative
        const ghost = after ? null : lens.ghost;
        const wires = [];
        if (ghost) {
            const key = (r) => r.g !== undefined ? `g${r.g}` : r.n;
            const need = (r) => { if (r.g === undefined && r.n !== 0) addReal(r.n, isLeaf.has(r.n) ? 'leaf' : 'helper', 1); };
            const upTo = lens.upTo ?? ghost.gates.length - 1;
            ghost.gates.forEach((q, i) => {
                q.in.forEach(need);
                nodes.set(`g${i}`, { k: `g${i}`, in: q.in.map(key).filter(k => k !== 0), lane: 2, cls: i > upTo ? 'wait' : q.st === 'reuse' ? 'reuse' : q.rewired ? 'moved' : q.st, ghost: q, i });
            });
            if (ghost.out && root) {
                need(ghost.out);
                const k = key(ghost.out);
                nodes.set('o1', { k: 'o1', in: k === 0 ? [] : [k], lane: 2, cls: 'end', text: k === 0 ? `always ${ghost.out.c}` : 'instead', c: ghost.out.c, wait: upTo < ghost.gates.length - 1 });
            }
        }
        if (root && (ghost || after)) nodes.set('o0', { k: 'o0', in: [root], lane: 0, cls: 'end', text: after ? 'same output' : 'now', c: after ? after.c : 0 });
        if (nodes.has('o0') || nodes.has('o1')) {
            const col = new Map();
            const depth = (k) => { if (col.has(k)) return col.get(k); col.set(k, 0); const n = nodes.get(k); const d = n.in.length ? 1 + Math.max(...n.in.map(x => nodes.has(x) ? depth(x) : 0)) : 0; col.set(k, d); return d; };
            const m = Math.max(...['o0', 'o1'].filter(k => nodes.has(k)).map(depth));
            for (const k of ['o0', 'o1']) if (nodes.has(k)) nodes.get(k).min = m;
        }
        void wires;
        const v = this.view();
        const L = place({ nodes: [...nodes.values()], aspect: Math.min(1.9, v.w / v.h), pins: 0, dy: 46, stretch: 1.35 });
        // keep the lens where its gates live, or where the previous one was
        let ox = 0, oy = 0, c = 0;
        if (prev && prev.root === lens.root && this.lensL) { ox = this.lensL.ox; oy = this.lensL.oy; }
        else {
            for (const n of nodes.values()) { const p = this.home.pos.get(n.k); if (p) { ox += p.x; oy += p.y; c++; } }
            ox /= c || 1; oy /= c || 1;
        }
        const mx = (L.cols - 1) * L.dx / 2;
        for (const p of L.pos.values()) { p.x += ox - mx; p.y += oy; }
        for (const [k, a] of L.via) L.via.set(k, a.map(y => y + oy));
        L.ox = ox; L.oy = oy; L.x0 = ox - mx;
        // sketched gates turn into real ones on the spot
        const spots = after && prev && prev.ghost ? this.resolveGhost(prev.ghost) : null;
        if (spots) for (const [uid, k] of spots) { const from = this.vis.get(k), to = this.vis.get(uid); if (from && to) { to.x = from.x; to.y = from.y; to.a = 1; to.s = Math.max(to.s, 0.9); to.vs = 6; } }
        this.lens = { ...lens, root, nodes, after: !!after, fresh, at: lens.root };
        this.lensL = L;
        for (const k of [...this.vis.keys()]) if (typeof k === 'string' && !nodes.has(k)) this.vis.delete(k);
        for (const n of nodes.values()) {
            const p = L.pos.get(n.k);
            let b = this.vis.get(n.k);
            if (!b) {
                b = this.body(p.x - 26, p.y, { a: 0, s: 0.4 });
                if (n.ghost && !this.calm) b.wait = now() + Math.min(500, 70 * n.i);
                this.vis.set(n.k, b);
            }
        }
        this.retarget();
        this.dirty = true;
    }

    // real gate for each sketched one, by structure: [uid, ghost key]
    resolveGhost(ghost) {
        const g = this.g, fo = g.fanouts(), out = [], lits = [];
        const at = (r) => r.g !== undefined ? (lits[r.g] === undefined ? undefined : lits[r.g] ^ r.c) : (r.n << 1) | r.c;
        ghost.gates.forEach((q, i) => {
            const a = at(q.in[0]), b = at(q.in[1]);
            if (a === undefined || b === undefined) return;
            const hit = (fo.get(a >> 1) || []).find(id => { const n = g.nodes.get(id); return (n.f0 === a && n.f1 === b) || (n.f0 === b && n.f1 === a); });
            if (hit !== undefined) { lits[i] = hit << 1; out.push([hit, `g${i}`]); }
        });
        return out;
    }

    // ---- camera --------------------------------------------------------------------------

    view() {
        const i = this.inset;
        const w = Math.max(200, this.W - i.l - i.r), h = Math.max(160, this.H - i.t - i.b);
        return { cx: i.l + w / 2, cy: i.t + h / 2, w, h };
    }
    toWorld(sx, sy) { const v = this.view(), c = this.cam; return { x: (sx - v.cx) / c.z + c.x, y: (sy - v.cy) / c.z + c.y }; }
    toScreen(x, y) { const v = this.view(), c = this.cam; return { x: (x - c.x) * c.z + v.cx, y: (y - c.y) * c.z + v.cy }; }

    boundsOf(keys, L = null) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const k of keys) {
            const p = L ? L.pos.get(k) : this.vis.has(k) ? { x: this.vis.get(k).tx, y: this.vis.get(k).ty } : null;
            if (!p) continue;
            x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
        }
        return x0 === Infinity ? null : { x0, y0, x1, y1 };
    }
    homeBounds() {
        const b = this.boundsOf(this.home.pos.keys(), this.home) || { x0: 0, y0: 0, x1: 1, y1: 1 };
        for (const y of this.home.outs.values()) { b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y); }
        return { x0: b.x0 - 80, x1: this.home.cols * this.home.dx + 60, y0: b.y0 - 30, y1: b.y1 + 30 };
    }
    lensBounds() { const b = this.boundsOf(this.lens.nodes.keys(), this.lensL); return { x0: b.x0 - 90, x1: b.x1 + (this.lens.after ? 120 : 80), y0: b.y0 - 50, y1: b.y1 + 50 }; }

    frame(b, { max = 2.1, min = 0, snap = false } = {}) {
        const v = this.view(), c = this.cam;
        c.tz = Math.max(min, Math.min(max, v.w / (b.x1 - b.x0), v.h / (b.y1 - b.y0)));
        c.tx = (b.x0 + b.x1) / 2; c.ty = (b.y0 + b.y1) / 2;
        c.vx = c.vy = 0;
        if (snap || this.calm) { c.x = c.tx; c.y = c.ty; c.z = c.tz; }
        this.touched = false;
        this.dirty = true;
    }
    inView(b) {
        const v = this.view(), c = this.cam;
        return Math.abs((b.x0 + b.x1) / 2 - c.tx) + (b.x1 - b.x0) / 2 <= v.w / 2 / c.tz * 1.04 && Math.abs((b.y0 + b.y1) / 2 - c.ty) + (b.y1 - b.y0) / 2 <= v.h / 2 / c.tz * 1.04;
    }
    fitAll(o) { this.frame(this.homeBounds(), o); }
    fitLens() {
        const b = this.lensBounds();
        if (this.touched && this.inView(b)) return;
        this.frame(b, { max: 2 });
    }
    // bring some gates into comfortable view without zooming more than needed
    fitKeys(keys) {
        const b = this.boundsOf(keys);
        if (!b) return;
        const p = 110;
        const box = { x0: b.x0 - p, x1: b.x1 + p, y0: b.y0 - p, y1: b.y1 + p };
        if (this.touched && this.inView(box)) return;
        const all = this.homeBounds(), v = this.view();
        const zAll = Math.min(v.w / (all.x1 - all.x0), v.h / (all.y1 - all.y0));
        if (zAll > 0.72) { this.fitAll(); return; }
        this.frame(box, { max: 1.25 });
    }
    zoomAt(sx, sy, f) {
        const v = this.view(), c = this.cam, w = this.toWorld(sx, sy);
        c.tz = Math.max(0.02, Math.min(6, c.tz * f));
        c.tx = w.x - (sx - v.cx) / c.tz; c.ty = w.y - (sy - v.cy) / c.tz;
        c.vx = c.vy = 0;
        this.touched = this.dirty = true;
    }
    pan(dx, dy) { const c = this.cam; c.tx -= dx / c.z; c.ty -= dy / c.z; c.x = c.tx; c.y = c.ty; this.touched = this.dirty = true; }
    fling(vx, vy) { this.cam.vx = vx; this.cam.vy = vy; this.dirty = true; }

    pick(sx, sy) {
        const w = this.toWorld(sx, sy), z = this.cam.z;
        let best = null, bd = Math.max(R + 5, 9 / z) ** 2;
        for (const [k, b] of this.vis) {
            if (this.lens ? !this.lens.nodes.has(k) : typeof k === 'string') continue;
            if (k === 0 || (typeof k === 'string' && k[0] === 'o')) continue;
            const n = this.g.nodes.get(k);
            let dx = b.x - w.x;
            if (n && n.t === 'pi' && z > 0.45 && dx > 0) dx = Math.max(0, dx - this.piWidth(n.name));
            const d = dx * dx + (b.y - w.y) ** 2;
            if (d < bd) { bd = d; best = k; }
        }
        return best;
    }

    // ---- motion ----------------------------------------------------------------------------

    step(dt) {
        const t = now(), c = this.cam;
        if (this.stale && t - this.lastLayout > (this.g.nodes.size > 1200 ? 110 : 30)) this.relayout(false);
        let moving = false;
        const n = Math.max(1, Math.ceil(dt / 0.012)), h = dt / n;
        for (const [k, b] of this.vis) {
            if (b.wait) { if (t < b.wait) { moving = true; continue; } b.wait = 0; }
            if (b.held) { moving = true; continue; }
            if (this.calm) { b.x = b.tx; b.y = b.ty; b.s = 1; b.a = b.ta; continue; }
            const dx = b.tx - b.x, dy = b.ty - b.y;
            if (Math.abs(dx) + Math.abs(dy) + Math.abs(b.vx) + Math.abs(b.vy) > 0.15) {
                for (let i = 0; i < n; i++) {
                    b.vx += ((b.tx - b.x) * 190 - b.vx * 24) * h; b.vy += ((b.ty - b.y) * 190 - b.vy * 24) * h;
                    b.x += b.vx * h; b.y += b.vy * h;
                }
                moving = true;
            } else { b.x = b.tx; b.y = b.ty; b.vx = b.vy = 0; }
            if (Math.abs(1 - b.s) + Math.abs(b.vs) > 0.004) {
                for (let i = 0; i < n; i++) { b.vs += ((1 - b.s) * 420 - b.vs * 24) * h; b.s += b.vs * h; }
                moving = true;
            } else { b.s = 1; b.vs = 0; }
            if (Math.abs(b.ta - b.a) > 0.01) { b.a += (b.ta - b.a) * (1 - Math.exp(-dt * 16)); moving = true; } else b.a = b.ta;
            void k;
        }
        for (const L of [this.home, this.lensL]) if (L) {
            // wires follow their routes with the same feel
            const key = L === this.home ? 'viaNow' : 'viaLens';
            const cur = this[key] || (this[key] = new Map());
            for (const [k, a] of L.via) {
                let q = cur.get(k);
                if (!q || q.length !== a.length) { cur.set(k, a.slice()); moving = true; continue; }
                const e = 1 - Math.exp(-dt * 13);
                for (let i = 0; i < a.length; i++) { const d = a[i] - q[i]; if (Math.abs(d) > 0.2) { q[i] += this.calm ? d : d * e; moving = true; } else q[i] = a[i]; }
            }
            if (cur.size > L.via.size) for (const k of cur.keys()) if (!L.via.has(k)) cur.delete(k);
        }
        if (Math.abs(c.vx) + Math.abs(c.vy) > 4) {
            c.tx -= c.vx * dt / c.z; c.ty -= c.vy * dt / c.z; c.x = c.tx; c.y = c.ty;
            const f = Math.exp(-dt * 5); c.vx *= f; c.vy *= f; moving = true;
        }
        const e = 1 - Math.exp(-dt * 11);
        if (Math.abs(c.tx - c.x) * c.z + Math.abs(c.ty - c.y) * c.z > 0.25 || Math.abs(c.tz / c.z - 1) > 0.001) {
            c.x += (c.tx - c.x) * e; c.y += (c.ty - c.y) * e; c.z *= Math.pow(c.tz / c.z, e); moving = true;
        } else { c.x = c.tx; c.y = c.ty; c.z = c.tz; }
        for (const f of this.falling) { f.vy += 900 * dt; f.x += f.vx * dt; f.y += f.vy * dt; }
        this.falling = this.falling.filter(f => t - f.t0 < 650);
        this.tags = this.tags.filter(f => t - f.t0 < 1100);
        if (this.falling.length || this.tags.length || this.stale || (this.spots && this.spots.size)) moving = true;
        if (moving) this.dirty = true;
        return moving;
    }

    // ---- drawing ------------------------------------------------------------------------------

    piWidth(name) {
        this.pw = this.pw || new Map();
        let w = this.pw.get(name);
        if (w === undefined) {
            this.ctx.save(); this.ctx.font = `600 13px ${FONT}`;
            w = Math.max(20, this.ctx.measureText(short(name)).width + 14);
            this.ctx.restore();
            this.pw.set(name, w);
        }
        return w;
    }

    // wire from body u through its route to the input side of gate v
    trace(p, u, v, L, via, fromCol, toCol, slot, straight, uw = 0) {
        const x0 = u.x + R + uw, y0 = u.y, x1 = v.x - R, y1 = v.y + slot;
        p.moveTo(x0, y0);
        let px = x0, py = y0;
        const go = (x, y) => {
            if (straight || Math.abs(y - py) < 0.5) p.lineTo(x, y);
            else { const m = Math.min(Math.abs(x - px) * 0.5, 70); p.bezierCurveTo(px + m, py, x - m, y, x, y); }
            px = x; py = y;
        };
        if (via) {
            const base = L.x0 || 0;
            for (let l = fromCol + 1; l < toCol; l++) {
                const y = via[l - fromCol - 1];
                if (y === undefined) break;
                const x = base + l * L.dx;
                // run level past the column, turn between columns
                go(x - 18, y); go(x + 18, y);
            }
        }
        go(x1, y1);
    }

    draw() {
        if (!this.dirty || !this.g || !this.home) return false;
        this.dirty = false;
        const { ctx, C, g, cam } = this;
        const v = this.view(), z = cam.z, t = now();
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        ctx.fillStyle = C.bg; ctx.fillRect(0, 0, this.W, this.H);
        this.grid();
        ctx.setTransform(this.dpr * z, 0, 0, this.dpr * z, this.dpr * (v.cx - cam.x * z), this.dpr * (v.cy - cam.y * z));
        const a = this.toWorld(-60, -60), b = this.toWorld(this.W + 60, this.H + 60);
        this.clip = { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
        const lens = this.lens;
        this.drawCircuit(!!lens, t);
        if (lens) this.drawLens(t);
        for (const f of this.falling) {
            const p = (t - f.t0) / 650;
            ctx.globalAlpha = 1 - p;
            this.gate(f.x, f.y, 1 - p * 0.35, C.freedFill, C.freed, 1.6);
        }
        ctx.globalAlpha = 1;
        for (const f of this.tags) {
            const p = (t - f.t0) / 1100;
            ctx.globalAlpha = Math.min(1, (1 - p) * 2);
            ctx.fillStyle = f.color; ctx.textAlign = 'center';
            const s = Math.max(17, 15 / z);
            ctx.font = `700 ${s}px ${FONT}`;
            ctx.fillText(f.text, f.x, f.y - R - 6 - (1 - Math.pow(1 - p, 3)) * 22 / Math.min(1, z));
        }
        ctx.globalAlpha = 1; ctx.textAlign = 'left';
        return true;
    }

    grid() {
        const { ctx, C, cam } = this;
        let s = GAP.y;
        while (s * cam.z < 26) s *= 2;
        const o = this.toScreen(0, 0), d = s * cam.z;
        ctx.fillStyle = C.dot;
        for (let x = ((o.x % d) + d) % d; x < this.W; x += d) for (let y = ((o.y % d) + d) % d; y < this.H; y += d) ctx.fillRect(x - 0.8, y - 0.8, 1.6, 1.6);
    }

    gate(x, y, s, fill, edge, w = 1.4, dash = null) {
        const { ctx } = this, r = R * s;
        ctx.beginPath();
        ctx.moveTo(x - r, y - r); ctx.lineTo(x, y - r);
        ctx.arc(x, y, r, -Math.PI / 2, Math.PI / 2);
        ctx.lineTo(x - r, y + r); ctx.closePath();
        if (fill) { ctx.fillStyle = fill; ctx.fill(); }
        if (edge) { ctx.strokeStyle = edge; ctx.lineWidth = w; if (dash) ctx.setLineDash(dash); ctx.stroke(); if (dash) ctx.setLineDash([]); }
    }

    label(text, x, y, color, size = 12, align = 'center', weight = 600) {
        const { ctx } = this;
        ctx.font = `${weight} ${size}px ${FONT}`; ctx.fillStyle = color; ctx.textAlign = align;
        ctx.fillText(text, x, y + size * 0.35);
        ctx.textAlign = 'left';
    }

    pi(b, n, fill, edge, text, on, w) {
        const { ctx, C } = this;
        const pw = this.piWidth(n.name);
        ctx.beginPath(); ctx.roundRect(b.x - pw + R, b.y - 11, pw, 22, 5);
        ctx.fillStyle = fill; ctx.fill();
        if (edge) { ctx.strokeStyle = edge; ctx.lineWidth = w; ctx.stroke(); }
        this.label(short(n.name), b.x + R - 7, b.y, text, 13, 'right');
        if (on !== null && on !== undefined) this.label(String(on), b.x + R - pw - 5, b.y, on ? C.on : C.soft, 13, 'right', 700);
    }

    // y offsets of a gate's two inputs: upper wire to the upper pin
    slots(v, u0, u1) { return u0 && u1 && u0.y > u1.y ? [5, -5] : [-5, 5]; }

    drawCircuit(dim, t) {
        const { ctx, C, g, cam, home, clip } = this;
        const z = cam.z, px = R * z;
        const tiny = px < 2.6, full = px > 6.5;
        const lensNodes = this.lens && this.lens.nodes;
        const cones = !dim && this.cones, vals = !dim && this.values, crit = !dim && this.critical;
        const marks = dim ? null : this.marks;
        const quiet = !dim && (marks.size > 0 || !!cones || !!this.spots || !!crit);
        const via = this.viaNow || home.via;
        // wires, batched by look
        const sets = { base: new Path2D(), on: new Path2D(), inn: new Path2D(), out: new Path2D(), crit: new Path2D(), fresh: new Path2D() };
        const lv = crit ? g.levels() : null;
        const bubbles = [];
        for (const n of g.nodes.values()) {
            if (n.t !== 'and') continue;
            const b = this.vis.get(n.id);
            if (!b || b.wait || (lensNodes && lensNodes.has(n.id))) continue;
            const us = [this.vis.get(n.f0 >> 1), this.vis.get(n.f1 >> 1)];
            const sl = this.slots(b, us[0], us[1]);
            const col = home.pos.get(n.id)?.col ?? 0;
            for (let i = 0; i < 2; i++) {
                const l = i ? n.f1 : n.f0, s = l >> 1, u = us[i];
                if (!u || s === 0 || u.wait || (lensNodes && lensNodes.has(s))) continue;
                if (Math.max(u.x, b.x) < clip.x0 || Math.min(u.x, b.x) > clip.x1) continue;
                const route = via.get(s);
                if (!route && (Math.max(u.y, b.y) < clip.y0 || Math.min(u.y, b.y) > clip.y1)) continue;
                let k = 'base';
                if (vals) { if (vals.get(s)) k = 'on'; }
                else if (cones) { if (cones.in.has(n.id)) k = 'inn'; else if (cones.out.has(s)) k = 'out'; }
                else if (crit) { if (crit.has(n.id) && crit.has(s) && lv.get(s) === lv.get(n.id) - 1) k = 'crit'; }
                else if (marks && marks.get(n.id) === 'new') k = 'fresh';
                this.trace(sets[k], u, b, home, route, home.pos.get(s)?.col ?? 0, col, tiny ? 0 : sl[i], tiny);
                if ((l & 1) && full && !dim) bubbles.push(b.x - R - 3.4, b.y + sl[i], k);
            }
        }
        // outputs
        const ox = home.cols * home.dx;
        const outW = !tiny || g.pos.length < 200;
        if (outW) g.pos.forEach((l, i) => {
            if (l < 0) return;
            const u = this.vis.get(l >> 1), y = home.outs.get(i);
            if (!u || u.wait || y === undefined || (l >> 1) === 0 || (lensNodes && lensNodes.has(l >> 1))) return;
            const k = vals ? (vals.get(l >> 1) ? 'on' : 'base') : cones && cones.out.has(l >> 1) ? 'out' : crit && crit.has(l >> 1) && lv.get(l >> 1) === g.depth ? 'crit' : 'base';
            this.trace(sets[k], u, { x: ox, y }, home, null, 0, 0, 0, tiny);
        });
        const lw = Math.max(1.3, 0.9 / z);
        ctx.lineJoin = 'round';
        ctx.lineWidth = lw; ctx.strokeStyle = dim ? C.wireDim : quiet ? mix(C.wire, C.bg, 0.45) : C.wire; 
        if (tiny && g.nodes.size > 700) ctx.globalAlpha = 0.45;
        ctx.stroke(sets.base); ctx.globalAlpha = 1;
        ctx.lineWidth = Math.max(2.4, 1.8 / z);
        for (const [k, c] of [['inn', C.leaf], ['out', C.helper], ['crit', C.late], ['fresh', C.paid], ['on', C.on]]) { ctx.strokeStyle = c; ctx.stroke(sets[k]); }
        // inverters: a dot at the gate's input
        for (let i = 0; i < bubbles.length; i += 3) {
            const k = bubbles[i + 2];
            ctx.beginPath(); ctx.arc(bubbles[i], bubbles[i + 1], 3.2, 0, TAU);
            ctx.fillStyle = C.bg; ctx.fill();
            ctx.lineWidth = 1.5; ctx.strokeStyle = { base: quiet ? C.wire : C.soft, inn: C.leaf, out: C.helper, crit: C.late, fresh: C.paid, on: C.on }[k]; ctx.stroke();
        }
        if (outW && !dim) g.pos.forEach((l, i) => {
            const y = home.outs.get(i);
            if (l < 0 || y === undefined || y < clip.y0 || y > clip.y1) return;
            const val = vals ? vals.get(l >> 1) ^ (l & 1) : null;
            ctx.beginPath(); ctx.arc(ox + 4, y, l & 1 ? 3.2 : 2.6, 0, TAU);
            ctx.fillStyle = l & 1 ? C.bg : val ? C.on : C.out; ctx.fill();
            if (l & 1) { ctx.strokeStyle = C.out; ctx.lineWidth = 1.5; ctx.stroke(); }
            if (px > 5) this.label(short(g.poNames[i], 18) + (val !== null ? ` = ${val}` : ''), ox + 12, y, val ? C.on : C.out, 13, 'left');
        });
        // scars of the last change
        if (!dim && !tiny) {
            const at = new Map(this.scars.map(s => [s.id, s])), p = new Path2D();
            for (const s of this.scars) for (const l of s.in || []) {
                const u = at.get(l >> 1) || this.vis.get(l >> 1);
                if (u && l > 1) this.trace(p, u, s, home, null, 0, 0, 0, false);
            }
            ctx.lineWidth = 1.3; ctx.strokeStyle = mix(C.freed, C.bg, 0.55); ctx.setLineDash([4, 4]); ctx.stroke(p); ctx.setLineDash([]);
        }
        if (!dim) for (const s of this.scars) {
            if (tiny) { ctx.fillStyle = C.freed; const q = 2.4 / z; ctx.fillRect(s.x - q, s.y - q, 2 * q, 2 * q); continue; }
            this.gate(s.x, s.y, 0.92, C.bg, C.freed, 1.5, [3, 3]);
            ctx.beginPath(); ctx.moveTo(s.x - 5, s.y - 5); ctx.lineTo(s.x + 4, s.y + 5); ctx.moveTo(s.x + 4, s.y - 5); ctx.lineTo(s.x - 5, s.y + 5); ctx.stroke();
        }
        // where a pass would find something
        if (!dim && this.spots) {
            const beat = 0.5 + 0.5 * Math.sin(t / 420);
            for (const [id, gain] of this.spots) {
                const b = this.vis.get(id);
                if (!b) continue;
                ctx.beginPath(); ctx.arc(b.x, b.y, Math.max(R + 9 + beat * 5, (7 + beat * 3) / z), 0, TAU);
                ctx.fillStyle = C.hotGlow; ctx.fill();
                if (tiny) { ctx.beginPath(); ctx.arc(b.x, b.y, 3 / z, 0, TAU); ctx.fillStyle = C.hot; ctx.fill(); }
                else if (gain > 0 && px > 4) this.label(`−${gain}`, b.x, b.y - R - 11, C.hot, 14, 'center', 700);
            }
        }
        // gates
        for (const n of g.nodes.values()) {
            if (n.t === 'const') continue;
            const b = this.vis.get(n.id);
            if (!b || b.wait || (lensNodes && lensNodes.has(n.id)) || b.x < clip.x0 || b.x > clip.x1 + 80 || b.y < clip.y0 || b.y > clip.y1) continue;
            const on = vals ? vals.get(n.id) : null;
            let fill = n.t === 'pi' ? C.pi : C.gate, edge = n.t === 'pi' ? null : C.gateEdge, text = n.t === 'pi' ? C.piText : C.soft, w = 1.4;
            const m = marks && marks.get(n.id);
            if (dim) { fill = C.gateDim; edge = n.t === 'pi' ? null : C.edgeDim; text = C.edgeDim; }
            else if (on) { fill = n.t === 'pi' ? C.onFill : C.onFill; edge = C.on; text = C.ink; w = 1.8; }
            else if (m) [fill, edge, text, w] = this.look(m);
            else if (n.id === this.selected || n.id === this.hover || this.lit === n.id) { fill = C.root; edge = C.root; text = C.rootText; }
            else if (cones) { if (cones.in.has(n.id)) [fill, edge, text] = [C.leafFill, C.leaf, C.ink]; else if (cones.out.has(n.id)) [fill, edge, text] = [C.helperFill, C.helper, C.ink]; else { edge = n.t === 'pi' ? null : mix(C.gateEdge, C.bg, 0.5); text = mix(C.soft, C.bg, 0.4); } }
            else if (crit) { if (crit.has(n.id)) { edge = C.late; w = 2; text = C.ink; } else { edge = n.t === 'pi' ? null : mix(C.gateEdge, C.bg, 0.5); } }
            else if (quiet) { edge = n.t === 'pi' ? null : mix(C.gateEdge, C.bg, 0.45); text = mix(C.soft, C.bg, 0.3); }
            if (tiny) {
                ctx.fillStyle = dim ? C.edgeDim : (m || on || n.id === this.selected || n.id === this.hover || (cones && (cones.in.has(n.id) || cones.out.has(n.id))) || (crit && crit.has(n.id))) ? edge || C.leaf : quiet ? mix(C.gateEdge, C.bg, 0.45) : n.t === 'pi' ? C.soft : C.gateEdge;
                const q = Math.max(1.5 / z, R * 0.8) * (m ? 1.6 : 1) * b.s;
                ctx.fillRect(b.x - q, b.y - q, 2 * q, 2 * q);
                continue;
            }
            ctx.globalAlpha = Math.min(1, b.a);
            if (n.t === 'pi') {
                if (px > 5) this.pi(b, n, fill, edge, text, dim ? null : on, w);
                else { ctx.fillStyle = fill; ctx.fillRect(b.x - 12, b.y - 9, 25, 18); if (edge) { ctx.strokeStyle = edge; ctx.lineWidth = w; ctx.strokeRect(b.x - 12, b.y - 9, 25, 18); } }
            } else {
                this.gate(b.x, b.y, b.s, fill, edge, w);
                if (full && !dim) this.label(String(n.id), b.x - 1, b.y, text, n.id > 999 ? 10 : 12);
            }
            ctx.globalAlpha = 1;
        }
    }

    look(cls) {
        const C = this.C;
        switch (cls) {
            case 'root': return [C.root, C.root, C.rootText, 1.6];
            case 'leaf': return [C.leafFill, C.leaf, C.ink, 1.8];
            case 'gone': return [C.bg, C.freed, C.freed, 1.6];
            case 'freed': return [C.freedFill, C.freed, C.ink, 1.8];
            case 'new': case 'keep': return [C.paid, C.paid, C.paidText, 1.6];
            case 'reuse': return [C.bg, C.free, C.free, 1.8];
            case 'moved': return [C.leaf, C.leaf, C.bg, 1.6];
            case 'helper': return [C.helperFill, C.helper, C.ink, 1.8];
            case 'wait': return [null, C.edgeDim, C.edgeDim, 1.4];
            default: return [C.gate, C.gateEdge, C.soft, 1.4];
        }
    }

    drawLens(t) {
        const { ctx, C, g, lensL: L, lens } = this;
        // a clearing in the faded circuit
        const q = this.boundsOf(lens.nodes.keys(), L);
        ctx.save(); ctx.globalAlpha = 0.8; ctx.fillStyle = C.bg; ctx.shadowColor = C.bg; ctx.shadowBlur = 30 * this.dpr;
        ctx.beginPath(); ctx.roundRect(q.x0 - 34, q.y0 - 30, q.x1 - q.x0 + 62, q.y1 - q.y0 + 60, 24); ctx.fill(); ctx.restore();
        const via = this.viaLens || L.via;
        const vals = this.lensValues;
        const col = (k) => L.pos.get(k)?.col ?? 0;
        const inputs = (n) => {
            if (n.k === 'o0') return [{ k: lens.root, c: n.c }];
            if (n.k === 'o1') { const o = lens.ghost.out; return [{ k: o.g !== undefined ? `g${o.g}` : o.n, c: o.c }]; }
            if (n.lits) return n.lits.map(l => ({ k: lens.nodes.has(`x${l >> 1}`) ? `x${l >> 1}` : l >> 1, c: l & 1 }));
            if (n.ghost) return n.ghost.in.map(r => ({ k: r.g !== undefined ? `g${r.g}` : r.n, c: r.c }));
            const m = g.nodes.get(n.k);
            return n.in.length || n.cls !== 'leaf' ? (m && m.t === 'and' && n.cls !== 'leaf' ? [{ k: m.f0 >> 1, c: m.f0 & 1 }, { k: m.f1 >> 1, c: m.f1 & 1 }] : []) : [];
        };
        // wires
        const dots = [];
        for (const n of lens.nodes.values()) {
            const b = this.vis.get(n.k);
            if (!b) continue;
            const ins = inputs(n);
            const us = ins.map(i => this.vis.get(i.k));
            const sl = ins.length === 2 ? this.slots(b, us[0], us[1]) : [0];
            ins.forEach((i, q) => {
                const u = us[q];
                const wait = n.cls === 'wait' || n.wait;
                if (!u || !lens.nodes.has(i.k)) {
                    // continues outside the picture
                    if (typeof n.k !== 'string' && i.k !== 0) { ctx.beginPath(); ctx.moveTo(b.x - R - 20, b.y + sl[q] * 1.6); ctx.lineTo(b.x - R, b.y + sl[q]); ctx.lineWidth = 1.4; ctx.setLineDash([2, 3]); ctx.strokeStyle = C.wire; ctx.stroke(); ctx.setLineDash([]); if (i.c) dots.push(b.x - R - 3.4, b.y + sl[q], C.wire); }
                    else if (i.k === 0) this.label(String(i.c), b.x - R - 8, b.y + sl[q], C.soft, 12);
                    return;
                }
                if (b.wait || u.wait) return;
                const p = new Path2D();
                this.trace(p, u, typeof n.k === 'string' && n.k[0] === 'o' ? { x: b.x + 4, y: b.y } : b, L, via.get(i.k), col(i.k), col(n.k), sl[q], false);
                const on = vals ? vals.get(i.k) : 0;
                let c = n.lane === 2 ? (n.cls === 'moved' ? C.leaf : n.cls === 'reuse' ? mix(C.free, C.bg, 0.45) : C.paid) : n.cls === 'freed' || n.cls === 'root' && lens.freed && lens.freed.length ? C.freed : n.cls === 'new' ? C.paid : n.cls === 'cone' || n.cls === 'helper' ? C.wire : C.gateEdge;
                if (n.cls === 'gone') c = mix(C.freed, C.bg, 0.4);
                if (n.k === 'o1') c = C.soft;
                if (n.k === 'o0') c = C.soft;
                if (wait) c = C.edgeDim;
                if (vals && !wait) c = on ? C.on : C.wire;
                ctx.strokeStyle = c; ctx.lineWidth = vals ? (on ? 3 : 1.4) : wait ? 1.3 : 2;
                if (wait || n.cls === 'gone') ctx.setLineDash([3, 4]);
                ctx.stroke(p); ctx.setLineDash([]);
                if (i.c) dots.push(b.x - (typeof n.k === 'string' && n.k[0] === 'o' ? 12 : R + 3.4), b.y + sl[q], c);
            });
        }
        for (let i = 0; i < dots.length; i += 3) { ctx.beginPath(); ctx.arc(dots[i], dots[i + 1], 3.6, 0, TAU); ctx.fillStyle = C.bg; ctx.fill(); ctx.lineWidth = 1.7; ctx.strokeStyle = dots[i + 2]; ctx.stroke(); }
        // gates
        for (const n of lens.nodes.values()) {
            const b = this.vis.get(n.k);
            if (!b || b.wait) continue;
            const m = typeof n.k === 'number' ? g.nodes.get(n.k) : null;
            let [fill, edge, text, w] = this.look(n.k === lens.root ? 'root' : n.cls === 'chain' ? 'cone' : n.cls);
            const on = vals ? vals.get(n.k) : null;
            if (vals && n.cls !== 'wait') { fill = on ? C.onFill : C.gate; edge = on ? C.on : C.gateEdge; text = C.ink; w = on ? 2.2 : 1.4; }
            if (this.lit !== null && this.lit === n.k) w += 2;
            ctx.globalAlpha = Math.min(1, b.a);
            if (lens.focus === n.k || this.hover === n.k) { ctx.beginPath(); ctx.arc(b.x, b.y, R + 8, 0, TAU); ctx.fillStyle = mix(C.leaf, C.bg, 0.75); ctx.fill(); }
            if (typeof n.k === 'string' && n.k[0] === 'o') {
                const val = vals ? (vals.get(n.k)) : null;
                ctx.beginPath(); ctx.arc(b.x + 4, b.y, 4, 0, TAU); ctx.fillStyle = n.wait ? C.edgeDim : val ? C.on : C.ink; ctx.fill();
                this.label(n.text + (val !== null && val !== undefined && !n.wait ? ` = ${val}` : ''), b.x + 15, b.y, n.wait ? C.edgeDim : C.ink, 15, 'left');
            } else if (m && m.t === 'pi') {
                this.pi(b, m, fill, edge, text, vals ? on : null, w);
            } else {
                this.gate(b.x, b.y, b.s, fill, edge, w, n.cls === 'wait' || n.cls === 'gone' ? [3, 4] : null);
                const q = n.ghost;
                const s = q ? (n.cls === 'wait' ? '' : q.st === 'new' ? (q.rewired ? '' : '+1') : String(q.of ?? '')) : n.cls === 'gone' ? '×' : String(n.k);
                if (s) this.label(s, b.x - 1, b.y, text, s.length > 3 ? 10 : 12.5);
                if (vals && on !== null && on !== undefined) this.label(String(on), b.x + R + 7, b.y - 9, on ? C.on : C.soft, 12, 'center', 700);
                if (n.k === lens.root && !lens.nodes.has('o0')) this.label(`n${n.k}`, b.x + R + 8, b.y, C.ink, 15, 'left');
            }
            ctx.globalAlpha = 1;
        }
        void t;
    }

    // evaluate the lens (window, helpers and sketch) for given window inputs
    simulateLens(leafVals) {
        if (!this.lens || !leafVals) { this.lensValues = null; this.dirty = true; return; }
        const { g, lens } = this, val = new Map(leafVals), none = new Set();
        val.set(0, 0);
        const go = (id, d = 0) => {
            if (val.has(id)) return val.get(id);
            const n = g.nodes.get(id);
            if (!n || n.t !== 'and' || d > 400) { none.add(id); return 0; }
            const r = (go(n.f0 >> 1, d + 1) ^ (n.f0 & 1)) & (go(n.f1 >> 1, d + 1) ^ (n.f1 & 1));
            if (none.has(n.f0 >> 1) || none.has(n.f1 >> 1)) none.add(id);
            val.set(id, r);
            return r;
        };
        for (const k of lens.nodes.keys()) if (typeof k === 'number') go(k);
        if (lens.root) val.set('o0', val.get(lens.root) ^ (lens.nodes.get('o0')?.c || 0));
        if (lens.ghost && lens.nodes.has('o1')) {
            const at = (r) => (r.g !== undefined ? val.get(`g${r.g}`) : go(r.n)) ^ r.c;
            lens.ghost.gates.forEach((q, i) => val.set(`g${i}`, at(q.in[0]) & at(q.in[1])));
            val.set('o1', at(lens.ghost.out));
        }
        this.lensValues = val;
        this.dirty = true;
    }

    // small picture of the whole circuit with the lens's gates marked
    minimap(cv) {
        const r = cv.getBoundingClientRect(), d = this.dpr;
        if (!r.width || !this.home) return;
        cv.width = r.width * d; cv.height = r.height * d;
        const ctx = cv.getContext('2d'), C = this.C, b = this.homeBounds();
        ctx.setTransform(d, 0, 0, d, 0, 0);
        const z = Math.min((r.width - 12) / (b.x1 - b.x0), (r.height - 12) / (b.y1 - b.y0));
        const X = (x) => r.width / 2 + (x - (b.x0 + b.x1) / 2) * z, Y = (y) => r.height / 2 + (y - (b.y0 + b.y1) / 2) * z;
        const here = this.lens ? this.lens.nodes : new Map();
        const q = Math.max(1, Math.min(2.4, R * z));
        ctx.fillStyle = C.gateEdge; ctx.globalAlpha = 0.5;
        for (const [k, p] of this.home.pos) if (!here.has(k)) ctx.fillRect(X(p.x) - q / 2, Y(p.y) - q / 2, q, q);
        ctx.globalAlpha = 1;
        const s = Math.max(3.4, q * 1.4);
        for (const n of here.values()) {
            const p = this.home.pos.get(n.k);
            if (!p) continue;
            ctx.fillStyle = n.k === this.lens.root ? C.ink : n.cls === 'leaf' ? C.leaf : n.cls === 'freed' ? C.freed : n.cls === 'helper' ? C.helper : n.cls === 'new' ? C.paid : C.soft;
            ctx.fillRect(X(p.x) - s / 2, Y(p.y) - s / 2, s, s);
        }
    }
}

export const short = (s, n = 12) => s.length > n ? s.slice(0, n - 1) + '…' : s;

const memo = new Map();
export function mix(a, b, t) {
    const key = a + b + t;
    let r = memo.get(key);
    if (!r) {
        const p = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
        const x = p(a), y = p(b);
        memo.set(key, r = '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join(''));
    }
    return r;
}
