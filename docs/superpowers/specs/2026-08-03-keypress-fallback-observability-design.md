# Keypress fallback observability — design

- **Status:** Approved 2026-08-03
- **Relates to:** [ADR 022](../../decisions/022-keypress-derived-state-locality.md) (the constraint
  this serves, and the document this work amends);
  [ADR 021](../../decisions/021-silence-at-a-boundary.md), whose ruling this work extends from
  omissions to fallbacks — *writes refuse loudly, readers skip visibly, nothing ever goes silently*;
  [ADR 023](../../decisions/023-editor-derives-from-store.md) — *The editor derives from the Store*,
  which shares this work's call-count gate doctrine and owns the two-seat concurrency fixture.
  **Link upgraded 2026-08-04**, discharging the merge-order obligation below: `agent/editor-derives-from-store`
  landed on `main` first, so this branch — landing second — owns the reconciliation. This citation
  read "accepted 2026-08-03 but **not yet on `main`** ... deliberately not linked: the path does not
  resolve until that branch lands." It resolves now. What the breadcrumb was for is recorded rather
  than deleted: an unlanded document is CITED, never linked, so a reader meets a name they can search
  instead of a 404 — and the citation carries its own upgrade instruction so it cannot fossilize as a
  permanent "see also, not here".

## The problem

A derived layer on the keypress path keeps a fast path for the edit shapes it recognises and a
recompute-from-scratch fallback for everything else. The fast path is therefore a **whitelist**, and
every shape nobody wrote down costs a full O(record) read.

This is not a hypothesis. In one afternoon, on `tools/newsprint/web/threads.ts`, the same structural
defect surfaced twice on the 247-transaction roadmap record:

| edit shape | signature | before | after |
| --- | --- | --- | --- |
| typing | `liveDelta > 0 && liveDelta === fullDelta` | 0.0 ms | 0.0 ms |
| backspace | `liveDelta < 0 && fullDelta === 0` | **~1299 ms** | 0.1 ms |
| undo of a delete (revive) | `liveDelta > 0 && fullDelta === 0` | **~700 ms** | 0.0 ms |

Neither was a slow helper. Both were shapes absent from the whitelist, each found by a human
noticing a freeze and opening a profiler. ADR 022 anticipated exactly this:

> Any derived layer that still has a recompute-from-scratch path must name the known clients of that
> path in a header comment. "No realistic op reaches here" is not an acceptable invariant; it is only
> a claim waiting for undo, collaboration, or a UI pass to disprove it.

Undo disproved it. And the ADR's own Context already lists three prior instances of the same shape —
`mentionableSeats`, `decorationsFor`, and `sumtree` sending *undo-shaped revive splices* through a
rebuild-everything fallback. That last one is the identical revive shape, one layer down. Five
instances across three layers — `main.ts`, `threads.ts`, `sumtree.ts` — makes this a recurring
structural pattern, not a bug.

Two problems follow, and they need different fixes:

1. **The fallback is ruinous when hit.** `blockMarks` (`packages/marginalia/src/comments.ts`)
   resolves marks *per live offset* — roughly 20k `attributesAt` calls per `classify` on the roadmap
   record, dominated by `resolveAnchor` and the id-hamt.
2. **A fallback being hit is invisible.** Nothing reports it. The only detector is a human noticing
   the UI freeze, which is how both of today's defects were found.

Enumerating every future edit shape is a losing game — paste, redo, multi-range edits and vocabulary
not yet invented are unbounded, which is the ADR's own lesson. So the goal is **not** to make an
unlisted shape impossible. It is to make one **impossible to ship silently**.

## Workstreams

Three, in this order. Only workstream 3 depends on the audit.

### 1. Make the fallback cheap — `blockMarks`

Independent of everything below and does not wait for the audit: a 700 ms cliff on a live path does
not need the audit's permission to be worth milliseconds. Resolve marks per *run* rather than per
*offset*. The existing per-offset comment explains that the choice deliberately mirrors how
`attributesAt` resolves against anchors, so the equivalence must be demonstrated, not assumed.

Narrowness is the virtue here. This turns every future unlisted shape from a freeze into a shrug,
which is what buys the time to fix the shape properly.

### 2. The audit — one day, one table

**Read-only, except for workstream 1.** Anything else that looks fixable goes in the table, not into
a commit. The table's integrity as a planning input depends on it describing the world, not the
world mid-change.

**Boundary.** Reachable from `dispatch` / `onInput` / `doUndo` through to paint, including the
decoration and marginalia providers; bench harnesses and test-only code are out. **The
external-apply path (SSE transaction arrival) is a first-class entry point**: a remote transaction
is a keypress from elsewhere, today's editor-divergence defect lived on exactly that path, and until
ADR 023's derive-from-Store work lands it is a distinct route to paint with its own fallback
opportunities. After 023 lands it collapses into the same row — and that collapse is itself worth a
line in the table.

