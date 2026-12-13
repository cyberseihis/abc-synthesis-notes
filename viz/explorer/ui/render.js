// Canvas renderer for the scene: camera with eased zoom and inertial pan,
// level-of-detail drawing (thousands of nodes stay smooth), highlight
// overlays, ghosts, particles and floating numbers.

const R = 7;     // AND node radius in world units

export const COLORS = {
    bg: '#090c11', grid: 'rgba(120,150,190,0.07)',
    edge: 'rgba(120,150,185,0.38)', edgeDim: 'rgba(120,150,185,0.08)',
    and: '#17212d', andStroke: '#6f8db0',
    pi: '#0e2638', piStroke: '#3fb6ff', piText: '#9ad7ff',
    po: '#ffb347',
    root: '#ff9f43', leaf: '#43c6ff', doomed: '#ff5d73', new: '#4ee59a', reuse: '#2ad4c0',
    divisor: '#c39bff', critical: '#ffd166', fanin: '#43c6ff', fanout: '#ff6fd8', patched: '#c7a6ff',
    focus: '#ffffff', text: '#c9d6e3', muted: '#6c7c8f',
};

export class Renderer {
    constructor(canvas, scene) {
        this.cv = canvas;
        this.ctx = canvas.getContext('2d');
        this.scene = scene;
        this.cam = { x: 0, y: 0, z: 1, tx: 0, ty: 0, tz: 1, vx: 0, vy: 0 };
        this.hl = new Map();          // id -> class (overlay highlights)
        this.hover = null;
        this.selected = null;
        this.cone = null;             // { fi, fo } of hovered/selected node
        this.showCritical = false;
        this.critical = null;
        this.critVersion = -1;
        this.W = 0; this.H = 0;
        this.userTouched = 0;         // last time the user steered the camera
        this.dpr = 1;
        this.resize();
    }

    resize() {
        const r = this.cv.getBoundingClientRect();
        this.dpr = Math.min(2, window.devicePixelRatio || 1);
        this.W = Math.max(1, r.width); this.H = Math.max(1, r.height);
        this.cv.width = Math.round(this.W * this.dpr);
        this.cv.height = Math.round(this.H * this.dpr);
    }

    // ---- camera ---------------------------------------------------------------

    toWorld(sx, sy) {
        const c = this.cam;
        return { x: (sx - this.W / 2) / c.z + c.x, y: (sy - this.H / 2) / c.z + c.y };
    }
    toScreen(x, y) {
        const c = this.cam;
        return { x: (x - c.x) * c.z + this.W / 2, y: (y - c.y) * c.z + this.H / 2 };
    }

    // re-frame unless the user has been steering the camera
    autoFit() {
        if (performance.now() - this.userTouched > 6000) this.fit();
    }

    fit(instant = false, pad = 0.9) {
        const b = this.scene.bounds();
        const z = Math.min(3, pad * Math.min(this.W / (b.x1 - b.x0), this.H / (b.y1 - b.y0)));
        this.cam.tx = (b.x0 + b.x1) / 2; this.cam.ty = (b.y0 + b.y1) / 2; this.cam.tz = z;
        if (instant) { this.cam.x = this.cam.tx; this.cam.y = this.cam.ty; this.cam.z = z; }
    }

    // keep a world point comfortably on screen (used by follow-cam)
    follow(x, y, margin = 0.1) {
        // nothing to do when the whole circuit is already on screen
        const b = this.scene.bounds();
        const a = this.toScreen(b.x0, b.y0), c = this.toScreen(b.x1, b.y1);
        if (a.x >= 0 && a.y >= 0 && c.x <= this.W && c.y <= this.H) return;
        const s = this.toScreen(x, y);
        const mx = this.W * margin, my = this.H * margin;
        if (s.x < mx || s.x > this.W - mx || s.y < my || s.y > this.H - my) {
            this.cam.tx = x; this.cam.ty = y;
        }
    }

    focusOn(x, y, z) {
        this.cam.tx = x; this.cam.ty = y;
        if (z) this.cam.tz = z;
    }

    zoomAt(sx, sy, factor) {
        const c = this.cam;
        this.userTouched = performance.now();
        const nz = Math.max(0.02, Math.min(8, c.tz * factor));
        const w = this.toWorld(sx, sy);
        // keep the world point under the cursor fixed at the target zoom
        c.tx = w.x - (sx - this.W / 2) / nz;
        c.ty = w.y - (sy - this.H / 2) / nz;
        c.tz = nz;
    }

