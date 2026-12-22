# ABC synthesis notes

Notes, worked examples and interactive tools for understanding the logic
optimisation passes of [ABC](https://github.com/berkeley-abc/abc).

* [`abc-synthesis-commands.md`](abc-synthesis-commands.md) — a source-level
  walkthrough of the commands real flows use: what each one does, how, and
  where in ABC's source.
* [`abc-synthesis-walkthroughs.md`](abc-synthesis-walkthroughs.md) — the same
  passes on small example circuits (`examples/`), step by step, with traces
  from a patched ABC (`patches/abc-trace.diff`, `scripts/run-all-traces.sh`).
* [`viz/index.html`](viz/index.html) — hand-made animated walkthroughs of the
  primitives (cuts, MFFC, NPN, ...) and of each operator on those examples.
* [`viz/explorer.html`](viz/explorer.html) — **ABC Lab**: a playground for the
  passes. Open your own AIGER / BLIF / BENCH circuit, type equations or pick a
  bundled design, run passes from the keyboard, and step inside: from a pass,
  to its changes, to the choices behind one change, to the single gates each
  choice costs. Ask "what if" about any gate, overrule ABC, or follow the
  lessons. The passes run in the browser and match ABC pass by pass; see
  [`viz/explorer/README.md`](viz/explorer/README.md).

Both pages are published with GitHub Pages from `viz/`. To run them locally:

```sh
cd viz && python3 -m http.server 8000
# then open http://localhost:8000/explorer.html
```

Tests (Node 18+): `npm test`. With an ABC binary at `../abc/abc` or `$ABC`,
the tests also check that every pass matches ABC.
