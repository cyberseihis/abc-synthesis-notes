// Trace recording for passes.
//
// Every pass reports, for each node it visits, a compact "visit" record
// (node, outcome, gain). Full candidate-level detail is too large to keep for
// every node of a real circuit, so it is produced on demand: the pass is
// re-run deterministically from its start snapshot with a probe set on one
// visit index, and the tracer captures everything about that visit (and the
// AIG around it, before and after) and stops the pass there.

export class ProbeDone extends Error {
    constructor(result) { super('probe done'); this.result = result; }
}

export class PassTracer {
    constructor(probe = null) {
        this.probe = probe;       // { visit: index } or null
        this.visits = [];         // { node, outcome, gain, commit }
        this.commits = [];        // { visit, node, gain, kind, created, deleted }
        this.counters = {};
        this.detail = null;       // detail object while probing the target visit
        this.cur = -1;
        this.notes = [];
    }

    count(key, n = 1) { this.counters[key] = (this.counters[key] || 0) + n; }

    begin(node, label) {
        this.cur = this.visits.length;
        this.visits.push({ node, label: label || null, outcome: 'pending', gain: 0, commit: -1 });
        if (this.probe && this.probe.visit === this.cur) {
            this.detail = { visit: this.cur, node };
            return this.detail;
        }
        return null;
    }

    // Is the current visit the probed one?
    get on() { return this.detail !== null && this.detail.visit === this.cur; }

    end(outcome, gain = 0, extra = null) {
        const v = this.visits[this.cur];
        v.outcome = outcome;
        v.gain = gain;
        if (extra) Object.assign(v, extra);
        this.count('outcome:' + outcome);
    }

    commit(info) {
        const v = this.visits[this.cur];
        v.commit = this.commits.length;
        this.commits.push({ visit: this.cur, node: v.node, ...info });
        return v.commit;
    }

    // Called by passes right after a visit finishes (whether or not it
    // committed). When probing, throws to stop the pass.
    finish(captureAfter) {
        if (this.on) {
            if (captureAfter) this.detail.after = captureAfter();
            this.detail.record = this.visits[this.cur];
            throw new ProbeDone(this.detail);
        }
    }
}

// ---- Windows: the slice of the AIG shown around a visit ---------------------

// Capture a subgraph of `aig` around `focus` node ids: their transitive
// fanin down to `depth` levels (or stopping at `stopAt` ids), plus one level
// of fanouts. If the whole AIG is small, capture all of it.
export function captureWindow(aig, focus, { depth = 3, stopAt = null, fullLimit = 40, extra = [], maxNodes = 260 } = {}) {
    const ids = new Set();
    const live = (id) => !aig.dead[id];
    if (aig.nAnds <= fullLimit) {
        for (let id = 0; id < aig.objCount(); id++) {
            if (aig.dead[id]) continue;
            if (aig.isAnd(id) || aig.isCi(id)) ids.add(id);
        }
        // drop dangling nodes not reachable (should not exist)
        return serializeWindow(aig, ids, true);
    }
    const frontier = [];
    const queued = new Set();
    for (const f of focus) if (f >= 0 && live(f)) { ids.add(f); queued.add(f); frontier.push([f, 0]); }
    for (const e of extra) if (e >= 0 && live(e)) ids.add(e);
    const stop = stopAt ? new Set(stopAt) : null;
    // with a stop set (cut leaves) explore down to it, bounded by maxNodes;
    // otherwise explore `depth` levels
    while (frontier.length && ids.size < maxNodes) {
        const [n, d] = frontier.shift();
        if (!aig.isAnd(n)) continue;
        if (stop && stop.has(n) && !focus.includes(n)) continue;
        if (!stop && d >= depth) continue;
        for (const f of [aig.f0[n] >> 1, aig.f1[n] >> 1]) {
            ids.add(f);
            if (!queued.has(f)) { queued.add(f); frontier.push([f, d + 1]); }
        }
    }
    // one level of fanouts of the focus nodes
    for (const f of focus) {
        if (f < 0 || !live(f)) continue;
        for (const fo of aig.fanouts[f].slice(0, 8)) if (live(fo)) ids.add(fo);
    }
    ids.delete(0);
    return serializeWindow(aig, ids, false);
}

function serializeWindow(aig, ids, full) {
    const nodes = [];
    const poByNode = new Map();
    aig.pos.forEach((l, i) => {
        const id = l >> 1;
        if (!poByNode.has(id)) poByNode.set(id, []);
        poByNode.get(id).push({ index: i, compl: l & 1, name: aig.poNames[i] });
    });
    aig.ensureLevels();
    for (const id of [...ids].sort((a, b) => a - b)) {
        const isAnd = aig.isAnd(id);
        nodes.push({
            id,
            t: isAnd ? 'and' : (id === 0 ? 'const' : 'pi'),
            f0: isAnd ? aig.f0[id] : -1,
            f1: isAnd ? aig.f1[id] : -1,
            lv: aig.level[id],
            name: aig.isCi(id) ? aig.nodeName(id) : null,
            fo: aig.fanoutNum(id),
            pos: poByNode.get(id) || null,
        });
    }
    return { full, nodes };
}
