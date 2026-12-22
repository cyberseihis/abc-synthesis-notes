// Turns the engine's record of one decision into a story: a list of beats,
// each a single thought ("this window", "this alternative", "swap") with a
// title, a sentence, the subcircuit it is about and the evidence for it.
// Beats that weigh an alternative also break down gate by gate.
//
// No DOM and no drawing here. Node references in text are written [[35]], or
// [[~35]] when inverted; the page turns them into names. Everything is in the
// history's stable ids (see model.js).
//
// A lens describes the subcircuit to show:
//   root, leaves      the gate in question and the signals its window starts at
//   freed             gates that disappear if root is replaced
//   helpers           other existing signals worth showing
//   ghost             the alternative: { gates: [{ in: [ref, ref], st, of }], out: ref }
//                     ref = { n: uid, c } | { g: index, c };  st = new | keep | reuse
//   dim               ids that exist but are out of play

import { truthToGraph } from '../engine/factor.js';
import * as TT from '../engine/truth.js';

const ref = (l) => `[[${l & 1 ? '~' : ''}${l >> 1}]]`;
const n = (id) => `[[${id}]]`;
const pl = (k, one, many = one + 's') => `${k} ${k === 1 ? one : many}`;
const list = (ids) => ids.map(n).join(', ');
const cap = (s) => s[0].toUpperCase() + s.slice(1);

// ---- formulas -------------------------------------------------------------

// Print a decomposition graph as sums and products over `leaves` (literals).
export function formula(graph, leaves, flip = 0) {
    if (graph.isConst) return (graph.root & 1) ^ flip ? '0' : '1';
    const nl = graph.nLeaves;
    const kids = (e) => graph.nodes[(e >> 1) - nl];
    const isLeaf = (e) => (e >> 1) < nl;
    const xor = (e) => {
        // ¬(p · q) with p = ¬(a·b), q = ¬(¬a·¬b): a·b + ¬a·¬b
        if (isLeaf(e)) return null;
        const [p, q] = kids(e);
        if (isLeaf(p) || isLeaf(q) || !(p & 1) || !(q & 1)) return null;
        const [a, b] = kids(p), [c, d] = kids(q);
        let y = null;
        if (a === (c ^ 1) && b === (d ^ 1)) y = [a, b];
        else if (a === (d ^ 1) && b === (c ^ 1)) y = [a, b];
        // e positive is ¬(a·b)·¬(¬a·¬b) = a ⊕ b
        return y && [y[0], y[1] ^ (e & 1)];
    };
    const go = (e, up) => {
        if (isLeaf(e)) return ref(leaves[e >> 1] ^ (e & 1));
        const x = xor(e);
        if (x) {
            // push inversions out of the operands
            const inv = (x[0] ^ x[1]) & 1;
            const s = `${go(x[0] & ~1, 'x')} ⊕ ${go((x[1] & ~1) | inv, 'x')}`;
            return up ? `(${s})` : s;
        }
        const op = e & 1 ? '+' : '·';
        const s = kids(e).map(k => go(k ^ (e & 1), op)).join(op === '+' ? ' + ' : '·');
        return !up || up === op || (op === '·' && up === '+') ? s : `(${s})`;
    };
    return go(graph.root ^ flip, '');
}

function hexWords(hex, nVars) {
    const w = new Uint32Array(TT.nWords(nVars));
    const d = hex.length;
    for (let i = 0; i < d; i++) w[i >> 3] |= parseInt(hex[d - 1 - i], 16) << ((i & 7) * 4);
    return TT.mask(w, nVars);
}

function sop(cubes, leaves) {
    if (!cubes.length) return '0';
    return cubes.map((c) => {
        const t = [];
        leaves.forEach((l, v) => { if ((c >>> (2 * v)) & 1) t.push(ref(l)); if ((c >>> (2 * v + 1)) & 1) t.push(ref(l ^ 1)); });
        return t.join('·') || '1';
    }).join(' + ');
}

// ---- alternatives ------------------------------------------------------------

const ST = { new: 'new', 'reuse-mffc': 'keep', reuse: 'reuse' };

function ghostOf(graph, leafLits, steps, flip = 0) {
    const nl = graph.nLeaves;
    const at = (e) => (e >> 1) < nl
        ? { n: leafLits[e >> 1] >> 1, c: (leafLits[e >> 1] ^ e) & 1 }
        : { g: (e >> 1) - nl, c: e & 1 };
    if (graph.isConst) return { gates: [], out: { n: 0, c: (graph.root & 1) ^ flip ^ 1 } };
    const gates = graph.nodes.map(([a, b], i) => {
        const s = steps && steps[i];
        const v = s ? s.verdict.split(' ')[0] : 'new';
        return { in: [at(a), at(b)], st: ST[v] || 'new', of: s && s.lit >= 0 && v !== 'new' ? s.lit >> 1 : null, level: s ? s.level : null };
    });
    const o = at(graph.root);
    return { gates, out: { ...o, c: o.c ^ flip } };
}

