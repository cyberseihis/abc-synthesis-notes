// `balance` (b): rebuild every AND "supergate" (maximal single-fanout AND
// tree) as a balanced tree, pairing the two shallowest inputs first.
// Mirrors Abc_NtkBalance / Abc_NodeBalance_rec (src/base/abci/abcBalance.c)
// with the default options (no duplication, not selective, update levels).

import { Aig } from '../aig.js';
import { Mirror } from '../mirror.js';

export function balancePass(oldAig, opts, tr) {
    const updateLevel = opts.updateLevel !== false;
    oldAig.computeLevels();
    const aig = new Aig();
    aig.modelName = oldAig.modelName;
    const copy = new Map();      // old id -> new literal
    copy.set(0, 0);
    for (const id of oldAig.pis) copy.set(id, aig.addPi(oldAig.name[id]));
    aig.nLatches = oldAig.nLatches;
    aig.latchInit = oldAig.latchInit.slice();

    const mirror = tr.mirror = new Mirror(oldAig);
    const lev = (l) => aig.level[l >> 1];
    const idOf = (l) => l >> 1;

    // Abc_NodeBalanceCone_rec: collect supergate inputs (literals of oldAig).
    const collect = (root) => {
        const sup = [], interior = [];
        const marked = new Set();
        let ret = 0;
        const rec = (l, first) => {
            const n = l >> 1;
            if (marked.has(n)) {
                if (sup.includes(l)) return 1;
                if (sup.includes(l ^ 1)) return -1;
                return 0;
            }
            if (!first && ((l & 1) || !oldAig.isAnd(n) || oldAig.fanoutNum(n) > 1 || sup.length > 10000)) {
                sup.push(l);
                marked.add(n);
                return 0;
            }
            if (!first) interior.push(n);
            const r1 = rec(oldAig.f0[n], false);
            const r2 = rec(oldAig.f1[n], false);
            if (r1 === -1 || r2 === -1) return -1;
            return r1 || r2;
        };
        ret = rec(root << 1, true);
        return { sup, interior: interior.reverse(), contradiction: ret === -1, duplicate: ret === 1 };
    };

    const balanceRec = (oldId) => {
        if (copy.has(oldId)) return copy.get(oldId);
        // iterative-ish: recurse via explicit stack on supergate inputs
        const { sup, interior, contradiction, duplicate } = collect(oldId);
        if (contradiction) {
            const D = tr.begin(oldId);
            if (D) Object.assign(D, { kind: 'balance', inputs: sup.slice(), interior, contradiction: true, steps: [], sorted: [], result: 0 });
            copy.set(oldId, 0);
            mirror.settle(aig, oldId, 0, [], interior);
            tr.commit({ gain: 0, kind: 'constant', created: [], deleted: [], ops: mirror.take() });
            tr.end('constant 0 (x·¬x)', 0);
            tr.finish();
            return 0;
        }
        const inputs = sup.map(l => balanceRec(l >> 1) ^ (l & 1));
        const D = tr.begin(oldId);
        const steps = D ? [] : null;
        // sort by decreasing level, then decreasing id
        const v = inputs.slice();
        v.sort((x, y) => (lev(y) - lev(x)) || (idOf(y) - idOf(x)));
        const sorted = v.slice();
        const createdBefore = aig.objCount();
        while (v.length > 1) {
            let left = 0;
            if (updateLevel && v.length >= 3) {
                // Abc_NodeBalanceFindLeft
                let cur = v.length - 2;
                const right = v[cur];
                for (cur--; cur >= 0; cur--) if (lev(v[cur]) !== lev(right)) break;
                left = cur + 1;
            }
            // Abc_NodeBalancePermute: prefer a partner that already exists
            let shared = false;
            const rightB = v.length - 2;
            if (left < rightB) {
                const n1 = v[rightB + 1], n2 = v[rightB];
                for (let i = rightB; i >= left; i--) {
                    const n3 = v[i];
                    if (aig.lookup(n1, n3) >= 0) {
                        shared = true;
                        if (n3 !== n2) { v[i] = n2; v[rightB] = n3; }
                        break;
                    }
                }
            }
            const a = v.pop(), b = v.pop();
            const hit = aig.lookup(a, b) >= 0;
            const r = aig.and(a, b);
            if (steps) steps.push({ a, b, r, level: lev(r), hit, window: [left, rightB] });
            // Abc_VecObjPushUniqueOrderByLevel
            if (!v.includes(r)) {
                v.push(r);
                for (let i = v.length - 1; i > 0; i--) {
                    if (lev(v[i]) <= lev(v[i - 1])) break;
                    [v[i], v[i - 1]] = [v[i - 1], v[i]];
                }
            }
        }
        const res = v[0];
        copy.set(oldId, res);
        const oldLevel = oldAig.level[oldId];
        const newLevel = lev(res);
        const created = [];
        for (let id = createdBefore; id < aig.objCount(); id++) created.push(id);
        mirror.settle(aig, oldId, res, created, interior);
        const ops = mirror.take();
        if (D) {
            // literals are given as the mirror's nodes, levels alongside
            const at = (l) => ({ lit: mirror.lit(l), level: lev(l) });
            Object.assign(D, {
                kind: 'balance', inputs: sup.slice(), interior, duplicate,
                sorted: sorted.map(at),
                steps: steps.map(s => ({ a: at(s.a), b: at(s.b), r: at(s.r), hit: s.hit })),
                oldLevel, newLevel, result: mirror.lit(res),
            });
        }
        // a supergate whose tree comes out the way it was is no change
        if (ops.length) tr.commit({ gain: oldLevel - newLevel, kind: `${sup.length}-input AND`, created: [], deleted: [], leaves: sup.map(l => l >> 1), ops, newLit: mirror.lit(res) });
        const same = !ops.length && sup.length > 2 ? 'already balanced' : 'copied';
        tr.end(!ops.length ? same : newLevel < oldLevel ? 'depth reduced' : 'rebuilt', oldLevel - newLevel, { width: sup.length });
        tr.finish();
        return res;
    };

    // ABC recurses from each CO in order. For very deep AIGs we first warm
    // the memo bottom-up so JS recursion stays shallow (this changes creation
    // order, hence possibly tie-breaking, but not the algorithm).
    if (oldAig.maxLevel() > 1500) {
        const isRoot = new Uint8Array(oldAig.objCount());
        const topo = oldAig.topoAnds();
        for (const l of oldAig.pos) isRoot[l >> 1] = 1;
        for (const id of topo) {
            for (const f of [oldAig.f0[id], oldAig.f1[id]]) {
                const n = f >> 1;
                if (oldAig.isAnd(n) && ((f & 1) || oldAig.fanoutNum(n) > 1)) isRoot[n] = 1;
            }
        }
        for (const id of topo) if (isRoot[id]) balanceRec(id);
    }
    for (let i = 0; i < oldAig.pos.length; i++) {
        const l = oldAig.pos[i];
        const n = l >> 1;
        const nl = oldAig.isAnd(n) ? balanceRec(n) : copy.get(n);
        aig.addPo(nl ^ (l & 1), oldAig.poNames[i]);
    }
    aig.cleanup();
    mirror.finish(aig);
    return { aig };
}
