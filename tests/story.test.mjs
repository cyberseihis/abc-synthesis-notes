// The viewer's model and stories, without a browser: replaying history lands
// on the engine's results, and every alternative the page draws computes the
// same function as the gate it would replace.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { handlers as worker } from '../viz/explorer/ui/worker.js';
import { History, Graph } from '../viz/explorer/ui/model.js';
import { buildStory } from '../viz/explorer/ui/story.js';
import { generate } from '../viz/explorer/engine/generators.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ex = (f) => ({ name: f, data: new Uint8Array(fs.readFileSync(path.join(here, '..', 'viz', 'explorer', 'examples', f))) });
const gen = (k, p) => { const g = generate(k, p); return { name: g.name, data: new TextEncoder().encode(g.text) }; };

const SCRIPT = ['rw', 'b', 'rf', 'rs -K 8 -N 2', 'fraig', 'rwz', 'rfz', 'rsz -K 6', 'b'];
const CIRCUITS = [ex('maj.blif'), ex('maj4.blif'), ex('refactor_win.blif'), ex('resub_win.blif'), ex('fraig_eq.blif'), ex('chain.blif'), ex('seq.blif'),
    gen('adder', { bits: 3 }), gen('alu', { bits: 2 }), gen('multiplier', { bits: 3 }), gen('comparator', { bits: 4 }), gen('majority', { bits: 5 })];

function open(c, script = SCRIPT) {
    const h = new History();
    const r = worker.load(c);
    h.load(r.pass, r.snap);
    script.forEach((text, i) => { const p = worker.apply({ text, base: i }); h.push(i, p.pass, p.snap); });
    return h;
}

// the engine's output of pass p, in stable ids
function expected(h, p) {
    const P = h.passes[p], g = Graph.inputs(P.snap), u = P.uidOut, nPi = P.snap.piNames.length;
    const L = (l) => (u[l >> 1] << 1) | (l & 1);
    const ops = [];
    for (let i = 0; i < P.snap.ands.length; i += 2) ops.push(['+', u[nPi + 1 + i / 2], L(P.snap.ands[i]), L(P.snap.ands[i + 1])]);
    g.apply(ops);
    g.pos = Array.from(P.snap.pos, L);
    return g.signature();
}

test('history replays every pass forwards and backwards in stable ids', () => {
    for (const c of [...CIRCUITS, ex('epfl/ctrl.aig'), ex('epfl/int2float.aig'), ex('epfl/router.aig')]) {
        const h = open(c);
        const want = h.passes.map((_, p) => expected(h, p));
        const starts = [];
        for (let p = 0; p < h.passes.length; p++) {
            starts.push(h.g.signature());
            h.seek(h.end(p));
            assert.equal(h.g.signature(), want[p], `${c.name} after ${h.passes[p].rec.cmd}`);
        }
        for (let p = h.passes.length - 1; p >= 0; p--) {
            h.seek(h.passes[p].base);
            assert.equal(h.g.signature(), starts[p], `${c.name} before ${h.passes[p].rec.cmd}`);
        }
    }
});

const NAME = /\[\[(~?)(\d+)\]\]/g;

// value of `id` in g for a leaf assignment
function value(g, id, env, depth = 0) {
    if (env.has(id)) return env.get(id);
    const n = g.nodes.get(id);
    assert.ok(n && n.t === 'and' && depth < 300, `node ${id} is not inside its window`);
    const v = (value(g, n.f0 >> 1, env, depth + 1) ^ (n.f0 & 1)) & (value(g, n.f1 >> 1, env, depth + 1) ^ (n.f1 & 1));
    env.set(id, v);
    return v;
}

function ghostValue(g, ghost, env) {
    const vals = [];
    const at = (r) => (r.g !== undefined ? vals[r.g] : value(g, r.n, env)) ^ r.c;
    for (const x of ghost.gates) vals.push(at(x.in[0]) & at(x.in[1]));
    return at(ghost.out);
}

function assignments(leaves) {
    const out = [];
    const k = leaves.length, total = k <= 6 ? 1 << k : 48;
    for (let m = 0; m < total; m++) out.push(new Map([[0, 0], ...leaves.map((l, i) => [l, k <= 6 ? (m >> i) & 1 : (Math.random() < 0.5 ? 1 : 0)])]));
    return out;
}

test('every beat is about gates that exist and every alternative is equivalent', () => {
    let nBeats = 0, nAlt = 0, nFormula = 0;
    for (const c of CIRCUITS) {
        const h = open(c);
        h.passes.forEach((P, p) => {
            for (const s of h.steps(p, true)) {
                const D = worker.probe({ pass: p, visit: s.visit });
                const at = P.base + s.before;
                h.seek(at);
                const before = new Set(h.g.nodes.keys());
                const beats = buildStory(P.rec.pass, D, P.uid, { cmd: P.rec.cmd });
                assert.ok(beats.length > 0);
                const applied = beats.filter(b => b.applied);
                assert.equal(applied.length, s.c >= 0 ? 1 : 0, `${c.name} ${P.rec.cmd} visit ${s.visit}: ${beats.map(b => b.label)}`);
                if (applied.length) assert.equal(beats[beats.length - 1], applied[0]);
                const created = new Set(s.c >= 0 ? P.commits[s.c].ops.filter(o => o[0] === '+').map(o => o[1]) : []);
                for (const b of beats) {
                    nBeats++;
                    const where = `${c.name} ${P.rec.cmd} ${b.title} / ${b.label}`;
                    for (const t of [b.title, b.text, ...(b.gates || []).map(x => x.text)]) {
                        assert.ok(t && !/undefined|NaN|null/.test(t), `${where}: ${t}`);
                        for (const m of t.matchAll(NAME)) assert.ok(before.has(+m[2]) || created.has(+m[2]), `${where}: unknown gate ${m[2]}`);
                    }
                    const alts = b.cands ? b.cands.map(x => x.lens) : b.lens ? [b.lens] : [];
                    for (const L of alts) {
                        if (!L.ghost || !L.ghost.out || L.root === null || L.upTo !== undefined) continue;
                        nAlt++;
                        for (const env of assignments(L.leaves)) {
                            const e2 = new Map(env);
                            assert.equal(ghostValue(h.g, L.ghost, e2), value(h.g, L.root, env), `${where}: alternative differs`);
                        }
                    }
                    for (const x of b.cands || []) {
                        if (!x.formula) continue;
                        nFormula++;
                        const js = x.formula.replace(NAME, (_, inv, id) => `(v(${id})^${inv ? 1 : 0})`).replace(/·/g, '&').replace(/\+/g, '|').replace(/⊕/g, '^');
                        const f = new Function('v', `return ${js}`);
                        for (const env of assignments(x.lens.leaves)) {
                            const want = value(h.g, x.lens.root, env);
                            assert.equal(f((id) => value(h.g, id, env)) & 1, want, `${where}: formula ${x.formula}`);
                        }
                    }
                }
            }
        });
    }
    assert.ok(nBeats > 3000 && nAlt > 3000 && nFormula > 2000, `${nBeats} beats, ${nAlt} alternatives, ${nFormula} formulas`);
});
