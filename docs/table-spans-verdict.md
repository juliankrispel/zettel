# Table spans verdict — colspan/rowspan resolved at read time, shipped entirely in userland

- **Status:** Written for human sign-off (Julian) — the table-spans exit deliverable (Task 6).
- **Date:** 2026-07-23.
- **Scope:** `@zettel/island-table` (the `merges` data model, `mergeCells`/`unmergeCells` ops, the
  `resolveMerges` resolver, span-aware render), `@zettel/fuzz` (the convergence + tiling differential),
  `@zettel/test-islands` (re-export lines), and a separate demo page. Measured: **641 unit tests passed
  (6 skipped); 47 Playwright scenarios in real Chromium** (all at `--workers=1`); `tsc -b` clean;
  `island-gates.sh` exit 0; and **`git diff main..HEAD` touches ZERO `packages/model|projection|view-dom`
  src** — the headline.
- **Basis:** ADR 004's merged-cells paper design; the [island-freeze-extract verdict](island-freeze-extract-verdict.md)
  (`table` is now the standalone `@zettel/island-table` package). ADR 012 (higher-op-id-wins LWW).

## What shipped — and the proof point

Tables support colspan/rowspan. The headline: **this is the first island capability shipped ENTIRELY in
a userland package** — the whole diff lives in `@zettel/island-table` + `@zettel/fuzz` + the demo, with
**zero core changes** (grep-gated every task and across the branch). The freeze/extract arc's promise —
*adding to an island type touches no core code* — is now a demonstrated fact, not a claim.

The doctrinally-important part: **degeneracies resolve deterministically at READ time**, not by write-back.
"Validity is interpretation" is a read-time claim; a durable-corrections path would be write-back
normalization the model forbids. So:
- `merges` (a `Merge = {id, anchorRow, anchorCol, rows, cols}` list) + `deletedMerges` join `TableProps` on
  the same append/tombstone discipline as rows/cols; `mergeCells` appends, `unmergeCells` tombstones (never
  prunes — so unmerge restores the hidden cells' preserved content for free, proven end-to-end in the e2e).
- `resolveMerges(props): { merges, covered, notes }` — a pure, deterministic, **PUBLIC** function (the
  reading API the span-blind projected grid can't carry) — resolves every degeneracy on read.
- Render recomputes spans from `props`, so `@zettel/projection`'s `IslandNode.grid` is untouched (the
  zero-core choice); a no-merge table renders byte-identically (existing view-dom table tests + e2e green,
  no assertion changes).

## The resolver — four rules, every degeneracy counted

`resolveMerges` is total and deterministic:
1. **Filter + empty** → drop merges in `deletedMerges` / with no live cell (`dropped-empty` note).
2. **Contiguity** → a merge whose live covered region isn't a contiguous live rectangle (a concurrent
   INSERTION split it) dissolves (`dissolved-split`). Whole-row/col REMOVAL keeps contiguity — the live grid
   closes up — so removal never dissolves.
3. **Overlap** → descending-op-id greedy accept (**higher-op-id-wins**, ADR 012's single LWW story); a
   survivor overlapping an accepted rectangle **dissolves entirely** (`dissolved-overlap {loser, winner}`) —
   dissolve-the-loser avoids the tie/nondeterminism a "largest live rectangle" clamp invites, and "my merge
   came apart" is more legible than "my merge mysteriously shrank".
4. **Anchor** → a dead anchor is promoted to the first live covered cell, row-major (`anchor-promoted`).

Every resolution is a **`note`** — read-normalization without observability would violate the no-silent-caps
rule; a user whose merge shrank/dissolved gets a record of why, and the fuzz asserts the notes converge too.

## Proven convergent + tiling-safe

The `@zettel/fuzz` differential (2000 runs): concurrent `mergeCells`/`unmergeCells`/`addRow`/…/`removeColumn`
from two agents, both rebase orders → `resolveMerges` yields an identical `{merges, covered, notes}`; AND the
**tiling invariant** — every live cell classified EXACTLY ONCE (anchor / covered / plain; covered disjoint;
no cell both covered and hosted) — holds for every layout. The invariant independently re-walks each
rectangle and throws on a double-write, so it genuinely catches a resolver that double-covers. A standing
guard asserts all four note-kinds actually occur in the corpus (non-vacuity), and a sabotage confirmed tiling
is load-bearing: accepting overlapping merges made **tiling** fail ("cell classified twice") while
**convergence stayed green** (a deterministic-but-wrong resolver still converges) — so tiling is what catches
a wrong resolver.

## Findings named

Per-task reviews (sonnet, opus for the resolver crux) ran clean modulo folded nits. The **final whole-branch
review (opus)** verified four of five binding invariants clean and found **one HIGH blocker, now fixed**:
- **[Fixed — blocker] `mergeCells` appended `props.merges` UNSORTED.** Two agents merging concurrently left
  the durable doc state rebase-order-dependent (`[A,B]` vs `[B,A]`), and `project()` forwards props verbatim,
  so the projected TREE diverged cross-agent — contradicting the codebase's own `addDead` sort discipline
  (`deletedMerges` was sorted; `merges` wasn't — the asymmetry was the tell). The user-visible render still
  converged (`resolveMerges` re-sorts survivors by id), which is exactly why the spans differential — which
  canonicalized before comparing — masked it. **Fixed** (`c3368b6`): sort `merges` by `pidCompare(id)` on
  append (mirroring `addDead`; `resolveMerges` is order-indifferent so nothing else changed), PLUS a **raw
  (non-canonicalized) props-convergence guard** in the fuzz that fails without the sort (counterexample
  `a:504` vs `b:504`) and passes with it — closing the exact detection gap.
- **Residual (non-blocking):** an anchor-outside-its-rows robustness note (unreachable via the op builders);
  `escapes()===0` is near-tautological in three e2e tests post-remount (only the covered-not-editable click
  is meaningful); the fuzz base doc uses fixed ids (deliberate). All triaged, none blocking.

## Deferrals (each with a cause)

- **Durable corrections / the `repairs.ts` silent-drop fix** — spans returns `[]` from the corrections facet
  BY DESIGN (read-normalization, nothing pruned/persisted); the silent-drop fix stays its own forward-note
  (it only bites a type that emits durable structural repairs).
- **Undoable `mergeCells`/`unmergeCells`** → the island-op undo-barrier lift (deferred, as for `addRow`/
  `removeRow`); this is also why the demo triggers merge/unmerge via a full remount (no structural-command
  seam on `MountHandle` yet).
- **Merges spanning nested tables** → out.

## Bottom line

Tables support colspan/rowspan, resolved deterministically at read time by a pure, PUBLIC `resolveMerges`
whose `notes` make every degeneracy observable (nothing silently dropped); concurrent merge/unmerge/row-col
edits converge (layout, notes, AND raw doc state — the last a final-review save), and every layout satisfies
the tiling invariant. Shipped ENTIRELY in `@zettel/island-table` + `@zettel/fuzz` + the demo — the first
island capability made real entirely in a userland package, the freeze/extract proof point delivered. Across
641 unit tests and 47 real-Chromium scenarios, tsc clean, island-gates green, zero core changes, with the one
convergence blocker found and fixed before merge.
