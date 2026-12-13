// `refactor` (rf / rfz): for each node, grow a reconvergence-driven cut of up
// to N leaves, compute the cone's truth table, take its ISOP (of f or ¬f,
// whichever is smaller), factor it algebraically, and replace the node's
// MFFC if the factored form needs fewer new ANDs. Mirrors Abc_NtkRefactor /
// Abc_NodeRefactor (src/base/abci/abcRefactor.c).

import { reconvCut, mffc, coneTruth } from '../cuts.js';
import { truthToGraph, coverToString } from '../factor.js';
import { DecGraph, toNetworkCount } from '../dec.js';
import * as TT from '../truth.js';
import { LevelKeeper, commitGraph, window, litName } from './common.js';

export function refactorPass(aig, opts, tr) {
    const nodeSizeMax = opts.nodeSizeMax || 10;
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
        const cut = reconvCut(aig, id, nodeSizeMax, 2);
        leaves = cut.leaves;
        const nVars = leaves.length;
        const ct = coneTruth(aig, id, leaves);
        if (D) {
            D.kind = 'refactor';
            D.level = aig.level[id];
            D.required = required === Infinity ? null : required;
            D.cutSteps = cut.steps;
            D.leaves = leaves.slice();
            D.leafNames = leaves.map(l => aig.nodeName(l));
        }
        if (!ct) { bail('cone not bounded by cut'); continue; }
        const truth = ct.truth;
        if (D) { D.cone = ct.cone.slice(); D.truth = TT.toHex(truth, nVars); D.nVars = nVars; }

        // constant cone: always accepted
        if (TT.isConst0(truth) || TT.isConst1(truth, nVars)) {
            const cone0 = mffc(aig, id, null);
            const gain = cone0.length;
            const g = TT.isConst0(truth) ? DecGraph.const0() : DecGraph.const1();
            if (D) { D.constant = TT.isConst0(truth) ? 0 : 1; D.mffc = cone0; D.saved = gain; D.before = window(aig, [id], leaves, cone0); }
            const ch = commitGraph(aig, id, g);
            lk.afterReplace(ch.seeds);
            tr.commit({ gain, kind: 'constant', created: ch.created, deleted: ch.deleted, ops: ch.ops, leaves, newLit: ch.newLit });
            tr.end('replaced by constant', gain);
            if (D) D.change = ch;
            tr.finish(() => window(aig, [ch.newLit >> 1], leaves, []));
            continue;
        }

        const { graph, isop } = truthToGraph(truth, nVars);
        if (D) {
            D.isop = {
                compl: isop.compl,
                cover: coverToString(isop.cubes, nVars, D.leafNames),
                nCubes: isop.cubes.length, nLits: isop.nLits,
                other: isop.alt,
            };
            D.factored = graph.describe(D.leafNames);
            D.factoredAnds = graph.nNodes;
        }
        const boundary = new Set(leaves);
        cone = mffc(aig, id, boundary);
        const inMffc = new Set(cone);
        const saved = cone.length;
        for (let i = 0; i < nVars; i++) graph.nodes[i].func = leaves[i] << 1;
        const steps = D ? [] : null;
        const added = toNetworkCount(aig, id, graph, saved, required, (n) => inMffc.has(n), steps);
        if (D) { D.mffc = cone.slice(); D.saved = saved; D.added = added; D.steps = steps; }
        if (added === -1) { bail(steps && steps.length && /deep/.test(steps[steps.length - 1].verdict) ? 'too deep' : 'no gain (too many new nodes)'); continue; }
        if (saved - added < nMinSaved) { bail(saved - added === 0 ? 'zero gain' : 'no gain', saved - added); continue; }
        const gain = saved - added;
        if (D) D.before = window(aig, [id], leaves, cone);
        const ch = commitGraph(aig, id, graph);
        lk.afterReplace(ch.seeds);
        tr.commit({ gain, kind: `${nVars}-leaf cut`, created: ch.created, deleted: ch.deleted, ops: ch.ops, leaves, newLit: ch.newLit });
        tr.end('refactored', gain);
        if (D) D.change = ch;
        tr.finish(() => window(aig, [ch.newLit >> 1], leaves, ch.created));
    }
}

export { litName };