    stepCamera(dt) {
        const c = this.cam;
        if (!this.dragging && (Math.abs(c.vx) > 0.5 || Math.abs(c.vy) > 0.5)) {
            c.tx -= c.vx * dt / c.z; c.ty -= c.vy * dt / c.z;
            c.vx *= Math.exp(-dt * 5); c.vy *= Math.exp(-dt * 5);
        }
        const k = 1 - Math.exp(-dt * 12);
        const moving = Math.abs(c.tx - c.x) * c.z > 0.3 || Math.abs(c.ty - c.y) * c.z > 0.3 || Math.abs(c.tz - c.z) / c.z > 0.002;
        c.x += (c.tx - c.x) * k; c.y += (c.ty - c.y) * k;
        c.z *= Math.pow(c.tz / c.z, k);
        return moving || Math.abs(c.vx) > 0.5 || Math.abs(c.vy) > 0.5;
    }

    pick(sx, sy) {
        const w = this.toWorld(sx, sy);
        const rr = Math.max(R + 4, 10 / this.cam.z);
        let best = null, bd = rr * rr;
        for (const [id, v] of this.scene.vis) {
            const n = this.scene.g.nodes.get(id);
            if (!n || n.t === 'const') continue;
            const dx = v.x - w.x, dy = v.y - w.y;
            const d = dx * dx + dy * dy;
            if (d < bd) { bd = d; best = id; }
        }
        return best;
    }

    // ---- drawing ----------------------------------------------------------------

