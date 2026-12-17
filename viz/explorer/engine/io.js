// Readers for AIGER (.aag ASCII and .aig binary), BLIF and ISCAS BENCH, and
// writers for AIGER. Everything is read into a "logic network" first; the
// `strash` pass turns that into an AIG, so loading is visible in the trace.
//
// Network: { model, kind, inputs:[name], outputs:[{name, src}], latches:
//   [{name, next, init}], nodes: Map name -> {name, fanins:[name], cubes:[str],
//   outVal:0|1} }  (cubes use BLIF notation: '1', '0', '-')

export function parseAuto(name, data) {
    const lower = (name || '').toLowerCase();
    const bytes = data instanceof Uint8Array ? data : new TextEncoder().encode(data);
    const head = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 4)));
    if (head.startsWith('aig ') || head.startsWith('aag ') || lower.endsWith('.aig') || lower.endsWith('.aag')) {
        return parseAiger(bytes, name);
    }
    const text = new TextDecoder().decode(bytes);
    if (lower.endsWith('.bench') || /^\s*(INPUT|OUTPUT)\s*\(/mi.test(text) && !/^\s*\.model/m.test(text)) {
        return parseBench(text, name);
    }
    return parseBlif(text, name);
}

function baseName(name) {
    return (name || 'top').replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '') || 'top';
}

// ---- AIGER ------------------------------------------------------------------

export function parseAiger(bytes, fileName) {
    let pos = 0;
    const readLine = () => {
        let end = pos;
        while (end < bytes.length && bytes[end] !== 10) end++;
        const s = new TextDecoder().decode(bytes.subarray(pos, end));
        pos = Math.min(end + 1, bytes.length);
        return s.replace(/\r$/, '');
    };
    const header = readLine().trim().split(/\s+/);
    const fmt = header[0];
    if (fmt !== 'aag' && fmt !== 'aig') throw new Error('not an AIGER file (bad header)');
    const [M, I, L, O, A] = header.slice(1, 6).map(Number);
    const B = Number(header[6] || 0), C = Number(header[7] || 0);
    if ([M, I, L, O, A].some(x => !Number.isInteger(x) || x < 0)) throw new Error('bad AIGER header');
    const inputs = [], latches = [], outputs = [], ands = [];
    const binary = fmt === 'aig';
    for (let i = 0; i < I; i++) inputs.push(binary ? 2 * (i + 1) : Number(readLine().trim()));
    for (let i = 0; i < L; i++) {
        const parts = readLine().trim().split(/\s+/).map(Number);
        if (binary) latches.push({ lit: 2 * (I + i + 1), next: parts[0], init: parts.length > 1 ? parts[1] : 0 });
        else latches.push({ lit: parts[0], next: parts[1], init: parts.length > 2 ? parts[2] : 0 });
    }
    for (let i = 0; i < O + B; i++) outputs.push(Number(readLine().trim()));
    for (let i = 0; i < C; i++) readLine(); // constraints ignored
    if (binary) {
        const readDelta = () => {
            let x = 0, sh = 0, b;
            do {
                if (pos >= bytes.length) throw new Error('truncated AIGER binary section');
                b = bytes[pos++];
                x += (b & 0x7f) * Math.pow(2, sh);
                sh += 7;
            } while (b & 0x80);
            return x;
        };
        for (let i = 0; i < A; i++) {
            const lhs = 2 * (I + L + i + 1);
            const d0 = readDelta(), d1 = readDelta();
            const r0 = lhs - d0, r1 = r0 - d1;
            ands.push([lhs, r0, r1]);
        }
    } else {
        for (let i = 0; i < A; i++) ands.push(readLine().trim().split(/\s+/).map(Number));
    }
    // symbols
    const inNames = [], latchNames = [], outNames = [];
    let modelComment = null;
    while (pos < bytes.length) {
        const line = readLine();
        if (line === 'c') {
            const rest = new TextDecoder().decode(bytes.subarray(pos)).trim().split('\n')[0];
            if (rest) modelComment = rest.trim();
            break;
        }
        const m = /^([ilo])(\d+) (.*)$/.exec(line);
        if (!m) continue;
        const idx = Number(m[2]);
        if (m[1] === 'i') inNames[idx] = m[3];
        else if (m[1] === 'l') latchNames[idx] = m[3];
        else outNames[idx] = m[3];
    }
    // build the network: one node per AND, inverters as 1-input nodes
    const nodes = new Map();
    const varName = new Map();
    varName.set(0, null);
    inputs.forEach((l, i) => varName.set(l >> 1, inNames[i] || `pi${i}`));
    latches.forEach((lt, i) => varName.set(lt.lit >> 1, latchNames[i] || `lo${i}`));
    for (const [lhs] of ands) varName.set(lhs >> 1, `n${lhs >> 1}`);
    const constName = (v) => {
        const nm = v ? '$true' : '$false';
        if (!nodes.has(nm)) nodes.set(nm, { name: nm, fanins: [], cubes: v ? [''] : [], outVal: 1 });
        return nm;
    };
    const litRef = (l) => {
        if (l <= 1) return { name: constName(l), c: 0 };
        const nm = varName.get(l >> 1);
        if (nm === undefined) throw new Error(`AIGER literal ${l} is undefined`);
        return { name: nm, c: l & 1 };
    };
    for (const [lhs, r0, r1] of ands) {
        const a = litRef(r0), b = litRef(r1);
        nodes.set(`n${lhs >> 1}`, { name: `n${lhs >> 1}`, fanins: [a.name, b.name], cubes: [(a.c ? '0' : '1') + (b.c ? '0' : '1')], outVal: 1, aig: true });
    }
    const sigFor = (l, hint) => {
        const r = litRef(l);
        if (!r.c) return r.name;
        const nm = `${hint}_inv`;
        nodes.set(nm, { name: nm, fanins: [r.name], cubes: ['0'], outVal: 1, aig: true });
        return nm;
    };
    const outList = outputs.map((l, i) => ({ name: outNames[i] || `po${i}`, src: sigFor(l, `$po${i}`) }));
    // init: 0, 1, or the latch's own literal (= uninitialized, stored as 2)
    const latchList = latches.map((lt, i) => ({ name: varName.get(lt.lit >> 1), next: sigFor(lt.next, `$li${i}`), init: lt.init === 0 ? 0 : lt.init === 1 ? 1 : 2 }));
    return {
        model: modelComment || baseName(fileName),
        kind: fmt === 'aag' ? 'AIGER (ascii)' : 'AIGER (binary)',
        inputs: inputs.map(l => varName.get(l >> 1)),
        outputs: outList,
        latches: latchList,
        nodes,
    };
}

