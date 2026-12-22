// Replaying passes that build a new AIG.
//
// balance and fraig do not edit the AIG: they walk the old one and build a
// new one next to it. To show such a pass as a sequence of small edits, the
// mirror keeps one graph that starts as the old AIG and ends as the new one.
// Whenever a pass has settled what an old node becomes, the mirror moves that
// part over: gates the new AIG still needs keep their identity and are
// rewired, surplus gates go away, extra ones appear. Every move is recorded
// with the same edit ops the in-place passes log (see Aig.log), so a viewer
// replays all passes the same way.

export class Mirror {
    constructor(oldAig) {
        const n = oldAig.objCount();
        this.f0 = new Map();
        this.f1 = new Map();
        this.fan = Array.from({ length: n }, () => new Set());
        this.pos = oldAig.pos.slice();
        this.poOf = new Map();               // node -> set of output indices
        this.isAnd = (id) => this.f0.has(id);
        for (let id = 1; id < n; id++) {
            if (!oldAig.isAnd(id) || oldAig.dead[id]) continue;
            this.f0.set(id, oldAig.f0[id]);
            this.f1.set(id, oldAig.f1[id]);
            this.fan[oldAig.f0[id] >> 1].add(id);
            this.fan[oldAig.f1[id] >> 1].add(id);
        }
        this.pos.forEach((l, i) => this._po(l >> 1).add(i));
        this.h = new Map([[0, 0]]);          // new AIG node -> mirror node
        oldAig.pis.forEach((id, i) => this.h.set(i + 1, id));
        this.next = n;
        this.ops = [];
    }

    _po(id) {
        let s = this.poOf.get(id);
        if (!s) this.poOf.set(id, s = new Set());
        return s;
    }

    // literal of the new AIG -> literal of the mirror
    lit(l) { return (this.h.get(l >> 1) << 1) | (l & 1); }

    take() { const o = this.ops; this.ops = []; return o; }

    _set(id, a, b) {
        if (a > b) { const t = a; a = b; b = t; }
        if (!this.isAnd(id)) {
            this.ops.push(['+', id, a, b]);
        } else {
            const oa = this.f0.get(id), ob = this.f1.get(id);
            if (oa === a && ob === b) return;
            this.ops.push(['~', id, a, b, oa, ob]);
            this.fan[oa >> 1].delete(id);
            this.fan[ob >> 1].delete(id);
        }
        this.f0.set(id, a);
        this.f1.set(id, b);
        if (!this.fan[id]) this.fan[id] = new Set();
        this.fan[a >> 1].add(id);
        this.fan[b >> 1].add(id);
    }

    _unused(id) { return this.fan[id].size === 0 && this._po(id).size === 0; }

    // delete a gate nothing uses, and whatever that leaves unused
    _sweep(id, keep = null) {
        const stack = [id];
        while (stack.length) {
            const n = stack.pop();
            if (!this.isAnd(n) || !this._unused(n) || (keep && keep.has(n))) continue;
            const a = this.f0.get(n), b = this.f1.get(n);
            this.ops.push(['-', n, a, b]);
            this.f0.delete(n); this.f1.delete(n);
            for (const f of [a >> 1, b >> 1]) { this.fan[f].delete(n); stack.push(f); }
        }
    }

    // make sure the mirror holds node `id` of `aig` (it may have been swept)
    _ensure(aig, id) {
        const stack = [id];
        while (stack.length) {
            const n = stack[stack.length - 1];
            if (!aig.isAnd(n) || this.isAnd(this.h.get(n))) { stack.pop(); continue; }
            const missing = [aig.f0[n] >> 1, aig.f1[n] >> 1].filter(f => aig.isAnd(f) && !this.isAnd(this.h.get(f)));
            if (missing.length) { stack.push(...missing); continue; }
            stack.pop();
            this._set(this.h.get(n), this.lit(aig.f0[n]), this.lit(aig.f1[n]));
        }
    }

    // Old node `root` has become literal `res` of the new AIG. `created` are
    // the new AIG's nodes made for it (in creation order), `interior` the old
    // gates it used up (deepest first).
    settle(aig, root, res, created, interior = []) {
        const pool = interior.filter(n => this.isAnd(n));
        const mine = res >> 1;
        for (const c of created) {
            if (c === mine) this.h.set(c, root);
            else this.h.set(c, pool.length ? pool.shift() : this.next++);
        }
        for (const c of created) for (const f of [aig.f0[c] >> 1, aig.f1[c] >> 1]) this._ensure(aig, f);
        for (const c of created) this._set(this.h.get(c), this.lit(aig.f0[c]), this.lit(aig.f1[c]));
        if (!created.includes(mine)) {
            this._ensure(aig, mine);
            const to = this.lit(res);
            if ((to >> 1) !== root) {
                for (const fo of [...this.fan[root]]) {
                    let a = this.f0.get(fo), b = this.f1.get(fo);
                    if ((a >> 1) === root) a = to ^ (a & 1);
                    if ((b >> 1) === root) b = to ^ (b & 1);
                    this._set(fo, a, b);
                }
                for (const i of [...this._po(root)]) this._setPo(i, to ^ (this.pos[i] & 1));
                this._sweep(root);
            }
        }
        for (const n of pool) this._sweep(n);
    }

    _setPo(i, l) {
        if (this.pos[i] === l) return;
        this.ops.push(['o', i, l, this.pos[i]]);
        this._po(this.pos[i] >> 1).delete(i);
        this._po(l >> 1).add(i);
        this.pos[i] = l;
    }

    // The pass is done and `aig` is its result: settle outputs and drop
    // anything left over. Leaves the last edits in `ops`.
    finish(aig) {
        aig.pos.forEach((l, i) => { this._ensure(aig, l >> 1); this._setPo(i, this.lit(l)); });
        const live = new Set();
        for (let id = 1; id < aig.objCount(); id++) if (aig.isAnd(id) && !aig.dead[id]) { this._ensure(aig, id); live.add(this.h.get(id)); }
        for (const id of [...this.f0.keys()]) if (!live.has(id)) this._sweep(id, live);
    }

    // mirror node -> node of the compacted result (map: new AIG id -> output id)
    remap(aig, map) {
        const r = new Int32Array(this.next).fill(-1);
        for (const [nid, mid] of this.h) if (!aig.dead[nid] && map[nid] >= 0 && (!aig.isAnd(nid) || this.isAnd(mid))) r[mid] = map[nid];
        return r;
    }
}
