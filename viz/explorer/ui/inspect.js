// What the inspector shows for each pass, at pass / node / candidate level.
// A "view" for a node visit lists its candidates (the cuts, stages or SAT
// calls the pass went through) and, for each, what the two graph panes show.

import { decGraphWindow } from './graph.js';

const ABC = 'https://github.com/berkeley-abc/abc/blob/master/';
const NOTES = 'https://github.com/cyberseihis/abc-synthesis-notes/blob/main/abc-synthesis-commands.md';

export const PASS_INFO = {
    strash: {
        title: 'strash — structural hashing',
        what: 'Turns the input network into an And-Inverter Graph. Each logic node\'s SOP becomes 2-input ANDs (multi-cube SOPs on more than two inputs are factored first); every AND request goes through a hash table keyed by its two fanin literals, so identical ANDs are created once and trivial ones (x·x, x·¬x, x·1) fold away.',
        src: [['Abc_NtkStrash', 'src/base/abci/abcStrash.c'], ['Abc_AigAndLookup', 'src/base/abc/abcAig.c']],
        notes: '§1',
    },
    balance: {
        title: 'balance — AND-tree balancing',
        what: 'Rebuilds the AIG cone by cone. For each "supergate" (a maximal tree of single-fanout, non-inverted ANDs) it collects the inputs, sorts them by level, and pairs the two shallowest first, preferring a pair that already exists in the new AIG. Minimises depth without adding logic.',
        src: [['Abc_NodeBalance_rec', 'src/base/abci/abcBalance.c']],
        notes: '§2',
    },
    rewrite: {
        title: 'rewrite — DAG-aware cut rewriting',
        what: 'Visits every AND in order. For each 4-input cut of the node it computes the cut\'s truth table, maps it to one of 222 NPN classes, and tries every precomputed subgraph for that class. A subgraph\'s cost counts only ANDs that do not already exist; the gain is the size of the node\'s MFFC (what would be freed) minus that cost. The best positive gain is committed (zero too, for rwz).',
        src: [['Rwr_NodeRewrite', 'src/opt/rwr/rwrEva.c'], ['Dec_GraphToNetworkCount', 'src/bool/dec/decAbc.c'], ['Abc_NodeMffcLabelAig', 'src/base/abc/abcRefs.c']],
        notes: '§3',
    },
    refactor: {
        title: 'refactor — collapse and re-factor a large cone',
        what: 'For each AND, grows a reconvergence-driven cut of up to 10 leaves, computes the cone\'s function over the cut, derives an irredundant SOP (of the function or its complement, whichever is smaller), factors it algebraically, and replaces the node\'s MFFC when the factored form needs fewer new ANDs.',
        src: [['Abc_NodeRefactor', 'src/base/abci/abcRefactor.c'], ['Abc_NodeFindCut', 'src/base/abci/abcReconv.c'], ['Kit_TruthIsop / Kit_SopFactor', 'src/bool/kit/kitFactor.c']],
        notes: '§4',
    },
    resub: {
        title: 'resub — Boolean resubstitution',
        what: 'For each AND, takes a reconvergence-driven cut, collects divisors (existing nodes in the window that are not in the node\'s MFFC), simulates them exhaustively over the cut, and tries to express the node with a constant, one existing divisor, or one / two new gates over divisors. Each removes the MFFC minus the gates added.',
        src: [['Abc_ManResubEval', 'src/base/abci/abcResub.c']],
        notes: '§5',
    },
    fraig: {
        title: 'fraig — functional reduction',
        what: 'Rebuilds the AIG node by node. Each new node is simulated on random patterns; if its signature equals an existing node\'s (up to complement), a SAT call decides whether they are really equivalent. Proven pairs are merged; a counterexample becomes a new pattern that separates them. (Same scheme as ABC\'s FRAIG package, independent implementation.)',
        src: [['Fraig_NodeAndCanon', 'src/sat/fraig/fraigCanon.c']],
        notes: '§8',
    },
};

const COUNTER_NAMES = {
    nodesBefore: 'ANDs at start', nodesAfter: 'ANDs at end', cutsGood: 'cuts evaluated', cutsBad: 'stale cuts skipped',
    subgraphsTried: 'library subgraphs tried', nodesRewritten: 'nodes rewritten', hashHits: 'hash-table hits',
    trivialFolds: 'trivial folds', andsCreated: 'ANDs created', danglingRemoved: 'dangling ANDs removed',
    satCalls: 'SAT calls', satCounterexamples: 'counterexamples', satUndecided: 'undecided (conflict limit)', patterns: 'simulation patterns',
};

export const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const lit = (l, name) => (l & 1 ? '¬' : '') + (name ? name(l >> 1) : `n${l >> 1}`);
const pill = (txt, cls = '') => `<span class="pill ${cls}">${esc(txt)}</span>`;
const kv = (obj) => '<dl class="kv">' + Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('') + '</dl>';

