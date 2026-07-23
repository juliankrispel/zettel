# Mark inversion by base-diff — restoring the blessed shape, closing the multi-mark undo gap

- **Status:** Approved for planning (Julian), 2026-07-23. Core undo-engine correctness fix. Branch
  `fix-invertmarkop-multimark` (already cut off `main`).
- **Relates to:** [undo-slice design §B "Mark inversion by base-diff"](2026-07-20-undo-slice-design.md)
  (the ORIGINAL blessed shape — "fresh-id counter-ops per changed segment, diffing against `before`";
  the current per-op telescoping is the drift); [undo-engine multilevel design](2026-07-21-undo-engine-multilevel-design.md)
  (group-undo `compose(inv(tN,baseN),…,inv(t1,base1))`, redo = `invert(U, U.base)`); ADR 012
  (undo barriers + delivery order; cross-agent LWW = higher-id-wins, undoer-authored counter-ops);
  `packages/model/src/mark-invert.ts` + `transaction.ts` (`invert`) — the code under change.

## The defect (root cause, confirmed with a reproduced counterexample)

`invert(t, before)` composes each op's inverse independently, inverting each **mark op against its
per-op forward state `states[i]`** (`transaction.ts:85`) rather than against the transaction base
`before`. A mark op whose value is already present when it applies is a **forward no-op**, so
`invertMarkOp` emits nothing (`mark-invert.ts:54`, the `sameMarkValue(v, opValue)` skip). But that
mark op **still lives** in `markOps`, and its end-anchor bound a *different atom* than an earlier
mark's (the earlier mark's end-atom was deleted mid-transaction). When the intervening delete's
inverse **revive** runs — applied, in the inverse, *before* the earlier mark's `removeMark` — it
**widens the surviving no-op'd mark's live span onto the revived atom**. Nothing in the inverse
neutralizes it (its own inverse was skipped), so the mark clings to the revived atom after undo.

Reproduced under a *dominating* allocator (so it is the semantic composition gap, not allocator
seeding): the burst `[mark@1, insert@0, delete@3, mark@2]` on a 5-char run leaves `bold:true` on the
revived character after `apply(after, invert(t).tx)`. The `@zettel/fuzz`
`path-invert-differential.test.ts` corpus is currently **capped to one mark op per burst**
(`arbOpDesc`, lines 135-143) to route around exactly this — a deliberate blind spot in the harness
every other guarantee stands on. **This slice removes that cap.**

Naive patches are disqualified by construction:
- *"Don't skip no-op marks"* → `invertMarkOp` against `states[i]` restores the redundant op's own
  value (bold), emitting `addMark` — re-asserting the mark, wrong direction.
- *"`removeMark` the redundant op's span"* → over-removes when the op re-asserted a mark `before`
  legitimately had (committed bold): undo would strip a mark the user should keep.
- The value needed on the widened atom is *`before`'s value there*, unresolvable at `states[i]` (atom
  dead) or via the op's anchors against `before` (atom absent mid-transaction). Symptom-level patches
  spawn a second generation of the bug family.

## The fix — diff-based mark inversion (whole-transaction net effect)

Restore §B's base-diff at the level correctness is actually defined — the **whole transaction**, not
the per-op telescope. Within a single `invert(t, before)` call (the unit `history.undo`/`redo` already
work in — each entry inverts against its own stored base, then composes/rebases):

1. **Invert the splices first**, in reverse op order, by the existing id-stable revive/delete logic
   (`invertSplice` — unchanged). Call this `spliceInvs`.
2. Let `after = apply(before, t)` and `D = apply(after, tx(spliceInvs))`. Because splice inverses
   delete exactly `t`'s inserts/revives and revive exactly `t`'s deletes, **`D`'s live atom set equals
   `before`'s** — same ids, same CRDT order, so offset `o` in `D` and in `before` name the *same atom*.
   `D` still carries all of `t`'s appended mark ops (marks are append-only; splice inverses never
   touch `markOps`).
