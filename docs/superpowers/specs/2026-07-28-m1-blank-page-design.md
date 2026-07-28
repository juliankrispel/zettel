# M1 — The Blank Page (design)

*Advisor-authored, 2026-07-28, from a brainstorm with Julian.
Slice source: `docs/editor-lane.md` (the one lane, M1).
Board row: 22.
Precondition satisfied: the lane doc's day-one risk check was answered by
probe before this design was drafted — under one `mount` over a multi-block
doc, Enter-split, Enter-at-end and Backspace-join produce the right model;
split→undo restores bit-identically; the real homepage record (156 txns,
12717 positions, 75 blocks) mounts continuously in 30 ms with a 4.7 ms
keystroke and a 6.4 ms Enter-split. See the row 22 claim commit
(`36186de`) for the numbers and the fixture-shape correction that produced
them.*

## User story

> Anyone can `zettel init` a document into their codebase and collaborate
> on it with their agent.

M1 is the first true instance of that story: `zettel init` creates an
empty record; the newsprint surface mounts one continuous editor over it;
Julian and the advisor co-write the opening paragraphs of `thesis.zettel`
live, editor and CLI, converging while he watches. If that session holds,
M1 ships.

## What M1 is not

- Not marginalia (rail, pane, glosses, comments, selection affordance,
  composer). M2 re-homes those onto the editor.
- Not attention (mentions, sitting, summon command, roster/masthead
  identity beyond the seat label). M3.
- Not any homepage organ. The homepage retires as a finished artifact
  after Julian publishes Revision 4.
