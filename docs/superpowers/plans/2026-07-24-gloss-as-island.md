# Gloss-as-island (Project A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Migrate the homepage's gloss slips from string-valued inline marks to model **islands** (slip text as real positions), keeping the publish golden gate byte-identical — the foundation that later makes slips editable and commentable.

**Architecture:** A new `@zettel/island-gloss` package (one editable `body` slot + a `variant` prop, mirroring `@zettel/island-figure`). The homepage's bespoke HTML round-trip learns gloss islands: `record.ts` resolves a gloss mark's **handle** → the island's `body` slot text at read time, and creates the island + handle at build time. `inline.ts` is untouched (still deals in slip text). An append-only migration transaction converts the 23 live slips, minting slip positions in a `cc/` id space so the `import/html` ids (and existing comment threads) survive.

**Tech Stack:** TypeScript, `@zettel/model` + `@zettel/projection` + `@zettel/view-dom` (the `defineIsland*` seam), Node's `node:test` runner (homepage tool) + vitest (packages), tsx loader, pnpm workspace.

## Global Constraints

- **Golden gate is sacred:** `renderHomepage(extract(index.html)) === index.html` (normalized) must stay green. `tools/homepage/test/golden.test.ts`. Run after every task that touches the round-trip.
- **`inline.ts` stays slip-text-native:** the handle↔text transform lives in `record.ts`, never in `extractInline`/`renderInline`. Minimizes golden-gate surface.
- **Migration is append-only + `import/html`-preserving:** never rewrite `base.json`; never mint into the `import/html` counter space; the migration agent id is `cc/gloss-migrate`, counters from 0.
- **Mirror figure exactly:** `@zettel/island-gloss` copies `packages/island-figure/src/index.ts`'s three-facet structure and its Pin-1 import discipline (only public `@zettel/model` / `@zettel/projection` / `@zettel/view-dom/island-registry` seams; carry `/// <reference lib="dom" />`).
- **Island type string:** `"gloss"`. Slot id: `"body"`. Prop: `variant: "gloss" | "xrefgloss"`.
- **Package manager:** `pnpm`. New package needs `tools/*` symlink parity is N/A (it's a `packages/*` workspace member — pnpm links it automatically after `pnpm install`).

---

### Task 1: `@zettel/island-gloss` — package scaffold + model & projection facets

**Files:**
- Create: `packages/island-gloss/package.json`
- Create: `packages/island-gloss/tsconfig.json`
- Create: `packages/island-gloss/src/index.ts`
- Test: `packages/island-gloss/src/index.test.ts`

**Interfaces:**
- Consumes: `island()` fixture pattern (`{ kind:"island", id, islandType, props, slots }`), `defineIslandModel`/`defineIslandProjection` from `@zettel/model`/`@zettel/projection`, `arrayStore`.
- Produces: `glossIsland(id: PositionId, body: Doc, variant: "gloss"|"xrefgloss"): IslandRun`; `GlossProps { variant: "gloss"|"xrefgloss" }`; `registerGlossIsland(): void` (registers model+projection now, view added in Task 2). Exported package `@zettel/island-gloss`.

- [ ] **Step 1: Scaffold `package.json`** (copy figure's, rename)

```json
{
  "name": "@zettel/island-gloss",
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "dependencies": {
    "@zettel/model": "workspace:*",
    "@zettel/projection": "workspace:*",
    "@zettel/view-dom": "workspace:*"
  }
}
```

- [ ] **Step 2: Scaffold `tsconfig.json`** — copy `packages/island-figure/tsconfig.json` verbatim (same compiler settings; no path edits needed).

- [ ] **Step 3: `pnpm install`** so the workspace links the new package.

Run: `pnpm install`
Expected: `+ @zettel/island-gloss` linked; no errors.

- [ ] **Step 4: Write the failing test** (`src/index.test.ts`) — model facet is identity, projection exposes the one live `body` slot, variant survives.

```ts
import { describe, test, expect } from "vitest";
import { arrayStore, deserialize, serialize, getIslandModel, type Doc, type PositionId } from "@zettel/model";
import { getIslandProjection } from "@zettel/projection";
import { glossIsland, registerGlossIsland } from "./index.ts";

registerGlossIsland();
const pid = (agent: string, counter: number): PositionId => ({ agent, counter });
const bodyDoc = (text: string): Doc => ({
  store: arrayStore([
    { kind: "marker", id: pid("cc", 0), markerType: "paragraph", attrs: {} },
    { kind: "text", startId: pid("cc", 1), text, attrs: {} },
  ]),
  markOps: [],
});

describe("gloss island — model facet", () => {
  test("applyChange is identity (no structural op vocabulary)", () => {
    const isl = glossIsland(pid("cc", 10), bodyDoc("slip"), "gloss");
    const facet = getIslandModel("gloss")!;
    expect(facet.applyChange(isl, { kind: "noop" })).toEqual(isl);
  });
  test("variant prop round-trips through serialize/deserialize", () => {
    const isl = glossIsland(pid("cc", 10), bodyDoc("slip"), "xrefgloss");
    const doc: Doc = { store: arrayStore([isl]), markOps: [] };
    const back = deserialize(serialize(doc));
    const run = [...back.store.runs()].find((r) => r.kind === "island")!;
    expect((run as any).props.variant).toBe("xrefgloss");
  });
});

describe("gloss island — projection facet", () => {
  test("body is the single live slot; no corrections", () => {
    const isl = glossIsland(pid("cc", 10), bodyDoc("slip"), "gloss");
    const facet = getIslandProjection("gloss")!;
    expect(facet.liveSlots(isl).map((s) => s.slotId)).toEqual(["body"]);
    expect(facet.corrections(isl)).toEqual([]);
  });
});
```

- [ ] **Step 5: Run test to verify it fails**

Run: `pnpm exec vitest run packages/island-gloss`
Expected: FAIL — `glossIsland`/`registerGlossIsland` not exported.

- [ ] **Step 6: Implement `src/index.ts`** (model + projection facets; view facet is Task 2). Copy figure's structure, single `body` slot, `variant` prop.

```ts
/// <reference lib="dom" />
import { arrayStore, defineIslandModel } from "@zettel/model";
import type { PositionId, SlotId, Doc, IslandRun } from "@zettel/model";
import { defineIslandProjection } from "@zettel/projection";
import type { IslandNode, ProjTree, Repair } from "@zettel/projection";

const BODY: SlotId = "body";

export interface GlossProps { readonly variant: "gloss" | "xrefgloss" }

export const glossIsland = (id: PositionId, body: Doc, variant: "gloss" | "xrefgloss"): IslandRun => ({
  kind: "island", id, islandType: "gloss", props: { variant }, slots: { [BODY]: body },
});

const emptyDoc = (): Doc => ({ store: arrayStore([]), markOps: [] });
const bodyDoc = (island: IslandRun): Doc => island.slots[BODY] ?? emptyDoc();

const projectGloss = (island: IslandRun, projectSlot: (d: Doc) => ProjTree): IslandNode => ({
  kind: "island", id: island.id, islandType: island.islandType, props: island.props,
  slots: { [BODY]: projectSlot(bodyDoc(island)) },
});

const liveGlossSlots = (island: IslandRun): { slotId: string; slotDoc: Doc }[] => [
  { slotId: BODY, slotDoc: bodyDoc(island) },
];

export const registerGlossIsland = (): void => {
  defineIslandModel("gloss", { applyChange: (island) => island, fieldTouches: {} });
  defineIslandProjection("gloss", {
    project: (island, projectSlot) => projectGloss(island, projectSlot),
    liveSlots: (island) => liveGlossSlots(island),
    corrections: (): Repair[] => [],
  });
};
```

- [ ] **Step 7: Run test to verify it passes**

Run: `pnpm exec vitest run packages/island-gloss`
Expected: PASS (3 tests).

- [ ] **Step 8: Commit**

```bash
git add packages/island-gloss pnpm-lock.yaml
git commit -m "feat(island-gloss): package + model & projection facets (one body slot, variant prop)"
```

---

### Task 2: `@zettel/island-gloss` — view facet (render + host discovery)

**Files:**
- Modify: `packages/island-gloss/src/index.ts` (add view facet + register it)
- Test: `packages/island-gloss/src/index.test.ts` (add view describe block)

**Interfaces:**
- Consumes: `defineIslandView`, `IslandRenderCtx` from `@zettel/view-dom/island-registry` (figure's exact imports).
- Produces: view facet registered under `"gloss"` with `render` + `binding.enumerateHosts`; the rendered element carries `data-z-island` and one editable `data-z-slot="<islandZid>|body"` host. (Written now; **not mounted** in Project A — Projects B/C consume it.)

- [ ] **Step 1: Write the failing test** (append to `src/index.test.ts`)

```ts
import { getIslandView } from "@zettel/view-dom/island-registry";
// (uses the same registerGlossIsland() already called at top of file)

describe("gloss island — view facet", () => {
  const ctx = { zid: (id: PositionId) => `${id.agent}:${id.counter}`,
    renderBlock: () => document.createElement("span"), newOffsetMap: () => ({}) } as any;
  test("render emits one data-z-island and one editable body host", () => {
    const node = { kind: "island", id: pid("cc", 10), islandType: "gloss",
      props: { variant: "gloss" }, slots: { body: { children: [] } } } as any;
    const el = getIslandView("gloss")!.render(node, ctx);
    expect(el.getAttribute("data-z-island")).toBe("cc:10");
    const host = el.querySelector("[data-z-slot]")!;
    expect(host.getAttribute("data-z-slot")).toBe("cc:10|body");
    expect(host.getAttribute("contenteditable")).toBe("true");
  });
  test("enumerateHosts strict-parses its own 2-part key, rejects foreign keys", () => {
    const node = { kind: "island", id: pid("cc", 10), islandType: "gloss",
      props: { variant: "gloss" }, slots: { body: { children: [] } } } as any;
    const el = getIslandView("gloss")!.render(node, ctx);
    const foreign = document.createElement("td"); foreign.setAttribute("data-z-slot", "t:1|r:2|c:3"); el.appendChild(foreign);
    const hosts = getIslandView("gloss")!.binding!.enumerateHosts(el, pid("cc", 10));
    expect(hosts).toHaveLength(1);
    expect(hosts[0].slotPath).toEqual([{ islandId: pid("cc", 10), slotId: "body" }]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run packages/island-gloss`
Expected: FAIL — no view facet registered for `"gloss"`.

- [ ] **Step 3: Add the view facet to `src/index.ts`** (mirror figure's `renderFigure`/`enumerateFigureHosts`, single slot).

```ts
// add imports at top:
import { defineIslandView } from "@zettel/view-dom/island-registry";
import type { IslandRenderCtx } from "@zettel/view-dom/island-registry";
import type { Path } from "@zettel/model";

const renderSlot = (parent: HTMLElement, tree: ProjTree | undefined, ctx: IslandRenderCtx): void => {
  const map = ctx.newOffsetMap();
  if (tree) for (const child of tree.children) parent.appendChild(ctx.renderBlock(child, map));
};

const renderGloss = (node: IslandNode, ctx: IslandRenderCtx): HTMLElement => {
  const el = document.createElement("span");
  const islandZid = ctx.zid(node.id);
  el.className = (node.props as GlossProps).variant === "xrefgloss" ? "xref gloss" : "gloss";
  el.setAttribute("data-z-island", islandZid);
  el.setAttribute("contenteditable", "false");
  const bodyHost = document.createElement("span");
  bodyHost.setAttribute("contenteditable", "true");
  bodyHost.setAttribute("data-z-slot", `${islandZid}|${BODY}`);
  renderSlot(bodyHost, node.slots[BODY], ctx);
  el.appendChild(bodyHost);
  return el;
};

const enumerateGlossHosts = (islandEl: HTMLElement, islandId: PositionId): { host: HTMLElement; slotPath: Path }[] => {
  const islandZid = `${islandId.agent}:${islandId.counter}`;
  const out: { host: HTMLElement; slotPath: Path }[] = [];
  for (const el of islandEl.querySelectorAll<HTMLElement>("[data-z-slot]")) {
    const key = el.getAttribute("data-z-slot");
    if (key === null) continue;
    const parts = key.split("|");
    if (parts.length !== 2 || parts[0] !== islandZid || parts[1] !== BODY) continue;
    out.push({ host: el, slotPath: [{ islandId, slotId: BODY }] });
  }
  return out;
};

// inside registerGlossIsland(), add:
  defineIslandView("gloss", {
    render: (node, ctx) => renderGloss(node, ctx),
    binding: { enumerateHosts: (islandEl, islandId) => enumerateGlossHosts(islandEl, islandId) },
  });
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run packages/island-gloss`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/island-gloss/src/index.ts packages/island-gloss/src/index.test.ts
git commit -m "feat(island-gloss): view facet — pinnable card render + single body host discovery"
```

---

### Task 3: Render path — resolve gloss island handle → `data-g`

**Files:**
- Modify: `tools/homepage/src/record.ts` (`jsonToBlocks` — index gloss islands, resolve gloss mark handles to slip text)
- Test: `tools/homepage/test/gloss-island.test.ts` (new)

**Interfaces:**
- Consumes: `glossIsland`/`registerGlossIsland` from `@zettel/island-gloss`; `serializePositionId` from `@zettel/model`.
- Produces: `jsonToBlocks(json)` now returns gloss/xrefgloss `Mark`s whose `value` is the **resolved slip text** (read from the referenced gloss island's `body` slot). Adds a module-private `glossSlipByHandle(runs)` map builder. Handle = `serializePositionId(islandId)`.

- [ ] **Step 1: Write the failing test** (`tools/homepage/test/gloss-island.test.ts`) — a hand-built record with a gloss island + a gloss mark whose value is the island handle renders `data-g` with the decoded-then-re-encoded slip text, entities included.

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { arrayStore, serialize, serializePositionId, anchorAt, type Doc } from "@zettel/model";
import { registerGlossIsland, glossIsland } from "@zettel/island-gloss";
import { jsonToBlocks, renderInline } from "../src/record.ts";

registerGlossIsland();
const pid = (a: string, c: number) => ({ agent: a, counter: c });

test("gloss island slip text (with entities) resolves into data-g via the handle mark", () => {
  const islandId = pid("cc", 100);
  const handle = serializePositionId(islandId);
  const slip = "it's <b> & “quoted”"; // exercises ' < & and a unicode quote
  const body: Doc = { store: arrayStore([
    { kind: "marker", id: pid("cc", 101), markerType: "paragraph", attrs: {} },
    { kind: "text", startId: pid("cc", 102), text: slip, attrs: {} },
  ]), markOps: [] };

  // a para block "abc", a gloss mark over "b" whose value = the island handle, then the gloss island
  const runs = [
    { kind: "marker", id: pid("import/html", 0), markerType: "para", attrs: { holeKey: 0 } },
    { kind: "text", startId: pid("import/html", 1), text: "abc", attrs: {} },
    glossIsland(islandId, body, "gloss"),
  ];
  const docNoMarks: Doc = { store: arrayStore(runs), markOps: [] };
  const markOp = { id: pid("import/html", 50), type: "gloss", action: "add",
    start: anchorAt(docNoMarks, 2, "before"), end: anchorAt(docNoMarks, 3, "after"), value: handle };
  const json = serialize({ store: arrayStore(runs), markOps: [markOp] });

  const blocks = jsonToBlocks(json);
  const para = blocks.find((b) => b.role === "para")!;
  const html = renderInline(para.inline);
  assert.match(html, /data-g="it&#39;s &lt;b&gt; &amp; “quoted”"/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tools/homepage && node --import tsx --test test/gloss-island.test.ts`
Expected: FAIL — the gloss mark's value is still the raw handle (or the island is skipped), so `data-g` is wrong.

- [ ] **Step 3: Implement handle resolution in `record.ts`.** In `jsonToBlocks`, before the block walk, build a handle→slip-text map from island runs; in `marksInRange`, when a gloss/xrefgloss mark op's `value` is a handle, replace it with the resolved slip text.

```ts
// add near the top of jsonToBlocks, after `const runs = [...doc.store.runs()];`
const GLOSS_TYPES = new Set(["gloss", "xrefgloss"]);
const slipByHandle = new Map<string, string>();
for (const r of runs) {
  if (r.kind !== "island" || r.islandType !== "gloss") continue;
  const body = r.slots?.["body"];
  let text = "";
  if (body) for (const br of body.store.runs()) if (br.kind === "text") text += br.text;
  slipByHandle.set(serializePositionId(r.id), text);
}
```

```ts
// in marksInRange, replace the value-branch push with handle resolution for gloss types:
if (s >= from && e <= to && e > s) {
  const isGloss = GLOSS_TYPES.has(op.type);
  const value = op.value === undefined ? undefined
    : isGloss ? (slipByHandle.get(String(op.value)) ?? String(op.value)) : String(op.value);
  res.push(value === undefined
    ? { type: op.type as Mark["type"], from: s - from, to: e - from }
    : { type: op.type as Mark["type"], from: s - from, to: e - from, value });
}
```

Add `import { serializePositionId } from "@zettel/model";` to `record.ts`'s import list.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd tools/homepage && node --import tsx --test test/gloss-island.test.ts`
Expected: PASS.

- [ ] **Step 5: Confirm the offset walk still skips island runs cleanly** (an island counts as 1 offset; `jsonToBlocks`'s existing `runStart` loop already does `+= 1` for non-text). Run the full homepage suite:

Run: `cd tools/homepage && pnpm test`
Expected: the 18 existing tests still pass (islands don't yet appear in the shipped record, so golden is unaffected here).

- [ ] **Step 6: Commit**

```bash
git add tools/homepage/src/record.ts tools/homepage/test/gloss-island.test.ts
git commit -m "feat(homepage): render resolves gloss island handle -> slip text into data-g"
```

---

### Task 4: Build path — `blocksToJson` emits gloss islands + handle marks

**Files:**
- Modify: `tools/homepage/src/record.ts` (`blocksToJson` — turn gloss/xrefgloss marks into island + handle)
- Test: `tools/homepage/test/gloss-island.test.ts` (add build-side round-trip)

**Interfaces:**
- Consumes: `glossIsland` from `@zettel/island-gloss`; `blocksToJson(blocks)`, `extractInline` from `../src/inline.ts`.
- Produces: `blocksToJson` output where each gloss/xrefgloss inline mark is stored as `value = serializePositionId(islandId)` and a matching `gloss` island run (with `variant`) is appended after all content blocks; the slip text lives in that island's `body` slot. `extract → blocksToJson → jsonToBlocks → renderInline` reproduces the original `data-g`.

- [ ] **Step 1: Write the failing test** (append to `tools/homepage/test/gloss-island.test.ts`)

```ts
import { extractInline } from "../src/inline.ts";
import { blocksToJson } from "../src/record.ts";

test("build: a gloss mark becomes an island + handle, round-tripping data-g", () => {
  const html = `a<span class="gloss" data-g="slip &amp; text">b</span>c`;
  const inline = extractInline(html);
  const json = blocksToJson([{ role: "para", attrs: { holeKey: 0 }, inline }]);
  // one gloss island now exists in the store (import `deserialize` from @zettel/model)
  const islands = [...deserialize(json).store.runs()].filter((r) => r.kind === "island" && r.islandType === "gloss");
  assert.equal(islands.length, 1);
  // round-trip: rendering the rebuilt record reproduces the original inner HTML
  const blocks = jsonToBlocks(json);
  assert.equal(renderInline(blocks[0]!.inline), html);
});

test("build: xref gloss preserves its variant class", () => {
  const html = `<span class="xref gloss" data-g="x">y</span>`;
  const json = blocksToJson([{ role: "para", attrs: { holeKey: 0 }, inline: extractInline(html) }]);
  assert.equal(renderInline(jsonToBlocks(json)[0]!.inline), html);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tools/homepage && node --import tsx --test test/gloss-island.test.ts`
Expected: FAIL — `blocksToJson` still stores the slip string as the mark value; no island created.

- [ ] **Step 3: Implement gloss-island emission in `blocksToJson`.** After building content-block runs and before/while building `markOps`, for each pending gloss/xrefgloss mark: mint an island id + body positions, build the island run, append it to `runs`, and set the mark op's `value` to the island handle.

```ts
// inside blocksToJson, replace the markOps build so gloss marks create islands.
// after the block loop that fills `runs`/`positions`/`pending`, before `docNoMarks`:
const glossIslands: Run[] = [];
const handleFor = new Map<Mark, string>();
for (const { mark } of pending) {
  if (mark.type !== "gloss" && mark.type !== "xrefgloss") continue;
  const islandId = id();                    // import/html space in build/extract (ids irrelevant to golden)
  const mId = id(), tId = id();
  for (let k = 1; k < (mark.value ?? "").length; k++) id(); // reserve body text counters
  const body: Doc = { store: arrayStore([
    { kind: "marker", id: mId, markerType: "paragraph", attrs: {} },
    ...((mark.value ?? "").length ? [{ kind: "text", startId: tId, text: mark.value!, attrs: {} } as Run] : []),
  ]), markOps: [] };
  glossIslands.push(glossIsland(islandId, body, mark.type));
  handleFor.set(mark, serializePositionId(islandId));
}
const allRuns = [...runs, ...glossIslands];
```

```ts
// build anchors over `allRuns` so island positions are addressable, and set gloss mark value = handle:
const docNoMarks: Doc = { store: arrayStore(allRuns), markOps: [] };
const anchor = (offset: number, bias: "before" | "after"): Anchor => anchorAt(docNoMarks, offset, bias);
const markOps: MarkOp[] = pending.map(({ from, to, mark }) => {
  const value = handleFor.get(mark) ?? mark.value;
  const base = { id: id(), type: mark.type, action: "add" as const, start: anchor(from, "before"), end: anchor(to, "after") };
  return value === undefined ? base : { ...base, value };
});
return serialize({ store: arrayStore(allRuns), markOps });
```

Add `glossIsland` to the `@zettel/island-gloss` import and ensure `arrayStore`, `Run`, `Doc`, `Anchor` are imported (they already are).

- [ ] **Step 4: Run test to verify it passes**

Run: `cd tools/homepage && node --import tsx --test test/gloss-island.test.ts`
Expected: PASS (all 4 gloss-island tests).

- [ ] **Step 5: Commit**

```bash
git add tools/homepage/src/record.ts tools/homepage/test/gloss-island.test.ts
git commit -m "feat(homepage): blocksToJson emits gloss islands + handle marks (slip text in body slot)"
```

---

### Task 5: Golden gate through the island representation

**Files:**
- Modify: `tools/homepage/src/extract.ts` and/or `tools/homepage/src/render.ts` only if the round-trip needs registration wiring (call `registerGlossIsland()` where `registerCommentIsland()` is called, if any; else register in the golden test setup).
- Test: `tools/homepage/test/golden.test.ts` (unchanged assertion; may add a setup import), `tools/homepage/test/inline.test.ts` (sub-gate "23 gloss marks survive" — update expectation to "23 gloss islands").

**Interfaces:**
- Consumes: everything from Tasks 3–4.
- Produces: `renderHomepage(extract(index.html)) === index.html` holding through islands; the "23 gloss" sub-gate re-expressed against islands.

- [ ] **Step 1: Run the golden gate to see current state**

Run: `cd tools/homepage && node --import tsx --test test/golden.test.ts test/inline.test.ts`
Expected: golden gate PASSES (extract still produces marks unless extract calls the new build path). If the shipped `extract`→`blocksToJson` path now creates islands, confirm byte-identity holds; if a sub-gate counts "23 gloss marks", it will FAIL and needs re-expression.

- [ ] **Step 2: Ensure `registerGlossIsland()` is called on the round-trip path.** Add to `tools/homepage/test/golden.test.ts` setup (top of file):

```ts
import { registerGlossIsland } from "@zettel/island-gloss";
registerGlossIsland();
```

- [ ] **Step 3: Re-express the "23 gloss" sub-gate** in `test/inline.test.ts` from counting gloss *marks* to counting gloss *islands*:

```ts
// was: assert 23 gloss marks in the record
// now: 23 gloss islands, each body slot non-empty; 21 variant "gloss" + 2 "xrefgloss"
const islands = [...deserialize(record).store.runs()].filter((r) => r.kind === "island" && r.islandType === "gloss");
assert.equal(islands.length, 23);
assert.equal(islands.filter((r) => (r as any).props.variant === "xrefgloss").length, 2);
```

- [ ] **Step 4: Run the golden gate + sub-gates to verify green**

Run: `cd tools/homepage && node --import tsx --test test/golden.test.ts test/inline.test.ts`
Expected: PASS — byte-identity holds; 23 gloss islands; 2 xrefgloss.

- [ ] **Step 5: Run the whole homepage suite**

Run: `cd tools/homepage && pnpm test`
Expected: 18+ tests pass (adjust any other gloss-mark-counting sub-gate the same way; re-express, do not delete coverage).

- [ ] **Step 6: Commit**

```bash
git add tools/homepage/src tools/homepage/test
git commit -m "test(homepage): golden gate + sub-gates hold through gloss-island representation"
```

---

### Task 6: Register the gloss island in every record consumer

**Files:**
- Modify: `tools/zettel-cli/src/index.ts` (call `registerGlossIsland()` beside `registerCommentIsland()`; add `@zettel/island-gloss` symlink)
- Modify: `tools/homepage/web/main.ts` (call `registerGlossIsland()` beside `registerCommentIsland()`)
- Modify: `tools/collab-proto` butler/serve path only if it deserializes+projects (check `tools/collab-proto/src`); otherwise skip.
- Test: `tools/zettel-cli` existing test suite (must still read the record); a new assertion that `zettel read` on a fixture containing a gloss island projects without error.

**Interfaces:**
- Consumes: `registerGlossIsland` from `@zettel/island-gloss`.
- Produces: every deserialize+project consumer of the live record recognizes `"gloss"` islands (so the post-migration record loads everywhere).

- [ ] **Step 1: Add the tools symlinks** so the non-workspace `tools/*` resolve the new package (parity with existing `@zettel/*` links).

```bash
for t in zettel-cli homepage collab-proto; do
  ln -sfn ../../../../packages/island-gloss "tools/$t/node_modules/@zettel/island-gloss"
done
```

- [ ] **Step 2: Write the failing test** (`tools/zettel-cli`) — reading a record with a gloss island must not throw and must surface the slip text. Add to the CLI's test harness a tmp-dir fixture whose `base.json` contains a gloss island, then run `read`.

Run: `cd tools/zettel-cli && node --import tsx --test test/*.test.ts`
Expected: initially FAIL (unregistered island type projects to a fallback / errors) — capture the actual failure.

- [ ] **Step 3: Register in the CLI** — `tools/zettel-cli/src/index.ts`, beside `registerCommentIsland();`:

```ts
import { registerGlossIsland } from "@zettel/island-gloss";
registerCommentIsland();
registerGlossIsland();
```

- [ ] **Step 4: Register in the editor** — `tools/homepage/web/main.ts`, beside `registerCommentIsland();`:

```ts
import { registerGlossIsland } from "@zettel/island-gloss";
registerCommentIsland();
registerGlossIsland();
```

- [ ] **Step 5: Run CLI tests to verify pass**

Run: `cd tools/zettel-cli && node --import tsx --test test/*.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli tools/homepage/web/main.ts
git commit -m "feat(consumers): register gloss island in cli + editor so the migrated record loads everywhere"
```

---

### Task 7: Append-only migration of the 23 live slips

**Files:**
- Create: `tools/homepage/scripts/migrate-gloss-to-island.ts` (one-shot generator; reads a doc dir, writes one append-only txn)
- Test: `tools/homepage/test/gloss-migration.test.ts` (new)

**Interfaces:**
- Consumes: `loadDoc`/`readDir`-style directory read (mirror `tools/zettel-cli/src/index.ts`'s `readDir`), `@zettel/model` splice + mark ops, `glossIsland`. Migration agent id `"cc/gloss-migrate"`, counters from 0.
- Produces: a script that, given `<dir>`, writes `txns/cc/gloss-migrate.<range>.json` converting every string-valued gloss/xrefgloss mark into `gloss` island + handle mark; `import/html` ids untouched. A verification test asserting the projected reading + `data-g` output is unchanged pre/post and every prior comment thread still resolves.

- [ ] **Step 1: Write the failing verification test** (`tools/homepage/test/gloss-migration.test.ts`) — build a small doc dir (base with a gloss mark + one comment thread), run the migration in-process, assert: (a) the reading text is unchanged, (b) the record now has a gloss island and the mark value is its handle, (c) the pre-existing thread still resolves to its anchor text.

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { migrateGlossToIsland } from "../scripts/migrate-gloss-to-island.ts";
// build tmp dir helpers analogous to zettel-cli's test harness; assert reading equality + island present + thread intact
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tools/homepage && node --import tsx --test test/gloss-migration.test.ts`
Expected: FAIL — `migrateGlossToIsland` not defined.

- [ ] **Step 3: Implement `scripts/migrate-gloss-to-island.ts`.** Load the dir; for each gloss/xrefgloss mark op with a string value: (a) splice a `gloss` island (body = slip text, ids in `cc/gloss-migrate` space) into a gloss region after the content, (b) append a `remove` mark op for the old mark and an `add` mark op (same range) with `value = handle`. Emit one append-only txn file. Export both a `migrateGlossToIsland(dir)` function (for the test) and a CLI `main`.

(Implementation follows `tools/zettel-cli/src/index.ts`'s `readDir`/`writeTxn` + `client-core` splice/mark builders; `remove` via `marks.ts`'s remove op, `add` via `anchorAt`. Real code written against those APIs during the task; keep the agent id and append-only invariant from Global Constraints.)

- [ ] **Step 4: Run test to verify it passes**

Run: `cd tools/homepage && node --import tsx --test test/gloss-migration.test.ts`
Expected: PASS.

- [ ] **Step 5: Dry-run the migration against a COPY of the live record** (never the served dir) and diff the reading.

```bash
cp -r site/homepage.zettel /tmp/homepage.zettel.copy
node --import tsx tools/homepage/scripts/migrate-gloss-to-island.ts /tmp/homepage.zettel.copy
node --import tsx tools/zettel-cli/src/index.ts read /tmp/homepage.zettel.copy > /tmp/after.txt
node --import tsx tools/zettel-cli/src/index.ts read site/homepage.zettel > /tmp/before.txt
diff /tmp/before.txt /tmp/after.txt && echo "READING UNCHANGED ✓"
```

Expected: no diff (the reading is identical; only the internal representation changed).

- [ ] **Step 6: Commit the script + test** (NOT a live-record txn — running against the served record is a documented post-merge step)

```bash
git add tools/homepage/scripts/migrate-gloss-to-island.ts tools/homepage/test/gloss-migration.test.ts
git commit -m "feat(homepage): append-only gloss->island migration script + verification"
```

---

## Post-merge manual step (not a code task)

After Project A merges to `main`, run the migration once against the **live** served record and let the butler broadcast it:

```bash
node --import tsx tools/homepage/scripts/migrate-gloss-to-island.ts site/homepage.zettel
```

Then republish (`tools/homepage` publish pipeline) and confirm `site/index.html` is byte-identical.

## Self-Review

- **Spec coverage:** island package (T1–T2) ✓; extract/render round-trip (T3–T4) ✓; golden gate held (T5) ✓; consumer registration for the living record (T6) ✓; append-only migration + verification (T7) ✓; entity round-trip is the first render test (T3) ✓; variant class preserved (T2, T4) ✓.
- **Placeholder scan:** T7 Step 3 describes the script against named APIs rather than full code — flagged as the one task whose exact code is written against `client-core`/`marks.ts` during implementation (those signatures weren't fully read at plan time). Every other step carries real code.
- **Type consistency:** `glossIsland(id, body, variant)`, `registerGlossIsland()`, slot id `"body"`, island type `"gloss"`, handle = `serializePositionId(islandId)` — used identically across T1–T7.
