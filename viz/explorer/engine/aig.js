// A mutable, structurally hashed And-Inverter Graph modelled on ABC's
// strashed Abc_Ntk_t. Literals follow AIGER: lit = 2*id + complement,
// node 0 is constant FALSE (lit 0 = false, lit 1 = true).
//
// IDs are stable while a pass runs (nodes are only appended or marked dead),
// which is what lets the trace refer to "node 57" across a whole pass. At the
// end of a pass `compact()` renumbers into DFS order, like
// Abc_NtkReassignIds.

export const T_CONST = 0, T_PI = 1, T_AND = 2;

export const lit = (id, c = 0) => (id << 1) | c;
export const litId = (l) => l >> 1;
export const litC = (l) => l & 1;
export const litNot = (l) => l ^ 1;
export const litNotCond = (l, c) => l ^ (c ? 1 : 0);

const HKEY = 1 << 26;

export class Aig {
    constructor() {
        this.type = [T_CONST];
        this.f0 = [-1];
        this.f1 = [-1];
        this.fanouts = [[]];
        this.poRefs = [0];
        this.level = [0];
        this.dead = [false];
        this.name = [null];
        this.pis = [];      // node ids, CI order (true PIs, then latch outputs)
        this.pos = [];      // literals, CO order (true POs, then latch inputs)
        this.poNames = [];
        this.nLatches = 0;  // the last nLatches CIs/COs are latch outputs/inputs
        this.latchInit = [];
        this.hash = new Map();
        this.nAnds = 0;
        this.levelsDirty = false;
        this.revLevel = null;
        this.modelName = 'top';
        this.onUnhash = null;
        // When an array, every structural edit is appended to it, so a viewer
        // can replay (and reverse) a commit: ['+', id, f0, f1] created,
        // ['-', id, f0, f1] deleted, ['~', id, f0, f1, oldF0, oldF1] fanins
        // patched, ['o', poIndex, lit, oldLit] output redirected.
        this.log = null;
    }

    objCount() { return this.type.length; }
    isAnd(id) { return this.type[id] === T_AND; }
    isCi(id) { return this.type[id] === T_PI; }
    fanoutNum(id) { return this.fanouts[id].length + this.poRefs[id]; }
    nodeName(id) {
        if (id === 0) return 'const0';
        return this.name[id] || `n${id}`;
    }

    addPi(name) {
        const id = this._newObj(T_PI, -1, -1);
        this.pis.push(id);
        this.name[id] = name || null;
        return lit(id);
    }

    addPo(l, name) {
        this.pos.push(l);
        this.poNames.push(name || null);
        this.poRefs[l >> 1]++;
    }

    _newObj(t, a, b) {
        const id = this.type.length;
        this.type.push(t);
        this.f0.push(a);
        this.f1.push(b);
        this.fanouts.push([]);
        this.poRefs.push(0);
        this.level.push(0);
        this.dead.push(false);
        this.name.push(null);
        return id;
    }

    // Abc_AigAndLookup: trivial cases + hash lookup. Returns lit or -1.
    lookup(a, b) {
        if (a === b) return a;
        if (a === (b ^ 1)) return 0;
        if (a === 0 || b === 0) return 0;
        if (a === 1) return b;
        if (b === 1) return a;
        if (a > b) { const t = a; a = b; b = t; }
        const id = this.hash.get(a * HKEY + b);
        return id === undefined ? -1 : lit(id);
    }

    // Abc_AigAnd: lookup or create.
    and(a, b) {
        const r = this.lookup(a, b);
        if (r >= 0) return r;
        return lit(this._createAnd(a, b));
    }

    or(a, b) { return this.and(a ^ 1, b ^ 1) ^ 1; }
    xor(a, b) { return this.or(this.and(a, b ^ 1), this.and(a ^ 1, b)); }
    mux(s, t, e) { return this.or(this.and(s, t), this.and(s ^ 1, e)); }

