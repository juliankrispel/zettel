# Schema Phase 1a: Blocks and Marks From a Schema — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The reading of a document (nesting, block attributes, mark edge rules) comes from a schema object instead of tables hard-coded in `projection` and `model`, with a default schema that reproduces today's tables.

**Architecture:** A new `schema.ts` in `@zettel/model` holds the data definitions and `createSchema`. `default-schema.ts` beside it reproduces `CONTAINMENT`, `DEFAULT_CONTAINER` and `markConfig`. Projection and the mark writers take a `Schema`; the old tables are deleted. Non-test code passes the schema explicitly, tests rely on the default until the kit phase.

**Tech Stack:** TypeScript, vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-26-schema-design.md`

## Scope against the spec

The spec's phase 1 is split in two. This plan is **1a: blocks and marks**. **1b: islands from the schema** (island model and projection facets on the schema, `apply` taking the schema, the two registries removed, slot root rules) gets its own plan after 1a merges. Reason: the registries are reached from 50 test files and from inside `apply`; mixing that with the nesting change would make a failing test impossible to attribute.

Two deliberate differences from the spec's wording, both temporary and both ending in phase 4 when the default schema leaves core:

1. **The schema parameter is optional and defaults to `defaultSchema`.** `apply`, `project` and `addMark` have about 1,450 call sites in tests. Phase 4 has to touch those anyway, when tests start importing the kit. Until then: every **non-test** call site passes a schema explicitly, and Task 7's gate keeps it so.
2. **Writing an undeclared mark still falls back to the expanding rule.** Tests write marks with arbitrary names. Strict refusal arrives with the structural operations in phase 3.

## Global Constraints

- Run the typecheck with `node scripts/typecheck-all.mjs` (expect `typecheck-all: clean`) and the suite with `node scripts/with-fresh-tmpdir.mjs npx vitest run`. Baseline on `main` at `04df2e2`: `Tests 1853 passed | 6 skipped`.
- Never run any `pnpm` command.
- Edit with the editor tool only. No `sed`, `perl`, codemods or scripted rewrites of source.
- Stage paths explicitly (`git add <path> …`). Never `git add -A` or `git add .`. Never push.
- Every commit message ends with the trailer line `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- `@zettel/model` imports nothing from other `@zettel/*` packages and uses no DOM or Node API.
- `packages/editor-core` source, comments included, must not contain the word `document` (a gate scans for it); write `doc`.
- A test's assertion changes only where this plan names the behaviour change (Tasks 4, 5, 6). Each changed assertion is listed in the task report with its before and after.
- Product names and decision-record numbers stay out of new comments.
- Reserved mark names, never usable by a definition: `blockType`, `parent`, `island-retire`, `class`.

## Review Focus

1. **Type names that are also `Object.prototype` keys.** A block of type `constructor`, `toString` or `__proto__` must be an unknown block, not a lookup into a prototype. Pinned in Task 1 and Task 3.
2. **One document, two schemas, one process.** Projecting the same `Doc` under schema A then schema B returns B's tree, not a cached A tree, for `project`, a `projector` and `diffReading`. Pinned in Task 3.
3. **Unknown and known blocks interleaved, with damage.** An unknown block inside a known one inside an unknown one keeps its place; an orphaned parent or a parent cycle through unknown blocks is still corrected. Pinned in Task 4.
4. **An inline mark that spans a block marker.** A bold range covering two blocks covers the second block's marker; `bold` must not appear in that block's `attrs`. A stored attribute value outside the declared set is passed through. Pinned in Task 5.
5. **The same definition supplied twice.** `use: [kit, [kit]]` lists every definition twice by identity; that is not a clash. Two different definition objects with one name is. Pinned in Task 1.

## Verified against the code (2026-11-26)

These were checked by reading the source after the plan was drafted. Where a task's text differs, this section wins.

