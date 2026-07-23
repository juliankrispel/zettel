# Invert mark base-diff verdict — the undo engine restored to its blessed shape, the harness un-capped

- **Status:** Written for human sign-off (Julian) — the exit deliverable for the invertMarkOp multi-mark
  undo fix (branch `fix-invertmarkop-multimark`).
- **Date:** 2026-07-23.
- **Scope:** `@zettel/model` (`transaction.ts` `invert`, `mark-invert.ts` — the rewrite), `@zettel/fuzz`
  (the uncapped round-trip corpus, the new restricted≡full equivalence differential, the two-row bench),
  and model-layer regression/seam tests. Measured: **269 unit tests passed (6 skipped)** across
  `@zettel/model` + `@zettel/fuzz`; `tsc -b` clean; the uncapped + widened corpus green on repeated
  reseeded runs. **Zero changes outside `mark-invert.ts` + `transaction.ts` in production** — `compose`,
  `rebase`, `reconcileOverLive`, `invertSplice`, `opInvertible` all byte-unchanged.
- **Basis:** the [undo-slice design §B "Mark inversion by base-diff"](superpowers/specs/2026-07-20-undo-slice-design.md)
  (the ORIGINAL blessed shape); the [invert-mark base-diff design](superpowers/specs/2026-07-23-invert-mark-basediff-design.md)
  (this slice's spec); ADR 012 (higher-op-id-wins LWW, undoer-authored counter-ops).

## The honest miss — a drift, and the tell

This was not a new bug in new code. The undo engine's blessed design (undo-slice §B) specified **mark
inversion by base-diff**: fresh-id counter-ops that restore the transaction base `before`, diffed
segment-by-segment. What actually shipped had drifted to **per-op telescoping** — each mark op inverted
against its own forward state `states[i]`, with a `sameMarkValue` skip for forward no-ops. That skip is
locally correct and globally wrong: a redundant mark op (value already present when it applies) emits no
inverse, **but survives in `markOps`**, and its end-anchor bound a different atom than an earlier mark's.
When an intervening delete's inverse **revive** runs, it widens that surviving no-op'd mark onto the
revived atom — which no inverse neutralizes. Stale mark after undo.

**The tell was in the harness, not the code.** `@zettel/fuzz`'s `path-invert-differential` corpus
carried a deliberate cap — at most one mark op per burst — with a long comment explaining it routed
around "a confirmed pre-existing gap." The corpus, the thing every other guarantee stands on, had been
narrowed to stay green. That is the signal that should page the architect, and it is now written down as
this slice's war-story (`docs/war-stories.md`): **if you find yourself capping the harness to keep it
green, you have found a bug, not a scope boundary.**

## The fix — base-diff, restored and made local

Within one `invert(t, before, alloc?)`:
1. **Invert splices first** (unchanged id-stable revive/delete), reverse op order.
2. `D = apply(after, spliceInvs)` — because splice inverses delete `t`'s inserts and revive its deletes,
   **`D`'s live-atom set equals `before`'s** (same ids, same CRDT order), so offset `o` names the *same
   atom* in both. `D` still carries all of `t`'s appended mark ops.
3. **Diff `before` vs `D`** per touched `(path, type)`, over a **restricted domain** (the union of that
   type's mark-op spans in `D` ∪ revived segments), emitting dominating fresh-id counter-ops restoring
   `before`'s per-offset value, anchored in `D`. Path-scoped types diff against the **slot's own base**.
4. Inverse tx = `spliceInvs ++ markCounterOps`.

**Correct by construction, not by case-patching.** After the splices, live atoms = `before`'s; after the
counter-ops (highest ids → LWW winners), effective marks = `before`'s. The final review traced the
**locality lemma to source and found it airtight**: `before`'s own pre-`t` mark ops resolve to *identical*
spans in `before` and `D` (their anchors are live atoms; `D`'s live set/order equals `before`'s), so
every `before`-vs-`D` difference lives inside `t`'s own mark spans. The equivalence differential is
belt-and-suspenders, not the sole guard. Redundant marks, revive-widening, and dead anchors all dissolve
because the diff reads the transaction's *net* mark effect, never the fragile per-op forward states.

## Proven

- **Round-trip oracle (the load-bearing property):** `apply(after, invert(t, before).tx) ≡ before` on
  **live-atom identity AND effective marks over all types on all paths** (the dump is total across every
  slot and offset), over the **uncapped** corpus. The one-mark cap is gone.
- **Restricted ≡ full-walk** — a standing differential builds both inverses from identical inputs and
  asserts byte-identical round-trips; **zero divergence** across reseeded runs, so the shipped local
  optimization provably cannot drift from the full-walk definition. Transitive closure: restricted ≡ full
  (oracle) ∧ restricted ≡ before (round-trip) ⟹ full ≡ before.
- **Named regression, RED-first, both allocator paths** — the reproduced `mark→insert→delete→redundant
  mark` burst, asserted failing against the pre-fix code, passing after, under **both** the shared
  session allocator and the allocator-less fallback (isolating semantics from seeding, so no future
  allocator change can re-mask it).
- **Island-cell per-slot seam (pin 2)** — a path-scoped multi-mark burst inside a table cell round-trips,
  diffed against the slot's own base. This test is the **weld to the next slice** (the island-op
  undo-barrier lift builds directly on it).
- **Undo → redo → undo exactness (pin 3)** — driven through the real `History`; `redo` reproduces
  `apply(d0, t)` exactly and the second undo matches the first, byte-for-byte.
- **ADR-012 attribution (pin 4)** — counter-ops carry the undoer's id; cross-agent LWW winner assertions
  stay green with **no assertion changes** (the three test files touched are comment-only edits).

## Findings named

Per-task reviews (opus on the two crux tasks, direct diff review on the test-only tasks) passed clean.
The **final whole-branch review (opus)** returned **READY TO MERGE** and named one substantive residual:

- **[Fixed — corpus completeness] The fuzz generated only `addMark("bold", true)` over width-1 spans.**
  Both the round-trip oracle and the equivalence differential inherited that narrowness — never exercising
  `removeMark` as a forward op or multi-type per-path grouping in `diffMarks`. A subtler instance of the
  very blind spot this slice exists to kill, and a direct undercut of pin 1's "multi-mark, all of it." So
  it was fixed before merge, not deferred: `arbOpDescRaw` now generates a mark **type** (`bold`/`italic`,
  both expanding boolean marks), an **action** (add/remove), and a **span width** (1–3). The widened
  corpus **stayed green across five reseeded runs** — confirming the base-diff was already general; the
  harness simply wasn't exercising it. The two oracles are now genuine multi-type/removeMark guards.
- **Residual (non-blocking, documented honestly):** `fallbackAlloc`'s fixed `2_000_000` seed loses
  same-agent dominance only in the pathological ≥2M-counter class (real undo/redo thread the dominating
  shared allocator; the fallback is the direct-call/test path) — the comment was softened to state the
  truth rather than overstate a derived bound. Fallback dominance also assumes `t`'s mark ops share
  `t.meta.agent` (true for local undo) — now noted at the call site.

## Bench (measured, both shapes — pin 5)

| Row | Workload | Median `invert()` |
|-----|----------|-------------------|
| small-txn / large-doc | 100k-atom doc, one bold toggle undone | **0.236 ms** |
| large-txn / heavy-marks | 5k-atom doc, 300 overlapping mark ops | **1185 ms** |

The first row is the one that mattered: sub-millisecond on a 100k-atom document **proves the restricted
diff is O(touched range), not O(document)** — the everyday small-undo-on-a-big-doc case stays local, which
is exactly why the domain was restricted rather than shipping the full walk. The second row is the
pathological upper bound (300 *overlapping* marks force the domain to the whole doc, and the per-offset
`attributesAt` diff scales with mark count) — honest, not a regression gate; a per-segment `attributesAt`
cache is an available follow-up if that shape ever becomes real.

## Deferrals (each with a cause)

- **The island-op undo-barrier lift + structural-commands surface** — the next slice, welded to this fix
  via the island-cell per-slot seam test (pin 2). Now that the undo engine's inversion is correct, every
  red test in that slice has one suspect, not two.
- **`fallbackAlloc`'s ≥2M-counter pathological class** — matches the pre-existing splice fallback; real
  undo is dominant by construction. Out unless a real doc approaches 2M same-agent counters.

## Bottom line

The undo engine's mark inversion is back to its blessed base-diff shape: `invert` restores `before`
exactly (live atoms + effective marks) for arbitrary splice+mark transactions — multi-mark, delete+revive,
path-scoped — proven by an **uncapped, widened** corpus (now fuzzing removeMark + multi-type), a RED-first
regression guarding both allocator paths, and a standing differential pinning the shipped local diff to
the full-walk definition. Redo exactness and ADR-012 attribution hold with no assertion changes. Shipped
in `mark-invert.ts` + `transaction.ts` alone — the drift corrected, the harness's deliberate blind spot
removed in the same slice, and the lesson (capping the harness is a bug report) written into the
war-stories so the next narrowing-to-stay-green pages the architect.
