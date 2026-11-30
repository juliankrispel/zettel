# Islands Step 2b (island attributes as marks; figure width) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An island's changeable values are marks on its one position, declared in the schema and read onto its node as `attrs`; the figure's width is the first one, and the figure's model reducer is deleted.

**Architecture:** A fourth schema definition kind, `defineIsland(name, { attrs })`, whose attribute names get the fixed edge rule. Both readers fold the marks at an island's position, keep the declared names, and put them on `IslandNode.attrs` (winning mark, else the birth value of the same name in `props`). One model function, `setIslandAttr`, builds the mark from the island's id alone. The figure package exports its definition and no command; undo is core's mark inverse. `createEditor` with no schema uses one composed from the default definitions plus the figure's definition, and hands it to the mount.

**Tech Stack:** TypeScript monorepo (`packages/*`), vitest, jsdom.

**Spec:** `docs/superpowers/specs/2026-11-28-islands-as-data-design.md` — "The one new rule in core: attributes on a carrier are marks", "Figure and file card", and the list "Step 2 corrected against the code" (which wins). Inventory (sections 2, 3, 4, 8): `/Users/juliankrispel/projects/zettel/.superpowers/sdd/2026-11-30-islands-step-2a-cleanup-and-merges-out/step2-inventory.md` (line numbers predate step 2a; find sites by symbol).

## Global Constraints

- Work on branch `islands-step-2b`. Never commit on `main`. Never push.
- Never run any `pnpm` command.
- Shell: one plain command per call. No `cd` prefix, no `;`, `&&` or pipes, no `node -e`.
- No scripted edits over source (`sed`, `perl`, codemods). Every change is an Edit or Write call. `git rm <path>` may delete a whole tracked file.
- Stage by explicit path. Never `git add -A`, `git add .` or `git add -u`. Check `git diff --cached --stat` before each commit. Leave the untracked `.claude/` directory alone.
- Every commit message ends with the line `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Typecheck: `node scripts/typecheck-all.mjs` must print `typecheck-all: clean`. It covers `src` only; demos and e2e are not typechecked and Playwright is never run.
- Suite: `node scripts/with-fresh-tmpdir.mjs npx vitest run` (one file: the same command plus the path). Baseline at `7452eed`: 250 files, 1896 passed, 6 skipped, 0 failed.
- Each task ends with typecheck clean and 0 failed. The report derives the new totals from the previous ones by naming each added, deleted and rewritten test. A file that reports `(0 test)` is a failure.
- Not in this plan, do not touch: the table (its `props`, row and column operations, its model and projection facets), the file card, `op: "island"` and `IslandChange` as mechanisms, the two registries as mechanisms (`defineIslandModel`, `defineIslandProjection`, `getIsland*` stay and keep working for the table, file card and test island), the undo barrier, `ctx.slot`, `ctx.blocks` (does not exist yet), how views paint slots, the `doc` argument of `render`/`renderInert`/`reconcile`, `registerBuiltinIslands`. Two named exceptions: Task 2 retypes what a projection facet returns (a node without `attrs`), and Task 3 removes the FIGURE's model registration.
- An attribute is cleared by a `remove` mark, never by writing `null` (a `null` mark value reads as `true`).
- The schema stays plain data: `schema.data` must describe islands too, and everything `createSchema` returns stays deep-frozen.
- What a user sees and can do with a figure does not change: resize by drag and by arrow keys, undo and redo of a resize, caption editing, a nested figure's resize and undo.
- Delete what a change makes dead in the same task. No "removed" notes in code. Cite tests by name in reports, never by line.

## Interfaces (the whole public shape of this plan)

```ts
// @zettel/model  (schema.ts)
export interface IslandDef { readonly kind: "island"; readonly name: string; readonly attrs: Readonly<Record<string, AttrType>> }
export type Definition = BlockDef | MarkDef | InlineObjectDef | IslandDef;
export const defineIsland: (name: string, spec?: { attrs?: IslandDef["attrs"] }) => IslandDef;
// SchemaData gains:
//   readonly islands: Readonly<Record<string, { attrs: Readonly<Record<string, AttrType>> }>>;
// Schema gains:
//   islandAttrNamesOf(islandType: string): readonly string[];   // [] for an undeclared type
// Schema.isAttr(name) and Schema.markBias(name) treat an island attribute name like a block attribute name.

// @zettel/projection  (tree.ts)
// IslandNode gains:  readonly attrs: Readonly<Record<string, unknown>>;