const refText = (r, gates) => r.g === undefined ? ref((r.n << 1) | r.c) : (gates[r.g].of ? ref((gates[r.g].of << 1) | r.c) : `gate ${r.g + 1}${r.c ? ' (inverted)' : ''}`);

// gate-by-gate account of what an alternative costs
function costBeats(lens, ghost, { saved, required, abc }) {
    const out = [];
    let paid = 0;
    ghost.gates.forEach((g, i) => {
        const what = `AND of ${refText(g.in[0], ghost.gates)} and ${refText(g.in[1], ghost.gates)}`;
        let title, text, tone;
        if (g.st === 'reuse') {
            title = 'Already there: free';
            text = `${what}. The circuit already has this gate, ${n(g.of)}, so using it costs nothing.`;
            tone = 'good';
        } else if (g.st === 'keep') {
            paid++;
            title = 'Kept: costs 1';
            text = `${what}. That is ${n(g.of)}, one of the gates the swap would have freed. Keeping it uses up one of the savings.`;
            tone = 'zero';
        } else {
            paid++;
            title = 'New gate: costs 1';
            text = `${what}. Nothing in the circuit computes this yet.`;
            tone = 'bad';
        }
        const late = required !== null && required !== undefined && g.level !== null && g.level > required;
        const over = paid > saved;
        const stop = abc && abc.stop === i;
        if (over && (g.st !== 'reuse')) text += ` That is ${paid} paid against ${saved} freed${stop ? ', so ABC stops counting here' : ''}.`;
        else if (late) text += ` It would settle at level ${g.level}, but ${n(lens.root)} must be ready by level ${required}${stop ? ', so ABC gives up on it' : ''}.`;
        out.push({
            label: g.st === 'reuse' ? 'free' : '+1', mark: '', tone, title, text,
            lens: { ...lens, ghost, upTo: i }, panel: [{ t: 'tally', saved, gates: ghost.gates, upTo: i }],
        });
    });
    return out;
}

const gainText = (k) => k > 0 ? `saves ${k}` : k === 0 ? 'breaks even' : `adds ${-k}`;
const gainMark = (k) => k > 0 ? `−${k}` : k === 0 ? '0' : `+${-k}`;
const gainTone = (k) => k > 0 ? 'good' : k === 0 ? 'zero' : 'bad';

// ---- rewrite -------------------------------------------------------------------

function rewriteStory(D, u, info) {
    const root = u(D.node), beats = [];
    const lits = (ls) => ls.map(l => (u(l >> 1) << 1) | (l & 1));
    const cuts = D.cuts || [];
    const four = cuts.map((c, i) => ({ c, i })).filter(x => x.c.leaves.length === 4);
    const small = cuts.length - four.length;
    beats.push({
        label: 'look', tone: '', title: `Can ${n(root)} be built from fewer gates?`,
        text: four.length
            ? `Rewriting looks at ${n(root)} through small windows: any 4 signals that fully decide its value. It finds ${four.length} here and checks each against a library of ready-made circuits.` + (small ? ` (${pl(small, 'smaller window')} with fewer than 4 inputs ${small === 1 ? 'is' : 'are'} skipped.)` : '')
            : `Rewriting needs a window of exactly 4 signals that decide ${n(root)}. There is none here, so there is nothing to try.`,
        term: 'cut', lens: { root, depth: 3 }, panel: [],
    });
    let bestAt = -1;
    const pick = D.pick ? D.pick.cut : D.bestCut;
    four.forEach(({ c, i }, k) => {
        const leaves = c.leaves.map(u);
        const title = `Window ${k + 1} of ${four.length}: ${list(leaves)}`;
        const f4 = parseInt(c.truth, 16);
        const tt = { t: 'tt', root, vars: leaves, bits: TT.toBits(Uint32Array.of(f4), 4) };
        const base = { root, leaves };
        if (!c.subgraphs) {
            const stale = /stale/.test(c.status);
            beats.push({
                label: `window ${k + 1}`, mark: '×', tone: 'bad', title, term: 'cut',
                text: stale
                    ? `One of these signals was removed by an earlier change in this pass, so the window no longer exists.`
                    : `Skipped: ${c.fanout1 === 4 ? 'all 4' : '3 of the 4'} signals feed nothing but this window. ABC drops windows with more than 2 of those; a window reaching further back covers the same ground.`,
                lens: stale ? { root, depth: 2 } : base, panel: stale ? [] : [tt],
            });
            return;
        }
        const freed = c.mffc.map(u);
        const fl = lits(c.faninLits), flip = (c.phase >> 4) & 1;
        const cands = c.subgraphs.map((s, gi) => {
            const steps = s.full ? s.full.steps : s.steps;
            const ghost = ghostOf(s.graph, fl, steps, flip);
            const real = s.full ? c.saved - s.full.added : null;
            const last = s.steps && s.steps[s.steps.length - 1];
            const why = s.added >= 0 ? '' : /is-root/.test(last?.verdict) ? 'contains the gate itself' : /deep/.test(last?.verdict) ? 'too slow' : 'costs too much';
            const lens = { ...base, freed, ghost };
            return {
                gain: real, ok: s.added >= 0, why, level: s.full ? s.full.level : null, lens,
                force: s.full ? { cut: i, graph: gi } : null,
                formula: formula(s.graph, fl, flip),
                gates: costBeats(lens, ghost, { saved: c.saved, required: D.required, abc: s.added < 0 && last ? { stop: last.node - s.graph.nLeaves } : null }),
            };
        });
        const usable = c.best !== null && c.best !== undefined;
        const show = usable ? c.best : cands.reduce((b, x, j) => x.gain !== null && (b < 0 || x.gain > cands[b].gain) ? j : b, -1);
        if (i === pick) bestAt = beats.length;
        const near = show >= 0 ? cands[show] : null;
        beats.push({
            label: `window ${k + 1}`, mark: usable ? gainMark(c.gain) : '×', tone: usable ? gainTone(c.gain) : 'bad', title,
            text: `Replacing ${n(root)} frees ${pl(freed.length, 'gate')}: the ones only it uses. ` + (usable
                ? `The library has ${pl(cands.length, 'circuit')} for this function. The cheapest pays for ${pl(c.saved - c.gain, 'gate')}, so it ${gainText(c.gain)}.`
                : near
                    ? `Of ${pl(cands.length, 'library circuit')}, none fits the budget. The closest ${near.why === 'too slow' ? 'would settle too late' : `pays for ${pl(c.saved - near.gain, 'gate')}`}.`
                    : `Every library circuit for this function contains ${n(root)} itself.`),
            term: `NPN class ${c.npnClass}`, cands, best: Math.max(0, show), lens: { ...base, freed },
            saved: freed.length, required: D.required, panel: [tt],
        });
    });
    beats.push(decision(D, root, info, bestAt >= 0 ? beats[bestAt] : null, {
        none: four.length ? `None of the ${pl(four.length, 'window')} offers a circuit that fits.` : 'No window to try.',
        yes: (b, g) => `${cap(b.label)} has the best offer: ${gainText(g)}.` + (four.length > 1 ? ' Ties go to the first one found.' : ''),
        at: bestAt,
    }));
    return beats;
}

