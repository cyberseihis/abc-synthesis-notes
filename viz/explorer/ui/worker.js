// Web Worker: owns the synthesis session so long passes never block the UI.
// Messages in: {id, type, ...}; replies: {id, ok, result | error}, plus
// unsolicited {type:'progress'} while a script runs.

import { parseAuto, writeAiger, networkStats } from '../engine/io.js';
import { Session, parseScript } from '../engine/script.js';
import { Aig, snapshotStats } from '../engine/aig.js';
import { captureWindow } from '../engine/trace.js';

let net = null;
let session = null;

const FULL_GRAPH_LIMIT = 600;

// Pack visit records into typed arrays (cheap to transfer for big designs).
function packPass(rec) {
    const n = rec.visits.length;
    const outcomes = [];
    const outIndex = new Map();
    const node = new Int32Array(n), out = new Uint8Array(n), gain = new Int32Array(n), commit = new Int32Array(n);
    const labels = [];
    let anyLabel = false;
    for (let i = 0; i < n; i++) {
        const v = rec.visits[i];
        node[i] = v.node;
        if (!outIndex.has(v.outcome)) { outIndex.set(v.outcome, outcomes.length); outcomes.push(v.outcome); }
        out[i] = outIndex.get(v.outcome);
        gain[i] = v.gain;
        commit[i] = v.commit;
        labels.push(v.label);
        if (v.label) anyLabel = true;
    }
    return {
        index: rec.index, cmd: rec.cmd, pass: rec.pass, implicit: rec.implicit,
        before: rec.before, after: rec.after, ms: rec.ms, counters: rec.counters,
        visits: { node, out, gain, commit, outcomes, labels: anyLabel ? labels : null },
        commits: rec.commits.map(c => ({ visit: c.visit, node: c.node, gain: c.gain, kind: c.kind, nCreated: (c.created || []).length, nDeleted: (c.deleted || []).length })),
        diff: rec.diff ? { removed: rec.diff.removed, added: rec.diff.added, born: rec.diff.born } : null,
    };
}

// Whole-snapshot view: the graph if small, otherwise a level profile.
function snapshotView(snap) {
    const stats = snapshotStats(snap);
    const nPi = snap.piNames.length;
    const lev = new Int32Array(nPi + 1 + snap.ands.length / 2);
    const perLevel = [];
    for (let i = 0; i < snap.ands.length; i += 2) {
        const id = nPi + 1 + i / 2;
        lev[id] = 1 + Math.max(lev[snap.ands[i] >> 1], lev[snap.ands[i + 1] >> 1]);
        perLevel[lev[id]] = (perLevel[lev[id]] || 0) + 1;
    }
    const profile = Array.from({ length: stats.levels + 1 }, (_, i) => perLevel[i] || 0);
    if (stats.ands > FULL_GRAPH_LIMIT) return { stats, profile, graph: null };
    const aig = Aig.fromSnapshot(snap);
    return { stats, profile, graph: captureWindow(aig, [], { fullLimit: Infinity }) };
}

function neighbourhood(snap, nodeId, depth) {
    const aig = Aig.fromSnapshot(snap);
    if (nodeId < 0 || nodeId >= aig.objCount() || aig.dead[nodeId]) throw new Error(`no node ${nodeId} in this AIG`);
    return captureWindow(aig, [nodeId], { depth, fullLimit: 0 });
}

const handlers = {
    load({ name, data }) {
        net = parseAuto(name, data);
        session = null;
        return { model: net.model, kind: net.kind, stats: networkStats(net), name };
    },
    run({ script }) {
        if (!net) throw new Error('load a circuit first');
        const cmds = parseScript(script);
        session = new Session(net);
        const t0 = performance.now();
        session.run(cmds, (i, rec) => {
            postMessage({ type: 'progress', pass: packPass(rec) });
        });
        return { passes: session.passes.map(packPass), ms: performance.now() - t0 };
    },
    probe({ pass, visit }) {
        if (!session) throw new Error('nothing has run yet');
        return session.probe(pass, visit);
    },
    snapshot({ pass, which }) {
        if (!session) throw new Error('nothing has run yet');
        const snap = which === 'before' ? session.snaps[pass - 1] : session.snaps[pass];
        if (!snap) return null;
        return snapshotView(snap);
    },
    neighbourhood({ pass, which, node, depth }) {
        const snap = which === 'before' ? session.snaps[pass - 1] : session.snaps[pass];
        return neighbourhood(snap, node, depth || 3);
    },
    export({ pass, format }) {
        const snap = session.snaps[pass];
        const base = (net.model || 'design').replace(/[^\w.-]+/g, '_');
        const step = `${base}_after_${pass}_${session.passes[pass].pass}`;
        if (format === 'aig') return { name: `${step}.aig`, data: writeAiger(snap, true), mime: 'application/octet-stream' };
        return { name: `${step}.aag`, data: writeAiger(snap, false), mime: 'text/plain' };
    },
};

self.onmessage = (e) => {
    const { id, type } = e.data;
    try {
        const result = handlers[type](e.data);
        postMessage({ id, ok: true, result });
    } catch (err) {
        postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
    }
};
