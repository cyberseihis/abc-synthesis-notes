// Parameterised example circuits, emitted as BLIF text so they go through
// the same reader and `strash` as user files. They are written the way a
// naive front end would (gate by gate, SOP per gate), leaving the usual
// redundancy for the optimisation passes to find.

class Blif {
    constructor(model) {
        this.model = model;
        this.inputs = [];
        this.outputs = [];
        this.lines = [];
        this.n = 0;
    }
    input(name) { this.inputs.push(name); return name; }
    output(name, src) {
        this.outputs.push(name);
        if (src !== name) this.lines.push(`.names ${src} ${name}\n1 1`);
    }
    fresh(p = 't') { return `${p}${this.n++}`; }
    names(ins, cubes, out, outVal = 1) {
        const o = out || this.fresh();
        this.lines.push(`.names ${ins.join(' ')} ${o}\n` + cubes.map(c => `${c} ${outVal}`).join('\n'));
        return o;
    }
    and(a, b, o) { return this.names([a, b], ['11'], o); }
    or(a, b, o) { return this.names([a, b], ['1-', '-1'], o); }
    xor(a, b, o) { return this.names([a, b], ['10', '01'], o); }
    not(a, o) { return this.names([a], ['0'], o); }
    maj(a, b, c, o) { return this.names([a, b, c], ['11-', '1-1', '-11'], o); }
    mux(s, t, e, o) { return this.names([s, t, e], ['11-', '0-1'], o); }
    text() {
        return `.model ${this.model}\n.inputs ${this.inputs.join(' ')}\n.outputs ${this.outputs.join(' ')}\n${this.lines.join('\n')}\n.end\n`;
    }
}

const bus = (b, p, n) => Array.from({ length: n }, (_, i) => b.input(`${p}${i}`));