function decision(D, root, info, from, say) {
    const gain = D.record.gain;
    const done = D.record.commit >= 0;
    const cand = from && from.cands ? from.cands[D.pick && D.pick.graph !== undefined ? D.pick.graph : from.best] : null;
    const lens = cand ? cand.lens : from ? from.lens : { root, depth: 2 };
    if (done) {
        return {
            label: 'swap', mark: gainMark(gain), tone: gainTone(gain), applied: true,
            title: gain > 0 ? `Swap: ${pl(gain, 'gate')} fewer` : gain === 0 ? 'Swap for equal cost' : `Swap: ${pl(-gain, 'gate')} more`,
            text: (info.forced ? 'Your pick. ' : say.yes(from || {}, gain) + ' ') + (gain > 0 ? 'The function is the same, the circuit is smaller.' : gain === 0 ? 'No savings, but the new shape can open doors for the next pass.' : 'Uphill now, perhaps a way around a dead end later.'),
            lens, panel: [], from,
        };
    }
    const zero = gain === 0 && from && !/deep|slow|many/.test(D.record.outcome) && from.tone === 'zero';
    return {
        label: 'keep', mark: '', tone: '', title: `${n(root)} stays as it is`,
        text: zero
            ? `The best alternative costs exactly what it frees. ${info.cmd} only takes real savings; ${info.zero} takes these too, to shake up the structure.`
            : say.none,
        lens, panel: [], keep: true, from,
    };
}

// ---- refactor ----------------------------------------------------------------------

