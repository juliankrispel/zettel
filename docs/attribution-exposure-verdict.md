# Attribution exposure verdict — the address is the byline

- **Status:** Written for human sign-off (Julian) — the attribution-exposure exit deliverable (Task 4).
- **Date:** 2026-07-22.
- **Scope:** `@zettel/model` (five attribution readers), `@zettel/fuzz` (the authorship differential),
  `@zettel/view-dom` demo + e2e (per-author coloring). Measured: **586 unit tests passed (6 skipped); 35
  Playwright scenarios in real Chromium**; `tsc -b` clean. **No `@zettel/model` behavior change** — only
  additive pure readers.
- **Basis:** DX brief §6/§9.3 — "attribution in userland: exposure, not construction. The address is the byline
  — a field read, not a lookup, and it cannot drift." `showDeleted` is **queued directly behind this**, consuming
  `authorOf` + `deleterOf`.

## What shipped — five thin readers

- **`authorOf(id: PositionId): AgentId`** = `id.agent`. The named, drift-proof byline — works on a **tombstoned**
  id (the id carries its author regardless of liveness; renaming is forbidden). For a live offset, compose
  `authorOf(positionIdAt(doc, off))`.
- **`authorship(doc, from, to): {from, to, agent}[]`** — a run-boundary walk over live-space `[from,to)`, one
  maximal contiguous same-agent segment each. RLE run boundaries *are* authorship boundaries by construction, so
  it is exact and O(runs).
- **`markAuthorOf(doc, offset, markType): AgentId | undefined`** — the LWW-winning mark op's `id.agent` (who
  bolded ≠ who wrote), the *identical* fold as `attributesAt` (`pidCompare`-max survives; `undefined` for a
  `remove` winner or no cover).
- **`addedSince(doc, agent, watermark): PositionId[]`** — full-space positions with `id.agent === agent &&
  id.counter >= watermark`, filtered on the ACTUAL ids (the unified Lamport clock is sparse — never an
  assumed-dense range).
- **`deleterOf(doc, id): AgentId | undefined`** — who tombstoned `id`, off the liveness register
  (`livenessId.agent` when deleted; `undefined` for a live/never-deleted/foreign atom). The "in the deleter's
  colour" input `showDeleted` will consume.

## The four pins (all verified)

- **PIN 1 — the dead still answer their author.** Insert by A, delete with a `livenessId` of agent B →
  `authorOf(tombstoned id) === "A"`, `deleterOf === "B"`, `isDeleted === true`. Author survives the delete; the
  deleter is a distinct, separately-readable byline — exactly the setup `showDeleted` needs.
- **PIN 2 — `authorship`⇔`authorOf` differential** (fast-check, `@zettel/fuzz`, 6000 runs over a multi-agent
  corpus: `arbMultiAgentBase` plus real CRDT-merged concurrent edits from up to 5 agents). For every doc, the
  segments of `authorship(d, 0, positionCount(d))` exactly reconstruct `authorOf(positionIdAt(d, off))` at every
  live offset — with an INDEPENDENT per-position oracle (`positionIdAt`'s per-offset scan vs `authorship`'s RLE
  walk, structurally different code paths), so a boundary off-by-one would fail at that offset. Plus
  contiguity/coverage/maximality. Zero counterexamples.
- **PIN 3 — mark provenance under a lost LWW tie** (characterization, ADR 012). Two `add` "bold" ops over
  overlapping ranges: the `pidCompare`-max survives, and `markAuthorOf` reports its author — proven in BOTH
  tie-break directions (agent breaks it: `pid("A",5)` vs `pid("B",5)` → "B", asserting `.not.toBe("A")`; counter
  breaks it: `pid("A",3)` vs `pid("A",9)` → the "A"@9 op, verified via which op's value wins in `attributesAt`).
  The loser's author is never reported.
- **PIN 4 — counter-window against the unified (jumping) clock.** An agent whose position counters JUMP
  (`{X,0},{X,1}` then, after another agent's interleaving op, `{X,50},{X,51}`). `addedSince(doc, "X", 1)` ===
  `[{X,1},{X,50},{X,51}]` (excludes below-watermark, includes post-jump); `addedSince(doc, "X", 50)` ===
  `[{X,50},{X,51}]`. The filter is on actual ids, not an assumed-dense `[1,51]` range.

## The payoff — per-author coloring on the paint layer

A per-author decorator maps `authorship(doc)` segments → per-agent `class` decorations
(`author-<slug>`) → the just-shipped paint layer. Proven in real Chromium: two agents' text renders in distinct
colored `<span>`s with the **right agent's class on the right text** (`span.author-a` textContent is exactly the
local agent's text, `span.author-b` the remote's — would fail on any mis-attribution), typing colors the new
text in the local agent's class, `escapes() === 0`. The attribution readers and the paint primitive compose the
same day.

## Findings named

**No Critical or Important findings across all reviews.** Task 1 (sonnet) confirmed `markAuthorOf` is
byte-for-byte `attributesAt`'s LWW fold and each pin is non-vacuous; Task 2 (sonnet) confirmed the corpus
genuinely interleaves multiple authors and the differential uses an independent oracle; Task 3 (sonnet)
confirmed the e2e binds each class to its own text (not "two classes exist"). Implementation was verbatim from
the plan with no deviations that needed fixing — the one real-world snag (a seeded `<p>` block collided with
`list.e2e.ts`'s one-`<p>` assertion) was caught by running the full suite before commit and resolved by seeding
a `blockquote` instead, weakening nothing.

**Final whole-branch review (opus): MERGE-READY, no Critical/Important.** It traced every reader against the
store internals (`array-store.ts`) — confirming the full-space/live-space boundary (`authorship` aligns with
`positionIdAt` even with a tombstone mid-run; `deleterOf`'s owns-check matches `runContains`; `addedSince` is
full-space), `markAuthorOf` == `attributesAt` across all edge cases (empty resolved range, `remove`-wins,
half-open boundary, tombstoned anchor), the differential's independence on the boundary axis (with `arbCrossPair`
supplying tombstones), and zero existing-model-function change. One actionable Minor — `authorship`'s
partial-range clamping (`from>0`/`to<count`) was untested (traced correct, a coverage gap on a public reader) —
**closed** (commit `508faaa`) with a within-run + cross-boundary clamping test.

## Deferrals (each with a cause)

- **`showDeleted` projection** → the next slice; it consumes `authorOf` (the surviving author) + `deleterOf`
  (the deleter's colour) — both shipped here.
- **A `@zettel/editor` userland wrapper** (`editor.authorOf`/`authorship`) → thin; the model readers are the
  deliverable, wrap later if a userland ergonomic is wanted.
- **Paste / op-meta provenance nuances** (brief §6: retyping makes it yours; paste mints new ids; agent-id→human
  is the app's trust boundary) → doc-level, not code.
- **Attribution UI** (margin badges, author avatars) → app-level.

## Bottom line

Attribution is exposed as five thin, drift-proof readers over the existing structure — the address IS the byline
(no lookup, no drift, and the dead still answer their author), the authorship range walk is
differential-proven against per-position `authorOf`, mark provenance follows ADR-012 LWW, the counter-window
respects the unified sparse clock, and the deleter reads off the liveness register — with per-author coloring
landing on the paint layer the same day. Composing existing structure with no model behavior change, across 586
unit tests and 35 real-Chromium scenarios. `showDeleted` — track-changes as a reading — is next, and it already
has its colour inputs.
