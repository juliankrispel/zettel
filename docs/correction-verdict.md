# Correction-reasonableness verdict (M0 exit)

- **Status:** Written for human sign-off (Julian) per the handover's M0 exit requirement.
- **Date:** 2026-07-19
- **Scope:** Slices 3–4 projection-time corrections (empty-document, orphaned-parent, cycle,
  invalid-nesting, marker-inside-island-slot), plus concurrent block-property edits and
  deleted/tombstoned content, as they interact with `project()` and `corrections()` from
  `@zettel/projection`.
- **Method:** `packages/fuzz/src/sample-corrections.ts` builds 20 hand-constructed (not
  fuzzed), deliberately weird documents — one or more per category — and prints
  `materialize`, the projected tree, and `corrections(doc)`'s repair list for each. Run via
  `pnpm exec tsx packages/fuzz/src/sample-corrections.ts`. Every judgment below cites the
  actual sampled output (case numbers refer to that script's output).

**Overall verdict: PASS** (rendering reasonable + total; the tombstone `corrections()` bugs found while sampling are now FIXED — see the update note), with two ADR-005-deliberate surprising cases flagged for Julian's sign-off and one remaining scoped `corrections()` follow-up (island-slot recursion).

> **UPDATE (2026-07-19, same slice):** The three `corrections()` tombstone bugs this verdict
> surfaced (§3.1/#4, §3.2/#18, §3.3/#19) — all one root cause: `repairs.ts` not skipping dead
> runs, contradicting ADR 006's live-space contract — have been **fixed** by aligning
> `repairs.ts` with `project.ts` (`if (r.deleted) continue` before block-collection and
> offset advance), with two committed regression tests in `repairs.test.ts`. Re-sampled:
> #4 now reports `orphaned-parent @ a:1`, #18 reports `(none)` (no phantom repair), #19
> reports `invalid-nesting @ a:7`. The §3 analysis below is retained as the record of what was
> found. The ONE remaining `corrections()` gap is §3 case **#11** — `corrections()` does not
> recurse into island slots the way `project()` does — which is a *separate* (non-tombstone)
> limitation, scoped as a follow-up before UI is built on `corrections()`.

Original assessment (pre-fix): the rendering path (`project()`) is reasonable and total across every one of the 20 sampled
cases — nothing throws, nothing silently drops content, and the two known-surprising design
choices (root-promotion instead of nearest-valid-ancestor for cycles and invalid-nesting) are
already deliberate, ADR-documented tradeoffs (ADR 005) that I judge acceptable. The concern
was `corrections()`, the repair-transaction-surfacing half of the same module: sampling
surfaced three concrete cases (#4, #18, #19) — now fixed as noted above — plus the island-slot
recursion gap (#11). See §3.

---

## 1. Per-category verdicts (projection / `project()`)

### 1.1 empty-document — REASONABLE

- **#1**, `doc()` with zero runs → implicit paragraph, `materialize` `""`.
- **#2**, a doc that had content but all of it was deleted → same implicit-paragraph
  fallback, `materialize` `""`.

Both total, both indistinguishable from "a genuinely empty doc" to a renderer. Reasonable —
an editor needs *some* block to place a cursor in, and this is the only case where
"synthesize a block that was never in the log" is correct.

### 1.2 orphaned-parent — REASONABLE, with one MISS (see §3)

- **#3**, parent id that never existed (`ghost:9`) → child promoted to root, one repair
  reported (`orphaned-parent @ a:0`). Correct and reasonable.
- **#4**, parent that *was* valid but was later deleted (tombstoned) → child correctly
  renders at root (`project()` shows `list-item [a:1] "child"` un-nested), but
  `corrections(doc)` reports **zero** repairs for this case — it should report one. This is
  the "dead markers still count as valid parents" bug; see §3.1.

### 1.3 cycle — REASONABLE, but worth flagging (ADR 005, deliberate)

- **#5** (2-cycle), **#6** (3-cycle), **#7** (self-parent): every cyclic block is flattened
  independently to root. E.g. #6's three-marker cycle A→B→C→A renders as three *siblings* at
  root, not as any partial chain among them.
- `corrections()` correctly reports one `cycle` repair per implicated marker in all three
  cases (#5: 2 repairs, #6: 3 repairs, #7: 1 repair) — this category's `corrections()`
  behavior sampled clean.

**Surprising-but-total, flagged per the brief:** flattening loses *all* relative structure
between the cyclic markers, even when part of the chain was legitimate before the cycle
closed (e.g. in a longer chain `root→A→B→C→A`, all four markers below the cycle become root
siblings, not just the three in the cycle). ADR 005 explicitly chose this over
"nearest-valid-ancestor" for simplicity and guaranteed single-pass convergence. I judge the
choice reasonable engineering (idempotent, no re-check-after-repair loop needed) but the
*result* is visually jarring — a user watching two concurrent indents cycle each other would
see their whole list flatten, not just the two conflicting items. Flagged for Julian.

### 1.4 invalid-nesting — REASONABLE for shallow cases; SURPRISING for deep ones (ADR 005, deliberate)

- **#8**, heading under a paragraph (paragraph is a leaf) → heading promoted to root.
  Reasonable; there's no valid ancestor to fall back to here anyway.
- **#9**, list-item directly under a blockquote (not in `blockquote`'s allowed children) →
  promoted to root. Reasonable, same reasoning.
- **#10** (the flagship case): `list(a0) → list-item(a1) → paragraph(a2) → list(a3) →
  list-item(a4)/"deep"`. `a3` (a `list`) is invalid under `a2` (a `paragraph`, a leaf) — but
  `a1` (the `list-item` two levels up) **could validly contain a `list` child directly**
  (`list-item: [paragraph, list]`). The actual correction promotes `a3` (and everything
  under it — `a4` and its text) straight to **root**, not to `a1`. Sampled output:
  ```
  - list [a:0]
    - list-item [a:1]
      - paragraph [a:2]
  - list [a:3]
    - list-item [a:4] "deep"
  ```
  The `a3` subtree is disconnected entirely from its otherwise-sensible ancestry one level
  up. This is the single most surprising case in the whole sample set — a user editing a
  deeply nested list who ends up here (e.g. via a concurrent turn-into that makes an
  intermediate block a leaf type) would see their sub-list jump to the top of the document,
  not just un-indent by one level.

Both are consequences of the same ADR-005 policy (root is the only fallback `resolveParent`
ever considers; it never walks back up to test intermediate ancestors). I consider the
*shallow* cases (#8, #9) unambiguously reasonable. The *deep* case (#10) is total and
non-corrupting, but I would not call the placement "reasonable" from a user's perspective —
it's a correctness-preserving but discontinuity-introducing repair. Flagged for Julian.

- `corrections()` sampled correctly here: one `invalid-nesting` repair each for #8, #9, #10,
  targeting the misplaced child (`a:1`, `a:1`, `a:3` respectively). Clean.

### 1.5 marker-inside-island-slot — REASONABLE rendering, but a `corrections()` blind spot (see §3.2)

- **#11**: a table cell (`tableIsland`) whose sole content is an orphaned marker
  (`list-item` parented to `ghost:9`). `project()` recurses into the slot and applies the
  exact same `resolveParent` correction *within* the slot's own root — the cell renders as
  `list-item [cell:0] "hi"` at the slot's root. Reasonable: nesting corrections are properly
  scoped per-document, and a slot is just another `Doc`.
- `corrections(doc)` at the top level reports **zero** repairs for this document —
  `corrections()` never recurses into island slots at all (it has no path/island handling,
  unlike `project()` and `applyOp`). It isn't *wrong* about the top-level document, but it
  gives a false sense of completeness: a caller who trusts "`corrections(doc)` is empty, so
  nothing needed fixing" would be wrong whenever the fix happened inside a table cell. See
  §3.2.

### 1.6 concurrent block-property edits — REASONABLE and convergent

- **#12/#13**: two agents concurrently `turnInto()` the same marker (`heading` vs.
  `blockquote`). Both apply orders converge to the identical result (`blockquote`, LWW by
  mark-op id via `pidCompare`). Deterministic, no corrections needed (there's nothing broken
  to correct — this is ordinary last-writer-wins concurrency, not a structural defect).
- **#14**: two agents concurrently `indent()` the same marker under two different, both
  individually valid, parents. Converges deterministically to one winner
  (`blockquote > paragraph`). Reasonable — this is exactly the kind of conflict CRDT mark
  ops are designed to resolve, and it does so without needing the correction machinery at
  all (both target parents are valid, so `resolveParent` never rejects either).

### 1.7 deleted-then-reanchored content — REASONABLE

- **#15→#16→#17**: a bold mark spans `"ell"` inside `"hello"`; the spanned text is deleted
  entirely (both mark endpoints land on tombstoned positions); new text (`"XYZ"`) is then
  inserted exactly at the collapse point. The mark survives the deletion as an exact
  zero-width point (materialize goes `"hello"` → `"ho"`, mark intact around nothing) and then
  re-expands to cover the newly inserted text (`"ho"` → `"hXYZo"`, all of `"XYZ"` inherits
  bold). This is ADR 006's exact-reanchoring-via-tombstones guarantee doing its job — no
  corruption, no dangling reference, and the "typing at the exact point where deleted bold
  text used to be inherits bold" behavior matches ordinary rich-text-editor expectations
  (Google Docs / Word do the same for expanding marks). Reasonable.

### 1.8 compound (multiple categories stacked) — REASONABLE

- **#20**: one document combining an orphaned-parent, an invalid-nesting, and a 2-cycle
  simultaneously. `project()` still produces a fully-formed, non-throwing tree
  (`materialize`: `" one two  three"`), and `corrections()` reports all four expected
  repairs (`orphaned-parent`, `invalid-nesting`, two `cycle` entries) — the categories don't
  interfere with each other. Reasonable; corrections compose independently as designed.

---

## 2. Summary table

| # | Category | `project()` reasonable? | `corrections()` correct? |
|---|---|---|---|
| 1–2 | empty-document | Yes | Yes (nothing to report) |
| 3 | orphaned-parent (basic) | Yes | Yes |
| 4 | orphaned-parent (parent deleted) | Yes | **No — misses the repair** |
| 5–7 | cycle | Yes, but flattens further than a user might expect (ADR 005, deliberate) | Yes |
| 8–9 | invalid-nesting (shallow) | Yes | Yes |
| 10 | invalid-nesting (deep, valid ancestor nearby) | Total, but jarring — jumps past a valid nearer ancestor to root (ADR 005, deliberate) | Yes |
| 11 | marker-inside-island-slot | Yes (per-slot recursion works) | **No — never recurses into islands** |
| 12–14 | concurrent block-property edits | Yes, deterministic | Yes (nothing to report) |
| 15–17 | deleted-then-reanchored content | Yes | N/A (not a structural correction) |
| 18 | dead marker still generates a repair | — | **No — phantom repair for invisible marker** |
| 19 | invalid-nesting behind a tombstone | Yes (project still correct) | **No — misses the repair (offset desync)** |
| 20 | compound | Yes | Yes |

---

## 3. `corrections()` reliability: three concrete bugs found while sampling

`project()` correctly treats deleted runs as invisible everywhere (`packages/projection/src/project.ts`
explicitly `continue`s on `r.deleted` before both building blocks and advancing its live
offset counter, matching ADR 006's live-space contract). `corrections()`
(`packages/projection/src/repairs.ts`) does **not**: it iterates `doc.runs` with no `deleted`
check at all, both when deciding which markers to consider and when accumulating the
`offset` passed to `attributesAt`. Root cause is one omission with three symptoms:

### 3.1 Dead markers still "exist" as valid parents (case #4)

`repairs.ts` pushes *every* marker run into its `raws`/`byId` map, dead or alive. In case
#4, the parent marker `a:0` (a `list`) is deleted, but it stays in `byId`, so when
`resolveParent` checks whether `a:1`'s declared parent (`a:0`) exists, it says yes — even
though `project()` (which correctly excludes dead markers) has already re-homed `a:1` to
root. Net effect: `corrections()` reports nothing for a document that visibly needed, and
got, a repair.

### 3.2 Phantom repair for an invisible marker (case #18)

The flip side of 3.1: a marker that is *itself* dead (tombstoned) but has a broken `parent`
pointer is still included in `raws`, so `corrections()` proposes a repair transaction for
it — even though that marker no longer appears anywhere in `project()`'s output (case #18's
projected tree is just the implicit paragraph holding `"x"`; the dead, orphaned marker isn't
in it). A caller surfacing "we auto-fixed N things, want to undo?" to a user would show a
repair for content the user can't see and never asked about.

### 3.3 Tombstone-preceded markers silently skip needed repairs (case #19)

`repairs.ts`'s `offset` counter increments by `r.text.length` (or `1`) for **every** run,
live or dead — it does not skip dead runs the way `project.ts` does. Per ADR 006,
`attributesAt`/`resolveAnchor` (which `attributesAt` is queried at that `offset`) expect a
**live**-space offset. Whenever a dead **text** run of length > 1 precedes a marker,
`repairs.ts`'s offset for that marker is inflated by the tombstone's length, so
`attributesAt(doc, offset)` reads the attrs of the *wrong* live position — in case #19, it
reads past the intended marker entirely, so the mark-op-based `parent` override (set via
`indent()`) is invisible to `corrections()`, which falls back to reading `undefined` and
skips the marker (`if (b.parent === undefined) continue`). Meanwhile `project()`, whose
offset math correctly skips the same tombstone, applies the invalid-nesting correction as
expected (case #19's tree shows the `heading` correctly promoted to root). Confirmed by a
direct control test: the identical scenario *without* the preceding tombstone (same
mark-op-based `indent()`, no tombstone) **does** produce the correct `invalid-nesting`
repair — isolating the tombstone as the cause.

**Recommendation (not applied — out of scope for this task):** align `repairs.ts` with
`project.ts`: skip `r.deleted` runs both when building `raws` and when advancing `offset`.
This is a small, contained fix in `packages/projection/src/repairs.ts`, but it changes
`corrections()`'s observable output for any document containing tombstones near a corrected
marker, so it should land as its own reviewed change with its own tests (a natural
extension of `repairs.test.ts`), not folded into this verdict.

---

## 4. What to sign off on

1. **Projection (`project()`) reasonableness — recommend PASS.** All 20 sampled documents,
   across every documented correction category plus concurrent edits and tombstone
   interactions, render as total, sensible, non-corrupting trees. No case needed a
   workaround or produced garbled output.
2. **Two ADR-005-deliberate "surprising but total" design points — for awareness, not
   blocking:**
   - Cycles flatten *all* implicated markers to root as siblings (case #5–7), not just
     breaking the cycle edge.
   - Deep invalid-nesting jumps straight to root even when a valid grandparent exists one
     level up (case #10) — the single most visually jarring sampled outcome.
   Both are consistent with ADR 005's explicit "total > best-effort, root is the only
   guaranteed-terminating fallback" rationale. I judge them acceptable engineering
   tradeoffs; flagging per the brief's instruction to surface anything technically-total-but-
   surprising.
3. **`corrections()` reliability — tombstone bugs FIXED this slice; one scoped follow-up remains.**
   The three tombstone-rooted cases (#4, #18, #19) are fixed (`repairs.ts` now skips dead runs,
   with regression tests) — `corrections()` now agrees with `project()` for tombstoned
   documents. The remaining gap is #11: `corrections()` does not recurse into island slots, so
   it under-reports repairs that occur inside a table cell (it isn't *wrong* about the
   top-level document, but it's incomplete). This is a separate, non-tombstone limitation;
   recommend a scoped follow-up (give `corrections()` the same per-slot recursion `project()`
   has, prefixing repairs with the island path) before UI is built on `corrections()`'s output.

---

## 5. Files

- Sampler: `packages/fuzz/src/sample-corrections.ts` (run via
  `pnpm exec tsx packages/fuzz/src/sample-corrections.ts`).
- This verdict: `docs/correction-verdict.md`.
- Related ADRs: `docs/decisions/005-correction-order.md` (root-promotion policy),
  `docs/decisions/006-tombstones-cross-agent-convergence.md` (live/full-space contract that
  `repairs.ts` violates).