export function srcLinks(info) {
    return `<p class="src">ABC: ${info.src.map(([fn, path]) => `<a href="${ABC}${path}" target="_blank" rel="noopener"><code>${esc(fn)}</code></a>`).join(', ')} · <a href="${NOTES}" target="_blank" rel="noopener">notes ${info.notes}</a></p>`;
}

// ---- pass level --------------------------------------------------------

export function passHTML(p) {
    const info = PASS_INFO[p.pass];
    const before = p.before, after = p.after;
    let h = `<h2>${esc(p.implicit ? 'strash (implicit)' : p.cmd)}</h2>`;
    h += `<p class="lede">${esc(info.what)}</p>${srcLinks(info)}`;
    if (before) {
        const dA = after.ands - before.ands, dL = after.levels - before.levels;
        h += `<div class="verdict ${dA < 0 || dL < 0 ? 'good' : ''}">${before.ands} → <b>${after.ands}</b> ANDs (${dA <= 0 ? '' : '+'}${dA}), ${before.levels} → <b>${after.levels}</b> levels (${dL <= 0 ? '' : '+'}${dL}) in ${p.ms.toFixed(0)} ms</div>`;
    } else {
        h += `<div class="verdict">${after.ands} ANDs, ${after.levels} levels, ${after.pis} inputs, ${after.pos} outputs${after.latches ? `, ${after.latches} latches (cut as extra inputs/outputs)` : ''}</div>`;
    }
    const v = p.visits;
    const n = v.node.length;
    // outcome histogram
    const counts = new Map();
    for (let i = 0; i < n; i++) {
        const o = v.outcomes[v.out[i]];
        counts.set(o, (counts.get(o) || 0) + 1);
    }
    const rows = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    const max = Math.max(1, ...rows.map(r => r[1]));
    h += `<h3>What happened at the ${n} visited ${p.pass === 'strash' ? 'network nodes' : p.pass === 'balance' ? 'supergates' : 'nodes'}</h3><div class="bars">`;
    for (const [o, c] of rows) {
        const good = /rewritten|refactored|resubstituted|merged|depth reduced|replaced|built/.test(o);
        h += `<span>${esc(o)}</span><div class="bar ${good ? 'good' : ''}" style="width:${Math.max(2, 100 * c / max)}%"></div><span class="mono">${c}</span>`;
    }
    h += '</div>';
    const ctr = Object.entries(p.counters).filter(([k]) => COUNTER_NAMES[k]);
    if (ctr.length) h += '<h3>Counters</h3>' + kv(Object.fromEntries(ctr.map(([k, val]) => [COUNTER_NAMES[k], String(val)])));
    // commits
    if (p.commits.length && p.pass !== 'strash') {
        const shown = p.commits.slice(0, 300);
        h += `<h3>${p.commits.length} change${p.commits.length === 1 ? '' : 's'} committed <span class="hint">(click to inspect)</span></h3>`;
        h += '<table class="t"><thead><tr><th>#</th><th>node</th><th>gain</th><th>what</th><th>+/−</th></tr></thead><tbody>';
        shown.forEach((c, k) => {
            h += `<tr class="click" data-visit="${c.visit}"><td>${k + 1}</td><td>n${c.node}</td><td>${c.gain}</td><td>${esc(c.kind || '')}</td><td>+${c.nCreated ?? c.created.length} −${c.nDeleted ?? c.deleted.length}</td></tr>`;
        });
        h += '</tbody></table>';
        if (p.commits.length > shown.length) h += `<p class="hint">… and ${p.commits.length - shown.length} more (use the timeline or ▶).</p>`;
    }
    h += `<h3>Download</h3><p><button data-export="aag">AIG after this pass (.aag)</button> <button data-export="aig">binary .aig</button></p>`;
    return h;
}

// ---- node / candidate level -------------------------------------------

const hiAdd = (m, ids, cls) => { for (const id of ids || []) { const cur = m.get(id); m.set(id, cur ? [].concat(cur, cls) : cls); } };

function bitsGrid(bits, nVars) {
    if (nVars > 6 || !bits) return '';
    const cols = nVars <= 2 ? (1 << nVars) : nVars <= 4 ? 4 : 8;
    return `<div class="tt-grid" style="grid-template-columns:repeat(${cols}, 1.5em)">` + [...bits].map(b => `<span class="${b === '1' ? 'one' : ''}">${b}</span>`).join('') + '</div>';
}

function hexToBits(hex, nVars) {
    const n = 1 << nVars;
    let bits = '';
    for (let m = 0; m < n; m++) {
        const d = hex.length - 1 - (m >> 2);
        const v = d >= 0 ? parseInt(hex[d], 16) : 0;
        bits += (v >> (m & 3)) & 1;
    }
    return bits;
}

