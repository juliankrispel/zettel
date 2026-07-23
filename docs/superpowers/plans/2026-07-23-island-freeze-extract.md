# Freeze + extract island packages — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Freeze the `defineIsland` seam (a stable public API incl. the registration contract), extract `table`/`figure` into standalone `@zettel/island-table`/`@zettel/island-figure` packages (peerDeps), make core `view-dom` island-agnostic (`mount()` de-auto-registers), and relocate the batteries to `createEditor` (built-ins by default + opt-out) — with the humane `￼` fallback and idempotent registration pinned.

**Architecture:** A `@zettel/view-dom/island-registry` subpath exposes the view seam without `mount`/`render`. The island packages declare model/projection/view-dom as `peerDependencies` (single-instance doctrine). `mount()` drops `register*Island()`; `createEditor` registers the built-ins by default (`registerBuiltinIslands` opt-out). ADR 004 → Accepted, flipped from unstable→frozen in the freeze commit.

**Tech Stack:** TypeScript (ESM, `main: src/index.ts`, `moduleResolution: bundler`), pnpm workspaces, vitest, Playwright, esbuild demo bundles.

## Global Constraints

- **Behaviour identity GIVEN registration.** The whole suite + full e2e stay green. Permitted test edits: **import-source relocations** (island symbols now from `@zettel/island-table`/`@zettel/island-figure` or `@zettel/test-islands`) and **registration-call additions** where a test mounted/rendered a table/figure and relied on `mount`'s now-removed auto-registration. NO assertion MEANING changes.
- **Single-instance doctrine (load-bearing).** `@zettel/island-table`, `@zettel/island-figure`, `@zettel/test-islands` declare `@zettel/model`/`@zettel/projection`/`@zettel/view-dom` as `peerDependencies` (+ a `devDependencies` `workspace:*` so the workspace resolves them for build/test). Regular `dependencies` would risk duplicate registry instances post-publish.
- **The frozen surface** = the three facet signatures + the registration contract (explicit call, idempotent, editor-registers-built-ins-by-default). `createEditor`'s OPTIONS are NOT frozen.
- **Core view-dom names no island type** after this slice: `islands/table.ts`/`figure.ts` are gone from `packages/view-dom/src`; `mount.ts` has no `register*Island`.
- **Import specifiers end in `.js`.** Tests: `pnpm -w exec vitest run <path>`; typecheck: `pnpm -w exec tsc -b`; gates: `bash scripts/island-gates.sh`; e2e: `pnpm test:e2e` (kill stale 5599 first).

---

### Task 1: Freeze — remove UNSTABLE, add the subpath export, flip ADR/README

**Files:**
- Modify: `packages/model/src/island-registry.ts` + `packages/model/src/index.ts`; `packages/projection/src/island-registry.ts` + `packages/projection/src/index.ts`; `packages/view-dom/src/islands/island-registry.ts` (remove the 5 `UNSTABLE` notes)
- Modify: `packages/view-dom/package.json` (add the `exports` map with the `island-registry` subpath)
- Modify: `docs/decisions/004-island-op-registry.md` (Proposed → Accepted + the frozen contract)

**Interfaces:**
- Produces: `@zettel/view-dom/island-registry` resolves to `packages/view-dom/src/islands/island-registry.ts` (exposing `defineIslandView`/`getIslandView`/`IslandViewFacet`/`IslandRenderCtx`), while `@zettel/view-dom` still resolves to `./src/index.ts`.

- [ ] **Step 1: Remove the 5 UNSTABLE notes**

Delete the `UNSTABLE: the defineIsland* seam is not frozen until the figure slice — do not consume externally.` comment from all 5 sites (`model/island-registry.ts`, `model/index.ts`'s export line, `projection/island-registry.ts`, `projection/index.ts`'s export line, `view-dom/src/islands/island-registry.ts`). Replace with a one-line "frozen — see ADR 004" pointer where a comment aids reading.

- [ ] **Step 2: Add the subpath export to `view-dom/package.json`**

```json
{
  "name": "@zettel/view-dom",
  "version": "0.0.0",
  "type": "module",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "exports": {
    ".": { "types": "./src/index.ts", "default": "./src/index.ts" },
    "./island-registry": { "types": "./src/islands/island-registry.ts", "default": "./src/islands/island-registry.ts" }
  },
  "dependencies": { "@zettel/model": "workspace:*", "@zettel/projection": "workspace:*" },
  "devDependencies": { "@zettel/test-islands": "workspace:*" }
}
```
(Keep `main`/`types` for resolvers that ignore `exports`; the `.` entry preserves existing `@zettel/view-dom` imports under `moduleResolution: bundler`.)