**One row per derived layer, four columns:**

| column | question |
| --- | --- |
| fast-path coverage | which edit shapes does the incremental path recognise? |
| fallback cost class | what does a fallback cost — O(1), O(change), O(record)? |
| names its clients | does a header comment name the known clients of the fallback, per ADR 022? |
| gate present | is there a call-count gate proving the fallback is not hit? |

**Exposure ranking:** reachable × fallback cost class × ungated. One informal tiebreak: prior-incident
sites float to the top regardless of formula. `threads.ts` is the first row by any weighting.

**Candidate rows** from the preliminary survey (the audit confirms and extends this): `threads.ts`,
`sumtree.ts`, `projector.ts`, `mount.ts`, `store.ts`, `array-store.ts`, `island-comment/index.ts`,
`attribution.ts`, `marginalia/comments.ts`.

**Deliverable: the table, and nothing after it.** No implementation plan is written until Julian has
read it. Workstream 3 is scoped *by* the table and therefore cannot be scoped before it.

### 3. Enforcement — make a fallback observable

**A `FallbackSink`**, in the same shape as the existing `SkipSink` / `skipCollector`, so this is a
familiar seam rather than a new concept. Every recompute-from-scratch path reports `{ layer, reason }`
through it. Reporting is the whole mechanism: **the fallback firing IS the event**. Instrument it
once; gate it everywhere the audit found one.

This is ADR 021's ruling applied to a second kind of quiet event. That ADR settled that a reader's
omission must be "a counted, surfaced skip, never a quiet one"; a fallback is the same category of
silence — the system doing something expensive and unintended without saying so — and deserves the
same treatment rather than a new one.

**A shared op corpus in `packages/fuzz`**, alongside the existing arbitraries, so gates share one
corpus instead of each inventing its own. The corpus includes this week's found shapes as **named
members** — `undo-revive`, the mention-refresh shape, the `blockMarks` classify shape — which makes
the corpus double as the regression suite. Every future incident grows it by one named entry.

**Tier-1 gates** asserting **zero** fallback hits across that corpus: typing, undo, paste,
multi-range, and the two-seat concurrency fixture. Per ADR 022's enforcement clause these spy on
call counts, never wall time, so a bound cannot hide behind a fast machine.

**Every layer also gets a positive control, because a zero-hits gate cannot police itself.** Zero
reported and zero occurred are indistinguishable from the negative gate's side — so deleting a
layer's reporting call turns every gate green, which is the exact silence this design exists to
eliminate, reappearing one level up in the gates themselves. The canary closes it: for each audited
layer, one test deliberately **forces** that layer's fallback with a known fallback-shaped input —
constructed at whatever level makes it reachable, including unit-level through an internal API when
no realistic op can reach it today — and asserts the sink received `{ layer, reason }` with count ≥ 1.

Negative gate plus positive control closes both directions: **the fallback cannot fire silently, and
the reporting cannot vanish silently.**

**Corollary — an unconstructible canary means dead code, but only for ACCIDENTAL unreachability.**
If no input at any level reaches a layer's fallback and nobody meant it that way, it is not a safety
net, it is unreachable code: **deleted**, not instrumented. An unreachable fallback wearing a sink is
ceremony, and ceremony is what this design is trying to stop shipping.

Deliberately pre-built machinery is the exception, and it has house precedent that has already paid
off — `reconcileOverLive` sat unreachable for weeks and turned out to be the selective-undo
reconciler. Three conditions apply to such a path, and they are not lenient:

1. **It declares itself** as deliberate future-proofing. An existing self-description counts;
   `projector.ts`'s "near-unreachable today" note is exactly this.
2. **It gets the sink anyway.** Being deliberate does not buy silence.
3. **It gets a positive control at whatever level can construct one** — unit-level through an
   internal API is fine.

If no control can be constructed at any level, it is not future-proofing, it is speculation, and it
goes. **Future-proofing must be observable too.**

### Scope split: instrumentation is for layers that HAVE a fast path

The audit found layers that are *unconditionally* O(record) — one path, no fast path, nothing to
fall back from. A sink there reports "always", which is a fact rather than an alarm, and gating it at
zero would be a test that can only fail.

Those layers are **out of this work's scope** and become named build-a-fast-path rows on the
roadmap, ranked by the audit table: `editor.ts`'s decorations walk (O(record) per keypress) first,
`input-rule-ops.ts`'s `blockSpanAt` (per Space/Enter) second, then `attribution.ts` and the
`mount.ts` record-wide helpers. None of that construction is absorbed here.

Instrumentation applies where a fast path exists.