function stepsTable(steps, desc) {
    if (!steps || !steps.length) return '';
    const leafCount = desc ? desc.nLeaves : 0;
    let h = '<table class="t"><thead><tr><th>new AND</th><th>exists?</th><th>level</th></tr></thead><tbody>';
    for (const s of steps) {
        const verdict = {
            'new': pill('new', 'warn'), 'reuse': pill('already exists', 'good'), 'reuse-mffc': pill('exists, but in MFFC → counts', 'warn'),
            'over-budget': pill('over budget → stop', 'bad'), 'is-root': pill('rebuilds the root itself → reject', 'bad'),
        }[s.verdict.split(' / ')[0]] || pill(s.verdict);
        const deep = /too-deep/.test(s.verdict) ? ' ' + pill('too deep → reject', 'bad') : '';
        h += `<tr><td>g${s.node - leafCount + 1}${s.lit >= 0 ? ` = ${lit(s.lit)}` : ''}</td><td>${verdict}${deep}</td><td>${s.level ?? ''}</td></tr>`;
    }
    return h + '</tbody></table>';
}

function stepHighlights(steps) {
    const m = new Map();
    for (const s of steps || []) {
        const v = s.verdict.split(' / ')[0];
        m.set(s.node, v === 'new' ? 'new' : v === 'reuse' ? 'reuse' : v === 'reuse-mffc' ? 'mffc' : 'bad');
        if (/too-deep/.test(s.verdict)) m.set(s.node, 'bad');
    }
    return m;
}

function decision(D) {
    const r = D.record;
    const ok = r.commit >= 0;
    return `<div class="verdict ${ok ? 'good' : 'bad'}">${ok ? 'Committed' : 'No change'}: ${esc(r.outcome)}${r.gain ? `, gain ${r.gain}` : ''}</div>`;
}

function afterPane(D, extraHi) {
    if (!D.after) return null;
    const m = new Map();
    if (D.change) {
        hiAdd(m, D.change.created, 'new');
        m.set(D.change.newLit >> 1, D.change.created.includes(D.change.newLit >> 1) ? ['new', 'root'] : 'root');
    }
    if (extraHi) for (const [k, v] of extraHi) m.set(k, v);
    return { title: 'After', note: D.change ? `+${D.change.created.length} new, −${D.change.deleted.length} freed` : '', win: D.after, hi: m };
}

export function buildView(pass, D) {
    const fn = VIEWS[D.kind];
    if (!fn) return { title: '', html: '<p>No detail for this pass.</p>', candidates: [], panes: () => ({}) };
    return fn(pass, D);
}

// Name of a node id in a window: input name if it is an input, else nID.
function namer(...wins) {
    const names = new Map();
    for (const w of wins) if (w) for (const n of w.nodes) if (n.t === 'pi' && n.name) names.set(n.id, n.name);
    const nm = (id) => names.get(id) || `n${id}`;
    nm.lit = (l) => (l === 0 ? '0' : l === 1 ? '1' : (l & 1 ? '¬' : '') + nm(l >> 1));
    return nm;
}

