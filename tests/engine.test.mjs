// Engine tests: run with `npm test` (node --test).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { npn4 } from '../viz/explorer/engine/npn4.js';
import { rwrLibrary } from '../viz/explorer/engine/rwrlib.js';
import { Solver } from '../viz/explorer/engine/sat.js';
import { parseAuto, writeAiger } from '../viz/explorer/engine/io.js';
import { Session, parseScript, PRESETS } from '../viz/explorer/engine/script.js';
import { GENERATORS, generate } from '../viz/explorer/engine/generators.js';
import { truthIsop, sopFactor } from '../viz/explorer/engine/factor.js';
import * as TT from '../viz/explorer/engine/truth.js';
import { checkEquiv } from './sim.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const examples = path.join(here, '..', 'examples');

function session(name, text) {
    return new Session(parseAuto(name, typeof text === 'string' ? text : new Uint8Array(text)));
}

test('NPN tables: 222 classes, canonical forms are fixed points', () => {
    const { canons, map, nClasses } = npn4();
    assert.equal(nClasses, 222);
    const seen = new Set();
    for (let t = 0; t < 65536; t++) {
        assert.equal(canons[canons[t]], canons[t]);
        assert.ok(map[t] < 222);
        seen.add(map[t]);
    }
    assert.equal(seen.size, 222);
});

test('rewriting library: every subgraph implements its class representative', () => {
    const lib = rwrLibrary();
    assert.ok(lib.nLoaded > 1700);
    let n = 0;
    for (const cls of lib.classes) {
        for (const node of cls) {
            const t = node.graph.truth()[0] & 0xFFFF;
            assert.equal(t, node.truth, `class subgraph truth ${t.toString(16)} != ${node.truth.toString(16)}`);
            n++;
        }
    }
    assert.ok(n > 0);
});

test('ISOP + factoring reproduce the function', () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed; };
    for (const nVars of [1, 2, 3, 4, 5, 6, 7, 8]) {
        for (let k = 0; k < 20; k++) {
            const t = new Uint32Array(TT.nWords(nVars));
            for (let i = 0; i < t.length; i++) t[i] = rnd();
            TT.mask(t, nVars);
            const isop = truthIsop(t, nVars);
            const g = sopFactor(isop.cubes, isop.compl, nVars);
            assert.ok(TT.equal(TT.mask(g.truth(), nVars), t), `nVars=${nVars}`);
        }
    }
});

test('SAT solver: pigeonhole 5->4 is UNSAT, random satisfiable formula has a model', () => {
    const s = new Solver();
    const P = 5, H = 4, v = (p, h) => p * H + h;
    for (let i = 0; i < P * H; i++) s.newVar();
    for (let p = 0; p < P; p++) s.addClause(Array.from({ length: H }, (_, h) => v(p, h) << 1));
    for (let h = 0; h < H; h++) for (let p = 0; p < P; p++) for (let q = p + 1; q < P; q++) s.addClause([(v(p, h) << 1) | 1, (v(q, h) << 1) | 1]);
    assert.equal(s.solve(), false);

    const s2 = new Solver(10);
    const clauses = [[0, 2, 5], [1, 7], [3, 4, 9], [6, 11, 13], [8, 15], [12, 14, 16], [17, 18, 1]];
    for (const c of clauses) s2.addClause(c);
    assert.equal(s2.solve(), true);
    const m = s2.model();
    for (const c of clauses) assert.ok(c.some(l => (m[l >> 1] ^ (l & 1)) === 1));
});

test('AIGER write/read round trip (ascii and binary)', () => {
    const s = session('adder.blif', generate('adder', { bits: 4 }).text);
    s.run(parseScript('strash'));
    const snap = s.snaps[0];
    for (const binary of [false, true]) {
        const data = writeAiger(snap, binary);
        const s2 = session(binary ? 'x.aig' : 'x.aag', data);
        s2.run(parseScript('strash'));
        assert.equal(checkEquiv(snap, s2.snaps[0]), true);
        assert.equal(s2.snaps[0].ands.length, snap.ands.length);
    }
});

test('BENCH reader', () => {
    const text = 'INPUT(a)\nINPUT(b)\nINPUT(c)\nOUTPUT(z)\nx = NAND(a, b)\ny = XOR(x, c, a)\nz = NOR(x, y)\n';
    const s = session('t.bench', text);
    s.run(parseScript('strash'));
    assert.equal(s.snaps[0].pos.length, 1);
    // z = !(x | y) with x = !(a&b), y = x^c^a: check one assignment
    assert.ok(s.snaps[0].ands.length > 0);
});

