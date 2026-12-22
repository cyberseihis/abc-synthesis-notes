// The panel on the right: what is happening, in words, with the evidence.
// Text comes from story.js with node references as [[12]] / [[~12]]; here
// they become names you can point at.

import { mix, short } from './stage.js';

export const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function refs(text, g) {
    return esc(text).replace(/\[\[(~?)(\d+)\]\]/g, (_, inv, id) => `<span class="ref${inv ? ' inv' : ''}" data-n="${id}">${esc(short(g.name(+id), 14))}</span>`)
        .replace(/`([^`]+)`/g, '<code>$1</code>');
}

const GATE = 'M1.5 1.5H8a6.5 6.5 0 0 1 0 13H1.5z';
const gateIcon = (cls, title) => `<svg class="gi ${cls}" viewBox="0 0 16 16"><title>${title}</title><path d="${GATE}"/>${cls === 'freed' ? '<path class="x" d="M5 5l5 6M10 5l-5 6"/>' : cls === 'new' ? '<path class="p" d="M7.2 4.8v6.4M4 8h6.4"/>' : ''}</svg>`;

export const kbd = (k) => `<kbd>${k}</kbd>`;

// ---- pieces ---------------------------------------------------------------------

function tally(saved, gates, upTo = gates.length - 1) {
    const cost = gates.map((q, i) => ({ st: i > upTo ? 'wait' : q.st })), paid = cost.filter(c => c.st === 'new' || c.st === 'keep').length;
    const net = saved - paid, done = upTo >= gates.length - 1;
    const T = { new: 'new gate', keep: 'kept, but would have been freed', reuse: 'already there, free', wait: 'not counted yet' };
    return `<div class="tally">
      <div class="row"><span class="lab">frees</span><span class="icons">${gateIcon('freed', 'freed').repeat(Math.min(saved, 28))}</span><b>${saved}</b></div>
      <div class="row"><span class="lab">pays</span><span class="icons">${cost.slice(0, 28).map(c => gateIcon(c.st, T[c.st])).join('') || '<i>nothing</i>'}</span><b>${paid}</b></div>
      <div class="net ${net > 0 ? 'good' : net < 0 ? 'bad' : ''}">${done ? (net > 0 ? `saves ${net}` : net === 0 ? 'breaks even' : `adds ${-net}`) : `${net >= 0 ? `${net} left to spend` : `${-net} over budget`}`}</div></div>`;
}

function candidates(beat, pick) {
    if (beat.cands.length < 2) return '';
    return `<div class="sub">Library circuits <span class="hint">${kbd('Tab')} to flip through</span></div><div class="cands">${beat.cands.map((c, i) =>
        `<button data-pick="${i}" class="cand ${i === pick ? 'on' : ''} ${c.ok ? (c.gain > 0 ? 'good' : 'zero') : 'no'}" title="${c.ok ? 'fits' : esc(c.why)}">${c.gain === null ? '×' : c.gain > 0 ? '−' + c.gain : c.gain === 0 ? '0' : '+' + -c.gain}</button>`).join('')}</div>`;
}

function outcomeBars(list) {
    const max = Math.max(...list.map(x => x[1]), 1);
    return `<div class="outs">${list.slice(0, 7).map(([t, n]) => `<div><span>${esc(t)}</span><i style="width:${Math.max(2, 100 * n / max)}%"></i><b>${n}</b></div>`).join('')}</div>`;
}

export class Panel {
    constructor(el, on) {
        this.el = el;
        this.on = on;           // { node(id|null), env(leafValues|null), pick(i) }
        this.widgets = [];
        el.addEventListener('pointerover', (e) => { const r = e.target.closest('[data-n]'); on.node(r ? Number(r.dataset.n) : null); });
        el.addEventListener('pointerleave', () => { on.node(null); });
        el.addEventListener('click', (e) => { const b = e.target.closest('[data-pick]'); if (b) on.pick(Number(b.dataset.pick)); });
    }

    show(html, sections = [], g = null, theme = null) {
        this.widgets = [];
        let body = html;
        sections.forEach((s, i) => { body += this.section(s, g, i); });
        this.el.innerHTML = body;
        this.el.scrollTop = 0;
        for (const w of this.widgets) w.attach(this.el.querySelector(`[data-w="${w.i}"]`), theme);
    }

    section(s, g, i) {
        switch (s.t) {
            case 'formula': return `<div class="formulas">${s.rows.map(r => `<div class="${r.hot ? 'hot' : ''}"><span>${refs(r.l, g)}</span><em>=</em><p>${refs(r.f, g)}</p></div>`).join('')}</div>`;
            case 'tally': return tally(s.saved, s.gates, s.upTo);
            case 'cands': return candidates(s.beat, s.pick);
            case 'outs': return `<div class="sub">${esc(s.title)}</div>${outcomeBars(s.list)}`;
            case 'queue': {
                const max = Math.max(1, ...s.items.map(x => x.level));
                return `<div class="sub">Ready at level</div><div class="queue">${s.items.slice().reverse().map(x => `<div class="${x.st}"><span>${x.g === undefined ? refs(`[[${x.lit & 1 ? '~' : ''}${x.lit >> 1}]]`, g) : `pair ${x.g + 1}`}</span><i style="width:${8 + 78 * x.level / max}%"></i><b>${x.level}</b></div>`).join('')}</div>`;
            }
            case 'cex': return `<div class="sub">The input that tells them apart</div><div class="cex">${s.vals.map(([id, v]) => `<span>${refs(`[[${id}]]`, g)} <b class="v${v}">${v}</b></span>`).join('')}</div>`;
            case 'tt': this.widgets.push(new TruthTable(i, s, this.on.env, g)); return `<div class="sub">All ${s.bits.length} input combinations <span class="hint">point at one to try it</span></div><div data-w="${i}" class="tt"><canvas></canvas><div class="read"></div></div>`;
            case 'waves': this.widgets.push(new Waves(i, s, g, this.on)); return `<div class="waves" data-w="${i}"><div class="wrow root"><span>${refs(s.target.l, g)}</span><canvas></canvas></div>${s.rows.map(r => `<div class="wrow" ${r.id ? `data-n="${r.id}"` : ''}><span>${refs(r.l, g)}</span><canvas></canvas></div>`).join('')}${s.more ? `<div class="hint">and ${s.more} more</div>` : ''}${s.note ? `<div class="hint">${esc(s.note)}</div>` : ''}</div>`;
            default: return '';
        }
    }
}

// every input combination as a cell; the lens plays the one under the pointer
class TruthTable {
    constructor(i, s, env, g) { Object.assign(this, { i, s, env, g }); this.k = s.vars.length; this.pin = null; }
    attach(el, C) {
        const cv = el.querySelector('canvas'), n = this.s.bits.length;
        const cols = 1 << Math.min(this.k, this.k <= 6 ? Math.max(3, Math.ceil(this.k / 2) + 1) : Math.ceil(this.k / 2)), rows = n / cols;
        const w = el.clientWidth || 300, cell = Math.max(3, Math.min(30, Math.floor(w / cols)));
        const d = Math.min(2, devicePixelRatio || 1);
        Object.assign(this, { cv, cols, rows, cell, C, d, read: el.querySelector('.read') });
        cv.width = cols * cell * d; cv.height = rows * cell * d;
        cv.style.width = `${cols * cell}px`; cv.style.height = `${rows * cell}px`;
        this.paint(null);
        const at = (e) => { const r = cv.getBoundingClientRect(); const x = Math.floor((e.clientX - r.left) / cell), y = Math.floor((e.clientY - r.top) / cell); return x >= 0 && y >= 0 && x < cols && y < rows ? y * cols + x : null; };
        cv.addEventListener('pointermove', (e) => this.set(at(e)));
        cv.addEventListener('pointerleave', () => this.set(this.pin));
        cv.addEventListener('click', (e) => { const m = at(e); this.pin = this.pin === m ? null : m; this.set(this.pin); });
    }
    set(m) {
        if (m === this.m) return;
        this.m = m;
        this.paint(m);
        if (m === null || m === undefined) { this.read.innerHTML = ''; this.env(null); return; }
        this.env(new Map(this.s.vars.map((v, i) => [v, (m >> i) & 1])));
        this.read.innerHTML = this.s.vars.map((v, i) => `${refs(`[[${v}]]`, this.g)}<b class="v${(m >> i) & 1}">${(m >> i) & 1}</b>`).join(' ') + ` <em>→</em> <b class="v${this.s.bits[m]}">${this.s.bits[m]}</b>`;
    }
    paint(m) {
        const { cv, cols, cell, C, d, s } = this, ctx = cv.getContext('2d');
        ctx.setTransform(d, 0, 0, d, 0, 0);
        ctx.clearRect(0, 0, cv.width, cv.height);
        const g = cell > 8 ? 2 : cell > 4 ? 1 : 0;
        for (let i = 0; i < s.bits.length; i++) {
            const x = (i % cols) * cell, y = Math.floor(i / cols) * cell, on = s.bits[i] === '1';
            ctx.fillStyle = on ? C.ink : C.wireDim;
            ctx.beginPath(); ctx.roundRect(x, y, cell - g, cell - g, cell > 12 ? 3 : 0); ctx.fill();
            if (cell > 17) { ctx.fillStyle = on ? C.bg : C.soft; ctx.font = '600 12px "Barlow Semi Condensed", sans-serif'; ctx.textAlign = 'center'; ctx.fillText(s.bits[i], x + (cell - g) / 2, y + (cell - g) / 2 + 4); }
        }
        if (m !== null && m !== undefined) { ctx.strokeStyle = C.on; ctx.lineWidth = 3; ctx.strokeRect((m % cols) * cell - 0.5, Math.floor(m / cols) * cell - 0.5, cell - g + 1, cell - g + 1); }
    }
}

// value patterns as traces, like a logic analyser; mismatches are marked
class Waves {
    constructor(i, s, g, on) { Object.assign(this, { i, s, g, on }); }
    attach(el, C) {
        const cvs = el.querySelectorAll('canvas'), bits = [this.s.target, ...this.s.rows];
        const n = Math.min(256, this.s.target.bits.length), d = Math.min(2, devicePixelRatio || 1);
        cvs.forEach((cv, r) => {
            const w = cv.clientWidth || 220, h = 20, b = bits[r].bits, t = this.s.target.bits;
            cv.width = w * d; cv.height = h * d;
            const ctx = cv.getContext('2d'), x = (i) => 1 + (w - 2) * i / n;
            ctx.scale(d, d);
            if (r && bits[r].diff) { ctx.fillStyle = mix(C.freed, C.bg, 0.55); for (let i = 0; i < n; i++) if (b[i] !== t[i]) ctx.fillRect(x(i), 0, Math.max(1, (w - 2) / n), h); }
            const c = r === 0 ? C.ink : C.helper;
            ctx.fillStyle = mix(c, C.bg, 0.72);
            for (let i = 0; i < n; i++) if (b[i] === '1') ctx.fillRect(x(i), 3, (w - 2) / n + 0.3, h - 6);
            ctx.strokeStyle = c; ctx.lineWidth = 1.5; ctx.beginPath();
            for (let i = 0; i < n; i++) { const y = b[i] === '1' ? 3 : h - 3; i ? ctx.lineTo(x(i), y) : ctx.moveTo(x(i), y); ctx.lineTo(x(i + 1), y); }
            ctx.stroke();
        });
    }
}
