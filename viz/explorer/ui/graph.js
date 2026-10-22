// Layered SVG drawing of an AIG window (see engine/trace.js captureWindow),
// with pan/zoom, hover details and CSS-class highlighting.
// Inputs at the top, outputs at the bottom; a dashed edge with a bubble is
// a complemented (inverted) edge, as in the walkthrough diagrams.

const SVGNS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, parent = null) => {
    const e = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (parent) parent.appendChild(e);
    return e;
};

const NODE_R = 15;
const X_GAP = 46;
const Y_GAP = 62;

export function layout(win) {
    const byId = new Map(win.nodes.map(n => [n.id, n]));
    const rank = new Map();
    const fanins = (n) => n.t === 'and' ? [n.f0 >> 1, n.f1 >> 1].filter(f => byId.has(f)) : [];
    // longest path from the window's inputs
    const order = [...win.nodes].sort((a, b) => a.id - b.id);
    const visit = (n) => {
        if (rank.has(n.id)) return rank.get(n.id);
        rank.set(n.id, 0);
        let r = 0;
        for (const f of fanins(n)) r = Math.max(r, visit(byId.get(f)) + 1);
        rank.set(n.id, r);
        return r;
    };
    for (const n of order) visit(n);
    // inputs (PIs, const, boundary ANDs) all on top row when it helps clarity
    const layers = [];
    for (const n of order) {
        const r = rank.get(n.id);
        (layers[r] || (layers[r] = [])).push(n.id);
    }
    for (let i = 0; i < layers.length; i++) if (!layers[i]) layers[i] = [];
    const fanoutsOf = new Map(win.nodes.map(n => [n.id, []]));
    for (const n of win.nodes) for (const f of fanins(n)) fanoutsOf.get(f).push(n.id);
    const pos = new Map();
    const reindex = () => layers.forEach(L => L.forEach((id, i) => pos.set(id, i)));
    reindex();
    // barycentre sweeps on normalised positions (layers differ in width)
    const norm = (x) => (pos.get(x) + 0.5) / layers[rank.get(x)].length;
    for (let sweep = 0; sweep < 12; sweep++) {
        const down = sweep % 2 === 0;
        const range = down ? [...layers.keys()].slice(1) : [...layers.keys()].reverse().slice(1);
        for (const li of range) {
            const L = layers[li];
            const bc = new Map();
            for (const id of L) {
                const nb = down ? fanins(byId.get(id)) : fanoutsOf.get(id);
                bc.set(id, nb.length ? nb.reduce((s, x) => s + norm(x), 0) / nb.length : (pos.get(id) + 0.5) / L.length);
            }
            L.sort((a, b) => bc.get(a) - bc.get(b) || a - b);
            L.forEach((id, i) => pos.set(id, i));
        }
    }
    // x positions: AND circles take X_GAP, input boxes as much as their label
    const widthOf = (id) => {
        const n = byId.get(id);
        if (n.t === 'and') return X_GAP;
        const label = String(n.name || '');
        return Math.max(X_GAP, Math.min(88, Math.min(11, label.length) * 7 + 18));
    };
    const layerW = layers.map(L => L.reduce((s, id) => s + widthOf(id), 0));
    const width = Math.max(...layerW, X_GAP);
    const coords = new Map();
    layers.forEach((L, li) => {
        let x = (width - layerW[li]) / 2;
        L.forEach((id) => {
            const w = widthOf(id);
            coords.set(id, { x: x + w / 2, y: li * Y_GAP + 30 });
            x += w;
        });
    });
    return { coords, width, height: layers.length * Y_GAP + 40, byId, fanins, layers };
}

export class GraphView {
    constructor(container, { onNodeClick, onNodeHover } = {}) {
        this.container = container;
        this.onNodeClick = onNodeClick;
        this.onNodeHover = onNodeHover;
        this.svg = null;
        this.view = null;
        this.nodeEls = new Map();
        this.edgeEls = [];
        this.nav = false;     // clicking nodes navigates to their visit
    }

    clear(message) {
        this.container.innerHTML = '';
        if (message) {
            const d = document.createElement('div');
            d.className = 'graph-empty';
            d.innerHTML = message;
            this.container.appendChild(d);
        }
        this.svg = null;
        this.nodeEls.clear();
    }