// Every pass must preserve the function of every output.
const SCRIPTS = ['b; rw; rf; b; rwz; rfz; b', 'rs; rs -K 6 -N 2; rsz -K 10 -N 2', 'fraig; b; fraig', PRESETS.resyn2];
const CIRCUITS = [
    ...['aoi3', 'maj', 'chain', 'refactor_win', 'resub_win', 'fraig_eq', 'maj4', 'seq'].map(n => ({ name: `${n}.blif`, text: fs.readFileSync(path.join(examples, `${n}.blif`), 'utf8') })),
    ...Object.keys(GENERATORS).map(k => generate(k, {})),
];
for (const c of CIRCUITS) {
    test(`passes preserve function: ${c.name}`, () => {
        for (const script of SCRIPTS) {
            const s = session(c.name, c.text);
            s.run(parseScript(script));
            for (let i = 1; i < s.snaps.length; i++) {
                assert.equal(checkEquiv(s.snaps[i - 1], s.snaps[i]), true, `${c.name}: ${s.passes[i].cmd} changed the function`);
                assert.ok(s.passes[i].after.ands <= s.passes[i].before.ands || s.passes[i].pass === 'balance', `${s.passes[i].cmd} grew the AIG`);
            }
        }
    });
}

test('probing a visit replays the pass deterministically', () => {
    const s = session('mult.blif', generate('multiplier', { bits: 4 }).text);
    s.run(parseScript('b; rw; rf; rs -K 8 -N 2; b; fraig'));
    for (let i = 1; i < s.passes.length; i++) {
        const p = s.passes[i];
        const targets = new Set([0, p.visits.length - 1]);
        for (const c of p.commits.slice(0, 3)) targets.add(c.visit);
        for (const v of targets) {
            if (v < 0) continue;
            const d = s.probe(i, v);
            assert.ok(d, `${p.cmd}: probe ${v} returned nothing`);
            assert.equal(d.visit, v);
            assert.equal(d.record.node, p.visits[v].node);
            assert.equal(d.record.outcome, p.visits[v].outcome, `${p.cmd} visit ${v}`);
            assert.equal(d.record.gain, p.visits[v].gain);
        }
    }
});

// Bit-exact comparison with ABC, when an ABC binary is available
// (ABC=/path/to/abc npm test). Skipped otherwise.
const ABC = process.env.ABC || path.join(here, '..', '..', 'abc', 'abc');
test('matches ABC pass by pass', { skip: !fs.existsSync(ABC) && 'ABC binary not found (set $ABC)' }, () => {
    const rc = path.join(path.dirname(ABC), 'abc.rc');
    const script = 'b; rw; rf; b; rw; rwz; b; rfz; rwz; b; rs -K 8 -N 2; rsz -K 10';
    const tmp = fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'abccmp-'));
    for (const c of CIRCUITS) {
        const f = path.join(tmp, c.name);
        fs.writeFileSync(f, c.text);
        const cmds = script.split(';').map(x => x.trim());
        const out = execFileSync(ABC, ['-c', `source ${rc}; read ${f}; strash; ps; ` + cmds.map(x => `${x}; ps`).join('; ')], { encoding: 'utf8' });
        const abcStats = [...out.matchAll(/and =\s*(\d+)\s+lev =\s*(\d+)/g)].map(m => [Number(m[1]), Number(m[2])]);
        const s = session(c.name, c.text);
        s.run(parseScript('strash; ' + script));
        const ours = s.passes.map(p => [p.after.ands, p.after.levels]);
        assert.deepEqual(ours, abcStats, `${c.name}`);
    }
});

// The viewer replays commits with the engine's edit ops; replaying a pass
// forwards must give exactly its output, and backwards its input.
import { GraphState, invertRemap, signature } from '../viz/explorer/ui/graphstate.js';
test('commit edit ops replay a pass forwards and backwards', () => {
    for (const c of [generate('multiplier', { bits: 5 }), generate('alu', {}), { name: 'ctrl.aig', text: fs.readFileSync(path.join(here, '..', 'viz', 'explorer', 'examples', 'epfl', 'ctrl.aig')) }]) {
        const s = session(c.name, c.text);
        s.run(parseScript('b; rw; rf; rs -K 8 -N 2; rwz; rfz'));
        for (let i = 1; i < s.passes.length; i++) {
            const p = s.passes[i];
            if (!p.inPlace) continue;
            const g = GraphState.fromSnap(s.snaps[i - 1]);
            const start = signature(g);
            for (const cm of p.commits) g.apply(cm.ops);
            const working = signature(g);
            g.renumber(p.remap);
            assert.equal(signature(g), signature(GraphState.fromSnap(s.snaps[i])), `${c.name} ${p.cmd}: forward replay`);
            g.renumber(invertRemap(p.remap));
            assert.equal(signature(g), working);
            for (let k = p.commits.length - 1; k >= 0; k--) g.revert(p.commits[k].ops);
            assert.equal(signature(g), start, `${c.name} ${p.cmd}: backward replay`);
        }
    }
});

test('single-node mode visits only the chosen node', () => {
    const s = session('mult.blif', generate('multiplier', { bits: 4 }).text);
    s.run(parseScript('b'));
    const full = s.apply({ pass: 'rewrite', args: [], text: 'rw' }, 1);
    const node = full.commits[0].node;
    const one = s.apply({ pass: 'rewrite', args: [], text: 'rw' }, 1, { only: new Set([node]) });
    assert.equal(one.visits.length, 1);
    assert.equal(one.commits.length, 1);
    assert.equal(one.commits[0].gain, full.commits[0].gain);
    assert.equal(checkEquiv(s.snaps[1], s.snaps[2]), true);
    assert.ok(s.probe(2, 0));
});
