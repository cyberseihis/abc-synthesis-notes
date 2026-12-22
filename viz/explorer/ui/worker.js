// Web Worker: owns the synthesis session so passes never block the page. The
// page runs two of these: one for the session itself, one ("scout") that
// tries passes ahead of time to show what they would achieve.
// Messages in: { id, type, ... }; replies: { id, ok, result | error }.

import { parseAuto, writeAiger, networkStats } from '../engine/io.js';
import { Session, parseScript } from '../engine/script.js';

let net = null;
let session = null;

// Per-visit data goes over as typed arrays; candidate-level detail is left
// for `probe`.
function packPass(rec) {
    const n = rec.visits.length;
    const outcomes = [], outIndex = new Map();
    const node = new Int32Array(n), out = new Uint8Array(n), gain = new Int32Array(n), commit = new Int32Array(n);
    rec.visits.forEach((v, i) => {
        node[i] = v.node;
        if (!outIndex.has(v.outcome)) { outIndex.set(v.outcome, outcomes.length); outcomes.push(v.outcome); }
        out[i] = outIndex.get(v.outcome);
        gain[i] = v.gain;
        commit[i] = v.commit;
    });
    return {
        cmd: rec.cmd, pass: rec.pass, before: rec.before, after: rec.after, ms: rec.ms, counters: rec.counters,
        only: rec.extra.only ? [...rec.extra.only] : null, force: rec.extra.force || null,
        visits: { node, out, gain, commit, outcomes },
        commits: rec.commits.map(({ visit, node, gain, kind, label, leaves, newLit, ops }) => ({ visit, node, gain, kind, label, leaves, newLit, ops })),
        remap: rec.remap,
    };
}

const one = (text) => {
    const cmds = parseScript(text);
    if (cmds.length !== 1) throw new Error('expected one command');
    return cmds[0];
};
const extraOf = (only, force) => ({ ...(only ? { only: new Set(only) } : {}), ...(force ? { force } : {}) });

export const handlers = {
    load({ name, data }) {
        net = parseAuto(name, data);
        const s = new Session(net);
        const rec = s.apply({ pass: 'strash', args: [], text: 'strash', implicit: true }, -1);
        session = s;
        return { model: net.model, kind: net.kind, stats: networkStats(net), pass: packPass(rec), snap: s.snaps[0] };
    },
    // apply one command on top of the state after pass `base`
    apply({ text, base, only, force }) {
        if (!session) throw new Error('load a circuit first');
        const rec = session.apply(one(text), base, extraOf(only, force));
        return { pass: packPass(rec), snap: session.snaps[rec.index] };
    },
    probe({ pass, visit }) { return session.probe(pass, visit); },
    whatIf({ text, base, node }) { return session.whatIf(one(text), base, node); },
    // the scout works on snapshots sent to it and keeps nothing
    scout({ snap, text }) {
        const s = new Session(null);
        s.snaps = [snap];
        const r = s.dry(one(text), 0);
        return { after: r.after, spots: r.commits.filter(c => c.node >= 0).map(c => [c.node, c.gain]) };
    },
    scoutScript({ snap, text }) {
        const s = new Session(null);
        let cur = snap, after = null;
        for (const c of parseScript(text)) { s.snaps = [cur]; const r = s.dry(c, 0); cur = r.snap; after = r.after; }
        return { after };
    },
    export({ pass, format }) {
        const base = (net.model || 'design').replace(/[^\w.-]+/g, '_');
        const bin = format === 'aig';
        return { name: `${base}_step${pass}.${bin ? 'aig' : 'aag'}`, data: writeAiger(session.snaps[pass], bin), mime: bin ? 'application/octet-stream' : 'text/plain' };
    },
};

if (typeof self !== 'undefined' && typeof window === 'undefined' && typeof process === 'undefined') {
    self.onmessage = (e) => {
        const { id, type } = e.data;
        try {
            postMessage({ id, ok: true, result: handlers[type](e.data) });
        } catch (err) {
            postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
        }
    };
}
