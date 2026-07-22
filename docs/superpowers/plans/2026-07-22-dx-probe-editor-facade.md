# DX Probe 1 — `@zettel/editor` façade Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the `@zettel/editor` front door — `createEditor()` (zero-ceremony) + `serialize`/`deserialize` (full-doc round-trip) — proven by the RED-first Probe-1 test: createEditor → mount → type → bold → undo → bold → serialize → reload → content + marks intact.

**Architecture:** A new `@zettel/editor` package wraps `@zettel/view-dom`'s `mount`/`MountHandle`. `createEditor()` owns agent + initial doc (sumTree, empty paragraph) and delegates commands to a wrapped `MountHandle`. One additive `MountHandle.insertText(text)` (mirroring `doMark`) is the model-authoritative insert `type()` delegates to. `serialize`/`deserialize` are a `v:1` full-space JSON round-trip.

**Tech Stack:** TypeScript (strict, ESM `.js` suffixes), `@zettel/model` + `@zettel/view-dom`, Vitest (jsdom).

## Global Constraints

- No `class` keyword anywhere.
- All intra-repo imports use `@zettel/*` specifiers; relative imports carry `.js`.
- TypeScript strict; no `any` leaks.
- No `@zettel/model` / `@zettel/projection` internal change. The only `@zettel/view-dom` change is the additive `MountHandle.insertText`.
- Every edit is exactly ONE undo unit; ids from the view `alloc`.
- New package mirrors `packages/view-dom` scaffolding (source-linked monorepo: `main`/`types` → `./src/index.ts`).

---

### Task 1: `MountHandle.insertText(text)` (the model-authoritative insert primitive)

**Files:**
- Modify: `packages/view-dom/src/mount.ts` (add `insertText`, wire it on the handle, extend the `MountHandle` interface)
- Test: `packages/view-dom/src/mount.insert.test.ts` (new)

**Interfaces:**
- Consumes (already in `mount.ts` scope): `resolveRange`, `positionCount` (imported from `@zettel/model`), `planEdit` (from `./input.js`), `type Intent`, `groupSeq`, `alloc`, `apply`, `commit`, `syncDom`, `writeSelection`, `undoStack`, `redoStack`, `history.maxDepth`, `resetBurst`.
- Produces: `MountHandle.insertText(text: string): void`.

- [ ] **Step 1: Write the failing test file** — create `packages/view-dom/src/mount.insert.test.ts`:

```ts
// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const emptyParagraph = () => doc(marker(pid("a", 0), "paragraph"));

test("insertText with no prior selection inserts at the doc's live end", () => {
  handle = mount(root, emptyParagraph());
  handle.insertText("abc");
  expect(root.querySelector("p")!.textContent).toBe("abc");
  expect(materialize(handle.getDoc())).toBe(" abc"); // marker renders as a leading space
});

test("insertText is one undo unit; undo removes exactly the inserted text", () => {
  handle = mount(root, emptyParagraph());
  handle.insertText("abc");
  handle.undo();
  expect(root.querySelector("p")!.textContent).toBe("");
  expect(materialize(handle.getDoc())).toBe(" ");
});

test("a second insertText extends at the caret left by the first", () => {
  handle = mount(root, emptyParagraph());
  handle.insertText("ab");
  handle.insertText("cd");
  expect(root.querySelector("p")!.textContent).toBe("abcd");
});

test("insertText into an existing paragraph appends at the end (live-end fallback)", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hi")));
  handle.insertText("!");
  expect(root.querySelector("p")!.textContent).toBe("hi!");
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run packages/view-dom/src/mount.insert.test.ts`
Expected: FAIL — `handle.insertText` is not a function.

- [ ] **Step 3: Add the `insertText` implementation** in `mount.ts`, immediately after `doMark`'s closing `};` (search `const doMark =`):

