// The animated scene: the viewer's GraphState plus, for every node, where
// it is drawn and how it is fading, growing or glowing. Layout is layered
// left to right (inputs at the left, each AND one column right of its
// deepest fanin). Changes are incremental: surviving nodes keep their place,
// new ones appear next to their fanins, and everything eases to its target.

import { GraphState } from './graphstate.js';

export const DY = 24;

const now = () => performance.now();

export class Scene {
    constructor() {
        this.g = new GraphState();
        this.vis = new Map();        // id -> visual state
        this.level = new Map();
        this.maxLevel = 0;
        this.dx = 110;
        this.ghosts = [];            // nodes on their way out
        this.particles = [];
        this.floaters = [];
        this.pulses = [];            // expanding rings
        this.dirty = true;           // layout needs recomputing
        this.version = 0;            // bumps on every structural change
        this.fanoutCache = null;
        this.poOff = [];
    }

    // ---- loading / replacing ---------------------------------------------

    // Replace the whole graph. `carry(newId)` may return an old id whose
    // drawn position the new node should start from.
    setGraph(g, carry = null, { stagger = false } = {}) {
        const oldVis = this.vis;
        this.g = g;
        this.vis = new Map();
        const t = now();
        for (const n of g.nodes.values()) {
            const from = carry ? carry(n.id) : null;
            const ov = from !== null && from !== undefined ? oldVis.get(from) : null;
            this.vis.set(n.id, ov ? { ...ov, born: t, flash: null } : this.freshVis(n, t));
        }
        if (carry) {
            // old nodes that nothing carried over fade out where they were
            const used = new Set();
            for (const n of g.nodes.values()) { const f = carry(n.id); if (f !== null && f !== undefined) used.add(f); }
            for (const [id, v] of oldVis) if (!used.has(id)) this.ghosts.push({ x: v.x, y: v.y, a: v.a, s: v.s, t0: t, kind: 'merge' });
        }
        this.fanoutCache = null;
        this.layout({ full: !carry, keepDx: !!carry, stagger });
        this.version++;
    }

    freshVis(n, t) {
        return { x: 0, y: 0, tx: 0, ty: 0, a: 0, ta: 1, s: 0.2, ts: 1, born: t, flash: null, delay: 0 };
    }

    // ---- incremental edits (hooks for GraphState.apply / revert) ------------

    // quiet: structural bookkeeping only, no effects (used when scrubbing)
    hooks(color = 'new', quiet = false) {
        const t = now();
        return {
            add: (id) => {
                const n = this.g.nodes.get(id);
                const v = this.freshVis(n, t);
                // start between its fanins
                const ps = [n.f0 >> 1, n.f1 >> 1].map(f => this.vis.get(f)).filter(Boolean);
                if (ps.length) {
                    v.x = v.tx = Math.max(...ps.map(p => p.tx)) + this.dx;
                    v.y = v.ty = ps.reduce((s, p) => s + p.ty, 0) / ps.length;
                }
                if (!quiet) { v.flash = { kind: color, t }; this.pulses.push({ id, t0: t, kind: color }); }
                else { v.a = 1; v.s = 1; }
                this.vis.set(id, v);
                this.changed();
            },
            remove: (id) => {
                const v = this.vis.get(id);
                if (v && !quiet) {
                    this.ghosts.push({ x: v.x, y: v.y, a: v.a, s: v.s, t0: t, kind: 'removed' });
                    this.burst(v.x, v.y, '#ff5d73', 7);
                }
                this.vis.delete(id);
                this.changed();
            },
            patch: (id) => {
                const v = this.vis.get(id);
                if (v && !quiet) v.flash = { kind: 'patched', t };
                this.changed();
            },
            po: () => this.changed(),
        };
    }

    changed() {
        this.dirty = true;
        this.fanoutCache = null;
        this.version++;
    }

    // ---- layout -------------------------------------------------------------

    computeLevels() {
        const lev = new Map();
        const g = this.g;
        const stack = [];
        for (const n of g.nodes.values()) {
            if (lev.has(n.id)) continue;
            stack.push(n.id);
            while (stack.length) {
                const id = stack[stack.length - 1];
                const m = g.nodes.get(id);
                if (!m || m.t !== 'and') { lev.set(id, 0); stack.pop(); continue; }
                const a = m.f0 >> 1, b = m.f1 >> 1;
                const la = lev.get(a), lb = lev.get(b);
                if (la === undefined) { stack.push(a); continue; }
                if (lb === undefined) { stack.push(b); continue; }
                lev.set(id, 1 + Math.max(la, lb));
                stack.pop();
            }
        }
        this.level = lev;
        let mx = 0;
        for (const l of this.g.pos) mx = Math.max(mx, lev.get(l >> 1) || 0);
        for (const v of lev.values()) mx = Math.max(mx, v);
        this.maxLevel = mx;
        return lev;
    }