3. **Diff marks `before` vs `D` — over a RESTRICTED domain, not the whole slot.** For each `(path,
   type)` the transaction's mark ops touched, restrict the diff to the **union of (a) the offset ranges
   that type's mark ops span in `D` and (b) the revived segments** (atoms `t` deleted and the inverse
   revived) for that slot; over each maximal segment *within that union* where
   `attributesAt(before-slot, o)[type] !== attributesAt(D-slot, o)[type]`, emit a **fresh-id,
   dominating counter-op** (`addMark`/`removeMark`) restoring `before`'s per-offset value, anchored in
   `D` (the final live config — always resolvable). Path-scoped types diff against the **slot's own
   base** (`docAtPath(before, path)` vs `docAtPath(D, path)`), carrying `path` on each counter-op.

   **Locality lemma (why the restriction is safe):** outside that union, `before` and `D` agree for the
   type. Mark ops are append-only, so `D` carries exactly `before`'s mark ops plus `t`'s; a type `t`
   didn't touch is byte-identical in both. For a type `t` did touch, boundary expansion can only reach
   *new* atoms (which `spliceInvs` removes from `D`) or *revived* atoms (segment (b)); revive restores
   coverage from an **unchanged** op set, so any residual difference lives inside (a)∪(b). A single mark
   toggle in a 100k-block doc therefore diffs O(touched range), not O(document) — the fix stays as local
   as the telescoping it replaces.
4. **Inverse tx = `spliceInvs ++ markCounterOps`** (splices first, then marks), meta
   `origin: invert(<origin>)`.

### Why it is correct (by construction, not by case-patching)
`apply(after, spliceInvs ++ markCounterOps)`: after the splices, live atoms = `before`'s (step 2);
after the mark counter-ops (highest ids → LWW winners), effective marks over those atoms = `before`'s
(step 3). So the result equals `before` on both live-atom identity and effective marks — the exact
round-trip oracle. Redundant marks, revive-widening, and dead anchors all dissolve because the diff
reads the transaction's *net* mark effect against `before` over a common atom set, never the fragile
per-op forward states. Extra tombstones (undo-of-insert leaves an in-place tombstone) are expected and
already ignored by the differential's live-only atom dump.

