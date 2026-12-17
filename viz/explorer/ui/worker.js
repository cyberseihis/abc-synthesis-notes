// Web Worker: owns the synthesis session so passes never block the page.
// Messages in: {id, type, ...}; replies: {id, ok, result | error}.

import { parseAuto, writeAiger, networkStats } from '../engine/io.js';
import { Session, parseScript } from '../engine/script.js';

let net = null;
let session = null;

// What the viewer needs from a pass record: per-commit edit ops and the
// highlights for its preview, the visit outcomes (packed), the id remap.
function packPass(rec) {
    const n = rec.visits.length;
    const outcomes = [];
    const outIndex = new Map();
    const node = new Int32Array(n), out = new Uint8Array(n), gain = new Int32Array(n), commit = new Int32Array(n);
    for (let i = 0; i < n; i++) {
        const v = rec.visits[i];
        node[i] = v.node;
        if (!outIndex.has(v.outcome)) { outIndex.set(v.outcome, outcomes.length); outcomes.push(v.outcome); }
        out[i] = outIndex.get(v.outcome);
        gain[i] = v.gain;
        commit[i] = v.commit;
    }
    return {
        index: rec.index, cmd: rec.cmd, pass: rec.pass, implicit: rec.implicit, inPlace: rec.inPlace,
        only: rec.extra && rec.extra.only ? [...rec.extra.only] : null,
        before: rec.before, after: rec.after, ms: rec.ms, counters: rec.counters,
        visits: { node, out, gain, commit, outcomes },
        commits: rec.commits.map(c => ({
            visit: c.visit, node: c.node, gain: c.gain, kind: c.kind,
            created: c.created || [], deleted: c.deleted || [], leaves: c.leaves || [],
            newLit: c.newLit, ops: c.ops || null,
        })),
        remap: rec.remap,
    };
}

const handlers = {
    load({ name, data }) {
        net = parseAuto(name, data);
        session = new Session(net);
        const rec = session.apply({ pass: 'strash', args: [], text: 'strash', implicit: true }, -1);
        return { model: net.model, kind: net.kind, stats: networkStats(net), name, pass: packPass(rec), snap: session.snaps[0] };
    },
    // apply one command on top of the state after pass `base`
    apply({ text, base, only }) {
        if (!session) throw new Error('load a circuit first');
        const cmds = parseScript(text);
        if (cmds.length !== 1) throw new Error('apply takes one command');
        const extra = only && only.length ? { only: new Set(only) } : {};
        const rec = session.apply(cmds[0], base, extra);
        return { pass: packPass(rec), snap: session.snaps[rec.index] };
    },
    probe({ pass, visit }) {
        if (!session) throw new Error('nothing has run yet');
        return session.probe(pass, visit);
    },
    export({ pass, format }) {
        const snap = session.snaps[pass];
        const base = (net.model || 'design').replace(/[^\w.-]+/g, '_');
        const step = `${base}_step${pass}`;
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
