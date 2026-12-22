// The history of a session and the graph at any point of it. No DOM here.
//
// The engine renumbers nodes after every pass (as ABC does). The model
// translates everything into identities that never change: a gate keeps its
// number from the moment it appears until it is removed, so it can keep its
// label and its place on screen too. The graph always lives in that space;
// moving through time applies or reverts one commit's edit ops at a time.

const litMap = (l, f) => l < 0 ? l : (f(l >> 1) << 1) | (l & 1);

export class Graph {
    constructor() {
        this.nodes = new Map();   // uid -> { id, t: 'pi' | 'and' | 'const', f0, f1, name }
        this.pos = [];            // output literals, -1 while not connected
        this.poNames = [];
        this.nLatches = 0;
        this.version = 0;
        this._fo = null;
    }

    // inputs only: the state before anything has been built
    static inputs(snap) {
        const g = new Graph();
        g.nodes.set(0, { id: 0, t: 'const', f0: -1, f1: -1, name: '0' });
        snap.piNames.forEach((nm, i) => g.nodes.set(i + 1, { id: i + 1, t: 'pi', f0: -1, f1: -1, name: nm || `i${i}` }));
        g.pos = Array.from(snap.pos, () => -1);
        g.poNames = snap.poNames.map((n, i) => n || `o${i}`);
        g.nLatches = snap.nLatches || 0;
        return g;
    }

    touch() { this.version++; this._fo = null; }

    get nAnds() { return this.nodes.size - 1 - this.nPis; }
    get nPis() {
        if (this._npi === undefined) { this._npi = 0; for (const n of this.nodes.values()) if (n.t === 'pi') this._npi++; }
        return this._npi;
    }
    isAnd(id) { const n = this.nodes.get(id); return !!n && n.t === 'and'; }

    fanouts() {
        if (this._fo) return this._fo;
        const fo = new Map();
        for (const id of this.nodes.keys()) fo.set(id, []);
        for (const n of this.nodes.values()) {
            if (n.t !== 'and') continue;
            const a = n.f0 >> 1, b = n.f1 >> 1;
            fo.get(a)?.push(n.id);
            if (b !== a) fo.get(b)?.push(n.id);
        }
        return (this._fo = fo);
    }

    name(id) {
        const n = this.nodes.get(id);
        return n && n.t !== 'and' ? n.name : `n${id}`;
    }

    _do(op, fwd, on) {
        switch (op[0]) {
            case '+': case '-':
                if ((op[0] === '+') === fwd) {
                    this.nodes.set(op[1], { id: op[1], t: 'and', f0: op[2], f1: op[3], name: null });
                    on && on.add && on.add(op[1]);
                } else {
                    this.nodes.delete(op[1]);
                    on && on.remove && on.remove(op[1]);
                }
                break;
            case '~': {
                const n = this.nodes.get(op[1]);
                n.f0 = fwd ? op[2] : op[4];
                n.f1 = fwd ? op[3] : op[5];
                on && on.rewire && on.rewire(op[1]);
                break;
            }
            case 'o': this.pos[op[1]] = fwd ? op[2] : op[3]; break;
        }
    }
    apply(ops, on) { for (const op of ops) this._do(op, true, on); this.touch(); }
    revert(ops, on) { for (let i = ops.length - 1; i >= 0; i--) this._do(ops[i], false, on); this.touch(); }

    levels() {
        if (this._lvAt === this.version) return this._lv;
        const lev = new Map();
        const stack = [];
        for (const root of this.nodes.keys()) {
            if (lev.has(root)) continue;
            stack.push(root);
            while (stack.length) {
                const id = stack[stack.length - 1];
                const n = this.nodes.get(id);
                if (!n || n.t !== 'and') { lev.set(id, 0); stack.pop(); continue; }
                const la = lev.get(n.f0 >> 1), lb = lev.get(n.f1 >> 1);
                if (la === undefined) { stack.push(n.f0 >> 1); continue; }
                if (lb === undefined) { stack.push(n.f1 >> 1); continue; }
                lev.set(id, 1 + Math.max(la, lb));
                stack.pop();
            }
        }
        let depth = 0;
        for (const l of this.pos) if (l >= 0) depth = Math.max(depth, lev.get(l >> 1) || 0);
        this.depth = depth;
        this._lv = lev;
        this._lvAt = this.version;
        return lev;
    }

