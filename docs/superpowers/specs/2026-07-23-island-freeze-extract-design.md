# Freeze the defineIsland seam + extract island packages

- **Status:** Approved for planning (Julian), 2026-07-23. Packaging / API-freeze slice. New branch
  `island-freeze-extract` off `main`.
- **Relates to:** the [island-registry verdict](../../island-registry-verdict.md) + the
  [figure-island verdict](../../figure-island-verdict.md) (the three-facet `defineIsland` seam,
  validated against a second type); [ADR 004](../../decisions/004-island-op-registry.md) (moves from
  Proposed → Accepted here); the DX brief §8 ("`createEditor` → tables just work").

## Purpose

The `defineIsland` seam is cut and validated against a second type (`figure`). This slice makes the
core/userland split **real and permanent**: it **freezes** the seam (a stable public API), **extracts**
`table` and `figure` into standalone `@zettel/island-table` / `@zettel/island-figure` packages, and
makes core `view-dom` **island-agnostic** — `mount()` no longer knows any island type exists. The
"batteries" relocate to where the layering already puts them: `@zettel/editor`'s `createEditor`
registers the built-ins by default (with an à-la-carte opt-out). The proof: **a userland island type
is one package; adding one touches zero core code** — and `@zettel/island-figure`'s ~20-line skeleton
is the template a userland author copies.

## Grounding (measured, not assumed)

- **The cycle forces de-auto-registration.** `@zettel/island-table` must depend on `@zettel/view-dom`
  (for `defineIslandView`/`IslandRenderCtx`). So `view-dom`'s `mount()` — which today calls
  `registerTableIsland()`/`registerFigureIsland()` (`mount.ts:142/145`) — **cannot** import them from a
  downstream package. `mount()` drops those calls; core view-dom stops importing `islands/table|figure`.
  This dependency arrow pointing the right way (core → nothing; island packages → core) IS what
  island-agnostic means.
- **A subpath export keeps the DOM seam out of DOM-less upstream compiles.** Today `test-islands`
  imports `table.ts` via a relative path (not the `@zettel/view-dom` barrel) precisely because the
  barrel re-exports DOM-heavy `mount`/`render` and breaks the model/projection/fuzz DOM-less `tsc`
  programs. The extracted island packages import `defineIslandView` from a **`@zettel/view-dom/island-
  registry` subpath** (package.json `exports`; `moduleResolution: bundler` honors it) — exposing only
  the view seam + `IslandRenderCtx`, not `mount`/`render`. The `/// <reference lib="dom" />` the
  reference modules already carry keeps them compilable when pulled upstream (as today).
- **Consumers to update:** `test-islands/src/index.ts` (relative→package imports), the demos
  (`table.html`/`figure.html` → import the island package + register), `mount.ts` (drop the register
  calls + the `islands/table|figure` imports), `view-dom/src/index.ts` (stop re-exporting the island
  modules; add the `island-registry` subpath).
- **Registration is already idempotent** (`defineIsland*` is a `Map.set`; `register*Island` just calls
  the three setters) — so editor-defaults + explicit user calls colliding is a no-op by construction.
  This slice PINS it (a test) and FREEZES it as contract.
- **`@zettel/editor` is downstream of everything** (its deps are model/projection/view-dom) — it can
  depend on the island packages with no cycle. Its `serialize` still throws on island runs (island
  serialization stays deferred); this slice only adds *registration*, not serialization.

## Scope

**In — Freeze:**
- Remove the `UNSTABLE` note from all three registry exports (`defineIslandModel` in model,
  `defineIslandProjection` in projection, `defineIslandView` in view-dom).
- Add a `@zettel/view-dom/island-registry` **subpath export** surfacing `defineIslandView`,
  `getIslandView`, `IslandViewFacet`, `IslandRenderCtx` (the DOM seam, without `mount`/`render`).
- ADR 004 → **Accepted**; document the **frozen `defineIsland` contract** — the three facet signatures
  AND the **registration contract**: registration is an explicit call, idempotent, and
  `@zettel/editor` registers the built-ins by default. Flip any README "unstable — do not consume"
  language to the frozen contract **in the same commit**.

**In — Extract (two packages):**
- `@zettel/island-table` (`packages/island-table/`) — `table.ts` moved verbatim; deps
  `@zettel/model`, `@zettel/projection`, `@zettel/view-dom`. Exports `registerTableIsland`,
  `tableIsland`, `cellKey`, `addRow`/…, `TableChange`/`TableProps`, etc.
- `@zettel/island-figure` (`packages/island-figure/`) — `figure.ts` moved verbatim; same deps.
  Exports `registerFigureIsland`, `figureIsland`. Its minimal `package.json`/`tsconfig`/`src/index.ts`
  skeleton IS the userland template — keep it honestly minimal.

**In — De-auto-register + relocate batteries:**
- `mount()` drops `registerTableIsland()`/`registerFigureIsland()` and their imports; view-dom core
  names no island type.
- `@zettel/editor`'s `createEditor(opts?)` registers table + figure **by default** (calls
  `registerTableIsland()` + `registerFigureIsland()` from the new packages), with an opt-out
  (e.g. `opts.registerBuiltinIslands === false`). Editor deps += the two island packages.
- `test-islands` imports `register*Island` + constructors from the new packages (not the relative
  view-dom path). The demos import their island package + register before `mount`.

**Out (deferred, each with a reason):**
- **`@zettel/editor` island serialization** (still throws on island runs) → separate; this slice adds
  registration only.
