// Guided tours through the real tool. Each step says one thing and, when it
// has `until`, waits for the user to do it; `until` is called with every
// event the controller emits (see `emit` in app.js):
//   type     opened | ran | moved | selected | signals | tried | whatif | took
//   d, p     current depth (1 passes .. 4 gates) and pass
//   label, title, applied    of the choice on screen, if any
//   rec, now                 the current pass's record, the graph's size
// {X} is drawn as a key. `point` names elements to pulse.

const ran = (pass) => (e) => e.type === 'ran' && e.pass === pass;
const depth = (d) => (e) => e.type === 'moved' && e.d >= d;
const at = (re) => (e) => e.type === 'moved' && e.d >= 3 && re.test(e.label || '');

export const LESSONS = [
    {
        id: 'aig', title: 'Everything is an AND', goal: 'How a circuit looks to ABC', circuit: 'eq:f = a&b | c',
        steps: [
            { say: 'This is <b>f = a&amp;b | c</b>. ABC knows one kind of gate, the AND. A small ring on a wire means the signal is inverted there. That is the whole language: an <b>and-inverter graph</b>.' },
            { say: 'Click the inputs to switch them on and off. Orange means 1.', todo: 'Make f come out as 1', until: (e) => e.type === 'signals' && e.value('f') === 1, yes: 'f is 1.' },
            { say: 'There is no OR gate here, yet f is an OR. Look at the last gate: both of its inputs are inverted, and so is its output. “Not (neither one)” is the same as “one or the other”.' },
            { say: 'Now make f 0 again, with <b>a</b> switched on.', todo: 'a = 1, f = 0', until: (e) => e.type === 'signals' && e.value('f') === 0 && e.input('a') === 1, yes: 'Right: b and c both have to be 0.' },
            { say: 'Synthesis changes the gates and never the function. Two numbers at the top keep score: how many <b>gates</b>, and how <b>deep</b> the longest chain is. Fewer gates is a smaller chip; less depth is a faster one.' },
        ],
    },
    {
        id: 'strash', title: 'Never build it twice', goal: 'Structural hashing, the reflex behind every pass', circuit: 'eq:x = a&b&c\ny = a&b&d',
        steps: [
            { say: 'The file asks for a&amp;b&amp;c and a&amp;b&amp;d: four ANDs as written. Only three were built. Go inside the loading step to see why.', todo: 'Press ↓ twice', until: depth(3), point: '#t-in', yes: 'You are inside the first function.' },
            { say: 'Bottom row: the thoughts ABC has while building <b>x</b>. {→} moves to the next one and carries on into <b>y</b>. Watch for the moment it does not need a new gate.', todo: 'Find the reuse with →', until: at(/reuse/), yes: 'There it is.' },
            { say: 'Before making a gate, ABC looks up its two inputs in a table. If that pair exists, it hands back the old gate. This is <b>structural hashing</b>, and it runs under everything else you will do here.' },
            { say: '{↑} steps back out, one level at a time. You can always go in and out like this, and {←} runs time backwards.', todo: 'Come back out to Passes', until: (e) => e.type === 'moved' && e.d === 1 },
        ],
    },
    {
        id: 'balance', title: 'Shorter chains', goal: 'Balance: same gates, less depth', circuit: 'eq:f = a&b&c&d&e&f0&g&h',
        steps: [
            { say: 'Eight signals ANDed one after another. The first has to pass through all 7 gates.' },
            { say: 'AND does not care about order. Press {B} to let <b>balance</b> regroup it.', todo: 'Press B', until: ran('balance'), point: '[data-key="b"]', yes: 'From 7 deep to 3, with the same 7 gates.' },
            { say: 'Go inside it, {↓} and {↓} again, and follow the pairs.', todo: 'Step to a pair', until: at(/^pair/), point: '#t-in', yes: 'It always pairs the two signals that are ready first.' },
            { say: 'That is the whole trick: a queue sorted by arrival time. If one input were late, it would be joined last, close to the output. Step on to the swap.', todo: 'Step to the swap', until: (e) => at(/swap/)(e) && e.applied },
            { say: 'Now a circuit where one signal really is late. Press {B}, go in, and see where the late one ends up.', open: 'eq:late = (p^q)^(r^s)\nf = late & a & b & c & d', todo: 'Balance it and step to a pair', until: (e) => e.type === 'moved' && e.d >= 3 && e.rec.pass === 'balance' && /^pair/.test(e.label || ''), point: '[data-key="b"]', yes: 'The easy ones pair up while the late one is still on its way.' },
        ],
    },
    {
        id: 'rewrite', title: 'Swap a small window', goal: 'Rewrite: cuts, freed gates and paid gates', circuit: 'eq:f = a&c | a&d | b&c | b&d',
        steps: [
            { say: 'Seven gates. You may see how to do better: this is (a|b)&amp;(c|d).' },
            { say: 'The number on each key is what that pass would do right now. Run {W}, <b>rewrite</b>.', todo: 'Press W', until: ran('rewrite'), point: '[data-key="w"]', yes: '7 gates became 4.' },
            { say: 'Step in once with {↓}. Red marks are the gates that went, green the ones that came.', todo: 'Look at the change', until: depth(2), point: '#t-in' },
            { say: 'Once more. Rewriting looks at a gate through a <b>window</b>: four signals that fully decide its value. Go on to the first window.', todo: '↓, then →', until: at(/^window/), yes: 'Top: how it is built now. Bottom: a circuit from the library.' },
            { say: 'Red gates exist only for this output, so replacing it <b>frees</b> them. Solid green has to be <b>paid</b> for. Freed minus paid is the profit. Point at the 0s and 1s on the right to check both versions agree.', todo: 'Try an input combination', until: (e) => e.type === 'tried', yes: 'Same answer from both, every time.' },
            { say: 'There is one more level. {↓} counts the bill gate by gate; hollow green gates are already in the circuit and cost nothing. When you are done, {Esc} brings you back to the top.', todo: 'Go down to Gates', until: depth(4) },
        ],
    },
    {
        id: 'refactor', title: 'Think bigger', goal: 'Refactor: from truth table to factored formula', circuit: 'eq:f = a&b | a&c | a&d | a&e',
        steps: [
            { say: 'Five inputs this time. Look at the keys: rewriting finds nothing, because no 4-signal window shows that <b>a</b> is common to everything.' },
            { say: 'Run {F}, <b>refactor</b>. It takes one large window and starts from a blank page.', todo: 'Press F', until: ran('refactor'), point: '[data-key="f"]', yes: '7 gates became 4.' },
            { say: 'Go inside to the choices, and step until it factors.', todo: 'Find “factor”', until: at(/factor/), yes: 'a is pulled out in front, once.' },
            { say: 'Reading the formula left to right gives the new gates. It is then priced like any other candidate: freed minus paid.', todo: 'Step to the price', until: at(/price/), yes: 'Worth it.' },
        ],
    },
    {
        id: 'resub', title: 'Ask the neighbours', goal: 'Resub: reuse signals that already exist', circuit: 'eq:f = (a^b)&c\ng = (a|b)&d\nh = a&b&e',
        steps: [
            { say: 'Three outputs. f needs a^b, g needs a|b, h needs a&amp;b. Rewriting has nothing to offer.' },
            { say: 'Run {R}, <b>resub</b>. It asks whether a gate can be made out of signals that are already in the circuit.', todo: 'Press R', until: ran('resub'), point: '[data-key="r"]', yes: 'Two gates gone.' },
            { say: 'Go inside and step to the helpers, the purple gates. Each has a trace: its value for every input, like a logic analyser.', todo: 'Find the helpers', until: at(/helpers/) },
            { say: 'Now it is a matching game: which helpers, ANDed together, give the top trace?', todo: 'Step to the find', until: at(/found/), yes: 'XOR is “a or b, but not both”. Both halves were already there.' },
        ],
    },
    {
        id: 'fraig', title: 'Same thing, different look', goal: 'Fraig: prove two gates equal and merge them', circuit: 'eq:f = (a^b)^c\ng = a^(b^c)',
        steps: [
            { say: 'f and g are the same function, grouped differently. The gates share no structure, so hashing cannot see it. Neither does resyn2, ABC’s standard script.' },
            { say: 'Run {G}, <b>fraig</b>.', todo: 'Press G', until: ran('fraig'), point: '[data-key="g"]', yes: 'Half the circuit was a copy.' },
            { say: 'Go inside. First it runs random inputs through both. Matching traces only make them <b>suspects</b>.', todo: 'Step to the suspect', until: at(/suspect/), yes: 'Then a SAT solver looks for an input that tells them apart. There is none, and that is a proof.' },
            { say: 'If the solver does find such an input, it is a <b>counterexample</b>: it joins the test set, so the same mistake never gets that far again.' },
        ],
    },
    {
        id: 'ask', title: 'Make the choice yourself', goal: 'Ask one gate, compare options, overrule ABC', circuit: 'gen/alu-2',
        steps: [
            { say: 'A pass is thousands of small decisions. You can make one yourself. Click any gate near the outputs.', todo: 'Click a gate', until: (e) => e.type === 'selected' },
            { say: 'Blue is everything it depends on, purple everything it affects. With a gate selected, {W}, {F} and {R} ask about that gate only. Nothing changes until you say so.', todo: 'Press W, F or R', until: (e) => e.type === 'whatif', yes: 'This is what ABC would consider here.' },
            { say: '{←} and {→} go through the windows, {Tab} through the options in one window. Even an option ABC would reject can be taken: {Enter}. {Esc} leaves it alone. If this gate has nothing, try another.', todo: 'Take one with Enter', until: (e) => e.type === 'took', yes: 'Your change is now a step on the timeline.' },
            { say: 'Undo with {Z}. Press a pass key after undoing and history continues from there.', todo: 'Press Z', until: (e) => e.type === 'moved' && e.p === 0, yes: 'Nothing is ever lost by trying.' },
        ],
    },
    {
        id: 'par', title: 'Beat the script', goal: 'Order matters. Get below resyn2', circuit: 'gen/majority-5',
        steps: [
            { say: 'A 5-input vote, 26 gates. ABC’s resyn2 script gets 16: the orange square on the map. Every pass is greedy and stops at the first dip it falls into, so the <b>order</b> decides where you end up. Get below 16.', todo: 'Reach 15 gates or fewer', until: (e) => e.type === 'ran' && e.now.ands < 16, yes: 'You beat resyn2.' },
            { say: 'Stuck? {Shift}+{W}, {F} or {R} also takes swaps that gain nothing. They change the shape, and a new shape can open a door. 12 is possible.', todo: 'Go for 13 or fewer', until: (e) => e.type === 'ran' && e.now.ands <= 13, yes: 'That is a very good circuit.' },
            { say: 'That is the craft: look at what is there, pick the pass that can see the waste, reshape when nothing can. Now open something real.' },
        ],
    },
];
