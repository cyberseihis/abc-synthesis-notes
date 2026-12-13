// The sequencer strip: one block per pass in the history, with a tick per
// committed change; a playhead you can drag to scrub through the history.

export const PASS_COLORS = {
    strash: '#5b6b80', balance: '#ffd166', rewrite: '#43c6ff', refactor: '#4ee59a',
    resub: '#c39bff', fraig: '#ff6fd8',
};

export class Timeline {
    constructor(canvas, { onSeek, onHover }) {
        this.cv = canvas;
        this.ctx = canvas.getContext('2d');
        this.onSeek = onSeek;
        this.onHover = onHover;
        this.passes = [];       // { cmd, pass, n (steps), gains[] , delta }
        this.pos = { pass: 0, k: 0 };
        this.queued = [];
        this.layoutCache = null;
        let dragging = false;
        const at = (e) => {
            const r = canvas.getBoundingClientRect();
            return this.hit(e.clientX - r.left);
        };
        canvas.addEventListener('pointerdown', (e) => {
            dragging = true;
            canvas.setPointerCapture(e.pointerId);
            const h = at(e);
            if (h) this.onSeek(h.pass, h.k, false);
        });
        canvas.addEventListener('pointermove', (e) => {
            const h = at(e);
            if (dragging && h) this.onSeek(h.pass, h.k, true);
            this.onHover(h, e);
        });
        const end = () => { dragging = false; };
        canvas.addEventListener('pointerup', end);
        canvas.addEventListener('pointercancel', end);
        canvas.addEventListener('pointerleave', () => this.onHover(null));
    }

    set(passes, pos, queued = []) {
        this.passes = passes;
        this.pos = pos;
        this.queued = queued;
        this.layoutCache = null;
        this.draw();
    }

    setPos(pos) { this.pos = pos; this.draw(); }

    layout() {
        if (this.layoutCache) return this.layoutCache;
        const r = this.cv.getBoundingClientRect();
        const W = r.width;
        const gap = 4;
        const weights = this.passes.map((p, i) => i === 0 ? 0.6 : 1 + Math.sqrt(p.n));
        const qw = this.queued.length * 1.2;
        const total = weights.reduce((s, w) => s + w, 0) + qw;
        const avail = W - gap * (this.passes.length + this.queued.length + 1);
        const unit = Math.min(60, avail / Math.max(1, total));
        const blocks = [];
        let x = gap;
        this.passes.forEach((p, i) => {
            const w = Math.max(14, weights[i] * unit);
            blocks.push({ x, w, i });
            x += w + gap;
        });
        const queuedBlocks = this.queued.map(q => { const b = { x, w: Math.max(14, 1.2 * unit), q }; x += b.w + gap; return b; });
        this.layoutCache = { blocks, queuedBlocks, W, H: r.height };
        return this.layoutCache;
    }

    hit(x) {
        const L = this.layout();
        for (const b of L.blocks) {
            if (x >= b.x - 2 && x <= b.x + b.w + 2) {
                const p = this.passes[b.i];
                const k = p.n ? Math.max(0, Math.min(p.n, Math.round((x - b.x) / b.w * p.n))) : p.n;
                return { pass: b.i, k };
            }
        }
        if (L.blocks.length && x > L.blocks[L.blocks.length - 1].x) { const i = L.blocks.length - 1; return { pass: i, k: this.passes[i].n }; }
        return null;
    }

    xOf(pos) {
        const L = this.layout();
        const b = L.blocks[pos.pass];
        if (!b) return 0;
        const p = this.passes[pos.pass];
        return b.x + (p.n ? b.w * pos.k / p.n : b.w);
    }

    draw() {
        const cv = this.cv, ctx = this.ctx;
        const r = cv.getBoundingClientRect();
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        if (cv.width !== Math.round(r.width * dpr) || cv.height !== Math.round(r.height * dpr)) {
            cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
            this.layoutCache = null;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, r.width, r.height);
        const L = this.layout();
        const H = r.height, top = 16, bh = H - top - 8;
        ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
        for (const b of L.blocks) {
            const p = this.passes[b.i];
            const col = PASS_COLORS[p.pass] || '#888';
            const past = b.i < this.pos.pass || (b.i === this.pos.pass && this.pos.k >= p.n);
            ctx.fillStyle = col;
            ctx.globalAlpha = 0.13;
            roundRect(ctx, b.x, top, b.w, bh, 4); ctx.fill();
            // filled portion up to the playhead
            const fx = b.i < this.pos.pass ? b.w : b.i === this.pos.pass ? (p.n ? b.w * this.pos.k / p.n : b.w) : 0;
            if (fx > 0) { ctx.globalAlpha = 0.32; roundRect(ctx, b.x, top, Math.max(2, fx), bh, 4); ctx.fill(); }
            ctx.globalAlpha = 1;
            ctx.strokeStyle = col; ctx.lineWidth = b.i === this.pos.pass ? 1.6 : 0.8;
            ctx.globalAlpha = b.i === this.pos.pass ? 1 : 0.55;
            roundRect(ctx, b.x + 0.5, top + 0.5, b.w - 1, bh - 1, 4); ctx.stroke();
            // commit ticks, taller for bigger gains
            if (p.n > 1 && p.gains) {
                ctx.globalAlpha = past ? 0.95 : 0.55;
                ctx.fillStyle = col;
                const step = b.w / p.n;
                const every = Math.max(1, Math.ceil(1.5 / step));
                for (let k = 0; k < p.n; k += every) {
                    const gn = Math.max(0, p.gains[k] || 0);
                    const h = Math.min(bh - 6, 3 + gn * 4);
                    ctx.fillRect(b.x + (k + 0.5) * step - 0.5, top + bh - 3 - h, 1, h);
                }
            }
            ctx.globalAlpha = 1;
            // label
            ctx.fillStyle = b.i === this.pos.pass ? '#e8f0f8' : '#8fa1b5';
            const label = p.cmd + (p.delta ? `  ${p.delta > 0 ? '+' : ''}${p.delta}` : '');
            if (b.w > 26) ctx.fillText(fit(ctx, label, b.w - 4), b.x + 2, 11);
        }
        for (const b of L.queuedBlocks) {
            ctx.strokeStyle = '#8fa1b5'; ctx.setLineDash([3, 3]); ctx.globalAlpha = 0.6;
            roundRect(ctx, b.x + 0.5, top + 0.5, b.w - 1, bh - 1, 4); ctx.stroke(); ctx.setLineDash([]);
            ctx.fillStyle = '#8fa1b5';
            if (b.w > 20) ctx.fillText(fit(ctx, b.q, b.w - 4), b.x + 2, 11);
            ctx.globalAlpha = 1;
        }
        // playhead
        if (L.blocks.length) {
            const x = this.xOf(this.pos);
            ctx.fillStyle = '#ffffff';
            ctx.shadowColor = '#43c6ff'; ctx.shadowBlur = 10;
            ctx.fillRect(x - 1, top - 4, 2, bh + 8);
            ctx.beginPath(); ctx.moveTo(x - 5, top - 6); ctx.lineTo(x + 5, top - 6); ctx.lineTo(x, top); ctx.fill();
            ctx.shadowBlur = 0;
        }
    }
}

function fit(ctx, s, w) {
    if (ctx.measureText(s).width <= w) return s;
    while (s.length > 1 && ctx.measureText(s + '…').width > w) s = s.slice(0, -1);
    return s + '…';
}

function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}
