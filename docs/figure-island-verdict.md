# figure island verdict — the seam validated by a second type, zero core changes

- **Status:** Written for human sign-off (Julian) — the figure-island exit deliverable (Task 6).
- **Date:** 2026-07-23.
- **Scope:** `@zettel/view-dom` (the `figure.ts` reference module + the `data-z-slot` rename), a small
  `@zettel/projection` wiring (`repairs.ts` consults the `corrections` facet), demo + e2e. Measured:
  **620 unit tests passed (6 skipped); 43 Playwright scenarios in real Chromium** (all pass at
  `--workers=1`); `tsc -b` clean; `island-gates.sh` exit 0.
- **Basis:** the [island-registry verdict](island-registry-verdict.md) (the three-facet `defineIsland`
  seam) + ADR 004's "validate against a second type before freezing." This is that validation.

## What shipped

`figure` is a real, registered SECOND island type — a `<figure>` with a read-only `media` slot and an
editable `caption` slot (2 fixed slots, no grid, no structural ops — structurally unlike table's
N-cell grid). The headline result: **its caption editing works through the UNCHANGED `mount`
machinery** — the only `mount`/core edit in the entire slice is the `registerFigureIsland()`
registration call. A figure's caption becomes a nested editable binding through the exact
`createBinding` + path-prefixed-op path a table cell uses. **The seam is island-type-agnostic, proven
against a genuinely different shape.**

Plus the two carried debts, closed:
- **`data-z-cell → data-z-slot`** — the host attribute is now generic (shared by table + figure); each
  facet owns its own *value* format and emit+parse. The value format is byte-identical (`pathKey`
  unchanged), so the rename changed no behaviour — only the attribute string in table's tests/e2e.
- **The projection `corrections` facet is wired** — `repairs.ts` consults
  `getIslandProjection(type).corrections(island)`; table + figure return `[]` so real docs are
  byte-identical, and a stub-island gate proves it's live and carries the correct island path prefix.

## Zero core changes — proven for all THREE facets

The slice's thesis is "a second type needs zero core edits." The final review confirmed it across the
whole diff, and — importantly — for all three facets, not just the view:
- **View (binding):** a `beforeinput` in the `<figcaption>` lifts a `splice` with
  `path:[{islandId, slotId:"caption"}]` onto the outer doc, routed by the unchanged
  `getIslandView(type).binding.enumerateHosts` path. The media slot is untouched; the root counts the
  figure as one position.
- **Projection:** figure's `project` returns a non-grid 2-slot `IslandNode` (the seam already admitted
  it — the deleted compile-only paper-check had proven this).
- **Model:** an `op:"island"` addressed to a figure reaches `getIslandModel("figure").applyChange`
  (identity → a deterministic no-op). The gate for this was hardened during final review to assert
  `d2 !== d` — a fresh doc ref proves the facet path genuinely ran (the registered path rebuilds via
  `replaceRun`; the unregistered fallback returns the same ref), so a dropped figure-model
  registration would fail *this* gate — the sole gate for the third facet.

## The cross-capture contract (the review's strong amendment)

Islands are recursive, and table + figure share the `data-z-slot` attribute — so a figure nested in a
table cell renders a `<figcaption data-z-slot>` *inside* the table's element, which the table's scoped
`querySelectorAll('[data-z-slot]')` would cross-capture. The rule every island's `enumerateHosts` now
obeys (the contract the next island author copies): **keep only hosts whose value strict-parses to
this facet's format AND whose leading segment equals `zid(islandId)`.** Proven non-vacuously — the
filter test injects a 3-part `zzz:9|foo|bar` host (which a length-only filter would admit) and asserts
rejection; the nested-figure test renders a genuinely nested `<figcaption>` (raw query finds 2, the
filtered enumerate finds 1); and the **sibling-types** test — a table and a figure editing side by
side through one mount — is the "registry is real" scenario, with byte-identical cross-checks proving
no cross-capture in either direction.

## Media read-only is VIEW policy, not model law

Pinned and tested: the model *accepts* a path op into the `media` slot (the figure re-renders with the
new content); media is read-only only because figure's `binding` doesn't offer it as a host — the
media container carries no `data-z-slot` at all, so it's structurally unbindable. This keeps rich
media (real image editing, alt-text) a **pure view upgrade** later — add a media binding, no model
change.

## Findings named

The final whole-branch review (opus) returned **MERGE-READY, no correctness defects**, and verified all
six binding invariants across the diff. It raised one test-strength item and triaged the rest:
- **[Fixed] Model-facet gate non-vacuity** — the sole gate for figure's model facet couldn't
  distinguish "facet reached" from "unregistered fallback" (both left the doc materially identical).
  **Fixed** (`fb497f1`) with `expect(d2).not.toBe(d)`, which is true only when the registered path ran.
- **[Forward note — spans slice] Corrections structural-anchor drop.** `repairs.ts` resolves an island
  repair's slot via `markerId → containing live slot`; a future merged-cell repair addressed to a
  props-level structural anchor (not an in-slot marker) would resolve to no slot and be *silently*
  dropped. Behaviour-neutral today (table + figure return `[]`); when spans lands, the drop path should
  become observable (assert/log) and handle slotless island repairs. Recorded for that slice.
- **[Nits, acceptable]** figure's `fieldTouches:{}` is untested metadata (no runtime consumer this
  slice); one figure e2e model-dump uses `toContain` (backed by an exact DOM `toHaveText`).

## Deferrals (each scheduled)

- **Freeze the seam + extract `@zettel/island-table` / `@zettel/island-figure` to standalone packages
  + tidy the `export *` barrel** → the next (packaging) slice; freezing now waits on nothing further —
  figure has validated the seam.
- **Rich media** (real images / void objects in the media slot) → later; a pure view upgrade.
- **Binding a NESTED island's host** (a figure inside a table cell becoming editable) → `mount`'s
  `ensureCells` walks top-level island runs only; the cross-capture filter merely guarantees no
  mis-capture. Nested-island binding is the nested-islands slice.
- **Structural ops on figure** → not needed (fixed 2-slot shape). **Spans/merged-cells corrections** →
  paper-only (ADR 004; the corrections wiring above is ready for it).

## Bottom line

The `defineIsland` seam is validated by a real, structurally-different second type: `figure` edits its
caption through unchanged core — the only mount edit is a registration call — with all three facets
exercised, the shared `data-z-slot` attribute made cross-capture-safe by a strict-parse-by-zid filter
(the contract for the next island author), and table + figure proven to coexist and edit through one
mount. Across 620 unit tests and 43 real-Chromium scenarios, tsc clean, island-gates green, with the
sole thesis-gate hardened before merge. Freeze + extract to standalone packages — the final proof that
an island type is a userland module — is the next slice, and it now waits on nothing.
