// ISOP computation and algebraic factoring, following ABC's kit package
// (src/bool/kit/kitIsop.c, kitSop.c, kitFactor.c). Used by `refactor`
// (truth table -> ISOP -> factored form) and by `strash` for multi-cube SOPs.
//
// Cubes are 32-bit masks over literals: bit 2v = positive literal of var v,
// bit 2v+1 = negative literal (the encoding Kit_SopFactor works in).

import * as TT from './truth.js';
import { DecGraph, edge } from './dec.js';

const hasLit = (c, i) => (c >>> i) & 1;
const contains = (big, small) => ((big | small) >>> 0) === (big >>> 0);
const sharp = (a, b) => (a & ~b) >>> 0;
const popcount = (x) => { let c = 0; while (x) { x &= x - 1; c++; } return c; };

const SIGN5 = [0xAAAAAAAA, 0xCCCCCCCC, 0xF0F0F0F0, 0xFF00FF00, 0xFFFF0000];

function cof0w(x, v) { const s = 1 << v, m = SIGN5[v]; const y = (x & ~m) >>> 0; return (y | (y << s)) >>> 0; }
function cof1w(x, v) { const s = 1 << v, m = SIGN5[v]; const y = (x & m) >>> 0; return (y | (y >>> s)) >>> 0; }

// Kit_TruthIsop5_rec: on/onDc are 32-bit words (functions of <= 5 vars,
// replicated across the word). Returns { cubes, nLits, res }.
function isop5(on, onDc, nVars) {
    on >>>= 0; onDc >>>= 0;
    if (on === 0) return { cubes: [], nLits: 0, res: 0 };
    if (onDc === 0xFFFFFFFF) return { cubes: [0], nLits: 0, res: 0xFFFFFFFF };
    let v = nVars - 1;
    for (; v >= 0; v--) if (cof0w(on, v) !== cof1w(on, v) || cof0w(onDc, v) !== cof1w(onDc, v)) break;
    const on0 = cof0w(on, v), on1 = cof1w(on, v), dc0 = cof0w(onDc, v), dc1 = cof1w(onDc, v);
    const r0 = isop5((on0 & ~dc1) >>> 0, dc0, v);
    const r1 = isop5((on1 & ~dc0) >>> 0, dc1, v);
    const r2 = isop5(((on0 & ~r0.res) | (on1 & ~r1.res)) >>> 0, (dc0 & dc1) >>> 0, v);
    const cubes = [];
    for (const c of r0.cubes) cubes.push((c | (1 << (2 * v + 1))) >>> 0);   // v = 0 -> negative literal
    for (const c of r1.cubes) cubes.push((c | (1 << (2 * v))) >>> 0);       // v = 1 -> positive literal
    for (const c of r2.cubes) cubes.push(c);
    const m = SIGN5[v];
    const res = (((r0.res | r2.res) & ~m) | ((r1.res | r2.res) & m)) >>> 0;
    return { cubes, nLits: r0.nLits + r1.nLits + r2.nLits + r0.cubes.length + r1.cubes.length, res };
}

function wordsOf(n) { return n <= 5 ? 1 : 1 << (n - 5); }

function varInSupport(t, nVars, v) {
    const nW = wordsOf(nVars);
    if (v < 5) {
        for (let i = 0; i < nW; i++) if (cof0w(t[i], v) !== cof1w(t[i], v)) return true;
        return false;
    }
    const step = 1 << (v - 5);
    for (let i = 0; i < nW; i += 2 * step) for (let k = 0; k < step; k++) if (t[i + k] !== t[i + step + k]) return true;
    return false;
}

function isZero(t) { for (let i = 0; i < t.length; i++) if (t[i]) return false; return true; }
function isOnes(t) { for (let i = 0; i < t.length; i++) if ((t[i] >>> 0) !== 0xFFFFFFFF) return false; return true; }