    // win: {nodes}; opts.label(n) -> text inside the circle
    draw(win, opts = {}) {
        this.container.innerHTML = '';
        this.nodeEls.clear();
        this.edgeEls = [];
        if (!win || !win.nodes.length) { this.clear('<p>Nothing to draw.</p>'); return; }
        const L = layout(win);
        const svg = el('svg', { class: 'aig', role: 'img', 'aria-label': opts.title || 'AIG drawing' }, this.container);
        this.svg = svg;
        const defs = el('defs', {}, svg);
        const mk = el('marker', { id: `arr-${uid()}`, viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' }, defs);
        el('path', { d: 'M0,0 L8,4 L0,8 z', class: 'arrowhead' }, mk);
        const root = el('g', {}, svg);
        const gEdges = el('g', { class: 'edges' }, root);
        const gNodes = el('g', { class: 'nodes' }, root);
        const gPos = el('g', { class: 'pos' }, root);
        const markerId = mk.getAttribute('id');

        for (const n of win.nodes) {
            if (n.t !== 'and') continue;
            const to = L.coords.get(n.id);
            for (const [lit, which] of [[n.f0, 0], [n.f1, 1]]) {
                const f = lit >> 1;
                if (!L.byId.has(f)) {
                    // dangling stub: fanin outside the window
                    const stub = el('line', { x1: to.x + (which ? 9 : -9), y1: to.y - NODE_R - 14, x2: to.x + (which ? 5 : -5), y2: to.y - NODE_R + 1, class: 'edge stub' + ((lit & 1) ? ' neg' : '') }, gEdges);
                    stub.dataset.from = f; stub.dataset.to = n.id;
                    this.edgeEls.push(stub);
                    continue;
                }
                const from = L.coords.get(f);
                const dx = which ? 5 : -5;
                const y1 = from.y + NODE_R, y2 = to.y - NODE_R - 2;
                const midY = (y1 + y2) / 2;
                const p = el('path', {
                    d: `M${from.x},${y1} C${from.x},${midY} ${to.x + dx},${midY} ${to.x + dx},${y2}`,
                    class: 'edge' + ((lit & 1) ? ' neg' : ''),
                    'marker-end': `url(#${markerId})`,
                }, gEdges);
                p.dataset.from = f; p.dataset.to = n.id;
                this.edgeEls.push(p);
                if (lit & 1) el('circle', { cx: to.x + dx, cy: y2 - 4, r: 3, class: 'bubble' }, gEdges);
            }
        }
        for (const n of win.nodes) {
            const c = L.coords.get(n.id);
            const g = el('g', { class: `node ${n.t}`, transform: `translate(${c.x},${c.y})`, tabindex: -1 }, gNodes);
            g.dataset.id = n.id;
            const label = opts.label ? opts.label(n)
                : n.t === 'and' ? (win.dec ? `g${n.id - win.nLeaves + 1}` : String(n.id))
                : (n.name || `pi${n.id}`);
            if (n.t === 'and') {
                el('circle', { r: NODE_R, class: 'shape' }, g);
            } else {
                const w = Math.max(28, Math.min(80, label.length * 7 + 10));
                el('rect', { x: -w / 2, y: -11, width: w, height: 22, rx: n.t === 'const' ? 2 : 11, class: 'shape' }, g);
            }
            const t = el('text', { 'text-anchor': 'middle', dy: '0.35em', class: 'label' }, g);
            t.textContent = label.length > 11 ? label.slice(0, 10) + '…' : label;
            const title = el('title', {}, g);
            title.textContent = opts.tooltip ? opts.tooltip(n) : defaultTooltip(n);
            g.addEventListener('click', (e) => { e.stopPropagation(); if (this.onNodeClick) this.onNodeClick(n, e); });
            g.addEventListener('mouseenter', () => this.hoverEdges(n.id, true));
            g.addEventListener('mouseleave', () => this.hoverEdges(n.id, false));
            this.nodeEls.set(n.id, g);
            if (n.pos) {
                n.pos.slice(0, 3).forEach((po, k) => {
                    const px = c.x + (k - (Math.min(3, n.pos.length) - 1) / 2) * 22;
                    const py = c.y + NODE_R + 26;
                    el('line', { x1: c.x, y1: c.y + NODE_R, x2: px, y2: py - 8, class: 'edge po' + (po.compl ? ' neg' : '') }, gPos);
                    el('path', { d: `M${px - 6},${py - 8} L${px + 6},${py - 8} L${px},${py} z`, class: 'po-mark' }, gPos);
                    const tx = el('text', { x: px, y: py + 11, 'text-anchor': 'middle', class: 'po-label' }, gPos);
                    tx.textContent = (po.compl ? '¬' : '') + (po.name || `po${po.index}`);
                });
                if (n.pos.length > 3) {
                    const tx = el('text', { x: c.x + 40, y: c.y + NODE_R + 30, class: 'po-label' }, gPos);
                    tx.textContent = `+${n.pos.length - 3} POs`;
                }
            }
        }
        const pad = 30;
        this.view = { x: -pad, y: 0, w: L.width + 2 * pad, h: L.height + 30 };
        this.full = { ...this.view };
        this.apply();
        this.enablePanZoom();
        this.layout = L;
    }

    hoverEdges(id, on) {
        for (const e of this.edgeEls) {
            if (Number(e.dataset.from) === id || Number(e.dataset.to) === id) e.classList.toggle('hot', on);
        }
    }

    apply() {
        if (!this.svg) return;
        const v = this.view;
        this.svg.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`);
    }

    fit() { if (this.full) { this.view = { ...this.full }; this.apply(); } }

    enablePanZoom() {
        const svg = this.svg;
        let drag = null;
        svg.addEventListener('wheel', (e) => {
            e.preventDefault();
            const r = svg.getBoundingClientRect();
            const mx = this.view.x + (e.clientX - r.left) / r.width * this.view.w;
            const my = this.view.y + (e.clientY - r.top) / r.height * this.view.h;
            const k = Math.exp(e.deltaY * 0.0015);
            const w = Math.min(Math.max(this.view.w * k, 60), this.full.w * 4);
            const s = w / this.view.w;
            this.view = { x: mx - (mx - this.view.x) * s, y: my - (my - this.view.y) * s, w, h: this.view.h * s };
            this.apply();
        }, { passive: false });
        svg.addEventListener('pointerdown', (e) => {
            if (e.target.closest('.node')) return;
            drag = { x: e.clientX, y: e.clientY, v: { ...this.view } };
            svg.setPointerCapture(e.pointerId);
            svg.classList.add('dragging');
        });
        svg.addEventListener('pointermove', (e) => {
            if (!drag) return;
            const r = svg.getBoundingClientRect();
            this.view = { ...drag.v, x: drag.v.x - (e.clientX - drag.x) / r.width * drag.v.w, y: drag.v.y - (e.clientY - drag.y) / r.height * drag.v.h };
            this.apply();
        });
        const end = () => { drag = null; svg.classList.remove('dragging'); };
        svg.addEventListener('pointerup', end);
        svg.addEventListener('pointercancel', end);
        svg.addEventListener('dblclick', () => this.fit());
    }

    // highlights: Map/Object id -> class string or array
    highlight(map, { dimOthers = false } = {}) {
        for (const [id, g] of this.nodeEls) {
            g.setAttribute('class', g.getAttribute('class').split(' ').filter(c => ['node', 'and', 'pi', 'const'].includes(c)).join(' '));
            const cls = map instanceof Map ? map.get(id) : map[id];
            if (cls) for (const c of (Array.isArray(cls) ? cls : [cls])) g.classList.add(c);
            else if (dimOthers) g.classList.add('dim');
        }
    }

    focusOn(ids) {
        if (!this.layout || !ids.length) return;
        const pts = ids.map(id => this.layout.coords.get(id)).filter(Boolean);
        if (!pts.length) return;
        const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
        const pad = 80;
        let x0 = Math.min(...xs) - pad, x1 = Math.max(...xs) + pad, y0 = Math.min(...ys) - pad, y1 = Math.max(...ys) + pad;
        // keep some context around a single node
        const minW = 420, minH = 300;
        if (x1 - x0 < minW) { const c = (x0 + x1) / 2; x0 = c - minW / 2; x1 = c + minW / 2; }
        if (y1 - y0 < minH) { const c = (y0 + y1) / 2; y0 = c - minH / 2; y1 = c + minH / 2; }
        const r = this.svg.getBoundingClientRect();
        const aspect = r.width / Math.max(1, r.height);
        let w = x1 - x0, h = y1 - y0;
        if (w / h < aspect) { const nw = h * aspect; x0 -= (nw - w) / 2; w = nw; } else { const nh = w / aspect; y0 -= (nh - h) / 2; h = nh; }
        if (w < this.full.w || h < this.full.h) { this.view = { x: x0, y: y0, w, h }; this.apply(); }
    }
}

let _uid = 0;
function uid() { return ++_uid; }

function defaultTooltip(n) {
    if (n.t === 'and') {
        const f = (l) => `${l & 1 ? '¬' : ''}n${l >> 1}`;
        return `n${n.id} = ${f(n.f0)} · ${f(n.f1)}\nlevel ${n.lv}, fanouts ${n.fo}` + (n.pos ? `\ndrives ${n.pos.map(p => (p.compl ? '¬' : '') + (p.name || 'po' + p.index)).join(', ')}` : '');
    }
    if (n.t === 'const') return 'constant 0';
    return `input ${n.name || n.id} (n${n.id}), fanouts ${n.fo}`;
}

// Convert a DecGraph description (engine/dec.js describe()) into a window.
export function decGraphWindow(desc, leafLabel) {
    const nodes = [];
    if (desc.isConst) {
        nodes.push({ id: 0, t: 'const', name: (desc.root & 1) ? '0' : '1', lv: 0, fo: 0, pos: [{ index: 0, compl: 0, name: 'out' }] });
        return { nodes, dec: true };
    }
    for (let i = 0; i < desc.nLeaves; i++) nodes.push({ id: i, t: 'pi', name: leafLabel ? leafLabel(i) : (desc.leaves ? desc.leaves[i] : `x${i}`), lv: 0, fo: 0, pos: null });
    desc.nodes.forEach(([e0, e1], k) => nodes.push({ id: desc.nLeaves + k, t: 'and', f0: e0, f1: e1, lv: 0, fo: 0, pos: null }));
    const rootNode = nodes.find(n => n.id === (desc.root >> 1));
    rootNode.pos = [{ index: 0, compl: desc.root & 1, name: 'out' }];
    // drop leaves that the graph does not use
    const used = new Set([desc.root >> 1]);
    for (const n of nodes) if (n.t === 'and') { used.add(n.f0 >> 1); used.add(n.f1 >> 1); }
    return { nodes: nodes.filter(n => used.has(n.id)), dec: true, nLeaves: desc.nLeaves };
}
