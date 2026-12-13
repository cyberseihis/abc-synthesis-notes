// `resub` (rs / rsz): Boolean resubstitution. For each node: take a
// reconvergence-driven cut of up to K leaves, collect "divisors" (nodes in
// the window outside the node's MFFC), simulate all of them exhaustively over
// the cut, and try to re-express the node as a constant, an existing divisor,
// or one/two new gates over divisors. Mirrors Abc_NtkResubstitute /
// Abc_ManResubEval (src/base/abci/abcResub.c) without don't-cares.

import { reconvCut, mffc } from '../cuts.js';
import { DecGraph, edge } from '../dec.js';
import * as TT from '../truth.js';
import { LevelKeeper, commitGraph, window, litName } from './common.js';

const DIV1_MAX = 150, DIV2_MAX = 500;

export function resubPass(aig, opts, tr) {
    const cutMax = opts.cutMax || 8;
    const nSteps = opts.steps === undefined ? 1 : opts.steps;
    const useZeros = !!opts.useZeros;
    const nMinSaved = useZeros ? 0 : 1;
    const updateLevel = opts.updateLevel !== false;
    aig.cleanup();
    const lk = new LevelKeeper(aig, updateLevel);
    const nNodes = aig.objCount();

    for (let id = 1; id < nNodes; id++) {
        if (!aig.isAnd(id) || aig.dead[id]) continue;
        if (opts.only && !opts.only.has(id)) continue;
        const D = tr.begin(id);
        let leaves = null, cone = null;
        const bail = (outcome, gain = 0) => {
            if (D) D.before = window(aig, [id], leaves, cone || []);
            tr.end(outcome, gain);
            tr.finish();
        };
        if (aig.fanoutNum(id) > 1000) { bail('skip: fanout > 1000'); continue; }
        lk.ensure();
        const required = lk.required(id);
        const cut = reconvCut(aig, id, cutMax, 100000);
        leaves = cut.leaves;
        const res = evalNode(aig, id, leaves, nSteps, required, cutMax, D);
        cone = res.mffc;
        if (!res.graph) { bail(res.reason || 'no resubstitution', 0); continue; }
        if (res.gain < nMinSaved) { bail(res.gain === 0 ? 'zero gain' : 'no gain', res.gain); continue; }
        if (D) D.before = window(aig, [id], leaves, cone);
        const ch = commitGraph(aig, id, res.graph);
        lk.afterReplace(ch.seeds);
        tr.commit({ gain: res.gain, kind: res.kind, created: ch.created, deleted: ch.deleted, ops: ch.ops, leaves, newLit: ch.newLit });
        tr.count('resub:' + res.kind);
        tr.end('resubstituted', res.gain);
        if (D) D.change = ch;
        tr.finish(() => window(aig, [ch.newLit >> 1], leaves, ch.created));
    }
}