- **Rich media; nested-island binding; structural ops; spans/merged-cells corrections** → later (the
  corrections silent-drop forward-note stays for the spans slice).
- **Migrating fuzz/model helpers off the island packages** beyond what the import-relocation requires.

## Architecture

### A. Freeze — the frozen public surface
- `@zettel/model`: `defineIslandModel`/`getIslandModel`/`IslandModelFacet` — drop UNSTABLE, documented
  stable.
- `@zettel/projection`: `defineIslandProjection`/`getIslandProjection`/`IslandProjectionFacet` — same.
- `@zettel/view-dom`: `defineIslandView`/`getIslandView`/`IslandViewFacet`/`IslandRenderCtx` — exported
  via a `"./island-registry"` subpath in `package.json` `exports` (so island packages import
  `@zettel/view-dom/island-registry` without dragging `mount`/`render`). The main barrel keeps
  `getIslandView` for its own internal use but need not re-export the island modules.
- **The registration contract (frozen):** `register<Type>Island(): void` — an explicit call, idempotent
  (a `Map.set` per facet), never an import side effect. `@zettel/editor` registers the built-ins by
  default. Documented in ADR 004 as part of the surface.

### B. Extract — two standalone packages
Each package: `package.json` (`name`, `main: ./src/index.ts`, deps model/projection/view-dom, a
`tsconfig.json` extending base with the `dom` lib as the reference modules need), `src/index.ts` = the
moved reference module verbatim (importing `defineIslandView` from `@zettel/view-dom/island-registry`,
`defineIslandModel` from `@zettel/model`, `defineIslandProjection` from `@zettel/projection`). Added to
the root `tsconfig.json` `references` + the pnpm workspace. `island-gates.sh`'s reference-purity grep
now targets the packages' `src/index.ts` (still: public seam imports only, no `../` escape — trivially
true across a package boundary).

### C. De-auto-register + editor batteries
- `mount.ts`: delete the two `register*Island()` calls + imports. `getIslandView` import stays (from
  the co-located registry or the subpath — its choice).
- `createEditor` (`@zettel/editor`): `if (opts?.registerBuiltinIslands !== false) { registerTableIsland();
  registerFigureIsland(); }` at construction (before the first project/mount). Idempotent, so a user who
  ALSO calls them explicitly is fine.
- `test-islands`: `registerBuiltinIslandsForTest` + constructor re-exports now from `@zettel/island-table`
  / `@zettel/island-figure`. (The DOM-less-upstream `tsc` constraint is re-verified — the packages carry
  the `/// <reference lib="dom" />` as `table.ts`/`figure.ts` do today; a build step confirms it early,
  per the registry slice's "verify the dev-cycle before building on it" discipline.)
- Demos: `table.ts`/`figure.ts` demo entries import `@zettel/island-table`/`@zettel/island-figure` and
  call `register*Island()` before `mount`.

## Gates
- **Behaviour identity given registration:** the whole `model`+`projection`+`view-dom`+`fuzz` unit
  suite + full e2e stay green. The ONLY permitted test edits are import-source relocations (island
  symbols now from the new packages / `test-islands`) and registration-call additions where a test
  mounted a table/figure and relied on mount's now-removed auto-registration. NO assertion MEANING
  changes.
- **Core view-dom is island-agnostic (stronger grep gate):** `table.ts`/`figure.ts` no longer live in
  `packages/view-dom/src`; `mount.ts` contains no `register*Island`; the core-table-free grep (now
  also over the absence of the island modules) passes. `island-gates.sh` updated + exit 0.
- **`createEditor` registers built-ins by default:** an editor-level test — `createEditor()` (no opts)
  with a doc containing a table → the table renders (registration happened automatically).
- **Unknown-island graceful fallback (pin a — the humane contract):** an editor-level test —
  `createEditor({ registerBuiltinIslands: false })` with a doc containing a table → the table renders
  as the `￼` placeholder, NO crash (a forgotten registration degrades visibly but gracefully). This is
  the contract's safety net, asserted with registration deliberately omitted.
- **Idempotent registration (pin b):** calling `registerTableIsland()` twice (e.g. editor default +
  an explicit user call) is a no-op, not an error — asserted (register, register again, the registry
  state + a projection/render are unchanged).
- **The frozen surface:** no `UNSTABLE` note remains on any registry export (grep); the
  `@zettel/view-dom/island-registry` subpath resolves + typechecks; ADR 004 status is Accepted with the
  frozen contract (facets + registration) documented.
- **`tsc -b` clean across all programs** (incl. the DOM-less upstream tsc programs pulling the island
  packages via `test-islands`).

## Success criteria / verdict
The `defineIsland` seam is frozen (a stable public API incl. the registration contract), `table` and
`figure` are standalone `@zettel/island-table` / `@zettel/island-figure` packages, and core view-dom is
island-agnostic — `mount()` names no island type; adding an island touches zero core. Batteries live in
`createEditor` (built-ins by default, opt-out for à-la-carte), so both stories stay true: `createEditor`
→ tables just work, and raw view-dom is the pure explicit contract. The unknown-island `￼` fallback and
idempotent registration make the contract humane. The verdict confirms the frozen surface, the
zero-core-edit-to-add-a-type proof (the island-figure skeleton as the template), and names the
deferrals (editor island serialization; rich media; nested binding; spans corrections).

## Deferrals
`@zettel/editor` island serialization → separate. Rich media, nested-island binding, structural ops on
figure, spans/merged-cells corrections (+ the corrections silent-drop observability) → later. No further
core changes.
