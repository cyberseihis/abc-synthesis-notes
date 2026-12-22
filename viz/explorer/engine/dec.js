// Decomposition graphs (ABC's Dec_Graph_t, src/bool/dec/): a small AIG over
// numbered leaves, used as the "replacement candidate" by rewrite, refactor
// and resub. Edges are plain ints: (node << 1) | complement.

import * as TT from './truth.js';

export const edge = (node, compl) => (node << 1) | (compl ? 1 : 0);
export const eNode = (e) => e >> 1;
export const eCompl = (e) => e & 1;

export class DecGraph {
    constructor(nLeaves) {
        this.nLeaves = nLeaves;
        // nodes[i] for i < nLeaves are leaves; others have e0/e1.
        this.nodes = [];
        for (let i = 0; i < nLeaves; i++) this.nodes.push({ e0: -1, e1: -1, func: -1, level: 0 });
        this.root = -1;      // edge
        this.isConst = false;
    }

    static const0() { const g = new DecGraph(0); g.isConst = true; g.root = edge(0, 1); return g; }
    static const1() { const g = new DecGraph(0); g.isConst = true; g.root = edge(0, 0); return g; }
    static leaf(i, nLeaves, compl) {
        const g = new DecGraph(nLeaves);
        g.root = edge(i, compl);
        return g;
    }

    get nNodes() { return this.nodes.length - this.nLeaves; }
    isVar() { return !this.isConst && eNode(this.root) < this.nLeaves; }
    complement() { this.root ^= 1; }

    addAnd(e0, e1) {
        this.nodes.push({ e0, e1, func: -1, level: 0 });
        return edge(this.nodes.length - 1, 0);
    }
    addOr(e0, e1) {
        // ABC: AND of complemented inputs, complemented output
        return this.addAnd(e0 ^ 1, e1 ^ 1) ^ 1;
    }
    addXor(e0, e1, type = 0) {
        if (type === 0) {
            const n0 = this.addAnd(e0 ^ 1, e1);
            const n1 = this.addAnd(e0, e1 ^ 1);
            return this.addOr(n0, n1);
        }
        const n0 = this.addAnd(e0, e1);
        const n1 = this.addAnd(e0 ^ 1, e1 ^ 1);
        return this.addOr(n0, n1) ^ 1;
    }

    clone() {
        const g = new DecGraph(this.nLeaves);
        g.nodes = this.nodes.map(n => ({ ...n }));
        g.root = this.root;
        g.isConst = this.isConst;
        return g;
    }

    // Truth table over the leaves (for verification / display).
    truth() {
        const n = this.nLeaves;
        if (this.isConst) return TT.constTT(eCompl(this.root) ? 0 : 1, n);
        const tts = [];
        for (let i = 0; i < this.nodes.length; i++) {
            if (i < n) { tts.push(TT.elemVar(i, n)); continue; }
            const nd = this.nodes[i];
            tts.push(TT.mask(TT.and(tts[eNode(nd.e0)], tts[eNode(nd.e1)], eCompl(nd.e0), eCompl(nd.e1)), n));
        }
        return TT.notCond(tts[eNode(this.root)], eCompl(this.root), n);
    }

    // Compact JSON for the trace / UI.
    describe(leafNames) {
        return {
            nLeaves: this.nLeaves,
            leaves: leafNames || null,
            nodes: this.nodes.slice(this.nLeaves).map(nd => [nd.e0, nd.e1]),
            root: this.root,
            isConst: this.isConst,
        };
    }
}

// Dec_GraphToNetworkCount: how many new AIG nodes would building `g` cost,
// given that some of them may already exist (structural hashing) and nodes
// labelled as part of the MFFC (`inMffc(id)`) will be freed. Returns -1 if
// over budget (NodeMax), over the level limit, or if the graph reproduces the
// root itself. `steps`, if given, receives a per-node account for tracing.
export function toNetworkCount(aig, rootId, g, nodeMax, levelMax, inMffc, steps) {
    if (g.isConst || g.isVar()) return 0;
    for (let i = 0; i < g.nLeaves; i++) {
        const nd = g.nodes[i];
        nd.level = aig.level[nd.func >> 1];
    }
    let counter = 0;
    for (let i = g.nLeaves; i < g.nodes.length; i++) {
        const nd = g.nodes[i];
        const n0 = g.nodes[eNode(nd.e0)], n1 = g.nodes[eNode(nd.e1)];
        let lit = -1, l0 = -1, l1 = -1;
        if (n0.func >= 0 && n1.func >= 0) {
            l0 = n0.func ^ eCompl(nd.e0);
            l1 = n1.func ^ eCompl(nd.e1);
            lit = aig.lookup(l0, l1);
            if (lit >= 0 && (lit >> 1) === rootId) {
                if (steps) steps.push({ node: i, verdict: 'is-root', lit });
                return -1;
            }
        }
        let isNew = false;
        if (lit < 0 || inMffc(lit >> 1)) {
            isNew = true;
            if (++counter > nodeMax) {
                if (steps) steps.push({ node: i, verdict: 'over-budget', lit, counter });
                return -1;
            }
        }
        let levelNew = 1 + Math.max(n0.level, n1.level);
        if (lit >= 0) {
            if ((lit >> 1) === 0) levelNew = 0;
            else if ((lit >> 1) === (l0 >> 1)) levelNew = aig.level[l0 >> 1];
            else if ((lit >> 1) === (l1 >> 1)) levelNew = aig.level[l1 >> 1];
        }
        if (steps) {
            steps.push({
                node: i, lit,
                verdict: lit < 0 ? 'new' : (isNew ? 'reuse-mffc' : 'reuse'),
                level: levelNew,
            });
        }
        if (levelNew > levelMax) {
            if (steps) steps[steps.length - 1].verdict += ' / too-deep';
            return -1;
        }
        nd.func = lit;
        nd.level = levelNew;
    }
    return counter;
}

// What building `g` costs with no limits: { added, level }, or null when the
// graph would rebuild the root itself.
export function fullCost(aig, rootId, g, inMffc) {
    if (g.isConst) return { added: 0, level: 0 };
    if (g.isVar()) return { added: 0, level: aig.level[g.nodes[eNode(g.root)].func >> 1] };
    const steps = [];
    const added = toNetworkCount(aig, rootId, g, Infinity, Infinity, inMffc, steps);
    return added < 0 ? null : { added, level: g.nodes[eNode(g.root)].level, steps };
}

// Dec_GraphToNetwork: build the graph in the AIG; returns the root literal and
// the list of AND nodes that were freshly created.
export function toNetwork(aig, g) {
    if (g.isConst) return { lit: eCompl(g.root) ? 0 : 1, created: [] };
    if (g.isVar()) return { lit: g.nodes[eNode(g.root)].func ^ eCompl(g.root), created: [] };
    const created = [];
    for (let i = g.nLeaves; i < g.nodes.length; i++) {
        const nd = g.nodes[i];
        const l0 = g.nodes[eNode(nd.e0)].func ^ eCompl(nd.e0);
        const l1 = g.nodes[eNode(nd.e1)].func ^ eCompl(nd.e1);
        const before = aig.objCount();
        nd.func = aig.and(l0, l1);
        if (aig.objCount() > before) created.push(nd.func >> 1);
    }
    return { lit: g.nodes[eNode(g.root)].func ^ eCompl(g.root), created };
}
