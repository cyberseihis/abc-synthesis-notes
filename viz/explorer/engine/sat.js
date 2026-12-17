// A compact CDCL SAT solver (two watched literals, 1-UIP learning, VSIDS-ish
// activity, Luby restarts). Small and dependency-free: it only has to decide
// equivalence of two AIG nodes inside `fraig` and in the tests.
// Literals: 2*v + sign, variables 0..n-1.

export class Solver {
    constructor(nVars = 0) {
        this.n = 0;
        this.clauses = [];
        this.watches = [];
        this.assign = [];      // -1 unassigned, 0 false, 1 true (value of var)
        this.level = [];
        this.reason = [];
        this.activity = [];
        this.polarity = [];
        this.trail = [];
        this.trailLim = [];
        this.qhead = 0;
        this.varInc = 1;
        this.ok = true;
        this.conflicts = 0;
        for (let i = 0; i < nVars; i++) this.newVar();
    }

    newVar() {
        const v = this.n++;
        this.watches.push([], []);
        this.assign.push(-1);
        this.level.push(0);
        this.reason.push(null);
        this.activity.push(0);
        this.polarity.push(1);
        return v;
    }

    value(l) {
        const a = this.assign[l >> 1];
        return a < 0 ? -1 : (a ^ (l & 1));
    }

    addClause(lits) {
        if (!this.ok) return false;
        // simplify at level 0
        const seen = new Set();
        const c = [];
        for (const l of lits) {
            if (seen.has(l ^ 1)) return true;           // tautology
            if (seen.has(l)) continue;
            const v = this.value(l);
            if (v === 1 && this.level[l >> 1] === 0) return true;
            if (v === 0 && this.level[l >> 1] === 0) continue;
            seen.add(l); c.push(l);
        }
        if (c.length === 0) { this.ok = false; return false; }
        if (c.length === 1) {
            if (!this.enqueue(c[0], null)) { this.ok = false; return false; }
            if (this.propagate()) { this.ok = false; return false; }
            return true;
        }
        this.attach(c);
        return true;
    }

    attach(c) {
        this.clauses.push(c);
        this.watches[c[0] ^ 1].push(c);
        this.watches[c[1] ^ 1].push(c);
    }

    enqueue(l, reason) {
        const v = this.value(l);
        if (v === 0) return false;
        if (v === 1) return true;
        const x = l >> 1;
        this.assign[x] = (l & 1) ^ 1;
        this.level[x] = this.trailLim.length;
        this.reason[x] = reason;
        this.trail.push(l);
        return true;
    }

    // returns conflicting clause or null
    propagate() {
        while (this.qhead < this.trail.length) {
            const p = this.trail[this.qhead++];       // p is true; look at clauses watching ~p
            const ws = this.watches[p];
            let i = 0, j = 0;
            const falseLit = p ^ 1;
            while (i < ws.length) {
                const c = ws[i++];
                if (c[0] === falseLit) { c[0] = c[1]; c[1] = falseLit; }
                if (this.value(c[0]) === 1) { ws[j++] = c; continue; }
                let found = false;
                for (let k = 2; k < c.length; k++) {
                    if (this.value(c[k]) !== 0) {
                        c[1] = c[k]; c[k] = falseLit;
                        this.watches[c[1] ^ 1].push(c);
                        found = true;
                        break;
                    }
                }
                if (found) continue;
                ws[j++] = c;
                if (this.value(c[0]) === 0) {
                    while (i < ws.length) ws[j++] = ws[i++];
                    ws.length = j;
                    this.qhead = this.trail.length;
                    return c;
                }
                this.enqueue(c[0], c);
            }
            ws.length = j;
        }
        return null;
    }

    bump(v) {
        this.activity[v] += this.varInc;
        if (this.activity[v] > 1e100) {
            for (let i = 0; i < this.n; i++) this.activity[i] *= 1e-100;
            this.varInc *= 1e-100;
        }
    }