    fanouts() {
        if (this.fanoutCache) return this.fanoutCache;
        const fo = new Map();
        for (const n of this.g.nodes.values()) fo.set(n.id, []);
        for (const n of this.g.nodes.values()) {
            if (n.t !== 'and') continue;
            fo.get(n.f0 >> 1)?.push(n.id);
            fo.get(n.f1 >> 1)?.push(n.id);
        }
        this.fanoutCache = fo;
        return fo;
    }

    // full: barycentre ordering from scratch (or from the current order);
    // otherwise keep every node's height and only make room for changes.
    layout({ full = false, keepDx = false, stagger = false, aspect = 1.6 } = {}) {
        const lev = this.computeLevels();
        const layers = Array.from({ length: this.maxLevel + 1 }, () => []);
        for (const n of this.g.nodes.values()) {
            if (n.t === 'const') continue;
            layers[lev.get(n.id)].push(n.id);
        }
        if (!keepDx || !this.dxSet) {
            const widest = Math.max(1, ...layers.map(L => L.length));
            this.dx = Math.max(90, Math.min(320, (widest * DY * aspect) / Math.max(1, this.maxLevel)));
            this.dxSet = true;
        }
        const desired = new Map();
        const fo = this.fanouts();
        if (full) {
            // start from the current vertical order if there is one
            const rank = new Map();
            layers.forEach((L) => {
                L.sort((a, b) => (this.vis.get(a)?.ty ?? a) - (this.vis.get(b)?.ty ?? b) || a - b);
                L.forEach((id, i) => rank.set(id, (i + 0.5) / L.length));
            });
            const nb = (id, down) => {
                const n = this.g.nodes.get(id);
                if (down) return n.t === 'and' ? [n.f0 >> 1, n.f1 >> 1] : [];
                return fo.get(id) || [];
            };
            for (let sweep = 0; sweep < 10; sweep++) {
                const down = sweep % 2 === 0;
                const order = down ? layers.map((_, i) => i).slice(1) : layers.map((_, i) => i).reverse().slice(1);
                for (const li of order) {
                    const L = layers[li];
                    const bc = new Map();
                    for (const id of L) {
                        const ns = nb(id, down).filter(x => rank.has(x));
                        bc.set(id, ns.length ? ns.reduce((s, x) => s + rank.get(x), 0) / ns.length : rank.get(id));
                    }
                    L.sort((a, b) => bc.get(a) - bc.get(b) || a - b);
                    L.forEach((id, i) => rank.set(id, (i + 0.5) / L.length));
                }
            }
            // a few inputs stay in declaration order (like a schematic's port
            // list); many are ordered by where they are used
            if (layers[0].length <= 16) layers[0].sort((a, b) => a - b);
            for (const L of layers) L.forEach((id, i) => desired.set(id, (i - (L.length - 1) / 2) * DY));
        } else {
            // keep heights; place unplaced nodes beside their fanins
            for (const L of layers) for (const id of L) {
                const v = this.vis.get(id);
                if (v && v.placed) { desired.set(id, v.ty); continue; }
                const n = this.g.nodes.get(id);
                const ps = n.t === 'and' ? [n.f0 >> 1, n.f1 >> 1].map(f => this.vis.get(f)).filter(Boolean) : [];
                desired.set(id, ps.length ? ps.reduce((s, p) => s + p.ty, 0) / ps.length : (v ? v.ty : 0));
            }
        }
        // spread each layer: keep order by desired height, at least DY apart,
        // then shift the layer back to where it wanted to be on average
        const t = now();
        for (let li = 0; li < layers.length; li++) {
            const L = layers[li];
            L.sort((a, b) => desired.get(a) - desired.get(b) || a - b);
            const ys = [];
            let mean = 0;
            for (let i = 0; i < L.length; i++) {
                const d = desired.get(L[i]);
                ys.push(i === 0 ? d : Math.max(d, ys[i - 1] + DY));
                mean += d - ys[i];
            }
            mean = L.length ? mean / L.length : 0;
            for (let i = 0; i < L.length; i++) {
                const v = this.vis.get(L[i]);
                if (!v) continue;
                v.ty = ys[i] + mean;
                v.tx = li * this.dx;
                if (!v.placed) { v.x = v.tx - (v.a > 0.5 ? 0 : 6); if (v.a < 0.5) v.y = v.ty; v.placed = true; }
                if (stagger) v.delay = t + li * 18;
            }
        }
        // output labels: in driver order, at least 12 apart, each offset
        // from its driver's height (applied to the animated position)
        const outs = this.g.pos.map((l, i) => ({ i, y: this.vis.get(l >> 1)?.ty ?? 0 }));
        outs.sort((a, b) => a.y - b.y || a.i - b.i);
        this.poOff = [];
        let prev = -Infinity;
        const ys = outs.map(o => (prev = Math.max(o.y, prev + 12)));
        outs.forEach((o, k) => { this.poOff[o.i] = ys[k] - o.y; });
        this.dirty = false;
    }

