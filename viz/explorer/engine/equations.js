// Reads circuits typed as equations and turns them into BLIF, gate by gate in
// the order written, so the circuit starts out exactly as naive as the text:
//
//   carry = a&b | cin&(a^b)      operators: ! ~ ' for not, & * · for and,
//   sum   = a ^ b ^ cin          ^ for xor, | + for or, s ? x : y, maj(a,b,c)
//
// Signals that are assigned but never used become outputs (all of them, if
// every one is used somewhere). `#` starts a comment.

export class EquationError extends Error {
    constructor(msg, line) { super(line ? `line ${line}: ${msg}` : msg); this.line = line; }
}

const TOKEN = /\s*(?:([A-Za-z_][\w.[\]$]*)|([01])(?!\w)|(&&?|\|\||[|()!~^*+·?:,']))/y;

function tokenize(s, line) {
    const out = [];
    TOKEN.lastIndex = 0;
    while (TOKEN.lastIndex < s.length) {
        if (!s.slice(TOKEN.lastIndex).trim()) break;
        const at = TOKEN.lastIndex, m = TOKEN.exec(s);
        if (!m) throw new EquationError(`cannot read "${s.slice(at).trim().slice(0, 12)}"`, line);
        out.push(m[1] ? { t: 'id', v: m[1] } : m[2] ? { t: 'const', v: m[2] } : { t: 'op', v: { '&&': '&', '*': '&', '·': '&', '||': '|', '+': '|', '~': '!' }[m[3]] || m[3] });
    }
    return out;
}

function parse(tokens, line) {
    let i = 0;
    const is = (v) => tokens[i] && tokens[i].t === 'op' && tokens[i].v === v;
    const need = (v) => { if (!is(v)) throw new EquationError(tokens[i] ? `expected "${v}" before "${tokens[i].v}"` : `expected "${v}" at the end`, line); i++; };
    const binary = (op, next) => () => { let l = next(); while (is(op)) { i++; l = { op, a: [l, next()] }; } return l; };
    const atom = () => {
        const t = tokens[i];
        if (!t) throw new EquationError('the expression stops early', line);
        i++;
        if (t.t === 'const') return { k: Number(t.v) };
        if (t.t === 'id') {
            if (t.v === 'maj' && is('(')) {
                i++;
                const a = [expr()]; need(','); a.push(expr()); need(','); a.push(expr()); need(')');
                return { op: 'maj', a };
            }
            return { id: t.v };
        }
        if (t.v === '(') { const e = expr(); need(')'); return e; }
        throw new EquationError(`"${t.v}" is not expected here`, line);
    };
    const unary = () => {
        if (is('!')) { i++; return { op: '!', a: [unary()] }; }
        let e = atom();
        while (is("'")) { i++; e = { op: '!', a: [e] }; }
        return e;
    };
    const or = binary('|', binary('^', binary('&', unary)));
    function expr() {
        const c = or();
        if (!is('?')) return c;
        i++;
        const x = expr(); need(':');
        return { op: '?', a: [c, x, expr()] };
    }
    const e = expr();
    if (i < tokens.length) throw new EquationError(`"${tokens[i].v}" is not expected here`, line);
    return e;
}

export function equationsToBlif(text, model = 'equations') {
    const defs = new Map(), used = new Set(), names = [];
    const see = (e) => { if (e.id) { used.add(e.id); if (!names.includes(e.id)) names.push(e.id); } (e.a || []).forEach(see); };
    let rows = [];
    text.split('\n').forEach((raw, n) => raw.replace(/#.*/, '').split(';').forEach(s => { if (s.trim()) rows.push([s, n + 1]); }));
    // a line that starts with an operator, or follows one, continues the last
    rows = rows.reduce((acc, [s, n]) => {
        const last = acc[acc.length - 1];
        if (last && (!/(^|[^=!<>])=/.test(s))) last[0] += ' ' + s; else acc.push([s, n]);
        return acc;
    }, []);
    if (!rows.length) throw new EquationError('nothing to read yet');
    for (const [s, line] of rows) {
        const m = /^\s*([A-Za-z_][\w.[\]$]*)\s*:?=(.*)$/s.exec(s);
        if (!m) throw new EquationError('write it as  name = expression', line);
        if (defs.has(m[1])) throw new EquationError(`${m[1]} is defined twice`, line);
        const e = parse(tokenize(m[2], line), line);
        see(e);
        defs.set(m[1], e);
    }
    const inputs = names.filter(x => !defs.has(x));
    let outputs = [...defs.keys()].filter(x => !used.has(x));
    if (!outputs.length) outputs = [...defs.keys()];
    if (!inputs.length) throw new EquationError('there are no inputs');
    const out = [];
    let k = 0;
    const COVER = { '&': '11 1', '|': '1- 1\n-1 1', '^': '10 1\n01 1', '!': '0 1', '?': '11- 1\n0-1 1', maj: '11- 1\n1-1 1\n-11 1' };
    let own = '';
    const part = () => { let n; do n = `${own}.${++k}`; while (defs.has(n) || used.has(n)); return n; };
    const emit = (e, as) => {
        if (e.id && !as) return e.id;
        const o = as || part();
        if (e.id) out.push(`.names ${e.id} ${o}\n1 1`);
        else if (e.k !== undefined) out.push(`.names ${o}${e.k ? '\n1' : ''}`);
        else { const a = e.a.map(x => emit(x)); out.push(`.names ${a.join(' ')} ${o}\n${COVER[e.op]}`); }
        return o;
    };
    for (const [nm, e] of defs) { own = nm; k = 0; emit(e, nm); }
    return `.model ${model}\n.inputs ${inputs.join(' ')}\n.outputs ${outputs.join(' ')}\n${out.join('\n')}\n.end\n`;
}

// a random function of 4 inputs, as an unsimplified sum of products
export function randomEquation(rand = Math.random) {
    const v = ['a', 'b', 'c', 'd'], cubes = new Set();
    const n = 4 + Math.floor(rand() * 3);
    while (cubes.size < n) {
        const c = v.map(x => { const r = rand(); return r < 0.38 ? x : r < 0.76 ? `!${x}` : ''; }).filter(Boolean);
        if (c.length > 1) cubes.add(c.join('&'));
    }
    return `f = ${[...cubes].join(' | ')}`;
}
