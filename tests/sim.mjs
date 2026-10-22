// Test helpers: random/exhaustive simulation of snapshots for equivalence.
import { Aig } from '../viz/explorer/engine/aig.js';

// Simulate snapshot with nWords*32 patterns given per-CI words generator.
export function simulate(snap, patterns) {
    const nCi = snap.piNames.length;
    const nW = patterns[0].length;
    const n = nCi + 1 + snap.ands.length / 2;
    const vals = new Array(n);
    vals[0] = new Uint32Array(nW);
    for (let i = 0; i < nCi; i++) vals[i + 1] = patterns[i];
    const get = (l) => {
        const v = vals[l >> 1];
        if (!(l & 1)) return v;
        const r = new Uint32Array(nW);
        for (let w = 0; w < nW; w++) r[w] = ~v[w];
        return r;
    };
    for (let i = 0; i < snap.ands.length / 2; i++) {
        const a = get(snap.ands[2 * i]), b = get(snap.ands[2 * i + 1]);
        const r = new Uint32Array(nW);
        for (let w = 0; w < nW; w++) r[w] = a[w] & b[w];
        vals[nCi + 1 + i] = r;
    }
    return Array.from(snap.pos, l => get(l));
}

export function randomPatterns(nCi, nW, seed = 1) {
    let s = seed >>> 0 || 1;
    const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
    const out = [];
    for (let i = 0; i < nCi; i++) {
        const p = new Uint32Array(nW);
        for (let w = 0; w < nW; w++) p[w] = rnd();
        out.push(p);
    }
    return out;
}

export function exhaustivePatterns(nCi) {
    const nM = 1 << nCi;
    const nW = Math.max(1, nM >> 5);
    const out = [];
    for (let i = 0; i < nCi; i++) {
        const p = new Uint32Array(nW);
        for (let m = 0; m < nM; m++) if (m & (1 << i)) p[m >> 5] |= 1 << (m & 31);
        out.push(p);
    }
    return out;
}

export function sameOutputs(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) for (let w = 0; w < a[i].length; w++) if (a[i][w] !== b[i][w]) return i;
    return true;
}

export function checkEquiv(s1, s2) {
    const nCi = s1.piNames.length;
    const pats = nCi <= 14 ? exhaustivePatterns(nCi) : randomPatterns(nCi, 256, 12345);
    const r = sameOutputs(simulate(s1, pats), simulate(s2, pats));
    return r === true ? true : `output ${r} differs`;
}
