// Trace recording for passes.
//
// Every pass reports, for each node it visits, a compact "visit" record
// (node, outcome, gain). Full candidate-level detail is too large to keep for
// every node of a real circuit, so it is produced on demand: the pass is
// re-run deterministically from its start snapshot with a probe set on one
// visit index, and the tracer captures everything about that visit and stops
// the pass there.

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
        this.mirror = null;       // set by passes that build a new AIG (mirror.js)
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
    finish() {
        if (this.on) {
            this.detail.record = this.visits[this.cur];
            throw new ProbeDone(this.detail);
        }
    }
}