const VIEWS = {
    rewrite(pass, D) {
        const cuts4 = D.cuts.map((c, i) => ({ c, i })).filter(x => x.c.leaves.length === 4);
        const best = D.bestCut;
        const name = namer(D.before, D.after);
        const candidates = cuts4.map(({ c, i }) => ({
            label: `cut {${c.leaves.map(name).join(', ')}}`,
            sub: c.status === 'evaluated' ? `class ${c.npnClass}, best gain ${c.gain}` : c.status,
            cls: i === best ? 'best' : (c.status === 'evaluated' ? '' : 'muted'),
            cutIndex: i,
        }));
        const overview = () => {
            let h = decision(D);
            h += kv({ node: `n${D.node}`, level: D.level, 'required level': D.required ?? '∞', 'cuts (all sizes)': D.cuts.length, '4-input cuts': cuts4.length });
            h += '<h3>Cuts at this node <span class="hint">(click one)</span></h3><table class="t"><thead><tr><th>leaves</th><th>TT</th><th>class</th><th>outcome</th></tr></thead><tbody>';
            D.cuts.forEach((c, i) => {
                const k = candidates.findIndex(x => x.cutIndex === i);
                h += `<tr class="${k >= 0 ? 'click' : 'muted'} ${i === best ? 'best' : ''}" ${k >= 0 ? `data-cand="${k}"` : ''}><td>{${c.leaves.map(name).join(', ')}}</td><td>${c.truth}</td><td>${c.npnClass ?? ''}</td><td>${c.status === 'evaluated' ? `gain ${c.gain}` : esc(c.status)}</td></tr>`;
            });
            h += '</tbody></table>';
            if (best !== null && best !== undefined) h += `<p class="hint">Best: cut ${candidates.findIndex(x => x.cutIndex === best) + 1}. Ties keep the first cut found, as in ABC.</p>`;
            return h;
        };
        const candHTML = (k, sub) => {
            const c = D.cuts[candidates[k].cutIndex];
            let h = `<h3>Cut {${c.leaves.map(name).join(', ')}}</h3>`;
            h += `<p>Truth table of n${D.node} over the leaves (leaf <i>i</i> = variable <i>i</i>, minterm 0 first):</p>${bitsGrid(hexToBits(c.truth, 4), 4)}<div class="mono">0x${c.truth}</div>`;
            if (c.npnClass === undefined) return h + `<div class="verdict bad">${esc(c.status)}</div>`;
            h += '<h3>NPN match</h3>';
            h += kv({ 'class': c.npnClass, 'canonical TT': '0x' + c.canon, 'input permutation': `[${c.perm.join(', ')}]`, 'input phases': (c.phase & 15).toString(2).padStart(4, '0').split('').reverse().join(''), 'output complemented': (c.phase & 16) ? 'yes' : 'no', 'library leaves': c.fanins.join(', ') });
            h += `<p class="hint">The library subgraphs are built on canonical leaves; ABC re-maps the cut's leaves (permute, complement) so they can be used directly.</p>`;
            if (c.fanout1 > 2 || !c.subgraphs) return h + `<div class="verdict bad">Rejected: ${esc(c.status)} (more than two leaves would be dangling inside the cone, so little structure can be shared).</div>`;
            h += `<h3>MFFC: ${c.saved} node${c.saved === 1 ? '' : 's'} would be freed</h3><p class="mono">${c.mffc.map(name).join(', ')}</p>`;
            h += `<h3>Library subgraphs for class ${c.npnClass} <span class="hint">(click one)</span></h3><table class="t"><thead><tr><th>#</th><th>ANDs</th><th>new</th><th>gain</th></tr></thead><tbody>`;
            c.subgraphs.forEach((s, gi) => {
                h += `<tr class="click ${gi === sub ? 'sel' : ''} ${gi === c.best ? 'best' : ''}" data-sub="${gi}"><td>${gi}</td><td>${s.nAnds}</td><td>${s.added < 0 ? '—' : s.added}</td><td>${s.gain === null ? pill('rejected', 'bad') : s.gain}</td></tr>`;
            });
            h += '</tbody></table>';
            const s = c.subgraphs[sub];
            if (s) {
                const ex = decExpr(s.graph);
                h += `<div class="formula">n${D.node} = ${esc((c.phase & 16) ? `¬(${ex})` : ex)}</div>`;
                h += `<h3>Subgraph ${sub}: cost check</h3><p class="hint">Dec_GraphToNetworkCount walks the subgraph bottom-up and asks the hash table whether each AND already exists. ANDs inside the MFFC will be freed, so reusing them still costs.</p>`;
                h += stepsTable(s.steps, s.graph);
                h += s.added < 0 ? '<div class="verdict bad">Not usable here.</div>' : `<div class="verdict ${s.gain > 0 ? 'good' : ''}">${c.saved} freed − ${s.added} new = gain ${s.gain}</div>`;
            }
            return h;
        };
        const defaultSub = (k) => {
            const c = D.cuts[candidates[k].cutIndex];
            if (!c.subgraphs) return 0;
            return c.best ?? Math.max(0, c.subgraphs.findIndex(s => s.added >= 0));
        };
        const panes = (k, sub) => {
            if (k < 0) {
                const m = new Map();
                if (best !== null && best !== undefined) {
                    const c = D.cuts[best];
                    hiAdd(m, c.mffc, 'mffc');
                    hiAdd(m, c.leaves, 'leaf');
                }
                m.set(D.node, 'root');
                return { a: { title: 'Before', note: best != null ? 'best cut highlighted' : '', win: D.before, hi: m }, b: afterPane(D) };
            }
            const c = D.cuts[candidates[k].cutIndex];
            const m = new Map();
            hiAdd(m, c.mffc, 'mffc');
            hiAdd(m, c.leaves, 'leaf');
            m.set(D.node, c.mffc ? ['root', 'mffc'] : 'root');
            const s = c.subgraphs ? c.subgraphs[sub] : null;
            const b = s ? { title: `Subgraph ${sub}`, note: (s.added < 0 ? 'rejected' : `${s.added} new ANDs`) + ((c.phase & 16) ? ' · output complemented' : ''), win: decGraphWindow(s.graph), hi: stepHighlights(s.steps), label: (n) => n.t === 'and' ? `g${n.id - s.graph.nLeaves + 1}` : null } : null;
            return { a: { title: 'Before', note: `cut ${k + 1} of ${candidates.length}`, win: D.before, hi: m }, b };
        };
        return { title: `rewrite at n${D.node}`, overview, candidates, candHTML, panes, defaultSub, legend: ['root', 'leaf', 'mffc', 'new', 'reuse', 'bad'] };
    },

    refactor(pass, D) {
        const name = namer(D.before, D.after);
        const nV = D.nVars;
        const stages = [
            { label: 'Grow a reconvergence-driven cut', sub: `${D.leaves.length} leaves after ${D.cutSteps.length} expansions` },
            { label: 'Simulate the cone over the cut', sub: D.truth ? `${(D.cone || []).length} ANDs, ${nV}-input function` : 'not bounded' },
        ];
        if (D.isop) {
            stages.push({ label: 'Irredundant SOP', sub: `${D.isop.nCubes} cubes${D.isop.compl ? ' (of the complement)' : ''}` });
            stages.push({ label: 'Algebraic factoring', sub: `${D.factoredAnds} ANDs` });
            stages.push({ label: 'Count what it would cost', sub: D.added === -1 ? 'rejected' : `${D.saved} freed − ${D.added} new` });
        } else if (D.constant !== undefined) {
            stages.push({ label: 'Constant function', sub: `MFFC of ${D.saved} freed` });
        }
        const overview = () => decision(D) + kv({ node: name(D.node), level: D.level, 'required level': D.required ?? '∞', leaves: D.leafNames.join(', '), 'MFFC size': D.saved ?? '', 'factored form ANDs': D.factoredAnds ?? '' }) + stepList(stages);
        const candHTML = (k, sub) => {
            if (k === 0) {
                let h = '<p>Starting from the node\'s two fanins, repeatedly replace the leaf whose expansion adds the fewest new leaves (ties: the deepest), until no leaf can be expanded without exceeding the limit. Leaves with more than 2 fanouts are not expanded unless that is free.</p>';
                h += '<table class="t"><thead><tr><th>#</th><th>expand</th><th>adds</th><th>leaves</th></tr></thead><tbody>';
                D.cutSteps.forEach((s, i) => { h += `<tr class="click ${i === sub ? 'sel' : ''}" data-sub="${i}"><td>${i + 1}</td><td>${name(s.expand)}</td><td>${s.cost}</td><td>${s.leaves.length}</td></tr>`; });
                return h + '</tbody></table>';
            }
            if (k === 1) {
                let h = `<p>Exhaustive simulation of the cone gives the node's function of the ${nV} leaves (${D.leafNames.join(', ')}).</p>`;
                if (!D.truth) return h + '<div class="verdict bad">The cone reaches a primary input outside the cut.</div>';
                h += nV <= 6 ? bitsGrid(hexToBits(D.truth, nV), nV) : '';
                return h + `<div class="formula">0x${D.truth}</div>`;
            }
            if (D.constant !== undefined) return `<div class="verdict good">The cone computes constant ${D.constant}: the whole MFFC (${D.saved} nodes) is replaced by a constant.</div>`;
            if (k === 2) {
                let h = `<p>ISOP of ${D.isop.compl ? 'the <b>complement</b> (it had fewer cubes)' : 'the function'}: ${D.isop.nCubes} cubes, ${D.isop.nLits} literals${D.isop.other ? ` (the other phase: ${D.isop.other.nCubes} cubes, ${D.isop.other.nLits} literals)` : ''}.</p>`;
                return h + `<div class="formula">${esc(D.isop.cover)}</div>`;
            }
            if (k === 3) return `<p>Kit_SopFactor divides the cover by a quick divisor (a level-0 kernel) and recurses, producing a factored form with ${D.factoredAnds} ANDs${D.isop.compl ? ', complemented at the output' : ''}:</p><div class="formula">n${D.node} = ${esc(decExpr(D.factored))}</div>`;
            let h = `<p>MFFC with the cut leaves as boundary: <span class="mono">${(D.mffc || []).map(name).join(', ')}</span> (${D.saved}).</p>`;
            h += stepsTable(D.steps, D.factored);
            h += D.added === -1 ? '<div class="verdict bad">Rejected (too many new nodes, or too deep).</div>' : `<div class="verdict ${D.saved - D.added > 0 ? 'good' : ''}">${D.saved} freed − ${D.added} new = gain ${D.saved - D.added}</div>`;
            return h;
        };
        const panes = (k, sub) => {
            const m = new Map();
            if (k === 0 && D.cutSteps.length) {
                const s = D.cutSteps[Math.min(sub, D.cutSteps.length - 1)];
                hiAdd(m, s.leaves, 'leaf');
                m.set(s.expand, 'focus');
            } else if (k === 1 || k === 2) {
                hiAdd(m, D.cone, 'cone');
                hiAdd(m, D.leaves, 'leaf');
            } else {
                hiAdd(m, D.mffc, 'mffc');
                hiAdd(m, D.leaves, 'leaf');
            }
            m.set(D.node, k >= 3 || k < 0 ? ['root', 'mffc'] : 'root');
            const a = { title: 'Before', note: k < 0 ? '' : stages[k].label, win: D.before, hi: m };
            if (k < 0) return { a, b: afterPane(D) || (D.factored ? { title: 'Factored form', win: decGraphWindow(D.factored), hi: stepHighlights(D.steps) } : null) };
            if (k >= 3 && D.factored) return { a, b: { title: 'Factored form', note: `${D.factoredAnds} ANDs`, win: decGraphWindow(D.factored), hi: stepHighlights(k === 4 ? D.steps : null) } };
            return { a, b: null };
        };
        return { title: `refactor at n${D.node}`, overview, candidates: stages, candHTML, panes, defaultSub: (k) => k === 0 ? Math.max(0, D.cutSteps.length - 1) : 0, legend: ['root', 'leaf', 'cone', 'mffc', 'new', 'reuse', 'bad'] };
    },

    resub(pass, D) {
        const name = namer(D.before, D.after);
        const stages = [{ label: 'Cut and MFFC', sub: `${D.leaves.length} leaves, MFFC ${D.mffc.length}` }];
        if (D.divisors) stages.push({ label: 'Collect and simulate divisors', sub: `${D.nDivs} divisors` });
        for (const t of D.tried || []) stages.push({ label: `Try: ${t.stage}`, sub: t.outcome === 'found' ? 'found' : 'none', cls: t.outcome === 'found' ? 'best' : 'muted', t });
        const overview = () => {
            let h = decision(D);
            h += kv({ node: name(D.node), level: D.level, 'required level': D.required ?? '∞', 'cut leaves': D.leaves.map(name).join(', '), 'MFFC': `${D.mffc.length}: ${D.mffc.map(name).join(', ')}`, 'steps (-N)': D.steps });
            if (D.reason) h += `<p class="hint">${esc(D.reason)}</p>`;
            return h + stepList(stages);
        };
        const candHTML = (k) => {
            const s = stages[k];
            if (k === 0) return `<p>A reconvergence-driven cut bounds the window. The MFFC (${D.mffc.length} nodes) is what a resubstitution can free: with <i>g</i> new gates the gain is MFFC − <i>g</i>.</p>`;
            if (s.label.startsWith('Collect')) {
                let h = `<p>Divisors are the cut leaves, the window nodes outside the MFFC, and other fanouts of divisors whose fanins are both divisors. All are simulated over the ${D.leaves.length} leaves (bit <i>m</i> = value on minterm <i>m</i>; vectors are stored phase-normalised so bit 0 is 0).</p>`;
                h += `<p>Root n${D.node}: <span class="bits">${fmtBits(D.rootSim)}</span>${D.rootPhase ? ' (complemented)' : ''}</p>`;
                if (D.unate) h += kv({ 'positive unate': D.unate.positive.join(' ') || '—', 'negative unate': D.unate.negative.join(' ') || '—', binate: String(D.unate.binate) });
                h += '<table class="t"><thead><tr><th>divisor</th><th>lvl</th><th>simulation</th></tr></thead><tbody>';
                for (const d of D.divisors.slice(0, 80)) h += `<tr><td>${esc(d.name)}${d.leaf ? ' ' + pill('leaf') : ''}</td><td>${d.level}</td><td class="bits">${fmtBits(d.sim)}</td></tr>`;
                h += '</tbody></table>';
                if (D.divisors.length > 80) h += `<p class="hint">… ${D.divisors.length - 80} more</p>`;
                return h;
            }
            const t = s.t;
            if (t.outcome !== 'found') return `<p>${esc(t.stage)}: nothing works${t.candidates !== undefined ? ` (${t.candidates} unate divisors checked)` : ''}${t.pairs !== undefined ? ` (${t.pairs} divisor pairs checked)` : ''}.</p>`;
            let h = `<div class="verdict good">${esc(t.stage)} matches the root on every minterm.</div>`;
            if (D.result) h += kv({ 'replacement': esc(D.result.kind), 'uses': D.result.used.map(name).join(', '), gain: D.result.gain });
            return h;
        };
        const panes = (k) => {
            const m = new Map();
            if (k < 0 || k === 0) { hiAdd(m, D.mffc, 'mffc'); hiAdd(m, D.leaves, 'leaf'); }
            else if (stages[k].label.startsWith('Collect')) { hiAdd(m, (D.divisors || []).map(d => d.id), 'divisor'); hiAdd(m, D.mffc, 'mffc'); hiAdd(m, D.leaves, 'leaf'); }
            else if (stages[k].t && stages[k].t.divs) { hiAdd(m, D.mffc, 'mffc'); hiAdd(m, stages[k].t.divs, 'divisor'); }
            else { hiAdd(m, D.mffc, 'mffc'); }
            m.set(D.node, ['root', 'mffc']);
            const a = { title: 'Before', note: k < 0 ? '' : stages[k].label, win: D.before, hi: m };
            if (k < 0) return { a, b: afterPane(D) };
            if (D.result && stages[k].t && stages[k].t.outcome === 'found' && D.result.graph && !D.result.graph.isConst) {
                return { a, b: { title: 'Replacement', note: D.result.kind, win: decGraphWindow(D.result.graph), hi: new Map() } };
            }
            return { a, b: null };
        };
        return { title: `resub at n${D.node}`, overview, candidates: stages, candHTML, panes, defaultSub: () => 0, legend: ['root', 'leaf', 'mffc', 'divisor', 'new'] };
    },

    balance(pass, D) {
        const name = namer(D.before);
        const nn = namer(D.after);
        const lit = nn.lit;
        const oldLit = name.lit;
        const stages = [{ label: 'Collect the supergate', sub: `${D.inputs ? D.inputs.length : 0} inputs` }];
        if (D.steps) {
            stages.push({ label: 'Sort inputs by level', sub: 'deepest first' });
            D.steps.forEach((s, i) => stages.push({ label: `Pair ${lit(s.a)} · ${lit(s.b)}`, sub: `→ ${lit(s.r)} at level ${s.level}${s.hit ? ' (already existed)' : ''}`, s, i }));
        }
        const overview = () => {
            if (D.contradiction) return `<div class="verdict good">The supergate contains a signal in both polarities, so it is constant 0.</div>`;
            let h = decision(D);
            h += kv({ 'old node': name(D.node), 'old level': D.oldLevel, 'new level': D.newLevel, 'inputs': D.inputs.length, 'repeated input': D.duplicate ? 'yes (deduplicated)' : 'no' });
            return h + stepList(stages);
        };
        const candHTML = (k) => {
            if (k === 0) return `<p>Walk down from n${D.node} through ANDs that are non-inverted and have a single fanout; everything else is an input of the supergate. Inputs (old AIG): <span class="mono">${D.inputs.map(l => oldLit(l)).join(', ')}</span></p><p class="hint">The left pane is the AIG before the pass, the right one the AIG being built (new node numbers).</p>`;
            if (k === 1) {
                let h = '<p>Inputs already rebuilt in the new AIG, sorted by decreasing level (ties: higher id first). The two shallowest are at the end and get paired first.</p><table class="t"><thead><tr><th>input</th><th>level</th></tr></thead><tbody>';
                for (const l of D.sorted) h += `<tr><td>${lit(l)}</td><td>${levelOf(D, l)}</td></tr>`;
                return h + '</tbody></table>';
            }
            const s = stages[k].s;
            return `<p>Pop the two shallowest inputs and AND them${s.hit ? '; the pair already existed in the new AIG, so nothing is created' : ''}. Before popping, ABC looks among inputs of the same level for a partner that already has an AND with the last one (sharing).</p>` + kv({ pair: `${lit(s.a)} · ${lit(s.b)}`, result: lit(s.r), level: s.level });
        };
        const panes = (k) => {
            const m = new Map();
            if (D.inputs) hiAdd(m, D.inputs.map(l => l >> 1), 'leaf');
            m.set(D.node, 'root');
            const a = D.before ? { title: 'Before (old AIG)', note: '', win: D.before, hi: m } : null;
            const mb = new Map();
            hiAdd(mb, D.created, 'new');
            if (D.inputsNew) hiAdd(mb, D.inputsNew.map(l => l >> 1), 'leaf');
            if (k >= 2) {
                const s = stages[k].s;
                mb.set(s.r >> 1, ['focus', s.hit ? 'reuse' : 'new']);
            }
            if (D.result !== undefined) mb.set(D.result >> 1, D.created && D.created.includes(D.result >> 1) ? ['root', 'new'] : 'root');
            const b = D.after ? { title: 'New AIG', note: `level ${D.oldLevel} → ${D.newLevel}`, win: D.after, hi: mb, focus: k >= 2 ? [stages[k].s.a >> 1, stages[k].s.b >> 1, stages[k].s.r >> 1] : null } : null;
            return { a, b };
        };
        return { title: `balance at n${D.node}`, overview, candidates: stages, candHTML, panes, defaultSub: () => 0, legend: ['root', 'leaf', 'new', 'reuse'] };
    },

    strash(pass, D) {
        const lit = namer(D.after).lit;
        const req = D.requests || [];
        const stages = [{ label: 'Read the node', sub: D.method }];
        req.forEach((r, i) => stages.push({ label: `AND(${lit(r.a)}, ${lit(r.b)})`, sub: r.verdict === 'new' ? `new node n${r.r >> 1}` : `${r.verdict} → ${lit(r.r)}`, r, i, cls: r.verdict === 'new' ? '' : 'best' }));
        const overview = () => {
            let h = kv({ signal: esc(D.name), fanins: D.fanins.map(esc).join(', ') || '—', method: D.method, result: lit(D.result) });
            h += `<div class="formula">${esc(D.name)} = ${esc(D.sop)}</div>`;
            return h + stepList(stages);
        };
        const candHTML = (k) => {
            if (k === 0) return `<p>${D.method === 'factored' ? 'The SOP has more than one cube and more than two inputs, so it is factored (Dec_GraphFactorSop) before strashing.' : D.method === 'cube by cube' ? 'Built as an OR of cube ANDs (Abc_ConvertSopToAigInternal).' : 'A plain 2-input AND (or a wire).'}</p>`;
            const r = stages[k].r;
            return `<p>Abc_AigAnd(${lit(r.a)}, ${lit(r.b)}): ${r.verdict === 'new' ? 'not in the hash table, so a new AND node is created' : r.verdict === 'trivial' ? 'a trivial case (x·x, x·¬x or a constant input) that folds without a node' : 'found in the hash table, so the existing node is reused'}.</p>`;
        };
        const panes = (k) => {
            const m = new Map();
            for (const r of req) if (r.verdict === 'new') m.set(r.r >> 1, 'new');
            if (k >= 1) {
                const r = stages[k].r;
                hiAdd(m, [r.a >> 1, r.b >> 1], 'leaf');
                m.set(r.r >> 1, ['focus', r.verdict === 'new' ? 'new' : 'reuse']);
            }
            if (D.result > 1) m.set(D.result >> 1, [].concat(m.get(D.result >> 1) || [], 'root'));
            return { a: D.after ? { title: 'AIG so far', note: `around ${lit(D.result)}`, win: D.after, hi: m } : null, b: null };
        };
        return { title: `strash ${D.name}`, overview, candidates: stages, candHTML, panes, defaultSub: () => 0, single: true, legend: ['root', 'leaf', 'new', 'reuse'] };
    },

    fraig(pass, D) {
        const lit = namer(D.after).lit;
        const stages = [{ label: 'Rebuild the AND from mapped fanins', sub: D.strashHit !== undefined ? 'structural duplicate' : 'new signature' }];
        for (const t of D.tries || []) stages.push({ label: `SAT: equal to ${lit((t.cand << 1) | t.rel)}?`, sub: `${t.result}, ${t.conflicts} conflicts`, t, cls: t.result === 'proved equal' ? 'best' : '' });
        const overview = () => decision(D) + kv({ 'old node': `n${D.node}`, 'new fanins': D.fanins.map(l => lit(l)).join(' · ') }) + stepList(stages);
        const candHTML = (k) => {
            if (k === 0) return D.strashHit !== undefined ? `<p>The AND of the mapped fanins already exists (${lit(D.strashHit)}): structural hashing merges it without SAT.</p>` : '<p>The new node is simulated on the random (and counterexample) patterns; nodes with the same signature, up to complement, are candidates.</p>';
            const t = stages[k].t;
            let h = `<p>SAT is asked for an input assignment on which the new AND and ${lit((t.cand << 1) | t.rel)} differ.</p>`;
            if (t.result === 'proved equal') h += '<div class="verdict good">UNSAT: they are equivalent; the node is merged.</div>';
            else if (t.result === 'undecided') h += '<div class="verdict bad">Conflict limit reached: kept as a separate node.</div>';
            else h += `<div class="verdict bad">SAT: they differ on ${esc((t.cex || []).map(([n, v]) => `${n}=${v}`).join(' '))}. This pattern is added to the simulation set, which splits the class.</div>`;
            return h;
        };
        const panes = (k) => {
            const ma = new Map([[D.node, 'root']]);
            const mb = new Map();
            if (k >= 1) mb.set(stages[k].t.cand, 'focus');
            return { a: D.before ? { title: 'Before (old AIG)', win: D.before, hi: ma } : null, b: D.after ? { title: 'New AIG', note: '', win: D.after, hi: mb } : null };
        };
        return { title: `fraig at n${D.node}`, overview, candidates: stages, candHTML, panes, defaultSub: () => 0, legend: ['root', 'focus'] };
    },
};