// Write a compacted snapshot (see Aig.compact) as AIGER.
export function writeAiger(snap, binary = false) {
    const nCi = snap.piNames.length, nL = snap.nLatches || 0, nPi = nCi - nL;
    const nPo = snap.pos.length - nL;
    const A = snap.ands.length / 2;
    const M = nCi + A;
    const head = `${binary ? 'aig' : 'aag'} ${M} ${nPi} ${nL} ${nPo} ${A}\n`;
    // snapshot ids: 0 const, 1..nCi CIs, then ANDs in topological order —
    // exactly AIGER's variable numbering.
    let txt = head;
    if (!binary) for (let i = 0; i < nPi; i++) txt += `${2 * (i + 1)}\n`;
    for (let i = 0; i < nL; i++) {
        const next = snap.pos[nPo + i];
        const init = snap.latchInit && snap.latchInit[i] !== undefined ? snap.latchInit[i] : 0;
        const initStr = init ? ` ${init === 1 ? 1 : 2 * (nPi + i + 1)}` : '';
        txt += binary ? `${next}${initStr}\n` : `${2 * (nPi + i + 1)} ${next}${initStr}\n`;
    }
    for (let i = 0; i < nPo; i++) txt += `${snap.pos[i]}\n`;
    const chunks = [];
    if (binary) {
        chunks.push(new TextEncoder().encode(txt));
        const bytes = [];
        const enc = (x) => { while (x >= 0x80) { bytes.push((x & 0x7f) | 0x80); x = Math.floor(x / 128); } bytes.push(x); };
        for (let i = 0; i < A; i++) {
            const lhs = 2 * (nCi + 1 + i);
            const r0 = Math.max(snap.ands[2 * i], snap.ands[2 * i + 1]);
            const r1 = Math.min(snap.ands[2 * i], snap.ands[2 * i + 1]);
            enc(lhs - r0); enc(r0 - r1);
        }
        chunks.push(new Uint8Array(bytes));
        txt = '';
    } else {
        for (let i = 0; i < A; i++) {
            const lhs = 2 * (nCi + 1 + i);
            const r0 = Math.max(snap.ands[2 * i], snap.ands[2 * i + 1]);
            const r1 = Math.min(snap.ands[2 * i], snap.ands[2 * i + 1]);
            txt += `${lhs} ${r0} ${r1}\n`;
        }
    }
    let sym = '';
    for (let i = 0; i < nPi; i++) if (snap.piNames[i]) sym += `i${i} ${snap.piNames[i]}\n`;
    for (let i = 0; i < nL; i++) if (snap.piNames[nPi + i]) sym += `l${i} ${snap.piNames[nPi + i]}\n`;
    for (let i = 0; i < nPo; i++) if (snap.poNames[i]) sym += `o${i} ${snap.poNames[i]}\n`;
    sym += `c\n${snap.model || 'top'}\n`;
    if (binary) {
        chunks.push(new TextEncoder().encode(sym));
        const total = chunks.reduce((s, c) => s + c.length, 0);
        const out = new Uint8Array(total);
        let o = 0;
        for (const c of chunks) { out.set(c, o); o += c.length; }
        return out;
    }
    return txt + sym;
}

