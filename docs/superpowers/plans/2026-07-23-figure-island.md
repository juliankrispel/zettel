# figure island — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `figure` a real, registered SECOND island type (2 slots, editable caption, read-only media) whose caption editing works through the unchanged `mount` seam — proving the nested-editing machinery is island-type-agnostic — and close the two carried debts (`data-z-cell → data-z-slot`; wire the projection `corrections` facet).

**Architecture:** `figure.ts` mirrors `table.ts` (model identity facet, non-grid 2-slot projection facet, `<figure>`/`<figcaption>` view facet with caption-only binding), registered via an explicit `registerFigureIsland()`. The shared `data-z-slot` attribute is made safe under recursion by a strict-parse-by-facet-format-and-zid filter in every `enumerateHosts`. Media read-only is view policy (the model applies media path ops). Zero `mount`/core changes.

**Tech Stack:** TypeScript (ESM, `.js` specifiers), pnpm workspaces, vitest (jsdom), Playwright, esbuild demo bundles.

## Global Constraints

- **Zero core changes.** `mount.ts`/`render.ts`/`selection.ts` core dispatch is UNCHANGED — figure works through the existing `getIslandView(type).binding.enumerateHosts` path. (The only non-facet edit in this whole slice is wiring `corrections` in `repairs.ts` — Task 3.)
- **The `data-z-slot` rename is a DELIBERATE feature change**, not behaviour-preservation: the table render-unit assertion + the `mount.table.test.ts` / `table.e2e.ts` cell-host SELECTORS change `data-z-cell` → `data-z-slot`. These are renames (the assertions still find the same host); no assertion's MEANING changes. Everything else stays byte-green.
- **The cross-capture filter is the seam contract** (the next island author copies it): every `enumerateHosts(islandEl, islandId)` keeps only hosts whose `data-z-slot` value strict-parses to THIS facet's format AND whose leading segment `=== zid(islandId)`.
- **Media read-only is VIEW policy.** The model applies path ops into any slot incl. `media`; figure simply doesn't offer a media binding. No model code rejects a media edit.
- **Import specifiers end in `.js`.** Tests: `pnpm -w exec vitest run <path>`; typecheck: `pnpm -w exec tsc -b`; gates: `bash scripts/island-gates.sh`; e2e: `pnpm test:e2e` (kill stale 5599 first: `lsof -ti:5599 | xargs kill 2>/dev/null; sleep 1`).

---

### Task 1: `data-z-cell → data-z-slot` rename + the cross-capture filter (table)

**Files:**
- Modify: `packages/view-dom/src/islands/table.ts` (`renderTable` emit, `enumerateTableHosts` query + filter)
- Modify (rename selectors only): `packages/view-dom/src/render.test.ts`, `packages/view-dom/src/mount.table.test.ts`, `packages/view-dom/e2e/table.e2e.ts`

**Interfaces:**
- Produces: table's `<td>` now carries `data-z-slot="<islandZid>|<rowZid>|<colZid>"`; `enumerateTableHosts` queries `[data-z-slot]` and returns only hosts whose value leads with THIS island's zid AND strict-parses to the 3-part table format.

- [ ] **Step 1: Add a filter unit test (RED)**

Append to `packages/view-dom/src/render.test.ts` (or a small new test) a jsdom test: build a table element, inject a FOREIGN `<span data-z-slot="OTHERZID|x">` inside a cell, call `enumerateTableHosts(tableEl, tableId)`, assert the returned hosts are exactly the table's own cells (the foreign span is skipped). Requires exporting `enumerateTableHosts` (or testing via the registered view facet's `binding.enumerateHosts`). Run: `pnpm -w exec vitest run packages/view-dom/src/render.test.ts` → FAIL (no filter yet; the foreign span is captured).

- [ ] **Step 2: Rename + filter in `table.ts`**

