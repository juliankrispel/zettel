# figure — the second registered island type (validate the defineIsland seam)

- **Status:** Approved for planning (Julian), 2026-07-23. Editor/view slice on the island-registry
  seam. New branch `figure-island` off `main`.
- **Relates to:** the [island-registry verdict](../../island-registry-verdict.md) (the three-facet
  `defineIsland` seam + the table reference module this validates against a second type); ADR 004
  ("validate against a second type before freezing"); the compile-only
  `packages/view-dom/src/islands/figure.papertest.ts` (the paper design this makes runtime-real).

## Purpose

The `defineIsland` seam was cut and proven *not table-shaped* by a compile-only paper-check. This
slice makes that second type — `figure` — **runtime-real**: a registered island with two fixed
slots (`media`, `caption`), rendered as `<figure>`/`<figcaption>` with **only the caption editable**.
The payoff is the seam validating itself: a figure's caption becomes a nested editable binding
through the **exact same `mount` machinery** table uses, with **zero core changes** — proving the
nested-editing seam is island-type-agnostic (2 fixed slots + one editable + no grid, structurally
unlike table's N-cell grid). It also closes the two figure-adjacent debts the registry slice carried:
the `data-z-cell → data-z-slot` rename and wiring the projection `corrections` facet.

## Grounding (measured, not assumed)

- **The seam handles figure with no core edits.** `mount`'s `ensureCells` enumerates editable hosts
  per island run via `getIslandView(run.islandType)?.binding?.enumerateHosts(...)` — island-type-
  agnostic already. A figure's view facet returns its caption as the sole host, so caption editing
  routes through the same `createBinding` + path-prefixed-op machinery as a table cell.
- **The paper-check pins figure's shape** (`figure.papertest.ts`): 2 slots (`media`, `caption`),
  non-grid `project`, slot-generic `binding.enumerateHosts` returning only the caption. This slice
  makes those facets real (render + a runtime `applyChange`) and DELETES the paper-check (superseded).
- **The root records an island as one opaque position** (`segment.ts` counts an island as one live
  offset; render puts cell/slot interiors in throwaway OffsetMaps the root never merges) — figure
  reuses this exactly (media + caption interiors are throwaway maps).
- **`data-z-cell` is facet-owned** (island-registry slice): emitted by table's `render` + parsed by
  its `binding`, never named in core `mount`. Renaming the attribute is a reference-module change +
  one render-unit-test assertion; core is unaffected.
- **`repairs.ts` recurses per-slot** (`corrections(slotDoc)`) but does NOT yet call an island's own
  structural `corrections` facet — wiring it is behaviour-neutral today (table + figure both `[]`).

## Scope

**In (`@zettel/view-dom`):**
- `packages/view-dom/src/islands/figure.ts` — the figure reference module (mirrors `table.ts`'s
  shape): model facet (identity `applyChange`, `fieldTouches: {}`), projection facet (2-slot non-grid
  `project`, `liveSlots`, `corrections: () => []`), view facet (`render` → `<figure>` with read-only
  media + `ce=true <figcaption data-z-slot>`, `binding.enumerateHosts` → caption only), and an
  explicit `registerFigureIsland()`. Registered in `mount` setup + `@zettel/test-islands`'s
  `registerBuiltinIslandsForTest()`.
- `packages/view-dom/src/islands/table.ts` — rename the emitted/queried attribute `data-z-cell` →
  `data-z-slot` (figure uses it natively; the name is now generic, the value format stays per-facet).
- Delete `packages/view-dom/src/islands/figure.papertest.ts` (the real figure supersedes it).
- Unit tests: figure render (shape + ce flags + `data-z-slot` + caption editable / media read-only);
  a figure-caption-edit integration test (a beforeinput in the caption lifts a `splice` with
  `path: [{islandId, slotId:"caption"}]` onto the outer doc); the **model-facet no-op
  characterization** (an `op:"island"` addressed to a figure routes through `ops.ts` dispatch →
  identity `applyChange` → deterministic no-op, op stays in the record — review #2); the **media-is-
  view-policy** test (a programmatic path op into `media` applies + re-renders, media stays
  un-editable — review #3); the **cross-capture** unit (a figure nested in a table cell's slot doc →
  the table's `enumerateHosts` does NOT capture the nested `figcaption` — review #1); the **sibling-
  types** scenario (table + figure siblings, both interiors editable through one mount, no
  cross-capture).

**In (`@zettel/projection`):** wire the `corrections` facet — `repairs.ts` also collects
`getIslandProjection(r.islandType)?.corrections(r) ?? []` per island run (its own structural repairs),
alongside the existing per-slot recursion. Behaviour-neutral now.

**In (`@zettel/test-islands`):** re-export `registerFigureIsland` (or extend
`registerBuiltinIslandsForTest` to register both table + figure) + any figure constructor a test/demo
needs (e.g. a `figureIsland(id, media, caption)` builder).

**In (demo + e2e):** a separate `packages/view-dom/demo/figure.html` + `figure.ts` (+ a
`demo:build:figure` script + the Playwright webServer wiring) — a separate page so it can't perturb
the table/playground suites. `figure.e2e.ts`: caption editing works in real Chromium; media is
read-only; `escapes() === 0`.

**Out (deferred, each with a reason):**
- **Freeze the seam + extract `@zettel/island-table` / `@zettel/island-figure` to standalone
  packages + tidy the `export *` barrel** → the next (packaging) slice; freezing waits until figure
  validates the seam, extraction waits until freeze makes `defineIsland*` public.
- **Rich media** (real images / void objects in the media slot) → later; media is a read-only
  rendered slot Doc (placeholder content) this slice; the point is the seam, not media richness.
- **Structural ops on figure** (add/remove slots) → figure has a fixed 2-slot shape; none needed.
- **Merged-cells / spans corrections** → paper-only (ADR 004).

## Architecture

### A. `figure.ts` — the second reference module
Mirrors `table.ts` top-to-bottom (the legibility bar applies here too):
- a `figureIsland(id, media: Doc, caption: Doc)` constructor (`islandType: "figure"`, `slots:
  {media, caption}`, `props: {}`);
- **model facet:** `applyChange: (island) => island` (identity — no structural ops), `fieldTouches:
  {}`, with a comment: *a figure has a fixed 2-slot shape and no structural op vocabulary.*
- **projection facet:** `project(island, projectSlot)` → `{kind:"island", id, islandType, props,
  slots: {media: projectSlot(mediaDoc), caption: projectSlot(captionDoc)}}` (NO `grid`);
  `liveSlots` → both slots; `corrections: () => []`.
- **view facet:** `render(node, ctx)` → a `<figure data-z-island ce=false>` containing a media
  container (`<div class="fig-media" ce=false>`, its slot tree rendered read-only via `ctx.renderBlock`
  into a throwaway map) + `<figcaption ce=true data-z-slot="<islandZid>|caption">` (its slot tree
  rendered into a throwaway map). `binding.enumerateHosts(islandEl, islandId)` → reads each
  `[data-z-slot]` under `islandEl`, and **keeps only hosts whose value strict-parses to THIS facet's
  format AND whose leading `islandZid` equals `zid(islandId)`** (see §E — the cross-capture rule);
  returns `[{host: figcaption, slotPath: [{islandId, slotId: "caption"}]}]`. The media container is
  NOT a host, so it's never a binding — **read-only is VIEW policy** (see §D).
- `registerFigureIsland()` — the explicit wiring call.

### B. The `data-z-slot` rename (debt)
In `table.ts`: `renderTable` emits `data-z-slot` (was `data-z-cell`); `enumerateTableHosts` queries
`[data-z-slot]` (was `[data-z-cell]`) and parses its own `islandZid|rowZid|colZid` value. The
attribute NAME is now generic and shared with figure; the VALUE format stays per-facet (each facet
owns emit+parse). This is a deliberate rename: the `render.test.ts` table assertion updates
`data-z-cell` → `data-z-slot` (a feature change, not a masked regression); `mount` core names neither
attribute (host discovery is facet-owned), so `mount`/`isForeign`/`pathKey` are unchanged.
`enumerateTableHosts` MUST also apply the §E filter (skip any `[data-z-slot]` whose value doesn't lead
with THIS table's `islandZid` / doesn't strict-parse to the 3-part `islandZid|rowZid|colZid` format).

### E. Cross-capture rule — the shared attribute name is safe under recursion (review #1, the contract)
Islands are recursive: a figure nested inside a table cell's slot doc renders a `<figcaption
data-z-slot="<figureZid>|caption">` **inside** the table's `<table>` element, so table's scoped
`islandEl.querySelectorAll('[data-z-slot]')` would MATCH it — cross-capture. The rule every island's
`binding.enumerateHosts` MUST obey (and the next island author copies): **ignore any host whose
`data-z-slot` value does not strict-parse to this facet's own value format AND whose leading
`islandZid` ≠ `zid(islandId)`.** Since the value's leading segment is the emitting island's own zid,
a nested figure's `figcaption` (leading `figureZid`) is skipped by the table's enumerate (filtering to
`tableZid`), and vice-versa — no facet ever captures a foreign island's host, however deeply nested.
Asserted, not assumed. (Sibling islands are already isolated by element-scoping — each enumerate runs
within its own `islandEl` — but the filter is what makes the NESTED case safe, and it's the invariant
the seam guarantees.) **In scope:** the filter rule + a sibling-types scenario (table + figure side by
side, both editable through one mount, no cross-capture). **Deferred:** actually BINDING a nested
island's host (a figure inside a table cell becoming editable) — `mount`'s `ensureCells` walks
top-level island runs only (island-registry Task 3), so a nested figure's caption is not bound this
slice; the filter merely guarantees the top-level table never mis-captures it. A characterization test
records this nested shape (no cross-capture, nested caption unbound).

### C. Wire the projection `corrections` facet (debt)
In `repairs.ts`'s island recursion, per live island run also collect the island's OWN structural
repairs: `out.push(...prefixPath(getIslandProjection(r.islandType)?.corrections(r) ?? [], [{islandId:
r.id, slotId: …}]))` — the island's own repairs are addressed to positions INSIDE it, so they carry
the island's path prefix exactly as the existing per-slot recursion does. Table and figure both return
`[]`, so output is behaviour-identical today; the facet is now genuinely consulted (ready for a type
with structural corrections, e.g. spans). **The non-vacuity gate registers a STUB island type whose
`corrections` returns one repair, and asserts that repair surfaces AND carries the correct island path
prefix** (review #a — the prefixing is the load-bearing part, not just that it surfaces).

### D. Media is read-only by VIEW policy, not model law (review #3)
The model applies path ops into ANY slot — including `media`; nothing in the model rejects a media
edit. Media is read-only purely because figure's `binding.enumerateHosts` does not return it as a
host, so `mount` never binds an editable surface there. This is deliberate: it makes rich media (real
image editing, alt-text, etc.) a **pure view upgrade** later — add a media binding, no model change.
Pinned by a test: a programmatic path op `splice … path:[{islandId, slotId:"media"}]` applies to the
outer doc, the figure re-renders with the new media content, and the media container stays `ce=false`
(un-editable via the DOM). Protects against a future "fix" that makes the model reject media edits.

### F. Demo + e2e
`figure.html` mounts a doc containing one figure island (media slot = a read-only placeholder
paragraph; caption slot = an editable short text) plus an outer text line. `figure.ts` exposes
`window.__editor` (getDoc/escapes) + `__captionDoc()` (or reads via `docAtPath`). `figure.e2e.ts`:
click into the `<figcaption>`, type → assert (a) the caption slot doc gains the text (path-addressed
op reached `[{islandId, slotId:"caption"}]`); (b) the media container is `ce=false` and un-editable
(clicking + typing in it does nothing to the doc); (c) the live `<figure>`/`<figcaption>` shape;
(d) `escapes() === 0`.

## Gates
- **figure render (unit):** a `"figure"` island renders `<figure ce=false>` with a `ce=false` media
  container and a `ce=true <figcaption data-z-slot="…|caption">`; the caption's text is its slot doc's
  content; the media container renders its slot read-only. A non-registered island still `￼`.
- **figure caption edit → path-addressed op (integration, jsdom or real Chromium):** a beforeinput
  insertText in the caption host produces a `splice` with `path === [{islandId, slotId:"caption"}]`
  applied to the outer doc; `docAtPath(doc, that path)` gains the text; the media slot is untouched;
  the root's flat offset space still counts the figure as one position.
- **Model-facet no-op (review #2):** an `op:"island"` addressed to a figure (wrong-type/stale-client
  op) routes through `ops.ts` → `getIslandModel("figure").applyChange` → identity → the doc is a
  deterministic no-op (byte-identical), and applying it in either order converges. Proves the registry
  MODEL-facet dispatch works for the second type (so "zero core changes" is proven for all three
  facets, not two).
- **Media read-only is view policy, not model law (review #3):** a programmatic `splice` with
  `path:[{islandId, slotId:"media"}]` applies to the outer doc, the figure re-renders with the new
  media content, and the media container is still `ce=false` / un-editable through the DOM.
- **Cross-capture safety (review #1):** a figure nested inside a table cell's slot doc → the top-level
  table's `enumerateHosts` returns ONLY the table's own cells (leading `tableZid`), NOT the nested
  `<figcaption>` (leading `figureZid`); and figure's own `enumerateHosts`, run on that `<figure>`,
  returns only its caption. No facet captures a foreign island's host.
- **Sibling-types (review #1 — the "registry is real" scenario):** a document with a table AND a
  figure as siblings, mounted once → BOTH interiors are editable (a table cell and the figure caption
  each accept a path-addressed edit to their own slot), with no cross-capture and correct routing
  (`isForeign` keeps each binding to its own host).
- **table unaffected by the `data-z-slot` rename:** the full table unit suite + `table.e2e.ts` stay
  green (only the render-unit assertion and any `data-z-cell` e2e selector change to `data-z-slot` — a
  deliberate rename); `mount` core is unchanged.
- **corrections wiring is LIVE and path-correct (review #a):** register a STUB island type whose
  `corrections(island)` returns one repair; assert `corrections(doc)` SURFACES it AND the surfaced
  repair carries the correct island path prefix (`[{islandId, slotId…}]`) — proving both the wiring
  and the prefixing, not just that something appears. Table + figure suites stay green (`[]` each).
- **figure e2e (real Chromium):** caption editable (typing reaches the caption slot); **type → undo →
  the caption reverts** (the cross-boundary undo weld, review #b); media read-only; `escapes() === 0`.
- **The paper-check is deleted** and `island-gates.sh` still exits 0 (core stays table-free; figure
  lives in `islands/`, exempt like table).

## Success criteria / verdict
`figure` is a real, registered second island type — 2 fixed slots, editable caption, read-only media —
whose caption editing works through the unchanged `mount`/`createBinding` seam, proving the nested-
editing machinery is island-type-agnostic. "Zero core changes" is proven for ALL THREE facets: view
(binding) + projection (non-grid project) + model (identity `applyChange` reached by a real
`op:"island"` dispatch). The shared `data-z-slot` attribute is safe under recursion via the
strict-parse-by-facet-format-and-zid filter (the contract the next island author copies), demonstrated
by table+figure siblings editing through one mount with no cross-capture. Media read-only is named as
VIEW policy (the model applies media path ops), the projection `corrections` facet is genuinely wired
(path-prefix-correct), and the caption survives a cross-boundary undo. The verdict confirms the seam
handles a structurally-different second type with zero core edits, notes the legibility of `figure.ts`,
and names the next slice (freeze + extract to standalone packages) plus the remaining deferrals (rich
media; spans corrections).

## Deferrals
Freeze the seam + extract `@zettel/island-table`/`@zettel/island-figure` + tidy the `export *` barrel
→ next (packaging) slice. Rich media (images/void objects) → later. Structural ops on figure → not
needed (fixed shape). Spans/merged-cells corrections → paper-only (ADR 004).