export const GENERATORS = {
    adder: {
        label: 'Ripple-carry adder',
        params: { bits: 8 },
        build({ bits }) {
            const b = new Blif(`adder${bits}`);
            const a = bus(b, 'a', bits), c = bus(b, 'b', bits);
            let carry = b.input('cin');
            for (let i = 0; i < bits; i++) {
                const s = b.xor(b.xor(a[i], c[i]), carry);
                b.output(`s${i}`, s);
                carry = b.maj(a[i], c[i], carry);
            }
            b.output('cout', carry);
            return b.text();
        },
    },
    multiplier: {
        label: 'Array multiplier',
        params: { bits: 4 },
        build({ bits }) {
            const b = new Blif(`mult${bits}`);
            const x = bus(b, 'x', bits), y = bus(b, 'y', bits);
            // partial products summed row by row with ripple adders
            let acc = Array.from({ length: 2 * bits }, () => null);
            for (let i = 0; i < bits; i++) {
                let carry = null;
                for (let j = 0; j < bits; j++) {
                    const pp = b.and(x[j], y[i]);
                    const k = i + j;
                    if (acc[k] === null && carry === null) { acc[k] = pp; continue; }
                    if (acc[k] === null) { acc[k] = b.xor(pp, carry); carry = b.and(pp, carry); continue; }
                    if (carry === null) { const s = b.xor(acc[k], pp); carry = b.and(acc[k], pp); acc[k] = s; continue; }
                    const s = b.xor(b.xor(acc[k], pp), carry);
                    carry = b.maj(acc[k], pp, carry);
                    acc[k] = s;
                }
                let k = i + bits;
                while (carry !== null) {
                    if (acc[k] === null) { acc[k] = carry; carry = null; }
                    else { const s = b.xor(acc[k], carry); carry = b.and(acc[k], carry); acc[k] = s; k++; }
                }
            }
            acc.forEach((s, i) => b.output(`p${i}`, s === null ? b.names([], [], null) : s));
            return b.text();
        },
    },
    comparator: {
        label: 'Magnitude comparator (a < b)',
        params: { bits: 8 },
        build({ bits }) {
            const b = new Blif(`cmp${bits}`);
            const a = bus(b, 'a', bits), c = bus(b, 'b', bits);
            // MSB-first: lt = (~a&b) | (eq & lt_lower)
            let lt = null;
            for (let i = 0; i < bits; i++) {
                const less = b.names([a[i], c[i]], ['01']);
                const eq = b.names([a[i], c[i]], ['00', '11']);
                lt = lt === null ? less : b.or(less, b.and(eq, lt));
            }
            b.output('lt', lt);
            return b.text();
        },
    },
    parity: {
        label: 'Parity (XOR chain)',
        params: { bits: 16 },
        build({ bits }) {
            const b = new Blif(`parity${bits}`);
            const x = bus(b, 'x', bits);
            let p = x[0];
            for (let i = 1; i < bits; i++) p = b.xor(p, x[i]);
            b.output('p', p);
            return b.text();
        },
    },
    muxtree: {
        label: 'Multiplexer tree',
        params: { sel: 3 },
        build({ sel }) {
            const b = new Blif(`mux${1 << sel}`);
            const d = bus(b, 'd', 1 << sel), s = bus(b, 's', sel);
            let layer = d;
            for (let k = 0; k < sel; k++) {
                const next = [];
                for (let i = 0; i < layer.length; i += 2) next.push(b.mux(s[k], layer[i + 1], layer[i]));
                layer = next;
            }
            b.output('y', layer[0]);
            return b.text();
        },
    },
    majority: {
        label: 'Majority vote (popcount ≥ n/2)',
        params: { bits: 7 },
        build({ bits }) {
            const b = new Blif(`maj${bits}`);
            const x = bus(b, 'x', bits);
            // counter built from full/half adders, then a threshold compare
            let cols = [x.slice()];
            const out = [];
            for (let w = 0; cols[w] && cols[w].length; w++) {
                let col = cols[w];
                while (col.length > 1) {
                    if (!cols[w + 1]) cols[w + 1] = [];
                    if (col.length >= 3) {
                        const [p, q, r] = col.splice(0, 3);
                        col.push(b.xor(b.xor(p, q), r));
                        cols[w + 1].push(b.maj(p, q, r));
                    } else {
                        const [p, q] = col.splice(0, 2);
                        col.push(b.xor(p, q));
                        cols[w + 1].push(b.and(p, q));
                    }
                }
                out.push(col[0]);
            }
            // count >= ceil(bits/2), LSB first: ge_i = c_i & ge (threshold bit 1)
            // or c_i | ge (threshold bit 0); null stands for constant 1
            const th = Math.ceil(bits / 2);
            let ge = null;
            for (let i = 0; i < out.length; i++) {
                const tb = (th >> i) & 1;
                if (tb) ge = ge === null ? out[i] : b.and(out[i], ge);
                else if (ge !== null) ge = b.or(out[i], ge);
            }
            b.output('m', ge === null ? b.names([], [''], null) : ge);
            return b.text();
        },
    },
    decoder: {
        label: 'Decoder (n -> 2^n)',
        params: { bits: 3 },
        build({ bits }) {
            const b = new Blif(`dec${bits}`);
            const x = bus(b, 'x', bits);
            for (let m = 0; m < (1 << bits); m++) {
                const cube = x.map((_, i) => ((m >> i) & 1 ? '1' : '0')).join('');
                b.output(`y${m}`, b.names(x, [cube]));
            }
            return b.text();
        },
    },
    alu: {
        label: 'Small ALU (add/and/or/xor)',
        params: { bits: 4 },
        build({ bits }) {
            const b = new Blif(`alu${bits}`);
            const a = bus(b, 'a', bits), c = bus(b, 'b', bits), op = bus(b, 'op', 2);
            let carry = b.names([], [], null);
            for (let i = 0; i < bits; i++) {
                const x = b.xor(a[i], c[i]);
                const sum = b.xor(x, carry);
                carry = b.maj(a[i], c[i], carry);
                const an = b.and(a[i], c[i]), o = b.or(a[i], c[i]);
                const lo = b.mux(op[0], an, sum);
                const hi = b.mux(op[0], x, o);
                b.output(`y${i}`, b.mux(op[1], hi, lo));
            }
            return b.text();
        },
    },
};

export function generate(kind, params) {
    const g = GENERATORS[kind];
    if (!g) throw new Error(`unknown generator ${kind}`);
    return { name: `${kind}.blif`, text: g.build({ ...g.params, ...params }) };
}
