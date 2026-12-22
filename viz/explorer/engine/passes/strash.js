// `strash`: turn the loaded logic network into a structurally hashed AIG
// (Abc_NtkStrash). Each network node's SOP becomes ANDs: multi-cube SOPs on
// more than two inputs are factored first (Abc_ConvertSopToAig ->
// Dec_GraphFactorSop), others are built cube by cube. Every AND request goes
// through the hash table; the trace records hits and trivial folds.

import { Aig } from '../aig.js';
import { sopFactor, coverToString } from '../factor.js';

export function strashPass(net, opts, tr) {
    const aig = new Aig();
    aig.log = [];                 // edits, handed to the commits below
    const commitOf = new Map();   // signal -> its commit
    aig.modelName = net.model;
    const sig = new Map();   // network signal name -> AIG literal
    for (const nm of net.inputs) sig.set(nm, aig.addPi(nm));
    for (const lt of net.latches) sig.set(lt.name, aig.addPi(lt.name));
    aig.nLatches = net.latches.length;
    aig.latchInit = net.latches.map(l => l.init);

    // instrumented AND: classify every request
    let log = null, hits = 0;
    const andTraced = (a, b) => {
        const r = aig.lookup(a, b);
        if (r >= 0) {
            const trivial = a === b || a === (b ^ 1) || a <= 1 || b <= 1;
            tr.count(trivial ? 'trivialFolds' : 'hashHits');
            if (!trivial) hits++;
            if (log) log.push({ a, b, r, verdict: trivial ? 'trivial' : 'hash hit' });
            return r;
        }
        const n = aig.and(a, b);
        tr.count('andsCreated');
        if (log) log.push({ a, b, r: n, verdict: 'new' });
        return n;
    };
    const orTraced = (a, b) => andTraced(a ^ 1, b ^ 1) ^ 1;

    // DFS order over the network
    const order = [];
    const state = new Map();
    const visit = (root) => {
        const stack = [[root, 0]];
        while (stack.length) {
            const top = stack[stack.length - 1];
            const [nm, phase] = top;
            if (sig.has(nm) || state.get(nm) === 2) { stack.pop(); continue; }
            const node = net.nodes.get(nm);
            if (!node) throw new Error(`signal "${nm}" is used but never defined`);
            if (phase === 0) {
                if (state.get(nm) === 1) throw new Error(`combinational loop through "${nm}"`);
                state.set(nm, 1);
                top[1] = 1;
                for (let i = node.fanins.length - 1; i >= 0; i--) {
                    const f = node.fanins[i];
                    if (!sig.has(f) && state.get(f) !== 2) {
                        if (state.get(f) === 1) throw new Error(`combinational loop through "${f}"`);
                        stack.push([f, 0]);
                    }
                }
            } else {
                stack.pop();
                state.set(nm, 2);
                order.push(nm);
                sig.set(nm, null);   // placeholder, filled below in order
            }
        }
    };
    // ABC's AIGER reader creates the ANDs in file order (which fixes fanin
    // order and thus later DFS orders); logic networks are strashed in DFS
    // order from the outputs (Abc_NtkStrashPerform).
    if (net.kind.startsWith('AIGER')) for (const nm of net.nodes.keys()) visit(nm);
    for (const o of net.outputs) visit(o.src);
    for (const lt of net.latches) visit(lt.next);
    // undo placeholders so we can build in order
    for (const nm of order) sig.delete(nm);

    for (const nm of order) {
        const node = net.nodes.get(nm);
        const D = tr.begin(-1, nm);
        log = D ? [] : null;
        hits = 0;
        const ins = node.fanins.map(f => sig.get(f));
        const before = aig.nAnds;
        let res, method;
        const nVars = node.fanins.length;
        if (nVars === 0) {
            res = node.cubes.length ? 1 : 0;
            method = 'constant';
        } else if (nVars > 2 && node.cubes.length > 1) {
            // factor the SOP (positive-phase cover, complemented if outVal = 0)
            const cubes = node.cubes.map(c => {
                let m = 0;
                for (let v = 0; v < c.length; v++) {
                    if (c[v] === '1') m |= 1 << (2 * v);
                    else if (c[v] === '0') m |= 1 << (2 * v + 1);
                }
                return m >>> 0;
            });
            const g = sopFactor(cubes, node.outVal === 0 ? 1 : 0, nVars);
            for (let i = 0; i < nVars; i++) g.nodes[i].func = ins[i];
            if (g.isConst) res = (g.root & 1) ? 0 : 1;
            else if (g.isVar()) res = g.nodes[g.root >> 1].func ^ (g.root & 1);
            else {
                for (let i = g.nLeaves; i < g.nodes.length; i++) {
                    const nd = g.nodes[i];
                    nd.func = andTraced(g.nodes[nd.e0 >> 1].func ^ (nd.e0 & 1), g.nodes[nd.e1 >> 1].func ^ (nd.e1 & 1));
                }
                res = g.nodes[g.root >> 1].func ^ (g.root & 1);
            }
            method = 'factored';
            if (D) D.factored = g.describe(node.fanins);
        } else {
            let sum = 0;
            for (const c of node.cubes) {
                let prod = 1;
                for (let v = 0; v < c.length; v++) {
                    if (c[v] === '1') prod = andTraced(prod, ins[v]);
                    else if (c[v] === '0') prod = andTraced(prod, ins[v] ^ 1);
                }
                sum = orTraced(sum, prod);
            }
            res = node.outVal === 0 ? sum ^ 1 : sum;
            method = node.aig ? 'and gate' : 'cube by cube';
        }
        sig.set(nm, res);
        const created = aig.nAnds - before;
        if (D) {
            D.kind = 'strash';
            D.name = nm;
            D.fanins = node.fanins.slice();
            D.faninLits = ins.slice();
            D.cubes = node.cubes.slice();
            D.outVal = node.outVal;
            D.method = method;
            D.sop = node.fanins.length ? coverToString(node.cubes.map(c => {
                let m = 0;
                for (let v = 0; v < c.length; v++) { if (c[v] === '1') m |= 1 << (2 * v); else if (c[v] === '0') m |= 1 << (2 * v + 1); }
                return m >>> 0;
            }), nVars, node.fanins) + (node.outVal ? '' : '  (OFF-set: output complemented)') : (res ? '1' : '0');
            D.requests = log;
            D.result = res;
        }
        if (created > 0 || hits > 0) {
            const c = tr.commits.length;
            tr.commit({ gain: -created, kind: created ? method : 'already there', label: nm, hits, created: [], deleted: [], ops: aig.log, newLit: res });
            aig.log = [];
            commitOf.set(nm, tr.commits[c]);
        }
        if (created > 0) {
            tr.end('built', -created, { added: created });
        } else {
            tr.end(log && log.length === 0 ? 'wire' : 'shared', 0);
        }
        tr.finish();
    }

    net.outputs.forEach(o => aig.addPo(sig.get(o.src), o.name));
    net.latches.forEach(lt => aig.addPo(sig.get(lt.next), `${lt.name}_in`));
    // outputs appear together with the logic that drives them
    if (!tr.commits.length) { tr.begin(-1, 'outputs'); tr.commit({ gain: 0, kind: 'outputs', created: [], deleted: [], ops: [], newLit: 0 }); tr.end('wire'); tr.finish(); }
    const last = tr.commits[tr.commits.length - 1];
    const drivers = [...net.outputs.map(o => o.src), ...net.latches.map(l => l.next)];
    drivers.forEach((src, i) => (commitOf.get(src) || last).ops.push(['o', i, aig.pos[i], -1]));
    aig.log = last.ops;
    const dangling = aig.cleanup();
    aig.log = null;
    tr.count('danglingRemoved', dangling.length);
    return aig;
}