function refactorStory(D, u, info) {
    const root = u(D.node), beats = [];
    beats.push({
        label: 'look', tone: '', title: `Could ${n(root)} be written more cleverly?`,
        text: `Refactoring takes one large window, works out what ${n(root)} computes, and writes it again from scratch as a factored formula.`,
        lens: { root, depth: 3 }, panel: [],
    });
    if (!D.leaves) return beats.concat(decision(D, root, info, null, { none: `Skipped: ${D.record.outcome.replace(/^skip: /, '')}.`, yes: () => '' }));
    const leaves = D.leaves.map(u);
    const first = D.cutSteps.length ? null : leaves;
    const grow = D.cutSteps.map((s, i) => {
        const now = s.leaves.map(u), x = u(s.expand), add = s.added.map(u);
        return {
            label: `${now.length}`, tone: '', title: `Reach past ${n(x)}`,
            text: `Swap ${n(x)} for its own two inputs. ` + (add.length === 0 ? 'Both are already inside, so the window gets narrower for free.' : add.length === 1 ? 'One of them is already inside, so the window stays as wide as it was.' : 'Both are new, so the window grows by one.') + ` ${pl(now.length, 'input')} now.`,
            lens: { root, leaves: now, focus: x }, panel: [],
        };
    });
    beats.push({
        label: 'window', mark: `${leaves.length}`, tone: '', title: `A window of ${pl(leaves.length, 'input')}`,
        text: first ? `${n(root)}'s own inputs already are the edge.` : `Starting at ${n(root)}, the edge moves back step by step, always where it adds the fewest new inputs, up to ${info.max || 10}. Paths that split and meet again are what it hopes to swallow whole.`,
        term: 'reconvergence-driven cut', lens: { root, leaves }, panel: [], gates: grow,
    });
    const base = { root, leaves };
    if (!D.truth) return beats.concat(decision(D, root, info, { lens: base }, { none: `The window does not enclose ${n(root)}.`, yes: () => '' }));
    const tw = hexWords(D.truth, D.nVars);
    const tt = { t: 'tt', root, vars: leaves, bits: TT.toBits(tw, D.nVars) };
    if (D.constant !== undefined) {
        const freed = D.mffc.map(u);
        const ghost = { gates: [], out: { n: 0, c: D.constant } };
        beats.push({ label: 'constant', mark: `−${freed.length}`, tone: 'good', title: `${n(root)} is always ${D.constant}`, text: `Whatever the ${pl(leaves.length, 'input')} do, the output never changes. All this logic can go.`, lens: { ...base, freed, ghost }, panel: [tt], saved: freed.length });
        beats.push(decision(D, root, info, beats[beats.length - 1], { none: '', yes: () => `Replace it with a plain ${D.constant}.` }));
        return beats;
    }
    const lits = leaves.map(id => id << 1);
    const iso = truthToGraph(tw, D.nVars);
    const sum = sop(iso.isop.cubes, lits);
    const freed = D.mffc.map(u);
    beats.push({
        label: 'function', tone: '', title: `What ${n(root)} computes`,
        text: `Ignoring how it is built today, ${n(root)} is ${pl(iso.isop.cubes.length, 'product')} added together` + (iso.isop.compl ? ', seen upside down: the inverted output is simpler to describe' : '') + '.',
        term: 'irredundant sum of products', lens: base,
        panel: [tt, { t: 'formula', rows: [{ l: ref((root << 1) | iso.isop.compl), f: sum }] }],
    });
    const factored = formula(D.factored, lits, iso.isop.compl);
    const steps = D.full ? D.full.steps : D.steps;
    const ghost = ghostOf(D.factored, lits, steps);
    const lens = { ...base, freed, ghost };
    beats.push({
        label: 'factor', tone: '', title: 'Pull out what repeats',
        text: D.factoredAnds < iso.isop.nLits - 1
            ? `Factoring shares common inputs, like a·b + a·c = a·(b + c). It takes ${pl(D.factoredAnds, 'gate')} instead of ${iso.isop.nLits - 1}.`
            : `Nothing repeats here. The sum is already as short as it gets: ${pl(D.factoredAnds, 'gate')}.`,
        term: 'algebraic factoring', lens: { ...base, ghost },
        panel: [{ t: 'formula', rows: [{ l: ref((root << 1) | iso.isop.compl), f: sum }, { l: ref((root << 1) | iso.isop.compl), f: factored, hot: true }] }],
    });
    const cost = D.full ? D.full.added : null;
    const gain = cost === null ? null : freed.length - cost;
    const fits = D.added >= 0;
    const last = D.steps && D.steps[D.steps.length - 1];
    beats.push({
        label: 'price', mark: gain === null ? '×' : gainMark(gain), tone: gain === null || !fits ? 'bad' : gainTone(gain),
        title: 'What it would cost',
        text: `Replacing ${n(root)} frees ${pl(freed.length, 'gate')}. ` + (cost === null ? `The new version contains ${n(root)} itself, so it cannot replace it.` : `The factored version pays for ${cost}${/deep/.test(last?.verdict) ? ` and settles at level ${D.full.level}, later than the ${D.required} allowed` : ''}: it ${gainText(gain)}.`),
        term: 'MFFC', lens, saved: freed.length, required: D.required,
        cands: [{ gain, ok: fits, why: fits ? '' : /deep/.test(last?.verdict) ? 'too slow' : 'costs too much', level: D.full ? D.full.level : null, lens, force: D.full ? { accept: true } : null, formula: formula(D.factored, lits), gates: costBeats(lens, ghost, { saved: freed.length, required: D.required, abc: fits || !last ? null : { stop: last.node - D.factored.nLeaves } }) }],
        best: 0, panel: [],
    });
    beats.push(decision(D, root, info, beats[beats.length - 1], { none: `The fresh version is no better than what is there.`, yes: () => 'The fresh version wins.' }));
    return beats;
}

// ---- resub ---------------------------------------------------------------------------