    // gates between `leaves` and `root` (root included), or null when the
    // leaves do not cut it off within `limit` gates
    cone(root, leaves, limit = 400) {
        const stop = new Set(leaves), seen = new Set(), st = [root];
        while (st.length) {
            const id = st.pop();
            if (seen.has(id) || (stop.has(id) && id !== root)) continue;
            const n = this.nodes.get(id);
            if (!n || n.t !== 'and') { if (id === root) seen.add(id); continue; }
            seen.add(id);
            if (seen.size > limit) return null;
            st.push(n.f0 >> 1, n.f1 >> 1);
        }
        return [...seen];
    }

    reach(id, dir) {
        const seen = new Set([id]), st = [id], fo = dir === 'out' ? this.fanouts() : null;
        while (st.length) {
            const x = st.pop();
            const n = this.nodes.get(x);
            const next = fo ? fo.get(x) || [] : n && n.t === 'and' ? [n.f0 >> 1, n.f1 >> 1] : [];
            for (const y of next) if (!seen.has(y)) { seen.add(y); st.push(y); }
        }
        return seen;
    }

    // gates on a longest input-to-output path
    critical() {
        const lev = this.levels(), set = new Set(), st = [];
        for (const l of this.pos) if (l >= 0 && lev.get(l >> 1) === this.depth) st.push(l >> 1);
        while (st.length) {
            const id = st.pop();
            if (set.has(id)) continue;
            set.add(id);
            const n = this.nodes.get(id);
            if (!n || n.t !== 'and') continue;
            for (const f of [n.f0 >> 1, n.f1 >> 1]) if (lev.get(f) === lev.get(id) - 1) st.push(f);
        }
        return set;
    }

    // evaluate every node for one input assignment (Map uid -> 0/1)
    simulate(inputs) {
        const val = new Map([[0, 0]]);
        const order = [...this.nodes.values()].sort((a, b) => this.levels().get(a.id) - this.levels().get(b.id));
        for (const n of order) {
            if (n.t === 'pi') val.set(n.id, inputs.get(n.id) || 0);
            else if (n.t === 'and') val.set(n.id, ((val.get(n.f0 >> 1) ^ (n.f0 & 1)) & (val.get(n.f1 >> 1) ^ (n.f1 & 1))));
        }
        return val;
    }

    // recognise the usual three-gate shapes: returns 'xor' | 'mux' | null
    shape(id) {
        const n = this.nodes.get(id);
        if (!n || n.t !== 'and' || !(n.f0 & 1) || !(n.f1 & 1)) return null;
        const p = this.nodes.get(n.f0 >> 1), q = this.nodes.get(n.f1 >> 1);
        if (!p || !q || p.t !== 'and' || q.t !== 'and') return null;
        for (const [a, b] of [[p.f0, p.f1], [p.f1, p.f0]]) for (const [c, d] of [[q.f0, q.f1], [q.f1, q.f0]]) {
            if (a === (c ^ 1)) return b === (d ^ 1) ? 'xor' : (b >> 1) !== (d >> 1) ? 'mux' : null;
        }
        return null;
    }

    signature() {
        const ands = [];
        for (const n of this.nodes.values()) if (n.t === 'and') ands.push(`${n.id}:${Math.min(n.f0, n.f1)},${Math.max(n.f0, n.f1)}`);
        return ands.sort().join(' ') + ' | ' + this.pos.join(',');
    }
}

export class History {
    constructor() {
        this.passes = [];     // { rec, snap, uid, uidOut, idOf, nextUid, base, commits }
        this.g = new Graph();
        this.at = 0;          // commits applied so far, counted over the whole history
    }

