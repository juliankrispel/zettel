# ADR 022 - Keypress derived-state locality

- **Status:** Accepted 2026-08-02
- **Relates to:** [ADR 010](010-secondary-index-incrementalization.md),
  [ADR 011](011-project-phase-sublinearization.md),
  [ADR 021](021-silence-at-a-boundary.md), and
  [ADR 023](023-editor-derives-from-store.md) — *added 2026-08-04.* The reference was
  one-directional: 023 cited this ADR from the day it was written, this ADR never cited it back.
  023 is the decision that put a **peer's** transaction on the same derived-state path as a local
  keystroke, so it is where this ADR's constraint gets its hardest test; and its condition 1
  (suffix replay, bounded apply counts) is a call-count gate built to this ADR's amendment below.

  **And it currently FAILS that test by design — recorded here rather than left to be discovered.**
  This ADR's Decision is absolute: *nothing downstream of a keypress may be O(record)*. ADR 023
  ships and pins an O(record) reconcile on exactly that path: its "Priced honestly, part two" table
  measures `setDoc` at **n** blocks reconciled for an active typist, a two-entry integrate, and an
  out-of-order arrival, and states the consequence plainly — *"roughly one full reproject+reconcile
  per peer flush … where the pre-branch `applyExternal` path reconciled 1."* It is not hidden, not
  unmeasured, and not unnoticed; it is **accepted, priced, and gated as debt** by
  `packages/view-dom/src/setdoc-scaling.test.ts`, with the instruction that a row going red because
  its number got SMALLER means that piece was paid and the row should be tightened.

  **This ADR has no written provision for accepted-and-pinned O(record) debt**, even though its own
  exemplar already practises one — `keypress-scaling.test.ts`'s `KNOWN GAP` test pins an O(blocks)
  forest traversal green for exactly this reason. So the honest statement of the relationship is
  not "023 satisfies 022" and not "023 violates 022"; it is that **the absolute rule has an
  established exception form that the rule text has never described.** Writing that exception form
  down — what qualifies, who signs it off, and what obliges the pin to be tightened rather than
  widened — is an amendment this ADR still owes. Naming the gap is not granting it.

## Decision

Nothing downstream of a keypress may be O(record).

Derived read-side state is invalidated by what changed, not by the fact that a frame happened. The
allowed invalidation inputs are the data model's own change facts: `changedChunks`, transaction op
kinds, `store.lineage`/`store.prevLineage`, and mark log identity. A frame, render pass, schedule
tick, selection move, or repeated consumer call is not evidence that the whole record changed.

Any derived layer that still has a recompute-from-scratch path must name the known clients of that
path in a header comment. "No realistic op reaches here" is not an acceptable invariant; it is only
a claim waiting for undo, collaboration, or a UI pass to disprove it.

## Context

Three recent perf failures had the same shape:

- `mentionableSeats` recomputed record-wide state after ordinary typing.
- `sumtree` sent undo-shaped revive splices through a rebuild-everything fallback.
- `decorationsFor` called `readThreads` from both project and marginalia paint on each keypress.

The shared bug was not a slow helper. It was letting downstream code ask the whole record a question
because the UI scheduled work, rather than because the transaction changed the thing being derived.

## Enforcement

Perf gates for derived read-side state must spy on calls, not wall time. The test should make the
forbidden O(record) work impossible to hide behind a fast machine:

- A pure text splice in prose must not call thread readers, mention scans, or other record-wide
  derived readers.
- A transaction that changes the derived domain must recompute once per committed document version,
  even if project and paint both consume the answer.
- Mutating away the memo key or cause predicate must make the gate fail red.

This is the standing pattern for any future derived-state layer: first name the invalidation cause,
then memoize by the model identity that proves sameness, then add a spy-on-calls regression.

### Amendment 2026-08-03 — name it, and count it

Naming the known clients of a recompute-from-scratch path is necessary and not sufficient. A path
must also **count its invocations through a sink a test can observe** (`FallbackSink`,
`packages/model/src/fallback.ts`). A comment is a claim; the sink is what makes the claim fail loudly
when it stops being true.

Two gates per layer, because one cannot police the other:

- a **negative gate** asserting zero fallbacks across the shared op corpus
  (`packages/fuzz/src/op-corpus.ts`), and
- a **positive control** that deliberately forces that layer's fallback and asserts the sink saw it.

The negative gate alone cannot detect a deleted reporting call. Zero reported and zero occurred are
indistinguishable from its side — the same silence this ADR exists to prevent, reappearing one level
up in the gates themselves.

**Corollary, scoped to accidental unreachability.** If a layer's positive control cannot be
constructed — no input at any level reaches the fallback, and nobody meant it that way — that
fallback is dead code and is **deleted, not instrumented**. An unreachable fallback wearing a sink is
ceremony.

Deliberately pre-built machinery is not this case. House precedent: `reconcileOverLive` sat
unreachable for weeks before it turned out to be the selective-undo reconciler. A path built ahead of
its caller earns the exception on three conditions, none of them lenient. It **declares itself** as
deliberate future-proofing — an existing self-description counts, e.g. `projector.ts`'s
"near-unreachable today" note. It **takes the sink anyway**; being deliberate does not buy silence.
And it **carries a positive control at whatever level can construct one**, unit-level through an
internal API included. No control at any level means the path is not future-proofing, it is
speculation, and it goes. Future-proofing must be observable too.