```ts
  // Programmatic model-authoritative insert (the DX façade's `type` delegates
  // here). Mirrors doMark's plan/apply/commit/syncDom/writeSelection/undo tail.
  // Inserts at the current selection; with NO resolvable selection (e.g. right
  // after mount, before any user caret) it falls back to the doc's LIVE end so
  // `editor.type()` works immediately. One undo unit.
  const insertText = (str: string): void => {
    if (str.length === 0) return;
    const r = resolveRange() ?? { lo: positionCount(doc), hi: positionCount(doc) };
    const intent: Intent = { kind: "replace", lo: r.lo, hi: r.hi, text: str };
    const group = `group-${groupSeq++}`;
    const plan = planEdit(doc, alloc, intent, group);
    if (!plan) return;
    const preEditDoc = doc;
    doc = apply(doc, plan.txn);
    history = commit(history, plan.txn, preEditDoc);
    syncDom();
    const selAfter = plan.selAfter ?? { lo: plan.caretAfter, hi: plan.caretAfter };
    writeSelection(selAfter);
    undoStack.push({ group, selBefore: { lo: r.lo, hi: r.hi }, selAfter });
    if (undoStack.length > history.maxDepth) undoStack.shift();
    redoStack = [];
    resetBurst();
  };
```

(Confirm `positionCount` and `Intent` are already imported in `mount.ts` — they are, per the file header. If `planEdit`'s plan shape differs, mirror exactly what `doMark` reads: `plan.txn`, `plan.selAfter`, `plan.caretAfter`.)

- [ ] **Step 4: Wire it on the handle + extend the interface.** In the `MountHandle` interface (search `export interface MountHandle`), add after `toggleList()`:

```ts
  insertText(text: string): void;
```

In the returned handle object (search `toggleList: () => toggleList(),`), add:

```ts
    insertText: (text) => insertText(text),
```

- [ ] **Step 5: Run to verify pass + no regression**

Run: `npx vitest run packages/view-dom/src/mount.insert.test.ts` → PASS.
Run: `npx vitest run --exclude 'packages/fuzz/**'` → all prior non-fuzz tests still green (the fuzz package has pre-existing 5s-timeout flakiness unrelated to this change; exclude it to get a clean signal). Then `npx tsc -b` → clean.

- [ ] **Step 6: Commit**

```bash
git add packages/view-dom/src/mount.ts packages/view-dom/src/mount.insert.test.ts
git commit -m "feat(view-dom): MountHandle.insertText(text) — programmatic model-authoritative insert (one undo unit; live-end fallback)"
```

---

### Task 2: `@zettel/editor` package scaffold + `serialize`/`deserialize`

**Files:**
- Create: `packages/editor/package.json`, `packages/editor/tsconfig.json`, `packages/editor/src/index.ts`, `packages/editor/src/serialize.ts`
- Test: `packages/editor/src/serialize.test.ts`
- Modify: root `tsconfig.json` if it lists project references (add `packages/editor`); `pnpm-workspace.yaml` already globs `packages/*` (verify).

**Interfaces:**
- Consumes: `@zettel/model` (`type Doc`, `type Run`, `sumTree`).
- Produces: `serialize(doc: Doc): string`; `deserialize(str: string): Doc`.

- [ ] **Step 1: Scaffold the package.** Create `packages/editor/package.json` (mirror view-dom):

```json
{
  "name": "@zettel/editor",
  "version": "0.0.0",
  "type": "module",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "dependencies": { "@zettel/model": "workspace:*", "@zettel/view-dom": "workspace:*" }
}
```

Create `packages/editor/tsconfig.json`:

```json
{ "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "rootDir": "src", "lib": ["ES2022", "DOM", "DOM.Iterable"], "types": ["node"] },
  "references": [{ "path": "../model" }, { "path": "../view-dom" }],
  "include": ["src"] }
```

Run `pnpm install` (links the workspace package). `pnpm-workspace.yaml` already globs `packages/*` (no edit). The root `tsconfig.json` HAS an explicit `references` array (model, projection, fuzz, view-dom) — **add** `{ "path": "packages/editor" }` to it so `tsc -b` compiles the new package.

- [ ] **Step 2: Write the failing serialization test** — create `packages/editor/src/serialize.test.ts`:

```ts
import { test, expect } from "vitest";
import { doc, marker, text, pid, tx, apply, spliceAt, createAllocator, emptyHistory, commit, undo, materialize, island, type Doc } from "@zettel/model";
import { project } from "@zettel/projection";
import { serialize, deserialize } from "./serialize.js";

// A doc with an edit + an undo, so tombstones (deleted runs + livenessId) are present.
const withTombstones = (): Doc => {
  let d: Doc = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));
  const alloc = createAllocator("a", 100);
  let h = emptyHistory("a");
  const t = tx({ origin: "user", agent: "a", undoGroup: "g" }, spliceAt(d, 6, 0, [text(pid("ins", 0), " world")]));
  const before = d; d = apply(d, t); h = commit(h, t, before);
  const u = undo(h, d, alloc); return u.doc; // " world" now tombstoned
};

test("round-trip preserves materialize, project, and run count (tombstones included)", () => {
  const d = withTombstones();
  expect([...d.store.runs()].some((r) => r.deleted)).toBe(true); // precondition: a tombstone exists
  const d2 = deserialize(serialize(d));
  expect(materialize(d2)).toBe(materialize(d));
  expect(JSON.stringify(project(d2))).toBe(JSON.stringify(project(d)));
  expect([...d2.store.runs()].length).toBe([...d.store.runs()].length);
});

test("deserialize rejects an unknown format version", () => {
  const bad = JSON.stringify({ v: 999, runs: [], markOps: [] });
  expect(() => deserialize(bad)).toThrow();
});

test("serialize throws on an island run (named deferral, no silent corruption)", () => {
  // Build a doc containing an island (a run whose slots nest full Docs).
  const slotDoc = doc(marker(pid("s", 0), "paragraph"), text(pid("s", 1), "cap"));
  const d = doc(marker(pid("a", 0), "paragraph"), island(pid("a", 1), "figure", {}, { caption: slotDoc }));
  expect(() => serialize(d)).toThrow(/island/i);
});
```

If `island(...)` has a different constructor signature, inspect `@zettel/model`'s `islands.ts`/`fixtures.ts` and build a minimal island run whichever way the model exposes; the only requirement is a doc containing a `kind: "island"` run. If no ergonomic island fixture exists, construct the run literal directly.

- [ ] **Step 3: Run to verify fail**

Run: `npx vitest run packages/editor/src/serialize.test.ts`
Expected: FAIL — `serialize`/`deserialize` don't exist.

- [ ] **Step 4: Implement `serialize.ts`**:

```ts
import { sumTree, type Doc, type Run } from "@zettel/model";

const FORMAT_VERSION = 1;

// A Doc's runs are plain JSON data (PositionId = {agent, counter}, strings,
// attrs) EXCEPT island runs, whose `slots` nest full Docs backed by a RunStore
// object that JSON.stringify cannot faithfully capture. The probe has no
// islands; recursive slot serialization is a named deferral -- throw rather
// than silently corrupt. Full-space: tombstones (deleted / livenessId) are
// serialized so convergence + undo-after-reload semantics survive.
const assertNoIsland = (runs: readonly Run[]): void => {
  for (const r of runs) {
    if (r.kind === "island") {
      throw new Error("@zettel/editor: island serialization is not yet supported (deferred; the probe has no islands)");
    }
  }
};

export const serialize = (d: Doc): string => {
  const runs = [...d.store.runs()];
  assertNoIsland(runs);
  return JSON.stringify({ v: FORMAT_VERSION, runs, markOps: d.markOps });
};

export const deserialize = (str: string): Doc => {
  const o = JSON.parse(str) as { v?: number; runs?: Run[]; markOps?: unknown[] };
  if (o.v !== FORMAT_VERSION) {
    throw new Error(`@zettel/editor: unsupported doc format version ${String(o.v)} (expected ${FORMAT_VERSION})`);
  }
  return { store: sumTree(o.runs ?? []), markOps: (o.markOps ?? []) as Doc["markOps"] };
};
```

- [ ] **Step 5: Barrel** — create `packages/editor/src/index.ts`:

```ts
export { serialize, deserialize } from "./serialize.js";
// createEditor + type Editor are added in Task 3.
```

- [ ] **Step 6: Run to verify pass + typecheck**

Run: `npx vitest run packages/editor/src/serialize.test.ts` → PASS.
Run: `npx tsc -b` → clean (the new package compiles and is referenced).

- [ ] **Step 7: Commit**

```bash
git add packages/editor pnpm-lock.yaml tsconfig.json
git commit -m "feat(editor): scaffold @zettel/editor + serialize/deserialize (v1 full-space JSON round-trip; island-throw deferral)"
```

---

### Task 3: `createEditor()` façade + Probe-1 integration test

**Files:**
- Create: `packages/editor/src/editor.ts`
- Modify: `packages/editor/src/index.ts` (export `createEditor`, `type Editor`)
- Test: `packages/editor/src/editor.test.ts` (the Probe-1 integration test + façade gates)

**Interfaces:**
- Consumes: `@zettel/model` (`type Doc`, `sumTree`, `marker`), `@zettel/view-dom` (`mount`, `type MountHandle`), `./serialize.js`.
- Produces: `createEditor(opts?: { agent?: string; doc?: Doc }): Editor`; `type Editor`.

- [ ] **Step 1: Write the failing Probe-1 integration test** — create `packages/editor/src/editor.test.ts`:

```ts
// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { attributesAt } from "@zettel/model";
import { createEditor, serialize, deserialize } from "./index.js";

let el: HTMLElement;
let el2: HTMLElement;
beforeEach(() => { el = document.createElement("div"); el2 = document.createElement("div"); document.body.append(el, el2); });
afterEach(() => { el.remove(); el2.remove(); });

test("Probe 1 — the thirty lines: type, bold, undo, bold, serialize, reload, content + marks intact", () => {
  const e = createEditor();
  e.mount(el);
  e.type("hello");
  e.selectAll(); e.bold();
  e.undo();                 // undo the bold -> plain
  e.selectAll(); e.bold();  // bold again
  const saved = serialize(e.doc);

  const e2 = createEditor({ doc: deserialize(saved) });
  e2.mount(el2);

  // content intact
  expect(el2.textContent).toBe("hello");
  // marks survived the round-trip: a <strong> wraps "hello" (load-bearing DOM check),
  // and attributesAt corroborates at an offset genuinely inside "hello".
  expect(el2.querySelector("strong")?.textContent).toBe("hello");
  expect(attributesAt(e2.doc, 2)["bold"]).toBe(true); // paragraph marker at 0, "hello" at 1..5 -> 2 is inside; adjust if offset semantics differ
});

test("createEditor defaults: empty paragraph, and two instances get DIFFERENT agents", () => {
  const a = createEditor(); a.mount(el);
  expect(el.querySelector("p")).not.toBeNull();
  expect(el.textContent).toBe("");
  const b = createEditor();
  // agents differ -> no id collision on merge; expose via a stable accessor or the seed doc's first run
  expect(a.agent).not.toBe(b.agent);
});

test("opts.agent overrides deterministically", () => {
  const e = createEditor({ agent: "fixed-agent" });
  expect(e.agent).toBe("fixed-agent");
});

test("editing before mount throws a clear error", () => {
  const e = createEditor();
  expect(() => e.type("x")).toThrow(/mount/i);
});

test("reload continues cleanly: further edits after reload work and don't collide ids", () => {
  const e = createEditor(); e.mount(el);
  e.type("hello");
  const e2 = createEditor({ doc: deserialize(serialize(e.doc)) });
  e2.mount(el2);
  e2.type(" world");
  expect(el2.textContent).toBe("hello world");
  e2.undo();
  expect(el2.textContent).toBe("hello");
});
```

- [ ] **Step 2: Run to verify fail**

Run: `npx vitest run packages/editor/src/editor.test.ts`
Expected: FAIL — `createEditor` / `e.agent` / `selectAll` don't exist.

- [ ] **Step 3: Implement `editor.ts`**:

```ts
import { doc as buildDoc, marker, sumTree, positionCount, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "@zettel/view-dom";

export interface Editor {
  readonly agent: string;
  readonly doc: Doc;
  mount(el: HTMLElement): Editor;
  type(text: string): void;
  bold(): void;
  italic(): void;
  link(url: string | null): void;
  toggleList(): void;
  selectAll(): void;
  undo(): void;
  redo(): void;
  subscribe(listener: () => void): () => void;
  destroy(): void;
}

const genAgent = (): string =>
  (typeof crypto !== "undefined" && "randomUUID" in crypto) ? crypto.randomUUID() : `agent-${Math.random().toString(36).slice(2)}`;

const emptyDocFor = (agent: string): Doc => ({ store: sumTree([marker({ agent, counter: 0 }, "paragraph")]), markOps: [] });

export const createEditor = (opts?: { agent?: string; doc?: Doc }): Editor => {
  const agent = opts?.agent ?? genAgent();
  const seed: Doc = opts?.doc ?? emptyDocFor(agent);
  let handle: MountHandle | null = null;
  let rootEl: HTMLElement | null = null;

  const need = (): MountHandle => {
    if (handle === null) throw new Error("@zettel/editor: call editor.mount(el) before editing");
    return handle;
  };

  const editor: Editor = {
    get agent() { return agent; },
    get doc() { return handle ? handle.getDoc() : seed; },
    mount(el) { handle = mount(el, seed, { agent }); rootEl = el; return editor; },
    type(text) { need().insertText(text); },
    bold() { need().toggleMark("bold"); },
    italic() { need().toggleMark("italic"); },
    link(url) { need().link(url); },
    toggleList() { need().toggleList(); },
    selectAll() {
      need();
      const el = rootEl!;
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection();
      if (!sel) throw new Error("@zettel/editor: no window Selection available");
      sel.removeAllRanges();
      sel.addRange(range);
    },
    undo() { need().undo(); },
    redo() { need().redo(); },
    subscribe(listener) { return need().subscribe(listener); },
    destroy() { handle?.destroy(); handle = null; },
  };
  return editor;
};
```

Note on `selectAll`: `selectNodeContents(rootEl)` yields a container-addressed selection `(rootEl, 0)..(rootEl, N)`; `mount`'s `resolveRange`/`domPointToOffset` descends container points (the nested-selection slice), so `toggleMark` sees the full-content range. If jsdom does not resolve the container-addressed range to the intended offsets (verify by running the Probe-1 test), narrow `selectAll` to select from the first text node's start to the last text node's end instead — do NOT weaken the probe's bold assertion.

- [ ] **Step 4: Export from the barrel** — update `packages/editor/src/index.ts`:

```ts
export { serialize, deserialize } from "./serialize.js";
export { createEditor, type Editor } from "./editor.js";
```

- [ ] **Step 5: Run to verify pass + full suite + typecheck**

Run: `npx vitest run packages/editor` → all green (serialize + editor).
Run: `npx vitest run --exclude 'packages/fuzz/**'` → all non-fuzz tests green.
Run: `npx tsc -b` → clean.

If the Probe-1 bold assertion fails because the container-addressed `selectAll` didn't resolve in jsdom, fix `selectAll` per the Step-3 note (text-node-precise range) — the probe assertion (a `<strong>` wraps "hello", `attributesAt` bold) is load-bearing and must not be weakened.

- [ ] **Step 6: Commit**

```bash
git add packages/editor/src/editor.ts packages/editor/src/index.ts packages/editor/src/editor.test.ts
git commit -m "feat(editor): createEditor() facade — zero-ceremony front door over mount; Probe 1 green (type/bold/undo/serialize/reload)"
```

---

### Task 4: Verdict

**Files:**
- Create: `docs/dx-probe-editor-facade-verdict.md`

- [ ] **Step 1: Write the verdict** — the front door shipped (createEditor: sumTree default, empty-paragraph seed, auto agent, one-line commands over a wrapped MountHandle; edit-before-mount throws); the one additive `MountHandle.insertText` (mirrors doMark, live-end fallback, one undo unit); serialization (`v:1` full-space JSON, grounded to round-trip materialize/project/run-count incl. tombstones; island-throw deferral); the Probe-1 result (type→bold→undo→bold→serialize→reload preserves content + marks — the "thirty lines" with no comments); real test numbers; and the deferrals (headless store refactor, island serialization, wire format, Probes 2/3, `@zettel/react`, undo-stack serialization). Note the fuzz-package 5s-timeout flakiness is pre-existing and unrelated (this slice touches no fuzz/model/projection code).

- [ ] **Step 2: Commit**

```bash
git add docs/dx-probe-editor-facade-verdict.md
git commit -m "docs(dx-probe-editor-facade): verdict — @zettel/editor front door + serialization; Probe 1 green"
```

---

## Self-Review

- **Spec coverage:** `insertText` primitive (Task 1), package + serialize/deserialize + island-throw (Task 2), createEditor + command sugar + selectAll + defaults/edit-before-mount/reload + Probe 1 (Task 3), deferrals in the verdict (Task 4). All spec sections mapped.
- **Placeholder scan:** none — `insertText`, `serialize`/`deserialize`, `createEditor`, and all test bodies are given verbatim; the island-fixture and container-selectAll notes are explicit fallbacks with "report/verify, don't weaken" instructions, not placeholders.
- **Type consistency:** `MountHandle.insertText(text: string): void`; `serialize(doc: Doc): string` / `deserialize(str: string): Doc`; `createEditor(opts?: { agent?: string; doc?: Doc }): Editor` with the `Editor` interface spelled out; `type()` → `insertText`, `bold()` → `toggleMark("bold")`, all delegations match the existing `MountHandle` signatures. `attributesAt(doc, offset)` used in the probe assertion as it exists in `@zettel/model`.
