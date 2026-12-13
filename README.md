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
* [`viz/explorer.html`](viz/explorer.html) — **ABC Lab**: load your own
  AIGER / BLIF / BENCH circuit (or a bundled one) and play with it: fire
  passes from keycaps, target single nodes, and watch every change animate,
  with a scrubbable history and an inspector that shows the exact decision
  behind each change. The passes run in the browser and reproduce ABC's
  results node for node; see [`viz/explorer/README.md`](viz/explorer/README.md).

Both pages are published with GitHub Pages from `viz/`. To run them locally:

```sh
cd viz && python3 -m http.server 8000
# then open http://localhost:8000/explorer.html
```

Tests (Node 18+): `npm test`. With an ABC binary at `../abc/abc` or `$ABC`,
the tests also check that every pass matches ABC.