// ---- BLIF ---------------------------------------------------------------------

export function parseBlif(text, fileName) {
    const lines = [];
    let acc = '';
    for (let raw of text.split(/\r?\n/)) {
        raw = raw.replace(/#.*$/, '');
        if (raw.endsWith('\\')) { acc += raw.slice(0, -1) + ' '; continue; }
        acc += raw;
        if (acc.trim()) lines.push(acc.trim());
        acc = '';
    }
    if (acc.trim()) lines.push(acc.trim());
    let model = baseName(fileName);
    const inputs = [], outputNames = [], latches = [];
    const nodes = new Map();
    let cur = null;
    let seenModel = false;
    for (const line of lines) {
        if (line.startsWith('.')) {
            cur = null;
            const tok = line.split(/\s+/);
            const kw = tok[0];
            if (kw === '.model') {
                if (seenModel) break;   // only the first model
                seenModel = true;
                if (tok[1]) model = tok[1];
            } else if (kw === '.inputs') inputs.push(...tok.slice(1));
            else if (kw === '.outputs') outputNames.push(...tok.slice(1));
            else if (kw === '.names') {
                const sigs = tok.slice(1);
                if (sigs.length === 0) throw new Error('.names with no signals');
                const out = sigs[sigs.length - 1];
                if (nodes.has(out)) throw new Error(`signal "${out}" is defined twice`);
                cur = { name: out, fanins: sigs.slice(0, -1), cubes: [], outVal: 1 };
                nodes.set(out, cur);
            } else if (kw === '.latch') {
                // BLIF init values: 0, 1, 2 (don't care), 3 (unknown)
                const init = tok.length >= 4 ? Number(tok[tok.length - 1]) : 3;
                latches.push({ name: tok[2], next: tok[1], init: init === 0 ? 0 : init === 1 ? 1 : 2 });
            } else if (kw === '.end') break;
            else if (kw === '.exdc') break;
            else if (kw === '.subckt' || kw === '.gate' || kw === '.mlatch') {
                throw new Error(`${kw} is not supported (flatten the design first, e.g. with yosys or ABC)`);
            }
            // other directives (.default_input_arrival, .clock, ...) are ignored
            continue;
        }
        if (!cur) continue;
        const parts = line.split(/\s+/);
        if (cur.fanins.length === 0) {
            // constant node: single column with the output value
            if (parts[0] === '1') cur.cubes.push('');
            else if (parts[0] === '0') { cur.outVal = 0; cur.cubes.push(''); }
            continue;
        }
        if (parts.length !== 2 || parts[0].length !== cur.fanins.length) throw new Error(`bad cube "${line}" for ${cur.name}`);
        cur.cubes.push(parts[0]);
        cur.outVal = parts[1] === '0' ? 0 : 1;
    }
    for (const n of nodes.values()) {
        // ".names x" + "0" means constant 0 (complement of the empty cover)
        if (n.fanins.length === 0 && n.outVal === 0) { n.cubes = []; n.outVal = 1; }
    }
    return {
        model, kind: 'BLIF', inputs,
        outputs: outputNames.map(n => ({ name: n, src: n })),
        latches, nodes,
    };
}

// ---- BENCH ------------------------------------------------------------------

export function parseBench(text, fileName) {
    const inputs = [], outputNames = [], latches = [];
    const nodes = new Map();
    let tmp = 0;
    const add = (name, fanins, cubes, outVal) => {
        if (nodes.has(name)) throw new Error(`signal "${name}" is defined twice`);
        nodes.set(name, { name, fanins, cubes, outVal });
    };
    const xor2 = (name, a, b, outVal) => add(name, [a, b], ['01', '10'], outVal);
    for (let raw of text.split(/\r?\n/)) {
        const line = raw.replace(/#.*$/, '').trim();
        if (!line) continue;
        let m;
        if ((m = /^INPUT\s*\(\s*([^)\s]+)\s*\)$/i.exec(line))) { inputs.push(m[1]); continue; }
        if ((m = /^OUTPUT\s*\(\s*([^)\s]+)\s*\)$/i.exec(line))) { outputNames.push(m[1]); continue; }
        m = /^([^=\s]+)\s*=\s*([A-Za-z_0-9]+)\s*\(([^)]*)\)$/.exec(line);
        if (!m) throw new Error(`cannot parse BENCH line "${line}"`);
        const out = m[1], gate = m[2].toUpperCase();
        const ins = m[3].split(',').map(s => s.trim()).filter(Boolean);
        const n = ins.length;
        switch (gate) {
            case 'AND': add(out, ins, ['1'.repeat(n)], 1); break;
            case 'NAND': add(out, ins, ['1'.repeat(n)], 0); break;
            case 'OR': add(out, ins, ins.map((_, i) => '-'.repeat(i) + '1' + '-'.repeat(n - i - 1)), 1); break;
            case 'NOR': add(out, ins, ins.map((_, i) => '-'.repeat(i) + '1' + '-'.repeat(n - i - 1)), 0); break;
            case 'NOT': case 'INV': add(out, ins, ['0'], 1); break;
            case 'BUF': case 'BUFF': add(out, ins, ['1'], 1); break;
            case 'XOR': case 'XNOR': {
                let prev = ins[0];
                for (let i = 1; i < n; i++) {
                    const last = i === n - 1;
                    const nm = last ? out : `${out}$x${tmp++}`;
                    xor2(nm, prev, ins[i], last && gate === 'XNOR' ? 0 : 1);
                    prev = nm;
                }
                break;
            }
            case 'DFF': latches.push({ name: out, next: ins[0], init: 0 }); break;
            case 'VDD': add(out, [], [''], 1); break;
            case 'GND': add(out, [], [], 1); break;
            default: throw new Error(`unsupported BENCH gate ${gate}`);
        }
    }
    return {
        model: baseName(fileName), kind: 'BENCH', inputs,
        outputs: outputNames.map(nm => ({ name: nm, src: nm })),
        latches, nodes,
    };
}

export function networkStats(net) {
    let lits = 0;
    for (const n of net.nodes.values()) for (const c of n.cubes) for (const ch of c) if (ch !== '-') lits++;
    return { inputs: net.inputs.length, outputs: net.outputs.length, latches: net.latches.length, nodes: net.nodes.size, sopLits: lits };
}
