// The trade-off map: gates against depth. Every pass is a move on it; faint
// letters show where each pass would take you from here.

export function drawTradeoff(cv, { trail, at, offers, par, focus }, C) {
    const r = cv.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1);
    if (!r.width) return;
    const W = r.width, H = r.height, ctx = cv.getContext('2d');
    cv.width = W * d; cv.height = H * d;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const F = (w, s) => `${w} ${s}px "Barlow Semi Condensed", sans-serif`;
    const pts = [...trail, ...offers.map(o => o.p), ...(par ? [par] : [])];
    if (!pts.length) return;
    let x0 = Math.min(...pts.map(p => p.levels)), x1 = Math.max(...pts.map(p => p.levels)), y0 = Math.min(...pts.map(p => p.ands)), y1 = Math.max(...pts.map(p => p.ands));
    if (x1 - x0 < 2) { x0 -= 1; x1 += 1; }
    if (y1 - y0 < 4) { y0 -= 2; y1 += 2; }
    const L = 34, R = 22, T = 16, B = 34;
    const X = (v) => L + (W - L - R) * (v - x0) / (x1 - x0), Y = (v) => T + (H - T - B) * (1 - (v - y0) / (y1 - y0));
    ctx.strokeStyle = C.edgeDim; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(L - 8, T - 6); ctx.lineTo(L - 8, H - B + 16); ctx.lineTo(W - R + 14, H - B + 16); ctx.stroke();
    ctx.fillStyle = C.soft; ctx.font = F(500, 11.5);
    ctx.textAlign = 'right'; ctx.fillText(y1, L - 12, Y(y1) + 4); ctx.fillText(y0, L - 12, Y(y0) + 4);
    ctx.textAlign = 'center'; ctx.fillText(x0, X(x0), H - 5); ctx.fillText(x1, X(x1), H - 5);
    ctx.fillText('depth', (L + W - R) / 2, H - 5);
    ctx.save(); ctx.translate(10, (T + H - B) / 2); ctx.rotate(-Math.PI / 2); ctx.fillText('gates', 0, 4); ctx.restore();
    if (par) {
        const x = X(par.levels), y = Y(par.ands);
        ctx.strokeStyle = C.late; ctx.lineWidth = 1.6; ctx.strokeRect(x - 5, y - 5, 10, 10);
        ctx.fillStyle = C.late; ctx.font = F(600, 11.5); ctx.textAlign = x > W * 0.6 ? 'right' : 'left'; 
        const met = offers.some(o => o.p.ands === par.ands && o.p.levels === par.levels);
        ctx.fillText('resyn2', x + (x > W * 0.6 ? -10 : 10), y + (met ? 20 : 4));
    }
    ctx.lineJoin = 'round';
    ctx.strokeStyle = C.soft; ctx.lineWidth = 1.5; ctx.globalAlpha = 0.6;
    ctx.beginPath(); trail.forEach((p, i) => i ? ctx.lineTo(X(p.levels), Y(p.ands)) : ctx.moveTo(X(p.levels), Y(p.ands))); ctx.stroke();
    ctx.globalAlpha = 1;
    trail.forEach((p) => { ctx.beginPath(); ctx.arc(X(p.levels), Y(p.ands), 2.6, 0, 7); ctx.fillStyle = C.soft; ctx.fill(); });
    const me = trail[at];
    if (!me) return;
    // offers landing on one spot share it
    const spots = new Map();
    for (const o of offers) {
        if (o.p.ands === me.ands && o.p.levels === me.levels) continue;
        const k = `${o.p.ands},${o.p.levels}`;
        if (!spots.has(k)) spots.set(k, { ...o, key: '' });
        const q = spots.get(k); q.key += o.key; q.hot = q.hot || o.key === focus;
    }
    for (const o of spots.values()) {
        const x = X(o.p.levels), y = Y(o.p.ands);
        ctx.strokeStyle = o.hot ? C.paid : C.edgeDim; ctx.lineWidth = o.hot ? 2.2 : 1.3;
        ctx.setLineDash(o.hot ? [] : [2, 3]); ctx.beginPath(); ctx.moveTo(X(me.levels), Y(me.ands)); ctx.lineTo(x, y); ctx.stroke(); ctx.setLineDash([]);
        ctx.font = F(700, 12.5);
        const w = Math.max(16, ctx.measureText(o.key).width + 8);
        ctx.fillStyle = o.hot ? C.paid : C.gate; ctx.strokeStyle = o.hot ? C.paid : C.gateEdge; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.roundRect(x - w / 2, y - 8, w, 16, 4); ctx.fill(); ctx.stroke();
        ctx.fillStyle = o.hot ? C.paidText : C.ink; ctx.textAlign = 'center'; ctx.fillText(o.key, x, y + 4.5);
    }
    ctx.beginPath(); ctx.arc(X(me.levels), Y(me.ands), 5.5, 0, 7); ctx.fillStyle = C.ink; ctx.fill();
}
