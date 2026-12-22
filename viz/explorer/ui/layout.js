// Layered drawing of an acyclic circuit: signals flow left to right, every
// gate sits one column right of its latest input, and wires that span several
// columns are routed between the gates instead of over them. No DOM here.
//
// place({ nodes, keep, lanes, aspect }) with nodes: [{ k, in: [k, k] }]
//   -> { pos: Map(k -> {x, y}), via: Map(k -> [y at each column it crosses]),
//        cols, dx, dy }
// `keep` (Map k -> y) keeps existing gates where they are and only makes room
// for newcomers. `lane` on a node (0, 1, 2) keeps groups above one another.

export const GAP = { x: 92, y: 40 };
const VIA_LIMIT = 9000;

// least-squares positions for an ordered column with minimum gaps
function spread(items, want, gap, weight) {
    const n = items.length;
    const off = new Float64Array(n);
    for (let i = 1; i < n; i++) off[i] = off[i - 1] + (gap(items[i - 1]) + gap(items[i])) / 2;
    const val = [], wt = [], len = [];
    for (let i = 0; i < n; i++) {
        let v = want(items[i]) - off[i], w = weight(items[i]), l = 1;
        while (val.length && val[val.length - 1] > v) {
            const pv = val.pop(), pw = wt.pop();
            v = (v * w + pv * pw) / (w + pw); w += pw; l += len.pop();
        }
        val.push(v); wt.push(w); len.push(l);
    }
    const out = new Float64Array(n);
    let i = 0;
    val.forEach((v, b) => { for (let j = 0; j < len[b]; j++, i++) out[i] = v + off[i]; });
    return out;
}