// Kit_TruthIsop_rec(on, onDc): on <= res <= onDc. Arrays hold nWords(nVars)
// words; functions of fewer than 5 variables are replicated across word 0.
function isopRec(on, onDc, nVars) {
    const nAll = wordsOf(nVars);
    if (isZero(on)) return { cubes: [], nLits: 0, res: new Uint32Array(nAll) };
    if (isOnes(onDc)) return { cubes: [0], nLits: 0, res: new Uint32Array(nAll).fill(0xFFFFFFFF) };
    let v = nVars - 1;
    for (; v >= 0; v--) if (varInSupport(on, nVars, v) || varInSupport(onDc, nVars, v)) break;
    if (v < 5) {
        const r = isop5(on[0], onDc[0], v + 1);
        return { cubes: r.cubes, nLits: r.nLits, res: new Uint32Array(nAll).fill(r.res) };
    }
    const nW = wordsOf(v);
    const on0 = on.subarray(0, nW), on1 = on.subarray(nW, 2 * nW);
    const dc0 = onDc.subarray(0, nW), dc1 = onDc.subarray(nW, 2 * nW);
    const t0 = new Uint32Array(nW), t1 = new Uint32Array(nW);
    for (let i = 0; i < nW; i++) { t0[i] = on0[i] & ~dc1[i]; t1[i] = on1[i] & ~dc0[i]; }
    const r0 = isopRec(t0, dc0, v);
    const r1 = isopRec(t1, dc1, v);
    const t2 = new Uint32Array(nW), d2 = new Uint32Array(nW);
    for (let i = 0; i < nW; i++) { t2[i] = (on0[i] & ~r0.res[i]) | (on1[i] & ~r1.res[i]); d2[i] = dc0[i] & dc1[i]; }
    const r2 = isopRec(t2, d2, v);
    const cubes = [];
    for (const c of r0.cubes) cubes.push((c | (1 << (2 * v + 1))) >>> 0);
    for (const c of r1.cubes) cubes.push((c | (1 << (2 * v))) >>> 0);
    for (const c of r2.cubes) cubes.push(c);
    const res = new Uint32Array(nAll);
    for (let i = 0; i < nW; i++) { res[i] = r0.res[i] | r2.res[i]; res[nW + i] = r1.res[i] | r2.res[i]; }
    for (let i = 2 * nW; i < nAll; i++) res[i] = res[i % (2 * nW)];
    return { cubes, nLits: r0.nLits + r1.nLits + r2.nLits + r0.cubes.length + r1.cubes.length, res };
}

// replicate a <5-variable table across the 32-bit word
function replicate(t, nVars) {
    const r = Uint32Array.from(t);
    if (nVars < 5) {
        let w = r[0] & ((nVars === 0 ? 1 : ((1 << (1 << nVars)) >>> 0) - 1) >>> 0);
        for (let width = 1 << nVars; width < 32; width <<= 1) w = (w | (w << width)) >>> 0;
        r[0] = w;
    }
    return r;
}

// Kit_TruthIsop(truth, nVars, fTryBoth=1): returns { cubes, compl } where the
// cover implements truth (compl=0) or its complement (compl=1).
export function truthIsop(truth, nVars, tryBoth = true) {
    truth = replicate(truth, nVars);
    const pos = isopRec(truth, truth, nVars);
    if (pos.cubes.length === 0 || (pos.cubes.length === 1 && pos.cubes[0] === 0)) {
        return { cubes: pos.cubes, compl: 0, nLits: 0, alt: null };
    }
    let best = pos, compl = 0, alt = null;
    if (tryBoth) {
        const nt = truth.map(x => ~x);
        const neg = isopRec(nt, nt, nVars);
        alt = { nCubes: neg.cubes.length, nLits: neg.nLits };
        if (pos.cubes.length > neg.cubes.length || (pos.cubes.length === neg.cubes.length && pos.nLits > neg.nLits)) {
            best = neg; compl = 1;
            alt = { nCubes: pos.cubes.length, nLits: pos.nLits };
        }
    }
    return { cubes: best.cubes, compl, nLits: best.nLits, alt };
}

// ---- SOP algebra (kitSop.c) -------------------------------------------------

function commonCube(cubes) {
    let m = 0xFFFFFFFF;
    for (const c of cubes) m &= c;
    return m >>> 0;
}

function makeCubeFree(cubes) {
    const m = commonCube(cubes);
    if (m === 0) return cubes;
    return cubes.map(c => sharp(c, m));
}

function litCount(cubes, i) {
    let n = 0;
    for (const c of cubes) if (hasLit(c, i)) n++;
    return n;
}

function anyLiteral(cubes, nLits) {
    for (let i = 0; i < nLits; i++) if (litCount(cubes, i) > 1) return i;
    return -1;
}

function worstLiteral(cubes, nLits) {
    let iMin = -1, nMin = 1000000;
    for (let i = 0; i < nLits; i++) {
        const n = litCount(cubes, i);
        if (n < 2) continue;
        if (nMin > n) { nMin = n; iMin = i; }
    }
    return nMin < 1000000 ? iMin : -1;
}

function bestLiteral(cubes, nLits, mask) {
    let iMax = -1, nMax = -1;
    for (let i = 0; i < nLits; i++) {
        if (!hasLit(mask, i)) continue;
        const n = litCount(cubes, i);
        if (n < 2) continue;
        if (nMax < n) { nMax = n; iMax = i; }
    }
    return nMax >= 0 ? iMax : -1;
}

function divisor(cubes, nLits) {
    if (cubes.length <= 1) return null;
    if (anyLiteral(cubes, nLits) === -1) return null;
    let d = cubes.slice();
    for (;;) {
        const lit = worstLiteral(d, nLits);
        if (lit === -1) break;
        d = d.filter(c => hasLit(c, lit)).map(c => (c & ~(1 << lit)) >>> 0);
        d = makeCubeFree(d);
    }
    return d;
}

function divideByCube(cubes, div) {
    const quo = [], rem = [];
    for (const c of cubes) {
        if (contains(c, div)) quo.push(sharp(c, div));
        else rem.push(c);
    }
    return { quo, rem };
}

