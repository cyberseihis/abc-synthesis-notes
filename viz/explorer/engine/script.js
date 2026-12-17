// Runs an ABC-style script ("strash; b; rw; rf; ...") over a loaded network,
// keeping a snapshot of the AIG before and after every pass plus the pass's
// visit/commit trace. `probe()` re-runs one pass from its start snapshot to
// get candidate-level detail for a single visit.

import { Aig, snapshotStats } from './aig.js';
import { PassTracer, ProbeDone } from './trace.js';
import { strashPass } from './passes/strash.js';
import { balancePass } from './passes/balance.js';
import { rewritePass } from './passes/rewrite.js';
import { refactorPass } from './passes/refactor.js';
import { resubPass } from './passes/resub.js';
import { fraigPass } from './passes/fraig.js';

export const COMMANDS = {
    strash: { pass: 'strash', help: 'structural hashing: network -> AIG' },
    st: { alias: 'strash' },
    balance: { pass: 'balance', help: 'balance [-l]: AND-tree balancing for depth' },
    b: { alias: 'balance' },
    rewrite: { pass: 'rewrite', help: 'rewrite [-z] [-l]: 4-input cut rewriting with the NPN library' },
    rw: { alias: 'rewrite' },
    rwz: { alias: 'rewrite', add: ['-z'] },
    refactor: { pass: 'refactor', help: 'refactor [-N num] [-z] [-l]: reconvergent cut -> ISOP -> factored form' },
    rf: { alias: 'refactor' },
    rfz: { alias: 'refactor', add: ['-z'] },
    resub: { pass: 'resub', help: 'resub [-K num] [-N num] [-z] [-l]: resubstitution with divisors' },
    rs: { alias: 'resub' },
    rsz: { alias: 'resub', add: ['-z'] },
    fraig: { pass: 'fraig', help: 'fraig [-C num]: merge functionally equivalent nodes (simulation + SAT)' },
};

export const PRESETS = {
    'resyn': 'b; rw; rwz; b; rwz; b',
    'resyn2': 'b; rw; rf; b; rw; rwz; b; rfz; rwz; b',
    'resyn2rs': 'b; rs -K 6; rw; rs -K 6 -N 2; rf; rs -K 8; b; rs -K 8 -N 2; rw; rs -K 10; rwz; rs -K 10 -N 2; b; rs -K 12; rfz; rs -K 12 -N 2; rwz; b',
    'single rewrite': 'rw',
    'single refactor': 'rf',
    'single resub': 'rs -K 8 -N 2',
    'fraig': 'fraig',
};

export function parseScript(text) {
    const cmds = [];
    for (const part of text.split(/[;\n]/)) {
        const tok = part.trim().split(/\s+/).filter(Boolean);
        if (!tok.length) continue;
        let name = tok[0];
        let args = tok.slice(1);
        let def = COMMANDS[name];
        if (!def) throw new Error(`unknown command "${name}" (supported: ${Object.keys(COMMANDS).join(', ')})`);
        if (def.alias) { args = [...(def.add || []), ...args]; name = def.alias; def = COMMANDS[name]; }
        cmds.push({ pass: def.pass, args, text: tok.join(' ') });
    }
    return cmds;
}

function parseOpts(pass, args) {
    const o = {};
    const num = (i, flag) => {
        const v = Number(args[i + 1]);
        if (!Number.isInteger(v) || v < 0) throw new Error(`${pass}: ${flag} needs a number`);
        return v;
    };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '-z') o.useZeros = true;
        else if (a === '-l') o.updateLevel = false;
        else if (a === '-K' && pass === 'resub') { o.cutMax = num(i, a); i++; }
        else if (a === '-N' && pass === 'resub') { o.steps = num(i, a); i++; }
        else if (a === '-N' && pass === 'refactor') { o.nodeSizeMax = num(i, a); i++; }
        else if (a === '-C' && pass === 'fraig') { o.conflicts = num(i, a); i++; }
        else throw new Error(`${pass}: unsupported option ${a}`);
    }
    if (pass === 'resub') {
        if (o.cutMax !== undefined && (o.cutMax < 4 || o.cutMax > 16)) throw new Error('resub: -K must be in 4..16');
        if (o.steps !== undefined && o.steps > 2) throw new Error('resub: -N above 2 is not implemented here');
    }
    if (pass === 'refactor' && o.nodeSizeMax !== undefined && (o.nodeSizeMax < 2 || o.nodeSizeMax > 12)) throw new Error('refactor: -N must be in 2..12');
    return o;
}

const PASS_FNS = {
    balance: balancePass,
    rewrite: rewritePass,
    refactor: refactorPass,
    resub: resubPass,
    fraig: fraigPass,
};

// In-place passes mutate the AIG they are given; rebuild passes return a new
// one. Either way the result is compacted into a snapshot afterwards.
function runOne(cmd, input, tr, extra = {}) {
    const opts = { ...parseOpts(cmd.pass, cmd.args), ...extra };
    if (cmd.pass === 'strash') {
        // ABC: a logic network is strashed node by node in DFS order and keeps
        // that creation order; an AIG read from AIGER is re-strashed in DFS order
        if (input.net) {
            const aiger = input.net.kind.startsWith('AIGER');
            return { aig: strashPass(input.net, opts, tr), origMap: null, inPlace: false, order: aiger ? 'dfs' : 'creation', sortFanouts: aiger };
        }
        // already an AIG: strash = rehash copy (no change)
        const aig = Aig.fromSnapshot(input.snap);
        return { aig, origMap: null, inPlace: true };
    }
    const aig = Aig.fromSnapshot(input.snap);
    const fn = PASS_FNS[cmd.pass];
    const res = fn(aig, opts, tr);
    // rebuilding passes keep creation order; rw/rf/rs end with Abc_NtkReassignIds
    if (res && res.aig) return { aig: res.aig, origMap: res.origMap, inPlace: false, order: 'creation' };
    return { aig, origMap: null, inPlace: true, order: 'dfs' };
}

