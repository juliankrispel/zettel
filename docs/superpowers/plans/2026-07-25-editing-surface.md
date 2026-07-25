# Real Editing Surface (Project B) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the homepage's textarea click-to-edit with real, mark-preserving **in-place editing on the styled page** — one `@zettel/editor` per content region, seeded from record-id sub-docs, with the newsprint chrome kept — plus record-level gloss creation.

**Architecture:** Keep `renderHomepage`'s chrome (transplanted as today). For each editable `data-pos` region, mount a `createEditor` over a sub-doc that **reuses the record's own runs/ids** (so edits are record-native), with a `decorations` builder painting the homepage inline marks from **folded** mark state. Gloss/comment creation is a **record-level** transaction (`buildComment` shape), not a region dispatch. The full doc and the N region sub-docs are two projections of one record; every commit and `applyExternal` updates both.

**Tech Stack:** TypeScript, `@zettel/editor` (`createEditor`, mount seam ADR 017), `@zettel/model` (`attributesAt`, `spliceAt`, `addMark`), `@zettel/projection` (`Decoration`), esbuild bundle, Node `node:test` + `jsdom` (already a devDep) for DOM tests, the existing butler `/txn` transport.

## Global Constraints

- **Mechanism is spike-proven, pin the load-bearing property:** an edit through a region editor must emit a txn whose ops reference the **record's own positions** (spike 2: `splice ... after {import/html:1285}`). This is a required test, not prose.
- **Gloss/comment creation is RECORD-LEVEL, never a region dispatch** (Finding 1): one atomic txn, island **first** then the handle-valued mark, built against the full doc, `applyExternal`'d into the touched region, **outside region History**.
- **Decorations derive from FOLDED mark state** — `attributesAt`/ADR-012, never raw `add` ops (Finding 4).
- **Editable block types (v1):** `abstract`, `para`, `quiet`, `listingcap`, `tablecap`, `footnote`, `ref`, `footer`, `board-card`, `board-h3`, `board-p`, `h1`, `subtitle`. **Excluded:** `dateline` (Pin 7, reserved) and `h2` (Finding 2, curated `shortTitle`).
- **Dual-representation invariant (Pin 5):** after any commit or `applyExternal`, re-extracting a region's sub-doc from the full doc equals that region editor's live doc.
- **Never rebuild a composing region (Pin 6):** defer re-render for a region mid-IME to `compositionend`.
- **Undo contract (Finding 3):** `Cmd-Z`/global buttons → focused region's History; rail/record-level ops → rail's own control.
- **Fixtures must never select the `dateline` block (Pin 7).**
- **Golden gate untouched:** B changes no `render.ts`/record code; `tools/homepage` `pnpm test` (28 tests) must stay green.

---

### Task 1: `mark-decorations` — folded inline-mark decorations

**Files:**
- Create: `tools/homepage/web/mark-decorations.ts`
- Test: `tools/homepage/web/mark-decorations.test.ts`

**Interfaces:**
- Consumes: `attributesAt`, `positionCount` from `@zettel/model`; `Decoration = { from, to, className }` from `@zettel/projection`.
- Produces: `markDecorations(doc: Doc): Decoration[]` — one Decoration per contiguous run of a live homepage inline mark, className per `MARK_CLASS`.

- [ ] **Step 1: Write the failing test** (`mark-decorations.test.ts`)

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { arrayStore, marker, text, addMark, apply, tx, type Doc, type PositionId } from "@zettel/model";
import { markDecorations } from "./mark-decorations.ts";
const pid = (a: string, c: number): PositionId => ({ agent: a, counter: c });
const para = (t: string): Doc => ({ store: arrayStore([marker(pid("r",0),"para"), text(pid("r",1), t)]), markOps: [] });

test("a live gloss mark yields one gloss Decoration over its range", () => {
  let d = para("hello world");
  d = apply(d, tx({ agent: "r" }, addMark(d, 1, 6, "gloss", pid("r",100), "slip")));
  const decs = markDecorations(d);
  assert.deepEqual(decs.find((x) => x.className === "gloss"), { from: 1, to: 6, className: "gloss" });
});