function evalNode(aig, root, leaves, nSteps, required, cutMax, D) {
    const nLeaves = leaves.length;
    // MFFC inside the cut (Abc_NodeMffcInside), root last
    const cone = mffc(aig, root, new Set(leaves));
    const nMffc = cone.length;
    if (D) {
        D.kind = 'resub';
        D.level = aig.level[root];
        D.required = required === Infinity ? null : required;
        D.leaves = leaves.slice();
        D.mffc = cone.slice();
        D.steps = nSteps;
    }

    // ---- collect divisors (Abc_ManResubCollectDivs)
    const inMffc = new Set(cone);
    const divs = leaves.slice();
    const isDiv = new Set(leaves);
    const collect = (n) => {
        if (isDiv.has(n)) return;
        isDiv.add(n);
        collect(aig.f0[n] >> 1);
        collect(aig.f1[n] >> 1);
        if (!inMffc.has(n)) divs.push(n);
    };
    // the recursion visits the MFFC too but only keeps non-MFFC nodes
    collect(root);
    // simulation storage holds DIV1_MAX vectors, K of them for the leaves
    const nCone = divs.length - nLeaves;
    if (nCone + nMffc >= DIV1_MAX - cutMax) {
        if (D) D.reason = 'too many divisors';
        return { graph: null, mffc: cone, reason: 'too many divisors' };
    }
    const limit = DIV1_MAX - cutMax - (nCone + nMffc);
    let added = 0;
    outer:
    for (let i = 0; i < divs.length; i++) {
        const n = divs[i];
        if (aig.fanoutNum(n) > 100) continue;
        for (const fo of aig.fanouts[n]) {
            if (aig.dead[fo] || isDiv.has(fo) || aig.level[fo] > required) continue;
            const a = aig.f0[fo] >> 1, b = aig.f1[fo] >> 1;
            if (isDiv.has(a) && isDiv.has(b)) {
                if (a === root || b === root) continue;
                divs.push(fo);
                isDiv.add(fo);
                if (++added === limit) break outer;
            }
        }
    }
    const nDivs = divs.length;
    const all = divs.concat(cone);

    // ---- simulate (Abc_ManResubSimulate), normalising phase so bit 0 is 0
    const sim = new Map();
    const phase = new Map();
    leaves.forEach((l, i) => sim.set(l, TT.elemVar(i, nLeaves)));
    for (let i = nLeaves; i < all.length; i++) {
        const n = all[i];
        const a = aig.f0[n], b = aig.f1[n];
        sim.set(n, TT.mask(TT.and(sim.get(a >> 1), sim.get(b >> 1), a & 1, b & 1), nLeaves));
    }
    for (const n of all) {
        const s = sim.get(n);
        const ph = s[0] & 1;
        phase.set(n, ph);
        if (ph) sim.set(n, TT.not(s, nLeaves));
    }
    const R = sim.get(root);
    const nW = R.length;
    const full = TT.constTT(1, nLeaves);
    const val = (d) => d.c ? TT.mask(TT.not(sim.get(d.n), nLeaves), nLeaves) : sim.get(d.n);
    const eq = (x) => { for (let w = 0; w < nW; w++) if (((x[w] ^ R[w]) & full[w]) !== 0) return false; return true; };
    const bits = (n) => TT.toBits(sim.get(n), nLeaves);

    if (D) {
        D.divisors = divs.map((n, i) => ({ id: n, name: aig.nodeName(n), level: aig.level[n], leaf: i < nLeaves, sim: bits(n), phase: phase.get(n) }));
        D.rootSim = bits(root);
        D.rootPhase = phase.get(root);
        D.nDivs = nDivs;
        D.mffcSims = cone.map(n => ({ id: n, sim: bits(n) }));
        D.tried = [];
    }
    const tried = (stage, outcome, extra) => { if (D) D.tried.push({ stage, outcome, ...extra }); };
    const rootPh = phase.get(root);

    // graph builders (Abc_ManResubQuit*): leaves of the DecGraph are divisors
    const finish = (g, kind, gain, used) => {
        if (rootPh) g.complement();
        if (D) {
            D.result = { kind, gain, graph: g.describe(used.map(u => aig.nodeName(u))), used };
        }
        return { graph: g, gain, kind, mffc: cone };
    };
    const leafEdge = (g, i, d) => edge(i, phase.get(d.n) ^ (d.c ? 1 : 0));

    // constant
    if (TT.isConst0(R)) {
        tried('constant', 'found');
        const g = DecGraph.const0();
        if (rootPh) g.complement();
        if (D) D.result = { kind: 'const', gain: nMffc, graph: g.describe([]), used: [] };
        return { graph: g, gain: nMffc, kind: 'const', mffc: cone };
    }
    tried('constant', 'no');

    // a single divisor equal to the root (Divs0)
    for (let i = 0; i < nDivs; i++) {
        const n = divs[i];
        if (TT.equal(sim.get(n), R)) {
            tried('equal divisor', 'found', { divs: [n] });
            const g = new DecGraph(1);
            g.nodes[0].func = n << 1;
            g.root = edge(0, phase.get(n));
            return finish(g, 'divisor', nMffc, [n]);
        }
    }
    tried('equal divisor', 'no');
    if (nSteps === 0 || nMffc === 1) {
        const why = nMffc === 1 ? 'MFFC has 1 node: a new gate cannot save anything' : 'steps = 0';
        if (D) D.reason = why;
        return { graph: null, mffc: cone, reason: why };
    }

    // unate classification (Abc_ManResubDivsS)
    const up = [], un = [], bin = [];
    for (let i = 0; i < nDivs; i++) {
        const n = divs[i];
        if (aig.level[n] > required - 1) continue;
        const s = sim.get(n);
        let ok = true;
        for (let w = 0; w < nW && ok; w++) if ((s[w] & ~R[w] & full[w]) !== 0) ok = false;
        if (ok) { up.push({ n, c: 0 }); continue; }
        ok = true;
        for (let w = 0; w < nW && ok; w++) if ((~s[w] & ~R[w] & full[w]) !== 0) ok = false;
        if (ok) { up.push({ n, c: 1 }); continue; }
        ok = true;
        for (let w = 0; w < nW && ok; w++) if ((~s[w] & R[w] & full[w]) !== 0) ok = false;
        if (ok) { un.push({ n, c: 0 }); continue; }
        ok = true;
        for (let w = 0; w < nW && ok; w++) if ((s[w] & R[w] & full[w]) !== 0) ok = false;
        if (ok) { un.push({ n, c: 1 }); continue; }
        bin.push(n);
    }
    if (D) D.unate = { positive: up.map(d => (d.c ? '¬' : '') + aig.nodeName(d.n)), negative: un.map(d => (d.c ? '¬' : '') + aig.nodeName(d.n)), binate: bin.length };

    const orOf = (ds) => { const r = new Uint32Array(nW); for (const d of ds) { const v = val(d); for (let w = 0; w < nW; w++) r[w] |= v[w]; } return r; };
    const andOf = (ds) => { const r = full.slice(); for (const d of ds) { const v = val(d); for (let w = 0; w < nW; w++) r[w] &= v[w]; } return r; };

    // one new gate (Abc_ManResubDivs1): OR of two positive-unate, AND of two negative-unate
    for (let i = 0; i < up.length; i++) for (let k = i + 1; k < up.length; k++) {
        if (eq(orOf([up[i], up[k]]))) {
            tried('OR of 2 divisors', 'found', { divs: [up[i].n, up[k].n] });
            const g = new DecGraph(2);
            g.nodes[0].func = up[i].n << 1; g.nodes[1].func = up[k].n << 1;
            g.root = g.addOr(leafEdge(g, 0, up[i]), leafEdge(g, 1, up[k]));
            return finish(g, 'OR', nMffc - 1, [up[i].n, up[k].n]);
        }
    }
    for (let i = 0; i < un.length; i++) for (let k = i + 1; k < un.length; k++) {
        if (eq(andOf([un[i], un[k]]))) {
            tried('AND of 2 divisors', 'found', { divs: [un[i].n, un[k].n] });
            const g = new DecGraph(2);
            g.nodes[0].func = un[i].n << 1; g.nodes[1].func = un[k].n << 1;
            g.root = g.addAnd(leafEdge(g, 0, un[i]), leafEdge(g, 1, un[k]));
            return finish(g, 'AND', nMffc - 1, [un[i].n, un[k].n]);
        }
    }
    tried('one new gate', 'no', { candidates: up.length + un.length });
    if (nSteps === 1 || nMffc === 2) {
        const why = nMffc === 2 ? 'MFFC has 2 nodes: two new gates cannot save anything' : 'one-gate resubstitution failed (-N 1)';
        if (D) D.reason = why;
        return { graph: null, mffc: cone, reason: why };
    }

    // two new gates, single-level: OR/AND of three unate divisors (Divs12)
    const tryTriple = (list, isOr) => {
        for (let i = 0; i < list.length; i++) for (let k = i + 1; k < list.length; k++) for (let j = k + 1; j < list.length; j++) {
            const ds = [list[i], list[k], list[j]];
            if (!eq(isOr ? orOf(ds) : andOf(ds))) continue;
            const lm = Math.max(...ds.map(d => aig.level[d.n]));
            const atMax = ds.filter(d => aig.level[d.n] === lm);
            if (atMax.length > 1) continue;
            const max = atMax[0];
            const [m0, m1] = ds.filter(d => d !== max);
            const g = new DecGraph(3);
            g.nodes[0].func = m0.n << 1; g.nodes[1].func = m1.n << 1; g.nodes[2].func = max.n << 1;
            const e01 = isOr ? g.addOr(leafEdge(g, 0, m0), leafEdge(g, 1, m1)) : g.addAnd(leafEdge(g, 0, m0), leafEdge(g, 1, m1));
            g.root = isOr ? g.addOr(leafEdge(g, 2, max), e01) : g.addAnd(leafEdge(g, 2, max), e01);
            tried(isOr ? 'OR of 3 divisors' : 'AND of 3 divisors', 'found', { divs: [m0.n, m1.n, max.n] });
            return finish(g, isOr ? 'OR3' : 'AND3', nMffc - 2, [m0.n, m1.n, max.n]);
        }
        return null;
    };
    let r = tryTriple(up, true) || tryTriple(un, false);
    if (r) return r;
    tried('three-input gate', 'no');

    // two new gates, two-level (Abc_ManResubDivsD + Divs2): d0 OR (d1 op d2)
    const up2 = [], un2 = [];
    for (let i = 0; i < bin.length; i++) {
        if (aig.level[bin[i]] > required - 2) continue;
        for (let k = i + 1; k < bin.length; k++) {
            if (aig.level[bin[k]] > required - 2) continue;
            const a = sim.get(bin[i]), b = sim.get(bin[k]);
            const combos = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 1]];  // [ca, cb, isOr]
            const upRoom = up2.length < DIV2_MAX, unRoom = un2.length < DIV2_MAX;
            for (const [ca, cb, isOr] of combos) {
                // positive: (pair) implies R
                if (upRoom) {
                    let ok = true;
                    for (let w = 0; w < nW && ok; w++) {
                        const x = isOr ? (a[w] | b[w]) : ((ca ? ~a[w] : a[w]) & (cb ? ~b[w] : b[w]));
                        if ((x & ~R[w] & full[w]) !== 0) ok = false;
                    }
                    if (ok) up2.push({ a: bin[i], ca: isOr ? 0 : ca, b: bin[k], cb: isOr ? 0 : cb, isOr });
                }
                if (unRoom) {
                    let ok = true;
                    for (let w = 0; w < nW && ok; w++) {
                        const x = isOr ? (a[w] | b[w]) : ((ca ? ~a[w] : a[w]) & (cb ? ~b[w] : b[w]));
                        if ((~x & R[w] & full[w]) !== 0) ok = false;
                    }
                    if (ok) un2.push({ a: bin[i], ca: isOr ? 0 : ca, b: bin[k], cb: isOr ? 0 : cb, isOr });
                }
            }
        }
    }
    const pairVal = (p) => {
        const a = sim.get(p.a), b = sim.get(p.b), r2 = new Uint32Array(nW);
        for (let w = 0; w < nW; w++) r2[w] = p.isOr ? (a[w] | b[w]) : ((p.ca ? ~a[w] : a[w]) & (p.cb ? ~b[w] : b[w]));
        return r2;
    };
    const build2 = (d0, p, outerOr) => {
        const g = new DecGraph(3);
        g.nodes[0].func = d0.n << 1; g.nodes[1].func = p.a << 1; g.nodes[2].func = p.b << 1;
        const e1 = edge(1, phase.get(p.a) ^ p.ca), e2 = edge(2, phase.get(p.b) ^ p.cb);
        const inner = p.isOr ? g.addOr(edge(1, phase.get(p.a)), edge(2, phase.get(p.b))) : g.addAnd(e1, e2);
        g.root = outerOr ? g.addOr(leafEdge(g, 0, d0), inner) : g.addAnd(leafEdge(g, 0, d0), inner);
        return g;
    };
    for (const d0 of up) for (const p of up2) {
        const v0 = val(d0), pv = pairVal(p), x = new Uint32Array(nW);
        for (let w = 0; w < nW; w++) x[w] = v0[w] | pv[w];
        if (eq(x)) {
            tried('d OR (d1·d2)', 'found', { divs: [d0.n, p.a, p.b] });
            return finish(build2(d0, p, true), 'OR-AND', nMffc - 2, [d0.n, p.a, p.b]);
        }
    }
    for (const d0 of un) for (const p of un2) {
        const v0 = val(d0), pv = pairVal(p), x = new Uint32Array(nW);
        for (let w = 0; w < nW; w++) x[w] = v0[w] & pv[w];
        if (eq(x)) {
            tried('d AND (d1+d2)', 'found', { divs: [d0.n, p.a, p.b] });
            return finish(build2(d0, p, false), 'AND-OR', nMffc - 2, [d0.n, p.a, p.b]);
        }
    }
    tried('two-level gate pair', 'no', { pairs: up2.length + un2.length });
    if (D) D.reason = 'no resubstitution with up to 2 new gates';
    return { graph: null, mffc: cone, reason: 'no resubstitution found' };
}

export { litName };