    _createAnd(a, b) {
        if (a > b) { const t = a; a = b; b = t; }
        const id = this._newObj(T_AND, a, b);
        this.hash.set(a * HKEY + b, id);
        this.fanouts[a >> 1].push(id);
        this.fanouts[b >> 1].push(id);
        this.level[id] = 1 + Math.max(this.level[a >> 1], this.level[b >> 1]);
        this.nAnds++;
        if (this.log) this.log.push(['+', id, a, b]);
        return id;
    }

    _unhash(id) {
        const a = this.f0[id], b = this.f1[id];
        const k = a * HKEY + b;
        if (this.hash.get(k) === id) this.hash.delete(k);
        // Abc_AigAndDelete also frees the node's cuts when a cut manager is attached
        if (this.onUnhash) this.onUnhash(id);
    }

    _removeFanout(from, to) {
        const fo = this.fanouts[from];
        const i = fo.indexOf(to);
        if (i >= 0) fo.splice(i, 1);
    }

    // Abc_AigDeleteNode: delete a node with no fanouts and, recursively, its
    // fanins that become dangling. Returns ids of deleted nodes.
    deleteNode(id, out = []) {
        const stack = [id];
        while (stack.length) {
            const n = stack.pop();
            if (this.dead[n] || this.type[n] !== T_AND || this.fanoutNum(n) > 0) continue;
            this._unhash(n);
            if (this.log) this.log.push(['-', n, this.f0[n], this.f1[n]]);
            this.dead[n] = true;
            this.nAnds--;
            out.push(n);
            for (const f of [this.f0[n] >> 1, this.f1[n] >> 1]) {
                this._removeFanout(f, n);
                if (this.type[f] === T_AND && this.fanoutNum(f) === 0) stack.push(f);
            }
        }
        return out;
    }

    // Abc_AigReplace: redirect every fanout of `oldId` to literal `newLit`,
    // re-hashing the fanouts; when a fanout collapses onto an existing node
    // (or a constant/literal), it is replaced in turn (cascade). Finally the
    // old node and its newly dangling fanin cone are deleted.
    // Returns { deleted:[ids], merged:[[oldId,newLit]...] }.
    replace(oldId, newLit) {
        const deleted = [], merged = [];
        // `seeds` records, in ABC's order, the nodes whose reverse level ABC
        // re-examines afterwards (Abc_AigReplace_int); see LevelKeeper.
        const seeds = [];
        // ABC keeps pending replacements on a stack (LIFO)
        const queue = [[oldId, newLit]];
        while (queue.length) {
            const [o, nl] = queue.pop();
            if (this.dead[o] || this.fanoutNum(o) === 0) continue;
            merged.push([o, nl]);
            // patch POs
            if (this.poRefs[o]) {
                for (let i = 0; i < this.pos.length; i++) {
                    if ((this.pos[i] >> 1) === o) {
                        const v = nl ^ (this.pos[i] & 1);
                        if (this.log) this.log.push(['o', i, v, this.pos[i]]);
                        this.pos[i] = v;
                        this.poRefs[o]--;
                        this.poRefs[v >> 1]++;
                        seeds.push({ co: true, from: o, id: v >> 1 });
                    }
                }
            }
            // patch AND fanouts
            const fos = this.fanouts[o].slice();
            for (const fo of fos) {
                if (this.dead[fo]) continue;
                let a = this.f0[fo], b = this.f1[fo];
                if ((a >> 1) === o) a = nl ^ (a & 1);
                if ((b >> 1) === o) b = nl ^ (b & 1);
                const existing = this.lookup(a, b);
                if (existing >= 0 && (existing >> 1) !== fo) {
                    queue.push([fo, existing]);
                    continue;
                }
                // patch in place
                this._unhash(fo);
                for (const f of [this.f0[fo] >> 1, this.f1[fo] >> 1]) this._removeFanout(f, fo);
                if (a > b) { const t = a; a = b; b = t; }
                if (this.log) this.log.push(['~', fo, a, b, this.f0[fo], this.f1[fo]]);
                this.f0[fo] = a; this.f1[fo] = b;
                this.fanouts[a >> 1].push(fo);
                this.fanouts[b >> 1].push(fo);
                this.hash.set(a * HKEY + b, fo);
                this.levelsDirty = true;
                seeds.push({ co: false, id: fo });
            }
            if (this.fanoutNum(o) === 0) this.deleteNode(o, deleted);
        }
        this.levelsDirty = true;
        return { deleted, merged, seeds };
    }