function resubStory(D, u, info) {
    const root = u(D.node), beats = [];
    beats.push({
        label: 'look', tone: '', title: `Does the circuit already know ${n(root)}?`,
        text: `Resubstitution keeps the circuit as it is and asks whether ${n(root)} can be read off signals that exist anyway, with at most ${D.steps ?? 1} new ${(D.steps ?? 1) === 1 ? 'gate' : 'gates'}.`,
        lens: { root, depth: 3 }, panel: [],
    });
    if (!D.leaves) return beats.concat(decision(D, root, info, null, { none: `Skipped: ${D.record.outcome.replace(/^skip: /, '')}.`, yes: () => '' }));
    const leaves = D.leaves.map(u), freed = D.mffc.map(u);
    const base = { root, leaves, freed };
    if (!D.divisors) return beats.concat(decision(D, root, info, { lens: base }, { none: 'The window holds too many signals to compare, so ABC moves on.', yes: () => '' }));
    const divs = D.divisors.map(d => ({ id: u(d.id), sim: d.sim, inv: d.phase, leaf: d.leaf }));
    const helpers = divs.filter(d => !d.leaf).map(d => d.id);
    const byId = new Map(divs.map(d => [d.id, d]));
    const target = { l: ref((root << 1) | D.rootPhase), bits: D.rootSim, k: 'root' };
    const row = (d, extra = {}) => ({ l: ref((d.id << 1) | d.inv), bits: d.sim, id: d.id, k: 'div', ...extra });
    const miss = (b) => { let m = 0; for (let i = 0; i < b.length; i++) if (b[i] !== D.rootSim[i]) m++; return m; };
    beats.push({
        label: 'helpers', mark: `${divs.length}`, tone: '', title: `${pl(divs.length, 'signal')} could help`,
        text: `Everything in this window that survives without ${n(root)}: its ${pl(leaves.length, 'input')}${helpers.length ? ` and ${pl(helpers.length, 'gate')} nearby` : ''}. Replacing ${n(root)} would free ${pl(freed.length, 'gate')}, so that is the budget.`,
        term: 'divisors', lens: { ...base, helpers }, panel: [{ t: 'waves', target, rows: divs.slice(0, 14).map(d => row(d)), more: Math.max(0, divs.length - 14) }],
    });
    const SAY = {
        constant: ['constant?', `Is ${n(root)} stuck at one value?`, 'No, it takes both values.'],
        'equal divisor': ['same signal?', `Is any of them ${n(root)} already?`, 'None matches everywhere. Closest first; the marks are where they differ.'],
        'one new gate': ['one gate?', 'Can one new gate do it?', null],
        'three-input gate': ['three signals?', 'Can two new gates join three signals?', 'No three of them combine to the same pattern.'],
        'two-level gate pair': ['two levels?', 'Can one gate feed another?', 'No combination of the form d + a·b or d·(a + b) matches.'],
    };
    const res = D.result;
    for (const t of D.tried) {
        if (t.outcome === 'found') break;
        const [label, title, no] = SAY[t.stage] || [t.stage, t.stage, 'No.'];
        let rows = [], text = no;
        if (t.stage === 'constant') rows = [];
        else if (t.stage === 'one new gate') {
            const cand = D.unate ? D.unate.positive.length + D.unate.negative.length : 0;
            text = cand === 0
                ? 'No signal can even take part: every one of them is wrong somewhere an OR or AND could not fix.'
                : `${cap(pl(cand, 'signal'))} could be one side of an OR or AND, but no two of them add up to ${n(root)}.`;
            const names = new Set([...(D.unate?.positive || []), ...(D.unate?.negative || [])].map(x => x.replace('¬', '')));
            rows = D.divisors.filter(d => names.has(d.name)).map(d => row(byId.get(u(d.id)), { diff: true }));
        } else rows = divs.slice().sort((a, b) => miss(a.sim) - miss(b.sim)).map(d => row(d, { diff: true }));
        beats.push({ label, mark: '×', tone: 'bad', title, text, lens: { ...base, helpers }, panel: [{ t: 'waves', target, rows: rows.slice(0, 12), more: Math.max(0, rows.length - 12) }] });
    }
    let from = beats[beats.length - 1];
    if (res) {
        const used = res.used.map(u);
        const ghost = ghostOf(res.graph, used.map(x => x << 1), null);
        const gain = res.gain;
        const k = ghost.gates.length;
        const lens = { ...base, helpers: used.filter(x => !leaves.includes(x)), ghost };
        const f = res.graph.isConst ? ((res.graph.root & 1) ? '0' : '1') : formula(res.graph, used.map(x => x << 1));
        from = {
            label: 'found', mark: gainMark(gain), tone: gainTone(gain),
            title: k === 0 ? (used.length ? `${n(used[0])} already is ${n(root)}` : `${n(root)} never changes`) : `${pl(k, 'new gate')} will do`,
            text: k === 0 ? 'The patterns agree for every combination of inputs, so the gate is redundant.' : `Combined, these signals give exactly the pattern of ${n(root)}. Pays ${k}, frees ${freed.length}: ${gainText(gain)}.`,
            lens, saved: freed.length, required: D.required,
            cands: [{ gain, ok: true, why: '', level: null, lens, force: { accept: true }, formula: f, gates: costBeats(lens, ghost, { saved: freed.length, required: D.required }) }], best: 0,
            panel: [{ t: 'waves', target, rows: used.map(x => row(byId.get(x))) }],
        };
        beats.push(from);
    }
    const why = /1 node/.test(D.reason || '') ? `Only ${n(root)} itself would be freed, so even one new gate would save nothing.`
        : /2 nodes/.test(D.reason || '') ? 'Only 2 gates would be freed, so two new ones would save nothing.'
        : /-N 1/.test(D.reason || '') ? 'Two new gates are not allowed at this setting (-N 1).'
        : 'Nothing in the window can stand in for it.';
    beats.push(decision(D, root, info, from, { none: why, yes: () => 'Read it from there instead.' }));
    return beats;
}

