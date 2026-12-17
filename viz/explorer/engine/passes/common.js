// Helpers shared by the in-place AIG passes (rewrite, refactor, resub).

import { toNetwork } from '../dec.js';
import { captureWindow } from '../trace.js';

// Required-level bookkeeping (Abc_NtkStartReverseLevels / Abc_ObjRequiredLevel).
// Forward levels are recomputed exactly when the AIG changed (ABC's
// incremental update gives the same values). Reverse levels are updated the
// way ABC does it (Abc_AigUpdateLevelR_int): only from the nodes touched by
// the replacement, downwards, so e.g. fanins of deleted nodes keep their old,
// more conservative value. The required level of a node is
// LevelMax + 1 - revLevel, with LevelMax fixed at the start of the pass.
export class LevelKeeper {
    constructor(aig, enabled) {
        this.aig = aig;
        this.enabled = enabled;
        aig.computeLevels();
        this.levelMax = aig.maxLevel();
        this.rev = enabled ? Array.from(aig.computeRevLevels()) : null;
    }
    revOf(id) { return this.rev[id] || 0; }
    // called after aig.replace() with its `seeds`
    afterReplace(seeds) {
        const aig = this.aig;
        // forward levels: patched fanouts and everything downstream that
        // changes (Abc_AigUpdateLevel_int); new nodes got theirs at creation
        const work = [];
        for (const s of seeds) if (!s.co && !aig.dead[s.id]) work.push(s.id);
        while (work.length) {
            const n = work.pop();
            if (aig.dead[n] || !aig.isAnd(n)) continue;
            const lv = 1 + Math.max(aig.level[aig.f0[n] >> 1], aig.level[aig.f1[n] >> 1]);
            if (lv === aig.level[n]) continue;
            aig.level[n] = lv;
            for (const fo of aig.fanouts[n]) if (!aig.dead[fo]) work.push(fo);
        }
        aig.levelsDirty = false;
        if (!this.enabled) return;
        const buckets = [];
        const where = new Map();      // id -> bucket index while queued
        const push = (id) => {
            const lv = this.revOf(id);
            (buckets[lv] || (buckets[lv] = [])).push(id);
            where.set(id, lv);
        };
        const pull = (id) => {
            const lv = where.get(id);
            const b = buckets[lv];
            const i = b.indexOf(id);
            if (i >= 0) b[i] = -1;
            where.delete(id);
        };
        for (const s of seeds) {
            if (aig.dead[s.id]) continue;
            if (s.co) {
                if (where.has(s.id)) pull(s.id);
                this.rev[s.id] = this.revOf(s.from);
                if (aig.isAnd(s.id)) push(s.id);
            } else {
                if (where.has(s.id)) pull(s.id);
                push(s.id);
            }
        }
        for (let i = 0; i < buckets.length; i++) {
            const b = buckets[i];
            if (!b) continue;
            for (let k = 0; k < b.length; k++) {
                const n = b[k];
                if (n < 0) continue;
                where.delete(n);
                if (aig.dead[n]) continue;
                for (const f of [aig.f0[n] >> 1, aig.f1[n] >> 1]) {
                    if (!aig.isAnd(f)) continue;
                    let lv = 0;
                    for (const fo of aig.fanouts[f]) if (!aig.dead[fo] && lv < this.revOf(fo)) lv = this.revOf(fo);
                    lv += 1;
                    if (this.revOf(f) === lv) continue;
                    if (where.has(f)) pull(f);
                    this.rev[f] = lv;
                    push(f);
                }
            }
            buckets[i] = null;
        }
    }
    required(id) {
        if (!this.enabled) return Infinity;
        return this.levelMax + 1 - this.revOf(id);
    }
    ensure() {
        this.aig.ensureLevels();
    }
}

// Dec_GraphUpdateNetwork: build `graph` (leaf funcs already set) and replace
// `root` by it. Returns what changed, for the trace.
export function commitGraph(aig, root, graph) {
    aig.log = [];
    const { lit, created } = toNetwork(aig, graph);
    const { deleted, merged, seeds } = aig.replace(root, lit);
    const ops = aig.log;
    aig.log = null;
    return {
        newLit: lit,
        created: created.filter(id => !aig.dead[id]),
        deleted,
        cascade: merged.length - 1,
        seeds,
        ops,
    };
}

export function window(aig, focus, stopAt, extra) {
    return captureWindow(aig, focus, { depth: 3, stopAt, extra });
}

export function litName(aig, l) {
    if (l === 0) return '0';
    if (l === 1) return '1';
    return (l & 1 ? '¬' : '') + aig.nodeName(l >> 1);
}