In `renderTable`: `td.setAttribute("data-z-slot", ...)` (was `data-z-cell`). In `enumerateTableHosts`: query `islandEl.querySelectorAll("[data-z-slot]")`; for each, parse the value, and **keep only if** `parts.length === 3 && parts[0] === ctx-or-zid(islandId)` (the leading zid equals this island's zid) — else `continue`. (The facet already has `islandId`; compute its zid as `${islandId.agent}:${islandId.counter}` to compare against `parts[0]`.) Update the module's comments (they name `data-z-cell`).

- [ ] **Step 3: Update the table tests' selectors (deliberate rename)**

In `render.test.ts`, `mount.table.test.ts`, `table.e2e.ts`: change every `data-z-cell` selector/assertion to `data-z-slot` (and the `cellDataZ`/`closest("[data-z-cell]")` helpers). These are rename-only edits — no assertion meaning changes.

- [ ] **Step 4: Green + rebuild + commit**

Run: `pnpm -w exec vitest run packages/view-dom/src` (green) + `pnpm -w exec tsc -b` + `pnpm demo:build:table && pnpm demo:build && pnpm demo:build:playground` (regenerate bundles) + e2e: `lsof -ti:5599 | xargs kill 2>/dev/null; sleep 1; pnpm test:e2e table` (green).
```bash
git add -A && git commit -m "refactor(islands): rename data-z-cell → generic data-z-slot + cross-capture filter (strict-parse by facet format + island zid) in table's enumerateHosts"
```

---

### Task 2: `figure.ts` — the second reference module + its facets + core unit gates

**Files:**
- Create: `packages/view-dom/src/islands/figure.ts`
- Delete: `packages/view-dom/src/islands/figure.papertest.ts`
- Modify: `packages/view-dom/src/index.ts` (export figure's `registerFigureIsland` + `figureIsland`), `packages/view-dom/src/mount.ts` setup (call `registerFigureIsland()` alongside `registerTableIsland()` — this is the ONLY mount edit, a registration call, not dispatch), `packages/test-islands/src/index.ts` (re-export `registerFigureIsland` via `registerBuiltinIslandsForTest` + `figureIsland`)
- Test: `packages/view-dom/src/figure.test.ts` (create)

**Interfaces:**
- Produces:
  - `figureIsland(id: PositionId, media: Doc, caption: Doc): IslandRun` (`islandType:"figure"`, `slots:{media, caption}`, `props:{}`).
  - `registerFigureIsland(): void` — registers all three facets (idempotent).
  - view facet `render` → `<figure data-z-island ce=false>` = a `<div class="fig-media" ce=false>` (media slot tree, read-only) + `<figcaption ce=true data-z-slot="<zid>|caption">` (caption slot tree). `binding.enumerateHosts` → `[{host: figcaption, slotPath:[{islandId, slotId:"caption"}]}]`, with the same §E filter (a `data-z-slot` whose leading zid ≠ this figure's zid, or that isn't the `<zid>|caption` shape, is skipped).

- [ ] **Step 1: Write `figure.test.ts` (RED)**

Create `packages/view-dom/src/figure.test.ts` (jsdom) with:
- **render:** a figure island renders `<figure>` (ce=false) with `.fig-media` (ce=false, showing the media slot text) + `<figcaption ce=true data-z-slot>` (showing the caption text). A non-registered island still `￼`.
- **caption edit → path op:** a beforeinput insertText in the `<figcaption>` (mount the doc; construct a Range in the caption text node) produces a `splice` with `path === [{islandId, slotId:"caption"}]` on the outer doc; `docAtPath(getDoc(), that path)` gains the text; the media slot is unchanged; the top-level offset space still counts the figure as one position. (Use `mount.table.test.ts`'s beforeinput technique.)
- **model-facet no-op (review #2):** apply an `op:"island"` addressed to the figure (`{op:"island", islandId, change:{kind:"noop-ish"}}` — any change; figure's `applyChange` is identity) via the model apply path; assert the doc is byte-identical (deterministic no-op) and the op-applied doc equals the original figure. Proves `getIslandModel("figure").applyChange` is reached and is identity.
- **media is view policy (review #3):** apply a programmatic `splice … path:[{islandId, slotId:"media"}]` to the outer doc; re-project/re-render; assert the media container shows the new content AND is still `contenteditable=false` (un-editable via DOM). The model accepted the media edit; only the view declines to bind it.

Run: `pnpm -w exec vitest run packages/view-dom/src/figure.test.ts` → FAIL (no figure.ts yet).

- [ ] **Step 2: Write `figure.ts`**

Mirror `table.ts`'s shape (legibility bar applies): the `figureIsland` constructor; the model facet (`applyChange: (island) => island`, `fieldTouches: {}`, commented "fixed 2-slot shape, no structural op vocabulary"); the projection facet (`project` → 2-slot non-grid `IslandNode`, `liveSlots` → both, `corrections: () => []`); the view facet (`render` builds `<figure>`/`.fig-media`/`<figcaption>` using `ctx.zid`/`ctx.renderBlock`/`ctx.newOffsetMap` exactly as `renderTable` does for cells; `binding.enumerateHosts` returns the caption with the §E filter); `registerFigureIsland()`. Read `table.ts` for the ctx-usage + throwaway-map pattern.

- [ ] **Step 3: Wire registration + exports**

`view-dom/src/index.ts`: export `registerFigureIsland`, `figureIsland`. `mount.ts` setup: add `registerFigureIsland();` next to `registerTableIsland();`. `test-islands/src/index.ts`: `registerBuiltinIslandsForTest` calls BOTH `registerTableIsland()` + `registerFigureIsland()`; re-export `figureIsland`.

- [ ] **Step 4: Delete the paper-check + green**

Delete `packages/view-dom/src/islands/figure.papertest.ts` (the runtime figure supersedes it). Run: `pnpm -w exec vitest run packages/view-dom/src` (green, incl. figure.test) + `pnpm -w exec tsc -b` + `bash scripts/island-gates.sh` (exit 0 — figure lives in `islands/`, exempt).

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(islands): figure — real second island type (2 slots, editable caption, read-only media); model-noop + media-is-view-policy pinned; paper-check deleted"
```

---

### Task 3: Wire the projection `corrections` facet (+ path-prefix stub gate)

**Files:**
- Modify: `packages/projection/src/repairs.ts`
- Test: `packages/projection/src/repairs.test.ts` (append the stub gate)

**Interfaces:**
- Produces: `repairs.ts`'s island recursion also collects `getIslandProjection(r.islandType)?.corrections(r) ?? []`, path-prefixed to the island, alongside the existing per-slot recursion.

- [ ] **Step 1: Stub-island path-prefix test (RED)**

Append to `repairs.test.ts`: register (in the test) a STUB island type `"stub"` whose projection facet's `corrections(island)` returns one `Repair` (a `tx` with an op — use a recognizable marker id); build a doc containing a `"stub"` island; assert `corrections(doc)` SURFACES that repair AND its `tx.ops[0].path` equals `[{islandId: <stub id>, slotId: …}]` (the island prefix). Run → FAIL (repairs.ts doesn't consult the facet's `corrections` yet).

Note: define the stub's `corrections` to return a repair whose op is authored INSIDE the island (so the prefix is the assertion). The stub only needs a projection facet (`project`/`liveSlots`/`corrections`); register it via `defineIslandProjection` in the test.

- [ ] **Step 2: Wire it in `repairs.ts`**

In the island-recursion (`islandRepairs`), after (or alongside) the per-slot `corrections(slotDoc)` recursion, add the island's OWN structural repairs: `for (const rep of getIslandProjection(r.islandType)?.corrections(r) ?? []) out.push({ ...rep, tx: prefixPath(rep.tx, [{ islandId: r.id, slotId: … }]) })`. Match the existing `prefixPath` + path shape the per-slot recursion uses. (`getIslandProjection` is already imported.)

- [ ] **Step 3: Green + commit**

Run: `pnpm -w exec vitest run packages/projection/src packages/view-dom/src` (green — table + figure `corrections` are `[]`, so real docs are behaviour-identical; the stub test proves the wiring is live + prefix-correct) + `tsc -b`.
```bash
git add -A && git commit -m "feat(projection): wire the island corrections facet in repairs.ts (path-prefixed); stub-island gate proves it's live, not dead"
```

---

### Task 4: Sibling-types + nested cross-capture scenarios (the "registry is real" gates)

**Files:**
- Test: `packages/view-dom/src/islands-integration.test.ts` (create, jsdom)

- [ ] **Step 1: Sibling-types test**

Mount a doc with a table AND a figure as sibling blocks (each in its own paragraph, per the render rules). Assert: BOTH interiors are editable through the ONE mount — a beforeinput in a table cell lifts an op with `path:[{table, cell-slot}]`; a beforeinput in the figure caption lifts an op with `path:[{figure, caption}]`; each reaches its OWN slot doc; no cross-capture (the table binding never touches the figure caption and vice-versa); `isForeign` keeps each binding to its own host.

- [ ] **Step 2: Nested cross-capture characterization**

Build a doc with a table whose one cell's slot doc CONTAINS a figure island (a figure nested in a cell). Render + mount. Assert: the top-level table's `enumerateHosts` returns ONLY its own cells (the nested `<figcaption>`, leading `figureZid`, is filtered out — no cross-capture / no corruption); and DOCUMENT that the nested figure's caption is NOT bound this slice (`ensureCells` walks top-level island runs only — the deferred nested-binding). This is a characterization (records the shape + the filter guarantee), not a feature.

- [ ] **Step 3: Green + commit**

Run: `pnpm -w exec vitest run packages/view-dom/src/islands-integration.test.ts` + full `pnpm -w exec vitest run packages/view-dom/src` (green).
```bash
git add -A && git commit -m "test(islands): sibling table+figure edit through one mount (no cross-capture) + nested-figure characterization (filter guarantees no mis-capture; nested binding deferred)"
```

---

### Task 5: figure demo page + real-Chromium e2e

**Files:**
- Create: `packages/view-dom/demo/figure.html`, `packages/view-dom/demo/figure.ts`, `packages/view-dom/e2e/figure.e2e.ts`
- Modify: root `package.json` (`demo:build:figure` mirroring `demo:build:table`), `playwright.config.ts` webServer command (build the figure bundle too)

**Interfaces:**
- Consumes: `mount` + a seeded doc with one figure (media slot = a read-only placeholder paragraph; caption slot = short editable text) + an outer text line. `figure.ts` exposes `window.__editor` (getDoc/escapes/undo).

- [ ] **Step 1: Demo page + build wiring**

`figure.html` mounts `#figure-editor`, minimal `<style>` for `figure`/`figcaption`/`.fig-media`. `figure.ts` seeds the doc via `figureIsland(...)` (from `@zettel/view-dom`), mounts, exposes `window.__editor`. Add `demo:build:figure` (esbuild `figure.ts` → `figure.bundle.js`); extend the Playwright webServer command with `&& pnpm demo:build:figure`. `figure.bundle.js` is gitignored (like the others). Build it.

- [ ] **Step 2: e2e**

`figure.e2e.ts` (loads `/figure.html`): click into the `<figcaption>`, type → assert the caption text updates AND `docAtPath(getDoc(), [{islandId, slotId:"caption"}])` gained it; **type → Cmd/Ctrl+Z → the caption reverts** (the cross-boundary undo weld, review #b); click into `.fig-media` and try to type → the media content is unchanged (read-only); the live `<figure>`/`<figcaption>` shape; `escapes() === 0`.

- [ ] **Step 3: Full e2e green + commit**

Run: `lsof -ti:5599 | xargs kill 2>/dev/null; sleep 1; pnpm test:e2e` (ALL green — figure is a separate page, so table/playground suites are untouched).
```bash
git add packages/view-dom/demo/figure.html packages/view-dom/demo/figure.ts packages/view-dom/e2e/figure.e2e.ts package.json playwright.config.ts
git commit -m "feat(demo): editable-figure demo page + real-Chromium e2e (caption editable + undo weld, media read-only, escapes 0)"
```

---

### Task 6: Verdict

**Files:**
- Create: `docs/figure-island-verdict.md`

- [ ] **Step 1: Real numbers**

`pnpm -w exec vitest run && pnpm -w exec tsc -b && bash scripts/island-gates.sh` then `lsof -ti:5599 | xargs kill 2>/dev/null; sleep 1; pnpm test:e2e`.

- [ ] **Step 2: Write `docs/figure-island-verdict.md`** (house style, real numbers): figure as a real second type with ZERO core changes (all three facets exercised — the model-noop dispatch, the non-grid projection, the caption binding); the `data-z-slot` generic-attribute rename + the cross-capture filter (the contract for the next island author) proven by the nested + sibling scenarios; media-read-only-is-view-policy; the wired-and-prefix-correct corrections facet; the caption undo weld. A short legibility note on `figure.ts`. Name the next slice (freeze + extract `@zettel/island-table`/`@zettel/island-figure` + barrel tidy) and the deferrals (rich media; nested-island binding; spans corrections).

- [ ] **Step 3: Commit**

```bash
git add docs/figure-island-verdict.md && git commit -m "docs(figure-island): verdict — figure validates the seam with zero core changes; data-z-slot generic + cross-capture-safe"
```

---

## Self-Review (completed during planning)

**Spec coverage:** figure facets + registration → Task 2; `data-z-slot` rename + cross-capture filter → Task 1 (contract) + Task 4 (nested/sibling proof); model-facet no-op → Task 2; media-view-policy → Task 2; corrections wiring + path-prefix → Task 3; sibling-types → Task 4; demo + e2e + undo weld → Task 5; paper-check deletion → Task 2; verdict → Task 6. ✓

**Placeholder scan:** figure.ts facet shapes, the filter rule, the corrections wiring, and every test's load-bearing assertion are specified concretely; the demo/e2e are specified by page + the named assertions. The `slotId: …` in the corrections prefix is left to match the existing `prefixPath` shape in `repairs.ts` (the implementer reads it) — not a placeholder, a "match the existing pattern" instruction.

**Type consistency:** `data-z-slot` (attribute), `figureIsland`/`registerFigureIsland` (exports), the §E filter (leading-zid + facet-format) spelled consistently across table (Task 1) and figure (Task 2); `enumerateHosts(islandEl, islandId)` signature matches `mount`'s existing call; `IslandRenderCtx` = `{zid, renderBlock, newOffsetMap}` (consumed by figure's render as by table's).

**Risk notes:** Task 1 (the rename) touches table tests + e2e — deliberate rename edits, but the reviewer must confirm no assertion MEANING changed (only the attribute string). Task 2 is the core; the model-noop + media-policy tests are the ones proving "zero core changes" for all three facets. No task changes `mount`/`render` core dispatch (only a registration call in mount setup).