// ---- balance ----------------------------------------------------------------------------

function balanceStory(D, u) {
    const root = u(D.node), beats = [];
    const lit = (l) => (u(l >> 1) << 1) | (l & 1);
    const sorted = D.sorted.map(s => ({ lit: lit(s.lit), level: s.level }));
    const leaves = [...new Set(sorted.map(s => s.lit >> 1))];
    const freed = D.interior.map(u).concat(root);
    const base = { root, leaves, freed: [], chain: freed };
    const w = D.inputs.length;
    beats.push({
        label: 'look', mark: `${w}`, tone: '', title: w > 2 ? `${n(root)} tops one ${w}-input AND` : `${n(root)} is a plain 2-input AND`,
        text: w > 2 ? `These ${freed.length} gates only AND things together, so order does not matter: any tree over the same ${w} inputs gives the same result. The question is which tree is fastest.` : 'With two inputs there is only one way to build it.',
        term: 'supergate', lens: base, panel: [{ t: 'queue', items: sorted.map(s => ({ ...s, st: '' })) }],
    });
    if (D.contradiction) {
        beats.push({ label: 'constant', mark: '', tone: 'good', applied: D.record.commit >= 0, title: 'It can never be 1', text: 'One input appears both plain and inverted, and those are never 1 together.', lens: base, panel: [] });
        return beats;
    }
    const ghost = { gates: [], out: null };
    const made = new Map();
    const of = (l) => made.has(l >> 1) ? { g: made.get(l >> 1), c: l & 1 } : { n: l >> 1, c: l & 1 };
    let q = sorted.slice();
    const tokens = [];
    for (const s of D.steps) {
        const a = lit(s.a.lit), b = lit(s.b.lit), r = lit(s.r.lit);
        // gate names of the finished tree are not in the circuit yet: refer to ghosts
        ghost.gates.push({ in: [of(a), of(b)], st: s.hit ? 'reuse' : 'new', of: s.hit ? r >> 1 : null, level: s.r.level, rewired: !s.hit });
        const nm = (l) => made.has(l >> 1) ? `pair ${made.get(l >> 1) + 1}` : ref(l);
        const say = `${cap(nm(a))} (ready at ${s.a.level}) and ${nm(b)} (ready at ${s.b.level})`;
        made.set(r >> 1, ghost.gates.length - 1);
        q = q.filter(x => x.lit !== a && x.lit !== b);
        const it = { lit: r, level: s.r.level, st: 'made', g: ghost.gates.length - 1 };
        q.push(it);
        q.sort((x, y) => y.level - x.level);
        tokens.push({ say, hit: s.hit, level: s.r.level, r, q: q.slice(), upTo: ghost.gates.length - 1 });
    }
    ghost.out = of(lit(D.result));
    if (w > 2) {
        tokens.forEach((t, i) => beats.push({
            label: `pair ${i + 1}`, mark: `@${t.level}`, tone: t.hit ? 'good' : '', title: i === 0 ? 'Pair the two earliest' : t.upTo === ghost.gates.length - 1 ? 'Join the rest' : 'Pair the next two',
            text: `${t.say} are the first to arrive. Joined, they are ready at ${t.level}.` + (t.hit ? ' That gate exists already, so it is shared.' : ''),
            lens: { ...base, ghost, upTo: t.upTo }, panel: [{ t: 'queue', items: t.q }],
        }));
        const d = D.oldLevel - D.newLevel, ch = D.record.commit >= 0;
        beats.push({
            label: ch ? 'swap' : 'keep', mark: d > 0 ? `↓${d}` : '', tone: d > 0 ? 'good' : '', applied: ch, keep: !ch,
            title: !ch ? 'Already the best tree' : d > 0 ? `Ready ${pl(d, 'level')} earlier` : 'Same speed, new shape',
            text: !ch ? 'Building it this way gives exactly what is there.' : d > 0 ? `${n(root)} now settles at level ${D.newLevel} instead of ${D.oldLevel}, with the same number of gates.` : `Still ready at level ${D.newLevel}. Early inputs now sit deeper and late ones closer to the output.`,
            lens: { ...base, ghost }, panel: [],
        });
    } else if (D.record.commit >= 0) {
        beats.push({ label: 'swap', mark: '', tone: '', applied: true, title: 'Now it is a duplicate', text: 'After the changes before it, another gate has the same two inputs. The two are merged.', lens: base, panel: [] });
    }
    return beats;
}

// ---- fraig ----------------------------------------------------------------------------------

const bits32 = (w) => { let s = ''; for (const x of w) for (let i = 0; i < 32; i++) s += (x >>> i) & 1; return s; };

