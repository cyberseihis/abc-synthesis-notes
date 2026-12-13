// The viewer's copy of the AIG: rebuilt from a snapshot, then moved commit by
// commit with the engine's edit ops (forwards and backwards) and carried
// across pass boundaries with the pass's id remap. No DOM here, so the replay
// logic is unit-tested against the engine.

export class GraphState {
    constructor() {
        this.nodes = new Map();   // id -> { id, t: 'pi'|'and'|'const', f0, f1, name }
        this.pos = [];            // output literals
        this.poNames = [];
        this.nLatches = 0;
    }

    static fromSnap(s) {
        const g = new GraphState();
        g.nodes.set(0, { id: 0, t: 'const', f0: -1, f1: -1, name: '0' });
        s.piNames.forEach((nm, i) => g.nodes.set(i + 1, { id: i + 1, t: 'pi', f0: -1, f1: -1, name: nm || `pi${i}` }));
        const nPi = s.piNames.length;
        for (let i = 0; i < s.ands.length; i += 2) {
            const id = nPi + 1 + i / 2;
            g.nodes.set(id, { id, t: 'and', f0: s.ands[i], f1: s.ands[i + 1], name: null });
        }
        g.pos = Array.from(s.pos);
        g.poNames = s.poNames.slice();
        g.nLatches = s.nLatches || 0;
        return g;
    }

    get nAnds() {
        let n = 0;
        for (const v of this.nodes.values()) if (v.t === 'and') n++;
        return n;
    }

    // Apply ops; `hooks` lets the scene animate (add/remove/patch/po).
    apply(ops, hooks = {}) {
        for (const op of ops) {
            switch (op[0]) {
                case '+': this.nodes.set(op[1], { id: op[1], t: 'and', f0: op[2], f1: op[3], name: null }); hooks.add && hooks.add(op[1]); break;
                case '-': this.nodes.delete(op[1]); hooks.remove && hooks.remove(op[1]); break;
                case '~': { const n = this.nodes.get(op[1]); n.f0 = op[2]; n.f1 = op[3]; hooks.patch && hooks.patch(op[1]); break; }
                case 'o': this.pos[op[1]] = op[2]; hooks.po && hooks.po(op[1]); break;
            }
        }
    }

    revert(ops, hooks = {}) {
        for (let k = ops.length - 1; k >= 0; k--) {
            const op = ops[k];
            switch (op[0]) {
                case '+': this.nodes.delete(op[1]); hooks.remove && hooks.remove(op[1]); break;
                case '-': this.nodes.set(op[1], { id: op[1], t: 'and', f0: op[2], f1: op[3], name: null }); hooks.add && hooks.add(op[1]); break;
                case '~': { const n = this.nodes.get(op[1]); n.f0 = op[4]; n.f1 = op[5]; hooks.patch && hooks.patch(op[1]); break; }
                case 'o': this.pos[op[1]] = op[3]; hooks.po && hooks.po(op[1]); break;
            }
        }
    }

    // In-place pass finished: renumber ids with remap[old] = new (or -1).
    renumber(remap) {
        const nodes = new Map();
        const ml = (l) => l < 0 ? l : (remap[l >> 1] << 1) | (l & 1);
        for (const n of this.nodes.values()) {
            const nid = n.id < remap.length ? remap[n.id] : -1;
            if (nid < 0) continue;
            nodes.set(nid, { ...n, id: nid, f0: ml(n.f0), f1: ml(n.f1) });
        }
        this.nodes = nodes;
        this.pos = this.pos.map(ml);
    }
}

// Inverse of an in-place remap (new id -> old id).
export function invertRemap(remap) {
    let max = 0;
    for (const v of remap) if (v > max) max = v;
    const inv = new Int32Array(max + 1).fill(-1);
    remap.forEach((v, i) => { if (v >= 0) inv[v] = i; });
    return inv;
}

// Canonical description for comparisons in tests.
export function signature(g) {
    const ands = [];
    for (const n of g.nodes.values()) if (n.t === 'and') ands.push(`${n.id}:${Math.min(n.f0, n.f1)},${Math.max(n.f0, n.f1)}`);
    ands.sort();
    return ands.join(' ') + ' | ' + g.pos.join(',');
}