    draw(t) {
        const ctx = this.ctx, sc = this.scene, g = sc.g, cam = this.cam;
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        ctx.fillStyle = COLORS.bg;
        ctx.fillRect(0, 0, this.W, this.H);
        this.drawGrid(ctx);
        ctx.setTransform(this.dpr * cam.z, 0, 0, this.dpr * cam.z, this.dpr * (this.W / 2 - cam.x * cam.z), this.dpr * (this.H / 2 - cam.y * cam.z));

        const z = cam.z;
        const N = g.nodes.size;
        const detail = z * R;                       // on-screen radius in px
        const tiny = detail < 2.2;
        const view = this.viewRect(60);
        if (this.showCritical && this.critVersion !== sc.version) { this.critical = sc.critical(); this.critVersion = sc.version; }
        const crit = this.showCritical ? this.critical : null;
        const cone = this.cone;
        const focusing = !!cone || this.hl.size > 0;

        // edges
        const edgeAlpha = Math.max(0.12, Math.min(1, 1.6 / Math.sqrt(Math.max(1, N / 400)) * Math.min(1, z * 1.3)));
        const groups = { n: new Path2D(), c: new Path2D(), hn: new Path2D(), hc: new Path2D(), fo: new Path2D(), crit: new Path2D() };
        for (const n of g.nodes.values()) {
            if (n.t !== 'and') continue;
            const v = sc.vis.get(n.id);
            if (!v) continue;
            for (const lit of [n.f0, n.f1]) {
                const u = sc.vis.get(lit >> 1);
                if (!u) continue;
                const x0 = u.x + R, y0 = u.y, x1 = v.x - R, y1 = v.y;
                if (Math.max(x0, x1) < view.x0 || Math.min(x0, x1) > view.x1 || Math.max(y0, y1) < view.y0 || Math.min(y0, y1) > view.y1) continue;
                let key = (lit & 1) ? 'c' : 'n';
                if (cone) {
                    if (cone.fi.has(n.id) && cone.fi.has(lit >> 1)) key = (lit & 1) ? 'hc' : 'hn';
                    else if (cone.fo.has(n.id) && cone.fo.has(lit >> 1)) key = 'fo';
                } else if (crit && crit.has(n.id) && crit.has(lit >> 1) && (sc.level.get(n.id) === (sc.level.get(lit >> 1) || 0) + 1)) key = 'crit';
                const p = groups[key];
                const mx = (x0 + x1) / 2;
                p.moveTo(x0, y0);
                if (tiny) p.lineTo(x1, y1);
                else p.bezierCurveTo(mx, y0, mx, y1, x1, y1);
            }
        }
        ctx.lineWidth = Math.max(0.6, 1.1 / Math.sqrt(z)) ;
        ctx.globalAlpha = focusing ? edgeAlpha * 0.35 : edgeAlpha;
        ctx.strokeStyle = COLORS.edge;
        ctx.stroke(groups.n);
        if (!tiny) ctx.setLineDash([4, 3]);
        ctx.stroke(groups.c);
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        ctx.lineWidth = Math.max(1.2, 2 / Math.sqrt(z));
        ctx.strokeStyle = COLORS.fanin; ctx.stroke(groups.hn);
        if (!tiny) ctx.setLineDash([4, 3]);
        ctx.stroke(groups.hc); ctx.setLineDash([]);
        ctx.strokeStyle = COLORS.fanout; ctx.stroke(groups.fo);
        ctx.strokeStyle = COLORS.critical; ctx.stroke(groups.crit);

        // inversion bubbles (only when visible)
        if (detail > 4.5) {
            ctx.strokeStyle = COLORS.edge; ctx.fillStyle = COLORS.bg; ctx.lineWidth = 1;
            for (const n of g.nodes.values()) {
                if (n.t !== 'and') continue;
                const v = sc.vis.get(n.id);
                if (!v || v.x < view.x0 || v.x > view.x1 || v.y < view.y0 || v.y > view.y1) continue;
                const ins = [n.f0, n.f1].map(l => sc.vis.get(l >> 1));
                [n.f0, n.f1].forEach((l, i) => {
                    if (!(l & 1) || !ins[i]) return;
                    const dy = Math.sign(ins[i].y - v.y) * 2.5;
                    ctx.beginPath(); ctx.arc(v.x - R - 2.5, v.y + dy, 2.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
                });
            }
        }

        // outputs: a short stub to a triangle with the name
        const maxX = (sc.maxLevel + 1) * sc.dx;
        if (!tiny || g.pos.length < 300) {
            ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,179,71,0.45)';
            g.pos.forEach((l, i) => {
                const v = sc.vis.get(l >> 1);
                if (!v) return;
                const yy = v.y + (sc.poOff[i] || 0);
                ctx.beginPath(); ctx.moveTo(v.x + R, v.y);
                if (l & 1) ctx.setLineDash([4, 3]);
                ctx.bezierCurveTo((v.x + maxX) / 2, v.y, (v.x + maxX) / 2, yy, maxX - 8, yy);
                ctx.stroke(); ctx.setLineDash([]);
                ctx.fillStyle = COLORS.po;
                ctx.beginPath(); ctx.moveTo(maxX - 8, yy - 5); ctx.lineTo(maxX, yy); ctx.lineTo(maxX - 8, yy + 5); ctx.fill();
                if (detail > 3.5) {
                    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
                    ctx.fillStyle = 'rgba(255,179,71,0.85)';
                    ctx.fillText(((l & 1) ? '¬' : '') + (g.poNames[i] || `po${i}`), maxX + 5, yy + 3.5);
                }
            });
        }

        // ghosts
        for (const gh of sc.ghosts) {
            const p = (t - gh.t0) / 520;
            ctx.globalAlpha = (1 - p) * 0.9;
            ctx.strokeStyle = gh.kind === 'merge' ? COLORS.divisor : COLORS.doomed;
            ctx.lineWidth = 2;
            ctx.beginPath(); ctx.arc(gh.x, gh.y, R * (1 + p * 0.8), 0, Math.PI * 2); ctx.stroke();
        }
        ctx.globalAlpha = 1;

        // pulses (new nodes)
        for (const pu of sc.pulses) {
            const v = sc.vis.get(pu.id);
            if (!v) continue;
            const p = (t - pu.t0) / 700;
            ctx.globalAlpha = 1 - p;
            ctx.strokeStyle = COLORS.new; ctx.lineWidth = 2 / Math.max(0.6, z);
            ctx.beginPath(); ctx.arc(v.x, v.y, R + p * 26, 0, Math.PI * 2); ctx.stroke();
        }
        ctx.globalAlpha = 1;

        // nodes
        const font = '9px "JetBrains Mono", ui-monospace, monospace';
        for (const n of g.nodes.values()) {
            if (n.t === 'const') continue;
            const v = sc.vis.get(n.id);
            if (!v || v.x < view.x0 || v.x > view.x1 || v.y < view.y0 || v.y > view.y1) continue;
            const hlc = this.hl.get(n.id);
            const inCone = cone && (cone.fi.has(n.id) || cone.fo.has(n.id));
            const dim = (focusing && !hlc && !inCone) ? 0.25 : 1;
            const isCrit = crit && crit.has(n.id);
            let fill = n.t === 'pi' ? COLORS.pi : COLORS.and;
            let stroke = n.t === 'pi' ? COLORS.piStroke : COLORS.andStroke;
            let glow = null;
            if (isCrit) stroke = COLORS.critical;
            if (cone) {
                if (n.id === (this.selected ?? this.hover)) { stroke = COLORS.focus; glow = COLORS.focus; }
                else if (cone.fi.has(n.id)) stroke = COLORS.fanin;
                else if (cone.fo.has(n.id)) stroke = COLORS.fanout;
            }
            if (v.flash) {
                const age = (t - v.flash.t) / 1600;
                const col = v.flash.kind === 'patched' ? COLORS.patched : COLORS.new;
                glow = col; stroke = col;
                ctx.globalAlpha = 1;
                if (age < 1) { ctx.shadowColor = col; ctx.shadowBlur = 18 * (1 - age); }
            }
            if (hlc) {
                const col = COLORS[hlc] || COLORS.focus;
                stroke = col; glow = col;
                if (hlc === 'doomed' || hlc === 'mffc') fill = '#3a1720';
                else if (hlc === 'leaf') fill = '#0f2f42';
                else if (hlc === 'root') fill = '#3d2a12';
                else if (hlc === 'new') fill = '#123526';
                else if (hlc === 'divisor') fill = '#2a1f3d';
            }
            if (glow && !tiny && !v.flash) { ctx.shadowColor = glow; ctx.shadowBlur = 12; }
            ctx.globalAlpha = v.a * dim;
            const r = R * v.s;
            if (tiny) {
                ctx.fillStyle = stroke;
                const s = Math.max(1.4 / z, r * 0.9);
                ctx.fillRect(v.x - s, v.y - s, 2 * s, 2 * s);
            } else if (n.t === 'pi') {
                const nm = n.name.length > 12 ? n.name.slice(0, 11) + '…' : n.name;
                ctx.font = font;
                const w = detail > 3 ? Math.max(26, ctx.measureText(nm).width + 12) : 26;
                ctx.fillStyle = fill; ctx.strokeStyle = stroke; ctx.lineWidth = 1.4;
                roundRect(ctx, v.x - w, v.y - 7, w + R, 14, 7);
                ctx.fill(); ctx.stroke();
                if (detail > 3) {
                    ctx.shadowBlur = 0;
                    ctx.fillStyle = COLORS.piText; ctx.textAlign = 'right';
                    ctx.fillText(nm, v.x + R - 4, v.y + 3); ctx.textAlign = 'left';
                }
            } else {
                ctx.fillStyle = fill; ctx.strokeStyle = stroke; ctx.lineWidth = hlc || glow ? 2.2 : 1.3;
                ctx.beginPath();
                // AND gate glyph: flat back, round front
                ctx.moveTo(v.x - r, v.y - r);
                ctx.lineTo(v.x, v.y - r);
                ctx.arc(v.x, v.y, r, -Math.PI / 2, Math.PI / 2);
                ctx.lineTo(v.x - r, v.y + r);
                ctx.closePath();
                ctx.fill(); ctx.stroke();
                if (detail > 8.5) {
                    ctx.shadowBlur = 0;
                    ctx.font = font; ctx.fillStyle = COLORS.muted; ctx.textAlign = 'center';
                    ctx.fillText(String(n.id), v.x - 1, v.y + 3);
                    ctx.textAlign = 'left';
                }
            }
            ctx.shadowBlur = 0;
        }
        ctx.globalAlpha = 1;

        // particles + floaters
        for (const p of sc.particles) {
            const a = 1 - (t - p.t0) / p.life;
            ctx.globalAlpha = Math.max(0, a);
            ctx.fillStyle = p.color;
            const s = 2.2 / Math.max(0.5, z);
            ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s);
        }
        for (const f of sc.floaters) {
            const p = (t - f.t0) / 1300;
            ctx.globalAlpha = 1 - p * p;
            ctx.font = `bold ${Math.max(11, 15 / Math.max(0.6, z))}px "JetBrains Mono", ui-monospace, monospace`;
            ctx.fillStyle = f.color;
            ctx.textAlign = 'center';
            ctx.fillText(f.text, f.x, f.y - p * 34 / Math.max(0.5, z));
            ctx.textAlign = 'left';
        }
        ctx.globalAlpha = 1;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    viewRect(pad) {
        const a = this.toWorld(-pad, -pad), b = this.toWorld(this.W + pad, this.H + pad);
        return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
    }

    drawGrid(ctx) {
        const c = this.cam;
        let step = 40;
        while (step * c.z < 22) step *= 2;
        while (step * c.z > 90) step /= 2;
        const a = this.toWorld(0, 0);
        ctx.fillStyle = COLORS.grid;
        const x0 = Math.floor(a.x / step) * step, y0 = Math.floor(a.y / step) * step;
        const s = Math.max(1, 1.2);
        for (let x = x0; x < a.x + this.W / c.z + step; x += step) {
            for (let y = y0; y < a.y + this.H / c.z + step; y += step) {
                const p = this.toScreen(x, y);
                ctx.fillRect(p.x, p.y, s, s);
            }
        }
    }
}

function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}