export class Session {
    constructor(net) {
        this.net = net;
        this.passes = [];     // records
        this.snaps = [];      // snapshot after pass i (snaps[i]); input of pass i is snaps[i-1] or the network
    }

    inputOf(i) {
        return i === 0 ? { net: this.net } : { snap: this.snaps[i - 1] };
    }

    // Run the whole script. onProgress(i, record) after each pass.
    run(cmds, onProgress) {
        if (!cmds.length || cmds[0].pass !== 'strash') cmds = [{ pass: 'strash', args: [], text: 'strash', implicit: true }, ...cmds];
        for (let i = 0; i < cmds.length; i++) {
            const rec = this._runAt(i, cmds[i]);
            if (onProgress) onProgress(i, rec);
        }
        return this.passes;
    }

    // Interactive use: run one command on top of the state after pass `base`
    // (dropping any later history). `extra` are engine options such as
    // { only: Set(nodeIds) } to visit only some nodes.
    apply(cmd, base = this.passes.length - 1, extra = {}) {
        this.passes.length = base + 1;
        this.snaps.length = base + 1;
        return this._runAt(base + 1, cmd, extra);
    }

    _runAt(i, cmd, extra = {}) {
        const tr = new PassTracer();
        const t0 = now();
        const input = this.inputOf(i);
        const out = runOne(cmd, input, tr, extra);
        const ms = now() - t0;
        const { snap, map } = out.aig.compact(out.order || 'dfs', { sortFanouts: !!out.sortFanouts });
        const before = input.snap ? snapshotStats(input.snap) : null;
        const after = snapshotStats(snap);
        const rec = {
            index: i, cmd: cmd.text, pass: cmd.pass, implicit: !!cmd.implicit, extra,
            before, after, ms,
            visits: tr.visits, commits: tr.commits, counters: tr.counters,
            diff: diffInfo(input.snap, out, map, tr),
            // how node ids continue into the next pass: for in-place passes,
            // working id (input ids plus nodes created during the pass) ->
            // output id; for rebuilding passes, input id -> output id of the
            // node it became (several inputs can merge into one)
            remap: remapOf(input.snap, out, map),
            inPlace: !!out.inPlace,
        };
        this.passes[i] = rec;
        this.snaps[i] = snap;
        return rec;
    }

    // Candidate-level detail for visit `v` of pass `i`.
    probe(i, v) {
        const cmd = { pass: this.passes[i].pass, args: parseScript(this.passes[i].cmd)[0].args };
        const tr = new PassTracer({ visit: v });
        try {
            runOne(cmd, this.inputOf(i), tr, this.passes[i].extra || {});
        } catch (e) {
            if (e instanceof ProbeDone) return e.result;
            throw e;
        }
        return null;
    }
}

function remapOf(inSnap, out, map) {
    if (!inSnap) return null;
    if (out.inPlace) return Int32Array.from(map);
    const nIn = inSnap.piNames.length + 1 + inSnap.ands.length / 2;
    const r = new Int32Array(nIn).fill(-1);
    for (let id = 0; id < nIn; id++) {
        const l = out.origMap ? out.origMap[id] : undefined;
        if (l === undefined || l < 0) continue;
        r[id] = map[l >> 1];
    }
    return r;
}

function now() {
    return (typeof performance !== 'undefined' ? performance : Date).now();
}

// Relate the pass input and output: which input nodes were removed, which
// output nodes are new, and where each surviving node went.
function diffInfo(inSnap, out, map, tr) {
    if (!inSnap) return null;
    const nIn = inSnap.piNames.length + 1 + inSnap.ands.length / 2;
    if (out.inPlace) {
        // ids < nIn are the input nodes (fromSnapshot keeps ids)
        const survive = new Int32Array(nIn);
        const removed = [];
        for (let id = 0; id < nIn; id++) {
            survive[id] = map[id];
            if (map[id] < 0) removed.push(id);
        }
        const added = [];
        const bornIn = {};
        for (const c of tr.commits) for (const id of c.created || []) bornIn[id] = c.visit;
        for (let id = nIn; id < map.length; id++) if (map[id] >= 0) added.push(map[id]);
        const born = {};
        for (const [id, visit] of Object.entries(bornIn)) if (map[id] >= 0) born[map[id]] = visit;
        return { removed, added, survive: Array.from(survive), born };
    }
    if (out.origMap) {
        // rebuild passes report old id -> new literal for nodes they copied
        const survive = new Int32Array(nIn).fill(-1);
        const hit = new Set();
        for (let id = 0; id < nIn; id++) {
            const l = out.origMap[id];
            if (l === undefined || l < 0) continue;
            const nid = map[l >> 1];
            if (nid >= 0) { survive[id] = nid; hit.add(nid); }
        }
        const removed = [];
        for (let id = 1; id < nIn; id++) if (survive[id] < 0) removed.push(id);
        const added = [];
        const nOut = map.reduce((m, x) => Math.max(m, x), 0) + 1;
        const nCi = inSnap.piNames.length;
        for (let nid = nCi + 1; nid < nOut; nid++) if (!hit.has(nid)) added.push(nid);
        return { removed, added, survive: Array.from(survive), born: {} };
    }
    return null;
}
