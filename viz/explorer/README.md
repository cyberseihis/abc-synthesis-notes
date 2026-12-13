# ABC Lab

`viz/explorer.html` is a hands-on lab for ABC's AIG optimisation passes. Load
a circuit (a bundled example, an EPFL benchmark, a generated one, or your own
AIGER `.aig`/`.aag`, BLIF or BENCH file), then fire passes at it and watch the
circuit change, change by change. Everything runs in the browser.

* **The circuit** is drawn as a live schematic, inputs on the left, outputs
  on the right, one column per logic level. When a pass commits a change you
  see it happen: the node's cut leaves light up blue, the nodes about to be
  freed red, then the replacement appears in green, freed nodes burst, the
  gain floats up and the counters tick. Rebuilding passes (`balance`,
  `fraig`) morph the whole circuit to its new shape.
* **Keycaps** fire passes: `B` balance, `W` rewrite, `F` refactor, `R` resub
  (`K` cycles its cut size), `G` fraig; hold Shift for the zero-cost variants
  (`rwz`, `rfz`, `rsz`); `1` `2` `3` queue resyn, resyn2, resyn2rs. Keys
  pressed during playback queue up.
* **Click a node** to target it: `W`, `F` and `R` then act on that node
  alone, and keep aiming at whatever replaced it. If the pass finds nothing,
  `I` shows why. Hovering a node lights its fanin and fanout cones; `P` shows
  the critical path.
* **The sequencer** at the bottom holds the history: one block per pass, one
  tick per change (taller = bigger gain). Space plays and pauses, `←` `→`
  step one change, Shift+arrows a pass, `−` `=` set the speed (¼× to ∞),
  dragging scrubs. Firing a pass from an earlier point branches the history
  from there.
* **The inspector** (`I`) explains the change under the playhead with the
  pass's real decision data: every cut with its truth table, NPN class, MFFC
  and the cost of each library subgraph; refactor's cut growth, ISOP and
  factored form; resub's divisors and their simulation vectors; balance's
  pairings; fraig's SAT calls. Clicking a candidate rewinds to just before
  the change and paints its cut, MFFC or divisors onto the circuit.
* **The console** accepts ABC scripts (`rs -K 10 -N 2; b`, or a preset name)
  and logs every pass in ABC's style. Sound cues can be muted with `M`;
  `?` lists every key. `#c=epfl/ctrl&s=resyn2` in the URL loads a circuit and
  runs a script.

Supported commands: `strash`, `balance`/`b` (`-l`), `rewrite`/`rw`/`rwz`
(`-z -l`), `refactor`/`rf`/`rfz` (`-N -z -l`), `resub`/`rs`/`rsz`
(`-K -N -z -l`, `-N` up to 2), `fraig` (`-C`). Latches are cut, as ABC does
for combinational passes: their outputs become extra inputs and their inputs
extra outputs.

## How it works

`engine/` is a JavaScript port of the relevant parts of ABC:

| file | ABC counterpart |
| --- | --- |
| `aig.js` | strashed `Abc_Ntk_t`: hash table, `Abc_AigReplace` (with its LIFO cascade), `Abc_AigDeleteNode`, `Abc_NtkReassignIds` |
| `npn4.js` | `Extra_Truth4VarNPN`, bit-exact tables |
| `rwrdata.js`, `rwrlib.js` | ABC's precomputed subgraph forest (`s_RwtAigSubgraphs`) and `Rwr_ManPreprocess` |
| `cuts.js` | `Cut_NodeComputeCuts` (4-input cuts, same merge order and dominance filter), `Abc_NodeFindCut` (reconvergence-driven cuts), MFFC labelling |
| `dec.js` | `Dec_Graph_t`, `Dec_GraphToNetworkCount`, `Dec_GraphToNetwork` |
| `factor.js` | `Kit_TruthIsop`, `Kit_SopFactor` |
| `passes/*.js` | `Abc_NtkStrash`, `Abc_NtkBalance`, `Abc_NtkRewrite`, `Abc_NtkRefactor`, `Abc_NtkResubstitute`; `fraig` follows the FRAIG scheme with its own simulation and SAT solver (`sat.js`) |
| `script.js` | runs a script, keeps a snapshot before/after every pass |
| `trace.js` | visit/commit records and on-demand detail |

Small details matter for matching ABC exactly and are reproduced: the order in
which nodes are created and renumbered after each pass, the order of every
node's fanout list (kept across passes), freeing a node's cuts when it is
re-hashed, ABC's incremental (and deliberately partial) update of reverse
levels, and the tie-breaking order of cuts, subgraphs and divisors.

**Replay.** Every committed change carries the list of edits it made to the
AIG (nodes created, deleted, re-wired, outputs redirected), so the viewer can
step a pass forwards and backwards without asking the engine, and carries node
identities across passes with each pass's id remap. A unit test replays every
pass both ways and checks it lands exactly on the engine's result.

**Tracing.** Each pass records, for every node it visits, the outcome and gain.
Candidate-level detail would be too large to keep for every node of a real
design, so it is produced on demand: the pass is re-run deterministically from
its start snapshot with a probe on one visit, the tracer records everything
about that visit (and the AIG around it, before and after) and stops the pass
there. The engine runs in a Web Worker (`ui/worker.js`), so long passes do not
freeze the page.

## How faithful is it

`tests/engine.test.mjs` checks, for the bundled and generated circuits, that
every pass preserves the function of every output and that probing replays the
same decisions. When an ABC binary is available it also compares the AND count
and depth after every pass of a script with ABC's own:

```sh
npm test                                   # engine tests (ABC comparison skipped without a binary)
ABC=/path/to/abc npm test                  # include the ABC comparison
python3 tests/compare-abc.py design.aig "b; rw; rf; b; rwz; rfz; b; rs -K 8 -N 2"
node tests/ui-smoke.mjs                    # browser smoke test (needs Playwright)
```

Checked against ABC built from `berkeley-abc/abc` at fba0adf (2026-10-21), and the unit-test comparison again at ff1075f (2026-12-10): after every pass
of `b; rw; rf; b; rw; rwz; b; rfz; rwz; b` (resyn2) and of
`rs -K 8 -N 2; rsz -K 10; rs -K 6; b; rs -K 12 -N 2`, the AND count and depth
are identical to ABC's on every circuit in `tests/`, on all bundled EPFL
designs, and on `voter` (13,758 ANDs) and `arbiter` (11,839 ANDs) from the EPFL
suite; for the cases inspected node by node the structure is identical too.
`fraig` is an independent implementation of the same idea; it agrees with ABC
on the test circuits but is not guaranteed to make identical decisions.

Not ported: don't-care-based options (`rf -D`, `rs -F`), `resub -N 3`,
the `dar`-family commands (`dc2`, `drw`, `&`-commands), and mapping.

## Files

* `explorer.html` (in `viz/`) and `css/lab.css` — the page
* `ui/app.js` — controller: history, playback, keys, inspector, console;
  `ui/scene.js` — layout and animation state; `ui/render.js` — canvas
  renderer and camera; `ui/timeline.js` — the sequencer;
  `ui/graphstate.js` — replaying edits; `ui/audio.js` — synthesized sound;
  `ui/inspect.js` — what each pass's decisions look like; `ui/graph.js` —
  small SVG drawings in the inspector; `ui/worker.js` — runs the engine
* `examples/` — copies of `../../examples/*.blif` (so GitHub Pages can serve
  them) and a few EPFL benchmarks (MIT licence, see `examples/epfl/README.md`)