// @zettel/model  (marks.ts)
// Builds the mark op for one attribute of one island, from the island's id alone: both anchors
// name the island itself ({ ref: islandId, bias: "before" } and { ref: islandId, bias: "after" }),
// which is exactly what the fixed edge rule produces for the range [off, off + 1). It takes no
// document and no schema, so it cannot land on a neighbour or spread. `value === undefined`
// builds the `remove`.
export const setIslandAttr: (
  islandId: PositionId, name: string, value: unknown, id: MarkOpId, path?: Path,
) => MarkChange;

// @zettel/island-figure
export const figureDefinition: IslandDef;   // defineIsland("figure", { attrs: { width: "number" } })
// no width command: callers write setIslandAttr(islandId, "width", width ?? undefined, id, path)

// @zettel/editor
export const editorDefinitions: Definitions; // [defaultDefinitions, figureDefinition]
export const editorSchema: Schema;           // createSchema({ name: "zettel-default", version: 1, textBlock: "paragraph", root: <the default schema's root>, use: editorDefinitions })
// createEditor with no `schema` option uses editorSchema, for its seed doc AND as the mount's schema.
```

Existing signatures this plan calls (read from the code, do not re-guess):
`addMark(doc, from, to, type, id: MarkOpId, value?, path?, schema = defaultSchema): MarkChange`,
`removeMark(doc, from, to, type, id: MarkOpId, path?, schema = defaultSchema): MarkChange`,
`MarkOp = { id: MarkOpId; type; action: "add" | "remove"; start: Anchor; end: Anchor; value?; target? }`,
`Anchor = { ref: PositionId | "doc-start" | "doc-end"; bias: "before" | "after" }`,
`MarkChange = { op: "mark"; markOp: MarkOp; path? }`.
`Schema.isAttr` has no caller outside tests today; widening it changes no behaviour.

## Review Focus

1. A bold or a link that spans text on both sides of an island covers the island's position too. It must not appear in `attrs`, and an attribute mark must not appear as a mark on the text beside the island.
2. Text typed directly before or after the island, after a width was set, does not carry the width mark (the fixed edge rule), on the writer AND when the inverse is built by undo.
3. Two peers set a width concurrently: both converge on the later clock, then the higher peer name; and one peer clearing while the other sets converges the same way.
4. The island is deleted and revived (undo of a delete): its attribute reads the same after as before.
5. A host schema that does NOT include the figure's definition: a width mark arriving from a peer is stored and survives a serialize round trip; the figure draws at automatic width; nothing throws.

---

### Task 1: `defineIsland` as a schema definition

**Files:**
- Modify: `packages/model/src/schema.ts`, `packages/model/src/index.ts` (only if `defineIsland`/`IslandDef` are not already covered by an `export *`)
- Test: `packages/model/src/schema.test.ts` (the file that tests `createSchema` today; find it)

**Interfaces:**
- Produces: `IslandDef`, `defineIsland`, `SchemaData.islands`, `Schema.islandAttrNamesOf`, and the widened `isAttr` / `markBias`, exactly as in "Interfaces".

- [ ] **Step 1: Write the failing tests**

In the schema test file, a `describe("island definitions")` with these tests (build schemas the way neighbouring tests do, with a paragraph text block):
- `defineIsland("figure", { attrs: { width: "number" } })` returns a frozen `{ kind: "island", name: "figure", attrs: { width: "number" } }`; mutating the object passed in afterwards does not change it; `defineIsland("card")` has `attrs` `{}`.
- `createSchema({ ..., use: [paragraph, figure] })` succeeds; `schema.islandAttrNamesOf("figure")` is `["width"]`; `schema.islandAttrNamesOf("nope")` is `[]`; `schema.data.islands` deep-equals `{ figure: { attrs: { width: "number" } } }` and is frozen; a schema with no island has `data.islands` deep-equal `{}`.
- `schema.isAttr("width")` is true and `schema.markBias("width")` deep-equals `{ startBias: "before", endBias: "after" }`; with no island defined, `markBias("width")` is the expanding rule `{ startBias: "after", endBias: "before" }`.
- Refusals, each `toThrow` with the quoted text: two islands of one name → `two definitions named "figure"`; an island attribute that is also a mark (`defineMark("width", { expands: false })`) → `attribute "width" of "figure" is also a mark`; an island attribute named `blockType` → `"blockType" is a reserved name`; a block attribute and an island attribute of the same name with different types → `attribute "width" is declared with different types by`; the same name with the SAME type on a block and an island is allowed.
- An island named like a block (`defineIsland("paragraph")` beside `defineBlock("paragraph")`) is allowed: they are different kinds, as an inline object may share a block's name today (check what the code does for inline objects and match it; if inline objects are refused, refuse islands the same way and assert that instead).
- `data.islands` uses a prototype-free record: `defineIsland("__proto__", { attrs: { a: "number" } })` in a schema gives `Object.hasOwn(schema.data.islands, "__proto__") === true`.

In a new `packages/model/src/island-attrs.test.ts` (store-level; a doc with paragraph text `ab` and an island of type `"figure"` between `a` and `b` with a `caption` slot; `withDef` = paragraph + bold (expanding) + `defineIsland("figure", { attrs: { width: "number" } })`; `withoutDef` = the same without the island definition; find the island's offset with the helpers neighbouring tests use):
- `setIslandAttr(islandId, "width", 200, id)` deep-equals `addMark(doc, off, off + 1, "width", id, 200, undefined, withDef)`; and `setIslandAttr(islandId, "width", undefined, id)` deep-equals `removeMark(doc, off, off + 1, "width", id, undefined, withDef)`; with a `path` both carry it.
- After applying `setIslandAttr(..., 200, ...)`: `attributesAt(doc', off)` has `width: 200`; `attributesAt(doc', off - 1)` and `attributesAt(doc', off + 1)` do not.
- After that, inserting text immediately before and immediately after the island (two splices): the new characters have no `width`.
- The same two facts for a mark built by `addMark(..., withoutDef)` are FALSE (the expanding rule spreads it to the typed text): assert that the typed characters DO carry `width`. This is the test that shows why the definition matters to `addMark`, and that `setIslandAttr` does not depend on it.
- A later `setIslandAttr(..., undefined, ...)`: `attributesAt` has no `width`.
- On a DELETED island: `setIslandAttr` builds the same op (it reads no document); applied, `attributesAt` at the neighbouring live offsets has no `width`; after the island is revived, `attributesAt` at its offset has `width: 200`.
- Delete then revive after a width was set: `width: 200` reads again.
- Two docs from one base apply `width: 100` and `width: 300` with stamps (clock 5, peer "a") and (clock 5, peer "b") in opposite orders: both read 300; with clock 6 on "a" and 5 on "b": both read 100. (Build stamps as `packages/island-figure/src/width-clock.test.ts` does.)
- `invert(tx, base, …, withDef)` (use `invert`'s real parameter order: read it) of the transaction that set the first width yields a transaction that, applied, leaves no `width`, and text then typed beside the island has no `width`.

- [ ] **Step 2: Run them; record the red output**

Expected: `defineIsland` and `setIslandAttr` are not exported; `createSchema` fails with `"use" holds something that is not a definition`.

- [ ] **Step 3: Implement**

`setIslandAttr` in `marks.ts`, as in "Interfaces" (about eight lines).

In `schema.ts`: the `IslandDef` type and `defineIsland` (copying and freezing like `defineBlock`); `isDefinition` accepts `"island"`; a fourth map `islands` and an explicit four-way choice of table (the current ternary would file an island under inline objects); `copyDefinition` handles islands; reserved-name checks for island attribute names; island attributes join `attrOwners` after the blocks, with the same two checks (also a mark; same name, different types), the owner named in the message being the island's name; `data.islands`; `islandAttrNamesOf`; freeze the stored island definitions. `attrNamesOf(blockType)` keeps reading blocks only.

- [ ] **Step 4: Run tests, typecheck, suite**

Every place that builds a `SchemaData` literal or compares `schema.data` by value (tests, serialization of the schema, the default schema snapshot if one exists) now sees an `islands: {}` key: fix each by adding the key, and list them in the report. Typecheck clean; 0 failed.

- [ ] **Step 5: Commit**

Subject: `defineIsland and setIslandAttr: an island's attributes are marks on its position`

---

### Task 2: Both readers put an island's attributes on its node

**Files:**
- Modify: `packages/projection/src/tree.ts` (`IslandNode`), `packages/projection/src/segment.ts`, `packages/projection/src/projector.ts`, every place that constructs an `IslandNode` literal (the table, figure, file and probe projection facets; tests; `view-dom` test fixtures)
- Test: `packages/projection/src/island-attrs.test.ts` (new)

**Interfaces:**
- Consumes: Task 1's `defineIsland`, `islandAttrNamesOf`, `markBias`.
- Produces: `IslandNode.attrs`. Rule: for each name in `schema.islandAttrNamesOf(islandType)`, the value is the winning mark over the island's position if one exists and is an `add`; else `props[name]` if `Object.hasOwn(props, name)` and it is not `undefined` or `null`; else the name is absent. Names not declared are never present. An island type the schema does not declare has `attrs` `{}`.

- [ ] **Step 1: Write the failing tests**

`packages/projection/src/island-attrs.test.ts` (same fixture as Task 1's `island-attrs.test.ts`; width marks written with `setIslandAttr`), each assertion made for BOTH readers (the full `project` and the incremental projector; use the helper the existing island projection tests use to drive both, e.g. in `island-slot-schema.test.ts`):
- An island with no width mark and `props: {}`: `node.attrs` deep-equals `{}`.
- After a width mark of 200: `node.attrs` deep-equals `{ width: 200 }`.
- Birth value: island `props: { width: 150 }`, no mark → `attrs` `{ width: 150 }`; with a mark of 200 → `{ width: 200 }`; mark then removed → `{ width: 150 }`.
- A bold mark over the whole paragraph (covering the island's position): `attrs` is still `{}`, and the text on both sides is bold.
- A mark named `colour` (undeclared) over the island's position: absent from `attrs`.
- The schema lacks the figure's definition: `attrs` is `{}` even with a width mark present; no throw.
- The incremental projector, given the doc before and after a width mark, returns a NEW node for the island (`before !== after`) and reuses the node of an unrelated paragraph (`===`), if the neighbouring incremental tests assert reuse that way.
- A nested island (a `"figure"` inside the `caption` slot of another island) with a path-addressed width mark has `attrs.width` on the nested node.

- [ ] **Step 2: Run them; record red**

- [ ] **Step 3: Implement**

`IslandNode` gains `attrs`. In `segment.ts` and `projector.ts`, at the island branch, fold the marks at the island's offset (both have the fold in scope: `marks.attrsAt(offset)` and `foldAttrsAt(overlapping, offset)`), filter to `schema.islandAttrNamesOf(r.islandType)`, apply the birth fallback, and set `attrs` on the node — for the fallback node AND for a node a registered projection facet returned (set it after the facet returns, so the four facets need no change beyond their literal's type: a facet returns the node without `attrs`, core adds it; type the facet's return as `Omit<IslandNode, "attrs">`). One shared helper for the filter and fallback, used by both readers. Every other `IslandNode` literal (tests, fixtures) gains `attrs: {}`.

If the incremental projector does not re-read an island's block when a mark covers only the island's position, that is the defect the last projection test catches: fix it in the projector's dirtiness, not by forcing a full read.

- [ ] **Step 4: Typecheck, suite**

- [ ] **Step 5: Commit**

Subject: `Readers put an island's declared attributes on its node`

---

### Task 3: Figure width is an attribute mark; the figure's reducer is deleted

**Files:**
- Modify: `packages/island-figure/src/index.ts`, `packages/editor/src/editor.ts` (`resizeImage`, the default schema, `editorDefinitions`), `packages/editor/src/index.ts`, `packages/view-dom/src/render.ts` (the reuse key), `packages/test-islands/src/index.ts` (re-exports; a test schema that includes the figure's definition)
- Test: `packages/island-figure/src/width.test.ts`, `packages/island-figure/src/width-clock.test.ts`, `packages/editor/src/editor.islands.test.ts`, `packages/view-dom/src/figure.test.ts`, `packages/view-dom/src/figure-reuse.test.ts`, others found by the searches in Step 5

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces: `figureDefinition`, `editorDefinitions`, `editorSchema`, exactly as in "Interfaces". There is no figure width command: a width is written with Task 1's `setIslandAttr(islandId, "width", width ?? undefined, id, path)`. `registerFigureIsland` keeps registering the projection facet only.

- [ ] **Step 1: Write the failing tests**

- `width.test.ts`, rewritten onto `setIslandAttr`, keeping each fact it pins today (read the file first and list its facts in the report): a width of 240 applied → the projected node has `attrs.width === 240`; cleared with a later stamp → no `width`; two peers' widths converge (keep the existing convergence cases); undo of a width (through `History`, with the schema) restores automatic sizing, and redo restores the width; `figureDefinition` deep-equals `defineIsland("figure", { attrs: { width: "number" } })`.
- The figure's own resize control, in jsdom, through `createEditor()` with NO schema option and a doc holding one top-level figure. Today only the nested case is driven (`editor.islands.test.ts`, a `keydown` `ArrowLeft` on `.figure-resize`). Add `the resize handle of a top-level figure changes the drawn width, keeps focus on the new handle, and undo restores automatic width`: dispatch the same key on `.figure-resize`; assert the image's inline width in the DOM changed to the stepped value (read the view for the step and the unit); assert `document.activeElement` is the `.figure-resize` of the figure now in the DOM; call the editor's undo; assert the image has no inline width. This test is what shows the composed schema reaches the mount: it must be red if `createEditor` hands the mount `defaultSchema`.
- `width-clock.test.ts`: "width: the later clock wins over the higher name, in both orders", rewritten onto marks.
- `view-dom/src/figure.test.ts`: a figure rendered from a doc with a width mark of 240 (schema including `figureDefinition`, `views: { figure: figureView }`) has `img.style.width === "240px"` (or whatever unit the view writes today: read it); with no mark the image has no inline width.
- `view-dom/src/figure-reuse.test.ts` or `reconcile.test.ts`: reconciling after ONLY a width mark changed rebuilds the figure's element (new element, new width); reconciling after an unrelated edit in the same block reuses it (the existing "never detaches the image" test must stay green unedited).
- `editor.islands.test.ts`: "resizing a nested image dispatches into its caption and undo restores it" asserts `attrs.width` (190 after, absent after undo) instead of `props.width`; and add `a host schema without the figure definition stores a peer's width mark and draws the figure at automatic width` (createEditor with `schema: defaultSchema`; `applyExternal` a transaction holding `setIslandAttr(islandId, "width", 240, id)`; no throw; the mark is in `getDoc().markOps` and survives the editor's serialize round trip; the rendered image has no inline width).

- [ ] **Step 2: Run them; record red**

- [ ] **Step 3: Implement the figure**

In `island-figure/src/index.ts`: export `figureDefinition`; the view reads `node.attrs.width` (keep the `isImageWidth` check on what it reads: a mark value from a peer is not trusted to be a sane number); delete the `setWidth` reducer, its inverse, the `widthId` stamp handling, the `WidthChange` type and the `defineIslandModel` call. The view's refocus of the new handle after the rebuild stays. `registerFigureIsland` registers the projection facet only. Do not strip `width`/`widthId` from old `props`; nothing reads `widthId`, and `props.width` is read only as the birth fallback Task 2 defined.

- [ ] **Step 4: Implement the editor and the reuse key**

- `editor.ts`: `editorDefinitions = [defaultDefinitions, figureDefinition]` and `editorSchema` built once at module level with the default schema's `name`, `version`, `textBlock` and `root` (read all four from `defaultSchema.data`; nothing outside tests compares schemas by name or version). In `createEditor`, `const { schema = defaultSchema } = opts ?? {}` becomes `= editorSchema`, and the mount ALWAYS receives that `schema`: the line `if (opts?.schema !== undefined) mountOpts.schema = opts.schema` becomes an unconditional `schema` in the mount options, otherwise the mount, its reader and its undo loop silently stay on `defaultSchema`. `resizeImage` dispatches `setIslandAttr(islandId, "width", width ?? undefined, alloc.alloc(1)[0]!, path)` with the same island id and path it uses today. Export `editorDefinitions` and `editorSchema` from `@zettel/editor`. Every other use of `defaultSchema` in `packages/editor/src` (non-test) is checked: where it stands for "the editor's schema when none was passed", it becomes `editorSchema`; list each in the report.
- `render.ts`: the reuse decision compares `canonicalJson(props)` AND `canonicalJson(attrs)` (one combined string), stored and compared as today.
- `test-islands`: export a schema for tests that need figure attributes (`testSchema`, built from `defaultDefinitions` and `figureDefinition`), only if two or more test files would otherwise build the same schema.

- [ ] **Step 5: Sweep**

Grep `setWidth`, `widthId`, `FigureChange`, `props.width`, `kind: "setWidth"` across `packages`, `scripts` and the demos. Remaining hits must be: the birth fallback, a test of the birth fallback, or unrelated. `packages/view-dom/src/figure.test.ts` "an op:island addressed to the figure is a deterministic no-op": with no figure model registered an `op: "island"` for a figure now skips as `unregistered-island-type`; rewrite the test to assert that skip and no throw. `packages/fuzz` generators that build `setWidth` changes build `setIslandAttr` marks instead, or drop the case if the generator is only about island ops (say which). `packages/view-dom/demo/figure.ts`: update by reading if it resizes.

- [ ] **Step 6: Typecheck, suite, commit**

Report `wc -l packages/island-figure/src/index.ts` before and after, and `git diff --numstat` for non-test source.

Subject: `Figure width is an attribute mark; the figure's reducer is deleted`

---

After Task 3: whole-branch review, then the branch report and the merge question to Julian. Do not merge or push without his answer.
