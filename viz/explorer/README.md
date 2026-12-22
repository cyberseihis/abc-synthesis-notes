# ABC Lab

`viz/explorer.html` is a playground for ABC's AIG optimisation passes. Open a
circuit (your own AIGER `.aig`/`.aag`, BLIF or BENCH file, equations you type,
an EPFL benchmark or a generated block), run passes on it, and step inside any
decision they made. Everything runs in the browser.

**Four depths, one set of keys.** The timeline at the bottom has one row per
level of detail, and the arrow keys work like a debugger: `→` `←` step at the
current depth, `↓` goes inside the current step, `↑` comes back out.

| depth | one step is | what you see |
| --- | --- | --- |
| Passes | a command | the circuit, its size and depth, what the pass looked at |
| Changes | one edit | what went (red), what came (green), in place |
| Choices | one thing the pass considered | the subcircuit lifted out, as built *now* on top and the alternative *instead* below, with the evidence on the right |
| Gates | one gate of that alternative | the bill: already there (free), new (+1), or kept although it could have been freed |

Every pass tells its own story at the last two depths: rewrite its 4-input
windows and library circuits, refactor its window, sum of products, factored
form and price, resub its helper signals as logic-analyser traces, balance its
queue of arrival times, fraig its suspects and the SAT verdict, and loading a
circuit each hash-table lookup. Pointing at a cell of a truth table runs that
input through both versions of the subcircuit.

**Playground**

* `B` `W` `F` `R` `G` run balance, rewrite, refactor, resub, fraig; Shift with
  `W` `F` `R` gives the zero-cost variants (`rwz`, `rfz`, `rsz`); `K` changes
  resub's window. `1` and `2` run resyn2 and resyn2rs, `/` takes any script.
* The number on each key is what that pass would do right now; hovering a key
  lights the gates where it would act. The map at the lower right plots gates
  against depth: your trail, where each pass leads, and resyn2 as par.
* Click a gate and press `W`, `F` or `R` to ask about that gate only. `Tab`
  flips through the alternatives and `Enter` takes the one on screen, also
  one ABC would reject.
* `Z` / `X` undo and redo passes; running something else from an earlier point
  branches from there (and offers the old branch back).
* `S` shows signal values, clicking inputs flips them; `P` shows the slowest
  path. `?` lists all keys.
* `explorer.html#c=epfl/ctrl&s=resyn2` opens a circuit and runs a script; the
  address bar always holds the current one.

**Lessons.** Nine short ones, from "everything is an AND" to beating resyn2,
played on the real tool.

Gate numbers are stable for the whole session: a gate keeps its number until
it is removed. ABC renumbers after most passes, so numbers after the first
pass differ from the ones ABC prints.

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
| `mirror.js` | a rebuilding pass as edits on the old network |
| `script.js` | runs a script, keeps a snapshot after every pass; dry runs and what-ifs |
| `equations.js` | typed equations to BLIF |
| `trace.js` | visit/commit records and on-demand detail |

Small details matter for matching ABC exactly and are reproduced: the order in
which nodes are created and renumbered after each pass, the order of every
node's fanout list (kept across passes), freeing a node's cuts when it is
re-hashed, ABC's incremental (and deliberately partial) update of reverse
levels, and the tie-breaking order of cuts, subgraphs and divisors.

**Replay.** Every committed change carries the list of edits it made to the
AIG (gates created, deleted, re-wired, outputs redirected), so the page can
step a pass forwards and backwards without asking the engine. Balance and
fraig build a new network in ABC; `mirror.js` turns that into edits on the old
one, so they can be stepped like the others. `ui/model.js` translates the
engine's ids into stable ones.

**Tracing.** Each pass records, for every node it visits, the outcome and gain.
Candidate-level detail would be too large to keep for every node of a real
design, so it is produced on demand: the pass is re-run deterministically from
its start snapshot with a probe on one visit, and stops there. `ui/story.js`
turns that record into the choices and gates of the last two depths. The same
probe answers "what if" questions about a single gate, and a pass can be told
to take a given alternative. The engine runs in Web Workers, one for you and
one that scouts ahead for the numbers on the keys.

## How faithful is it

`tests/engine.test.mjs` checks, for the bundled and generated circuits, that
every pass preserves the function of every output and that probing replays the
same decisions. `tests/story.test.mjs` replays every pass both ways in stable
ids, and checks that every alternative the page draws, and every formula it
prints, is equivalent to the gate it would replace. When an ABC binary is available it also compares the AND count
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
* `ui/app.js` — the controller: where you are, keys, what-ifs, scouting
* `ui/model.js` — the graph, the history and the cursor in it
* `ui/story.js` — one decision as a sequence of choices, in words and pictures
* `ui/stage.js`, `ui/layout.js` — canvas, motion, camera, the lens; layered
  layout with routed wires
* `ui/strip.js`, `ui/panel.js`, `ui/tradeoff.js` — timeline, evidence, map
* `ui/lessons.js` — the lessons; `ui/worker.js` — runs the engine
* `fonts/` — Barlow Semi Condensed and Spline Sans Mono (SIL OFL)
* `examples/` — copies of `../../examples/*.blif` (so GitHub Pages can serve
  them) and a few EPFL benchmarks (MIT licence, see `examples/epfl/README.md`)
