#!/usr/bin/env python3
"""Compare AND/level counts after each pass between this engine and ABC.

Usage: tests/compare-abc.py <circuit> "<script>"   (ABC binary: $ABC or ../abc/abc)
"""
import json, os, re, subprocess, sys

here = os.path.dirname(os.path.abspath(__file__))
abc = os.environ.get('ABC', os.path.join(here, '..', '..', 'abc', 'abc'))
rc = os.path.join(os.path.dirname(abc), 'abc.rc')
f, script = sys.argv[1], sys.argv[2]
cmds = [c.strip() for c in script.split(';') if c.strip()]
line = f'source {rc}; read {f}; strash; ps; ' + ''.join(f'{c}; ps; ' for c in cmds)
out = subprocess.run([abc, '-c', line], capture_output=True, text=True).stdout
abc_stats = [(int(a), int(l)) for a, l in re.findall(r'and =\s*(\d+)\s+lev =\s*(\d+)', out)]
js = subprocess.run(['node', os.path.join(here, 'run-script.mjs'), f, 'strash; ' + script], capture_output=True, text=True)
if js.returncode:
    print(js.stderr); sys.exit(1)
js_stats = [(int(a), int(l)) for a, l in re.findall(r'"ands":(\d+),"levels":(\d+)', js.stdout)]
eqs = re.findall(r' eq (\S+)', js.stdout)
tot = [0, 0]
for i, name in enumerate(['strash'] + cmds):
    a = abc_stats[i] if i < len(abc_stats) else None
    b = js_stats[i] if i < len(js_stats) else None
    mark = '' if a == b else '   <-- differs'
    print(f'{name:14s} ABC and={a[0] if a else "?":>6} lev={a[1] if a else "?":>4} | JS and={b[0] if b else "?":>6} lev={b[1] if b else "?":>4}  equiv={eqs[i] if i < len(eqs) else "?"}{mark}')