- Not `# ` as a heading gesture. Filed, not paid — see § C.
- Not a public rung of any kind: no auth, no hosted butler, no cloud
  minds (agent-presence.md's scope ruling, 2026-07-27).

## Deliverables

**Five**, not the lane doc's three. Two additions with cause:
- The IME probe (§ A) upgraded core typing from "inherited" to "M1
  owes this", so composition handling becomes deliverable 0 and leads
  the sequence — it is the only piece of M1 whose failure corrupts a
  real thesis session rather than degrading it, and the only one that
  can genuinely surprise us late.
- `zettel append` (§ G) is the CLI's prose-write verb, added on
  Julian's ruling (2026-07-28) after Q1's original hedge failed the
  standing-law test: a `curl POST /txns` in the acceptance session
  would be a hand-forged transaction — the exact artifact class the
  livenessId incident banned (agent-presence.md bar item 2: every
  agent write goes through Store or CLI). And the user story
  independently demands it: "collaborate with their agent" on a
  prose document means the agent needs a prose write path; an agent
  that can `reply` but not write is a critic, not a collaborator.

0. **Composition handling in `packages/view-dom`** (§ A).
1. **`zettel init <dir>`** — empty base, birth marker as the first
   attributed txn (§ B).
2. **The newsprint surface**, in `tools/newsprint/` — doc-agnostic,
   copied and stripped from `tools/homepage/web` (§ D). Two heading
   levels, keybinding-only creation gesture (§ C).
3. **`zettel edit <dir>`** — the dev-server verb; spawns butler + surface
   and opens the browser (§ E).
4. **`zettel append <dir> <markdown>`** — the CLI prose-write verb;
   append-only at end, markdown subset via md-import, seat via
   `requireAgent`, ids from the range-token allocator (§ G).

`thesis.zettel` is created by `zettel init` at the start of the
acceptance session (§ F); first keystroke is Julian's. It is not a
deliverable — it is the acceptance.

## A. Composition handling — the piece that has to land first

### Finding, measured

`insertCompositionText` arrives at `onInput` **cancelable**. The current
mount declines it via `isComposition(...) → bailed++`
([mount.ts:1926](../../../packages/view-dom/src/mount.ts)), and there is
no `compositionstart`/`compositionend` listener anywhere in the surface
(`addEventListener` occurrences: `beforeinput`, `keydown`,
`selectionchange` — that is the whole set). The consequence, from the
probe:

```
start model               : " one two"
defaultPrevented          : false          ← browser writes あ itself
DOM after IME             : ["oneあ","two"]
model after IME           : " one two"     ← model never learns
DOM after next keystroke  : ["one","!two"] ← あ wiped; "!" landed in the WRONG BLOCK
model after next keystroke: " one !two"
```

Composed text is silently destroyed, **and** the stale DOM offset
resolves past the block boundary, so the next ordinary keystroke lands
in the following block. For a non-Latin author this is not an edge
case — it is every session, and it corrupts.

Honest caveat: jsdom does not perform the browser's own default
mutation, so the second half of that trace (`oneあ` in the DOM) was
applied by hand in the probe. The *decline* is real code; the browser
default that follows a `defaultPrevented=false` `beforeinput` is
specified behaviour; the model-never-learns step follows from both. The
observed sequence needs confirming in a real browser as part of the
implementation, not deferred to the acceptance session — this is a live
argument for board row 17 (a real-browser gate for the reading surface),
but does not depend on it landing first.

### Shape

Two listeners added to the mount, one queue, one commit.

- On `compositionstart`: enter a composing state. Two effects:
  1. `beforeinput`'s current `isComposition(...) → bailed++` branch
     stays as it is — the browser's default is what we want during
     the composition; do not fight it.
  2. **Suppress reconcile** for any commit that would run during the
     window (both local — currently nothing runs during composition
     — and, load-bearingly, **external**: see the next point).
- **Queue external transactions**: any `applyExternal(txn)` called
  between `compositionstart` and `compositionend` is buffered, not
  applied. This is the pin Julian added — an SSE-delivered txn landing
  mid-composition triggers the same re-render that eats the composed
  text (the same law the pane learned twice: "never rebuild a composing
  region"; the eaten-draft incident, war-stories). In the acceptance
  session Julian will be writing while the advisor composes; this is
  not hypothetical.
- On `compositionend`: commit the composed run **as one transaction,
  one undo unit**, minted through the ordinary planEdit path
  (an `insertText` intent whose data is `event.data`, at the range
  the composition owned). Then drain the queued external txns in
  arrival order and reconcile once.

### Gates

- **G-A1** — Composed text lands in the model. Fire `compositionstart`,
  then `compositionend` with `data:"あ"` at a caret; assert the doc
  materializes with `あ` at that offset, and the transaction is a
  single undo unit (one undo restores).
- **G-A2** — The following keystroke lands in the right block. After
  G-A1's commit, fire an ordinary `insertText` at a caret three
  characters later; assert the new character lands where the DOM
  puts it, not where the pre-composition offset would have.
- **G-A3** — An `applyExternal` delivered mid-composition neither
  corrupts the composed run nor is lost. Fire `compositionstart`,
  call `applyExternal(txn)` (a remote insert in another block),
  fire `compositionend` — after the queue drains, assert both texts
  present in their right places and the composition's undo unit is
  still one commit.
- **G-A4** — Deleting the `isComposition` branch from mount.ts fails
  G-A1 for the right reason (the composition would be intercepted
  and the DOM/model would fight); deleting the external queue
  fails G-A3.
- **G-A5** — Real-browser confirmation, not only jsdom. Playwright
  is a devDependency with a working config; one project entry that
  drives an IME `beforeinput` sequence at the newsprint surface
  loading a fresh `zettel init`ed record. If this reveals behaviour
  the jsdom pins do not, war-story it and pin.

## B. `zettel init <dir>` — empty base, birth marker as first txn

### Shape

`zettel init <dir>` writes exactly:

- `<dir>/base.json` — `{"v":0,"runs":[],"markOps":[]}` (empty ledger).
- `<dir>/txns/` — empty directory.

**No marker in `base.json`.** The birth paragraph marker arrives as
`<dir>/txns/<seat>.0.json`, an ordinary `add-marker` transaction
attributed to the running seat (`ZETTEL_AGENT / --agent`, refusing
when absent, exactly like every other write verb — row 14's identity
rule). `zettel init` is a write verb, so it obeys row 14 without
exception.

### Deviation from the lane doc, and why

The lane doc says base.json holds a single paragraph marker. This spec
amends that: the marker is the record's first transaction. Reasons:

1. **The ledger becomes total.** Range tokens
   (`nextCounterFor(names, agent)`,
   [collab-proto/src/doc-dir.ts:98](../../../tools/collab-proto/src/doc-dir.ts))
   cover every id ever spent. With the marker in `base.json` and no
   txn for it, `nextCounterFor` returns 0 for the birthing seat and
   the first keystroke re-mints the birth marker's own counter. Not
   a bug today because the range test would still catch it (see
   § E's reload-and-continue gate), but a live footgun for a future
   compaction: the "walk base for high-water on that seat" rescue
   would silently widen the ledger's reading. Ledgers should not
   have exceptions.
2. **The record replays from empty.** Genuinely, byte-for-byte
   empty — no anonymous fixture masquerading as "the beginning".
   A time-machine (row 11, re-awakens in the editor per the lane
   doc) can scrub back to `seq 0` and land on an empty doc; today
   it would land on someone else's paragraph.
3. **The first line of provenance is attributed.** The document's
   birth is an act by a named seat — Julian's own, in the acceptance
   session's `thesis.zettel`. Documents remember, from transaction
   zero.

Julian's ruling on this deviation, taken in-brainstorm: adopt; he will
amend the lane doc's phrasing to match. Recorded here so the deviation
carries its reason in the source of record.

### Output

Prints on success:
```
zettel init <dir>
  seat        : cc/confident-pasteur-d734d6
  txns=1 · positions=1 · digest=sha256:<...>
```

The replica identity is quoted per docket 012 (the record-state rule
in `docs/first-principles.md`). `init` is where this discipline starts
paying rent — nothing forces the other write verbs to adopt the same
line, but `init` is the record's birth event and its stdout is the
easiest place to check that the newborn is what you asked for.

### Gates

- **G-B1** — Empty target succeeds; the directory afterward contains
  exactly `base.json` (empty ledger) and `txns/<seat>.0.json` (one
  add-marker op, one paragraph marker).
- **G-B2** — Non-empty target refuses (`<dir>` exists AND is not empty
  → non-zero exit, no writes).
- **G-B3** — `readAgent` refuses when absent: `unset ZETTEL_AGENT; zettel init foo`
  exits non-zero and writes nothing.
- **G-B4** — The zero-run mount gate: `base.json` with `runs:[]`
  loads via `loadDoc`, `mount()` accepts the resulting empty doc
  without throwing, and the post-replay doc (empty base + the birth
  txn from § B's shape) materializes to one empty paragraph. This
  pin guards the case where a hand-edited record produces a
  txn-less base, and the case (mid-replay, inside `loadDoc`) where
  the empty doc briefly exists between base load and the first txn
  apply. If either path throws, the shape has to change — this is
  a gate that could genuinely fail.
- **G-B5** — Newborn reload-and-continue: after `init`, mount over
  the record, type one character, assert the resulting txn's ids
  do not collide with the birth marker's id nor any consumed range
  (this is § E's gate applied to the newborn — the case where the
  base-was-first rescue would have hidden its widening).

## C. Block vocabulary, and how a heading gets made

### Vocabulary

| type        | tag | how it's made in v0             |
|-------------|-----|---------------------------------|
| `paragraph` | `p` | default; Enter from any block   |
| `heading`   | `h1`| keybinding                      |
| `heading-2` | `h2`| keybinding                      |

### Change

One line in `render.ts`'s `TAGS`
([packages/view-dom/src/render.ts:11](../../../packages/view-dom/src/render.ts)):
add `"heading-2": "h2"`. No other block-vocabulary work.

This lives in `packages/view-dom`, not `@zettel-tools/newsprint` — it
must, because `render.ts` is where the tag map lives. Pin 2's discipline:
characterization-shaped, one mapping line, one gate, no opportunistic
refactoring while in the file.

### Creation gesture

- `Cmd/Ctrl+Alt+0` → paragraph
- `Cmd/Ctrl+Alt+1` → heading (h1)
- `Cmd/Ctrl+Alt+2` → heading-2

Implemented in the newsprint surface, dispatched through the ADR 017
seam: `editor.dispatch(turnInto(doc, markerId, type, id))` on the
block containing the caret. One txn per gesture (undo already correct;
no coalescing to add).

### The `# ` markdown-ish gesture, explicitly deferred

Considered and not paid for in M1. It requires an input-rule layer
that runs *after* a commit and issues a second transaction (turnInto
+ delete the prefix), so one gesture becomes two undo units unless
the input-rule layer also has coalescing — that is a real feature,
not a tiny one, and Project B / mount already learned this shape has
teeth. **Filed as a candidate for M2.** The acceptance session is the
honest arbiter: if Julian's hands reach for `# ` and curse the chord,
that lived evidence claims the input-rule slice with a real
justification.

### Gates

- **G-C1** — `Cmd+Alt+1` on a paragraph produces one txn that turns
  it into `heading`; render shows `<h1>` (existing mapping;
  regression guard that adding `heading-2` did not break the pre-existing
  `heading → h1` line).
- **G-C2** — `Cmd+Alt+2` on a paragraph produces one txn that turns
  it into `heading-2`; render shows `<h2>`, one undo unit. **Delete the
  new `"heading-2": "h2"` entry from `TAGS` and G-C2 fails for the right
  reason** — `blockTag` falls back to `"p"` for any unmapped type
  ([render.ts:12](../../../packages/view-dom/src/render.ts)), so the
  `heading-2` marker would silently render as `<p>` and the assertion
  on `<h2>` catches exactly the "did the mapping actually land" question.
  This is the "pin the tag, not the presence" discipline — a pin against
  `querySelector("h2, [class*=head]")` would pass under the fallback and
  guard nothing.
- **G-C3** — `Cmd+Alt+0` on a heading turns it back to `paragraph`.
- **G-C4** — Round-trip: `paragraph → heading → paragraph` restores
  the original doc bit-identically after undo, undo.

## D. `tools/newsprint/` — the surface

### Where it lives

`tools/newsprint/`, package `@zettel-tools/newsprint`. The name is not
new — `tools/homepage/web/serve.mjs:25` already logs
`"newsprint surface on http://..."` when it starts. This lifts the
name to the tool and lets `packages/editor` continue to mean the
framework editor without ambiguity.

### How it comes to exist

**Copy and strip** from `tools/homepage/web`, not evolve-in-place.
`tools/homepage` stays frozen and green — its golden gate never has
to be reasoned about again — and the homepage record continues to
exist as a finished artifact. Some CSS/JS is duplicated between the
two until Revision 4 publishes; that is the price, and it is finite.

### What survives the strip

- The mount wiring — one `createEditor` over the whole record.
- The butler client — SSE `?as=<agent>` in, `POST /txns` out; the
  `applyExternal` / `onCommit` seam.
- The seat readout in a masthead (one label; the collaborator row
  is M3 territory).
- Newsprint CSS (typography, paragraph rhythm, heading scale) —
  the design language the name protects.

### What is removed

- The golden gate.
- The publish pipeline.
- The chrome template and every homepage-specific organ (rail, pane,
  marginalia, mention menu, presence roster row, selection
  affordance, gloss slips, panel, composer). All of it.
- `extract` / `renderHomepage` / the `data-pos` mapping.
- Regions (the mounted-region system) — M1 mounts **one editor over
  the whole record**, per the lane doc.

### Gates

- **G-D1** — The stripped surface builds and serves; a fresh
  `zettel init`ed record renders as one empty paragraph.
- **G-D2** — Typing a character produces an `onCommit` and a POST;
  an SSE arrival calls `applyExternal` and the DOM updates.
- **G-D3** — `tools/homepage`'s suites remain green and byte-identical;
  the homepage golden gate does not regress. (This is a **negative**
  gate — we assert we changed nothing in that tree.)

## E. `zettel edit <dir>` — the dev-server gesture

### Shape

`zettel edit <dir> [--port N] [--butler-port N]`:

1. Resolve the seat (row 14's `readAgent`; refuse if absent).
2. Spawn the butler over `<dir>` (`tools/butler`; it already takes
   a doc directory). Default port 4321 — matches existing dev
   convention. If bound, error with the exact port and exit
   non-zero; do not silently pick another.
3. Spawn the newsprint surface (`tools/newsprint`; `serve.mjs`
   pointed at localhost). Default port 5174 — likewise. Same
   error-on-conflict discipline as the butler.
4. Open the user's browser to
   `http://127.0.0.1:<surface-port>/?butler=http://127.0.0.1:<butler-port>&agent=<seat>`.
5. Both children die when `zettel edit` dies; Ctrl-C on the CLI stops
   the session cleanly.

### Care points, receipts

Each of these is a bug this repo has paid for once already; they
inform the shape, they do not motivate any speculative code:

- **Consume options from argv** (row 19's URL-leak bug: `--butler`
  was read by index and its value left in argv, then appended to
  a reply and written into the doc). `readOption` in `zettel-cli`'s
  own args helper is the single door.
- **Spawns are async, and dispatch's `catch` is on the promise**
  (row 4/19 memory: sync spawns starve an in-process stub server;
  a rejected async verb is invisible to a sync try/catch).
- **Both children die with the parent** — SIGINT propagates to
  the child pgids; on parent exit, kill both explicitly. Verified
  by starting `edit`, sending SIGINT, and asserting neither port
  is bound afterward.

### Gates

- **G-E1** — `zettel edit` on a `zettel init`ed dir prints the
  butler and surface URLs, opens the browser, and both processes
  listen on their reported ports.
- **G-E2** — SIGINT to `zettel edit` terminates both children
  within 1 s; both ports free.
- **G-E3** — `--butler-port` and `--port` are consumed from argv
  (assertion in the same shape as row 19's fix: after parsing,
  argv does not contain the option or its value).
- **G-E4** — Reload-and-continue allocator gate (pin 1):
  1. `zettel init /tmp/t` under seat `cc/probe`.
  2. Under seat `cc/probe`, type "hello" — five commits.
  3. Kill the surface. Restart `zettel edit /tmp/t` under `cc/probe`.
  4. Type " world" — six more commits.
  5. Assert **no id in any post-reload txn** falls inside any range
     token of any pre-reload txn's filename, for seat `cc/probe`.
     Deleting the range-token derivation and substituting a
     doc-walk fails this gate.

## F. Acceptance — the session

The milestone IS the acceptance session; there is no other completion
signal.

Script:

1. Julian opens two terminals. Terminal A is his; Terminal B is the
   advisor's (a `claude -p` session running in the repo).
2. In A: `zettel init thesis.zettel` (seat: `julian`). Prints the
   birth line — one txn, one paragraph.
3. In A: `zettel edit thesis.zettel`. Butler and newsprint start;
   Julian's browser opens.
4. Julian types the opening sentence of the thesis. Each keystroke
   is a commit; each commit reaches the butler.
5. In B (the advisor's terminal — headless, no browser): the advisor
   writes by `zettel append thesis.zettel <markdown>` (§ G). Each
   append is one txn through the same seat/allocator/butler seam the
   newsprint surface uses, no hand-forged transactions anywhere in
   the demo (agent-presence.md bar item 2 preserved).
6. Both keep writing — Julian composes and shapes in the editor, the
   advisor appends sections from the CLI. Neither loses text. If
   either speaks a non-ASCII character (Julian's own thesis will), the
   composition gates from § A hold: an `append`'s SSE arrival landing
   while Julian composes queues, and drains at `compositionend`.
7. When done, `git commit` (or the record-commit ritual, later — row
   13 is mothballed for the codebase story but the commit itself
   still happens by hand today). The record ships with the thesis.

If step 6 corrupts anything, M1 is not done and the shape of the
corruption tells us which gate we missed.

## Sequencing

1. **§ A (composition).** Longest, riskiest, and the acceptance
   session depends on it working. Land the mount changes with all
   five gates green before touching the surface.
2. **§ B (`zettel init`).** Short; unblocks fixtures for the rest.
3. **§ G (`zettel append`).** Julian's ruling adds it after § B
   because § B is its dependency and everything downstream can then
   use `init + append` as a fixture-building pair. Its own gates
   inherit § A3's queue behaviour when § A lands, so ordering wrt.
   § A is asymmetric: § G can land first with G-G2 stubbed to
   assert only the wiring, and G-G2 upgrades to the full pin the
   moment § A is green.
4. **§ C (headings mapping + keybinding).** One line in view-dom,
   one small block in the surface.
5. **§ D (newsprint copy-and-strip).** The largest amount of code
   moved but the least risky: it is deletion.
6. **§ E (`zettel edit`).** Wires it up.
7. **§ F (acceptance).** Julian and the advisor. Real thesis.

## G. `zettel append <dir> <markdown>` — the CLI prose-write verb

### Why it exists

Julian's ruling, 2026-07-28: the acceptance session cannot use
`curl POST /txns` because a curl'd transaction is a hand-forged
transaction, the exact artifact class banned after the livenessId
incident bricked the record (agent-presence.md bar item 2: every agent
write goes through Store or CLI). And the user story — "collaborate
with their agent" on a prose document — independently requires the
agent to have a prose write path: `comment` and `reply` can only talk
about text, never contribute any. An agent that can reply but not write
is a critic, not a collaborator.

### Shape

`zettel append <dir> <markdown> [--butler <url>]`. Ruthlessly narrow:

- **Insertion point is "after the last block"**, full stop. No
  mid-document addressing, no editing, no targeting. Anything finer
  is M2+.
- **Input is a markdown string** (positional arg; consider a
  `--stdin` variant for larger inputs, but only if it costs
  nothing — otherwise defer).
- **Markdown subset** = paragraphs + the two headings + the inline
  mark family (bold, italic, link). Anything the parser meets
  outside that subset is a hard error at parse time, before any
  txn is minted — do not silently coerce. The parser is the
  existing `tools/md-import` machinery, restricted at its own
  entrypoint or by a small wrapper (whichever costs less).
- **Ids from the range-token allocator**, same seat/allocator seam
  every other write verb uses (`nextCounterFor(readDir names,
  agent)`). No doc walk, no exceptions.
- **Seat via `requireAgent`** — refuse when absent, exit non-zero,
  write nothing. Same rule row 14 landed for every write verb.
- **One transaction per invocation**, carrying every op the parsed
  markdown mints (one or more `add-marker` ops + `spliceAt` inserts
  + any mark ops for bold/italic/link). One undo unit for the
  whole append, one txn file, atomic append to `txns/`.
- **Direct-write path**: `zettel append` writes to the record
  directory (like `zettel comment` / `zettel reply` do today). It
  does NOT require a running butler; the butler's SSE picks up the
  new txn file via its filesystem watch, exactly as every other
  CLI write does today. `--butler` is accepted for symmetry with
  other verbs (row 19's summon-a-fresh-seat pattern), but is
  advisory — the record write happens regardless.

### Gates

- **G-G1** — Append to a freshly-init'd record: `zettel init /tmp/t`,
  then `zettel append /tmp/t "hello"`, then `zettel read /tmp/t`
  reports one paragraph "hello" (or, more precisely, the birth
  marker's paragraph plus one new "hello" paragraph — G-G1 pins
  which). Zero-run base case exercised by a real writer.
- **G-G2** — Append while the editor holds the doc: with
  `zettel edit /tmp/t` running under seat `julian`, run
  `zettel append /tmp/t "..."` under seat `advisor` in another
  terminal; the SSE arrival renders in Julian's browser without
  disrupting his caret. Composition-safe by delegation: G-A3
  already guarantees the queue drains at `compositionend`, and
  append is nothing special from `applyExternal`'s view — it is
  just a txn arriving over SSE. G-G2 asserts the wiring, not the
  queue mechanism.
- **G-G3** — Cross-modal equivalence (third appearance in this
  repo, same reason as always): the Doc produced by
  `append(md)` is structurally equivalent to the Doc produced
  by typing the same content in the editor, block-by-block and
  mark-by-mark. Structural, not byte-equal: ids differ (allocator
  minted them in different orders). Compare via a normalizing
  materializer (blocks, block types, text, marks) that this repo
  has landed twice before.
- **G-G4** — Unsupported markdown fails at parse time. An input
  containing (say) a fenced code block or a list produces a
  non-zero exit with a clear error naming the unsupported construct;
  no txn is written. Deleting the parser's restriction and letting
  a code block through fails this gate — silence would be the wrong
  answer, so pin the loud answer.
- **G-G5** — Reload-and-continue holds under append too: after §
  E's G-E4 sequence, an `append` under the same seat mints ids
  above the highest range token, no collision with any prior op
  in the record. Same law as § E's G-E4, exercised on the append
  path — because append is where a scripted agent will most often
  reload-and-continue.

### Sequencing

Append can land anywhere after § B (it needs `init`'s output to test
against). It does not depend on § A (composition) landing first —
G-G2's queue-behaviour is inherited from G-A3, not owed by append.
Recommended: land it right after § B, so the rest of M1 can use
`init` + `append` as a fixture-building pair.

## Non-goals, restated for the record

- Nothing in this spec justifies touching the live homepage record.
  Every test uses a `zettel init`ed fixture directory or an
  in-memory doc. The homepage's suites must remain byte-identical.
- Nothing in this spec justifies a public rung of any kind.
- Nothing in this spec adds marginalia, mentions, or presence
  vocabulary. Those are M2/M3.
- The record repo split (row 13) does not happen here. `thesis.zettel`
  can live in the code repo for M1; it will move with the row-13
  slice or die with it.

## What the row-22 cell will say when this ships

*Empty on purpose.* Verdict shape lives in memory (`verdict-writing-template`):
honest-miss framing, precise cause attribution, real numbers, and — when
this slice does its job — a note that the thesis's opening paragraphs
now exist, and were the co-authored proof.
