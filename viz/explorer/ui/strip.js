// The nested timeline: one row per level of detail. Each row holds the parts
// of the item selected in the row above it, down to single gates.

import { esc } from './panel.js';

export const LEVELS = ['Passes', 'Changes', 'Choices', 'Gates'];
const KEY = { balance: 'B', rewrite: 'W', refactor: 'F', resub: 'R', fraig: 'G', strash: '' };

export class Strip {
    constructor(el, on) {
        this.el = el;
        this.on = on;          // { pass(i), step(i), beat(i), gate(i), level(d), all() }
        el.innerHTML = LEVELS.map((n, i) => `<div class="srow" data-d="${i + 1}" hidden><button class="lvl" data-level="${i + 1}">${n}</button><div class="cells"></div><div class="cnt"></div></div>`).join('');
        this.rows = [...el.querySelectorAll('.srow')];
        this.cells = this.rows.map(r => r.querySelector('.cells'));
        this.cnt = this.rows.map(r => r.querySelector('.cnt'));
        this.cells[1].innerHTML = '<canvas></canvas>';
        this.cv = this.cells[1].querySelector('canvas');
        this.sig = [];
        el.addEventListener('click', (e) => {
            const l = e.target.closest('[data-level]');
            if (l) { on.level(Number(l.dataset.level)); return; }
            if (e.target.closest('[data-all]')) { on.all(); return; }
            const c = e.target.closest('[data-i]');
            if (c) on[['pass', 'step', 'beat', 'gate'][Number(c.closest('.srow').dataset.d) - 1]](Number(c.dataset.i));
        });
        const at = (e) => {
            const r = this.cv.getBoundingClientRect(), n = this.steps.length;
            return n ? Math.max(0, Math.min(n - 1, Math.floor((e.clientX - r.left) / Math.min(28, r.width / n)))) : null;
        };
        let down = false;
        this.cv.addEventListener('pointerdown', (e) => { down = true; this.cv.setPointerCapture(e.pointerId); const i = at(e); if (i !== null) on.step(i); });
        this.cv.addEventListener('pointermove', (e) => { if (down) { const i = at(e); if (i !== null && i !== this.sel) on.step(i, true); } });
        this.cv.addEventListener('pointerup', () => { down = false; });
        this.steps = [];
        this.sel = -1;
    }

    // chips are rebuilt only when their content changes, so moving the
    // selection stays cheap and transitions survive
    chips(row, html, sel) {
        const c = this.cells[row];
        if (this.sig[row] !== html) { c.innerHTML = html; this.sig[row] = html; }
        for (const x of c.querySelectorAll('.on')) x.classList.remove('on');
        const cur = c.querySelector(`[data-i="${sel}"]`);
        if (cur) {
            cur.classList.add('on');
            const l = cur.offsetLeft, w = cur.offsetWidth;
            if (l < c.scrollLeft + 40) c.scrollLeft = l - 40; else if (l + w > c.scrollLeft + c.clientWidth - 40) c.scrollLeft = l + w - c.clientWidth + 40;
        }
    }

    render({ d, passes, p, queue, steps, s, all, beats, b, gates, gi, theme, whatIf }) {
        this.el.dataset.depth = d;
        this.rows.forEach((r, i) => {
            const lv = i + 1;
            r.hidden = lv > d || (whatIf && lv === 2) ;
            r.classList.toggle('cur', lv === d);
        });
        this.chips(0, passes.map((P, i) => {
            const da = P.before ? P.after.ands - P.before.ands : 0, dl = P.before ? P.after.levels - P.before.levels : 0;
            const m = [da ? `<b class="${da < 0 ? 'good' : 'bad'}">${da < 0 ? '−' + -da : '+' + da}</b>` : '', dl ? `<b class="${dl < 0 ? 'good' : 'bad'}">${dl < 0 ? '↓' + -dl : '↑' + dl}</b>` : ''].join('');
            return `<button class="pass" data-i="${i}">${KEY[P.pass] ? `<u>${KEY[P.pass]}</u>` : ''}<span>${i ? esc(P.cmd) + (P.only ? ' at one gate' : '') : 'loaded'}</span>${m || (i ? '<b class="none">·</b>' : '')}</button>`;
        }).join('') + queue.map(q => `<span class="pass queued">${esc(q)}</span>`).join(''), p);
        this.cnt[0].textContent = '';
        if (d >= 2 && !whatIf) {
            this.steps = steps; this.sel = s; this.theme = theme;
            this.drawSteps();
            this.cnt[1].innerHTML = `${s + 1}/${steps.length} <button data-all class="${all ? 'on' : ''}" title="Also show gates the pass looked at and left alone (A)">all gates</button>`;
        }
        if (d >= 3) {
            this.chips(2, beats.map((x, i) => `<button class="beat ${x.tone || ''}" data-i="${i}">${esc(x.label)}${x.mark ? `<b>${esc(x.mark)}</b>` : ''}</button>`).join(''), b);
            this.cnt[2].textContent = whatIf ? 'what if' : '';
        }
        if (d >= 4) this.chips(3, gates.map((x, i) => `<button class="beat ${x.tone || ''}" data-i="${i}">${esc(x.label)}</button>`).join(''), gi);
    }

    drawSteps() {
        const cv = this.cv, r = cv.getBoundingClientRect(), C = this.theme;
        if (!r.width || !C) return;
        const d = Math.min(2, devicePixelRatio || 1), n = this.steps.length, H = r.height;
        cv.width = r.width * d; cv.height = H * d;
        const ctx = cv.getContext('2d');
        ctx.scale(d, d);
        if (!n) return;
        const w = Math.min(28, r.width / n), gap = w > 5 ? 2 : w > 2.5 ? 1 : 0;
        const max = Math.max(1, ...this.steps.map(x => x.c >= 0 ? Math.abs(x.gain) : 0));
        for (let i = 0; i < n; i++) {
            const x = this.steps[i], on = i === this.sel;
            const h = x.c < 0 ? 4 : 8 + (H - 10) * Math.min(1, Math.abs(x.gain) / Math.max(4, max));
            ctx.fillStyle = on ? C.ink : x.c < 0 ? C.edgeDim : x.gain > 0 ? C.paid : C.soft;
            ctx.globalAlpha = on ? 1 : i > this.sel ? 0.45 : 0.85;
            const bw = Math.max(1, Math.min(w - gap, 26));
            ctx.fillRect(i * w, H - h, bw, h);
        }
        ctx.globalAlpha = 1;
        const x = (this.sel + 0.5) * w;
        if (w < 8) { ctx.fillStyle = C.ink; ctx.beginPath(); ctx.moveTo(x - 5, 0); ctx.lineTo(x + 5, 0); ctx.lineTo(x, 6); ctx.fill(); ctx.fillRect(x - 0.75, 0, 1.5, H); }
    }
}
