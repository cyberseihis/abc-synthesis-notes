// Cut computation, following ABC's src/opt/cut (k-feasible cuts for rewrite)
// and src/base/abci/abcReconv.c (reconvergence-driven cuts for refactor and
// resub), plus MFFC labelling (src/base/abc/abcRefs.c).

// ---- k-feasible cuts with truth tables (Cut_NodeComputeCuts) ---------------

function sign(leaves) {
    let s = 0;
    for (const l of leaves) s |= 1 << (l % 31);
    return s >>> 0;
}

// Expand a cut's truth (over its own leaves) into the leaf order of `into`.
function stretch(truth, from, into) {
    const pos = from.map(l => into.indexOf(l));
    const n = 1 << into.length;
    let r = 0;
    for (let m = 0; m < n; m++) {
        let mm = 0;
        for (let i = 0; i < pos.length; i++) if (m & (1 << pos[i])) mm |= 1 << i;
        if (truth & (1 << mm)) r |= 1 << m;
    }
    return r;
}

function dominates(small, big) {
    // every leaf of `small` is in `big`
    let j = 0;
    for (const l of small) {
        while (j < big.length && big[j] < l) j++;
        if (j === big.length || big[j] !== l) return false;
    }
    return true;
}

function merge(a, b, limit) {
    const r = [];
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
        let v;
        if (j >= b.length || (i < a.length && a[i] < b[j])) v = a[i++];
        else if (i >= a.length || b[j] < a[i]) v = b[j++];
        else { v = a[i]; i++; j++; }
        r.push(v);
        if (r.length > limit) return null;
    }
    return r;
}

export class CutManager {
    constructor(aig, { nVarsMax = 4, nKeepMax = 250 } = {}) {
        this.aig = aig;
        this.k = nVarsMax;
        this.keep = nKeepMax;
        this.cuts = new Map();   // node id -> [cut]  (cut: {leaves, sign, truth})
        this.stats = { computed: 0, filtered: 0 };
    }

    trivial(id) {
        return { leaves: [id], sign: sign([id]), truth: 0xAAAA };
    }

    // Abc_NodeGetCutsRecursive: cuts are memoised and never invalidated, just
    // as in ABC; after a replacement a fanout's stored cuts may mention dead
    // nodes ("bad cuts", skipped by rewrite).
    get(id) {
        const memo = this.cuts.get(id);
        if (memo) return memo;
        const aig = this.aig;
        if (!aig.isAnd(id)) {
            const l = [this.trivial(id)];
            this.cuts.set(id, l);
            return l;
        }
        // iterative post-order to avoid deep recursion
        const stack = [id];
        while (stack.length) {
            const n = stack[stack.length - 1];
            if (this.cuts.has(n)) { stack.pop(); continue; }
            if (!aig.isAnd(n)) { this.cuts.set(n, [this.trivial(n)]); stack.pop(); continue; }
            const a = aig.f0[n] >> 1, b = aig.f1[n] >> 1;
            const pa = !this.cuts.has(a), pb = !this.cuts.has(b);
            if (pa || pb) { if (pb) stack.push(b); if (pa) stack.push(a); continue; }
            stack.pop();
            this.cuts.set(n, this.compute(n));
        }
        return this.cuts.get(id);
    }

    compute(n) {
        const aig = this.aig;
        const k = this.k;
        const l0 = this.cuts.get(aig.f0[n] >> 1), l1 = this.cuts.get(aig.f1[n] >> 1);
        const c0 = aig.f0[n] & 1, c1 = aig.f1[n] & 1;
        this.stats.computed++;
        // buckets by size, as Cut_ListAdd does
        const buckets = Array.from({ length: k + 1 }, () => []);
        buckets[1].push(this.trivial(n));
        let count = 1;
        const tryPair = (x, y) => {
            const big = x.leaves.length >= y.leaves.length ? x : y;
            const small = big === x ? y : x;
            const leaves = merge(big.leaves, small.leaves, k);
            if (!leaves) return false;
            const cut = { leaves, sign: (x.sign | y.sign) >>> 0, truth: 0 };
            // Cut_CutFilterOne: dominated by an existing smaller/equal cut?
            for (let a = 2; a <= leaves.length; a++) {
                for (const t of buckets[a]) {
                    if (((t.sign & cut.sign) >>> 0) !== t.sign) continue;
                    if (dominates(t.leaves, leaves)) { this.stats.filtered++; return false; }
                }
            }
            for (let a = leaves.length + 1; a <= k; a++) {
                const keepList = [];
                for (const t of buckets[a]) {
                    if (((t.sign & cut.sign) >>> 0) === cut.sign && dominates(leaves, t.leaves)) { count--; this.stats.filtered++; continue; }
                    keepList.push(t);
                }
                buckets[a] = keepList;
            }
            const t0 = stretch(c0 ? (~x.truth & 0xFFFF) : x.truth, x.leaves, leaves);
            const t1 = stretch(c1 ? (~y.truth & 0xFFFF) : y.truth, y.leaves, leaves);
            cut.truth = expand4(t0 & t1, leaves.length);
            buckets[leaves.length].push(cut);
            return ++count === this.keep;
        };
        const isFull = (c) => c.leaves.length === k;
        const s0 = l0.findIndex(isFull), s1 = l1.findIndex(isFull);
        const e0 = s0 < 0 ? l0.length : s0, e1 = s1 < 0 ? l1.length : s1;
        done: {
            for (let i = 0; i < e0; i++) for (let j = 0; j < e1; j++) if (tryPair(l0[i], l1[j])) break done;
            for (let i = 0; i < e0; i++) for (let j = e1; j < l1.length; j++) {
                if (((l0[i].sign & l1[j].sign) >>> 0) !== l0[i].sign) continue;
                if (tryPair(l0[i], l1[j])) break done;
            }
            for (let j = 0; j < e1; j++) for (let i = e0; i < l0.length; i++) {
                if (((l0[i].sign & l1[j].sign) >>> 0) !== l1[j].sign) continue;
                if (tryPair(l0[i], l1[j])) break done;
            }
            for (let i = e0; i < l0.length; i++) for (let j = e1; j < l1.length; j++) {
                if (l0[i].sign !== l1[j].sign) continue;
                if (l0[i].leaves.some((v, q) => v !== l1[j].leaves[q])) continue;
                if (tryPair(l0[i], l1[j])) break done;
            }
        }
        return buckets.flat();
    }
}