**Scope: instrumentation is for layers that have a fast path.** A layer that is unconditionally
O(record) — one path, nothing to fall back from — gets no sink and no gate. A sink there would report
"always," which is a fact and not an alarm, and a zero-hits gate on it could only fail. Those layers
are fast-path work for the roadmap, not instrumentation targets here.

**Why the naming requirement earned this — corrected.** An earlier draft of this amendment claimed
the header-comment requirement's *absence* had predicted both of 2026-08-03's defect sites. An audit
refuted that, and the refutation was verified against commit dates: `sumtree.ts`'s doctrine line and
this ADR entered the tree in the **same commit** (`473d18c`), whose subject is the sumtree fix the
Context section above already cites — the marker is a post-incident scar, not a prediction. The
`main.ts` and `editor-core/store.ts` markers came from `490fb9c`, the mention-refresh fix — same
shape. Of the three layers the draft called compliant, exactly **one** was; the other two matched a
grep on comments about unrelated concerns, dated 2026-07-20 and 2026-07-21. Both regressions were in
one file, counted twice. None of that survives as evidence that the header comment predicts bugs, and
this ADR makes no such claim.

What survived is a different, checkable correlation: every layer with a call-count gate has a
bounded, tested fast path; every layer without one carries record-wide work nobody has measured. A
comment asserts something no test can contradict. A counter through a sink can be contradicted — by a
red test — which is the whole argument for this amendment.

**Qualifier on that surviving marker, and it is not a footnote (added 2026-08-04).** *A call-count
gate is only as good as its fixture and its edit shape.* The marker says a gated layer has a tested
fast path; it does not say the gate tested the shape you care about. Two independent findings, from
two branches that did not consult each other, say the same thing:

- `packages/fuzz/src/keypress-scaling.test.ts` — the exemplar this ADR's own audit cites — passed
  only because its sweep used **backspace**, the one edit shape that cannot split a leaf. Swap in a
  single-character insert, change nothing else, and all 12 cells go structural; three of its four
  assertions are false. Its own name said "a pure text keystroke".
- ADR 023's *"Priced honestly, part two"* found the identical defect in its own gate: it drove
  exactly one arrival shape (a single in-order peer transaction), which made it structurally blind
  to a two-entry integrate and to an out-of-order arrival, both of which cost an idle reader the
  whole record. Its correction says so in as many words — *"the same defect shape this section
  exists to disclose."*

This does **not** damage the amendment; it vindicates it. The whole argument for counting rather
than commenting is that a counter can be contradicted by a red test where a comment cannot be
contradicted at all. In both cases the counter *was* contradicted — by the work that went looking.
The operational rule that follows: **when adding a call-count gate, state the shape and the fixture
it sweeps in the test's own NAME**, because the name is what a CI reader sees, and a gate whose
fixture cannot produce the failure is the "advertises a guarantee it structurally cannot deliver"
case from the Severity note below.

**Validation standard.** A claim that a test discriminates must be demonstrated, not asserted: invert
the rule under test and report which tests go red. Applied to this work's own gates, inverting the
rule caught a 500-run property test that passed identically under a wrong winner rule, and then
caught its replacement example test still unable to fail. A test that appears to pin a rule and
structurally cannot is worse than no test — it invites future readers to trust it.

**Severity.** A weak test is a minor finding. A test that advertises a guarantee it structurally
cannot deliver is not a minor — it is the exact failure this ADR and ADR 021 both exist to catch,
wearing a passing suite.

### Amendment 2026-08-04 — the exception form gets a second worked example, and a new instance is filed

**Merge-order obligation, discharged.** `agent/reading-api-v1` landed after
`agent/fallback-observability` and `agent/editor-derives-from-store`, so it owns the ADR 021 / 022 /
023 cross-reference reconciliation. Two things it owes this ADR:

**1. A second instance of the accepted-and-pinned exception form.** The amendment above records that
this ADR's absolute rule has an exception form its own `KNOWN GAP` exemplar already practises, and
that ADR 023's `setDoc` reconcile is one. There is now a third: `packages/model/src/reading-index.ts`'s
`foldTxn` copies `byMarker` and recomputes `childCounts` — **O(markers) per folded transaction, on
the keypress path**, since every `beforeinput` requests a Reading and every commit mints a new store.
It is accepted, named in `indexFor`'s header and in `reading-migration.test.ts`'s exception paragraph,
and deliberately **not** optimised — the gate that would price it is a later slice's. Exception form,
followed: named, priced, and not silently absorbed.

**2. A new ungated instance of the governed class, found by construction.** `enumerateHostBindings`
(`packages/view-dom/src/mount.ts`) was deferred by the Reading API's spec on the ground that it is
"on the commit path, not the keypress path". **That ground was false**, and was settled by an
instrumented trace rather than by re-reading call sites:

```
onInput → runExclusive → syncDom → ctx.onCommitted → refreshCellLayer → ensureCells
         → enumerateHostBindings
```

One call per gesture inside the `beforeinput` dispatch, at `2 × blocks` (1024 runs at 512), **and it
pays that cost with zero islands in the document** — there is no early-exit gate. It is now filed in
[the audit](../superpowers/audits/2026-08-03-keypress-fallback-audit.md)'s erratum (c) as an ungated
keypress-reachable O(record) read, ranked at or above row 2 by frequency.

**The doctrine this ADR should carry from it:** *"commit path" and "keypress path" are only different
things if the commit happens outside the keystroke's synchronous dispatch.* A deferral justified by a
path claim must have that claim traced, not asserted — otherwise it is this ADR's own governed class
hiding in scheduling clothes.
