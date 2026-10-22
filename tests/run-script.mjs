// Run a script on a circuit file and print per-pass stats plus an
// equivalence check against the previous pass (used by compare-abc.py).
// Usage: node tests/run-script.mjs <file> "<script>"
import fs from 'node:fs';
import { parseAuto } from '../viz/explorer/engine/io.js';
import { Session, parseScript } from '../viz/explorer/engine/script.js';
import { checkEquiv } from './sim.mjs';
const [file, script] = process.argv.slice(2);
const net = parseAuto(file, new Uint8Array(fs.readFileSync(file)));
const s = new Session(net);
s.run(parseScript(script));
let prev = null;
for (const p of s.passes) {
  const eq = prev ? checkEquiv(prev, s.snaps[p.index]) : 'n/a';
  console.log(p.cmd.padEnd(12), JSON.stringify(p.after), 'visits', p.visits.length, 'commits', p.commits.length, 'eq', eq, `${p.ms.toFixed(0)}ms`);
  prev = s.snaps[p.index];
}