- [ ] **Step 3: Verify the subpath resolves**

Add a throwaway file or a one-line unit importing `{ defineIslandView } from "@zettel/view-dom/island-registry"` in a view-dom test; `pnpm -w exec tsc -b` + `pnpm -w exec vitest run packages/view-dom/src` must resolve it. Remove the throwaway (Task 2's island packages will be the real consumers).

- [ ] **Step 4: ADR 004 → Accepted + frozen contract**

Update `docs/decisions/004-island-op-registry.md`: Status Proposed → **Accepted**. Document the **frozen `defineIsland` contract**: (a) the three facet signatures (`IslandModelFacet`/`IslandProjectionFacet`/`IslandViewFacet` + `IslandRenderCtx`); (b) the **registration contract** — `register<Type>Island()` is an explicit call, idempotent (a `Map.set` per facet), never an import side effect, and `@zettel/editor` registers the built-ins by default; (c) fine print — the **single-instance requirement** (module-level registries; declare the core packages as `peerDependencies`; two copies → silent `￼`), the **seam asymmetry** (only the view seam ships via the `@zettel/view-dom/island-registry` subpath because its barrel is DOM-heavy — model/projection expose their seams from their DOM-less main barrels, so there is deliberately no `@zettel/model/island-registry`), and the **byte-cost decision** (the editor opt-out is behavioural, not bytes — build on `@zettel/view-dom` for à-la-carte); (d) what is NOT frozen — `createEditor`'s options. Flip any README "unstable — do not consume" language to the frozen contract in this same commit.

- [ ] **Step 5: Green + commit**

Run: `pnpm -w exec vitest run && pnpm -w exec tsc -b && bash scripts/island-gates.sh`. All green; no `UNSTABLE` remains (`rg -n UNSTABLE packages/*/src` empty).
```bash
git add -A && git commit -m "freeze(islands): remove UNSTABLE notes, add @zettel/view-dom/island-registry subpath, ADR 004 Accepted with the frozen defineIsland + registration contract"
```

---

### Task 2: Extract `@zettel/island-table` + `@zettel/island-figure`; de-auto-register mount; update consumers (THE CRUX)

**Files:**
- Create: `packages/island-table/{package.json,tsconfig.json,src/index.ts}`; `packages/island-figure/{package.json,tsconfig.json,src/index.ts}`
- Move: `packages/view-dom/src/islands/table.ts` → `packages/island-table/src/index.ts`; `packages/view-dom/src/islands/figure.ts` → `packages/island-figure/src/index.ts`
- Modify: `packages/view-dom/src/mount.ts` (drop `register*Island()` + the `islands/table|figure` imports); `packages/view-dom/src/index.ts` (stop re-exporting the island modules); `packages/test-islands/src/index.ts` (import from the new packages; peerDeps); `packages/test-islands/package.json` (peerDeps); root `tsconfig.json` (references); the view-dom unit tests that mount/render islands (add a registration call); the demos (`demo/table.ts`, `demo/figure.ts` — import the island package + register)

**Interfaces:**
- `@zettel/island-table` `package.json`: `{ "name": "@zettel/island-table", "version": "0.0.0", "type": "module", "main": "./src/index.ts", "types": "./src/index.ts", "peerDependencies": { "@zettel/model": "workspace:*", "@zettel/projection": "workspace:*", "@zettel/view-dom": "workspace:*" }, "devDependencies": { "@zettel/model": "workspace:*", "@zettel/projection": "workspace:*", "@zettel/view-dom": "workspace:*" } }`. `tsconfig.json`: `{ "extends": "../../tsconfig.base.json", "compilerOptions": { "outDir": "dist", "rootDir": "src", "types": ["node"], "lib": ["ES2022", "DOM"] }, "include": ["src"] }`. Same for `@zettel/island-figure`.
- The moved `src/index.ts` imports `defineIslandView`/`IslandRenderCtx` from `@zettel/view-dom/island-registry` (was the co-located `./island-registry.js`), `defineIslandModel` from `@zettel/model`, `defineIslandProjection` from `@zettel/projection`. Keeps its `/// <reference lib="dom" />`.

- [ ] **Step 1: Create the two packages + move the files**

Create the package skeletons; move `table.ts`→`island-table/src/index.ts` and `figure.ts`→`island-figure/src/index.ts` (git mv). Update each moved file's imports: `defineIslandView`/`IslandRenderCtx` now from `@zettel/view-dom/island-registry`; everything else unchanged. Add both to the root `tsconfig.json` `references` (`{ "path": "packages/island-table" }`, `{ "path": "packages/island-figure" }`). Run `pnpm install`.

- [ ] **Step 2: De-auto-register `mount.ts` + de-export view-dom's barrel**

`mount.ts`: delete `import { registerTableIsland } …` / `import { registerFigureIsland } …` and the two `register*Island();` calls (lines ~142/145). Keep the `getIslandView` import. `view-dom/src/index.ts`: remove the `export * from "./islands/table.js"` + `export { registerFigureIsland, figureIsland } from "./islands/figure.js"` lines (those modules no longer exist here). Confirm `view-dom` core imports NOTHING from the island packages.

- [ ] **Step 3: Update `@zettel/test-islands`**

`test-islands/package.json`: declare `@zettel/model`/`@zettel/projection`/`@zettel/view-dom` + `@zettel/island-table`/`@zettel/island-figure` as `peerDependencies` (+ `devDependencies` `workspace:*`). `test-islands/src/index.ts`: import `registerTableIsland`/`tableIsland`/… from `@zettel/island-table` and `registerFigureIsland`/`figureIsland` from `@zettel/island-figure` (was the relative `../../view-dom/src/islands/*` paths). Re-verify the DOM-less-upstream `tsc` constraint (model/projection/fuzz test programs pull these via `test-islands`): `pnpm -w exec tsc -b` must stay clean — the island packages carry `/// <reference lib="dom" />`, and importing them via their package entry (not the DOM-heavy view-dom barrel) keeps `mount`/`render` out. If a DOM-less program errors, STOP and report (the subpath/reference strategy needs adjusting, per the spec's early-verify discipline).

- [ ] **Step 4: Add registration where consumers relied on mount's auto-registration**

The view-dom unit tests that mount/render a table/figure (`mount.table.test.ts`, `render.test.ts`, `figure.test.ts`, `islands-integration.test.ts`) now import island symbols from `@zettel/island-table`/`@zettel/island-figure` (or `@zettel/test-islands`) and call `registerBuiltinIslandsForTest()` (or the specific `register*Island()`) in setup where they previously leaned on `mount`. The demos (`demo/table.ts`, `demo/figure.ts`) import their island package and call `register*Island()` before `mount`. (These are the permitted registration-call + import-source edits.)

- [ ] **Step 5: Update `island-gates.sh` + green everything**

`island-gates.sh`: the core-table-free grep now also asserts `packages/view-dom/src` has no `islands/table.ts`/`islands/figure.ts` and no `register*Island`; the reference-purity grep targets the new packages' `src/index.ts` (public-seam imports only). Run: full `pnpm -w exec vitest run` + `pnpm -w exec tsc -b` + `bash scripts/island-gates.sh` (exit 0) + rebuild demo bundles + full e2e (`lsof -ti:5599 | xargs kill 2>/dev/null; sleep 1; pnpm test:e2e`). ALL green (registration relocated, no assertion-meaning changes).

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "extract(islands): @zettel/island-table + @zettel/island-figure (peerDeps); view-dom mount de-auto-registers (core is island-agnostic); consumers register explicitly"
```

---

### Task 3: `createEditor` batteries (built-ins by default + opt-out) + the two pins

**Files:**
- Modify: `packages/editor/package.json` (add `@zettel/island-table` + `@zettel/island-figure` deps), `packages/editor/src/editor.ts` (register built-ins by default + `registerBuiltinIslands` opt-out)
- Test: `packages/editor/src/editor.islands.test.ts` (create — the batteries + the two pins)

**Interfaces:**
- `createEditor(opts?: { agent?: string; doc?: Doc; registerBuiltinIslands?: boolean }): Editor` — at construction, `if (opts?.registerBuiltinIslands !== false) { registerTableIsland(); registerFigureIsland(); }` (imported from the two packages), BEFORE the first project/mount. Idempotent.

- [ ] **Step 1: Write the editor-islands tests (RED)**

Create `packages/editor/src/editor.islands.test.ts` (jsdom):
- **built-ins by default:** `createEditor({ doc: <a doc containing a table island> })`, `editor.mount(el)`; assert a `<table>` renders (registration happened automatically). (Build the table doc via `@zettel/island-table`'s `tableIsland`.)
- **PIN A — graceful `￼` fallback:** `createEditor({ registerBuiltinIslands: false, doc: <table doc> })`, `mount(el)` — BUT this test must run in a state where table is NOT registered. Since registration is a global Map and other tests register it, this test must assert the fallback via a mechanism that isn't polluted by global registration (e.g. use a doc with a DELIBERATELY-UNKNOWN island type `"nope"` — with `registerBuiltinIslands:false` AND an unregistered type, it renders `￼`, no crash). The load-bearing claim: an unregistered island type renders `￼` and does not throw. (Document that global-registry pollution makes a "table specifically unregistered" assertion unreliable across a suite; the unknown-type doc proves the same humane-fallback contract cleanly.)
- **PIN B — idempotent registration:** call `registerTableIsland()` twice; assert no throw and that a table still projects/renders identically (the second call is a no-op). (This can live in editor or view-dom; put it here with the contract.)

Run: `pnpm -w exec vitest run packages/editor/src/editor.islands.test.ts` → FAIL (createEditor doesn't register yet).

- [ ] **Step 2: Implement the batteries**

`editor/package.json`: add `"@zettel/island-table": "workspace:*"`, `"@zettel/island-figure": "workspace:*"` to `dependencies` (editor is the batteries layer — regular deps, it intentionally bundles the built-ins). `editor.ts`: import `registerTableIsland` / `registerFigureIsland`; in `createEditor`, add `registerBuiltinIslands?: boolean` to the opts type and register (unless `=== false`) at construction. Run `pnpm install`.

- [ ] **Step 3: Green + full editor suite + commit**

Run: `pnpm -w exec vitest run packages/editor/src` (green) + `pnpm -w exec tsc -b`.
```bash
git add -A && git commit -m "feat(editor): createEditor registers the built-in islands by default (registerBuiltinIslands opt-out); graceful ￼ fallback + idempotent registration pinned"
```

---

### Task 4: Verdict

**Files:**
- Create: `docs/island-freeze-extract-verdict.md`

- [ ] **Step 1: Real numbers**

`pnpm -w exec vitest run && pnpm -w exec tsc -b && bash scripts/island-gates.sh` then `lsof -ti:5599 | xargs kill 2>/dev/null; sleep 1; pnpm test:e2e`.

- [ ] **Step 2: Write `docs/island-freeze-extract-verdict.md`** (house style, real numbers): the frozen seam (facets + registration contract, ADR 004 Accepted); `@zettel/island-table`/`@zettel/island-figure` as standalone packages (the island-figure skeleton as the userland template — cite its line count); core view-dom island-agnostic (`mount` names no island type; the stronger grep gate); batteries in `createEditor` (built-ins by default + opt-out) keeping both stories true; the two pins (graceful `￼` fallback, idempotent registration); the `peerDependencies` + single-instance doctrine closing the duplicate-registry trap before publish; the byte-cost decision. **Honest-verdict note:** the `@zettel/view-dom/island-registry` subpath is new public surface born frozen (one slice of history; low-risk re-export with two immediate consumers). Name the deferrals (editor island serialization; rich media; nested binding; spans corrections).

- [ ] **Step 3: Commit**

```bash
git add docs/island-freeze-extract-verdict.md && git commit -m "docs(island-freeze-extract): verdict — seam frozen, table/figure standalone packages, core island-agnostic, batteries in createEditor"
```

---

## Self-Review (completed during planning)

**Spec coverage:** freeze (UNSTABLE removal + subpath + ADR/README flip) → Task 1; extract two packages + de-auto-register + consumers + peerDeps → Task 2; editor batteries + opt-out + the two pins (graceful fallback, idempotent) → Task 3; single-instance doctrine (peerDeps) → Tasks 2/3 package.json + ADR; byte-cost + seam-asymmetry + freeze-scope → ADR (Task 1); born-frozen note → Task 4 verdict. ✓

**Placeholder scan:** package.json shapes, the `exports` map, the `createEditor` registration snippet, and each pin test's load-bearing claim are concrete; the file MOVES + import-source relocations in Task 2 are specified by move-list + consumer-list + the green gate (a large mechanical move can't be prescribed as verbatim final code, but the moved modules are verbatim + the consumer edits are named). The PIN A fallback test's global-registry-pollution caveat is called out (use an unknown island type, not "table specifically unregistered").

**Type consistency:** `defineIslandView`/`IslandRenderCtx` from `@zettel/view-dom/island-registry` (Tasks 1/2); `register*Island`/`tableIsland`/`figureIsland` from the two packages (Tasks 2/3); `registerBuiltinIslands?: boolean` opt-out spelled consistently. peerDependencies vs the editor's regular deps distinction is explicit (island packages peer; editor bundles).

**Risk notes:** Task 2 is the crux (a coordinated atomic move — extraction forces de-auto-registration in the same commit; must stay green). Step 3's DOM-less-upstream `tsc` re-verify is the named early-check. Task 3 PIN A's global-registry pollution is handled by using an unregistered island type.