    // ---- effects ------------------------------------------------------------

    burst(x, y, color, n) {
        const t = now();
        for (let i = 0; i < n; i++) {
            const a = Math.random() * Math.PI * 2, sp = 40 + Math.random() * 90;
            this.particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, t0: t, life: 450 + Math.random() * 250, color });
        }
    }

    float(id, text, color) {
        const v = this.vis.get(id);
        if (!v) return;
        this.floaters.push({ x: v.tx, y: v.ty - 14, text, color, t0: now() });
    }

    // ---- per-frame animation; returns true while anything is moving ----------

    step(dt) {
        if (this.dirty) this.layout({ keepDx: true });
        const k = 1 - Math.exp(-dt * 10);
        const ka = 1 - Math.exp(-dt * 14);
        const t = now();
        let moving = false;
        for (const v of this.vis.values()) {
            if (v.delay && t < v.delay) { moving = true; continue; }
            const dx = v.tx - v.x, dy = v.ty - v.y;
            if (Math.abs(dx) > 0.05 || Math.abs(dy) > 0.05) { v.x += dx * k; v.y += dy * k; moving = true; }
            if (Math.abs(v.ta - v.a) > 0.01) { v.a += (v.ta - v.a) * ka; moving = true; } else v.a = v.ta;
            if (Math.abs(v.ts - v.s) > 0.01) { v.s += (v.ts - v.s) * ka; moving = true; } else v.s = v.ts;
            if (v.flash && t - v.flash.t > 1600) v.flash = null;
            if (v.flash) moving = true;
        }
        this.ghosts = this.ghosts.filter(gh => t - gh.t0 < 520);
        this.particles = this.particles.filter(p => t - p.t0 < p.life);
        for (const p of this.particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.92; p.vy *= 0.92; }
        this.floaters = this.floaters.filter(f => t - f.t0 < 1300);
        this.pulses = this.pulses.filter(p => t - p.t0 < 700);
        return moving || this.ghosts.length || this.particles.length || this.floaters.length || this.pulses.length;
    }

    bounds() {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const v of this.vis.values()) {
            x0 = Math.min(x0, v.tx); x1 = Math.max(x1, v.tx); y0 = Math.min(y0, v.ty); y1 = Math.max(y1, v.ty);
        }
        if (!isFinite(x0)) return { x0: -100, y0: -100, x1: 100, y1: 100 };
        return { x0: x0 - 60, y0: y0 - 40, x1: x1 + 140, y1: y1 + 40 };
    }

    // nodes on a longest input->output path
    critical() {
        const lev = this.level;
        const set = new Set();
        let stack = [];
        for (const l of this.g.pos) if ((lev.get(l >> 1) || 0) === this.maxLevel) stack.push(l >> 1);
        while (stack.length) {
            const id = stack.pop();
            if (set.has(id)) continue;
            set.add(id);
            const n = this.g.nodes.get(id);
            if (!n || n.t !== 'and') continue;
            const L = lev.get(id);
            for (const f of [n.f0 >> 1, n.f1 >> 1]) if ((lev.get(f) || 0) === L - 1) stack.push(f);
        }
        return set;
    }

    // transitive fanin / fanout of a node
    cones(id, limit = 4000) {
        const fi = new Set(), fo = new Set();
        const fos = this.fanouts();
        let st = [id];
        while (st.length && fi.size < limit) {
            const x = st.pop();
            if (fi.has(x)) continue;
            fi.add(x);
            const n = this.g.nodes.get(x);
            if (n && n.t === 'and') st.push(n.f0 >> 1, n.f1 >> 1);
        }
        st = [id];
        while (st.length && fo.size < limit) {
            const x = st.pop();
            if (fo.has(x)) continue;
            fo.add(x);
            for (const y of fos.get(x) || []) st.push(y);
        }
        return { fi, fo };
    }
}