function fraigStory(D, u) {
    const root = u(D.node), beats = [];
    const lit = (l) => (u(l >> 1) << 1) | (l & 1);
    if (D.strashHit !== undefined) {
        const h = lit(D.strashHit);
        beats.push({ label: 'look', tone: '', title: `${n(root)} has a twin`, text: `${ref(h)} reads exactly the same two inputs, so it is the same gate twice. No proof needed.`, lens: { root, depth: 2, twin: h >> 1 }, panel: [] });
        beats.push({ label: 'merge', mark: D.record.gain > 0 ? `−${D.record.gain}` : '', tone: 'good', applied: D.record.commit >= 0, title: 'Merge them', text: `Everything that read ${n(root)} now reads ${ref(h)}.`, lens: { root, depth: 2, twin: h >> 1 }, panel: [] });
        return beats;
    }
    beats.push({
        label: 'look', tone: '', title: `Has anything else behaved like ${n(root)}?`,
        text: `The circuit was run on ${D.patterns} input patterns. If another gate gave the same answers every time (or the opposite every time), the two may be the same function in disguise.`,
        term: 'simulation signature', lens: { root, depth: 4 }, panel: D.signature ? [{ t: 'waves', target: { l: n(root), bits: bits32(D.signature), k: 'root' }, rows: [], note: `first 64 of ${D.patterns} patterns` }] : [],
    });
    D.tries.forEach((t) => {
        const c = u(t.cand), rl = (c << 1) | t.rel;
        const flip = (b) => t.rel ? b.replace(/./g, x => x === '1' ? '0' : '1') : b;
        const waves = t.sig ? { t: 'waves', target: { l: n(root), bits: bits32(t.sig[0]), k: 'root' }, rows: [{ l: ref(rl), bits: flip(bits32(t.sig[1])), id: c, k: 'div' }], note: `first 64 patterns` } : null;
        const eq = /proved/.test(t.result), cex = t.result === 'counterexample';
        beats.push({
            label: c === 0 ? 'constant?' : 'suspect', mark: eq ? '=' : cex ? '≠' : '?', tone: eq ? 'good' : 'bad',
            title: c === 0 ? `Is ${n(root)} always ${t.rel}?` : `Is ${n(root)} the same as ${ref(rl)}?`,
            text: eq ? `They agreed on every pattern, and a SAT solver confirms it: no input makes them differ (${pl(t.conflicts, 'conflict')} searched).`
                : cex ? `They agreed on every pattern so far, but a SAT solver found an input where they differ. That input joins the patterns, so the two are never confused again.`
                : 'They agreed on every pattern, but the SAT solver gave up before settling it. They stay separate, to be safe.',
            term: 'SAT check', lens: { root, depth: 4, twin: c }, panel: [waves, cex ? { t: 'cex', vals: t.cex.map(([id, v]) => [u(id), v]) } : null].filter(Boolean),
        });
    });
    const m = D.merged !== undefined ? lit(D.merged) : null;
    beats.push(m !== null
        ? { label: 'merge', mark: D.record.gain > 0 ? `−${D.record.gain}` : '', tone: 'good', applied: D.record.commit >= 0, title: m >> 1 === 0 ? `Replace it with ${m & 1}` : 'One of them can go', text: m >> 1 === 0 ? `${n(root)} never changes.` : `Everything that read ${n(root)} now reads ${ref(m)}.`, lens: { root, depth: 4, twin: m >> 1 }, panel: [] }
        : { label: 'keep', mark: '', tone: '', keep: true, applied: D.record.commit >= 0, title: `${n(root)} stays`, text: D.tries.length ? 'No suspect held up.' : 'No earlier gate gave the same answers, so it is one of a kind.', lens: { root, depth: 4 }, panel: [] });
    return beats;
}

// ---- strash (building the circuit) -------------------------------------------------------------

