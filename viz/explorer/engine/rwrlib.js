// The rewriting library: ABC's precomputed forest of 4-input AIG subgraphs,
// grouped by NPN class (Rwr_ManLoadFromArray + Rwr_ManPreprocess in
// src/opt/rwr/). For each of the 222 classes we keep the list of candidate
// implementations as DecGraphs over 4 leaves, in ABC's order.

import { RWR_SUBGRAPHS_HEX } from './rwrdata.js';
import { npn4 } from './npn4.js';
import { DecGraph, edge, eNode, eCompl } from './dec.js';

let lib = null;

export function rwrLibrary() {
    if (lib) return lib;
    const { canons, map } = npn4();
    const forest = [];
    const table = new Map();          // canonical truth -> [node]
    const addVar = (truth) => {
        forest.push({ id: forest.length, truth, level: 0, volume: 0, used: true, exor: 0, p0: null, c0: 0, p1: null, c1: 0, trav: 0 });
    };
    addVar(0x0000); addVar(0xAAAA); addVar(0xCCCC); addVar(0xF0F0); addVar(0xFF00);

    const words = [];
    for (let i = 0; i < RWR_SUBGRAPHS_HEX.length; i += 4) words.push(parseInt(RWR_SUBGRAPHS_HEX.slice(i, i + 4), 16));

    let trav = 1;
    const volumeOf = (a, b) => {
        trav++;
        let vol = 0;
        const rec = (n) => {
            if (n.used || n.trav === trav) return;
            n.trav = trav; vol++;
            rec(n.p0); rec(n.p1);
        };
        rec(a); rec(b);
        return vol;
    };

    for (let i = 0; ; i++) {
        let e0 = words[2 * i], e1 = words[2 * i + 1];
        if (e0 === 0 && e1 === 0) break;
        const exor = e0 & 1;
        e0 >>= 1;
        const p0 = forest[e0 >> 1], p1 = forest[e1 >> 1];
        const c0 = e0 & 1, c1 = e1 & 1;
        const level = 1 + Math.max(p0.level, p1.level);
        const volume = 1 + volumeOf(p0, p1) + exor;
        let truth;
        if (exor) truth = (p0.truth ^ p1.truth) & 0xFFFF;
        else truth = ((c0 ? ~p0.truth : p0.truth) & (c1 ? ~p1.truth : p1.truth)) & 0xFFFF;
        const node = { id: forest.length, truth, level, volume, used: false, exor, p0, c0, p1, c1, trav: 0 };
        forest.push(node);
        if (truth !== canons[truth]) continue;
        if (!table.has(truth)) table.set(truth, []);
        table.get(truth).push(node);
    }

    // Group by class, in increasing order of canonical truth (ABC iterates
    // i = 0 .. 65535 over pTable).
    const classes = Array.from({ length: 222 }, () => []);
    const keys = [...table.keys()].sort((a, b) => a - b);
    for (const t of keys) for (const node of table.get(t)) classes[map[t]].push(node);

    // Convert each node into a DecGraph (Rwr_NodePreprocess).
    for (const cls of classes) {
        for (const node of cls) {
            node.graph = nodeToGraph(node);
        }
    }

    function nodeToGraph(node) {
        if (node.truth === 0) return DecGraph.const0();
        if (node.truth === 0x00FF) return DecGraph.leaf(3, 4, 1);
        const g = new DecGraph(4);
        trav++;
        const rec = (n) => {
            if (n.used) return edge(n.id - 1, 0);
            if (n.trav === trav) return n.cache;
            n.trav = trav;
            let a = rec(n.p0); if (n.c0) a ^= 1;
            let b = rec(n.p1); if (n.c1) b ^= 1;
            const e = n.exor ? g.addXor(a, b, 0) : g.addAnd(a, b);
            n.cache = e;
            return e;
        };
        g.root = rec(node);
        return g;
    }

    lib = { forest, classes, nLoaded: forest.length - 5 };
    return lib;
}

export function classSubgraphs(truth) {
    const { map } = npn4();
    return rwrLibrary().classes[map[truth & 0xFFFF]];
}

export { eNode, eCompl };