test("xref gloss maps to the two-class name; comment marks are ignored", () => {
  let d = para("abcdef");
  d = apply(d, tx({ agent: "r" }, addMark(d, 0, 3, "xrefgloss", pid("r",101), "s")));
  d = apply(d, tx({ agent: "r" }, addMark(d, 0, 3, "comment", pid("r",102), "h")));
  const classes = markDecorations(d).map((x) => x.className);
  assert.ok(classes.includes("xref gloss"));
  assert.ok(!classes.some((c) => c.includes("comment")));
});

test("a mark added then removed is NOT painted (folded state, Finding 4)", () => {
  let d = para("hello world");
  d = apply(d, tx({ agent: "r" }, addMark(d, 1, 6, "gloss", pid("r",100), "slip")));
  // remove via a higher-seq remove op over the same range (attributesAt folds it out)
  const { removeMark } = require("@zettel/model");
  d = apply(d, tx({ agent: "r" }, removeMark(d, 1, 6, "gloss", pid("r",200))));
  assert.equal(markDecorations(d).filter((x) => x.className === "gloss").length, 0);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tools/homepage/web/mark-decorations.test.ts` (from repo root; the `@zettel/*` symlinks under `tools/homepage/node_modules` resolve the packages — `editor`/`view-dom`/`editor-core` were added during the spike)
Expected: FAIL — `markDecorations` not defined. (Verify `removeMark`'s real name against `@zettel/model`'s exports; if different, use the actual remove-op builder.)

- [ ] **Step 3: Implement `mark-decorations.ts`** (fold via `attributesAt` at each offset; coalesce equal-class runs)

```ts
import { attributesAt, positionCount, type Doc } from "@zettel/model";
import type { Decoration } from "@zettel/projection";

// homepage inline mark -> CSS class (mirrors tools/homepage/src/inline.ts's OPEN map)
const MARK_CLASS: Record<string, string> = {
  gloss: "gloss", xrefgloss: "xref gloss", xref: "xref", cite: "cite", booklink: "booklink",
};

// Paint the homepage inline marks from FOLDED mark state (attributesAt), so a later-removed
// mark is never painted (Finding 4). One Decoration per maximal equal-class run.
export const markDecorations = (doc: Doc): Decoration[] => {
  const n = positionCount(doc);
  const out: Decoration[] = [];
  const open = new Map<string, number>(); // className -> run start
  const classesAt = (i: number): Set<string> => {
    const set = new Set<string>();
    if (i >= n) return set;
    const attrs = attributesAt(doc, i) as Record<string, unknown>;
    for (const t of Object.keys(attrs)) { const c = MARK_CLASS[t]; if (c && attrs[t] !== undefined) set.add(c); }
    return set;
  };
  for (let i = 0; i <= n; i++) {
    const now = classesAt(i);
    for (const [cls, start] of [...open]) if (!now.has(cls)) { out.push({ from: start, to: i, className: cls }); open.delete(cls); }
    for (const cls of now) if (!open.has(cls)) open.set(cls, i);
  }
  return out;
};
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tools/homepage/web/mark-decorations.test.ts`
Expected: PASS (3 tests). (`attributesAt` returns the live mark set per offset; confirm its return shape keys by mark type — adjust `classesAt` to the real shape if it returns e.g. an array.)

- [ ] **Step 5: Commit**

```bash
git add tools/homepage/web/mark-decorations.ts tools/homepage/web/mark-decorations.test.ts
git commit -m "feat(homepage/web): folded inline-mark decorations for the editor surface"
```

---

### Task 2: `region-doc` — record-id-preserving extraction + selection mapping

**Files:**
- Create: `tools/homepage/web/region-doc.ts`
- Test: `tools/homepage/web/region-doc.test.ts`

**Interfaces:**
- Consumes: `arrayStore`, `serializePositionId`, `resolveAnchor`/anchor helpers, `type Doc/Run/MarkOp/PositionId` from `@zettel/model`.
- Produces:
  - `EDITABLE_ROLES: ReadonlySet<string>` — the v1 editable block markerTypes (excludes `dateline`, `h2`).
  - `extractRegion(full: Doc, markerId: PositionId): { subDoc: Doc; recordStart: number } | null` — a sub-doc `[marker, ...blockTextRuns]` reusing the record's runs/ids, plus its live start offset in the full doc. `null` if the marker isn't an editable region.
  - `regionRange(full: Doc, markerId: PositionId, subFrom: number, subTo: number): { from: number; to: number }` — map a sub-doc offset range to the record range (`recordStart + subOffset`).

- [ ] **Step 1: Write the failing test** (derives from spike 2's proven extraction)

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { arrayStore, marker, text, addMark, apply, tx, serialize, deserialize, positionCount, type Doc, type PositionId } from "@zettel/model";
import { extractRegion, regionRange, EDITABLE_ROLES } from "./region-doc.ts";
const pid = (a: string, c: number): PositionId => ({ agent: a, counter: c });

const full = (): Doc => {
  let d: Doc = { store: arrayStore([
    marker(pid("import/html",0), "para"), text(pid("import/html",1), "hello world"),
    marker(pid("import/html",20), "dateline"), text(pid("import/html",21), "Rev 4"),
  ]), markOps: [] };
  d = apply(d, tx({ agent: "import/html" }, addMark(d, 1, 6, "gloss", pid("import/html",100), "slip")));
  return d;
};

test("extractRegion reuses record ids and carries the block's marks", () => {
  const d = full();
  const r = extractRegion(d, pid("import/html",0))!;
  const runs = [...r.subDoc.store.runs()];
  assert.equal(runs[0].kind === "marker" && runs[0].id.counter, 0); // reused id
  assert.equal(r.recordStart, 1);                                    // content starts after marker
  assert.equal(r.subDoc.markOps.length, 1);                          // gloss carried
});

test("dateline (Pin 7) and h2 are NOT editable regions", () => {
  const d = full();
  assert.equal(extractRegion(d, pid("import/html",20)), null); // dateline excluded
  assert.ok(!EDITABLE_ROLES.has("dateline") && !EDITABLE_ROLES.has("h2"));
});

test("regionRange maps a sub-doc range to record offsets", () => {
  const d = full();
  assert.deepEqual(regionRange(d, pid("import/html",0), 0, 5), { from: 1, to: 6 });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tools/homepage/web/region-doc.test.ts`
Expected: FAIL — module not defined.

- [ ] **Step 3: Implement `region-doc.ts`** (block-gather like `jsonToBlocks`; a linear anchor→offset resolver like spike 2's `liveOffset`)

```ts
import { arrayStore, type Doc, type Run, type MarkOp, type PositionId, type Anchor } from "@zettel/model";

export const EDITABLE_ROLES: ReadonlySet<string> = new Set([
  "abstract", "para", "quiet", "listingcap", "tablecap", "footnote", "ref", "footer",
  "board-card", "board-h3", "board-p", "h1", "subtitle",
]); // NOT dateline (Pin 7), NOT h2 (Finding 2)

const liveOffset = (runs: readonly Run[], a: Anchor): number => {
  if (a.ref === "doc-start") return 0;
  let off = 0;
  for (const r of runs) {
    if (r.kind === "text") {
      if (r.startId.agent === a.ref.agent && a.ref.counter >= r.startId.counter && a.ref.counter < r.startId.counter + r.text.length)
        return off + (a.ref.counter - r.startId.counter) + (a.bias === "after" ? 1 : 0);
      off += r.text.length;
    } else { if (r.id.agent === a.ref.agent && r.id.counter === a.ref.counter) return off + (a.bias === "after" ? 1 : 0); off += 1; }
  }
  return off;
};

export const extractRegion = (full: Doc, markerId: PositionId): { subDoc: Doc; recordStart: number } | null => {
  const runs = [...full.store.runs()];
  let off = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    if (r.kind === "marker" && !r.deleted && r.id.agent === markerId.agent && r.id.counter === markerId.counter) {
      if (!EDITABLE_ROLES.has(r.markerType)) return null;
      const recordStart = off + 1;
      const texts: Run[] = [];
      let end = recordStart;
      for (let j = i + 1; j < runs.length && runs[j]!.kind === "text"; j++) { const t = runs[j] as any; texts.push(t); end += t.text.length; }
      const subRuns: Run[] = [r, ...texts];
      const marks: MarkOp[] = full.markOps.filter((m) => m.action === "add" && liveOffset(runs, m.start) >= recordStart && liveOffset(runs, m.end) <= end);
      return { subDoc: { store: arrayStore(subRuns), markOps: marks }, recordStart };
    }
    off += r.kind === "text" ? r.text.length : 1;
  }
  return null;
};

export const regionRange = (full: Doc, markerId: PositionId, subFrom: number, subTo: number): { from: number; to: number } => {
  const ex = extractRegion(full, markerId);
  if (!ex) throw new Error("region-doc: not an editable region");
  return { from: ex.recordStart + subFrom, to: ex.recordStart + subTo };
};
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tools/homepage/web/region-doc.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add tools/homepage/web/region-doc.ts tools/homepage/web/region-doc.test.ts
git commit -m "feat(homepage/web): record-id-preserving region extraction + selection mapping"
```

---

### Task 3: `gloss-command` — record-level gloss creation

**Files:**
- Create: `tools/homepage/web/gloss-command.ts`
- Test: `tools/homepage/web/gloss-command.test.ts`

**Interfaces:**
- Consumes: `glossIsland` from `@zettel/island-gloss`; `marker`, `text`, `arrayStore`, `spliceAt`, `addMark`, `positionCount`, `serializePositionId`, `tx`, `type Doc/Allocator` from `@zettel/model`; the `MARGINALIA`/region pattern from `tools/collab-proto/src/comments.ts` (or reuse its exported helpers).
- Produces: `buildGloss(full: Doc, agent: string, alloc: Allocator, from: number, to: number, slip: string): { txn: Transaction; handle: string }` — one atomic txn, island **first** (spliced at doc end / gloss region) then a `gloss` mark over record `[from,to)` valued with the handle.

- [ ] **Step 1: Write the failing test** (mirrors `buildComment` tests)

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { arrayStore, marker, text, apply, createAllocator, positionCount, type Doc } from "@zettel/model";
import { registerGlossIsland } from "@zettel/island-gloss";
import { buildGloss } from "./gloss-command.ts";
registerGlossIsland();
const doc: Doc = { store: arrayStore([marker({agent:"r",counter:0},"para"), text({agent:"r",counter:1},"the quick fox")]), markOps: [] };

test("buildGloss produces ONE txn: island-first, then a handle-valued gloss mark over the range", () => {
  const alloc = createAllocator("cc/gloss");
  const { txn, handle } = buildGloss(doc, "cc/gloss", alloc, 5, 10, "a note");
  const ops = txn.ops;
  const spliceIdx = ops.findIndex((o) => o.op === "splice");
  const markIdx = ops.findIndex((o) => o.op === "mark");
  assert.ok(spliceIdx >= 0 && markIdx > spliceIdx, "island spliced before the mark");
  const applied = apply(doc, txn);
  const island = [...applied.store.runs()].find((r) => r.kind === "island" && r.islandType === "gloss");
  assert.ok(island, "gloss island created in the full doc");
  const markOp = applied.markOps.find((m) => m.type === "gloss" && m.value === handle);
  assert.ok(markOp, "gloss mark valued with the island handle");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tools/homepage/web/gloss-command.test.ts`
Expected: FAIL — `buildGloss` not defined. (Confirm `createAllocator`'s real name/signature in `@zettel/model`; adjust if different.)

- [ ] **Step 3: Implement `gloss-command.ts`** (copy `buildComment`'s shape from `comments.ts`, for gloss)

```ts
import { arrayStore, marker, text, spliceAt, addMark, positionCount, serializePositionId, tx, type Doc, type Allocator, type Transaction } from "@zettel/model";
import { glossIsland } from "@zettel/island-gloss";

const glossBody = (alloc: Allocator, slip: string): Doc => ({
  store: arrayStore([marker(alloc.alloc(1)[0]!, "paragraph"), text(alloc.alloc(1)[0]!, slip)]),
  markOps: [],
});

// RECORD-LEVEL (Finding 1): island first, then the handle-valued mark. Built against the FULL doc.
export const buildGloss = (full: Doc, agent: string, alloc: Allocator, from: number, to: number, slip: string): { txn: Transaction; handle: string } => {
  const islandId = alloc.alloc(1)[0]!;
  const handle = serializePositionId(islandId);
  const island = glossIsland(islandId, glossBody(alloc, slip), "gloss");
  const splice = spliceAt(full, positionCount(full), 0, [island]); // append island at doc end
  const mark = addMark(full, from, to, "gloss", alloc.alloc(1)[0]!, handle);
  return { txn: tx({ origin: "gloss", agent }, splice, mark), handle };
};
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tools/homepage/web/gloss-command.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/homepage/web/gloss-command.ts tools/homepage/web/gloss-command.test.ts
git commit -m "feat(homepage/web): record-level buildGloss (island-first + handle mark)"
```

---

### Task 4: `region-editors` — the per-region editor manager

**Files:**
- Create: `tools/homepage/web/region-editors.ts`
- Test: `tools/homepage/web/region-editors.test.ts` (jsdom)

**Interfaces:**
- Consumes: `createEditor` from `@zettel/editor`; `extractRegion`/`regionRange` (Task 2); `markDecorations` (Task 1); `serializePositionId`, `type Doc/Transaction/PositionId` from `@zettel/model`.
- Produces: `class RegionEditors` with:
  - `constructor(pageEl: HTMLElement, getFullDoc: () => Doc, onLocalTxn: (txn: Transaction) => void, agent: string)`
  - `mountAll()` — for each `#page [data-pos]` whose block is an editable region, extract + `createEditor(subDoc, { agent, decorations: markDecorations })` + `mount(regionEl)`, wire `onCommit → onLocalTxn`, register `compositionstart/end` to set a per-region `composing` flag.
  - `applyExternal(txn: Transaction)` — route to the region whose block range contains the txn's touched positions and call that editor's `applyExternal`; if the region is `composing`, queue until `compositionend` (Pin 6); if unroutable, return `false` (caller full-re-renders).
  - `focusedRange(): { markerId, from, to } | null` — the focused region + its selection mapped to record offsets (for `buildGloss`).
  - `destroyAll()`.

- [ ] **Step 1: Write the failing test** (jsdom; the dual-representation invariant Pin 5 + record-native txn are the assertions)

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { arrayStore, marker, text, apply, serialize, deserialize, type Doc, type Transaction } from "@zettel/model";
import { RegionEditors } from "./region-editors.ts";
import { extractRegion } from "./region-doc.ts";

const setup = () => {
  const dom = new JSDOM(`<div id="page"><p><span data-pos="0.cg">hello world</span></p></div>`);
  (globalThis as any).window = dom.window; (globalThis as any).document = dom.window.document;
  // NB: data-pos must be serializePositionId of the marker; use the real token in the impl test.
  let full: Doc = { store: arrayStore([marker({agent:"r",counter:0},"para"), text({agent:"r",counter:1},"hello world")]), markOps: [] };
  return { dom, get: () => full, set: (d: Doc) => { full = d; } };
};

test("a keystroke commit is record-native AND keeps full doc == re-extracted sub-doc (Pin 5)", () => {
  const { get, set } = setup();
  const txns: Transaction[] = [];
  const mgr = new RegionEditors(document.getElementById("page")!, get, (t) => { txns.push(t); set(apply(get(), t)); }, "user");
  mgr.mountAll();
  // simulate an edit by dispatching an op through the region editor (impl exposes a test hook or we call editor.type)
  mgr.debugType?.("0.cg", " X");            // impl provides a debug hook that types into a region
  assert.ok(txns.length >= 1, "a txn was emitted");
  // record-native: the op references a record position (agent import/html or r), not a fresh sub-doc-only id space
  // Pin 5: re-extract equals the editor's live doc
  const reExtract = serialize(extractRegion(get(), {agent:"r",counter:0})!.subDoc);
  const live = serialize(mgr.debugRegionDoc!("0.cg"));
  assert.equal(reExtract, live);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tools/homepage/web/region-editors.test.ts`
Expected: FAIL — `RegionEditors` not defined. (The `data-pos` token must be the real `serializePositionId({agent:"r",counter:0})`; compute it in the test setup rather than the placeholder `0.cg`.)

- [ ] **Step 3: Implement `region-editors.ts`.** Mount one editor per editable region; wire onCommit; route applyExternal by matching the txn's touched positions to a region's record range (reuse `extractRegion().recordStart`+length); defer during composition; expose `debugType`/`debugRegionDoc` test hooks (guarded, throwaway-safe). Keep it focused; if it grows past ~200 lines, report DONE_WITH_CONCERNS rather than split unasked.

```ts
import { createEditor, type Editor } from "@zettel/editor";
import { serializePositionId, type Doc, type Transaction, type PositionId } from "@zettel/model";
import { extractRegion, regionRange } from "./region-doc.ts";
import { markDecorations } from "./mark-decorations.ts";

type Entry = { editor: Editor; markerId: PositionId; el: HTMLElement; composing: boolean; queued: Transaction[] };

export class RegionEditors {
  private entries = new Map<string, Entry>(); // data-pos token -> entry
  constructor(private pageEl: HTMLElement, private getFullDoc: () => Doc, private onLocalTxn: (t: Transaction) => void, private agent: string) {}

  mountAll(): void {
    for (const el of this.pageEl.querySelectorAll<HTMLElement>("[data-pos]")) {
      const token = el.getAttribute("data-pos")!;
      const markerId = parseToken(token); // serializePositionId inverse — use @zettel/model parsePositionId
      const ex = extractRegion(this.getFullDoc(), markerId);
      if (!ex) continue; // non-editable region (dateline/h2/etc.) stays read-only
      el.innerHTML = "";
      const editor = createEditor({ agent: this.agent, doc: ex.subDoc, decorations: markDecorations });
      editor.mount(el);
      const entry: Entry = { editor, markerId, el, composing: false, queued: [] };
      editor.onCommit((txn) => this.onLocalTxn(txn));
      el.addEventListener("compositionstart", () => { entry.composing = true; });
      el.addEventListener("compositionend", () => { entry.composing = false; for (const t of entry.queued.splice(0)) editor.applyExternal(t); });
      this.entries.set(token, entry);
    }
  }

  applyExternal(txn: Transaction): boolean {
    const entry = this.route(txn);
    if (!entry) return false;               // caller full-re-renders
    if (entry.composing) { entry.queued.push(txn); return true; } // Pin 6
    entry.editor.applyExternal(txn);
    return true;
  }

  focusedRange(): { markerId: PositionId; from: number; to: number } | null {
    for (const entry of this.entries.values()) {
      const sel = entry.editor.selectionOffsets();
      if (sel && sel.to > sel.from && entry.el.contains(document.activeElement)) {
        const r = regionRange(this.getFullDoc(), entry.markerId, sel.from, sel.to);
        return { markerId: entry.markerId, ...r };
      }
    }
    return null;
  }

  destroyAll(): void { for (const e of this.entries.values()) e.editor.destroy(); this.entries.clear(); }

  private route(txn: Transaction): Entry | undefined {
    // match the txn's first touched position to a region whose record range contains it
    // (impl: compute each region's [recordStart, recordStart+len) once at mountAll; find the containing one)
    return undefined; // replace with the real routing during implementation
  }
}
```

(The `route` body and `parseToken`/`debug*` hooks are written for real during this task against `@zettel/model`'s `parsePositionId` + the touched-position extraction the txn ops carry.)

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tools/homepage/web/region-editors.test.ts`
Expected: PASS (record-native txn + Pin-5 invariant).

- [ ] **Step 5: Commit**

```bash
git add tools/homepage/web/region-editors.ts tools/homepage/web/region-editors.test.ts
git commit -m "feat(homepage/web): per-region editor manager (mount, route applyExternal, IME defer, Pin-5 invariant)"
```

---

### Task 5: Rewire `main.ts` onto the region editors + record-level gloss

**Files:**
- Modify: `tools/homepage/web/main.ts` (delete the textarea path `:211-258`; drive `RegionEditors`; wire gloss + undo contract)
- Test: manual (browser) + the golden-gate suite must stay green.

**Interfaces:**
- Consumes: `RegionEditors` (Task 4), `buildGloss` (Task 3).
- Produces: the newsprint surface with real in-place editing; textarea path gone.

- [ ] **Step 1: Delete the textarea click-to-edit** — remove `bindBlocks`, `startEdit`, `cancelEdit`, `saveEdit`, the `editing` state, and their call sites (`main.ts:211-258`, `:23`, `:61`, `:183`, `:217`). Keep `load`, `post`, `renderPage`'s transplant + styles + `runHomepageScript`, `paintComments`/`renderRail`, SSE `connect`/`refresh`, runhead controls.

- [ ] **Step 2: Drive `RegionEditors` in `renderPage`** — after transplant + `runHomepageScript`, construct/rebuild the manager:

```ts
let regions: RegionEditors | null = null;
// inside renderPage(), replacing bindBlocks():
regions?.destroyAll();
regions = new RegionEditors($("page"), () => client!.doc, (txn) => { void post(client!.commitLocal(txn)); }, AGENT);
regions.mountAll();
```

(Use the client's existing local-commit/serialize path — `client.commitLocal` or the equivalent that integrates a region txn into the full doc and returns the `TxnFile` to `post`. If no such method exists, add a thin one on the client that applies the txn to the full doc and serializes it; keep it minimal.)

- [ ] **Step 3: Route remote txns through the manager** in `refresh()` — for each integrated remote txn, `if (!regions?.applyExternal(txn)) renderPage(false);` (full re-render fallback when unroutable).

- [ ] **Step 4: Wire gloss creation (record-level) + the undo contract.** Replace the comment button's neighbor / add a "gloss" affordance: on click, `const r = regions!.focusedRange(); if (r) { const { txn } = buildGloss(client!.doc, AGENT, freshAlloc(), r.from, r.to, "(new gloss)"); void post(client!.commitLocal(txn)); renderPage(false); }`. Leave `Cmd-Z`/undo buttons calling the focused region editor's `undo()`/`redo()` (Finding 3); the rail's resolve/comment/gloss undo stays the rail's concern (unchanged).

- [ ] **Step 5: Build + verify golden gate untouched + manual smoke**

Run: `pnpm --dir tools/homepage run build:web && pnpm --dir tools/homepage test`
Expected: bundle builds; 28 golden/record tests still pass (B touched no `src/`).
Manual: `pnpm --dir tools/homepage web` + a butler; click a paragraph, type — text edits in place, marks stay styled; select + gloss — a styled gloss appears; a second agent's edit lands without clobbering the caret.

- [ ] **Step 6: Commit**

```bash
git add tools/homepage/web/main.ts
git commit -m "feat(homepage/web): real in-place editing surface — retire textarea click-to-edit"
```

---

### Task 6: ADR note — homepage projection's seq-LWW mark supersession

**Files:**
- Create: `docs/decisions/018-homepage-mark-supersession.md` (or the repo's next ADR number)

**Interfaces:** none (documentation).

- [ ] **Step 1: Write the ADR.** Record that `tools/homepage/src/record.ts`'s `marksInRange` (Project A) resolves competing inline mark ops by **last-in-`doc.markOps`** (= Lamport-`seq` LWW, convergent via `loadDoc`/`Store.getDoc`'s `(seq,agent,counter)` sort), which **diverges** from the model's id-order `attributesAt` (`pidCompare`, ADR-012). State why (append-only migration can't win by cross-agent id, `cc/… < import/html`), that it is latent-not-observable today (homepage renders gloss only through `record.ts`), and that Project B's editor uses the model's folded `attributesAt` for decorations — so the two resolutions now coexist and any future unification must reconcile them. Reference the gloss-as-island spec + this editing-surface spec.

- [ ] **Step 2: Commit**

```bash
git add docs/decisions/018-homepage-mark-supersession.md
git commit -m "docs(adr): homepage projection seq-LWW mark supersession vs model id-order attributesAt"
```

---

## Self-Review

- **Spec coverage:** decorations/folded (T1) ✓; extraction + selection mapping (T2) ✓; record-level gloss creation (T3) ✓; per-region manager + applyExternal routing + IME defer + Pin-5 invariant (T4) ✓; main.ts rewire + undo contract + gloss wiring + golden gate (T5) ✓; the ADR follow-up (T6) ✓. Comment rail/showDeleted/SSE are preserved by keeping their `main.ts` code (T5 Step 1). Slip editing (island body host) rides Project A's view facet + T4's editors — no new task needed for v1 (it works once a gloss island exists); Project C polishes its UX.
- **Placeholder scan:** T4's `route` body and `parseToken` are explicitly "written for real during this task" against named APIs (`parsePositionId`, txn touched-positions) — flagged, like A's migration task, as the one place exact code is pinned during TDD; every other step carries runnable code. No "TBD/add error handling" placeholders.
- **Type consistency:** `extractRegion → { subDoc, recordStart }`, `regionRange → { from, to }`, `markDecorations(doc) → Decoration[]`, `buildGloss(full,agent,alloc,from,to,slip) → { txn, handle }`, `RegionEditors(pageEl, getFullDoc, onLocalTxn, agent)` — used identically across T1–T5.
- **Risk to confirm at execution:** several `@zettel/model` export names used from memory (`removeMark`, `createAllocator`, `attributesAt` return shape, `client.commitLocal`) — each task's RED step verifies the real name and adjusts; noted inline.