export function place({ nodes, keep = null, aspect = 1.6, pins = null, dx = null, dy = GAP.y, stretch = 1 }) {
    // columns
    const at = new Map(), byK = new Map(nodes.map(n => [n.k, n]));
    const st = [];
    for (const r of nodes) {
        if (at.has(r.k)) continue;
        st.push(r.k);
        while (st.length) {
            const k = st[st.length - 1], n = byK.get(k);
            let m = -1, wait = false;
            for (const p of n.in) {
                if (!byK.has(p) || p === k) continue;
                const l = at.get(p);
                if (l === undefined) { st.push(p); wait = true; } else m = Math.max(m, l);
            }
            if (wait) continue;
            at.set(k, Math.max(m + 1, n.min || 0));
            st.pop();
        }
    }
    let cols = 1;
    for (const l of at.values()) cols = Math.max(cols, l + 1);

    // how far right each signal has to travel
    const far = new Map();
    for (const n of nodes) for (const p of n.in) if (at.has(p)) far.set(p, Math.max(far.get(p) || 0, at.get(n.k)));
    let nVia = 0;
    for (const [p, f] of far) nVia += Math.max(0, f - at.get(p) - 1);
    const routed = nVia <= VIA_LIMIT;

    // cells: gates and wire crossings, linked column to column
    const layer = Array.from({ length: cols }, () => []);
    const cell = new Map();
    const chain = new Map();
    for (const n of nodes) {
        const c = { k: n.k, l: at.get(n.k), up: [], dn: [], via: false, lane: n.lane || 0, y: 0, r: 0 };
        cell.set(n.k, c); layer[c.l].push(c); chain.set(n.k, [c]);
    }
    if (routed) for (const [p, f] of far) {
        const ch = chain.get(p), src = ch[0];
        for (let l = src.l + 1; l < f; l++) {
            const c = { k: p, l, up: [ch[ch.length - 1]], dn: [], via: true, lane: src.lane, y: 0, r: 0 };
            ch[ch.length - 1].dn.push(c);
            ch.push(c); layer[l].push(c);
        }
    }
    for (const n of nodes) {
        const c = cell.get(n.k);
        for (const p of n.in) {
            const ch = chain.get(p);
            if (!ch || p === n.k) continue;
            const s = routed ? ch[c.l - 1 - ch[0].l] || ch[0] : ch[0];
            c.up.push(s); s.dn.push(c);
        }
    }

    const mean = (a) => { let s = 0; for (const x of a) s += x.r; return s / a.length; };
    const rank = (L) => L.forEach((c, i) => { c.r = L.length > 1 ? i / (L.length - 1) : 0.5; });
    const sortBy = (L, key) => { for (const c of L) c.key = key(c); L.sort((a, b) => a.lane - b.lane || a.key - b.key || a.i - b.i); L.forEach((c, i) => { c.i = i; }); };

    if (keep) {
        for (const c of cell.values()) if (keep.has(c.k)) c.y = keep.get(c.k);
        for (let l = 0; l < cols; l++) {
            for (const c of layer[l]) {
                if (!c.via && keep.has(c.k)) continue;
                const src = c.up.length ? c.up : c.dn;
                c.y = src.length ? src.reduce((s, x) => s + x.y, 0) / src.length : 0;
                c.fresh = true;
            }
        }
        // wires glide between their ends
        for (const ch of chain.values()) for (let i = 1; i < ch.length; i++) {
            const end = ch[ch.length - 1].dn, y1 = end.length ? end.reduce((s, x) => s + x.y, 0) / end.length : ch[0].y;
            ch[i].y = ch[0].y + (y1 - ch[0].y) * (i / ch.length);
        }
        for (const L of layer) { L.forEach((c, i) => { c.i = i; }); sortBy(L, c => c.y); }
    } else {
        // start in the order the outputs reach things
        let seq = 0;
        const seen = new Set();
        const order = nodes.filter(n => !far.has(n.k)).concat(nodes);
        for (const r of order) {
            const s2 = [cell.get(r.k)];
            while (s2.length) { const c = s2.pop(); if (seen.has(c)) continue; seen.add(c); c.i = seq++; for (let q = c.up.length - 1; q >= 0; q--) s2.push(c.up[q]); }
        }
        for (const L of layer) { sortBy(L, c => c.i); rank(L); }
        const total = nodes.length + nVia;
        const sweeps = total > 6000 ? 8 : 18;
        let best = Infinity, saved = null;
        const small = total < 3000;
        for (let s = 0; s < sweeps; s++) {
            if (s % 2 === 0) for (let l = 1; l < cols; l++) { sortBy(layer[l], c => c.up.length ? mean(c.up) : c.r); rank(layer[l]); }
            else for (let l = cols - 2; l >= 0; l--) { sortBy(layer[l], c => c.dn.length ? mean(c.dn) : c.r); rank(layer[l]); }
            if (small) {
                const x = crossings(layer);
                if (x < best) { best = x; saved = layer.map(L => L.slice()); }
            }
        }
        if (saved) saved.forEach((L, l) => { layer[l] = L; });
        // inputs of small circuits read like a port list
        if (pins && layer[0].length <= pins) layer[0].sort((a, b) => a.lane - b.lane || a.k - b.k);
        for (const L of layer) { L.forEach((c, i) => { c.i = i; c.y = (i - (L.length - 1) / 2) * dy; }); }
    }

    // vertical positions: pull wires straight without letting things touch
    const gap = (c) => c.via ? dy * 0.42 : dy;
    const laneGap = dy * 1.1;
    const put = (L, want, weight) => {
        // lanes are spread one after the other, below each other
        const y = spread(L, want, gap, weight);
        let shift = 0;
        L.forEach((c, i) => {
            if (i && L[i].lane !== L[i - 1].lane) shift = Math.max(shift, laneGap - (y[i] - y[i - 1]));
            c.y = y[i] + Math.max(0, shift);
        });
    };
    const avg = (a, y) => { if (!a.length) return y; let s = 0; for (const x of a) s += x.y; return s / a.length; };
    if (keep) {
        for (let it = 0; it < 2; it++) for (const L of layer) put(L, c => c.fresh && !it && !c.via ? avg(c.up, c.y) : c.y, c => c.via ? 0.2 : c.fresh ? 0.5 : 6);
    } else {
        const rounds = nodes.length + nVia > 6000 ? 6 : 14;
        for (let it = 0; it < rounds; it++) {
            const wt = (c) => c.via ? 3 : 1;
            if (it % 2 === 0) for (let l = 1; l < cols; l++) put(layer[l], c => avg(c.up, c.y), wt);
            else for (let l = cols - 2; l >= 0; l--) put(layer[l], c => c.dn.length ? avg(c.dn, c.y) : c.y, wt);
        }
        for (const L of layer) put(L, c => (avg(c.up, c.y) + avg(c.dn, c.y)) / 2, () => 1);
    }

    let y0 = Infinity, y1 = -Infinity;
    for (const c of cell.values()) { y0 = Math.min(y0, c.y); y1 = Math.max(y1, c.y); }
    const h = y1 - y0 + dy;
    const step = dx || Math.max(GAP.x, Math.min(h > 2500 ? 1400 : 240, (h * aspect) / Math.max(1, cols)));
    // long shallow circuits may use the height that is there
    const k2 = Math.max(1, Math.min(stretch, cols * step / aspect / h));
    if (k2 > 1) for (const c of cell.values()) c.y *= k2;
    if (k2 > 1 && routed) for (const ch of chain.values()) for (const c of ch.slice(1)) c.y *= k2;
    const mid = keep ? 0 : k2 * (y0 + y1) / 2;
    const pos = new Map(), via = new Map();
    for (const [k, c] of cell) pos.set(k, { x: c.l * step, y: c.y - mid, col: c.l });
    if (routed) for (const [k, ch] of chain) if (ch.length > 1) via.set(k, ch.slice(1).map(c => c.y - mid));
    return { pos, via, cols, dx: step, dy, routed };
}

export function crossings(layer) {
    let total = 0;
    for (let l = 1; l < layer.length; l++) {
        const L = layer[l], prev = layer[l - 1];
        prev.forEach((c, i) => { c.o = i; });
        const seq = [];
        for (const c of L) seq.push(...c.up.filter(u => u.l === l - 1).map(u => u.o).sort((a, b) => a - b));
        // inversions, with a Fenwick tree
        const n = prev.length, t = new Int32Array(n + 1);
        for (let i = seq.length - 1; i >= 0; i--) {
            for (let j = seq[i]; j > 0; j -= j & -j) total += t[j];
            for (let j = seq[i] + 1; j <= n; j += j & -j) t[j]++;
        }
    }
    return total;
}
