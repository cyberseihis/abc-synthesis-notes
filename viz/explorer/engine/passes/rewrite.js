// `rewrite` (rw / rwz): DAG-aware AIG rewriting with the precomputed library
// of 4-input subgraphs. Mirrors Abc_NtkRewrite / Rwr_NodeRewrite /
// Rwr_CutEvaluate (src/base/abci/abcRewrite.c, src/opt/rwr/rwrEva.c).

import { CutManager, mffc } from '../cuts.js';
import { npn4 } from '../npn4.js';
import { rwrLibrary, classSubgraphs } from '../rwrlib.js';
import { toNetworkCount, fullCost } from '../dec.js';
import { LevelKeeper, commitGraph, litName } from './common.js';

const hex4 = (t) => t.toString(16).toUpperCase().padStart(4, '0');

export function rewritePass(aig, opts, tr) {
    const useZeros = !!opts.useZeros;
    const updateLevel = opts.updateLevel !== false;
    aig.cleanup();
    rwrLibrary();
    const npn = npn4();
    const cm = new CutManager(aig, { nVarsMax: 4, nKeepMax: 250 });
    aig.onUnhash = (n) => cm.cuts.delete(n);
    const lk = new LevelKeeper(aig, updateLevel);
    const nNodes = aig.objCount();
    tr.count('nodesBefore', aig.nAnds);

    for (let id = 1; id < nNodes; id++) {
        if (!aig.isAnd(id) || aig.dead[id]) continue;
        if (opts.only && !opts.only.has(id)) continue;
        const D = tr.begin(id);
        let best = null;
        const bail = (outcome, gain = 0) => {
            tr.end(outcome, gain);
            tr.finish();
        };
        if (aig.fanoutNum(id) > 1000) { bail('skip: fanout > 1000'); continue; }
        lk.ensure();
        const required = lk.required(id);
        const cuts = cm.get(id);
        if (D) {
            D.kind = 'rewrite';
            D.level = aig.level[id];
            D.required = required === Infinity ? null : required;
            D.cuts = [];
            D.pick = null;
        }
        let gainBest = -1;
        // skip the trivial cut (ABC starts at pCut->pNext)
        for (let ci = 1; ci < cuts.length; ci++) {
            const cut = cuts[ci];
            const rec = D ? { leaves: cut.leaves.slice(), truth: hex4(cut.truth) } : null;
            if (rec) D.cuts.push(rec);
            if (cut.leaves.length < 4) { if (rec) rec.status = 'fewer than 4 leaves'; continue; }
            const uTruth = cut.truth & 0xFFFF;
            const perm = npn.perms4[npn.perms[uTruth]];
            const phase = npn.phases[uTruth];
            const fanins = [];
            let bad = false;
            for (let i = 0; i < 4; i++) {
                const leaf = cut.leaves[perm[i]];
                if (aig.dead[leaf]) { bad = true; break; }
                fanins.push((leaf << 1) | ((phase >> i) & 1));
            }
            if (bad) { tr.count('cutsBad'); if (rec) rec.status = 'stale cut (leaf was deleted)'; continue; }
            tr.count('cutsGood');
            let fanout1 = 0;
            for (const f of fanins) if (aig.fanoutNum(f >> 1) === 1) fanout1++;
            if (rec) {
                rec.npnClass = npn.map[uTruth];
                rec.canon = hex4(npn.canons[uTruth]);
                rec.phase = phase;
                rec.perm = perm.slice();
                rec.fanins = fanins.map(l => litName(aig, l));
                rec.faninLits = fanins.slice();
                rec.fanout1 = fanout1;
            }
            if (fanout1 > 2) { if (rec) rec.status = `${fanout1} leaves have fanout 1 (> 2)`; continue; }

            // MFFC with the cut leaves as boundary
            const boundary = new Set(fanins.map(l => l >> 1));
            const cone = mffc(aig, id, boundary);
            const inMffc = new Set(cone);
            const saved = cone.length;
            if (rec) { rec.mffc = cone.slice(); rec.saved = saved; rec.subgraphs = []; }

            // Rwr_CutEvaluate
            const subgraphs = classSubgraphs(uTruth);
            tr.count('subgraphsTried', subgraphs.length);
            let cutGain = -1, cutGraph = null, cutAdded = 0;
            for (let gi = 0; gi < subgraphs.length; gi++) {
                const g = subgraphs[gi].graph;
                for (let k = 0; k < g.nLeaves; k++) g.nodes[k].func = fanins[k];
                const steps = rec ? [] : null;
                const added = toNetworkCount(aig, id, g, saved, required, (n) => inMffc.has(n), steps);
                if (rec) {
                    rec.subgraphs.push({
                        index: gi,
                        graph: g.describe(fanins.map(l => litName(aig, l))),
                        nAnds: g.nNodes,
                        added, gain: added < 0 ? null : saved - added, steps,
                        full: fullCost(aig, id, g, (n) => inMffc.has(n)),
                    });
                }
                if (added === -1) continue;
                if (cutGain < saved - added) { cutGain = saved - added; cutGraph = gi; cutAdded = added; }
            }
            if (rec) { rec.status = cutGraph === null ? 'no usable subgraph' : 'evaluated'; rec.gain = cutGraph === null ? null : cutGain; rec.best = cutGraph; }
            if (opts.force) {
                // a hand-picked candidate: taken whatever it costs
                if (ci - 1 !== opts.force.cut || !subgraphs[opts.force.graph]) continue;
                const g = subgraphs[opts.force.graph].graph;
                for (let k = 0; k < g.nLeaves; k++) g.nodes[k].func = fanins[k];
                const full = fullCost(aig, id, g, (n) => inMffc.has(n));
                if (!full) continue;
                gainBest = saved - full.added;
                best = { ci, cut, fanins, graphIndex: opts.force.graph, subgraphs, compl: (phase >> 4) & 1, saved, added: full.added, npnClass: npn.map[uTruth], mffc: cone };
                continue;
            }
            if (cutGraph !== null && gainBest < cutGain) {
                gainBest = cutGain;
                best = { ci, cut, fanins, graphIndex: cutGraph, subgraphs, compl: (phase >> 4) & 1, saved, added: cutAdded, npnClass: npn.map[uTruth], mffc: cone };
            }
        }

        if (D) D.bestCut = best ? best.ci - 1 : null;
        if (!best) { bail('no candidate'); continue; }
        if (!opts.force && !(gainBest > 0 || (gainBest === 0 && useZeros))) { bail(gainBest === 0 ? 'zero gain' : 'no gain', gainBest); continue; }
        // commit
        const g = best.subgraphs[best.graphIndex].graph.clone();
        for (let k = 0; k < g.nLeaves; k++) g.nodes[k].func = best.fanins[k];
        if (best.compl) g.complement();
        if (D) {
            D.pick = { cut: best.ci - 1, graph: best.graphIndex };
            D.commitGraph = g.describe(best.fanins.map(l => litName(aig, l)));
        }
        const ch = commitGraph(aig, id, g);
        lk.afterReplace(ch.seeds);
        tr.count('nodesRewritten');
        tr.commit({
            gain: gainBest, kind: `class ${best.npnClass}`, created: ch.created, deleted: ch.deleted, ops: ch.ops,
            leaves: best.fanins.map(l => l >> 1), faninLits: best.fanins.slice(), graph: best.graphIndex, newLit: ch.newLit,
        });
        tr.end('rewritten', gainBest);
        if (D) { D.change = ch; }
        tr.finish();
    }
    aig.onUnhash = null;
    tr.count('nodesAfter', aig.nAnds);
}
