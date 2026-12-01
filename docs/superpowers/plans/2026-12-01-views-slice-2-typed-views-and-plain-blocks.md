# Views Slice 2: Typed Views; Plain Blocks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** What a definition declares becomes the type of what its view receives, and a block's element is made by a listed view, so `view-dom`'s renderer holds no table of block tags.

**Architecture:** The `define…` functions keep the literal shape of what they are given, and one mapped type turns a declaration into the type of its values; core hands a view only values that fit. The `views` list gains block entries: a block view takes the block's attributes and returns the block's EMPTY element, and core puts the text and child blocks inside. `TAGS` becomes block entries of `defaultViews`. Blocks that need more than one empty element (task checkbox, details summary and toggle, ordered-list start) keep their core code for slice 3.

**Tech Stack:** TypeScript monorepo (`packages/*`), vitest, jsdom.

**Spec:** `docs/superpowers/specs/2026-11-26-schema-design.md` ("Views"; "Phase 2, slice 1, as built"). Approved by Julian on 2026-12-01 as shown in the design artifact ("Proposal: views slice 2, plain blocks"), with typed attributes added: "Sounds good lets keep going. We'll generally want to leverage types as much as possible".

## Global Constraints

- Work on branch `views-slice-2`. Never commit on `main`. Never push.
- Never run any `pnpm` command. Do not touch any `package.json` or the lockfile.
- Shell: one plain command per call. No `cd` prefix, no `;`, `&&` or pipes, no `node -e`.
- No scripted edits over source (`sed`, `perl`, codemods). Every change is an Edit or Write call; `git mv` / `git rm` for whole files.
- Stage by explicit path. Never `git add -A`, `git add .` or `git add -u`. Check `git diff --cached --stat` before each commit. Leave the untracked `.claude/` directory alone.
- Every commit message ends with the line `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Typecheck: `node scripts/typecheck-all.mjs` must print `typecheck-all: clean`. Demos and e2e are not typechecked: edit by reading.
- Suite: `node scripts/with-fresh-tmpdir.mjs npx vitest run` (one file: the same command plus ONE path, no other flags). Baseline at `a23a6f8`: 251 files, 2042 passed, 6 skipped, 0 failed.
- The report derives the new totals from the baseline by naming each added, deleted and rewritten test. A file that reports `(0 test)` is a failure.
- No compatibility layers. Delete what the change makes dead. No comments that narrate the change. Less code is better. Cite tests by name.
- Every test that shows a rule holds is also shown red once (say how; restore).
- Types are part of the product: no `any`, no cast in a public signature, and no `unknown` handed to a host where a declaration says what the value is.
- With no `views` passed, and through `createEditor()` with no options, the DOM of a document whose block types are all in the default vocabulary does not change. Existing tests' DOM expectations for those types are not edited.

## Interfaces

```ts
// @zettel/model (schema.ts) — definitions remember what they declare
export type AttrValue<T extends AttrType> = T extends "string" ? string : T extends "number" ? number : T extends "boolean" ? boolean : T extends readonly (infer M)[] ? M : never;
export type AttrValues<A extends Readonly<Record<string, AttrType>>> = { readonly [K in keyof A]?: AttrValue<A[K]> };
export interface BlockDef<A extends Readonly<Record<string, AttrType>> = Readonly<Record<string, AttrType>>> { …; readonly attrs: A }
export interface IslandDef<A … = …> { …; readonly attrs: A }
export interface InlineObjectDef<P … = …> { …; readonly props: P }
export interface MarkDef<V extends "string" | "number" | "boolean" | undefined = "string" | "number" | "boolean" | undefined> { …; readonly value?: V }
export const defineBlock: <const A extends Readonly<Record<string, AttrType>> = {}>(name: string, spec?: { …; attrs?: A }) => BlockDef<A>;
// defineIsland, defineInlineObject, defineMark: likewise generic over attrs / props / value