// Factored-form text of a DecGraph description: an AND whose output is
// complemented and whose inputs are complemented prints as an OR.
export function decExpr(desc) {
    if (!desc) return '';
    if (desc.isConst) return (desc.root & 1) ? '0' : '1';
    const leaf = (i) => desc.leaves ? desc.leaves[i] : `x${i}`;
    const rec = (e, top) => {
        const node = e >> 1, c = e & 1;
        if (node < desc.nLeaves) return (c ? '¬' : '') + leaf(node);
        const [e0, e1] = desc.nodes[node - desc.nLeaves];
        if (c && (e0 & 1) && (e1 & 1)) {
            const s = `${rec(e0 ^ 1, false)} + ${rec(e1 ^ 1, false)}`;
            return top ? s : `(${s})`;
        }
        const s = `${rec(e0, false)}·${rec(e1, false)}`;
        return c ? `¬(${s})` : s;
    };
    return rec(desc.root, true);
}

function stepList(stages) {
    return '<h3>Steps <span class="hint">(click to zoom in)</span></h3><ol class="steps">' + stages.map((s, k) => `<li data-cand="${k}" class="${s.cls || ''}">${esc(s.label)}${s.sub ? `<span class="sub">${esc(s.sub)}</span>` : ''}</li>`).join('') + '</ol>';
}

function fmtBits(bits) {
    if (!bits) return '';
    const s = bits.length > 64 ? bits.slice(0, 64) + '…' : bits;
    return s.replace(/1/g, '<b>1</b>');
}

function levelOf(D, l) {
    const n = D.after && D.after.nodes.find(x => x.id === (l >> 1));
    return n ? n.lv : '';
}