    // Remove dangling AND nodes (Abc_AigCleanup).
    cleanup() {
        const removed = [];
        for (let id = 1; id < this.type.length; id++) {
            if (this.type[id] === T_AND && !this.dead[id] && this.fanoutNum(id) === 0) this.deleteNode(id, removed);
        }
        return removed;
    }

    // Live AND ids in topological order (DFS from COs, fanin0 first).
    topoAnds() {
        const order = [];
        const mark = new Uint8Array(this.type.length);
        const stack = [];
        const visit = (root) => {
            if (mark[root]) return;
            stack.push(root);
            while (stack.length) {
                const n = stack[stack.length - 1];
                if (mark[n] === 2) { stack.pop(); continue; }
                if (this.type[n] !== T_AND) { mark[n] = 2; stack.pop(); continue; }
                if (mark[n] === 0) {
                    mark[n] = 1;
                    const a = this.f0[n] >> 1, b = this.f1[n] >> 1;
                    if (!mark[b]) stack.push(b);
                    if (!mark[a]) stack.push(a);
                } else {
                    mark[n] = 2; stack.pop(); order.push(n);
                }
            }
        };
        for (const l of this.pos) visit(l >> 1);
        // nodes not reachable from COs (should be none after cleanup)
        for (let id = 1; id < this.type.length; id++) {
            if (this.type[id] === T_AND && !this.dead[id] && !mark[id]) visit(id);
        }
        return order;
    }

    computeLevels() {
        for (const id of this.pis) this.level[id] = 0;
        for (const id of this.topoAnds()) {
            this.level[id] = 1 + Math.max(this.level[this.f0[id] >> 1], this.level[this.f1[id] >> 1]);
        }
        this.levelsDirty = false;
        return this.level;
    }

    ensureLevels() {
        if (this.levelsDirty) this.computeLevels();
    }

    maxLevel() {
        this.ensureLevels();
        let m = 0;
        for (const l of this.pos) m = Math.max(m, this.level[l >> 1]);
        return m;
    }

    // Reverse levels (Abc_NtkStartReverseLevels): PO drivers have 1.
    computeRevLevels() {
        const rev = new Int32Array(this.type.length);
        const topo = this.topoAnds();
        for (let i = topo.length - 1; i >= 0; i--) {
            const id = topo[i];
            let r = 0;
            for (const fo of this.fanouts[id]) if (!this.dead[fo]) r = Math.max(r, rev[fo]);
            rev[id] = r + 1;
        }
        this.revLevel = rev;
        return rev;
    }

    stats() {
        return { pis: this.pis.length - this.nLatches, pos: this.pos.length - this.nLatches, latches: this.nLatches, ands: this.nAnds, levels: this.maxLevel() };
    }