// @zettel/view-dom (islands/island-view.ts) — an entry's view is typed by its definition
export interface Block<A … = …> { readonly definition: BlockDef<A>; view?(attrs: AttrValues<A>): HTMLElement }
export interface Mark<V … = …> { readonly definition: MarkDef<V>; view(value: V extends undefined ? true : AttrValue<…V>): HTMLElement }
export interface InlineObject<P … = …> { readonly definition: InlineObjectDef<P>; view(props: AttrValues<P>): HTMLElement | null }
export interface Island<A … = …> { readonly definition: IslandDef<A>; view(node: IslandNode & { readonly attrs: AttrValues<A> }, ctx: IslandRenderCtx<A>): HTMLElement; readonly fromHtml?: … }
export interface IslandRenderCtx<A … = …> { …; readonly setAttr: <K extends keyof A & string>(name: K, value: AttrValue<A[K]>) => void }
export type View = Block | Mark | InlineObject | Island;
export const view: …   // see below
```

- **A list still holds mixed entries.** `readonly View[]` must accept `Block<{ tone: … }>` etc. with no cast at the call site. View members are written as METHODS (bivariant parameters) for that reason; if that is not enough for some kind, say which and why, and prefer a different declaration over a cast.
- **Inference without annotation.** A host writes entries without spelling generics. Export ONE helper, `view(definition, fn)` (overloaded on the four definition kinds; for an island a third argument `{ fromHtml }`), that returns the entry with the callback's parameters inferred from the definition. An object literal annotated `Block<…>` stays legal. If overload resolution on `definition.kind` cannot infer the callback type, fall back to four helpers named `block`, `mark`, `inlineObject`, `island` and say so. The island packages, `default-views.ts` and tests use whichever form is fewer lines.
- **Honest values.** A typed view may only be handed values that fit, and `render`/`renderInert` have no schema, so the filter sits where core calls the view and reads the ENTRY'S OWN definition: one internal function in view-dom, `fitting(values, declared)`, returning only the declared names whose values pass `attrFits`. Used for block attributes (Task 2) and inline-object props. Marks are unchanged (slice 1 draws a valued mark only where the value fits its definition). Islands are unchanged (`islandAttrs` filters in the projection). The projection is NOT changed: `BlockNode.attrs` still carries a misfit value; only the view is protected.
- **Defaults keep their types.** `defaultDefinitions` is typed `readonly Definition[]`, which forgets each declaration. Export the default definitions from `packages/model/src/default-schema.ts` individually typed, in the fewest new names (e.g. typed records `defaultBlocks`, `defaultMarks`, `defaultInlineObjects` from which `defaultDefinitions` is built; `code` is both a block and a mark), and have `default-views.ts` use them, so the link view's parameter is `string` with no cast.
- **A definition that declares nothing says so.** `defineMark("bold", { expands: true })` is `MarkDef<undefined>` and its view receives exactly `true`; `defineBlock("p")` is `BlockDef<{}>`. The interfaces' default type arguments (the wide unions) are for holding mixed entries only.
- **What "the schema declares it" means, for the omitted-`views` filter and the strict check alike:** the schema declares everything the entry's definition declares, with the same types: a mark's `value` equal; a block's or island's `attrs`, or an inline object's `props`, a SUBSET of the schema's. A schema that adds an attribute to `paragraph` still gets the default paragraph view. This replaces slice 1's equality on those fields; say so in the option comment.
- **Type tests.** A file `packages/view-dom/src/view-types.test.ts` whose assertions are compile-time: `expectTypeOf` (vitest) for the inferred parameter types, and `// @ts-expect-error` lines for a wrong attribute name, a wrong enum member, `ctx.setAttr("width", "x")` on a number attribute, and a mark view reading a `string` value as `number`. Confirm first that `node scripts/typecheck-all.mjs` typechecks test files (make a deliberate type error in a test, see it reported, remove it); if it does not, say so and stop.
- **Block views.**
  - `defaultViews` gains, before the marks: paragraph→`p`, heading→`h1`, heading-2→`h2`, heading-3→`h3`, list-item→`li`, blockquote→`blockquote`, list→`ul`, ordered-list→`ol`, code→`pre`, details→`details`, each a view returning the bare element. Their definitions are looked up in `defaultDefinitions` as the existing default views do.
  - A block (or shadow container) with no listed view, or an entry with `view` left out, is a `div` with `data-block-type="<type>"`. Today it is a `p`.
  - A block view returns an empty element; core throws `block view "<name>" must return an empty element` otherwise.
  - **Reuse rule.** Each time reconcile visits a block outside its reference-skip fast paths, it calls the view and compares the fresh element's `outerHTML` with the `outerHTML` the existing element was built from (kept against the element, e.g. in a `WeakMap`). Same → the existing element stays. Different → the fresh element replaces it; its child blocks are reused as today's tag-change path does, AND its own inline nodes are moved across first so `captureInline` reuses the text nodes (the caret's text node survives a change of type or attribute). This replaces every `tagName … === blockTag(…)` comparison. `blockTag` and `TAGS` are deleted.
  - Core's by-name extras stay exactly as they are and run on the element the view returned: `syncOrderedListStart`, `taskStateOf`/`refreshTaskCheckbox`/`taskCheckbox`, `inlineHostForBlock` (details), `CARD_PART_ATTR`, `data-z-removed`, `setBlockIdentity`. Toggling `checked` or changing `start` must NOT replace the element (the default views ignore attributes, so their output does not change).
  - `mount`'s check and the omitted-`views` filter cover block entries: declared by the schema with the same `attrs`; one entry per kind and name. Messages as for the other kinds with `block`.
  - `createEditor`'s schema builder already treats entries by kind and name; confirm block entries work there and pin it.
- `Block` is the public type name although `@zettel/markdown` also exports a `Block`.

## Review Focus

1. Types: `view(defineBlock("callout", { attrs: { tone: ["info", "warn"], collapsed: "boolean" } }), (attrs) => …)` infers `attrs.tone` as `"info" | "warn" | undefined` and `attrs.collapsed` as `boolean | undefined`; the entry goes into `[...defaultViews, callout]` with no cast; the four `@ts-expect-error` cases hold.
2. A stored value that does not fit the entry's declaration (enum `tone: "loud"`, `collapsed: "yes"`, an undeclared name) never reaches a block view or an inline-object view: through `mount` and through bare `render` with no schema.
3. A host block with attributes: drawn by its view; changing `tone` replaces the element with the new view output while the text node under the caret is the same object, the SELECTION read back through the mount afterwards is where it was, and child blocks keep their elements; changing an attribute the view ignores keeps the element.
4. Retyping paragraph → heading keeps the caret's text node and the selection (new behaviour; say what happened at base).
4a. Replacement with controls: a checked task item → paragraph leaves no checkbox, class or `data-z-checked` behind and keeps the text; paragraph → details and details → paragraph move the text between the element and the `<summary>` and the toggle does not travel.
4b. A schema that declares `paragraph` with one extra attribute and passes no `views` still draws `<p>`; `[...defaultViews]` passed with that schema is accepted; a schema that declares an attribute with a DIFFERENT type than the entry throws `… is declared differently in the schema`.
4c. Types: a plain mark's view parameter is exactly `true`; the default link view's parameter is `string`.
5. Checking a task and changing an ordered list's start keep the `li` / `ol` element (same object) — existing behaviour, pinned by name.
6. An unknown block type, and a listed block entry with no `view`, draw `<div data-block-type="…">` with text and children inside; typing in it works (one mount test).
7. `views: [table]` (no default block views): every block is the `div` fallback; nothing throws.
8. A block view returning a non-empty element throws the message; a listed block the schema does not declare / declares with different attrs / listed twice: `mount` throws and leaves the element untouched.
9. Shadow containers (a repaired list) use the listed view of their type.

---

### Task 1: definitions remember their declarations; views are typed by them

**Files:**
- Modify: `packages/model/src/schema.ts`, `packages/model/src/default-schema.ts` (+ the model's index exports), `packages/view-dom/src/mount.ts` (what "declares" means), `packages/view-dom/src/islands/island-view.ts`, `packages/view-dom/src/default-views.ts`, `packages/view-dom/src/render.ts` (inline-object props filter; typed call sites), `packages/view-dom/src/index.ts`, `packages/editor/src/index.ts`, `packages/island-table/src/index.ts`, `packages/island-figure/src/index.ts`, `packages/island-figure/src/file.ts`
- Create: `packages/view-dom/src/view-types.test.ts`
- Test: `packages/view-dom/src/inline-object-views.test.ts`, `packages/view-dom/src/mark-views.test.ts` (the subset rule; the slice-1 test "a passed list is accepted when the schema declares a mark with the same value and a different expands" stays)

**Interfaces:** Produces everything in "Interfaces" above except the `Block` entry's drawing (Task 2). `Block` the TYPE and the `view(...)` overload for blocks may be introduced here or in Task 2, whichever keeps this task green on its own; say which.

- [ ] **Step 1:** Confirm the typechecker covers test files (see "Type tests").
- [ ] **Step 2: Tests first:** `view-types.test.ts` for marks, inline objects and islands (Review Focus 1 for those kinds, 4c); an inline-object test that an undeclared or ill-typed prop is not handed to the view (Review Focus 2); the subset rule for inline objects and islands (4b's shape). Record red.
- [ ] **Step 3:** Generic definitions and `AttrValue`/`AttrValues` in the model. Existing callers compile unchanged.
- [ ] **Step 4:** Typed entries, `IslandRenderCtx<A>`, the `view` helper; the island packages and `default-views.ts` lose every cast and `typeof x === …` check that the types now make unnecessary (count them).
- [ ] **Step 5:** `fitting` at the inline-object view call; the subset rule in `mount`; typed default definitions.
- [ ] **Step 6:** Typecheck, full suite, commit. Subject: `A view is typed by what its definition declares`

### Task 2: a block's element comes from the listed views

**Files:**
- Modify: `packages/view-dom/src/islands/island-view.ts`, `default-views.ts`, `render.ts` (`TAGS`, `blockTag`, `renderBlock`, `renderShadow`, `viewsByType`), `reconcile.ts` (the three tag comparisons and the tag-change path), `mount.ts` (the check), `index.ts`, `packages/editor/src/index.ts`
- Test: `packages/view-dom/src/block-views.test.ts` (new), `views-option.test.ts`, `view-types.test.ts`, `packages/editor/src/editor.islands.test.ts`; existing tests that pin `<p>` for an unknown block type (count them; change only that expectation)

**Interfaces:** Consumes Task 1's types and helper. Produces the "Block views" bullets above.

- [ ] **Step 1: Tests first** for Review Focus 1 (blocks), 3–9. Record red.
- [ ] **Step 2:** Block entries in the lookup; `defaultViews`' ten block entries; the fallback; the empty-element check.
- [ ] **Step 3:** The reuse rule in reconcile, with inline nodes carried across on replacement.
- [ ] **Step 4:** `mount`'s check for blocks.
- [ ] **Step 5: Sweep.** `git grep -n -E "TAGS|blockTag" -- packages`: no hit. `git grep -n -E "\"(paragraph|heading|heading-2|heading-3|blockquote|code)\"" -- packages/view-dom/src/render.ts packages/view-dom/src/reconcile.ts`: no hit. List (without changing) what `render.ts`/`reconcile.ts` still name: `list-item`, `ordered-list`, `details` (slice 3).
- [ ] **Step 6: Typecheck, full suite, commit.** Report `git diff --numstat` for non-test source against the task's base. Subject: `A block's element comes from the listed views`

---

After Task 2: whole-branch review, then the branch report and the merge question to Julian. Do not merge or push without his answer.
