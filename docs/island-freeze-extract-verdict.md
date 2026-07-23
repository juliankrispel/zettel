# Freeze + extract verdict — the defineIsland seam is frozen, islands are userland packages

- **Status:** Written for human sign-off (Julian) — the island-freeze-extract exit deliverable (Task 4).
- **Date:** 2026-07-23.
- **Scope:** all core packages (freeze the seam), two NEW standalone packages
  (`@zettel/island-table`, `@zettel/island-figure`), `@zettel/view-dom` (de-auto-register mount + the
  subpath export), `@zettel/editor` (batteries), `@zettel/test-islands` + the demos (consumers).
  Measured: **623 unit tests passed (6 skipped); 43 Playwright scenarios in real Chromium** (all pass
  at `--workers=1`); `tsc -b` clean (including the DOM-less upstream programs); `island-gates.sh`
  exit 0. **A behaviour-preserving refactor given registration** — no assertion meaning changed.
- **Basis:** ADR 004 (moves Proposed → **Accepted** here) + the DX brief §8 ("`createEditor` → tables
  just work"). This is the final proof of the island-registry direction: **a userland island type is
  one package; adding one touches zero core code.**

## What shipped

The core/userland split is now real and permanent:
- **The `defineIsland` seam is FROZEN.** No `UNSTABLE` note remains anywhere; ADR 004 is Accepted and
  documents the frozen contract — the three facet signatures AND the **registration contract**
  (explicit call, idempotent, `@zettel/editor` registers built-ins by default) — plus the fine print:
  the single-instance requirement, the seam asymmetry, the byte-cost decision, and what is
  deliberately NOT frozen (`createEditor`'s options).
- **`table` and `figure` are standalone packages.** `@zettel/island-table` and `@zettel/island-figure`
  are the reference modules extracted verbatim. `@zettel/island-figure`'s skeleton — a `package.json`
  (peerDeps only), a `tsconfig.json`, and a single 148-line `src/index.ts` that reads top-to-bottom as
  the whole extension — IS the template a userland author copies. (The two will diverge: spans will
  fatten `island-table`'s model facet while `island-figure` stays small — a public exhibit of how
  small an island can be.)
- **Core `view-dom` is island-agnostic.** `mount()` names no island type — it imports nothing from the
  island packages and calls no `register*Island`. The dependency arrow points the right way (core →
  nothing; island packages → core via the `@zettel/view-dom/island-registry` subpath). A strengthened
  `island-gates.sh` enforces it (the island modules no longer live in `view-dom/src`; no `register*`
  in core).
- **Batteries live in `createEditor`.** It registers the built-ins by default (`registerBuiltinIslands:
  false` opt-out) via regular deps (editor is graph-top; it bundles them, no cycle). Both stories stay
  true: `createEditor` → tables just work; raw `view-dom` is the pure explicit contract.

## The single-instance doctrine (the load-bearing pin)

The registries are module-level `Map`s. In the workspace there is one instance of each core package,
so this is invisible today — but once these publish to npm, a consumer version mismatch could install
two copies of `@zettel/view-dom`: `registerTableIsland()` would write into one registry `Map` while
the app's `mount` reads the OTHER, and islands would **silently render `￼` with no error anywhere**
(the React "two Reacts" disease — and the humane fallback would actively mask it). The fix, pinned
before publish: `@zettel/island-table`, `@zettel/island-figure`, and `@zettel/test-islands` declare
model/projection/view-dom as **`peerDependencies`** (with matching `devDependencies: workspace:*` so
the workspace still resolves them), and ADR 004 documents the single-instance requirement as
frozen-contract fine print.

## The humane contract (both pins)

- **The unknown-island `￼` fallback** makes a forgotten registration degrade **visibly but
  gracefully** — never a crash. Asserted at the editor level with a deliberately-**unknown** island
  type (`"nope"`), which is deterministic under the global-registry pollution a suite creates (a "table
  specifically unregistered" assertion would be flaky).
- **Registration is idempotent** — a `Map.set` per facet — so `createEditor`'s defaults colliding with
  an app's explicit `register*Island()` call is a no-op, not an error. Asserted.

## Findings named

Per-task reviews (sonnet for freeze/editor, opus for the extraction crux) ran clean; each found only
nits, all folded. The **final whole-branch review (opus): MERGE-READY, no blocking items** — it
verified all six binding invariants across the diff (core island-agnostic; extraction verbatim +
peerDeps-correct; the seam frozen coherently with the `exports` map preserving existing imports;
batteries relocated; behaviour identity given registration; both stories hold). Its one LOW finding —
a stale "co-located sibling" comment on the seam file that STAYED in view-dom (the Task 3 fold
refreshed only the moved template files) — is **closed in this commit** (the comment now describes the
`@zettel/view-dom/island-registry` subpath the extracted packages import).

**Honest-verdict note (as promised in the spec):** the `@zettel/view-dom/island-registry` subpath is
new public surface **born frozen** — it skipped the unfrozen shakedown the rest of the seam got. It is
low-risk (a re-export of already-validated symbols, with both island packages as immediate consumers
that would have surfaced a problem), but it is the one part of the frozen surface with exactly one
slice of history behind it, and it deserves that acknowledgment.

## Deferrals (each scheduled)

- **`@zettel/editor` island serialization** (still throws on island runs) → separate; this slice added
  registration only.
- **Rich media** (real images / void objects in the figure media slot) → later; a pure view upgrade.
- **Binding a NESTED island's host** (a figure inside a table cell becoming editable) → nested-islands
  slice.
- **Spans / merged-cells corrections** (+ the `repairs.ts` corrections silent-drop observability) →
  the spans slice.
- **A future `@zettel/editor/core` subpath** (editor without the built-in island imports) → the named
  escape hatch if bundle size ever demands the à-la-carte path be byte-true.

## Bottom line

The `defineIsland` seam is frozen (a stable public API including the registration contract), `table`
and `figure` are standalone `@zettel/island-table` / `@zettel/island-figure` packages, and core
view-dom is island-agnostic — adding an island type touches zero core code, proven by two packages
that carry it entirely. The batteries live in `createEditor` (built-ins by default, opt-out for
à-la-carte), so both DX stories hold; the `peerDependencies` + single-instance doctrine closes the
duplicate-registry trap before publish; and the humane `￼` fallback plus idempotent registration make
the contract forgiving. Across 623 unit tests and 43 real-Chromium scenarios, tsc clean, island-gates
green, with no assertion meaning changed. The island-registry arc — seam → validate → freeze → extract
— is complete.
