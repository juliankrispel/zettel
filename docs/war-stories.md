# Tree-editor war stories → Zettel test obligations

Production incidents from tree-as-truth editors (Slate, ProseMirror, Draft.js, Lexical),
recorded so each becomes a **named regression test, fuzz property, or correction rule**
(mostly Slice 4+). The claim "this failure family is structurally impossible in Zettel"
is only worth making if there is a CI artifact per family that proves it.

Format per entry — keep them terse:

```
### <editor> — <one-line symptom>
- Trigger: <user action / concurrent pair / content shape>
- Root cause family: <see families below>
- Zettel counterpart: <test/property/correction name, package>
- Status: todo | property exists | regression committed
```

## Failure families (from the 2026-07-19 review)

| Family | Tree-editor mechanism | Zettel structural answer | CI artifact (planned) |
|---|---|---|---|
| Normalization loop / cascade | write-time normalize re-triggering itself | corrections are read-time pure; repairs are ordinary txs | correction determinism + convergence property |
| Silent content loss | schema fitting / normalize deleting "invalid" children | loss only via ops naming deleteIds | fuzz invariant: no position vanishes without a delete op |
| Duplication | positional identity + re-entrancy / collab bootstrap race | (agent,counter) identity; idempotent merges | convergence + id-uniqueness invariant |
| Crashing render | render throws on schema-impossible state | projection totality | projectionTotality (exists; gains teeth in Slice 4) |
| Position / comment drift | stored offsets + step mapping | anchors only; offsets ephemeral | anchorStability oracle (Slice 2+) |
| Undo corruption | normalization injects un-undoable mutations | undo = invert of a value; history is only real txs | invert round-trip property |
| Sync divergence | binding between tree truth and CRDT shadow | single truth; convergence is a model property | convergence (exists, CI since Slice 1) |

## Entries

### Slate — (fill in: the normalization incidents mentioned 2026-07-19 — loss, duplication, crashing editor)
- Trigger:
- Root cause family:
- Zettel counterpart:
- Status: todo

### Zettel (self) — raw causal delivery diverges on coincident-anchor concurrent inserts
- Trigger: two (or three) concurrent transactions from distinct agents whose splice
  `insert.after` anchors are the SAME position id (or both "doc-start") — e.g. two agents
  typing at the same offset, or three-way coincident inserts (`arbCoincidentInsertTriple`).
  Minimal instance: base doc `"x"`; agent a inserts "A" after doc-start; agent b inserts "B"
  after doc-start. Delivering raw (no rebase) in order [a,b] yields "BAx"; in order [b,a]
  yields "ABx" — order-dependent, with no tie-break rule to make it commute.
- Root cause family: Sync divergence — but scoped narrowly. `rawDeliver` (buffer-until-
  causally-integrable, Yjs-style raw apply with no rebase) has no total-order tie-break at a
  shared anchor, unlike `rebase`/`apply` which do resolve this deterministically via the
  existing rebase composition. The delivery-order survey (400 concurrent-splice/mark / 300
  marker-block / 300 cross-agent-splice / 200 coincident-insert-triple, `pnpm -s test
  packages/fuzz/src/delivery-order.test.ts`) found divergences ONLY where transactions
  shared an insert anchor. `marker-block` (turnInto/indent, LWW-by-id, no positional anchor
  dependency) was fully order-free across all 300 draws.
- Zettel counterpart: `deliveryOrderFree` / `rawDeliver`, `packages/fuzz/src/delivery-order.ts`;
  pinned by the regression `"regression: raw delivery diverges on two concurrent same-anchor
  inserts (coincident-insert minimal case)"` in `packages/fuzz/src/delivery-order.test.ts`.
- Routes to: **outcome 2** — undo reconciliation (Task 4) may rebase a transaction over its
  own subsequent local transactions (safe, no cross-agent raw delivery involved) without
  needing full rebase-over-everything; the remote coincident-anchor case remains a documented
  v1 edge (two remote agents' concurrent inserts at the same anchor can still interleave
  differently under raw delivery — out of scope for this slice, tracked separately).
- Status: regression committed

### Zettel (self) — cross-agent liveness LWW race is agent-name-ordered, not causally-ordered (does NOT diverge)
- Trigger: agent Z deletes position p, then undoes (revives p in place — real engine, same ids);
  a DIFFERENT agent A, whose name sorts BEFORE Z's, then deletes p again, causally AFTER the
  revive (built against the post-revive doc). Minimal instance: base `"p"`; agent "z" deletes,
  undoes; agent "a" deletes the revived `p` afterward.
- Root cause family: not one of the table's families exactly — a comparator-semantics gap.
  `pidCompare` (`packages/model/src/ids.ts`) is AGENT-FIRST then counter, so the liveness
  register's LWW winner is decided by agent name, not by causal recency. A same-agent chain is
  exact (monotonic counters), but a causally-later CROSS-agent write is only guaranteed to win
  when its agent name also outranks the earlier op's agent name. In the adversarial pairing
  above, "a" < "z" by pidCompare, so agent A's causally-later delete silently LOSES the race —
  `p` stays live, contrary to naive "last write wins" intuition.
- Delivery-order impact: re-ran the Task 1 survey (`packages/fuzz/src/delivery-order.test.ts`)
  with two new revive-family generators (`arbSameAgentDeleteReviveDelete`,
  `arbCrossAgentReviveThenDelete` in `packages/fuzz/src/arbitraries.ts`; 300 draws each,
  covering BOTH agent-name orderings) — **zero divergences**, run repeatedly. The asymmetry does
  NOT bite as a raw-vs-raw or raw-vs-rebase divergence: because the register's winner is the
  pidCompare-max over ALL ops that ever touch an atom (`spliceRuns`,
  `packages/model/src/ops.ts`), and max is commutative/idempotent, every causal delivery order
  agrees on the same (surprising-but-consistent) outcome regardless of interleaving. Pinned by
  `"regression: revive-family cross-agent race is order-free even in the adversarial agent-name
  pairing (asymmetry does not bite as a divergence)"` in `delivery-order.test.ts`.
- Zettel counterpart: `arbSameAgentDeleteReviveDelete` / `arbCrossAgentReviveThenDelete`,
  `packages/fuzz/src/arbitraries.ts`; the regression above, `delivery-order.test.ts`.
- Routes to: **outcome 2 stands** (Task 1's Bucket-2 classification is unchanged — divergences
  are still only at coincident-insert anchors). Task 8's escalation criterion (a genuine
  order-dependent divergence) was NOT triggered, so the counter-first Lamport-seeded comparator
  switch was intentionally NOT implemented in this slice. Flagged here so Task 10's ADR 012 can
  document the asymmetry itself as a known semantic caveat of the current agent-first
  comparator — a real "wrong-looking but convergent" edge, independent of whether it ever
  becomes a delivery-order bug.
- Status: property exists (regression committed); comparator switch not implemented (capture,
  not fix — time-boxed per the Task 8 brief).

### Zettel (self) — the round-trip gates couldn't distinguish toggle from walk-back
- Trigger: every undo gate written before M3.1b's range-selection burst-coalescing tests asserted
  a ROUND TRIP — edit → undo → doc restored to the pre-edit state; undo → redo → doc restored to
  the post-edit state. `History`'s real behavior is single-level (`topUnit` always reads the
  log's tail; `undo()` appends its inverse as an `"undo"`-kind tail entry, so a second consecutive
  `undo()` with no edit in between REDOES the unit just undone instead of walking back further —
  see ADR 012's Consequences). Every existing gate passed anyway, because a single-level toggle
  satisfies a round-trip assertion just as well as a real multi-level walk-back would: undo once,
  the doc is restored; undo-then-redo, the doc comes back. The gate could not tell "this system
  walks a stack" from "this system toggles one item" because it never asked the question a second
  time in a row.
- Root cause family: Undo corruption — but inverted from the table's framing. The table's entry
  worries about normalization injecting un-undoable mutations; this incident is about a *test
  design* blind spot — a correct, working undo engine (single-level, by design, per ADR 012) whose
  real scope boundary went unpinned for slices because nothing ever chained two undos of distinct
  units and checked where the second one landed.
- Zettel counterpart: `packages/view-dom/src/mount.undo.test.ts` — the passing characterization
  `"v1 undo engine is single-level: consecutive undo toggles the last edit (redoes it) -- accepted
  limitation, see follow-up"` plus the skipped RED
  `test.skip("[FOLLOW-UP: undo-engine multi-level] two edits in separate bursts: undo, undo -> both
  undone; redo, redo -> both back")`, and ADR 012's new Consequences entry documenting the same
  limitation for the undo engine itself.
- Lesson: a round-trip assertion (`edit → undo → restored`, `undo → redo → back`) is structurally
  blind to whether undo walks a stack or toggles a single slot — both satisfy it identically. Only
  a **multi-step, monotonic-progress assertion** (two edits, two undos, check the doc reflects
  *neither* edit, not just "not the last one") can distinguish them. Any future undo/history
  surface needs at least one gate shaped like that, not just a round trip, or a single-level
  engine can ship for milestones while every existing test insists it's already multi-level.
- Status: regression committed (characterization + skipped-RED pair); ADR 012 updated;
  multi-level walk-back itself deferred to the named follow-up slice ("undo-engine multi-level").

## Capping the harness is a bug report (2026-07-23)

The multi-mark undo gap hid behind a deliberate cap in `path-invert-differential.test.ts`: the corpus
generated at most one mark op per burst. The cap was added to keep the fuzz green — which is exactly the
tell. The defect was `invert` drifting from the blessed base-diff design (undo-slice §B) into per-op
telescoping against forward states; a surviving forward-no-op mark widened onto a revived atom that no
inverse neutralized. **Lesson: if you find yourself narrowing the harness to keep it green, you have
found a bug, not a scope boundary. The narrowing should page the architect.** Fixed by restoring the
base-diff (splices-first, then diff `before` vs the splice-undone doc), with the cap removed in the same
slice and a full-walk equivalence differential guarding the shipped local optimization.

## "Revision 43" — full-space is the default, live is a filter (2026-07-24)

Rendering the homepage record (Phase 3) after the first editorial edit produced `Revision 43`
where the page should read `Revision 4`. The edit was a delete of the character `3` followed by
an insert of `4`; both landed correctly in the record. The bug was in the *reader*: the
projection's block walker concatenated every text run following a marker — including the
**tombstoned** `3` — so the dead atom and the live `4` rendered side by side. Deletion never
removes; the `3` was still right there, holding its seat, exactly as designed. The reader just
forgot it was dead.

- Trigger: any read of block text over a document that has had *any* deletion inside a block.
- Root cause family: full-space vs. live-space confusion — the store yields **all** runs
  (tombstones included); live text is a *filter* (`!run.deleted`) the reader must apply.