**AMENDED 2026-08-03, after the survey this sentence asked for.** This paragraph used to end "…and
that set **includes `packages/editor`**, which this spec originally failed to scope." That was
Julian's Task 4 ruling 2, made before anyone had walked the package. It is recorded rather than
deleted, per this branch's own rule — *refutations are content; deletions are lies of omission* —
because a spec that silently loses its wrong scope teaches nobody why the right one is right.

What the surveys found, with receipts in the ledger
(`.superpowers/sdd/2026-08-03-keypress-fallback-observability/progress.md`, "Tasks 9-10 scope
rulings" and "Scout findings"):

- **`packages/editor` — EXCLUDED.** A full file-by-file survey of `packages/editor/src`, plus a
  memo/cache/dirty/incremental grep, found exactly ONE fast-path/fallback split: the per-block
  tokenize memo at `editor.ts:313`. Its miss branch is O(block) and fires BY DESIGN once per edited
  block, so a zero-hit negative gate over the corpus could only ever fail — the same "reports
  always" defect this section excludes rows 2/3/5 for. It is already bounded by a call-count gate
  (`decoration.test.ts` on `retokenized()`). It becomes a roadmap row, not a sink site.
- **`packages/model/src/array-store.ts` — EXCLUDED.** Audit row 12's own words: *"this is a
  cost-class row, not a fallback row."* No guard, no miss branch, `applySplice` rebuilds
  unconditionally. Remedied comment-only, with the cost-class declaration it was owed as a header.
  (This one is also a precedence ruling: a kickoff briefing listed it among the gated rows, lifted
  from a status summary that disagreed with the table it summarised. **The audit table governs over
  a briefing's recollection of it.**)
- **`editor-core/store.ts` — EXCLUDED.** `docMemo` has no incremental counterpart; it memoizes ONE
  implementation and is invalidated by every mutation, so no sequence of ≥1 mutating corpus op
  yields zero misses.
- **`attribution.ts` — EXCLUDED.** Same shape, keyed on `files.length` alone, missing by design on
  every arriving txn. (That key is a separate latent correctness bug — two file sets of equal
  length are treated as cache-equivalent — recorded for its own slice.)
- **`marginalia.ts` — EXCLUDED.** Not a fallback row at all: `groupSignature` is computed BEFORE and
  regardless of the cache check, and the miss branch is DOM-node churn, not recompute-from-scratch.
  Instrumenting it would dilute the signal by counting a cheap, correctly-designed identity cache.

**The final sweep set is `tools/newsprint/web/threads.ts`, `packages/projection/src/projector.ts`
and `packages/model/src/sumtree.ts`** — audit rows 1, 10 and 11. Every exclusion above is by this
section's own rule, not by convenience, and each was found by walking the code rather than by
reading the ranked table twice. Note this excludes all three cache-bearing rows the Tasks 9-10
kickoff named, which is why it is written down here rather than left in a task report.

**Coordination — do not build a second two-seat fixture.** The ADR 023 branch
(`agent/editor-derives-from-store`) is building the minimum two-seat concurrency fixture under its
own mandate right now. Gate definitions reference **theirs** by name. If this work reaches the gates
before their fixture lands, the gates cite it as a *pending corpus member* rather than inventing a
stand-in. Two branches, one fixture seam, landed once.

*Discharged 2026-08-04.* Their fixture landed as `packages/fuzz/src/concurrency-fixture.ts`
(`fixtureBase`, `twoSeatInterleaving`, `shuffleArrivals`). This branch's `two-seat-duel` corpus
member was `pending` exactly as the paragraph above prescribes; it now calls that fixture by name.
**No second fixture was built, and the seam held** — the pending member is what made the gap a
visible declaration rather than a silent absence, which is the whole reason it was written that way.

## Cross-branch coordination

This spec and `agent/editor-derives-from-store` both touch the ADR 021 / 022 / 023 doctrine cluster
from different branches. Two obligations follow, and both are named in *both* plans so neither can
fall between two sessions:

1. **Whichever lands second owns reconciling the cross-references.** Not "we'll notice" — an owner,
   determined by merge order, with the reconciliation as a task in that branch's plan.
2. **Unlanded docs are cited, never linked** — a link that does not resolve on `main` is a broken
   promise in a document whose whole job is to be trusted. The corollary is an obligation, not a
   preference: when `agent/editor-derives-from-store` merges, a task upgrades this spec's ADR 023
   citation to a real link, so the breadcrumb does not fossilize as a permanent "see also, not here".

**Both obligations DISCHARGED 2026-08-04, by this branch, which landed second.**
`agent/editor-derives-from-store` merged to `main` first; `main` merged into this branch at
`37c8d2c`. What was reconciled, with the receipts in each document:

- This spec's ADR 023 citation (above) and the audit's (row 6's collapse note) are real links.
- ADR 022 gained ADR 023 in its *Relates to*, which was one-directional before — 023 cited 022,
  never the reverse. And ADR 022's surviving marker ("every layer with a call-count gate has a
  bounded, tested fast path") gained the qualifier this branch's own whole-branch review proved it
  needs, with ADR 023's "Priced honestly, part two" as its **second, independently discovered**
  witness. That is the reconciliation that mattered: not a link, a claim.
- **The substantive tension, added on review:** ADR 022's Decision is absolute ("nothing downstream
  of a keypress may be O(record)") and ADR 023 knowingly ships an O(record) `setDoc` reconcile on
  that path, accepted and pinned as debt. The first reconciliation pass recorded the methodological
  agreement and was silent on the substantive disagreement — precisely the direction the
  merge-order rule exists to cover. ADR 022 now records that its absolute rule has an established
  exception form (its own `KNOWN GAP` exemplar practises one) that the rule text has never
  described, and that writing it down is an amendment 022 still owes.
- **Audit row 6's collapse was adjudicated and found NOT yet due** — see the row's own note. Half of
  it closed (the per-file `applyExternal` loop is gone); the half the collapse is predicated on did
  not, because the mount still folds local keystrokes into a doc of its own between flush boundaries.
- Audit row 13 quoted `editor-core/src/store.ts` code that `main` has since replaced, and was
  restated. **The merge-order rule bought exactly what it was written to buy** — this row was stale
  in the direction nobody was watching, and it surfaced only because someone was made to own a
  reconciliation pass rather than trusted to notice.

## The ADR 022 amendment

A recompute-from-scratch path must not only *name* its known clients — it must **count its
invocations through a sink a test can observe**. That promotes "no realistic op reaches here" from a
comment we hope stays true to an assertion that goes red when it stops.

### Rationale: a comment is unfalsifiable, a counter is not

An earlier draft of this spec argued that the header-comment requirement had proved itself — that in
its first field test its *absence* predicted both defect sites. **The audit refuted that, and the
refutation was independently verified against commit dates.** It is recorded here rather than
quietly deleted, because the correction is what produced the real argument:

- `sumtree.ts`'s doctrine line and ADR 022 itself entered the tree in the **same commit**
  (`473d18c`), whose subject is the sumtree fix that ADR 022's own Context cites. The marker is a
  post-incident scar, not a prediction. The same holds for `main.ts`'s and `editor-core/store.ts`'s
  markers, both added in `490fb9c` — the mention-refresh fix.
- Of the three layers the draft called compliant, exactly **one** is. `projector.ts` matched the
  survey's grep on an unreachability note written 2026-07-20; `mount.ts` matched on a comment about
  `selectionchange` caret timing written 2026-07-21. Neither concerns fallback clients.
- Both regressions were in one file, so the non-compliant side is a sample of one, counted twice.

What survived the audit is a different marker, and a better one: **every layer with a call-count
gate has a bounded, tested fast path; every layer without one carries record-wide work nobody has
measured.** That correlation is checkable today and stays checkable, which is precisely the property
a comment lacks. A header comment asserts something about a path no test can contradict. A counter
through a sink can be contradicted — by a red test — which is the whole argument for this amendment.

**The validation standard this work converged on, and which the amendment requires.** A claim that a
test discriminates must be demonstrated, not asserted: invert the rule under test and report which
tests go red. Applied here it caught a 500-run property test that would have passed identically
under a wrong winner rule, and then caught a replacement example test that still could not fail. A
test that appears to pin a rule and structurally cannot is worse than no test, because it invites
future readers to trust it.

## Non-goals

- **Enumerating every edit shape.** Explicitly rejected above; unbounded, and the ADR's own lesson.
- **Optimising layers the audit does not rank as exposed.** The table decides, not intuition.
- **Fixing anything found during the audit day** beyond workstream 1. It goes in the table.
- **Building a two-seat concurrency fixture.** ADR 023 owns it.
- **Instrumenting an unreachable fallback.** It gets deleted instead; see the canary corollary.

## Success criteria

1. A fallback classify costs milliseconds, not ~700 ms.
2. The table exists, is ranked by exposure, and has been read before any plan is written.
3. Every audited layer with a recompute-from-scratch path reports through the `FallbackSink`.
4. A tier-1 gate fails red — naming the layer and the shape — when any corpus member reaches a
   fallback.
5. **Every audited layer has a positive control** that forces its own fallback and asserts the sink
   saw it. Deleting a layer's reporting call must turn its canary red, so no layer can pass by
   silence. Any layer whose canary cannot be constructed has its fallback deleted as dead code
   rather than instrumented.
6. ADR 022 carries the amendment.

The measure of success is not that today's two shapes are fast. It is that the *next* unlisted
shape is found by a red test naming the layer, rather than by a human noticing a freeze and opening
a profiler.