    analyze(confl) {
        const seen = new Uint8Array(this.n);
        const learnt = [-1];
        let pathC = 0, p = -1, idx = this.trail.length - 1;
        const curLevel = this.trailLim.length;
        let c = confl;
        do {
            for (let k = (p === -1 ? 0 : 1); k < c.length; k++) {
                const q = c[k];
                const v = q >> 1;
                if (seen[v] || this.level[v] === 0) continue;
                seen[v] = 1;
                this.bump(v);
                if (this.level[v] >= curLevel) pathC++;
                else learnt.push(q);
            }
            while (!seen[this.trail[idx] >> 1]) idx--;
            p = this.trail[idx];
            c = this.reason[p >> 1];
            seen[p >> 1] = 0;
            pathC--;
            idx--;
        } while (pathC > 0);
        learnt[0] = p ^ 1;
        let bt = 0;
        if (learnt.length > 1) {
            let maxI = 1;
            for (let k = 2; k < learnt.length; k++) if (this.level[learnt[k] >> 1] > this.level[learnt[maxI] >> 1]) maxI = k;
            [learnt[1], learnt[maxI]] = [learnt[maxI], learnt[1]];
            bt = this.level[learnt[1] >> 1];
        }
        this.varInc *= 1.05;
        return { learnt, bt };
    }

    cancelUntil(lvl) {
        if (this.trailLim.length <= lvl) return;
        const stop = this.trailLim[lvl];
        for (let i = this.trail.length - 1; i >= stop; i--) {
            const v = this.trail[i] >> 1;
            this.polarity[v] = this.assign[v];
            this.assign[v] = -1;
            this.reason[v] = null;
        }
        this.trail.length = stop;
        this.trailLim.length = lvl;
        this.qhead = stop;
    }

    pickBranch() {
        let best = -1, act = -1;
        for (let v = 0; v < this.n; v++) {
            if (this.assign[v] < 0 && this.activity[v] > act) { act = this.activity[v]; best = v; }
        }
        return best;
    }

    // Returns true (SAT), false (UNSAT), or null (conflict limit reached).
    // Reason clauses always keep their implied literal at index 0.
    solve(conflictLimit = Infinity) {
        if (!this.ok) return false;
        let conflictsHere = 0;
        let restartIdx = 1, restartLimit = 100 * luby(1);
        let sinceRestart = 0;
        for (;;) {
            const confl = this.propagate();
            if (confl) {
                this.conflicts++; conflictsHere++; sinceRestart++;
                if (this.trailLim.length === 0) { this.ok = false; return false; }
                const { learnt, bt } = this.analyze(confl);
                this.cancelUntil(Math.max(bt, 0));
                if (learnt.length === 1) {
                    this.cancelUntil(0);
                    if (!this.enqueue(learnt[0], null)) { this.ok = false; return false; }
                } else {
                    this.attach(learnt);
                    this.enqueue(learnt[0], learnt);
                }
                if (conflictsHere >= conflictLimit) { this.cancelUntil(0); return null; }
                continue;
            }
            if (sinceRestart >= restartLimit) {
                sinceRestart = 0;
                restartLimit = 100 * luby(++restartIdx);
                this.cancelUntil(0);
                continue;
            }
            const v = this.pickBranch();
            if (v < 0) return true;
            const next = (v << 1) | (this.polarity[v] === 1 ? 0 : 1);
            this.trailLim.push(this.trail.length);
            this.enqueue(next, null);
        }
    }

    model() {
        return this.assign.slice();
    }
}

function luby(i) {
    let size = 1, seq = 0;
    while (size < i + 1) { seq++; size = 2 * size + 1; }
    let x = i;
    while (size - 1 !== x) { size = (size - 1) >> 1; seq--; x = x % size; }
    return Math.pow(2, seq);
}

// Tseitin-encode the AND cones of `roots` (literals of an AIG-like object
// with f0/f1/isAnd) into `solver`. Returns map nodeId -> solver var.
export function encodeCones(aig, roots, solver, varMap = new Map()) {
    const stack = roots.map(l => l >> 1);
    const order = [];
    const seen = new Set(varMap.keys());
    while (stack.length) {
        const n = stack.pop();
        if (seen.has(n)) continue;
        seen.add(n);
        order.push(n);
        if (aig.isAnd(n)) { stack.push(aig.f0[n] >> 1); stack.push(aig.f1[n] >> 1); }
    }
    for (const n of order) if (!varMap.has(n)) varMap.set(n, solver.newVar());
    for (const n of order) {
        const v = varMap.get(n);
        if (n === 0) { solver.addClause([(v << 1) | 1]); continue; }  // const0 is false
        if (!aig.isAnd(n)) continue;
        const a = aig.f0[n], b = aig.f1[n];
        const la = (varMap.get(a >> 1) << 1) | (a & 1);
        const lb = (varMap.get(b >> 1) << 1) | (b & 1);
        const lo = v << 1;
        solver.addClause([lo ^ 1, la]);
        solver.addClause([lo ^ 1, lb]);
        solver.addClause([lo, la ^ 1, lb ^ 1]);
    }
    return varMap;
}
