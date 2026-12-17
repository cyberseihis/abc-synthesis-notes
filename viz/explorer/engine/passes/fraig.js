// `fraig`: build a functionally reduced AIG. Nodes are re-created in
// topological order; each new node is simulated on random patterns, and if
// its signature matches an existing node (up to complement) a SAT call
// decides whether they are truly equivalent. Proven pairs are merged;
// counterexamples become new simulation patterns that split the classes.
//
// This follows the scheme of ABC's FRAIG package (src/sat/fraig, Mishchenko
// et al., "FRAIGs: A Unifying Representation for Logic Synthesis and
// Verification", 2005) but is an independent, simplified implementation:
// its random patterns and SAT solver are not ABC's, so the exact sequence of
// SAT calls differs. The merged result is the same up to undecided calls.

import { Aig } from '../aig.js';
import { Solver, encodeCones } from '../sat.js';
import { captureWindow } from '../trace.js';

const RAND_WORDS = 64;     // 2048 random patterns, as fraig's -R default
const DYN_WORDS = 64;      // room for 2048 counterexample patterns

export function fraigPass(oldAig, opts, tr) {
    const conflictLimit = opts.conflicts || 100;
    const g = new Aig();
    g.modelName = oldAig.modelName;
    g.nLatches = oldAig.nLatches;
    g.latchInit = oldAig.latchInit.slice();
    const copy = new Map([[0, 0]]);
    const W = RAND_WORDS + DYN_WORDS;
    const sims = [new Uint32Array(W)];          // indexed by new node id
    let seed = 0x9E3779B9;
    const rnd = () => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed; };
    for (const id of oldAig.pis) {
        const l = g.addPi(oldAig.name[id]);
        copy.set(id, l);
        const s = new Uint32Array(W);
        for (let w = 0; w < RAND_WORDS; w++) s[w] = rnd();
        sims[l >> 1] = s;
    }
    let nCex = 0;
    const nActive = () => RAND_WORDS + Math.ceil(nCex / 32);

    const simOf = (l) => {
        const s = sims[l >> 1];
        if (!(l & 1)) return s;
        const r = new Uint32Array(W);
        for (let w = 0; w < W; w++) r[w] = ~s[w];
        return r;
    };
    const andSim = (a, b) => {
        const sa = sims[a >> 1], sb = sims[b >> 1], ca = a & 1 ? 0xFFFFFFFF : 0, cb = b & 1 ? 0xFFFFFFFF : 0;
        const r = new Uint32Array(W);
        const n = nActive();
        for (let w = 0; w < n; w++) r[w] = (sa[w] ^ ca) & (sb[w] ^ cb);
        return r;
    };
    // signature normalised so that pattern 0 gives 0
    const key = (s) => {
        const ph = s[0] & 1;
        let h = 2166136261;
        const n = nActive();
        for (let w = 0; w < n; w++) { h ^= (ph ? ~s[w] : s[w]) >>> 0; h = Math.imul(h, 16777619); }
        return { h: h >>> 0, ph };
    };
    const sameUpTo = (s1, s2, ph) => {
        const n = nActive(), m = ph ? 0xFFFFFFFF : 0;
        for (let w = 0; w < n; w++) if (s1[w] !== ((s2[w] ^ m) >>> 0)) return false;
        return true;
    };
    let classes = new Map();
    const addToClasses = (id) => {
        const k = key(sims[id]);
        if (!classes.has(k.h)) classes.set(k.h, []);
        classes.get(k.h).push(id);
    };
    const rebuildClasses = () => {
        classes = new Map();
        classes.set(key(sims[0]).h, [0]);
        for (let id = 1; id < g.objCount(); id++) if (g.isAnd(id) || g.isCi(id)) addToClasses(id);
    };
    rebuildClasses();

    // add a counterexample (assignment of new-AIG CIs) as a pattern
    const addCex = (model, varMap) => {
        if (nCex >= DYN_WORDS * 32) return false;
        const w = RAND_WORDS + (nCex >> 5), bit = 1 << (nCex & 31);
        nCex++;
        for (const id of g.pis) {
            const v = varMap.get(id);
            const val = v === undefined ? (rnd() & 1) : model[v] === 1 ? 1 : 0;
            if (val) sims[id][w] |= bit; else sims[id][w] &= ~bit;
        }
        for (let id = 1; id < g.objCount(); id++) {
            if (!g.isAnd(id)) continue;
            const a = g.f0[id], b = g.f1[id];
            const va = (sims[a >> 1][w] ^ (a & 1 ? 0xFFFFFFFF : 0)), vb = (sims[b >> 1][w] ^ (b & 1 ? 0xFFFFFFFF : 0));
            sims[id][w] = va & vb;
        }
        rebuildClasses();
        return true;
    };

    // is AND(a, b) equal to literal `c`?  true / false (+model) / null
    const prove = (a, b, c) => {
        const solver = new Solver();
        const varMap = encodeCones(g, [a, b, c], solver);
        const x = solver.newVar();
        const la = (varMap.get(a >> 1) << 1) | (a & 1);
        const lb = (varMap.get(b >> 1) << 1) | (b & 1);
        const lx = x << 1;
        solver.addClause([lx ^ 1, la]);
        solver.addClause([lx ^ 1, lb]);
        solver.addClause([lx, la ^ 1, lb ^ 1]);
        const lc = (varMap.get(c >> 1) << 1) | (c & 1);
        // x != c
        solver.addClause([lx, lc]);
        solver.addClause([lx ^ 1, lc ^ 1]);
        const r = solver.solve(conflictLimit);
        tr.count('satCalls');
        if (r === false) return { equal: true, conflicts: solver.conflicts };
        if (r === null) return { equal: null, conflicts: solver.conflicts };
        return { equal: false, conflicts: solver.conflicts, model: solver.model(), varMap };
    };

    const topo = oldAig.topoAnds();
    for (const oid of topo) {
        const D = tr.begin(oid);
        const fa = oldAig.f0[oid], fb = oldAig.f1[oid];
        const a = copy.get(fa >> 1) ^ (fa & 1), b = copy.get(fb >> 1) ^ (fb & 1);
        const hit = g.lookup(a, b);
        if (D) { D.kind = 'fraig'; D.fanins = [a, b]; D.tries = []; D.before = captureWindow(oldAig, [oid], { depth: 3 }); }
        if (hit >= 0) {
            copy.set(oid, hit);
            if (D) D.strashHit = hit;
            tr.end('structural duplicate', 0);
            tr.finish(() => captureWindow(g, [hit >> 1], { depth: 3 }));
            continue;
        }
        let s = andSim(a, b);
        let merged = -1, undecided = false;
        for (let guard = 0; guard < 64 && merged < 0; guard++) {
            const k = key(s);
            const cands = (classes.get(k.h) || []).filter(c => sameUpTo(s, sims[c], (k.ph ^ (sims[c][0] & 1))));
            if (!cands.length) break;
            let refined = false;
            for (const cnd of cands) {
                const rel = (s[0] & 1) ^ (sims[cnd][0] & 1);
                const target = (cnd << 1) | rel;
                const res = prove(a, b, target);
                const entry = { cand: cnd, rel, result: res.equal === true ? 'proved equal' : res.equal === null ? 'undecided' : 'counterexample', conflicts: res.conflicts };
                if (res.equal === true) {
                    merged = target;
                    if (D) D.tries.push(entry);
                    break;
                }
                if (res.equal === null) {
                    undecided = true;
                    tr.count('satUndecided');
                    if (D) D.tries.push(entry);
                    continue;
                }
                // counterexample: refine and re-check classes
                tr.count('satCounterexamples');
                if (D) {
                    entry.cex = g.pis.filter(id => res.varMap.has(id)).map(id => [g.nodeName(id), res.model[res.varMap.get(id)] === 1 ? 1 : 0]);
                    D.tries.push(entry);
                }
                if (addCex(res.model, res.varMap)) {
                    s = andSim(a, b);
                    refined = true;
                    break;
                }
            }
            if (!refined) break;
        }
        if (merged >= 0) {
            copy.set(oid, merged);
            tr.commit({ gain: 1, kind: merged >> 1 === 0 ? 'constant' : 'merged', created: [], deleted: [] });
            tr.end('merged with equivalent', 1);
            tr.finish(() => captureWindow(g, [merged >> 1], { depth: 3 }));
            continue;
        }
        const l = g.and(a, b);
        sims[l >> 1] = s;
        addToClasses(l >> 1);
        copy.set(oid, l);
        tr.end(undecided ? 'kept (SAT undecided)' : 'kept (unique signature)', 0);
        tr.finish(() => captureWindow(g, [l >> 1], { depth: 3 }));
    }
    for (let i = 0; i < oldAig.pos.length; i++) {
        const l = oldAig.pos[i];
        g.addPo(copy.get(l >> 1) ^ (l & 1), oldAig.poNames[i]);
    }
    g.cleanup();
    tr.count('patterns', RAND_WORDS * 32 + nCex);
    const origMap = {};
    for (const [k, v] of copy) origMap[k] = v;
    return { aig: g, origMap };
}
