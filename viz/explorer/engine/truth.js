// Truth tables stored as Uint32Array words, ABC-style: bit m of the table is
// the function value on minterm m, where variable v is bit v of m.

export function nWords(nVars) {
    return nVars <= 5 ? 1 : 1 << (nVars - 5);
}

const ELEM5 = [0xAAAAAAAA, 0xCCCCCCCC, 0xF0F0F0F0, 0xFF00FF00, 0xFFFF0000];

export function elemVar(v, nVars) {
    const w = nWords(nVars);
    const t = new Uint32Array(w);
    if (v < 5) {
        t.fill(ELEM5[v]);
    } else {
        const period = 1 << (v - 5);
        for (let i = 0; i < w; i++) t[i] = (i & period) ? 0xFFFFFFFF : 0;
    }
    return mask(t, nVars);
}

// Clear bits beyond 2^nVars (only matters for nVars < 5).
export function mask(t, nVars) {
    if (nVars < 5) t[0] &= (nVars === 0 ? 1 : ((1 << (1 << nVars)) - 1) >>> 0) >>> 0;
    return t;
}

export function constTT(value, nVars) {
    const t = new Uint32Array(nWords(nVars));
    if (value) t.fill(0xFFFFFFFF);
    return mask(t, nVars);
}

export function and(a, b, ca = 0, cb = 0, out = null) {
    const n = a.length, r = out || new Uint32Array(n);
    for (let i = 0; i < n; i++) r[i] = (ca ? ~a[i] : a[i]) & (cb ? ~b[i] : b[i]);
    return r;
}

export function not(a, nVars) {
    const r = new Uint32Array(a.length);
    for (let i = 0; i < a.length; i++) r[i] = ~a[i];
    return mask(r, nVars);
}

export function notCond(a, c, nVars) {
    return c ? not(a, nVars) : a;
}

export function equal(a, b) {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

export function isConst0(a) {
    for (let i = 0; i < a.length; i++) if (a[i]) return false;
    return true;
}

export function isConst1(a, nVars) {
    const full = mask(constTT(1, nVars), nVars);
    return equal(a, full);
}

export function countOnes(a) {
    let c = 0;
    for (let i = 0; i < a.length; i++) {
        let x = a[i] >>> 0;
        x = x - ((x >>> 1) & 0x55555555);
        x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
        c += (((x + (x >>> 4)) & 0x0F0F0F0F) * 0x01010101) >>> 24;
    }
    return c;
}

export function getBit(t, m) {
    return (t[m >>> 5] >>> (m & 31)) & 1;
}

export function setBit(t, m) {
    t[m >>> 5] |= (1 << (m & 31));
}

// Cofactor with respect to variable v (0 or 1), returned as a function of the
// same nVars (variable v becomes a don't-care, i.e. duplicated).
export function cofactor(t, v, val, nVars) {
    const r = new Uint32Array(t.length);
    if (v < 5) {
        const s = 1 << v;
        const m = ELEM5[v];
        for (let i = 0; i < t.length; i++) {
            if (val) { const x = t[i] & m; r[i] = x | (x >>> s); }
            else { const x = t[i] & ~m; r[i] = x | (x << s); }
        }
    } else {
        const step = 1 << (v - 5);
        for (let i = 0; i < t.length; i += 2 * step) {
            for (let k = 0; k < step; k++) {
                const src = val ? t[i + step + k] : t[i + k];
                r[i + k] = src; r[i + step + k] = src;
            }
        }
    }
    return mask(r, nVars);
}

export function hasVar(t, v, nVars) {
    return !equal(cofactor(t, v, 0, nVars), cofactor(t, v, 1, nVars));
}

// Hex string, most significant nibble first (ABC's Extra_PrintHex convention).
export function toHex(t, nVars) {
    const nDigits = nVars < 2 ? 1 : (1 << nVars) >> 2;
    let s = '';
    for (let d = nDigits - 1; d >= 0; d--) {
        const w = t[d >>> 3];
        s += ((w >>> ((d & 7) * 4)) & 0xF).toString(16).toUpperCase();
    }
    return s;
}

// Bit string, minterm 0 first (for grid displays).
export function toBits(t, nVars) {
    const n = 1 << nVars;
    let s = '';
    for (let m = 0; m < n; m++) s += getBit(t, m);
    return s;
}