### The full-slot walk is kept as the oracle (restriction can never silently diverge)
The restricted domain (step 3) is the *optimization*; the *definition* is the full-slot walk (diff
every offset of every touched slot). Ship a `@zettel/fuzz` differential asserting **restricted-diff
`invert` ≡ full-walk `invert`** over the uncapped corpus — the arrayStore-vs-sumTree move applied to
inversion. It costs one test file and guarantees the local path can never drift from the total
definition. **Totality of the round-trip gate:** the round-trip oracle (pin 1) compares **all marks on
all paths**, not only the `(path, type)` pairs `t` touched — so if the locality lemma has a crack (some
untouched type's effective coverage *did* move), the round-trip fuzz fails, independent of the
equivalence differential. Both nets are total; the restriction is guarded twice.

### Allocator
One allocator serves the whole `invert` call — splice `livenessId`s and mark counter-op ids alike.
`History.undo`/`redo` pass the shared same-agent session allocator (dominating by construction, ADR
012). The allocator-less fallback (direct `invert`/`invertMarkOp` calls, e.g. unit tests) seeds a
same-agent (`t.meta.agent`) allocator strictly above every counter that agent holds in `after`, so
counter-ops dominate the ops they neutralize. This also retires the old per-op `undoAllocator`
fallback-seeding weakness (it seeded off the individual op's counter — fine for the shared-alloc real
undo, latent for allocless calls) in favor of one uniformly-dominating seed.

## Pins (load-bearing, from the design steer)

1. **The round-trip property is the oracle.** `apply(doc, invert(t, base).tx) ≡ base` (live atoms +
   effective marks) asserted over the **uncapped** corpus — multi-mark, delete+revive interleavings,
   path-scoped, all of it. The cap in `path-invert-differential.test.ts` is removed **in this slice**,
   and the routed-around history becomes a **named regression test, RED against the current telescoping
   code first**, green after.
2. **Per-slot diffs diff against the slot's base**, not the outer doc — pinned by an **island-cell
   mark-undo test**. This is deliberate pre-welding: that test is the seam the island-op undo-barrier
   lift (next slice) builds on.
3. **Redo exactness survives.** Redo inverts the undo entry against its stored base; **undo → redo →
   undo round-trips** gate the rewrite, reproducing the walk semantics the multilevel slice pinned.
4. **Counter-ops keep their attribution.** The undo's ops are authored by the undoer; cross-agent LWW
   characterizations (ADR 012) stay green with **no assertion changes**. Any assertion that must change
   is by definition part of the bug family and is called out as such in the verdict.
5. **Measure, don't assume, the diff cost — pointed at the right shape.** The workload that exposes the
   walk is a **small transaction on a large document** (one mark toggle undone at 100k blocks — the
   everyday case), which is why step 3 restricts the domain. **Two bench rows** in the verdict:
   *small-txn / large-doc* (the local-cost proof) and *large-txn / heavy-marks* (the diff-throughput
   row). The profiler decides; it just has to be aimed at both.

## Scope

**In (`packages/model`):**
- Rewrite `invert`'s mark handling in `transaction.ts` to the splices-then-base-diff shape above;
  `invertMarkOp`'s role changes from per-op-forward-state to a base-diff helper (or is folded into a
  whole-tx diff routine — implementer's call, same public `invert` signature).
- Unify the allocator across splice + mark inverses; retire the fallback-only `undoAllocator` seeding
  weakness.
- Preserve `invert`'s barrier semantics (`island`/non-invertible op present → `{ barrier: true }`),
  `compose`, and the `History` group-undo/redo contract unchanged.

**In (`packages/fuzz`):** remove the `arbOpDesc` mark cap; the uncapped round-trip property is the gate.

**In (`packages/fuzz`):** remove the `arbOpDesc` mark cap (the uncapped round-trip property is the
gate), AND add the **restricted-diff ≡ full-walk equivalence differential** over the uncapped corpus
(the oracle that pins the locality optimization to the total definition).

**In (`packages/model` tests):** the named regression (the reproduced counterexample, RED-first), run
**under BOTH allocator paths** — the shared session allocator *and* the allocator-less fallback with
its new uniform seeding. The repro deliberately isolated semantics from seeding; the regression must
forever guard both, so no future allocator change can re-mask the semantic gap. Plus an island-cell
mark-undo test (pin 2) and an undo→redo→undo exactness test (pin 3).

**In (`docs/war-stories.md`):** this slice's generalizable lesson — *"If you find yourself capping the
harness to keep it green, you've found a bug."* The defect lived in the drift away from the blessed
base-diff design, and the fuzz cap was the tell: the corpus had to be narrowed to stay green, which is
exactly the signal that should page the architect. Written down so the next narrowing-to-stay-green is
read as a bug report, not a scope decision.

**Out (deferred, with cause):**
- **The island-op undo-barrier lift + structural-commands surface** — the *next* slice; this fix welds
  to it via the pin-2 island-cell seam test.
- **Any change to `compose`/`rebase`/`reconcileOverLive` semantics** — the fix lives inside a single
  `invert(t, before)`; group-undo composition is unchanged and re-gated, not redesigned.

## Gates
- **Uncapped round-trip fuzz** (`path-invert-differential.test.ts`, cap removed) — generous `numRuns`,
  green; comparison **total** (all marks, all paths — pin C).
- **Restricted-diff ≡ full-walk equivalence differential** — over the uncapped corpus, the shipped
  local diff matches the full-slot-walk definition on every case.
- **Named regression** — the reproduced multi-mark+delete+revive burst, asserted RED against current
  `HEAD` first (proving it catches the defect), green after — under **both** allocator paths (shared +
  allocless-fallback).
- **Island-cell mark-undo** (pin 2) — a path-scoped multi-mark burst inside a table cell round-trips;
  the diff is against the slot base.
- **Undo → redo → undo exactness** (pin 3) — via `History`, projection/doc stable across the cycle.
- **ADR 012 cross-agent LWW characterizations** — unchanged assertions stay green (pin 4).
- **Full `packages/model` + `packages/fuzz` suites, `tsc -b` clean.**
- **Two bench rows** (pin 5) — *small-txn/large-doc* and *large-txn/heavy-marks* undo latency, recorded
  in the verdict.

## Success criteria / verdict
`invert` restores `before` exactly (live atoms + effective marks) for arbitrary splice+mark
transactions, including multi-mark / delete+revive / path-scoped bursts, proven by the **uncapped**
corpus (total comparison) and a RED-first named regression guarding both allocator paths. The shipped
**local** diff is proven equivalent to the full-walk definition by a standing differential, so the
optimization can't drift from the definition. Redo exactness and ADR 012 attribution stay green with no
assertion changes. The verdict confirms the base-diff rewrite (not a symptom patch), names the
island-cell seam test as the weld to the barrier-lift slice, records **both** measured bench rows
(small-txn/large-doc + large-txn/heavy-marks), and includes the war-stories entry (*capping the harness
= a bug report*).