function divide(cubes, div) {
    if (div.length === 1) return divideByCube(cubes, div[0]);
    const marked = new Array(cubes.length).fill(false);
    const quo = [];
    for (let i = 0; i < cubes.length; i++) {
        if (marked[i]) continue;
        const c = cubes[i];
        let k = 0;
        for (; k < div.length; k++) if (contains(c, div[k])) break;
        if (k === div.length) continue;
        const q = sharp(c, div[k]);
        let ok = true;
        for (let k2 = 0; k2 < div.length && ok; k2++) {
            if (k2 === k) continue;
            let found = false;
            for (let i2 = 0; i2 < cubes.length; i2++) {
                if (marked[i2]) continue;
                if (contains(cubes[i2], div[k2]) && q === sharp(cubes[i2], div[k2])) { found = true; break; }
            }
            if (!found) ok = false;
        }
        if (!ok) continue;
        quo.push(q);
        marked[i] = true;
        for (let k2 = 0; k2 < div.length; k2++) {
            if (k2 === k) continue;
            for (let i2 = 0; i2 < cubes.length; i2++) {
                if (marked[i2]) continue;
                if (contains(cubes[i2], div[k2]) && q === sharp(cubes[i2], div[k2])) { marked[i2] = true; break; }
            }
        }
    }
    const rem = cubes.filter((_, i) => !marked[i]);
    return { quo, rem };
}

// ---- Factoring (kitFactor.c) ------------------------------------------------

function trivialCube(g, cube, start, finish) {
    let iLit = -1, n = 0;
    for (let i = start; i < finish; i++) if (hasLit(cube, i)) { iLit = i; n++; }
    if (n === 1) return edge(iLit >> 1, iLit & 1);
    const n1 = n >> 1;
    let cnt = 0, i = start;
    for (; i < finish; i++) {
        if (hasLit(cube, i)) { if (cnt === n1) break; cnt++; }
    }
    const a = trivialCube(g, cube, start, i);
    const b = trivialCube(g, cube, i, finish);
    return g.addAnd(a, b);
}

function trivial(g, cubes, nLits) {
    if (cubes.length === 1) return trivialCube(g, cubes[0], 0, nLits);
    const n1 = cubes.length >> 1;
    const a = trivial(g, cubes.slice(0, n1), nLits);
    const b = trivial(g, cubes.slice(n1), nLits);
    return g.addOr(a, b);
}

function factorLF(g, cubes, simpleCube, nLits) {
    const lit = bestLiteral(cubes, nLits, simpleCube);
    const div = (1 << lit) >>> 0;
    const { quo, rem } = divideByCube(cubes, div);
    const eDiv = trivialCube(g, div, 0, nLits);
    const eQuo = factorRec(g, quo, nLits);
    const eAnd = g.addAnd(eDiv, eQuo);
    if (rem.length === 0) return eAnd;
    const eRem = factorRec(g, rem, nLits);
    return g.addOr(eAnd, eRem);
}

function factorRec(g, cubes, nLits) {
    const div = divisor(cubes, nLits);
    if (!div) return trivial(g, cubes, nLits);
    let { quo, rem } = divide(cubes, div);
    if (quo.length === 1) return factorLF(g, cubes, quo[0], nLits);
    quo = makeCubeFree(quo);
    const r2 = divide(cubes, quo);
    const div2 = r2.quo; rem = r2.rem;
    if (commonCube(div2) === 0) {
        const eDiv = factorRec(g, div2, nLits);
        const eQuo = factorRec(g, quo, nLits);
        const eAnd = g.addAnd(eDiv, eQuo);
        if (rem.length === 0) return eAnd;
        const eRem = factorRec(g, rem, nLits);
        return g.addOr(eAnd, eRem);
    }
    return factorLF(g, cubes, commonCube(div2), nLits);
}

// Kit_SopFactor: cover (in the encoding above) -> DecGraph over nVars leaves.
export function sopFactor(cubes, compl, nVars) {
    let g;
    if (cubes.length === 0) g = DecGraph.const0();
    else if (cubes.length === 1 && cubes[0] === 0) g = DecGraph.const1();
    else {
        g = new DecGraph(nVars);
        g.root = factorRec(g, cubes, 2 * nVars);
    }
    if (compl) g.complement();
    return g;
}

// Kit_TruthToGraph
export function truthToGraph(truth, nVars) {
    const isop = truthIsop(truth, nVars, true);
    const g = sopFactor(isop.cubes, isop.compl, nVars);
    return { graph: g, isop };
}

export function cubeToString(c, nVars, names) {
    const parts = [];
    for (let v = 0; v < nVars; v++) {
        const nm = names ? names[v] : String.fromCharCode(97 + v);
        if (hasLit(c, 2 * v)) parts.push(nm);
        if (hasLit(c, 2 * v + 1)) parts.push('¬' + nm);
    }
    return parts.length ? parts.join('·') : '1';
}

export function coverToString(cubes, nVars, names) {
    if (cubes.length === 0) return '0';
    return cubes.map(c => cubeToString(c, nVars, names)).join(' + ');
}

export { popcount };