- Zettel counterpart: `tools/homepage` `jsonToBlocks` now skips tombstoned text unless
  `showDeleted`; the `first-homepage-edit` gate pins it (revert-the-edit-and-compare).
- Status: regression committed (homepage first-homepage-edit gate).

**Lesson: full-space is the default space — live is a filter you must apply, every time.** The
same trap has now bitten four independent consumers of the serialized record (the cross-val
writer, the abstract truncated at LEAF_TARGET, this dead-run concatenation, and — see the next
entry — the *mark offset index* inside the very function this story fixed); tombstones are the
model's greatest strength and its most reliable footgun for a fresh reader. Every new consumer
that reads run text should decide, explicitly and per-read, whether it wants full space or live.

## The fourth strike — fixing a function on one axis and leaving the other (2026-07-25)

The "Revision 43" fix above made `jsonToBlocks` skip tombstoned **text**. It left the **mark offset
index** in the same function counting them: `record.ts`'s `runStart` advanced over *every* run
(`offset += r.kind === "text" ? r.text.length : 1`, no `deleted` filter) while the block's `text` was
now live-filtered — and the block's mark window was then computed as a full-space base plus a
live-space length. So the function was internally inconsistent: one coherent space on the text axis,
another on the mark axis, and a hybrid where they met.

Found a year of edits later (in projection terms: after the opening paragraph accumulated 40
tombstoned positions) by a differential built for an unrelated question — homepage seq-LWW vs the
model's `attributesAt`. It flagged the block as "offset-space skewed, not compared"; disposing of
that flag by comparing *covered text* instead of indices is what exposed the defect.

- Trigger: any block containing an intra-block tombstone, with an inline mark anchored after it.
- Symptom: every such mark rendered **+deadWidth** to the right of its words — two glosses on the
  homepage's opening paragraph landed on mid-word garbage (`interpretation at read time` →
  `writing the record. The mod`) — and any mark pushed past the block's range gate was **dropped
  silently** (a third gloss vanished). `attributesAt` was correct throughout.
- Why no gate caught it: the publish **golden gate round-trips `extract(index.html)`**, whose doc has
  no tombstones, so live space == full space on that path and the defect is invisible to it. The
  golden gate can never see a record→render defect. The shipped page stayed correct only because it
  predated the edits; the next republish would have shipped the corruption.
- Zettel counterpart: `record.ts` now resolves marks in the block's own space (live when projecting,
  full under `showDeleted`) and stops dropping in-block marks; a new **projection regression gate**
  (`tools/homepage/test/projection-marks.test.ts`) renders the real record and asserts every reported
  mark's covered text is attested by `attributesAt`, plus no attested mark is missing. That is the
  gate the golden one was never designed to be.
- Status: fixed in this slice; full write-up `docs/mark-lww-atemporality-finding.md` § Disposition.

**Lesson (sharpening the one above): "fixed" belongs to a *read*, not to a function.** A function that
reads the record on two axes must choose its space on each one, and a fix filed against one axis is not
evidence about the other. When you fix a full-space/live-space bug, enumerate every axis that function
reads — text, offsets, ranges, indices — and state the space for each.

## Three gates that were green for the wrong reason (2026-07-26)

Red-before-fix was already house practice: a gate nobody has watched fail is not yet a gate. The
mention-routing slice found the limit of that rule. **Red-first proves a gate CAN fail. It does not
prove the gate fails for the reason it claims.** Three gates in one slice passed red-first and were
still vacuous; all three were caught by attacking the gate rather than the code — deleting the exact
line the gate purported to guard and demanding the failure.

- **The pin that never touched its own arithmetic.** The reader's inline-object branch advances a
  block's position range with `block.end += 1`. Its planned gate — a bold span *after* a mention still
  covering its own words — passed with that line deleted. `block.end` bounds `blockMarks`' **scan**
  rather than shifting offsets, so removing it truncates the block's LAST position out of the scan and
  nothing else. A mid-block mark is structurally blind to it. The honest gate puts the mark at the
  block's end, where it fails `'bol'` for `'bold'`.
- **The assertion against `undefined`.** The inverse-never-wakes pin read `undo.txn`, but `Inverted`
  is `{barrier: false, tx} | {barrier: true}`. `mentionedSeats(undefined)` returns `[]` by its own
  quarantine rule, so the assertion passed while testing nothing — and the *plan text* had specified
  `.txn!`, so the error survived both authoring and review. It only surfaced when the second `invert`
  call threw. Correct shape: **prove the fixture is what you think it is, then prove the property** —
  assert `barrier === false`, assert the undo carries `deleteIds` and the redo `reviveIds`, and only
  then assert neither wakes anyone.
- **The tautological baseline.** A characterization gate for a moved function is only evidence if its
  expected values were captured from the **pre-change** implementation. Old behaviour is the truth the
  new code must match; a baseline recomputed from the new code asserts that the new code equals
  itself. Capture the baseline first, in a separate step, and paste it in.

**Lesson: red-first and mutation are two different questions, and both are cheap.** Red-first asks
"can this test fail?" Deleting the guarded line asks "does it fail for MY reason?" — the second is
what distinguishes a gate from a coincidence. Do it for every pin whose claim names a specific line,
and be suspicious when a gate's subject is a scan bound, a range end, or anything whose absence
degrades an edge rather than the middle: those fail only at the boundary, so a fixture aimed at the
middle will pass forever.

