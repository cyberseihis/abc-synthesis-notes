// NPN canonization of 4-input functions, reproducing ABC's
// Extra_Truth4VarNPN (src/misc/extra/extraUtilMisc.c) bit for bit, so that
// class numbers, phases and permutations match what `rewrite` sees.

// Extra_Permutations(n): same recursive order as ABC.
export function permutations(n) {
    const fact = [1, 1, 2, 6, 24, 120][n];
    const res = Array.from({ length: fact }, () => new Array(n).fill(0));
    const arr = Array.from({ length: n }, (_, i) => i);
    const rec = (base, nFact, m) => {
        if (m === 1) { res[base][0] = arr[0]; return; }
        const nFactNext = nFact / m;
        const iLast = m - 1;
        for (let iCur = 0; iCur < m; iCur++) {
            [arr[iCur], arr[iLast]] = [arr[iLast], arr[iCur]];
            const next = base + (m - 1 - iCur) * nFactNext;
            for (let k = 0; k < nFactNext; k++) res[next + k][iLast] = arr[iLast];
            rec(next, nFactNext, m - 1);
            [arr[iCur], arr[iLast]] = [arr[iLast], arr[iCur]];
        }
    };
    rec(0, fact, n);
    return res;
}

// Extra_TruthPermute(Truth, perm, nVars, fReverse=0)
export function truthPermute(truth, perm, nVars) {
    const nMints = 1 << nVars;
    let res = 0;
    for (let m = 0; m < nMints; m++) {
        if (!(truth & (1 << m))) continue;
        let mp = 0;
        for (let v = 0; v < nVars; v++) if (m & (1 << v)) mp |= 1 << perm[v];
        res |= 1 << mp;
    }
    return res >>> 0;
}

const SIGNS = [0xAAAAAAAA, 0xCCCCCCCC, 0xF0F0F0F0, 0xFF00FF00, 0xFFFF0000];

// Extra_TruthPolarize(uTruth, Polarity, nVars)
export function truthPolarize(truth, polarity, nVars) {
    for (let v = 0; v < nVars; v++) {
        if (!(polarity & (1 << v))) continue;
        const shift = 1 << v;
        const c0 = (truth & ~SIGNS[v]) >>> 0;
        const c1 = (truth & SIGNS[v]) >>> 0;
        truth = ((c0 << shift) | (c1 >>> shift)) >>> 0;
    }
    return truth;
}

let tables = null;

export function npn4() {
    if (tables) return tables;
    const N = 1 << 16;
    const canons = new Uint16Array(N);
    const phases = new Uint8Array(N);
    const perms = new Uint8Array(N);
    const map = new Uint8Array(N);
    const perms4 = permutations(4);
    let nClasses = 1;
    for (let t = 1; t < (1 << 15); t++) {
        if (canons[t]) {
            map[(~t) & 0xFFFF] = map[t] = map[canons[t]];
            continue;
        }
        map[t] = nClasses++;
        for (let i = 0; i < 16; i++) {
            for (const src of [t, (~t) & 0xFFFF]) {
                const ph = truthPolarize(src, i, 4) & 0xFFFF;
                for (let k = 0; k < 24; k++) {
                    let p = truthPermute(ph, perms4[k], 4) & 0xFFFF;
                    if (canons[p] === 0) {
                        canons[p] = t; phases[p] = i; perms[p] = k;
                        p = (~p) & 0xFFFF;
                        canons[p] = t; phases[p] = i | 16; perms[p] = k;
                    }
                }
            }
        }
    }
    phases[N - 1] = 16;
    tables = { canons, phases, perms, map, perms4, nClasses };
    return tables;
}