function strashStory(D, u) {
    const lits = D.faninLits.map(l => (u(l >> 1) << 1) | (l & 1));
    const leaves = [...new Set(lits.map(l => l >> 1))];
    const lit = (l) => (u(l >> 1) << 1) | (l & 1);
    const reqs = (D.requests || []).filter(r => r.verdict !== 'trivial');
    const res = lit(D.result);
    const beats = [];
    const cover = () => {
        const s = D.cubes.map(c => [...c].map((x, i) => x === '-' ? '' : ref(lits[i] ^ (x === '0' ? 1 : 0))).filter(Boolean).join('·') || '1').join(' + ') || '0';
        return s;
    };
    const rows = [{ l: D.name + (D.outVal ? '' : ' (inverted)'), f: cover() }];
    beats.push({
        label: 'read', tone: '', title: `Next in the file: ${D.name}`,
        text: `Every function becomes 2-input ANDs and inverters, the only parts this circuit is made of.`, term: 'and-inverter graph',
        lens: { leaves, root: null }, panel: [{ t: 'formula', rows }],
    });
    const ghost = { gates: [], out: null };
    const made = new Map();
    const of = (l) => made.has(l >> 1) ? { g: made.get(l >> 1), c: l & 1 } : { n: l >> 1, c: l & 1 };
    reqs.forEach((r) => {
        const hit = r.verdict === 'hash hit';
        const a = lit(r.a), b = lit(r.b), o = lit(r.r);
        const g = { in: [of(a), of(b)], st: hit ? 'reuse' : 'new', of: hit ? o >> 1 : null };
        const text = hit
            ? `Before adding a gate, it looks in a table of all gates made so far. ${n(o >> 1)} already has these inputs, so it is used again.`
            : `Not in the table yet, so ${n(o >> 1)} is created and remembered.`;
        const title = `AND of ${refText(g.in[0], ghost.gates)} and ${refText(g.in[1], ghost.gates)}`;
        ghost.gates.push(g);
        if (!hit) g.as = o >> 1;
        if (!hit) made.set(o >> 1, ghost.gates.length - 1);
        beats.push({ label: hit ? 'reuse' : 'new', mark: hit ? '' : '+1', tone: hit ? 'good' : '', title, text, term: 'structural hashing', lens: { leaves, root: null, ghost, upTo: ghost.gates.length - 1 }, panel: [{ t: 'formula', rows }] });
    });
    ghost.out = of(res);
    beats.push({ label: 'done', tone: 'good', applied: D.record.commit >= 0, title: `${D.name} is in place`, text: reqs.some(r => r.verdict === 'hash hit') ? 'Shared logic was found on the way in, without any optimization.' : `It is ${ref(res)} in the circuit.`, lens: { leaves, root: null, ghost }, panel: [] });
    return beats;
}

const STORIES = { rewrite: rewriteStory, refactor: refactorStory, resub: resubStory, balance: balanceStory, fraig: fraigStory, strash: strashStory };

// `u` maps the engine's ids during the pass to stable ids.
export function buildStory(pass, D, u, info = {}) {
    if (D.record && /^skip/.test(D.record.outcome)) {
        const root = u(D.node);
        return [{ label: 'skip', tone: '', title: `${n(root)} is skipped`, text: 'It feeds more than 1000 other gates; ABC leaves such hubs alone to stay fast.', lens: { root, depth: 1 }, panel: [], keep: true }];
    }
    return STORIES[pass](D, u, { cmd: 'rw', zero: 'rwz', ...info });
}

// ---- whole passes --------------------------------------------------------------------------------

export const PASSES = {
    strash: { key: '', name: 'load', verb: 'Read the circuit', what: 'Every function in the file becomes AND gates and inverters. Gates with the same inputs are made only once.' },
    balance: { key: 'B', name: 'balance', verb: 'Flatten AND chains', what: 'Long chains of ANDs become trees, pairing early signals first. Makes the circuit faster, not smaller.' },
    rewrite: { key: 'W', name: 'rewrite', verb: 'Swap small windows', what: 'Looks at every gate through 4-input windows and swaps in a cheaper ready-made circuit when one exists.' },
    refactor: { key: 'F', name: 'refactor', verb: 'Rewrite bigger formulas', what: 'Takes a window of up to 10 inputs, works out its function and builds it again in factored form.' },
    resub: { key: 'R', name: 'resub', verb: 'Reuse what is there', what: 'Tries to express a gate through signals that already exist nearby, with at most a gate or two on top.' },
    fraig: { key: 'G', name: 'fraig', verb: 'Merge equal logic', what: 'Finds gates that compute the same thing in different ways, proves it with a SAT solver, and merges them.' },
};

// why the nodes that did not change did not: [text, count] largest first
export function outcomes(rec) {
    const count = new Array(rec.visits.outcomes.length).fill(0);
    for (const o of rec.visits.out) count[o]++;
    const SAY = {
        rewritten: 'swapped', refactored: 'swapped', resubstituted: 'swapped', 'replaced by constant': 'turned out constant', 'merged with equivalent': 'merged',
        'structural duplicate': 'became duplicates', 'no candidate': 'no alternative fits', 'zero gain': 'best option only breaks even', 'no gain': 'alternatives cost more',
        'no gain (too many new nodes)': 'alternatives cost more', 'too deep': 'alternative is too slow', 'no resubstitution found': 'nothing can stand in',
        copied: 'plain 2-input gates', 'depth reduced': 'made faster', rebuilt: 'reshaped, same speed', 'already balanced': 'already balanced',
        'kept (unique signature)': 'one of a kind', 'kept (SAT undecided)': 'not settled in time', built: 'built', shared: 'fully shared', wire: 'just a wire',
        'MFFC has 1 node: a new gate cannot save anything': 'would free only itself', 'MFFC has 2 nodes: two new gates cannot save anything': 'would free only 2 gates',
        'too many divisors': 'window too crowded', 'no resubstitution with up to 2 new gates': 'nothing can stand in', 'one-gate resubstitution failed (-N 1)': 'no single gate does it',
        'cone not bounded by cut': 'window too wide', 'skip: fanout > 1000': 'too many users',
    };
    const m = new Map();
    rec.visits.outcomes.forEach((o, i) => { const s = SAY[o] || o; m.set(s, (m.get(s) || 0) + count[i]); });
    return [...m].sort((a, b) => b[1] - a[1]);
}