**Corollary for plans:** a plan's code snippets are a defect source with the same authority as code
(this repo has priors — four defects in one slice came from its plan's own text). A snippet asserting
against a mistyped field is invisible in review precisely because it looks like a passing test.

## The bug that was right most of the time (2026-07-26)

Julian, mid-session: *"the positioning is broken"* — a comment card pinned at the top-right of the
homepage while its highlighted text sat far down the abstract. The rail had measured its anchor by
collapsing a `Range` at `anchor.from` and reading `getBoundingClientRect().top`.

**In Blink a collapsed `Range` is only *sometimes* measurable**, and nothing at the call site says
which case you are in. Measured in Chromium against a copy of the record, two live anchors:

| anchor | `startContainer` | span range | collapsed |
|---|---|---|---|
| `single continuous sequence of positions` | a text node holding **one collapsed space**, point at its end | `{top: 458.98, h: 30}` | `{0,0,0,0}`, **0 client rects at both offsets** |
| `begins from the opposite promise` | `"So Zettel "` (length 10) | `{top: 1724}` | **1 rect at every offset**, top 1723.88 |

A node that paints no box has no caret box either. An anchor lands on exactly such a node whenever
its phrase begins just after a mark boundary, because the space before it is then a text node of its
own. So *those* cards reported `anchorY` 0 — and 0 packs to the top of the page — while their
neighbours in ordinary text measured correctly.

Three things kept this alive since the rail was written (`6045462`):

- **Partly-right output doesn't read as a broken measurement.** A rail where most cards are right and
  one is at the top looks like a misplaced card, not like arithmetic that returns zero. A total
  failure would have been reported in an afternoon.
- **The pure function was tested; the measurement feeding it was not.** `layoutRail` has real unit
  tests and was never at fault — it was fed zeros and packed them faithfully. Testing the algorithm
  proves nothing about the values handed to it, and the seam between them is where nobody looked.
- **jsdom is structurally blind here.** It has no layout: every rect is zero for the broken *and* the
  fixed form, so no headless pin could ever have gone red. The gate that finally caught it fakes the
  one measured asymmetry — collapsed is unmeasurable, span is measurable — and cites the Chromium
  numbers above, because a fake that isn't grounded in a measurement is just a second opinion from
  the same author.

The fix measures the anchor's **span** (`from → to`), which covers real text by construction and so
cannot land on a boundary. This is also the explanation for a fact that had been sitting in plain
sight: the highlight path built the same span range and was *always* right. **When one code path
works and its neighbour doesn't, the difference between them is the bug** — here, four lines apart in
the same file.

**Lesson: "it works for most inputs" is a weaker signal than "it fails for all of them."** Prefer a
measurement that cannot reach the degenerate case (a span over real text) to one that must be right
about which case it is in (a caret at an arbitrary boundary). And when a DOM measurement is the
subject, note explicitly in the test whether the headless realm can see it at all — five slices in a
row now have found defects only a real browser could show (`0afefdf`, row 9, row 12, this one).

## Three verification moments from one slice (2026-07-27, `zettel watch`)

Not failures — the opposite. Three points in building the doorbell where the *verification* did the
work, each a different shape, recorded because the shapes generalise.

**1 · The fixture was wrong, and the test said so before the implementation was blamed.**
`decideWake`'s first test built its own mention run as `kind: "object"`. The record says
`kind: "inline-object"`. Every positive case was therefore asserting against a mention
`mentionedSeats` could not see — and every *negative* case passed for free, because "no wake" is
what a fixture with no readable mention produces. It surfaced only because the wake cases were
written alongside the skip cases: a file containing only skips would have been green and worthless.
The correction was to copy the shape out of `julian.800-817.json` in the live record and pin it with
a fixture assertion. **Rule: when a test's negative space is its happy path, the fixture is load-
bearing and must be proven against real data, not authored from memory.**

**2 · A flaky gate was diagnosed, not re-run.** The burst test asserted `prompts.length === 1` and
failed 3 runs in 6. The temptation is to widen a timeout. The actual finding was that the assertion
was about **the filesystem's timing, not the code**: whether five files land inside one debounce
window depends on how fast `fs.watch` reports them. The collapse itself was already gated
deterministically one level down, in `watch-queue.test.ts`, with no filesystem involved. So the
verb-level test was re-aimed at the property that level actually owns — every summons briefed
exactly once, none eaten, none doubled — and went 8/8 over 8 runs. **Rule: a flaky gate is a
mis-aimed gate. Ask what the layer owns before you ask for more milliseconds.**

**3 · The end-to-end read the reason, not the outcome.** `--dry-run` printed
`spawn for cc/watch-e2e — roster empty or unreachable` against a butler that was demonstrably
reachable and genuinely empty. Routing was *correct*; a test counting spawns would have passed, and
did. The defect was that `fetchRoster` returned an empty `Set` for both "the butler said nobody" and
"I could not ask the butler", destroying — before `routeWake` could report it — exactly the
distinction the spec requires `--dry-run` to surface. Now `{reachable, seats}`, three distinct
reasons, pinned. **Rule: when a spec requires an explanation, gate the explanation. Behaviour that is
right for an unstated reason is one refactor away from being wrong for a stated one.**

**The ledger's middle row, for scale.** Mention→dispatch decision measured at **0.87 s** against the
**668 s** hand-noticed baseline: **768× before a model ever thinks.** The doorbell's own latency was
never the problem the bar was worried about — noticing was.

## A test that models a reader is a reader (2026-07-28, ADR 019)

ADR 019 made a mark `remove` name the op id it retires. Its compatibility section is explicit that
this is an **every-reader-updates-together** change: a reader that does not know the id-form resolves
wrongly, so `attributesAt`, the projection indexes, the CLI and serialization all land in one slice.
Four readers named. Six found in the code. And then a seventh, which no grep over production code
could ever have surfaced.

The headline gate — `gloss-migration-lww.test.ts`, committed months earlier as a failing `todo`
precisely so this defect could not be forgotten — **stayed red after the migration was fixed.** The
migration was correct: it emitted `retireMark(op, id)`, the model resolved it, the record's own
reading resolved it. What still resolved the retired original was the test's own helper:

```ts
// Mirrors record.ts's marksInRange dedup EXACTLY: ... the winner is whichever op
// appears LAST while iterating doc.markOps in its current (post-round-trip) array order
const lwwWinners = (doc: Doc): Map<string, MarkOp> => { /* hand-written copy */ };
```

It said EXACTLY, and it had been exactly right when it was written. `marksInRange` then gained a
retirement clause and the copy did not — going stale **in precisely the way the ADR predicts for any
reader ignorant of the id-form.** The ADR's own blast-radius list had a member inside the test suite.

**The aphorism, finally stated: a test that models a reader is a reader.** A hand-written mirror of a
production rule is not test scaffolding; it is a second implementation, subject to every
coordination obligation the first one has, and uniquely dangerous because it is invisible to the
sweep you run over `src/`.

**The fix is not "never model a reader"** — modelling the ORDERING rule was this file's actual job,
and the second test in it pins that mechanism deliberately. The fix is to **split the mirror by
clause and import the half that isn't your subject.** `lwwWinners` now calls `retiredSet`/
`isLiveClaim` — the same functions `record.ts` calls — and keeps only its local dedup loop. What you
are testing, model; what you are merely standing on, import.

**Rule for any every-reader-updates-together change: grep the tests too, for hand-written copies of
the rule you are changing.** They will not fail in a way that names them.

## Convergence is necessary but not sufficient (2026-07-28, ADR 019)

ADR 019's own gate list asks for a fuzz: *"random interleavings of add / id-remove / re-add across
agents converge to identical docs regardless of delivery order."* It was written in good faith and it
is the wrong gate to rely on. **Measured**: delete the retirement guard from `attributesAt`, and the
convergence property stays **green**.

The reason is the thing the whole ADR is about. `pidCompare` LWW is a commutative, idempotent max —
it converges *beautifully*, by construction, no matter what. Order-independence was never the broken
property. **The bug converges perfectly well; it just converges on the wrong answer.** A gate that
only asks "do all deliveries agree?" cannot see a defect whose whole nature is that all deliveries
agree on something false.

What does bite is a **differential against the ground truth the mechanism claims to model**:

> retiring an op by name is indistinguishable from that op never having been written

Delete the guard and that goes red immediately. It is also the stronger statement — it catches a
retirement that additionally suppresses something *else* (which is exactly what a key-form remove
does, and exactly what retirement must not), where "the retired value doesn't appear" would not.

**Lesson: for any LWW/CRDT register, convergence is table stakes, not evidence.** Ask what the
mechanism claims to be equivalent to, then assert that equivalence directly. Convergence tells you
the replicas agree; only a differential tells you they agree on the right thing.

**Companion finding, same slice: a generator that never generates the case is worse than no
generator.** The first attempt bolted a retire-an-existing-op branch onto the existing
`arbConcurrentPair`. The suite went green. It had produced **0 retirements across 5000 runs** — the
generator's bases (`arbBaseDoc`) carry no `markOps`, so the branch could never fire. Green, fast, and
reading exactly like coverage. It was reverted for a self-contained property whose population is
**fixture-checked by an explicit test** ("the generator really does produce retirements that name
real ops", asserting a floor on how many). **Prove the fixture before the property applies to
generators too — and the assertion belongs in the suite, not in the session that wrote it.**

## The generator that certified nothing, twice (2026-08-01, M2.5 Task 2)

Knowing the war story above does not immunize you against it. Julian's framing, verbatim,
because it is sharper than any paraphrase: *"I quoted it while committing it."*

M2.5's Task 2 plan specified the round-trip generator's exact code: `arbInline`'s `spans` field
was `fc.constant([])` and its `text` alphabet was `/^[a-z ]{1,20}$/`. The task's own dispatch
cited this file's "generator that never generates the case" entry by name, as a warning to watch
for narrowing. The generator that shipped in the first review pass had, itself, never generated
a single span or a single markdown-special character, across **500 green runs**. Same defect,
same author's own warning, restated while committing it.

The blind spot was not empty. A review pass attacking the code directly — not the generator —
found three real defects sitting entirely inside it: a bold/link span sharing a code span's
boundary silently dropped its own delimiter (`serialize.ts`'s opens/closes loop `continue`d past
the code-span branch before running); no escaping existed for plain text that merely looked like
markup (a leading `-`, a literal `**b**`); and two spans sharing a range could come back in
either array order depending on which parse path matched, with no canonical order defined
anywhere. None of the three needed an exotic input — the FIRST widened run, spans and specials
both turned on, found the first of them in under a dozen samples.

**The upgrade, not just the fix: every property generator now carries a coverage
self-assertion.** Not "every block kind appears" (that bar is too low — it was already
satisfied, and it caught nothing) but "every interesting SHAPE within each kind appears": at
least one span of each type, at least one markdown-special character in plain text, at least one
genuinely nested pair. `round-trip.test.ts`'s `GENERATOR COVERAGE SELF-ASSERTION` test is the
first instance of this rule — it samples 500 draws and asserts floors on span count, span-type
coverage, special-character presence, and nesting, so a FUTURE narrowing (deliberate or
accidental) fails loudly here before it can hide behind a green property run again.

**Lesson: citing the lesson is not the same as applying it.** A generator's shape is a claim
about what the property has actually checked, and that claim needs its own falsifiable test —
the same discipline "prove the fixture before the property" already asks of the DATA a property
consumes, one level up, applied to the GENERATOR itself. Reading the war story is necessary and
not sufficient; write the assertion.

**And then the rule met its own limit, in the same task.** With the self-assertion in place and
green, an eleven-line hand probe still found a corrupting case it had never generated: a
paragraph whose literal text is ` ```ts ` exported unescaped and came back a *code block*. The
assertion proved spans and special characters because those were the territories we had just
been burned in. Julian's phrasing, kept verbatim because it names the failure exactly:

> **A coverage self-assertion asserts the territory you thought of.**

**The fix is structural, and it is this repo's usual move: derive the territory from the
grammar, not from memory.** `parse` recognises a finite, enumerable set of line-start
constructs, so that set is now exported as data — `BLOCK_START_CONSTRUCTS` (`parse.ts`) — and
the coverage assertion sweeps it mechanically: every construct the parser recognises must be
generated as literal text at a block start and must survive the round trip. The list is
load-bearing rather than documentation, because `startsNewBlock` is built FROM it instead of
re-stating the checks; a construct added to the dispatch without an entry is a real parsing bug
(a paragraph silently swallowing the following line), not merely thinner coverage.

The payoff is the part worth copying: when tables arrive as a block construct, they join the
generator's coverage **on the day they join the parser**, by construction rather than by
somebody remembering. Same one-source-of-truth shape as the seat grammar and `agentColor`.
An assertion over a hand-written list is a better assertion; an assertion over the grammar's
own list is a closed loop.

## The did-I-miss-one sweep (2026-07-28, ADR 019)

Two of ADR 019's six readers were found by neither a failing test nor review. They were found by a
step written into the plan as its last item, which asked a question rather than ran a command:
*is there a fourth resolution loop anywhere that I have not updated?*

```bash
grep -rn 'action === "remove"\|action === "add"' packages/*/src tools/*/src | grep -v isLiveClaim
```

It surfaced `attribution.ts`'s `markAuthorOf` — which answers "who bolded this?" and whose own
comment reads *"The IDENTICAL LWW fold as attributesAt"*. It was identical, faithfully, **including
in not knowing about retirement**, so it went on crediting the author of a claim that was no longer
live. Nothing was red. Nothing would have gone red: no existing test asks who authored a retired
mark, because until that day a retired mark could not exist. The same sweep found the writer-side
`anchorAddOp` twins, which choose the op a retract will NAME — unfiltered, a second retract names an
already-dead op and leaves the live anchor standing.

**The upgrade: for any change whose correctness argument is "every reader updates together", the
sweep is a mandatory step, not diligence.** Such a change has a property no ordinary change has —
**its blast radius is not visible from any single call site**, and the tests that would catch a
missed reader are exactly the tests nobody has written yet, because the new state they'd assert on
was unreachable before this slice. Red-first cannot help; there is nothing to make red.

Concretely, at the end of such a slice: grep for the *shape* of the rule you changed (not its call
sites), exclude the file you fixed it in, and read every hit. Then grep the tests for hand-written
copies (see *A test that models a reader is a reader*). Budget for the sweep finding something —
on this slice it found three things, and one of them was in the test suite.

### (add entries as they are remembered — one incident per entry, no matter how small)

## "Pre-existing" is a provenance claim, and git is the only witness (2026-07-30, M1.5)

`npx tsc -p tools/zettel-cli/tsconfig.json` reported four errors during M1.5. Two implementers, in
two different tasks, described all four the same way in their reports: *pre-existing, untouched by
this task*. The controller repeated it once. Nobody had asked git.

```bash
git cat-file -e 9c70edd:tools/zettel-cli/test/paths.test.ts
# fatal: path ... exists on disk, but not in '9c70edd'
```

`test/paths.test.ts` did not exist at the branch point. It was created by Task 1 **of this slice**,
and its `assert.ok(args[1]!.includes("tsx"), args[1])` passed a `string | undefined` where the
message parameter wants `string` under `noUncheckedIndexedAccess`. The branch was introducing a new
type error and reporting it as inherited.

The label was plausible every time it was applied: the file *was* untouched by the task doing the
reporting, and three of the four errors really were old. "Pre-existing" is true of the other three,
and each implementer checked the only thing it could see — its own diff. But **the claim is about
history, not about a diff**, and a file-level check reported as a branch-level fact is how a
regression acquires an alibi.

The rule: *a defect is pre-existing when git says so, not when it is convenient.* One
`git cat-file -e <merge-base>:<path>` settles it, and it costs a second.

The near-miss underneath it: the controller's own earlier "tsc is clean" reading was itself a false
negative — the command had been run as `cd <dir> && npx tsc`, and this harness intermittently
swallows the output of that shape. A clean result that arrives via a channel known to drop output is
not a clean result. Re-run to a file (`> out.txt 2>&1`) and read the file.

Companion to *"a test that models a reader is a reader"*: both are cases where a true-sounding
sentence was accepted in place of the one check that could falsify it.

## A test no script reaches is documentation wearing a test's clothes (2026-07-30, M1.5)

Three separate test files, in three packages, existed and passed and were reached by no command
anyone runs.

- `tools/collab-proto/test/seat-grammar.test.ts` — 8 tests, including the *only* proof that a
  newly-minted seat grammar still admits every seat the live record has ever written.
- `tools/newsprint/e2e/surface.e2e.ts` — the two gates that drive a real browser against a live
  record, and the only ones that could have caught the defect they were written for.
- `tools/homepage/web/*.test.ts` — **15 files, 114 tests**, dark for an unknown stretch:
  attribution, gloss slips, mention menu, presence, rail, selection, mark decorations.

None was a bad test. Each was written carefully, passed when named directly, and was reported in a
slice summary as part of a passing count. **The content was right and the wiring was absent**, and
a suite reads exactly the same either way — which is the whole problem. A count that includes a
file nobody runs is not a smaller number than it claims; it is a different claim.

The first two were caught by a reviewer noticing the *shape* — "does anything actually invoke
this?" The third was caught by the gate built afterwards, on its first run.

The root cause of the collab-proto one is worth keeping, because nobody did anything wrong:
`git log -L` shows the script was once a glob, was split into two explicit lists when one test
needed a different loader, and when the second list was later deleted the first outlived its only
reason to exist. **Every step was correct; the end state was a trap.** Globs do not have this
failure mode — restore the glob rather than remember the list.

The gate: `scripts/test-files-are-reachable.test.ts`. It **expands** the declared patterns
(vitest includes, Playwright projects, package.json script tokens) with `globSync` and compares
against the files on disk — rather than matching filenames against patterns, so it contains no
glob matcher of its own to get wrong. It asserts a floor on the candidate count so it cannot pass
vacuously, and it **ships with zero allowlist entries**. It runs inside `pnpm test`, deliberately:
a gate against orphaned tests that is itself orphaned would be a joke with a long fuse.

Proved by re-creating both historical failures: collapse the collab-proto script back to a file
list → 14 orphans named; delete the newsprint Playwright project → `surface.e2e.ts` named.

Companion to *"a test that models a reader is a reader"* and *"'pre-existing' is a provenance
claim"*: three cases where a true-sounding count stood in for the one check that could falsify it.

## Fix the prose, never the gate (2026-07-30 → 2026-07-31, row 24 and M2 Task 8)

Row 24 is the origin, and it is worth re-reading because the repo got it wrong once already.
`help.ts` said, in the M1.5 era: *"No verb prints block handles yet — open threads in the
editor"*, and a review pass quoted that sentence as evidence the front page was being honest
about a gap. **The assessment was wrong, and it downgraded a blocker to a nicety for three
weeks.** `tools/newsprint` — the editor `zettel edit` actually starts — had no comment, thread,
or marginalia affordance *at all*; those organs were deliberately deleted when newsprint was
stripped off the homepage surface. The sentence was not disclosing a gap. It was directing a
cold agent through a door that did not exist, and walk 2's own acceptance scene died there: a
stranger with prose in their record got `(no comments)` and no way to make one.

M2's Task 8 handed the repo the mirror-image version of the same mistake, and this time the
gate itself said so before anyone had to notice by hand. `tools/zettel-cli`'s suite carried a
test titled to the effect *"newsprint has no comment surface"* — row 24's alarm, built when
that was true. Task 4 shipped the selection affordance; the sentence the test's own failure
message asserted was now **false**, and the test went red for exactly the reason it was built
to catch: a shipped claim about the product had drifted from the product. The tempting fix is
visible from across the room — delete the assertion, or invert it to `"comment surface exists"`
and move on. The controller's ruling, against the implementer's own instinct to treat the
failure as "stale, out of scope": **that red is row 24's mechanism working exactly as
designed, and shipping the inverse falsehood would repeat row 24's own defect in mirror
image.** A test that says false things about the product is the same failure whichever
direction the false sign points.

The fix landed in the same commit as the feature that made the old sentence false, not carried
forward to "later" — a red assertion that rides along through subsequent tasks stops being a
signal and becomes background noise, which is exactly how row 24 survived three weeks the first
time. And the re-pointed prose was signed off rather than accepted quietly: each clause
(*visible / answerable / resolvable / reopenable*) now traces to its own gate, so the row-24
defect class — a claim nobody is checking — still fires the day any one of those four stops
being true.

**Lesson: a failing gate that asserts something false about the shipped product is not a
nuisance to route around — it is the alarm working.** The fix is always to make the sentence
true again, never to make the alarm quieter, and the direction of the falsehood (the product
promises less than it does, or more than it does) doesn't change which repair is correct. Only
one repair is ever on the table: **fix the prose, never the gate.**

## A disclosed negative is one that can itself go red (2026-07-31, M2 Task 11)

M1's presence work had already found four consecutive slices whose decisive defect was
invisible to jsdom — a menu clipped off-screen, a gloss gesture, a detached card, a collapsed
Range measuring zero. Task 11 went looking for the fifth in a real browser on purpose, and this
time the search itself was the interesting result: **three separate techniques, each aimed at
forcing Blink to return a wholly-degenerate rect for a *non-collapsed* Range, and all three
came back measurable.**

- **Every wrap-boundary space in a six-word paragraph** under `white-space: pre-wrap` — a
  `Range` around each space character, one per wrap point. All measured a real top/bottom.
- **The leading empty paragraph's own marker-only span** — a `Range` around the lone `<br>`
  that stands in for an empty block. Non-collapsed, and still not zero.
- **A zero-width space (U+200B) typed between two words** — the character with the best claim
  to painting nothing at all. Still a real, non-zero rect.

The honest move here is not "prose saying couldn't reproduce" and it is not deleting the
suspicion either. `conversation.e2e.ts`'s final test pins **all three attempts as falsifiable
assertions** — `expect(r.top === 0 && r.bottom === 0, …).toBe(false)` for every candidate — so
the negative result is not a comment that ages silently out of anyone's attention. It is a gate.
**A comment saying "could not reproduce" never expires — nobody re-reads it, and nothing tells
them to.** This test expires on schedule: the day a future Blink (or a future CSS change in
this surface) makes any one of these three constructions paint a genuinely zero rect, the
assertion goes red and whoever is looking at the failure re-opens exactly the question this
entry is answering today. A disclosed negative that cannot go red is just an opinion with a
timestamp; one that can is still doing work years later.

**Companion, same task, same principle from the other direction — review culture from below.**
G3's brief specified comparing the anchor's *first* rendered span against the union's top. The
implementer measured first before writing anything: in ordinary block flow, the DOM-order-first
fragment of a contiguous anchor is *always* the visually topmost one (168.75px, confirmed for
both in the probe that shaped the fixture) — so "first span's top" can never differ from the
true union, and the brief's own comparison would pass on an implementation that measured only
`els[0]` and ignored the rest. Rather than ship the vacuous version because it was the one
specified, the implementer swapped to the anchor's **last** fragment — on a wrapped multi-line
anchor its top is the *bottom* line's top, which the same fixture proves differs from the true
(topmost) union by more than 5px — and mutation-proved that the new comparison actually fails
when the code regresses. **An implementer who replaces a mathematically vacuous assertion with
a mutation-proved one, on their own initiative, before a reviewer ever sees the vacuous version,
is doing the reviewer's job from underneath.** The deviation was logged and accepted rather than
silently substituted — the brief's wording was wrong, and saying so is part of the fix.

**Lesson: an inconclusive result is not the same shape as an untested one.** Where the code
would otherwise carry only a comment, pin the attempts as assertions against the specific claim
each one tests. "Could not reproduce" is evidence exactly as long as the mechanism that produced
it stays inspectable and re-runnable — make it a gate, not a note in a commit message.

## Silence at a boundary (2026-07-31, M2 — rows 27, 28, 29)

M2's own retrospective, in Julian's framing: **every serious defect this milestone uncovered
was a silent one.** Not four unrelated bugs that happened to land in one branch — one family,
found from three different directions by three different tasks, none of them looking for it.

- **Row 27** (`packages/model/src/ops.ts:65`) — `if (!facet) return doc;`. An `op:"island"`
  change (a `setResolved`, a reaction) applied against an unregistered island type is dropped
  with no throw, no warning, no counter. Because loading a record *replays* every txn through
  this same reducer, the drop is not confined to live edits: a thread resolved months ago reads
  as unresolved on any surface that forgot to register the island type, while `zettel read
  --comments` reads it resolved. Found when Task 3's own fixture failed 4/6 until the test
  registered the island — the root cause was one line, and the consequence was every surface
  that ever forgets that one call.
- **Row 28** (Task 8) — `editor.type()` with no resolvable selection falls back to the doc's raw
  end, which `positionCount` computes over the *whole* document including the hidden
  `marginalia` region `showBlock` deliberately doesn't render. `offsetToDomPoint` then throws.
  Not a silent failure in the usual sense — an exception — but the fallback's own contract
  ("insert at the end") is simply false under `showBlock`, and the failure mode is a crash
  standing in for a decision nobody made.
- **Row 29** (Task 11, in a real browser) — the sibling defect, one layer up: a live caret at
  doc-end resolves into that same hidden region, `applyExternal`'s caret restore throws, and the
  exception takes that turn's `notify()` down with it. The rail and pane simply stop repainting
  when a peer's write lands over SSE — no banner, no console line a user would ever see, nothing
  except a surface that has quietly stopped listening.

Three different mechanisms — a structural no-op, a fallback with a false contract, a thrown
exception swallowing a notification — but the shape underneath is the same one every time:
**something failed, and the system's response was to say nothing about it.** ADR 016 already
makes an unregistered island a *graceful barrier* on the invert path, deliberately — so "silence
is sometimes the right answer" is a real, considered position in this codebase, not a naive one.
The milestone's finding is that it is the right answer far less often than the code currently
assumes, and the three rows above are the receipts.

The presumption the follow-up design session starts from, recorded on the board rather than
left to be reconstructed from memory:

> **Writes refuse loudly. Readers skip visibly. Nothing ever goes silently.**

A write against an unregistered type, an unreachable offset, or a mid-block retract id gets a
refusal with a reason and a non-zero exit — the caller can still act on it. A reader replaying
history has to tolerate what it finds — that principle stands, validity is interpretation at
read time — but interpretation must *confess its omissions*: a counted, surfaced skip, never a
quiet one. Provisionally: row 27 is a counted-skip case, row 28 is a refusal case, row 29 is
containment (one bad resolution must never take `notify()` down with it).

**Lesson: a silent failure is not a smaller failure than a loud one — it is a deferred one,
paid later by whoever trusts the silence.** Every one of these three was found by someone who
happened to look directly at the mechanism rather than by a test noticing a wrong answer,
because a wrong answer is what a *loud* failure produces. A silent one produces no answer at
all, which reads exactly like nothing having gone wrong. The corrective is not "add more logging
where convenient" — it is deciding, deliberately, which side of the record's own boundary each
failure sits on, and giving that side its own guaranteed behaviour rather than leaving it to
whatever the nearest `if` happened to do.

**The question future reviewers inherit:** *can the caller distinguish this return from success?*
If not, the path is silent, whatever its comment says. The three members here were found from three
directions by three tasks, none of them looking — which is what a family without a detector costs.
ADR 021 (`docs/decisions/021-silence-at-a-boundary.md`) carries the rule; this is the question that
finds the next one. It is deliberately a question about the *caller's information*, not about the
author's intent or the presence of a comment: row 27's line carried an honest comment describing
exactly what it did, and was still the worst defect the milestone found.

**And the execution's own lesson, which belongs to this entry as much as the defects do: the plan's
text was the defect source in four of the seven tasks, plus a fifth of a different kind.** An
undercounted call-site list (the spec named two bare `reduce(applyOp, …)` sites; there were five —
three in `transaction.ts`, one in `liveness-register.test.ts`, one in
`packages/fuzz/src/delivery-order.ts` — and the three the spec did not name were visible only as
type errors — Task 1); a cross-channel leak that let one txn file be reported as *both* corrupt and
merely-uninterpretable, two true-sounding statements that cannot both describe what happened (Task
2); a position-id collision in a test fixture that would have made gates pass and fail for reasons
unrelated to the code under test (Task 4); and a checkable locational claim — "outside
`packages/model`" — that was wrong in the controlling brief and carried unchecked into the ADR and
board row 27 (Task 7, told in full two paragraphs below). Each was caught by a reviewer reading the
real source instead of trusting the brief — and the same discipline, applied once more while writing
ADR 021, separately found two further unwired `apply()` sites and a `SkipCode` member that nothing
emits (not defects the plan's text caused, but the same undercount habit showing up once more in the
document meant to close the account of it). **A brief is a claim about the code, not a reading of
it.**

**The fifth is the most interesting one, because it is not a wrong count or a wrong line — it is a
wrong premise.** The spec and the plan both said "the two replay engines," naming `loadDoc` and
`Store`. Execution found three: `txn-loop.ts`'s `applyExternal`, the live editor's own
peer-transaction path, which newsprint folds every SSE-delivered transaction through *independently*
of the `Store` — a real, live integration path the plan's premise had simply defined out of
existence by counting to two. Nothing caught this by rereading a number, because there was no wrong
number to reread; it took a Task 5 reviewer noticing that one running application has two
integration paths with opposite behaviour — one reporting a peer's undecodable op, one silent for
the identical op — and tracing that asymmetry back to what the plan had assumed rather than checked.
The fix was not a line edit inside an existing task: it was an entire additional task, 5b, added
mid-execution to close the path the premise's undercount had left open, because shipping the ADR
without it would have shipped a false central claim. A wrong count under-covers what you already
knew to look for; a wrong premise mis-shapes the plan before a single task is written, and it took
the same discipline — reading the real source instead of trusting the brief — to catch it, one layer
further up than the other four.

And the Task 7 locational claim named two paragraphs above earned its own footnote the hard way: the ADR's first draft, and board row 27
with it, said two of those five sites were "outside `packages/model`" — one of them
`packages/model/src/liveness-register.test.ts`, whose path says otherwise and always has. The claim
came from the controlling brief and was carried through unchecked, into the very passage arguing
that a call-site list assembled from memory is not a sweep. A reviewer caught it before merge; both
copies are corrected and the correction is recorded in ADR 021 §6(c) rather than quietly applied.
**The lesson is not "briefs are unreliable" — it is that a claim of the form "X is in Y" is checkable
in one command, and prose that argues for precision is exactly where nobody thinks to run it.**

## "typecheck clean" was indistinguishable from "typecheck never ran"

ADR 023's branch migrated `tools/newsprint` and reported `pnpm -w typecheck` clean at the end of
every task. The claim was true and meaningless: the root `tsconfig.json`'s project references cover
`packages/*` only, so the typechecker never looked at `tools/newsprint` at all. The gap surfaced by
accident — an implementer added a required field to a `WriteDeps` interface, which was a genuine type
error in two test files, and it reached them as a *runtime* `TypeError` under vitest rather than as a
compile failure. Running `tsc -p tools/newsprint` directly then turned up four more pre-existing
errors nobody had ever seen.

This is the silence family wearing an infrastructure costume. The other members of that family are
runtime: a `catch {}` that swallows, a sink nobody installed, a fallback that reports success. This
one is structural — the gate could not observe the directory, so its green light carried no
information about it, and there was no wrong number to reread because there was no number. A gate
that structurally cannot see a thing does not report "no problems"; it reports nothing, in a voice
that sounds exactly like "no problems."

**The lesson: a verification's silence is only evidence if you know what it was watching.** For any
gate you cite as proof, the cheap check is not "did it pass" but "would it have failed" — and for a
whole-repo claim, "which directories does it actually enumerate?" is one command. The branch fixed
its own directory, because a migration whose verification could not see the migrated code has not
been verified; the broader hole (every other `tools/*` directory is equally unseen) went to the
roadmap as its own row rather than being chased sideways mid-branch.

## The week the read-side bill arrived (2026-08-04)

The architecture's founding trade is **write-simple, read-smart**: no transforms, no rebases, no
merge conflicts — and in exchange, all complexity relocates to the read side. One week of living in
real records is the first time that bill has been presented, and it arrived exactly where the trade
said it would. Five `O(record)`-per-event reads (`mentionableSeats`, `decorationsFor`, `blockMarks`,
attribution, the sumtree revive fallback). Two one-owner violations (editor-vs-`Store`
materialization, the duplicate composition flag). And one near-catastrophe: a composition-seam bug
that minted a **duplicate `PositionId`** — the one invariant everything else stands on — caught only
by a whole-branch review that *measured* instead of read.

Not one incident lost data. Every recovery was performed from the record itself.

The taxonomy, because the three kinds have different futures:

1. **`O(record)` reads are our permanent tax.** The record grows forever, so an undisciplined read
   scales with *history*, not with *content* — the two diverge without limit, and a read that is
   instant on a young record is the same code that stalls on an old one. The sumtree,
   `changedChunks`, the keypress ADR (`docs/decisions/022-keypress-derived-state-locality.md`) and
   the `FallbackSink` are not optimizations we chose; they are **the maintenance contract** the trade
   obliges us to keep.
2. **Allocator sanctity is our unique obligation.** Permanent names demand it on **every** write
   path, without exception — other systems cannot even have that bug, which is precisely why nothing
   in the wider literature will warn us about it and no borrowed instinct will flinch at it.
3. **The rest was youth, not architecture.** Stale handles, missing `--json`, no `remove` verb, two
   butlers — ordinary immaturity, amplified because agents drive the CLI far harder than human betas
   ever would.

**The asymmetry that vindicates the trade: our failures are bad readings; write-side architectures
fail as bad writings — and a bad reading over an intact record is always recoverable.** That is the
whole return on relocating the complexity, and this week is the first evidence that the return is
real rather than argued.

**The class ends when readers stop touching the record bare-handed** — see the Reading API row.

## Gate physics: a gate must be able to observe the failure mode it guards (M2.5 Task 2 → Reading API Task 1)

**The rule has two independent confirmations now, from unrelated subsystems, which is what moves it
from folklore to doctrine.** It is written down here late: the M2.5 slice named it and the task
board's row 30 records it, but the war-story entry that row says landed was never actually written.
The second confirmation is the occasion to fix that.

**First application — M2.5, the harness layer.** G-4 needed to prove a construct could not hang the
parser. The obvious gate is an in-process timeout, and it cannot work: a *synchronous* hang never
yields the event loop, so the timer that would fire the failure never runs. The gate would have
passed forever, including on a genuinely hanging parser. Fixed by bounding a **killed child
process** instead — an observer outside the thing being observed.

**Second application — Reading API Task 1, the model layer.** `runsFrom(id)` exists to *arrive*
bounded: sumtree reaches the target leaf in O(log n) via its `idIndex` rather than scanning. The
plan's mutation for proving the new conformance check — make sumtree yield from leaf 0 instead of
the arrival leaf — is **output-identical**: the generator's own skip-guard means every yielded run
is the same, and only the number of leaves visited changes. A content-equality check therefore
cannot fail under it, and the reviewer reproduced exactly that: 21/21 green under the mutation.
Fixed by counting leaf visits and gating on the count, which goes red 1/7.

**The shape both share.** The property under test was a *cost* — wall-clock progress in one case,
scan extent in the other — and the gate asserted a *value*. Values are equal in both worlds; that
is precisely what makes the bug invisible. The instrument has to live in the same dimension as the
claim.

**The standing rule this yields:** *every boundedness claim gets an instrumented gate — a counter —
never an equality check.* Corollary, learned the same day: when a plan hands you a mutation to prove
a gate with, check that the mutation is one the gate could observe before trusting the pairing. Both
of this project's occurrences were **plan-authored** mutations that looked rigorous and could not
fire.

## Five corrections, zero logic errors (2026-08-04, Reading API v1)

**The construction doctrine's cleanest statement yet, and the third leg beside
[gate physics](#gate-physics-a-gate-must-be-able-to-observe-the-failure-mode-it-guards-m25-task-2--reading-api-task-1)
and the wrong-referent entry.**

Five advisor/spec claims were refuted during one ten-task run. Two were the operator's own, and the
ledger keeps count without embarrassment. **Not one was a logic error.** Every single one was a
claim that was internally coherent, survived being read, and was wrong about a **referent**, a
**path**, or a **guarantee**:

1. **A referent.** The hint chain verified an unforgeable `lineage` symbol at every joint — but
   `lineage` names the *store*, while the index's identity is the pair *(store, markOps)*. A
   mark-only txn reuses the store object, so an *honest* chain could verify against state
   describing a different mark log. The verification logic had no bug in it.
2. **A referent.** `BlockSpan.type` was justified as the effective block type; the implementation
   supplied the structural one. `turnInto` is a mark op and never changes structural type, so
   readers saw a stale type forever, and `- [ ] ` on a converted list item minted a nested second
   list.
3. **A referent.** The spec's `spanOf(id)` shorthand read as though one `id` were meant throughout.
   `blockSpan` takes a *marker* id; the attention panel's anchor is routinely an interior text
   position.
4. **A path.** A deferral was justified as "on the commit path, not the keypress path". An
   instrumented trace put it inside the `beforeinput` dispatch — `onInput → runExclusive → syncDom
   → onCommitted → refreshCellLayer → ensureCells → enumerateHostBindings`. Commit path and
   keypress path are only different things if the commit happens outside the keystroke's dispatch.
5. **A guarantee.** "A systematically dishonest seam diverges from the oracle in CI" was asserted
   and never tested. Measured: half false. The oracle caught a dishonest Store seam and was
   structurally blind to `txn-loop`, because nothing had ever driven that seam with corpus shapes.

**The rule:** a claim about a referent, a path or a guarantee cannot be checked by reading, because
reading is how it was produced. Only construction discriminates — build the doc, drive the seam,
capture the stack, install the mutation. Every one of these five fell to somebody constructing
something in under an hour; none would have fallen to a more careful re-read.

The corollary earned the same day: **an impossibility claim in a report is a testable claim like any
other.** "A literal checkout cannot demonstrate this" fell to two minutes of construction. "Couldn't
be done" is the cheapest sentence in any report, and it now has a price.

## Our gates hold the ground already taken (2026-08-04, Reading API v1)

The honest edge on this branch's best number, kept sharp on purpose because it points at what we
would otherwise be tempted to claim publicly.

**Three plan defects would have shipped real bugs. None was caught by a pre-existing gate.**

- A guard using `offsetOf(id) === null` as a liveness test returned *the next live block's content
  under a dead marker's key*. Caught by **review**, reproducing it.
- A migration read the structural block type where the effective one was meant, nesting a second
  list on `- [ ] `. Caught by **review**, after a true-zero suite delta had certified it green.
- An `isBlockEmpty` predicate would have **retired the marker of any block holding an image**.
  Caught by an implementer writing a discriminating gesture *nobody asked for* — and the brief's own
  escape hatch ("if the suite goes red, report it") would never have fired, because with that body
  installed the pre-existing suite was **fully green**, 434 tests, and the only red was the test the
  implementer had just invented.

**So the true public sentence is not "our gates catch everything."** It is: *our gates hold the
ground already taken, and the process keeps taking new ground.* Weaker-sounding, stronger-standing —
the same discipline as an ADR's priced-honestly section. A suite is a ratchet over known failure
modes; it is not a discovery instrument, and a slice that claims otherwise is one true-zero delta
away from being embarrassed by its own green.

### Footnote: the epitaph every defensive design wants

`HintLink`'s single-construction-site rule was justified as the last line of defence — the trust
boundary is the seam, verification cannot tie a txn to its claimed transition, so one audited
function beats an N-site discipline that decays. It was backstopped by a CI oracle.

The backstop turned out **half-blind** (entry 5 above). And the final whole-branch review then found
the one dishonest seam standing **exactly where the rule said it would be**: `undoRedo`, the single
seam that re-derived the txn it recorded instead of passing what it applied — a single-transaction
site with no batch asymmetry for any gate to exploit. Mutating it left all 1,571 tests green.

The rule held the ground alone, as designed — tested rather than assumed.

## An irreversible action never shares a command with its guard (2026-08-04, branch disposition)

**The law, one sentence:** *check, read the output, then act — as separate steps.*

A branch-disposition pass ran the safety check and the deletion in a single shell command:

```
… "anything unique left on this branch?" … && git branch -D <branch>
```

The check printed `STILL ONLY ON BRANCH: tools/homepage/web/affordance.test.ts`. The branch was
already gone by the time anyone read it. **A `&&`-chained safety check is a decorative gate — ADR 021
in shell costume**, and it fails in exactly the way that ADR names: the omission is silent, the
command reports success, and the operator learns nothing at the moment the information mattered.

It composes badly with speed, too. The whole appeal of chaining is doing it in one call; the whole
point of a guard is that a human decision sits between the finding and the act.

**And the habit that made it survivable, which is half the lesson:** the SHA was recorded in the same
breath as the delete, so `git branch <name> <sha>` restored everything. **Record the SHA before any
branch deletion.** Git keeps the objects until gc, but only if you can still name them.

Two habits out of one incident: **guard separated from action**, plus **an undo ledger**. Neither is
sufficient alone — the separated guard prevents the mistake, the recorded SHA survives it.

## Correction ledger: six, and the sixth was in the reporting (2026-08-04)

The [five-corrections entry](#five-corrections-zero-logic-errors-2026-08-04-reading-api-v1) recorded
five claims refuted by construction, none of them a logic error, each wrong about a **referent**, a
**path**, or a **guarantee**. The count is now **six**, and the sixth came from status reporting
rather than from code — which is the more interesting half.

**Sixth: "the code landed."** A branch's disposition verdict was reached by grepping `main` for four
feature strings from that branch — `writing as`, `agentColor`, `reduced-motion`, `white-screen` — and
finding all four. Verdict: superseded, safe to delete. Verified properly, `#createAffordance` is
**absent from `main`'s `index.html`**: the selection-consolidation commit never landed. The branch
was nearly deleted on the strength of it.

**Grepping for feature strings verifies VOCABULARY, not WORK.** Names survive refactors, land in
comments, appear in tests for adjacent features, and travel in documents describing work that was
only planned. A name in the tree is evidence that somebody wrote the word, and nothing more.

Wrong-referent again — the sixth instance, and the second in a report rather than in a program. A
claim about *whether work exists* is checked by exercising the work: run the thing, or assert the
artifact it must have produced. Presence of a string is not presence of a behaviour.
## One defect, two costumes (2026-08-06, presence — ADR 024)

Julian walked two browser windows and filed two bugs against the collab stress sheet. Case 11:
*"remote caret never travels ahead of rendered text"* — FAILED, the caret jumping to the post-insert
position before the text arrived. Case 5: *"backspace across three blocks, then undo — no ghost
presence on the middle block"* — FAILED, the revived block still wearing a highlight its owner had
moved off. Two sections of the sheet apart. Two mechanisms proposed, in the margins of the two
sentences that predicted them.

They were one bug. The presence wire carried `from`/`to` as **integers**.

**The measurements, because "clairvoyant" and "ghost" are metaphors and numbers are not.** With the
sender's doc at `" alpha! bravo charlie"` and the reader's screen still showing
`" alpha bravo charlie"` — the render legitimately deferred behind an open composition, ADR 023's
own boundary rule — the sender's caret offset 7 resolved in the reader's document to decoration
`{from:7,to:8}`: the **"b" of "bravo"**, block index 1. Not off by one. In the wrong block, a whole
version ahead of the text it belonged to.

The ghost, driven through the reader's own gestures with the peer idle on a single unchanging frame
naming `"charlie"`:

| step | painted |
|---|---|
| after a 3-character insert in block 1 | `["vo", "char"]` |
| after the three-block backspace | `["e"]` |
| after the undo | `["vo", "char"]`, decorated block index **1** |

Same wire, same law, two costumes: the caret's numbers were one version too *new*, the selection's
were many versions too *old*. Nothing was cached. **The numbers simply meant something else.**

### The refuted theory, and whose it was

The advisor's seat — `advisor/claude`, in the stress sheet's own margin at thread `3973` — proposed
the ghost's mechanism in advance: *"Likely incrementally-patched presence state: the update skipped
the block while it was tombstoned, revival restored it decoration and all."* Wrong mechanism, right
family. Four sequences were built trying to construct a cache-borne ghost — peer delete+undo via
`setDoc`, local delete+undo with the frames cleared, a merge-shape backspace, a stale frame across a
revival — and none of them produced one. The decoration path was already pure: a pure function, a
frame list replaced wholesale, a projector cache that prunes per pass.

Worth naming as its own lesson: **the fix was addressing, not eviction.** The purity law the theory
implied was kept anyway — it is now a gated line in a module header rather than a guess — but it
guards a defect that never existed here, and the record should say so. A prediction that names the
right *family* and the wrong *mechanism* is a good prediction and a bad receipt, and the difference
only becomes visible if somebody tries to build the failure the theory describes.

The sheet's first FAILED→RESOLVED arcs are both marked with their receipts.

### The rule that was already there

`docs/revise-verb-brief.md` had written it down four days earlier, for a different surface, without
either party noticing the connection: *"nothing written or stored addresses by offset. The
transaction speaks entirely in names."* The CLI's `--handles` contract had written it down before
that. Presence was the third instance, which is what turned a habit into
[ADR 024](decisions/024-names-at-the-boundaries.md).

The generalisable part is not "use ids." It is: **an offset is a claim about a document version**,
so the moment a reference crosses to something that does not share your version, the number
survives and its meaning does not. And the fail-open matters as much as the format — the model's own
`resolveAnchor` resolves an unknown ref to `positionCount(doc)`, the end of the reader's document,
which at a boundary would park a stranger's cursor at the end of your text and look exactly like a
stranger sitting there. A boundary resolver returns nothing and paints nothing.

**What found it:** a human, in two windows, doing ordinary things. Not the suite — 1,583 tests were
green throughout, and are green now. The suite could not have found it: no gate stood at that seam,
because the presence layer predates every house law and was under none of them. What the suite did
was make the fix cheap to prove, and what the stress sheet did was make the *observation* filable —
two sentences, written before the walk, waiting in the margin for the day they failed.

## An enumeration in a spec is a claim, not a fact (2026-08-10, selection-direction Pin 1)

The spec's Pin 1 named the hazard exactly right: `Sel.backward` is an *optional* field, so any code
that REBUILDS a `Sel` rather than passing one through can drop it with `tsc` silent — nothing was
lost as far as the type checker can see. The pin then did what pins are supposed to do: it demanded
an enumeration of every rebuild site, and it demanded a gate whose input list is that enumeration.

The spec's table listed **5 rows, naming 6 sites. The tree held 22.**

Those numbers were themselves re-derived mechanically in the branch's final review, because the
first version of this entry got them wrong — it said "5 sites … the tree had 12", which mixed rows
and sites and undercounted the tree. An entry whose moral is *count mechanically* has no business
being the one place that didn't. The arithmetic, so it can be checked rather than believed
(units: a **site** is one source expression that rebuilds a `Sel`; a **row** is one table line,
which occasionally names two sites):

- Pre-implementation spec (`515845e`): **5 rows / 6 sites** — one row, `mount.ts:1355, 1373`,
  named two.
- Final state: **19 rows / 20 sites** in the corrected table, **plus 2** fixed earlier in
  the branch (the two `Sel` constructions inside `restoreCaretFromAnchor`, which the original
  table *did* name) = **22 sites**. Not all 20 came from the enumerating task's own sweep:
  **4 of them — the multi-root/expansion `selAfter` branches — were promoted out of a reviewer's
  deferred list two review rounds later.** Worth stating rather than rounding off, because it is
  the same lesson one level down: even the task whose entire job was mechanical re-derivation did
  not get there in a single pass, and it took an adversarial reader to close the gap.
- **16 of the 22 were missing from the spec's own table.** They break down as: five
  list-structure commands contributing 14 (`toggleList` 2, and `setBlockType`,
  `setSelectedListItems`, `indentItem`, `outdentItem` 3 each — a live `selAfter` translation, a
  multi-root/expansion `selAfter`, and an undo `selBefore` apiece), `onInput`'s native
  `beforeinput` handler (the highest-traffic path in `mount.ts`, the one every keystroke goes
  through) 1, and `dispatch()`'s *other* `selAfter` arm 1 — the spec had named the clamp arm and
  not its sibling, which is the `parseMentions` shape appearing inside the very row that cites
  `parseMentions`.

The table was not sloppy; it was *written*. Its author grepped, thought about what he had seen, and
produced a list of what came to mind. Everything on it was real. Its incompleteness was invisible
from the inside, because a list of true items looks exactly like a complete list.

This is the same failure as the reader-enumeration and the surfaces-axis catches, in a third
costume: **a list derived from what the author thought of, not from what exists.** The three share
a shape, which is why it is worth a rule rather than a third apology.

**The standing rule:** an enumeration in a spec is a **claim**, and the implementing task's first
step is to **re-derive it mechanically from the tree and diff against the spec's table** — then
correct the table. Never inherit an enumeration as fact, however careful its author was, and
however recently it was written. The re-derivation is not a formality to be waved through when the
list "looks right"; a 6→22 delta with the file's hottest path among the missing is what waving it
through would have shipped.

**And the re-derivation has to be re-run at the END, too.** Four more sites (the multi-root/
expansion `selAfter` branches) were promoted out of "deferred" in a late review round, fixed in the
tree, and gated — and were still absent from the spec's table when the branch was declared
complete, with the table's own prose calling itself "the corrected, final state". The enumeration
had drifted from the tree a second time, in the artifact whose subject is enumerations drifting
from the tree. A table is only as current as the last time somebody counted.

The corollary already lives in this document under gate physics, and Pin 1 got it right in advance:
the gate's input list must BE the enumeration, so that a site added later without a row is what
fails rather than what silently passes. Worth noting that the first cut of that gate did *not* have
that property — it was six hand-written closures, and the spec sentence claiming self-enforcement
was false until a review caught it. A property claim about an artifact is checkable against the
artifact; check it.

## A counted-red test holds exactly one claim (2026-08-10, selection-direction Task 6)

`test.fails` is the counted form of a known-red gate, and this repo prefers it to `test.skip` for
the reason recorded at `tools/newsprint/e2e/empty-document.e2e.ts`: a skipped test runs nothing and
guards nothing, so when the fix lands, nothing alarms — somebody must *remember* to un-skip it.
`test.fails` runs the row, expects it red, and reports "expected to fail but passed" at exactly the
commit that fixes it. The flip enforces itself.

The form has its own vacuity mode, and this slice walked into it.

A `test.fails` row was written holding **two** assertions: one about direction surviving a refresh
(which passed) and one about Range-object identity (which failed). `test.fails` passes when the
body throws **for any reason**. So the row was green, and looked correct, while the first assertion
was doing nothing at all — worse than untested, because a future regression in it would throw
*first*, the row would still report "expected fail", and the regression would be **inverted into
expected behaviour**. A green counted-red row would have been reporting the breakage as success.

**Amendment to the counted-red instrument:** a counted-red test holds **exactly one claim**. The
form's own vacuity mode is the second claim smuggled in beside the first. If you need to assert
something that passes today alongside something that fails today, they are two rows — an ordinary
green one and a counted-red one — never one body.

**The sweep that closed the class rather than the instance.** Every `test.fail`/`test.fails`/
`it.fails` in the repo, checked the same day the rule was written:

- `packages/fuzz/src/projection-differential.test.ts:301` — comment only; the row was pinned green.
- `tools/newsprint/e2e/composer-vocabulary.e2e.ts:39` — comment only; pinned green 2026-08-07.
- `tools/newsprint/e2e/empty-document.e2e.ts:47` — comment only; pinned green 2026-08-07.

**Zero live counted-red rows exist in the repo** outside the one this slice introduced, which now
holds a single claim. (`assert.fail(...)` in the node:assert tests is a different construct — an
explicit failure call inside an ordinary test body — and is not in this class.) The class is closed
prospectively rather than one instance at a time, which cost about two minutes.

## A text-scan gate is verified by injection, never by reading its pattern (2026-08-10, selection-direction Task 6)

Two rounds of authorship produced a source-scan gate meant to catch any `Sel` rebuild that drops
the optional `backward` field. Both rounds read the regex, reasoned about it, and pronounced it
sound. It was not. What found the hole was a re-reviewer who did not read the pattern at all — it
pasted known-bad text into `mount.ts` and watched the gate:

```
selBefore: { lo, hi }              → scan green
const selBefore: Sel = { lo, hi }  → scan green
```

The pattern was `/selBefore:\s*\{\s*lo\s*:/`, which demands a literal `lo:`. Object shorthand has
no colon. Every reading of that regex had been a reading of what its author meant.

**What makes the method decisive is the choice of corpus.** Those two lines are not invented lossy
shapes — they are the **exact pre-fix text** of `commitInsertAt`, `commitAtomicDelete` and
`onInput`, the very sites the slice had just fixed, recoverable verbatim from `ab2b573`. So the
test was not "can I imagine something this misses"; it was "can the three certified defects this
task just removed be pasted back in undetected", and the answer was yes for all three. A gate that
stays green while the bug it was built for is restored word-for-word has failed the only exam that
matters.

**The standing rule:** a gate that scans source text is verified by **injecting known-bad text and
observing the gate**, never by reading its pattern and reasoning about coverage. The canonical
corpus is the pre-fix text of the sites the slice fixed — `git show` the parent commit and paste.
This is [gate physics](#gate-physics-a-gate-must-be-able-to-observe-the-failure-mode-it-guards)
extended to lint-shaped gates: red-first proves the gate *can* fire, and injection of the certified
corpus proves it fires for the *class*, not just for the one shape its author had in mind.

### The corollary: enumerate the good, not the bad — and say so honestly

The fix was to invert the gate. Enumerating lossy shapes is unbounded — every new literal syntax is
a fresh hole, demonstrated twice. Enumerating the *preserving* shape is bounded: an object literal
assigned to `selBefore`/`selAfter` must contain a spread or the identifier `backward`, and anything
that does neither is lossy by construction. That is **absence refuses** applied to static shape,
and it fails closed instead of open.

But the inverted gate has its own false-greens, and this is where the third over-claim was stopped
before it shipped: `{ ...someSel, lo, hi }` contains a spread and is still lossy if the spread's
source carries no direction, and `{ lo, hi, backward: false }` contains the identifier while
destroying the value (`exactOptionalPropertyTypes` bans `undefined`, not `false`). A static shape
check cannot see through either.

So the gate's banner names them, and the claim sentence says what the artifact is: **a shape fence
that narrows the hole, defense-in-depth** — with the runtime cross-product fixtures, which mount a
real editor and assert on `anchorOffset` vs `focusOffset`, remaining the actual proof that
direction survives. A gate whose banner says "shape check, defense-in-depth" and means it is worth
two gates whose banners say "self-enforcing" and don't.

## Vacuous-by-success: a gate killed by a fix (2026-08-10, selection-direction final review)

Task 6 added two rows asserting a backward selection survives `refresh()`. Both drove
`handle.refresh()` over a clean document and asserted `anchorOffset > focusOffset`. They were
real gates, correctly written, and they passed.

Task 8 then made `refresh()`'s caret restore **conditional** — a good fix, reviewed and proven,
closing a spurious-write loop. And in doing so it killed both rows. On a clean refresh the restore
branch no longer executes, so nothing is written; the rows kept passing **because the guarded path
never ran**, not because the property held. Two commits later, the spec's named Pin 2 gate had no
way to fail.

This is a third species in the composition family, and it deserves its own name. The doubled turns
were a defect **invisible to gates**. The `?? ""` was a defect **between two correct halves**. This
is a gate **killed by a fix** — nobody wrote anything wrong, and the guarantee evaporated anyway.
Call it **vacuous-by-success**: the assertion still describes the right property, and the path it
describes is no longer travelled.

**The proof method is the entry: the LIVENESS SWEEP.** Reintroduce the slice's founding defect
*wholesale* — not a subtle variant, the original bug in full — and count which rows redden. Here:
`writeSelection`'s direction branch reverted to an unconditional forward `setBaseAndExtent`.

```
baseline                       117 files / 926 passed
defect A reintroduced          13 failed / 913 passed
reverted                       117 files / 926 passed
```

Eleven red in the two files under suspicion, two green. That two-green is the autopsy: **any gate
that stays green under wholesale reintroduction of the defect it guards is dead, whatever its
assertion says.** The sweep also has to be exhaustive to be worth anything — every file mentioning
the property, each surviving green row inspected and explained (read-side rows and
deliberately-forward cases correctly stay green under a forward-only defect), or "no dead gate
found" is just "I did not look".

**The corollary, which is the actionable half: conditionality is gate poison, silently.** Whenever
a fix makes a guarded path conditional — an early return, a dirty check, a "only if actually
changed" — every gate downstream of that path must be re-proven red-capable. The fix's own review
will verify what the conditional *added*. Nothing in the ordinary loop verifies what it *disabled*.

**And the repair shape matters, or the fix is politeness.** A repaired row must **arrange** the
failure mode it observes, not merely invoke a path and trust the world to route through it. The
old rows called `refresh()` and hoped the restore would fire; the new ones stage a genuinely
disturbed selection (a decoration change that forces the inline shape to re-appear) so the restore
*must* run, then assert direction survived it — and one spies the write itself, so it cannot rot
back into a no-op. A gate arranges its own failure mode. Trusting the caller to produce it is
exactly the trust the conditional legitimately withdrew.

## A plan's prose is structure; a plan's code is a claim (2026-08-10, selection-direction)

Across ten tasks, **eleven real defects were found in the implementation plan's own code
snippets** — the plan I wrote, reviewed, and self-reviewed before execution began. A partial list,
because the shapes matter more than the count:

- A test fixture that did not construct the structure it claimed (a "container" document whose
  items never nested, so the measurement it was built for would have run against the wrong shape
  and passed).
- A grep gate whose regex matched its own explanatory comment.
- A comparator using `===` on an object identity, in a gate whose entire job was value comparison
  — it would have been present, green, and **never fired**.
- A test fixture whose frames the parser silently dropped, so the assertion compared two empty
  arrays and passed vacuously. **This one and the previous one were in the same task**, and each
  would have concealed the other: a dead gate beneath a green suite.
- A cleanup step that would have folded a specialised assertion into a shared helper that does not
  make it — **silently reverting a fix from two review rounds earlier**.
- A central enumeration that named 6 sites where the tree held 22.

Every one was caught the same way: an implementer treated its brief as a **claim to verify**
rather than instructions to transcribe. Not one was caught by the plan's own self-review, which
had been run and had found other things.

**The rule:** a plan's prose — the decomposition, the ordering, the interfaces, the constraints —
is structure, and structure is what a plan is *for*. A plan's **code** is a claim about a codebase
that was read at planning time and has been moving ever since. Snippets go stale against the very
commits the plan produces, and the plan's author is the person least able to see it, having just
convinced themselves.

So the load-bearing element of the whole process turns out not to be the plan's quality. It is the
implementer's posture toward it. An implementer that transcribes faithfully is a liability
proportional to how confident the plan sounds; an implementer that runs the snippet, checks the
signature, and reports the divergence is what makes a detailed plan safe to write at all. Brief
them to expect defects and to report them, and put the running tally in front of each one — by the
tenth task the tally was doing more work than any individual instruction.

## The gate the harness scrolled into view (2026-08-11, time-machine scrubber)

The scrubber shipped nine tasks, twelve reviews and two fix rounds. Every review was adversarial,
several mutations were re-run independently by the reviewer rather than accepted, and the final
whole-branch pass called it ready to merge. Then Julian opened it in a browser, pressed the button,
and could not edit. Not one gate had noticed.

The document did not break. **The exit control rendered four screens below the fold**, so the only
way out of a read-only reading was Escape (never shown on screen) or a reload. `.scrub-strip`
carried `position: sticky; bottom: 0`, but sticky only moves an element within its containing
block, and its host was a static div that hugged its single child: zero slack, sticky a no-op.
Measured on a forty-paragraph document at 1280x720, `scrollY: 0` — exit button at `y=3978`.

**Why seven browser tests missed it.** They clicked `[data-scrub-exit]` by selector, and Playwright
**auto-scrolls an element into view before clicking it**. Every test therefore proved the button
*worked* while being structurally incapable of asking whether a human could ever *reach* it. Board
row 17's standing lesson was "jsdom cannot see geometry"; this is its sequel, and the sharper form:
**a real browser cannot see geometry either if your harness silently fixes the thing you failed to
ask about.** The convenience that makes Playwright pleasant is the same convenience that made the
suite blind.

There is a second reason it survived: **the fixtures were too short**. Every scrubber e2e seeded a
document that fit on one screen, where a below-the-fold control is on the fold. A gate can only
observe a defect the fixture can express.

The fix is a question, not an assertion: *is this control's bounding box inside the viewport,
without scrolling?* Asked at 1280, 1024 and 768, on a document taller than the screen, plus
`scrollY` unchanged across entry. Eight rows, each proved red by reverting its own fix. The
`scrollY === 0` clause was earned rather than designed — the first version of the gates went green
with the defect reverted, because a stray `focus()` scrolled the page and dragged the exit into
view. The harness was helping again.

**The generalisation worth carrying: name the affordance, not the element.** `click(selector)`
answers "does this element work". Reachability, focus order, visibility and overlap are separate
questions, and a tool that quietly satisfies a precondition on your behalf will never fail for its
absence.

## Asserting the callback fired, not that the thing happened (2026-08-11, time-machine scrubber)

Entering the scrubber must pause presence: a caret anchored in a past document resolves, for every
peer reading at head, to text that is not there. The spec named it as a boundary. `scrub-mode.ts`
documented it. `scrub-mode.test.ts` asserted it, and passed:

```ts
test("entering scrub clears this seat's presence frame", () => {
  mode.enter();
  expect(calls.clearSelection).toBe(1);
});
```

The callback fired. The callback was:

```ts
clearPresence: () => { void fetch(`${BUTLER}/selection/clear`, { method: "POST" }); },
```

which returns **HTTP 400 `{"error":"selection clear requires seat"}`** — the correct call,
`postEphemeral("/selection/clear", { seat: AGENT })`, sat one seam away in the same file. So the
documented boundary never happened, the `void` swallowed the rejection, and peers kept watching a
stale caret point at nothing. Three reviews read that test and saw a boundary being enforced.

**A dependency-injected state machine can only be gated on the shape of its own calls.** That is
what makes it cheap to test and what makes this failure mode structural rather than careless: the
seam that made `scrub-mode.ts` pure is exactly the seam across which "called" stops meaning
"happened". The unit test was not wrong; it was complete about the wrong side of the boundary.

The gate that closes it asserts the butler's own selection roster after entry — outside the seam,
where the effect is either real or absent. It goes red on the 400.

**The rule: a test that asserts an effect must observe the effect's own evidence**, not the
instruction that requested it. "Called with the right arguments" is a claim about your code;
"the roster no longer lists this seat" is a claim about the world.

## Reviewers who read approve claims; reviewers who run find facts (2026-08-15)

Row 59's slice — structured writes v2, eleven tasks, 36 commits — dispatched a review after every
task and a scoped re-review after every fix. Some reviewers read the diff against the brief. Some
ran things: built fixtures by hand, planted mutations, drove the shipped CLI. The split is not an
impression, it is a count.

**Reading-only reviewers approved a fiction twice and missed three defects.** The brief described a
block handle as `<seat>:<counter>`. A real handle is `${counter}.${base64url(agent)}` —
`1204.anVsaWFu`. Two tasks shipped a `HANDLE_SHAPED` regex matching a format the CLI never prints,
and **both reviews approved it**, because each checked the diff against a brief that carried the
same invention. A review that compares an artifact to its specification cannot catch a specification
that is wrong about the world. The same class of reviewer also missed a deleted property test
(`collab-proto` silently went 144→143 — a pass-count glance cannot see cardinality) and a third live
browser write surface.

**Executing reviewers found six, including both Criticals.** A fourth write surface, found by making
`door` a required parameter and letting `tsc` answer. Two type errors the branch introduced into
packages nothing compiled. A false green in a test that hardcoded the constant it was checking. A
wrong-stamp leak reachable through ordinary multi-agent traffic. And the one that matters most:
`revise --batch` reporting `2 written` for edits it never made. The implementer had **flagged that
honestly, as an acceptable caveat, and every test passed.** A reviewer built the case — block
`abcdef`, entries `abc→X` and `bcd→Y` — ran it, got `XYef`, and the caveat became Critical. Stated as
a limitation it read acceptable; demonstrated as a repro it read as a tool lying about its own work.

**The controller was not exempt.** Six decorative gates in one session, five of them the
coordinator's own: an `exit=0` that belonged to a trailing `tail`; a 40-character sha padded from an
8-character prefix, so an until-loop compared against a commit that never existed and exited
instantly; `npx vitest run tools/homepage` reporting cleanly while collecting **zero** test files;
`tsc -b` skipping the three packages the work actually changed, reported as "0 errors"; `$?` read
after a pipe **in the command auditing this very class**; and `pnpm --filter` printing zero errors
while aborting. Same shape every time — a check that runs, reports success, and constrains nothing.

**The lesson has a number attached now.** The next plan that dispatches a diff-only review should
have to argue with 2-approved-fictions-and-3-missed-defects versus 6-found-including-both-Criticals,
rather than merely with taste. Reviews that read are worth having; they caught overstatement, stale
comments, and framing that did not hold up. But **no defect in this slice was found by reading
alone.** Budget review effort accordingly: the question is not "is this reviewer thorough" but "will
this reviewer execute something".

## Prose is the one artifact whose only verifier is a reader (2026-08-17, question cards)

**Five of six defects in this slice came from plan text. Zero came from implementation.** Every one
was a confident assertion about an interface that had been *read* but never *executed*:

1. The design record's card shape — "options are child list items parented to a question block" —
   is unconstructible. `CONTAINMENT` (`packages/projection/src/corrections.ts`) has no `paragraph`
   row, so a paragraph can contain nothing. Found by trying to seed a fixture.
2. `zettel append --parent` does not exist. Three tasks' fixtures used it; per append's own help
   ("everything after `<dir>` is your text, verbatim") it would have been written into the document
   as prose.
3. The structured door's label field is `id`, not `label` (`tools/zettel-cli/src/block-input.ts`).
   A `label` key is ignored and the write refuses.
4. A test fixture minted a second `createAllocator` for a seat that had already spent counters,
   colliding ids.
5. A `FOLDED_BY` description claimed `status=decided` "hides the card's buttons" — a behaviour no
   task built and the spec forbids ("re-ruling is allowed, never silent").

**Number 5 is the one worth the entry.** It shipped *inside the task built to close its own class*:
`FOLDED_BY` exists so that a mark nobody folds cannot wear a clean receipt, and the fix for that
carried a different false receipt in the same table.

**No gate could have caught it, and the gate was right not to.** The test asserts the *absence* of
"no known reader folds this mark" — deliberately not the wording, or every copy edit would red it.
So it passes whether the prose is true or false. Mutation discipline protects behaviour; it cannot
red a false sentence.

**Zettel obligation — the technique that did work, as a review step:**

> **Read each user-visible string against the implemented behaviour, and grep for the mechanism it
> names.** A sentence whose mechanism you cannot locate in the code is the finding.

That is executing-the-prose — the string's equivalent of running the code, and the same lesson as
"reviewers who read approve claims; reviewers who run find facts" one entry up. It was sufficient
here and nothing weaker would have been: "hides the card's buttons" named a mechanism, a grep for
any hiding/disabling/stylesheet work returned nothing, and the defect fell out in one step.

**Corollary for authors, not just reviewers:** every claim a string makes must NAME a mechanism, so
that it is greppable. A receipt that says something vague is not safer than one that says something
false — it is merely unfalsifiable, which is worse.

## A rendering gate that never reconciles tests the birth, not the life (2026-08-17, question cards)

- Trigger: any decoration rendered into a live `contenteditable` host, then any keystroke.
- Root cause family: silent content loss (construction tested, occupancy not).
- Symptom: `decorateQuestion` was called only from `render()`. `reconcile.ts` calls
  `syncOrderedListStart` on the reused-element path but nothing called `decorateQuestion`, and
  `partitionChildren` has escape branches for `data-z`, `data-z-shadow`, `data-z-island` and the
  task checkbox — but none for the card's nodes. One reconcile over an **unchanged tree**:
  `taps=2 asked=1 label=1` became `taps=0 asked=0 label=0`, with the contract attributes still
  present. A half-card: the tap target the next task was built to click no longer existed.
- Why every test passed: not one of the seven reconciled. The brief named `syncOrderedListStart`
  and `appendTaskCheckbox` as the precedents and **both are wired through reconcile** — the
  construction half was copied, the survival half was not.
- Zettel counterpart: a fixture AXIS, not a test. Every gate on anything rendered into `#editor`
  includes at least one reconcile pass over an unchanged tree. One line per gate.
- Status: rule adopted 2026-08-17 (question-cards spec, Gates preamble); regression committed in
  `packages/view-dom`.