// Replicate a truth over n<4 vars into the 16-bit 4-var form ABC keeps.
function expand4(t, n) {
    let r = t & ((1 << (1 << n)) - 1);
    for (let w = 1 << n; w < 16; w <<= 1) r |= r << w;
    return r & 0xFFFF;
}

// ---- Reconvergence-driven cut (Abc_NodeFindCut) ----------------------------

export function reconvCut(aig, root, nSizeMax, nFanStop) {
    const marked = new Set([root, aig.f0[root] >> 1, aig.f1[root] >> 1]);
    const leaves = [aig.f0[root] >> 1, aig.f1[root] >> 1];
    const steps = [];
    const leafCost = (n) => {
        if (!aig.isAnd(n)) return 999;
        const cost = (marked.has(aig.f0[n] >> 1) ? 0 : 1) + (marked.has(aig.f1[n] >> 1) ? 0 : 1);
        if (cost < 2) return cost;
        if (aig.fanoutNum(n) > nFanStop) return 999;
        return cost;
    };
    for (;;) {
        let best = null, bestCost = 100;
        for (const n of leaves) {
            const c = leafCost(n);
            if (bestCost > c || (bestCost === c && best !== null && aig.level[n] > aig.level[best])) {
                bestCost = c; best = n;
            }
            if (bestCost === 0) break;
        }
        if (best === null || bestCost >= 999) break;
        if (leaves.length - 1 + bestCost > nSizeMax) break;
        leaves.splice(leaves.indexOf(best), 1);
        const added = [];
        for (const f of [aig.f0[best] >> 1, aig.f1[best] >> 1]) {
            if (!marked.has(f)) { marked.add(f); leaves.push(f); added.push(f); }
        }
        steps.push({ expand: best, cost: bestCost, added, leaves: leaves.slice() });
    }
    return { leaves, visited: [...marked], steps };
}

// ---- MFFC ------------------------------------------------------------------

// Nodes that would be freed if `root` were removed, treating `boundary`
// (cut leaves) as externally referenced (the "boundary trick"). Post-order,
// root last (Abc_NodeMffcInside order).
export function mffc(aig, root, boundary = null) {
    const dec = new Map();
    const inside = new Set([root]);
    const visit = (n) => {
        for (const f of [aig.f0[n] >> 1, aig.f1[n] >> 1]) {
            if (!aig.isAnd(f)) continue;
            if (boundary && boundary.has(f)) continue;
            const d = (dec.get(f) || 0) + 1;
            dec.set(f, d);
            if (aig.fanoutNum(f) - d === 0) { inside.add(f); visit(f); }
        }
    };
    visit(root);
    // post-order collection restricted to `inside`
    const order = [];
    const seen = new Set();
    const rec = (n) => {
        if (seen.has(n) || !inside.has(n)) return;
        seen.add(n);
        rec(aig.f0[n] >> 1);
        rec(aig.f1[n] >> 1);
        order.push(n);
    };
    rec(root);
    return order;
}

// Truth table of `root` over `leaves` (Abc_NodeConeTruth): simulate the cone.
import * as TT from './truth.js';
export function coneTruth(aig, root, leaves) {
    const n = leaves.length;
    const sim = new Map();
    leaves.forEach((l, i) => sim.set(l, TT.elemVar(i, n)));
    const cone = [];
    const stack = [root];
    const seen = new Set(leaves);
    const order = [];
    // iterative post-order
    const st = [[root, 0]];
    while (st.length) {
        const top = st[st.length - 1];
        const [nd, phase] = top;
        if (seen.has(nd) && phase === 0) { st.pop(); continue; }
        if (!aig.isAnd(nd)) {
            // reached a CI that is not a leaf: cone is not bounded by the cut
            return null;
        }
        if (phase === 0) {
            seen.add(nd);
            top[1] = 1;
            st.push([aig.f1[nd] >> 1, 0]);
            st.push([aig.f0[nd] >> 1, 0]);
        } else {
            st.pop();
            order.push(nd);
        }
    }
    for (const nd of order) {
        const a = aig.f0[nd], b = aig.f1[nd];
        sim.set(nd, TT.mask(TT.and(sim.get(a >> 1), sim.get(b >> 1), a & 1, b & 1), n));
        cone.push(nd);
    }
    return { truth: sim.get(root), cone };
}