- **Branch:** work on `schema-phase-1a`, cut from `schema-design`. Merging to `main` is Julian's call.
- **Fixtures** (`@zettel/model`): `doc(...runs)`, `marker(id, markerType, attrs?, parent?)`, `text(startId, s, attrs?)`, `inlineObject(id, objectType, props?)`, `pid(agent, counter)`. A marker's `attrs` and `parent` can be given directly, so a test builds nesting and attributes without writing marks: `marker(pid("a", 2), "paragraph", {}, pid("a", 0))` is a paragraph inside the block whose marker id is `a:0`.
- **Signatures today:** `project(doc, decorations?, opts?: ProjectOpts)`; `projector()` returns `{ project(doc, decorations?) … }`; `diffReading(doc, changes, decorations?)`; `shadowTypeFor(childType, declaredParentType)`; `canContain(parentType, childType)`; `addMark(doc, from, to, type, id, value?, path?)`; `removeMark(doc, from, to, type, id, path?)`; `turnInto(doc, markerId, blockType, id, path?)`; `indent(doc, markerId, parent, id, path?)`; `syncOrderedListStart(el, b, doc?)` in `view-dom/src/render.ts`; `langOf(doc, b)` in `markdown/src/from-doc.ts`; `insertionSiteAt(doc, sel)`; `repairBlockless` is a closure inside `createTxnLoop`.
- **The old nesting lookup throws on prototype keys.** `canContain` is `(CONTAINMENT[parent] ?? []).includes(child)` on a plain object, so a parent of type `constructor` throws `TypeError`, and `DEFAULT_CONTAINER["constructor"]` is a function. Task 2's equivalence test must therefore compare only ordinary names (drop `"constructor"` from its `types` list; keep `"no-such-type"`). Task 3 is "no behaviour change" **except** that such a type no longer throws; Task 3's prototype-key test pins the new behaviour.
- **`markConfig` keys today:** `link`, `code`, `blockType`, `parent`, `checked`, `start`, `in-reply-to`, `suggest-insert`, `suggest-delete`, all non-expanding. Everything else, `lang`, `island-retire` and `class` included, gets the expanding default. Task 1's `markBias` rule matches this.
- **Mention:** rendered by `view-dom/src/render.ts` as an inline object of type `mention` with prop `seat`. The default schema declares `props: { seat: "string" }`.
- **Whether a block holds text:** nothing in today's tables says. The default schema sets `text: false` for `list` and `ordered-list` and `true` for the rest (a quote and a details block hold their own first line today). No reading rule in this plan depends on `text`; only `textBlock` validation does.
- **Where block attributes come from (Task 5):** the marker's already-resolved attributes. `segment.ts` (near `const checked = attrs["checked"]`) and `projector.ts` (same line shape) each have the marker's `attrs` record in hand when they build a block. Read the declared names out of that record. Do **not** add a per-block `attributesAt` call; that is the quadratic reading this codebase already removed once. `checked` is then carried through about fifteen sites in `projector.ts` and six in `segment.ts` (grep `checked` in both): every one carries `attrs` instead.
- **Tests that reference the old tables** (15 files): `markdown/src/from-doc.test.ts`, `view-dom/src/{mount.outdent-children,mount.forwarddelete,mount.backspace,selection,reconcile}.test.ts`, `model/src/{mark-invert,marks}.test.ts`, `fuzz/src/undo-regressions.test.ts`, `projection/src/{corrections,repairs,shadow-containment,root-vocabulary,projection-incremental,project}.test.ts`. Most only mention the names in comments or titles; the typecheck says which import them.
- **Production call sites that need a schema:** `project(` in `markdown/src/from-doc.ts`, `projection/src/adjacent-lists.ts` (two), `projection/src/diff-reading.ts` (two), `projection/src/segment.ts` (slot documents), `view-dom/src/mount.ts` (one, plus `projector()`); `createTxnLoop(` in `mount.ts`. Each enclosing function gains a schema parameter or option. `diffReading(` and `createStore(` have no production caller.
- **Hard-coded `"paragraph"` that Task 7 replaces with `schema.textBlock`:** `editor-core/src/txn-loop.ts` (`repairBlockless`), `view-dom/src/mount.ts` (the blockless repair near line 4421), `projection/src/segment.ts` (two implicit-block lines), `projection/src/projector.ts` (three implicit-block lines), `view-dom/src/input.ts` (the two plain-split `marker(id, "paragraph")` lines), `editor/src/editor.ts` (`emptyDocFor`). **Left for later phases, on purpose:** every other `"paragraph"` in `mount.ts` (Enter and Backspace rules, phase 3), `input.ts` paste and `clipboard-html.ts` (the kit's paste handler, phase 4), `block-insertion.ts`, `keybindings.ts`, demos.

---

### Task 1: Schema definitions and `createSchema`

**Files:**
- Create: `packages/model/src/schema.ts`
- Create: `packages/model/src/schema.test.ts`
- Modify: `packages/model/src/index.ts` (add `export * from "./schema.js";`)

**Interfaces:**
- Consumes: `MarkTypeConfig`, `Bias` from `packages/model/src/marks.ts` (import the types only; `marks.ts` must not import `schema.ts` until Task 6).
- Produces:

```ts
export type AttrType = "string" | "number" | "boolean" | readonly (string | number | boolean)[];

export interface BlockDef {
  readonly kind: "block"; readonly name: string;
  readonly group?: string;
  readonly text: boolean;                      // default true
  readonly contains: readonly string[];        // group names or block names; default []
  readonly attrs: Readonly<Record<string, AttrType>>;   // default {}
  readonly defaultContainer?: string;          // a block name
}
export interface MarkDef { readonly kind: "mark"; readonly name: string; readonly expands: boolean; readonly value?: "string" | "number" | "boolean" }
export interface InlineObjectDef { readonly kind: "inline-object"; readonly name: string; readonly props: Readonly<Record<string, AttrType>> }
export type Definition = BlockDef | MarkDef | InlineObjectDef;
export type Definitions = Definition | readonly Definitions[];

export const defineBlock: (name: string, spec?: Partial<Omit<BlockDef, "kind" | "name">>) => BlockDef;
export const defineMark: (name: string, spec: { expands: boolean; value?: MarkDef["value"] }) => MarkDef;
export const defineInlineObject: (name: string, spec?: { props?: InlineObjectDef["props"] }) => InlineObjectDef;

export const RESERVED_MARKS: ReadonlySet<string>;   // blockType, parent, island-retire, class
export const ROOT = "root";

export interface SchemaData {                  // JSON-serializable
  readonly name: string; readonly version: number; readonly textBlock: string;
  readonly root: readonly string[];            // resolved to block names
  readonly blocks: Readonly<Record<string, Omit<BlockDef, "kind" | "name">>>;   // contains resolved to block names
  readonly marks: Readonly<Record<string, { expands: boolean; value?: string }>>;
  readonly inlineObjects: Readonly<Record<string, { props: Readonly<Record<string, AttrType>> }>>;
}
export interface Schema {
  readonly name: string; readonly version: number; readonly textBlock: string;
  readonly data: SchemaData;
  knowsBlock(type: string): boolean;
  block(type: string): BlockDef | undefined;
  mark(name: string): MarkDef | undefined;
  canContain(parentType: string, childType: string): boolean;   // parentType may be ROOT
  defaultContainerOf(childType: string): string | undefined;
  attrNamesOf(blockType: string): readonly string[];            // [] for an unknown type
  isAttr(name: string): boolean;                                // declared by any block
  markBias(name: string): MarkTypeConfig;
}
export const createSchema: (spec: {
  name: string; version: number; textBlock: string;
  root?: readonly string[];                     // groups or names; default: every block
  use: Definitions;
}) => Schema;
```

- `markBias(name)`: `blockType`, `parent` and every declared attribute name → `{ startBias: "before", endBias: "after" }`. A declared mark → the same when `expands` is false, `{ startBias: "after", endBias: "before" }` when true. Anything else → the expanding value.
- `canContain` and every lookup use a `Map` or a null-prototype object. Either side unknown → `false`.
- `createSchema` throws `Error` with these messages (tests match on the quoted part):
  - `schema: two definitions named "<name>"` — two different objects of the same kind and name. The same object appearing twice is deduplicated silently.
  - `schema: "<name>" is a reserved name` — a mark, attribute or block named in `RESERVED_MARKS`; also a block or group named `root`.
  - `schema: "<block>" contains "<x>", which no block or group provides`
  - `schema: root allows "<x>", which no block or group provides`
  - `schema: textBlock "<x>" is not a block that holds text`
  - `schema: attribute "<attr>" of "<block>" is also a mark`
  - `schema: attribute "<attr>" is declared with different types by "<a>" and "<b>"`
  - `schema: "<block>" has default container "<x>", which cannot contain it`
- A name used as both a group and a block name: `contains: ["list"]` resolves to the block `list` plus every block whose group is `list`.
- The returned `Schema` and its `data` are deeply frozen.

- [ ] **Step 1: Write the failing tests** in `schema.test.ts`. One test per bullet above, plus:

```ts
test("lists nest to any depth and flatten in order", () => {
  const p = defineBlock("paragraph", { group: "text-block" });
  const s = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [[p], [[defineMark("bold", { expands: true })]]] });
  expect(s.knowsBlock("paragraph")).toBe(true);
  expect(s.mark("bold")?.expands).toBe(true);
});

test("the same definition object supplied twice is not a clash", () => {
  const p = defineBlock("paragraph");
  expect(() => createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [p, [p]] })).not.toThrow();
});

test("prototype keys are unknown blocks, not lookups", () => {
  const s = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: defineBlock("paragraph") });
  for (const k of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    expect(s.knowsBlock(k)).toBe(false);
    expect(s.canContain(k, "paragraph")).toBe(false);
    expect(s.canContain(ROOT, k)).toBe(false);
    expect(s.attrNamesOf(k)).toEqual([]);
    expect(s.mark(k)).toBeUndefined();
  }
});

test("groups resolve in contains and in root", () => {
  const s = createSchema({ name: "t", version: 1, textBlock: "paragraph", root: ["text-block"], use: [
    defineBlock("paragraph", { group: "text-block" }),
    defineBlock("heading", { group: "text-block" }),
    defineBlock("box", { text: false, contains: ["text-block"] }),
  ] });
  expect(s.canContain("box", "heading")).toBe(true);
  expect(s.canContain("box", "box")).toBe(false);
  expect(s.canContain(ROOT, "paragraph")).toBe(true);
  expect(s.canContain(ROOT, "box")).toBe(false);
  expect(s.data.blocks["box"]!.contains).toEqual(["paragraph", "heading"]);
});

test("markBias: structural marks and attributes never expand", () => {
  const s = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [
    defineBlock("paragraph", { attrs: { tone: ["a", "b"] } }), defineMark("bold", { expands: true }), defineMark("link", { expands: false, value: "string" }),
  ] });
  const fixed = { startBias: "before", endBias: "after" }, grows = { startBias: "after", endBias: "before" };
  for (const n of ["blockType", "parent", "tone", "link"]) expect(s.markBias(n)).toEqual(fixed);
  for (const n of ["bold", "never-declared"]) expect(s.markBias(n)).toEqual(grows);
});

test("data is JSON-serializable and frozen", () => {
  const s = createSchema({ name: "t", version: 2, textBlock: "paragraph", use: defineBlock("paragraph") });
  expect(JSON.parse(JSON.stringify(s.data))).toEqual(s.data);
  expect(Object.isFrozen(s.data) && Object.isFrozen(s.data.blocks)).toBe(true);
});
```

- [ ] **Step 2: Run** `npx vitest run packages/model/src/schema.test.ts`. Expected: fails, module not found.
- [ ] **Step 3: Implement `schema.ts`** to the interface above.
- [ ] **Step 4: Run** the same command. Expected: all pass. Then `node scripts/typecheck-all.mjs`.
- [ ] **Step 5: Commit** `model: schema definitions and createSchema`.

---

### Task 2: The default schema, pinned against today's tables

**Files:**
- Create: `packages/model/src/default-schema.ts`
- Create: `packages/model/src/default-schema.test.ts`
- Create: `packages/projection/src/default-schema-equivalence.test.ts`
- Modify: `packages/model/src/index.ts` (add `export * from "./default-schema.js";`)

**Interfaces:**
- Consumes: Task 1's `defineBlock`, `defineMark`, `defineInlineObject`, `createSchema`, `Definition`.
- Produces: `export const defaultDefinitions: readonly Definition[]` and `export const defaultSchema: Schema` (`name: "zettel-default"`, `version: 1`, `textBlock: "paragraph"`).

Content, copied from `packages/projection/src/corrections.ts` (`CONTAINMENT`, `DEFAULT_CONTAINER`) and `packages/model/src/marks.ts` (`markConfig`). `contains` uses block names, not groups, because today's rows are not uniform:

| Block | `text` | `contains` | `attrs` | `defaultContainer` |
|---|---|---|---|---|
| `paragraph`, `heading`, `heading-2`, `heading-3` | true | — | — | — |
| `code` | true | — | `lang: "string"` | — |
| `list` | false | `list-item` | — | — |
| `ordered-list` | false | `list-item` | `start: "number"` | — |
| `list-item` | true | `paragraph`, `heading`, `heading-2`, `heading-3`, `list`, `ordered-list`, `code` | `checked: "boolean"` | `list` |
| `blockquote` | true | `paragraph`, `heading`, `heading-2`, `heading-3`, `list`, `ordered-list` | — | — |
| `details` | true | `paragraph`, `heading`, `heading-2`, `heading-3`, `list`, `ordered-list`, `blockquote`, `code`, `details` | — | — |

`root`: `paragraph`, `heading`, `heading-2`, `heading-3`, `list`, `ordered-list`, `blockquote`, `code`, `details`.

Marks: `bold`, `italic`, `underline`, `strikethrough` with `expands: true`; `link` (`value: "string"`), `code`, `in-reply-to`, `suggest-insert`, `suggest-delete` with `expands: false`. Inline objects: `mention` with `props: { seat: "string" }`.

`code` is both a block and a mark today. They are different kinds, so Task 1's duplicate check (same kind and name) allows it; add a test in `default-schema.test.ts` that says so.

- [ ] **Step 1: Write the failing tests.**

`default-schema-equivalence.test.ts` (in projection, because the old tables live there):

```ts
import { defaultSchema, ROOT } from "@zettel/model";
import { CONTAINMENT, DEFAULT_CONTAINER, canContain } from "./corrections.js";

// ordinary names only: the old lookup throws on prototype keys, which Task 1 pins separately
const types = [...new Set([...Object.keys(CONTAINMENT), ...Object.values(CONTAINMENT).flat(), "no-such-type"])];

test("the default schema allows exactly the nesting CONTAINMENT allows", () => {
  for (const parent of types) for (const child of types) {
    expect([parent, child, defaultSchema.canContain(parent === "root" ? ROOT : parent, child)]).toEqual([parent, child, canContain(parent, child)]);
  }
});
test("default containers match", () => {
  for (const t of types) expect([t, defaultSchema.defaultContainerOf(t)]).toEqual([t, DEFAULT_CONTAINER[t]]);
});
```

`default-schema.test.ts`:

```ts
import { configFor, markConfig } from "./marks.js";
test("mark edge rules match markConfig, except lang", () => {
  const names = [...Object.keys(markConfig), "bold", "italic", "underline", "strikethrough", "island-retire", "class", "never-declared"];
  for (const n of names) expect([n, defaultSchema.markBias(n)]).toEqual([n, configFor(n)]);
});
test("lang is an attribute, so it no longer expands", () => {
  expect(configFor("lang")).toEqual({ startBias: "after", endBias: "before" });          // today's bug
  expect(defaultSchema.markBias("lang")).toEqual({ startBias: "before", endBias: "after" });
});
```

- [ ] **Step 2: Run** `npx vitest run packages/model/src/default-schema.test.ts packages/projection/src/default-schema-equivalence.test.ts`. Expected: fails, module not found.
- [ ] **Step 3: Implement `default-schema.ts`** from the table.
- [ ] **Step 4: Run** the same command, then the typecheck. Expected: pass, clean. Prove the equivalence test discriminates: temporarily remove `code` from `list-item`'s `contains`, see it fail on `["list-item","code",…]`, restore.
- [ ] **Step 5: Commit** `model: a default schema that reproduces today's nesting and mark tables`.

---

### Task 3: Projection reads nesting from the schema

**Files:**
- Modify: `packages/projection/src/corrections.ts` — delete `CONTAINMENT`, `canContain`, `DEFAULT_CONTAINER`; `shadowTypeFor` and `resolveParentDetailed` take a `Schema`.
- Modify: `packages/projection/src/segment.ts` — `ProjectOpts` gains `schema?: Schema`; thread it to `resolveParentDetailed`, `encloseRootInvalid`, `buildForest*`.
- Modify: `packages/projection/src/projector.ts` — `projector(schema: Schema = defaultSchema)`.
- Modify: `packages/projection/src/project.ts`, `diff-reading.ts` — accept and forward the schema; `diffReading(doc, changes, decorations?, schema = defaultSchema)`; its module-level cache is keyed on the schema as well as the store (a `WeakMap<Schema, …>` outer level).
- Modify: `packages/projection/src/index.ts` — drop the three removed exports.
- Modify callers of `canContain`: `packages/view-dom/src/mount.ts` (two sites), `packages/editor/src/block-insertion.ts`, `packages/editor/src/input-rule-ops.ts`.
- Modify: `packages/view-dom/src/mount.ts` and `packages/editor/src/editor.ts` — add `schema?: Schema` to the options of `mount` and `createEditor` (default `defaultSchema`), pass it to the projector mount creates and to the `canContain` sites. `createEditor` assembles `mountOpts` by hand; add the field there.
- Modify: `packages/projection/src/default-schema-equivalence.test.ts` — the old tables are gone; replace its imports with literal copies of today's `CONTAINMENT` and `DEFAULT_CONTAINER` inside the test file, titled as a frozen snapshot of the pre-schema tables.
- Modify tests that import the removed names: `corrections.test.ts`, `root-vocabulary.test.ts` and any other the typecheck names. They switch to `defaultSchema.canContain(...)` with the same expected values.
- Test: `packages/projection/src/schema-reading.test.ts` (new).

**Interfaces:**
- Consumes: `Schema`, `defaultSchema`, `ROOT` from `@zettel/model`.
- Produces:
  - `resolveParentDetailed(…existing args…, schema: Schema)` and `shadowTypeFor(childType, declaredParentType, schema: Schema)`. `canContain("root", x)` becomes `schema.canContain(ROOT, x)`; `DEFAULT_CONTAINER[x]` becomes `schema.defaultContainerOf(x)`.
  - `ProjectOpts.schema?: Schema`; `projector(schema?: Schema)`; `mount(root, doc, { schema? })`; `createEditor({ schema? })`.
  - `block-insertion.ts` `insertionSiteAt` and `input-rule-ops.ts` `inputRuleOps` each gain a trailing `schema: Schema = defaultSchema` parameter; the editor passes its own.

This task changes no behaviour: with `defaultSchema`, every reading is identical to before.

- [ ] **Step 1: Write the failing tests** in `schema-reading.test.ts`:

```ts
// a schema in which a quote may NOT hold a list (the default allows it)
const strict = createSchema({ name: "strict", version: 1, textBlock: "paragraph", use: [
  defineBlock("paragraph"), defineBlock("list", { text: false, contains: ["list-item"] }),
  defineBlock("list-item", { contains: ["paragraph"], defaultContainer: "list" }),
  defineBlock("blockquote", { contains: ["paragraph"] }),
] });

test("the same document reads differently under two schemas, in either order", () => {
  const d = /* blockquote containing a list containing one list-item, built with the fixtures doc/marker/text and indent() */;
  const underDefault = project(d);
  const underStrict = project(d, undefined, { schema: strict });
  expect(topLevelTypes(underDefault)).toEqual(["blockquote"]);
  expect(topLevelTypes(underStrict)).toEqual(["blockquote", "list"]);      // the list is moved out
  expect(topLevelTypes(project(d))).toEqual(["blockquote"]);               // not a cached strict tree
});

test("a projector is bound to its schema", () => {
  const a = projector(), b = projector(strict);
  expect(topLevelTypes(a.project(d))).toEqual(["blockquote"]);
  expect(topLevelTypes(b.project(d))).toEqual(["blockquote", "list"]);
  expect(topLevelTypes(a.project(d))).toEqual(["blockquote"]);
});

test("diffReading does not hand one schema's tree to another", () => {
  const changes = /* an empty change set for d */;
  const one = diffReading(d, changes), two = diffReading(d, changes, undefined, strict);
  expect(topLevelTypes(one)).toEqual(["blockquote"]);
  expect(topLevelTypes(two)).toEqual(["blockquote", "list"]);
});

test("a block typed like a prototype key is an ordinary unknown block", () => {
  const d2 = doc(marker(pid("a", 0), "constructor"), text(pid("a", 1), "x"));
  expect(() => project(d2)).not.toThrow();
  expect(project(d2).children.map((c) => c.blockType)).toEqual(["constructor"]);
});
```

`topLevelTypes` is a local helper mapping `tree.children` to `blockType` (a shadow node reports its `blockType` too).

- [ ] **Step 2: Run** `npx vitest run packages/projection/src/schema-reading.test.ts`. Expected: fails (no `schema` option).
- [ ] **Step 3: Thread the schema** through the files listed. Delete the three tables only after every caller compiles against the schema.
- [ ] **Step 4: Run** `npx vitest run packages/projection packages/fuzz/src/projection-differential.test.ts`, then the typecheck, then the full suite. Expected: `1853` plus the tests added in Tasks 1–3, 6 skipped, none failing, and no existing assertion changed.
- [ ] **Step 5: Commit** `projection: nesting rules come from the schema`.

---

### Task 4: Unknown blocks keep their children

**Files:**
- Modify: `packages/projection/src/corrections.ts` (`resolveParentDetailed`, `shadowTypeFor`)
- Modify: `packages/projection/src/tree.ts` (`BlockNode` gains `readonly unknown?: true`)
- Modify: `packages/projection/src/segment.ts`, `projector.ts` (set `unknown` when building a block node; both paths)
- Test: `packages/projection/src/unknown-blocks.test.ts` (new)
- Modify: existing tests whose expectation is the old rule (expected: `corrections.test.ts`, `packages/fuzz/src/sample-corrections*`; the suite names any other).

**Interfaces:**
- Consumes: Task 3's schema-taking `resolveParentDetailed`.
- Produces: `BlockNode.unknown?: true`, present exactly when `!schema.knowsBlock(blockType)`.

**The rule.** In `resolveParentDetailed`, the invalid-nesting correction applies only when the schema knows **both** the parent's type and the child's type. Orphan and cycle corrections are unchanged. In `encloseRootInvalid`/`shadowTypeFor`, a block of unknown type is never wrapped (already true) and a block whose declared parent is of unknown type is never a stray (it stays inside that parent).

This is the plan's first behaviour change. Today a block whose parent has an unknown type is moved to root, and a block of unknown type inside a known parent is moved to root.

- [ ] **Step 1: Write the failing tests:**

```ts
test("a known block inside an unknown block stays there", () => {
  // aside > paragraph
  expect(shape(project(d))).toEqual([["aside", [["paragraph", []]]]]);
});
test("an unknown block inside a known block stays there", () => {
  // blockquote > aside
  expect(shape(project(d))).toEqual([["blockquote", [["aside", []]]]]);
});
test("unknown inside known inside unknown keeps every level", () => {
  // aside > blockquote > widget > paragraph
  expect(shape(project(d))).toEqual([["aside", [["blockquote", [["widget", [["paragraph", []]]]]]]]]);
});
test("a list-item under an unknown parent is not wrapped in a shadow list", () => {
  // aside > list-item
  const tree = project(d);
  expect(tree.children.every((c) => c.kind === "block")).toBe(true);
  expect(shape(tree)).toEqual([["aside", [["list-item", []]]]]);
});
test("known-in-known nesting is still corrected", () => {
  // list > paragraph (a list may hold only list-items)
  expect(shape(project(d))).toEqual([["list", []], ["paragraph", []]]);
});
test("a parent cycle through unknown blocks is still broken", () => {
  // aside A parented to widget B, widget B parented to aside A
  expect(() => project(d)).not.toThrow();
  expect(flatTypes(project(d)).sort()).toEqual(["aside", "widget"]);       // both present exactly once
});
test("an orphaned parent is still corrected for an unknown block", () => {
  // aside parented to an id that names no marker
  expect(shape(project(d))).toEqual([["aside", []]]);
});
test("unknown blocks are flagged, known ones are not", () => {
  const [aside] = project(d).children;                                     // aside > paragraph
  expect(aside.unknown).toBe(true);
  expect("unknown" in aside.children[0]).toBe(false);
});
test("the incremental projector agrees with the cold projection on all of the above", () => { /* projector().project(d) toEqual project(d) for each fixture */ });
test("one projector, across an edit: a block that becomes unknown, and one that becomes known", () => {
  // nested fixture with two siblings: blockquote > [paragraph A, paragraph B]
  const p = projector();
  p.project(d0);
  const d1 = applyOp(d0, turnInto(d0, idOfA, "widget", markId1));          // A becomes unknown
  expect(p.project(d1)).toEqual(project(d1));
  expect(findBlock(p.project(d1), idOfA).unknown).toBe(true);
  const d2 = applyOp(d1, turnInto(d1, idOfA, "paragraph", markId2));       // and known again
  expect(p.project(d2)).toEqual(project(d2));
  expect("unknown" in findBlock(p.project(d2), idOfA)).toBe(false);
});
```

`shape` maps a tree to nested `[blockType, children]` pairs.

- [ ] **Step 2: Run** `npx vitest run packages/projection/src/unknown-blocks.test.ts`. Expected: the first four and the flag test fail; the correction tests pass.
- [ ] **Step 3: Implement the rule** in `corrections.ts` and set `unknown` in both tree builders.
- [ ] **Step 4: Run** the full suite. For each existing test that now fails, decide: does it pin the OLD rule (a made-up or removed type being moved out)? Then change its expectation to the new rule and list it in the report with before and after. Does it fail for any other reason? Then stop and report; do not edit it.
- [ ] **Step 5: Run** the typecheck and the full suite again. Expected: clean, none failing.
- [ ] **Step 6: Commit** `projection: a block of unknown type keeps its place and its children`.

---

### Task 5: Block attributes on the node

**Files:**
- Modify: `packages/projection/src/tree.ts` — `BlockNode`: add `readonly attrs?: Readonly<Record<string, unknown>>`, remove `readonly checked?: boolean`.
- Modify: `packages/projection/src/segment.ts`, `projector.ts` — build `attrs` (both paths).
- Modify readers of `.checked` on a node and of `start`/`lang` read around the tree: `packages/projection/src/adjacent-lists.ts` (`listFamilyOf`), `packages/view-dom/src/render.ts` (checkbox; `syncOrderedListStart`), `packages/view-dom/src/reconcile.ts` (checkbox), `packages/markdown/src/from-doc.ts` (`langOf`, task items), and any other the typecheck names.
- Test: `packages/projection/src/block-attrs.test.ts` (new)

**Interfaces:**
- Consumes: `schema.attrNamesOf(blockType)`.
- Produces: `BlockNode.attrs`: for each name in `schema.attrNamesOf(node.blockType)` whose mark is set on the block's marker, `attrs[name]` is the stored value, unvalidated. The key is absent when no declared attribute is set (so nodes with none are unchanged, and `toEqual` comparisons of such nodes keep passing). An unknown block has no `attrs`.

Renderers stop reading `start` and `lang` from the `Doc` with `attributesAt`; they read `node.attrs`. Where a function has only the `Doc` and an offset and no node (check `syncOrderedListStart`'s callers), pass the node in.

- [ ] **Step 1: Write the failing tests:**

```ts
test("declared attributes reach the node", () => {
  // a task list-item checked:true; an ordered-list start:4; a code block lang:"ts"
  expect(item.attrs).toEqual({ checked: true });
  expect(ordered.attrs).toEqual({ start: 4 });
  expect(code.attrs).toEqual({ lang: "ts" });
});
test("a block with no attribute set has no attrs key", () => {
  expect("attrs" in paragraph).toBe(false);
  expect("checked" in paragraph).toBe(false);
});
test("an inline mark spanning a marker does not leak into attrs", () => {
  // bold over the end of block 1, block 2's marker, and the start of block 2
  expect("attrs" in block2).toBe(false);
});
test("an attribute the block's type does not declare is not surfaced", () => {
  // a `checked` mark set on a paragraph's marker
  expect("attrs" in paragraph).toBe(false);
});
test("a stored value outside the declared type is passed through", () => {
  // list-item with checked: "yes"
  expect(item.attrs).toEqual({ checked: "yes" });
});
test("a custom schema's attribute is surfaced", () => {
  // schema with callout attrs { tone: ["info","warning"] }; marker of type callout with a `tone` mark "warning"
  expect(project(d, undefined, { schema }).children[0].attrs).toEqual({ tone: "warning" });
});
test("the incremental projector builds the same attrs", () => { /* projector().project(d) toEqual project(d) */ });
test("one projector, across an edit: a changed attribute reaches the reused tree", () => {
  // list-item > [ordered-list (start 4) > two list-items, code (lang "ts")]; one projector throughout
  const p = projector();
  p.project(d0);
  const d1 = applyOp(d0, addMark(d0, orderedOff, orderedOff + 1, "start", markId1, 9));
  expect(p.project(d1)).toEqual(project(d1));
  expect(findBlock(p.project(d1), orderedId).attrs).toEqual({ start: 9 });
  const d2 = applyOp(d1, addMark(d1, codeOff, codeOff + 1, "lang", markId2, "rust"));
  expect(p.project(d2)).toEqual(project(d2));
  expect(findBlock(p.project(d2), codeId).attrs).toEqual({ lang: "rust" });
});
```

- [ ] **Step 2: Run** `npx vitest run packages/projection/src/block-attrs.test.ts`. Expected: fails.
- [ ] **Step 3: Implement** `attrs` in both builders and remove `checked`. Follow the typecheck errors to every reader and switch each to `node.attrs?.["checked"]` and so on. `listFamilyOf` treats a list as a task list when every child has a boolean `attrs.checked`, exactly as it tested `checked` before.
- [ ] **Step 3b: Pin the mounted view.** In a new `packages/view-dom/src/mount.block-attrs.test.ts`: mount a doc holding an ordered list with `start: 4` and a code block with `lang: "ts"`; assert the `<ol>` has `start="4"` and the code element carries the language the renderer sets today (read `render.ts` for the exact attribute or class). Then dispatch a `start` mark of 9 and a `lang` mark of `"rust"` through the mount's own dispatch and assert both DOM values changed. This catches a reconcile that skips a node whose only change is an attribute.
- [ ] **Step 4: Update existing tests** that assert `node.checked` or a node literal containing `checked: …` to the `attrs` form. This is the permitted assertion change for this task; list each file and count. No expected value changes, only where it is read from.
- [ ] **Step 5: Run** the typecheck and the full suite. Expected: clean, none failing.
- [ ] **Step 6: Commit** `projection: a block's declared attributes are on its node`.

---

### Task 6: Mark edge rules come from the schema

**Files:**
- Modify: `packages/model/src/marks.ts` — delete `markConfig`, `DEFAULT_MARK_CONFIG`, `configFor`; `addMark`, `removeMark`, `turnInto`, `indent` take the schema.
- Modify: `packages/model/src/default-schema.test.ts` — the old table is gone; keep its expected values as literals in the test.
- Modify non-test callers of `addMark`/`removeMark` (about 17: `packages/view-dom/src/mount.ts`, `input.ts`, `clipboard-html.ts`, `packages/editor/src/*`, the island packages) to pass a schema.
- Test: `packages/model/src/marks-schema.test.ts` (new)

**Interfaces:**
- Consumes: `schema.markBias(name)`, `defaultSchema`.
- Produces: a trailing optional parameter on each writer, after the existing ones:
  - `addMark(doc, from, to, type, id, value?, path?, schema: Schema = defaultSchema)`
  - `removeMark(…existing…, schema: Schema = defaultSchema)`
  - `turnInto` and `indent` write `blockType` and `parent`, whose rule is fixed for every schema; they need no parameter. Confirm they call the bias lookup with a constant and leave their signatures alone.

`marks.ts` now imports `default-schema.ts`, which imports `schema.ts`, which imports types from `marks.ts`. Keep that last import type-only (`import type`) so there is no runtime cycle.

Behaviour change in this task: a `lang` mark written from now on is non-expanding. Nothing else changes: every other name gets the bias it got from `markConfig`.

- [ ] **Step 1: Write the failing tests:**

```ts
test("a mark written under a schema uses that schema's edge rule", () => {
  const s = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [defineBlock("paragraph"), defineMark("highlight", { expands: false })] });
  // write highlight over "bc" in "abcd" with s, then insert "X" at the mark's end
  expect(markedText(after, "highlight")).toBe("bc");                 // did not grow
  // same with defaultSchema, where highlight is undeclared and so expands
  expect(markedText(afterDefault, "highlight")).toBe("bcX");
});
test("lang written on a code block's marker stays on that marker", () => {
  // code block, lang "ts" on its marker, then type at the start of the block
  expect(project(after).children[0].attrs).toEqual({ lang: "ts" });
  expect(attributesAt(after, firstTextOffset)["lang"]).toBeUndefined();
});
test("blockType and parent never expand under any schema", () => { /* turnInto then type at block start: the typed text carries no blockType attr */ });
```

- [ ] **Step 2: Run** `npx vitest run packages/model/src/marks-schema.test.ts`. Expected: fails.
- [ ] **Step 3: Implement.** Replace `configFor(type)` with `schema.markBias(type)`; delete the table; update the non-test callers. In `mount.ts` and the editor use the schema from options (Task 3).
- [ ] **Step 4: Run** the typecheck and the full suite. An existing test that fails because it pinned `lang` expanding is updated and listed; any other failure is reported, not edited.
- [ ] **Step 5: Commit** `model: a mark's edge rule comes from the schema`.

---

### Task 7: Engines take the schema; a gate keeps production code explicit

**Files:**
- Modify: `packages/editor-core/src/txn-loop.ts` — `createTxnLoop(doc, { schema?, … })`; `repairBlockless` inserts `schema.textBlock`, not the literal `"paragraph"`.
- Modify: `packages/editor-core/src/store.ts` — `StoreOptions.schema?: Schema`.
- Modify: `packages/view-dom/src/mount.ts` — pass the schema to the loop it creates; the plain split's new block type and the empty-slot seed use `schema.textBlock`.
- Modify: `packages/projection/src/segment.ts`, `projector.ts` — the implicit leading block is `schema.textBlock`.
- Create: `scripts/schema-is-explicit.test.ts`
- Test: `packages/editor-core/src/txn-loop.schema.test.ts` (new)

**Interfaces:**
- Consumes: everything above.
- Produces: `schema` on the options of `createTxnLoop` and `createStore`, defaulting to `defaultSchema`, exposed as `loop.schema`.

**The gate** (`scripts/schema-is-explicit.test.ts`): over every non-test `.ts` file under `packages/*/src` (exclude `*.test.ts`, `dist/`, `packages/fuzz`, `packages/test-islands`, and `default-schema.ts` itself), with comments stripped the way `scripts/whole-record-scan.ts` strips them:
1. The identifier `defaultSchema` appears only in parameter-default position (`= defaultSchema`) or in an export/import statement. Any other use is a production call site leaning on the default.
2. Each **free call** of `project(`, `projector(`, `addMark(`, `removeMark(` and `createTxnLoop(` has the identifier `schema` somewhere inside its balanced parentheses. A free call is the name not preceded by `.` or an identifier character, and not preceded by `function `, `const `, or followed by a `:` type annotation (so `p.project(…)`, method signatures and the definitions themselves are skipped). `diffReading` and `createStore` have no production caller and are not checked.

Failures list `file:line` and the call text. A short allow-list in the test file, each entry with a one-line reason, covers calls that genuinely need no schema.

- [ ] **Step 1: Write the failing tests.** In `txn-loop.schema.test.ts`:

```ts
test("a doc left with no block is repaired with the schema's text block", () => {
  const s = createSchema({ name: "t", version: 1, textBlock: "line", use: defineBlock("line") });
  // loop over a one-block doc with schema s; delete the only block
  expect(project(loop.doc(), undefined, { schema: s }).children.map((c) => c.blockType)).toEqual(["line"]);
});
test("the loop exposes its schema", () => { expect(createTxnLoop(d, { schema: s }).schema).toBe(s); });
```

And the gate file, with its two rules.

- [ ] **Step 2: Run** both. Expected: the loop tests fail (no option); the gate fails listing the production call sites that do not yet pass a schema.
- [ ] **Step 3: Implement** the options, replace the four hard-coded `"paragraph"` creations named above with `schema.textBlock`, and pass the schema at every site the gate lists.
- [ ] **Step 4: Prove the gate, once per checked name.** For each of `project`, `projector`, `addMark`, `removeMark`, `createTxnLoop`: temporarily remove the schema argument from one production call, see the gate fail naming that line, restore. Then temporarily write `defaultSchema.canContain(…)` in `block-insertion.ts`; rule 1 fails; restore. Also confirm the gate reports a non-zero count of calls inspected per name (a name with zero calls inspected fails the gate). Put all six failure messages in the report.
- [ ] **Step 5: Run** the typecheck and the full suite. Expected: clean, none failing.
- [ ] **Step 6: Commit** `editor-core, view-dom: engines take the schema; production code never leans on the default`.

---

## After the last task

- Whole-branch review reads `git diff main...HEAD` as one diff, with the Review Focus list.
- Report to Julian: the count of existing assertions changed per task (expected: none in Tasks 1–3 and 7; the old-rule expectations in Task 4; the `checked` relocations in Task 5; any `lang` pins in Task 6).
- Not done here, by design: islands (plan 1b), views, commands, the kit.