    // Snapshot: compact, renumbered, structured-clone friendly. `order` is
    // 'dfs' (Abc_NtkReassignIds: DFS from the COs, fanin0 first) or
    // 'creation' (keep the current id order, which is topological for AIGs
    // that were built append-only). Returns { snap, map } where map[oldId] =
    // new id (or -1 if dropped).
    compact(order = 'dfs', { sortFanouts = false } = {}) {
        const map = new Int32Array(this.type.length).fill(-1);
        map[0] = 0;
        let next = 1;
        for (const id of this.pis) map[id] = next++;
        let topo;
        if (order === 'creation') {
            topo = [];
            for (let id = 1; id < this.type.length; id++) if (this.type[id] === T_AND && !this.dead[id]) topo.push(id);
        } else {
            topo = this.topoAnds();
        }
        const ands = new Int32Array(topo.length * 2);
        for (let i = 0; i < topo.length; i++) {
            const id = topo[i];
            map[id] = next++;
            const a = this.f0[id], b = this.f1[id];
            const na = (map[a >> 1] << 1) | (a & 1), nb = (map[b >> 1] << 1) | (b & 1);
            ands[2 * i] = Math.min(na, nb);
            ands[2 * i + 1] = Math.max(na, nb);
        }
        const pos = Int32Array.from(this.pos, l => (map[l >> 1] << 1) | (l & 1));
        // Fanout lists keep their order across passes in ABC (a patched node
        // moves to the end of its fanins' lists), and resub's divisor
        // collection depends on it, so the snapshot records it.
        const nNew = next;
        const foStart = new Int32Array(nNew + 1);
        const oldOf = new Int32Array(nNew);
        for (let id = 0; id < map.length; id++) if (map[id] >= 0) oldOf[map[id]] = id;
        const foList = [];
        for (let nid = 0; nid < nNew; nid++) {
            foStart[nid] = foList.length;
            const start = foList.length;
            for (const fo of this.fanouts[oldOf[nid]]) if (!this.dead[fo] && map[fo] >= 0) foList.push(map[fo]);
            // a freshly rebuilt network lists fanouts in creation order
            if (sortFanouts) {
                const part = foList.splice(start).sort((a, b) => a - b);
                foList.push(...part);
            }
        }
        foStart[nNew] = foList.length;
        const snap = {
            model: this.modelName,
            piNames: this.pis.map(id => this.name[id]),
            poNames: this.poNames.slice(),
            nLatches: this.nLatches,
            latchInit: this.latchInit.slice(),
            ands, pos,
            foStart, foList: Int32Array.from(foList),
        };
        return { snap, map };
    }

    static fromSnapshot(s) {
        const g = new Aig();
        g.modelName = s.model || 'top';
        for (const nm of s.piNames) g.addPi(nm);
        const nPi = s.piNames.length;
        for (let i = 0; i < s.ands.length; i += 2) {
            const a = s.ands[i], b = s.ands[i + 1];
            // snapshots are already strashed; keep ids aligned with the snapshot
            const r = g.lookup(a, b);
            if (r >= 0) throw new Error('snapshot not strashed');
            const id = g._createAnd(a, b);
            if (id !== nPi + 1 + i / 2) throw new Error('snapshot id mismatch');
        }
        for (let i = 0; i < s.pos.length; i++) g.addPo(s.pos[i], s.poNames[i]);
        g.nLatches = s.nLatches || 0;
        g.latchInit = (s.latchInit || []).slice();
        if (s.foStart) {
            for (let id = 0; id < g.objCount(); id++) g.fanouts[id] = Array.from(s.foList.subarray(s.foStart[id], s.foStart[id + 1]));
        }
        g.cleanup();
        return g;
    }
}

// Size and depth of a snapshot without building an Aig.
export function snapshotStats(s) {
    let maxLev = 0;
    const nPi = s.piNames.length;
    const lev = new Int32Array(nPi + 1 + s.ands.length / 2);
    for (let i = 0; i < s.ands.length; i += 2) {
        const id = nPi + 1 + i / 2;
        lev[id] = 1 + Math.max(lev[s.ands[i] >> 1], lev[s.ands[i + 1] >> 1]);
    }
    for (const l of s.pos) maxLev = Math.max(maxLev, lev[l >> 1]);
    const nL = s.nLatches || 0;
    return { pis: nPi - nL, pos: s.pos.length - nL, latches: nL, ands: s.ands.length / 2, levels: maxLev };
}
