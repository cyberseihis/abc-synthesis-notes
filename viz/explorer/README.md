# ABC synthesis explorer

`viz/explorer.html` is an interactive environment for watching ABC's AIG
optimisation passes work on real circuits. It runs entirely in the browser:
load an AIGER (`.aig` / `.aag`), BLIF or BENCH file (or pick a bundled example
or a generated circuit), type an ABC-style script, and inspect the result at
four levels of detail.

| level | what you see |
| --- | --- |
| **Script** | one row per pass, ANDs and levels after each, the final AIG |
| **Pass** | every node the pass visited, coloured by outcome on a timeline; the whole AIG before and after (or an ANDs-per-level profile for large designs) with removed and new nodes marked; the list of committed changes |
| **Node** | one visit: the decision, the AIG around the node before and after, and the candidates the pass weighed |
| **Candidate** | one candidate or step inside that decision, e.g. a 4-input cut with its truth table, NPN class, MFFC and every library subgraph's cost; a refactor stage (cut growth, cone function, ISOP, factored form, cost); a resub try with the divisors' simulation vectors; a balance pairing; a fraig SAT call and its counterexample |

Keys: `←` `→` step at the current level (at node level, "changes only" skips
nodes where nothing happened), `↑` zoom out, `↓` / `Enter` zoom in. Clicking a
node in a "before" graph jumps to that node's visit. The URL keeps the circuit,
script and position, so a view can be shared by copying the address.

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

Checked against ABC built from `berkeley-abc/abc` at fba0adf (2026-10-21): after every pass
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

* `explorer.html` (in `viz/`) — the page
* `ui/app.js` — controller and navigation; `ui/inspect.js` — what each pass
  shows at each level; `ui/graph.js` — layered SVG drawing with pan/zoom;
  `ui/worker.js` — runs the engine
* `examples/` — copies of `../../examples/*.blif` (so GitHub Pages can serve
  them) and a few EPFL benchmarks (MIT licence, see `examples/epfl/README.md`)