    get last() { return this.passes[this.passes.length - 1]; }
    get total() { const p = this.last; return p ? p.base + p.commits.length : 0; }

    load(rec, snap) {
        this.passes = [];
        this.g = Graph.inputs(snap);
        this.at = 0;
        this._add(rec, snap);
    }

    // drop everything after pass `base` and add a new pass there
    push(base, rec, snap) {
        const end = this.end(base);
        if (this.at > end) this.seek(end);
        this.passes.length = base + 1;
        this._add(rec, snap);
    }

    _add(rec, snap) {
        const prev = this.last;
        const nPi = snap.piNames.length;
        const uid = new Map();        // id during the pass -> uid
        let next;
        if (!prev) {
            // the loaded circuit: number gates the way ABC does after strash
            next = nPi + 1 + snap.ands.length / 2;
            rec.remap.forEach((to, id) => { if (to >= 0) uid.set(id, to); });
        } else {
            next = prev.nextUid;
            prev.uidOut.forEach((u, id) => uid.set(id, u));
        }
        const u = (id) => {
            if (!uid.has(id)) uid.set(id, next++);
            return uid.get(id);
        };
        for (const c of rec.commits) for (const op of c.ops) if (op[0] === '+') u(op[1]);
        const L = (l) => litMap(l, u);
        const commits = rec.commits.map((c) => ({
            ...c,
            node: c.node >= 0 ? u(c.node) : -1,
            leaves: (c.leaves || []).map(u),
            newLit: c.newLit === undefined ? -1 : L(c.newLit),
            ops: c.ops.map(op => op[0] === 'o' ? ['o', op[1], L(op[2]), L(op[3])] : [op[0], u(op[1]), ...op.slice(2).map(L)]),
        }));
        const uidOut = [];
        rec.remap.forEach((to, id) => { if (to >= 0) uidOut[to] = u(id); });
        const idOf = new Map(uidOut.map((x, id) => [x, id]));
        this.passes.push({
            rec, snap, uid: u, uidOut, idOf, nextUid: next, commits,
            base: prev ? prev.base + prev.commits.length : 0,
        });
    }

    end(p) { const P = this.passes[p]; return P.base + P.commits.length; }

    commitAt(i) {
        let lo = 0, hi = this.passes.length - 1;
        while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.passes[m].base <= i) lo = m; else hi = m - 1; }
        while (lo > 0 && this.passes[lo].commits.length === 0) lo--;
        return { pass: lo, c: this.passes[lo].commits[i - this.passes[lo].base] };
    }

    forward(on) { const { c } = this.commitAt(this.at++); this.g.apply(c.ops, on); return c; }
    back(on) { const { c } = this.commitAt(--this.at); this.g.revert(c.ops, on); return c; }
    seek(at, on) {
        while (this.at < at) this.forward(on);
        while (this.at > at) this.back(on);
    }

    // The steps of a pass at the "changes" level. With `all`, nodes that were
    // looked at and left alone are steps too.
    steps(p, all = false) {
        const P = this.passes[p];
        const key = all ? '_all' : '_chg';
        if (P[key]) return P[key];
        const v = P.rec.visits, out = [];
        let before = 0;
        if (all) {
            for (let i = 0; i < v.node.length; i++) {
                const c = v.commit[i];
                out.push({ visit: i, c, before, node: v.node[i] >= 0 ? P.uid(v.node[i]) : -1, outcome: v.outcomes[v.out[i]], gain: v.gain[i] });
                if (c >= 0) before++;
            }
        } else {
            P.commits.forEach((c, i) => out.push({ visit: c.visit, c: i, before: i, node: c.node, outcome: 'changed', gain: c.gain }));
        }
        return (P[key] = out);
    }

    // the commands that led here, enough to run the whole history again
    script() { return this.passes.slice(1).map(P => ({ text: P.rec.cmd, only: P.rec.only, force: P.rec.force })); }
}
