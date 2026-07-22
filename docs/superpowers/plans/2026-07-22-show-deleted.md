# showDeleted — track-changes as a reading — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `project(doc, decorations?, {showDeleted:true})` — an opt-in, read-only reading that surfaces tombstoned text at its document position, struck-through and coloured by its deleter — while the live editor and projection stay byte-identical.

**Architecture:** A pure-`project` reading only. `segment.ts`'s single tombstone-skip point emits deleted **text** runs as `{deleted:true, deletedBy: livenessId.agent}` TextNodes *without advancing the live offset*, so live positions/`attributesAt`/the live tree are untouched. `project` gains a non-breaking third `opts` arg that forwards to `segment`. The incremental `projector` is NOT changed. `view-dom`'s `captureInline` wraps a deleted TextNode in `<del class="del-author-<slug>">`. A read-only track-changes panel in the playground renders the showDeleted projection beside the live editor, proven in real Chromium.

**Tech Stack:** TypeScript (ESM, `.js` import specifiers), pnpm workspaces, vitest (unit + fast-check fuzz), Playwright (real-Chromium e2e), esbuild demo bundles.

## Global Constraints

- **Non-breaking third arg:** `project(doc, decorations?, opts?)` and `segment(doc, decorations?, opts?)` — `decorations` stays the positional second arg; `opts` is optional. Absent `opts`, `{}`, or `{showDeleted:false}` ⇒ output **byte-identical** to today.
- **A tombstone advances NO live offset.** The deleted-run emission must not touch `offset` (offset only counts live positions, so `attributesAt` stays live-space). Keep the existing `continue`.
- **Deleted text nodes carry ONLY `{deleted:true, deletedBy}`** — no live-space mark fold (a tombstone has no live offset; its marks are a named deferral). `deletedBy` is `r.livenessId?.agent` (a `PositionId.agent`, i.e. an `AgentId` string; `undefined` only defensively).
- **v1 = deleted TEXT only.** Deleted markers / islands / inline-objects stay fully skipped.
- **No `@zettel/model` change.** No behaviour change to `attributesAt`, the doc, or the live projection.
- **The incremental `projector.project` is NOT changed** — showDeleted is a pure-`project` reading.
- **Import specifiers end in `.js`** (ESM/NodeNext), even for `.ts` sources. Match the file's existing import style.
- **Marker-id counter spacing:** `text(pid("a", N), "abc")` claims counters `N, N+1, N+2`. Any later id on the same agent must start past the previous run's claimed range — space ids generously (see `packages/view-dom/demo/playground.ts`'s comment).

---

### Task 1: `@zettel/projection` — `segment` + `project` emit deleted text under `showDeleted`

**Files:**
- Modify: `packages/projection/src/segment.ts` (the `segment` signature + the tombstone-skip block at lines ~49–54)
- Modify: `packages/projection/src/project.ts` (add the `opts` third arg, forward to `segment`)
- Test: `packages/projection/src/show-deleted.test.ts` (create)

**Interfaces:**
- Consumes: `Doc`, `PositionId`, `text`, `marker`, `doc`, `applyOp` from `@zettel/model`; `TextNode`, `ProjTree` from `./tree.js`. A DELETED `TextRun` carries `startId`, `text`, and `livenessId?: PositionId` (verified: `packages/model/src/runs.ts`).
- Produces:
  - `export interface ProjectOpts { readonly showDeleted?: boolean }` (in `segment.ts`, re-exported from the package index in Task 4's wiring — but export it here).
  - `segment(doc: Doc, decorations?: readonly Decoration[], opts?: ProjectOpts): Segmentation`
  - `project(doc: Doc, decorations?: readonly Decoration[], opts?: ProjectOpts): ProjTree`
  - When `opts.showDeleted === true`, a deleted **text** run contributes one `{kind:"inline", node:{kind:"text", text: <one char>, attrs:{deleted:true, deletedBy: r.livenessId?.agent}}}` SegItem per character, at the tombstone's document position, and still does **not** advance `offset`.

- [ ] **Step 1: Write the failing test**

Create `packages/projection/src/show-deleted.test.ts`:

```ts
import { expect, test } from "vitest";
import { pid, text, marker, doc, applyOp } from "@zettel/model";
import { segment } from "./segment.js";
import { project } from "./project.js";
import type { TextNode } from "./tree.js";

// Fixture: one paragraph, three text runs by distinct authors; the MIDDLE run
// ("two") is deleted by agent "B" (its livenessId). Ids are spaced generously so
// no run's claimed counter range can alias another's.
//   text(pid("A",10),"one")   -> A:10,11,12
//   text(pid("X",20),"two")   -> X:20,21,22   (deleted by B)
//   text(pid("C",30),"three") -> C:30..34
const twoDeleted = () => {
  const d0 = doc(
    marker(pid("m", 0), "paragraph"),
    text(pid("A", 10), "one"),
    text(pid("X", 20), "two"),
    text(pid("C", 30), "three"),
  );
  return applyOp(d0, {
    op: "splice",
    deleteIds: [pid("X", 20), pid("X", 21), pid("X", 22)],
    livenessId: pid("B", 100),
  });
};

const inlineText = (t: ReturnType<typeof project>) =>
  t.children.flatMap((b) => b.inline).filter((n): n is TextNode => n.kind === "text");

test("live projection is byte-identical with opts absent, {}, or {showDeleted:false}", () => {
  const d = twoDeleted();
  const base = JSON.stringify(project(d));
  expect(JSON.stringify(project(d, undefined, {}))).toBe(base);
  expect(JSON.stringify(project(d, undefined, { showDeleted: false }))).toBe(base);
  // and the live text is exactly the two surviving runs, tombstone invisible
  expect(inlineText(project(d)).map((n) => n.text).join("")).toBe("onethree");
});

test("showDeleted emits the tombstone at its document position, coloured by its deleter", () => {
  const d = twoDeleted();
  const nodes = inlineText(project(d, undefined, { showDeleted: true }));
  expect(nodes.map((n) => n.text)).toEqual(["one", "two", "three"]); // deleted text interleaved in doc order
  // the deleted node carries ONLY {deleted, deletedBy}; deletedBy is the DELETER (B), not the author (X)
  expect(nodes[1]!.attrs).toEqual({ deleted: true, deletedBy: "B" });
  // the live nodes are untouched (no deleted flag)
  expect(nodes[0]!.attrs).toEqual({});
  expect(nodes[2]!.attrs).toEqual({});
  // live text under showDeleted still concatenates to the SAME live content as project(doc)
  expect(nodes.filter((n) => n.attrs["deleted"] !== true).map((n) => n.text).join("")).toBe("onethree");
});

test("showDeleted does NOT advance the live offset (a deleted run adds no live position)", () => {
  // A mark on the single live char AFTER the tombstone must still resolve to that
  // live char, proving the tombstone consumed no live offset in showDeleted mode.
  const d0 = doc(marker(pid("m", 0), "paragraph"), text(pid("A", 10), "ab"), text(pid("X", 20), "Z"));
  const d1 = applyOp(d0, { op: "splice", deleteIds: [pid("A", 11)], livenessId: pid("B", 100) }); // delete 'b'
  const live = inlineText(project(d1)).map((n) => n.text).join("");
  const shown = inlineText(project(d1, undefined, { showDeleted: true }));
  expect(live).toBe("aZ"); // 'b' invisible live
  expect(shown.map((n) => n.text)).toEqual(["a", "b", "Z"]); // 'b' reappears between 'a' and 'Z'
  expect(shown[1]!.attrs).toEqual({ deleted: true, deletedBy: "B" });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @zettel/projection test -- show-deleted`
Expected: FAIL — `project`/`segment` reject a third arg (or ignore it), so the showDeleted assertions fail (deleted nodes absent).

- [ ] **Step 3: Add `ProjectOpts` and the deleted-text emission to `segment.ts`**

In `packages/projection/src/segment.ts`, add the opts type near `Decoration` (after line ~26):

```ts
// showDeleted (a read-only track-changes READING): when true, `segment`/`project` emit
// deleted TEXT runs as {deleted:true, deletedBy} TextNodes at their document position,
// WITHOUT advancing the live offset. Absent / false ⇒ byte-identical to the live projection.
export interface ProjectOpts { readonly showDeleted?: boolean }
```

Change the `segment` signature (line ~49) to accept `opts`:

```ts
export const segment = (doc: Doc, decorations: readonly Decoration[] = [], opts?: ProjectOpts): Segmentation => {
```

Replace the tombstone-skip block (currently `if (r.deleted) continue;`, line ~54) with:

```ts
    if (r.deleted === true) {
      // showDeleted READING: surface a deleted TEXT run at its document position,
      // one node per char (assembleForest's mergeInline coalesces adjacent equal
      // ones), carrying ONLY {deleted, deletedBy}. deletedBy is the run's livenessId
      // agent (the deleter, ADR 006) — never a live-space mark fold, since a
      // tombstone has no live offset (its marks are a named deferral). Deleted
      // markers/islands/inline-objects stay fully skipped (v1 = text).
      if (opts?.showDeleted === true && r.kind === "text") {
        for (const ch of r.text) {
          items.push({ kind: "inline", node: { kind: "text", text: ch, attrs: { deleted: true, deletedBy: r.livenessId?.agent } } });
        }
      }
      continue; // a tombstone advances NO live offset (offset only counts live positions)
    }
```

- [ ] **Step 4: Forward `opts` through `project.ts`**

Replace `packages/projection/src/project.ts` in full:

```ts
import type { Doc } from "@zettel/model";
import type { ProjTree } from "./tree.js";
import { segment, assembleForest, type Decoration, type ProjectOpts } from "./segment.js";

export const project = (doc: Doc, decorations?: readonly Decoration[], opts?: ProjectOpts): ProjTree =>
  assembleForest(segment(doc, decorations, opts).items);
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `pnpm --filter @zettel/projection test -- show-deleted`
Expected: PASS (all three tests).

- [ ] **Step 6: Run the full projection suite (guard the byte-identity constraint across every existing projection/projector test)**

Run: `pnpm --filter @zettel/projection test`
Expected: PASS — every existing test unchanged (the deleted-skip is behaviourally identical when `opts` is absent; the block is only entered under `showDeleted===true`).

- [ ] **Step 7: Typecheck**

Run: `pnpm -w exec tsc -b packages/projection`
Expected: clean (no errors).

- [ ] **Step 8: Commit**

```bash
git add packages/projection/src/segment.ts packages/projection/src/project.ts packages/projection/src/show-deleted.test.ts
git commit -m "feat(projection): project(doc,…,{showDeleted}) emits tombstoned text at its document position, coloured by its deleter (live byte-identical)"
```

---

### Task 2: `@zettel/fuzz` — `deletedBy ⇔ deleterOf` differential + live-preservation over a deletion-heavy corpus

**Files:**
- Create: `packages/fuzz/src/show-deleted-differential.test.ts`

**Interfaces:**
- Consumes: `project` from `@zettel/projection`; `deleterOf`, `apply`, `rebase`, `type Doc`, `type PositionId` from `@zettel/model`; `arbMultiAgentBase`, `arbCrossPair` from `./arbitraries.js` (the same deletion-heavy corpus `authorship-differential.test.ts` Corpus 3 uses — verified present).
- Produces: a property test asserting, for every merged doc: (a) the ordered deleted-char stream of the showDeleted projection reconstructs the doc's deleted text runs in document order, with each char's `deletedBy === deleterOf(doc, thatId)` and never `undefined`; and (b) the showDeleted projection's LIVE text equals `project(doc)`'s text (live content preserved, only deletions added).

- [ ] **Step 1: Write the failing test**

Create `packages/fuzz/src/show-deleted-differential.test.ts`:

```ts
import { test, vi } from "vitest";
import fc from "fast-check";

// Same fuzz-timeout convention as the other property files: 2000-run fast-check
// properties over concurrent CRDT edits routinely exceed vitest's 5s default under
// parallel load. Raise the per-file timeout generously.
vi.setConfig({ testTimeout: 30_000 });

import { apply, rebase, deleterOf, type Doc, type PositionId } from "@zettel/model";
import { project } from "@zettel/projection";
import type { TextNode } from "@zettel/projection";
import { arbMultiAgentBase, arbCrossPair } from "./arbitraries.js";

// INDEPENDENT oracle: walk the doc's FULL-space runs and list every deleted text
// char with its own PositionId, in document order. (deleterOf does an independent
// owns-scan; the projection builds the tree via segment+assembleForest — two
// structurally different code paths reading the same liveness register.)
const oracleDeletedChars = (d: Doc): { ch: string; id: PositionId }[] => {
  const out: { ch: string; id: PositionId }[] = [];
  for (const r of d.store.runs()) {
    if (r.kind === "text" && r.deleted === true) {
      for (let i = 0; i < r.text.length; i++) {
        out.push({ ch: r.text[i]!, id: { agent: r.startId.agent, counter: r.startId.counter + i } });
      }
    }
  }
  return out;
};

const inlineTexts = (d: Doc, opts?: { showDeleted?: boolean }): readonly TextNode[] =>
  project(d, undefined, opts).children.flatMap((b) => flattenBlockText(b));

// A block's own inline text nodes, then its children's (doc order). Deleted text
// only ever lands in inline (v1 = text), but recurse children so the flatten is total.
type Block = ReturnType<typeof project>["children"][number];
const flattenBlockText = (b: Block): TextNode[] => [
  ...b.inline.filter((n): n is TextNode => n.kind === "text"),
  ...b.children.flatMap(flattenBlockText),
];

const checkShowDeletedDifferential = (d: Doc): void => {
  const shown = inlineTexts(d, { showDeleted: true });

  // (a) deleted-char stream: expand the projection's deleted TextNodes back to chars
  // (mergeInline may have coalesced same-deleter runs), in doc order.
  const projDeleted: { ch: string; deletedBy: unknown }[] = [];
  for (const n of shown) {
    if (n.attrs["deleted"] === true) for (const ch of n.text) projDeleted.push({ ch, deletedBy: n.attrs["deletedBy"] });
  }
  const oracle = oracleDeletedChars(d);
  if (projDeleted.length !== oracle.length) {
    throw new Error(`deleted-char count mismatch: projection=${projDeleted.length} oracle=${oracle.length}`);
  }
  for (let i = 0; i < oracle.length; i++) {
    if (projDeleted[i]!.ch !== oracle[i]!.ch) {
      throw new Error(`deleted char ${i} mismatch: projection="${projDeleted[i]!.ch}" oracle="${oracle[i]!.ch}" (order/position wrong)`);
    }
    const expected = deleterOf(d, oracle[i]!.id);
    if (expected === undefined) throw new Error(`deleterOf returned undefined for a genuinely deleted id ${JSON.stringify(oracle[i]!.id)}`);
    if (projDeleted[i]!.deletedBy !== expected) {
      throw new Error(`deleted char ${i}: deletedBy="${String(projDeleted[i]!.deletedBy)}" !== deleterOf="${expected}"`);
    }
  }

  // (b) live preservation: the showDeleted projection's NON-deleted text equals the
  // live projection's text — exactly (order + content), deletions add nothing else.
  const liveFromShow = shown.filter((n) => n.attrs["deleted"] !== true).map((n) => n.text).join("");
  const liveFromBase = inlineTexts(d).map((n) => n.text).join("");
  if (liveFromShow !== liveFromBase) {
    throw new Error(`live-text mismatch under showDeleted: "${liveFromShow}" !== base "${liveFromBase}"`);
  }
};

// Deletion-heavy multi-agent corpus (arbCrossPair: range-delete + insert-after, agents
// "s"/"t", over a 3-agent base), merged both rebase orders — the shape most likely to
// interleave tombstoned spans from different deleters between surviving live positions.
test("showDeleted deletedBy ⇔ deleterOf, and live content is preserved, over deletion-heavy merged docs", () => {
  fc.assert(
    fc.property(
      arbMultiAgentBase.chain((base) => arbCrossPair(base).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => {
        checkShowDeletedDifferential(base);
        checkShowDeletedDifferential(apply(apply(base, t1), rebase(t2, t1)));
        checkShowDeletedDifferential(apply(apply(base, t2), rebase(t1, t2)));
      },
    ),
    { numRuns: 2000 },
  );
});
```

- [ ] **Step 2: Run test to verify it fails first for the RIGHT reason**

Before Task 1 is present this would fail to import; since Task 1 shipped, run it to confirm it *passes* on the correct implementation — but first sanity-check the oracle is non-vacuous. Run:

Run: `pnpm --filter @zettel/fuzz test -- show-deleted-differential`
Expected: PASS. If it fails, read the thrown message (it names the exact mismatch — count, char order, deletedBy, or live text).

Note: this test has no pre-implementation "red" state of its own (its subject shipped in Task 1); its value is as a differential gate. To prove it is non-vacuous, temporarily break the oracle (e.g. change `deleterOf(d, oracle[i]!.id)` to a constant `"nobody"`) and confirm it FAILS, then revert. Do this verification and note it in the report.

- [ ] **Step 3: Verify non-vacuity, then confirm green**

Run: `pnpm --filter @zettel/fuzz test -- show-deleted-differential`
Expected: PASS after reverting the deliberate break.

- [ ] **Step 4: Commit**

```bash
git add packages/fuzz/src/show-deleted-differential.test.ts
git commit -m "test(fuzz): showDeleted deletedBy⇔deleterOf + live-preservation differential over the deletion-heavy cross-agent corpus"
```

---

### Task 3: `@zettel/view-dom` — render a deleted TextNode as `<del class="del-author-<slug>">`

**Files:**
- Modify: `packages/view-dom/src/render.ts` (a `slugOf` helper + a `<del>` wrap in `captureInline`)
- Test: `packages/view-dom/src/render.test.ts` (create if absent, else append)

**Interfaces:**
- Consumes: `BlockNode`, `TextNode` from `@zettel/projection`; a text node's `attrs` freely admits `{deleted:true, deletedBy}` (an `Attrs = Record<string, unknown>`).
- Produces: in the rendered DOM, a text node whose `attrs.deleted === true` is wrapped in a `<del>` element; when `attrs.deletedBy` is a non-empty string it also carries class `del-author-<slug>` where `slug = deletedBy.toLowerCase().replace(/[^a-z0-9]+/g,"-")` trimmed of leading/trailing `-`; when `deletedBy` is absent the `<del>` carries no class. A live text node renders no `<del>`.

**Grounding:** In `captureInline`, a deleted TextNode has no `class`/`link`/`bold`/`italic` attrs (Task 1 emits only `{deleted, deletedBy}`), so `classOf`→undefined, `linkOf`→undefined, `wrapMarks`→the bare text node. The `<del>` wraps that bare `inner`, and (no link) it takes the existing `else` branch that appends `inner` to `el`. The OffsetMap still records `node` (the text node) unchanged.

- [ ] **Step 1: Write the failing test**

Create/append `packages/view-dom/src/render.test.ts`. This suite runs under jsdom (the package's vitest env — confirm `packages/view-dom/vitest.config.*` or the existing `*.test.ts` files use `document`; they do, e.g. render/reconcile tests). Test:

```ts
import { expect, test } from "vitest";
import { pid } from "@zettel/model";
import type { ProjTree } from "@zettel/projection";
import { render } from "./render.js";

// A one-block tree with a live run, a deleted run (deletedBy "B"), and a deleted run
// with NO deletedBy — the three render outcomes the gate pins.
const tree = (): ProjTree => ({
  kind: "root",
  children: [
    {
      kind: "block", blockType: "paragraph", id: pid("m", 0), children: [],
      inline: [
        { kind: "text", text: "live", attrs: {} },
        { kind: "text", text: "gone", attrs: { deleted: true, deletedBy: "B" } },
        { kind: "text", text: "anon", attrs: { deleted: true } },
      ],
    },
  ],
});

test("a deleted TextNode renders inside <del>, coloured by its deleter's slug", () => {
  const { root } = render({} as never, tree());
  const dels = root.querySelectorAll("del");
  expect(dels.length).toBe(2); // the two deleted runs, not the live one
  const withDeleter = root.querySelector("del.del-author-b");
  expect(withDeleter).not.toBeNull();
  expect(withDeleter!.textContent).toBe("gone");
});

test("a live TextNode renders NO <del>; a deleted node with no deletedBy renders a bare <del> (no colour class)", () => {
  const { root } = render({} as never, tree());
  // live text is not inside any <del>
  const live = [...root.querySelectorAll("p")][0]!;
  expect(live.textContent).toBe("livegoneanon");
  // the anonymous-deleter <del> has NO class
  const anon = [...root.querySelectorAll("del")].find((d) => d.textContent === "anon")!;
  expect(anon.className).toBe("");
  // exactly one classed del
  expect(root.querySelectorAll("del[class]").length).toBe(1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @zettel/view-dom test -- render`
Expected: FAIL — no `<del>` elements are produced (deleted attrs are ignored by the current `captureInline`).

- [ ] **Step 3: Add `slugOf` + the `<del>` wrap in `render.ts`**

In `packages/view-dom/src/render.ts`, add near `classOf` (after line ~67):

```ts
// A deleted TextNode's deleter agent → a CSS-class slug for `del-author-<slug>`
// (the showDeleted reading colours struck text by its deleter). Non-string / empty
// ⇒ undefined ⇒ a bare <del> with no colour class.
const slugOf = (deletedBy: unknown): string | undefined => {
  if (typeof deletedBy !== "string" || deletedBy.length === 0) return undefined;
  const s = deletedBy.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return s.length > 0 ? s : undefined;
};
```

In `captureInline`, after `const inner = inl.kind === "text" ? wrapMarks(core, inl.attrs) : node;` (line ~122), insert the `<del>` wrap so it becomes the outermost wrapper for a deleted node:

```ts
    let inner = inl.kind === "text" ? wrapMarks(core, inl.attrs) : node;
    // showDeleted reading: a tombstoned text node is struck through. <del> is the
    // semantic strike; `del-author-<slug>` colours it by its deleter. Deleted nodes
    // carry no marks/link/class (Task 1 emits only {deleted, deletedBy}), so `inner`
    // here is the bare text node — the <del> is its sole wrapper. Live nodes never
    // enter this branch, so the live editor's DOM has no <del>.
    if (inl.kind === "text" && inl.attrs["deleted"] === true) {
      const del = document.createElement("del");
      const slug = slugOf(inl.attrs["deletedBy"]);
      if (slug !== undefined) del.className = `del-author-${slug}`;
      del.appendChild(inner);
      inner = del;
    }
```

(Change `const inner` → `let inner` so it can be reassigned. Leave the link/else append logic below untouched — a deleted node has no link, so it appends `inner` (now the `<del>`) to `el`.)

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm --filter @zettel/view-dom test -- render`
Expected: PASS (both tests).

- [ ] **Step 5: Run the full view-dom unit suite (guard: no live render/reconcile/selection test regresses)**

Run: `pnpm --filter @zettel/view-dom test`
Expected: PASS — live rendering is unaffected (the `<del>` branch is entered only for `attrs.deleted === true`, which the live projection never produces).

- [ ] **Step 6: Typecheck**

Run: `pnpm -w exec tsc -b packages/view-dom`
Expected: clean.

- [ ] **Step 7: Commit**

```bash
git add packages/view-dom/src/render.ts packages/view-dom/src/render.test.ts
git commit -m "feat(view-dom): render a tombstoned text node as <del class=\"del-author-<slug>\"> (the showDeleted strike, coloured by deleter)"
```

---

### Task 4: read-only track-changes panel in the playground + real-Chromium e2e

**Files:**
- Modify: `packages/view-dom/src/index.ts` (export `render` so the demo can render a read-only projection)
- Modify: `packages/view-dom/demo/playground.html` (a `#track-changes` panel container + `del.del-author-*` CSS)
- Modify: `packages/view-dom/demo/playground.ts` (render `project(liveDoc, undefined, {showDeleted:true})` into the panel; re-render on each edit)
- Create: `packages/view-dom/e2e/show-deleted.e2e.ts`
- Rebuild: the demo bundles (`pnpm demo:build && pnpm demo:build:playground` — confirm exact script names in root `package.json`; use whatever the repo already uses to produce `packages/view-dom/demo/playground.bundle.js`).

**Interfaces:**
- Consumes: `project`, `type Decoration` from `@zettel/projection`; `render` (newly exported) from `@zettel/view-dom`; the existing `mount` handle's `getDoc()` and `subscribe()` (verified used in `playground.ts`), and `escapes()` (verified used in `attribution.e2e.ts`).
- Produces: a read-only `#track-changes` region mirroring the live doc with deletions struck-through and coloured by deleter; a Playwright scenario proving delete-in-live → struck-through-in-panel, live editor has zero `<del>`, and `escapes() === 0`.

- [ ] **Step 1: Export `render` from `@zettel/view-dom`**

In `packages/view-dom/src/index.ts`, add:

```ts
export { render } from "./render.js";
```

- [ ] **Step 2: Add the panel container + CSS to `playground.html`**

After the `#editor` div (line ~127), add a read-only panel:

```html
      <p class="hint" style="margin-top:1.5rem">Track changes (read-only) — deletions shown struck-through in the deleter's colour:</p>
      <div id="track-changes" aria-readonly="true"></div>
```

First, **soften the existing per-author live coloring** — replace the heavy background-fill `.author-a`/`.author-b` rules (lines ~106–113) with faint underlines only:

```css
      /* Task 3 (attribution-exposure slice): per-author coloring — a SUBTLE quiet hint,
         not a highlighter. No background fill; just a faint 1px underline in the agent's
         hue. "author-a" is the LOCAL agent ("user"); "author-b" the remote ("collab"). */
      #editor .author-a { border-bottom: 1px solid rgba(43, 90, 167, 0.4); }
      #editor .author-b { border-bottom: 1px solid rgba(181, 84, 26, 0.4); }
```

Then, after those rules, add the panel + track-changes styling (also subtle — deleted content is de-emphasized):

```css
      /* showDeleted slice: the read-only track-changes panel. Read-only render of
         project(liveDoc, …, {showDeleted:true}); never edited, so contenteditable is
         off (playground.ts also sets it false defensively). */
      #track-changes {
        background: #fbf7f2;
        border: 1px dashed #cabfa8;
        border-radius: 8px;
        padding: 1.25rem 1.5rem;
        min-height: 4rem;
        font-size: 1.05rem;
        line-height: 1.6;
        white-space: pre-wrap;
        color: #1f1c17;
      }
      /* Deleted text is de-emphasized: dimmed to a muted grey, with the DELETER conveyed
         only by a subtly-tinted strike line (not saturated fills). */
      #track-changes del { text-decoration: line-through; color: #9a8f80; }
      #track-changes del.del-author-user { text-decoration-color: rgba(181, 84, 26, 0.6); }
      #track-changes del.del-author-collab { text-decoration-color: rgba(43, 90, 167, 0.6); }
```

- [ ] **Step 3: Render the panel from the live doc, re-rendering on each edit, in `playground.ts`**

At the top of `packages/view-dom/demo/playground.ts`, extend the imports:

```ts
import { mount, render } from "../src/index.js";
import { project, type Decoration } from "@zettel/projection";
```

(Replace the existing `import { mount } from "../src/index.js";` and `import type { Decoration } from "@zettel/projection";` lines with the two above.)

After the `handle = mount(...)` line and the `__editor` wiring (line ~181), add the panel renderer:

```ts
// showDeleted slice: a read-only track-changes panel beside the live editor. It
// renders project(liveDoc, undefined, {showDeleted:true}) — the SAME doc the editor
// shows, but with tombstoned text surfaced struck-through and coloured by its deleter
// — and re-renders on every edit. It is a separate READING: the live editor above is
// untouched (its tombstones stay invisible). Read-only: contenteditable off, no mount,
// no beforeinput loop — just render() into the panel.
const panel = document.getElementById("track-changes")!;
const renderPanel = (): void => {
  const doc = handle.getDoc();
  const { root } = render(doc, project(doc, undefined, { showDeleted: true }));
  root.setAttribute("contenteditable", "false"); // render() defaults to true; this panel is read-only
  panel.replaceChildren(...Array.from(root.childNodes));
};
renderPanel();
handle.subscribe(renderPanel); // re-render whenever the live doc changes
```

- [ ] **Step 4: Rebuild the demo bundles**

Run the repo's demo build (confirm exact names in root `package.json` `scripts`):
Run: `pnpm demo:build && pnpm demo:build:playground`
Expected: `packages/view-dom/demo/playground.bundle.js` regenerated, no build error.

- [ ] **Step 5: Write the e2e**

Create `packages/view-dom/e2e/show-deleted.e2e.ts`:

```ts
import { test, expect } from "@playwright/test";

// showDeleted slice: track-changes as a READING. The playground renders a read-only
// #track-changes panel = project(liveDoc, …, {showDeleted:true}) beside the live
// #editor. Deleting text in the live editor makes it reappear struck-through, coloured
// by its DELETER, in the panel — while the live editor's own DOM stays free of <del>.
// The seeded doc's trailing blockquote is "Local wrote this. Remote wrote this."; the
// LOCAL agent is "user" (mount()'s default), so text it deletes is del-author-user.

declare global {
  interface Window {
    __editor: { escapes(): number; bailed(): number };
  }
}

test("deleting live text surfaces it struck-through & deleter-coloured in the read-only panel; the live editor has no <del>; 0 escapes", async ({ page }) => {
  await page.goto("/playground.html");
  const editor = page.locator("#editor");
  const panel = page.locator("#track-changes");

  // baseline: nothing deleted yet, so no <del> anywhere.
  await expect(editor.locator("del")).toHaveCount(0);
  await expect(panel.locator("del")).toHaveCount(0);

  // select the leading word "Local" in the two-author blockquote and delete it.
  const para = editor.locator("blockquote", { hasText: "Remote wrote this." });
  await para.click();
  await page.keyboard.press("Home"); // caret to start of the blockquote's line
  // select "Local" (5 chars) with the keyboard, then delete.
  for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Delete");

  // the panel now shows the deleted "Local" struck-through, coloured by the local
  // agent "user" (del-author-user). Poll — the panel re-renders on the doc subscribe.
  const struck = panel.locator("del.del-author-user");
  await expect.poll(() => struck.count()).toBeGreaterThan(0);
  await expect.poll(() => struck.first().evaluate((el) => el.textContent)).toBe("Local");

  // the live editor's own DOM has NO <del> — deletions stay invisible in the editable
  // surface; the panel is the only place they surface.
  await expect(editor.locator("del")).toHaveCount(0);
  // and the live editor's blockquote no longer shows "Local".
  await expect.poll(() => para.evaluate((el) => el.textContent)).toBe(" wrote this. Remote wrote this.");

  const escapes = await page.evaluate(() => window.__editor.escapes());
  const bailed = await page.evaluate(() => window.__editor.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});
```

- [ ] **Step 6: Run the new e2e (real Chromium)**

Run: `pnpm --filter @zettel/view-dom test:e2e -- show-deleted` (confirm the package's e2e script name; the repo already runs `*.e2e.ts` via Playwright).
Expected: PASS. If the exact selection keys behave differently in Chromium (e.g. `Home` lands at the block start but the blockquote spans two runs), adjust the selection to reliably cover "Local" — the load-bearing assertions are: a `del.del-author-user` containing the deleted text appears in the panel, the live editor has zero `<del>`, and `escapes()===0`. Do NOT weaken those.

- [ ] **Step 7: Run the FULL view-dom e2e suite (guard: the new panel/seed didn't disturb existing scenarios — esp. list.e2e.ts's single-`<p>` and the attribution/decoration scenarios)**

Run: `pnpm --filter @zettel/view-dom test:e2e`
Expected: PASS — all existing scenarios green. The panel is additive (a new `#track-changes` region); the seed doc is unchanged. If any existing scenario now matches a `del`/`#track-changes` node unexpectedly (e.g. a doc-wide `host`/page locator), scope it — but existing tests locate under `#editor`, so this should be clean.

- [ ] **Step 8: Commit**

```bash
git add packages/view-dom/src/index.ts packages/view-dom/demo/playground.html packages/view-dom/demo/playground.ts packages/view-dom/demo/playground.bundle.js packages/view-dom/e2e/show-deleted.e2e.ts
git commit -m "feat(view-dom): read-only track-changes panel — project(liveDoc,…,{showDeleted}) beside the live editor + real-Chromium e2e"
```

---

### Task 5: Verdict — the exit deliverable

**Files:**
- Create: `docs/show-deleted-verdict.md`

**Interfaces:**
- Consumes: the measured results from Tasks 1–4 (unit counts, the differential, the e2e) and the final whole-branch review. Written to the house verdict style (honest-miss framing, precise cause attribution, real numbers — see `docs/attribution-exposure-verdict.md` and `docs/m2-projection-verdict.md`).

- [ ] **Step 1: Run the whole affected suite and record real numbers**

Run: `pnpm --filter @zettel/projection test && pnpm --filter @zettel/fuzz test && pnpm --filter @zettel/view-dom test && pnpm -w exec tsc -b`
Then the e2e: `pnpm --filter @zettel/view-dom test:e2e`
Record: total unit tests passed, fast-check runs, Playwright scenario count, `tsc -b` clean.

- [ ] **Step 2: Write `docs/show-deleted-verdict.md`**

Cover, with real numbers: what shipped (the `opts` third arg + deleted-text emission; the `<del class="del-author-<slug>">` render; the read-only panel); the gates verified (live byte-identity: `project(doc)` === `project(doc,undefined,{})` === `{showDeleted:false}`; tombstone at its document position; the `deletedBy⇔deleterOf` + live-preservation differential over the deletion-heavy corpus with its numRuns; render `<del>`+colour+bare cases; the real-Chromium read-only panel with `escapes()===0` and the live editor free of `<del>`); the reading-not-a-mode framing (live editor untouched); and the named deferrals **each with its cause** (incremental `projector.project` showDeleted; interactive editing in showDeleted / full-space offset map; marks on deleted text; deleted markers/islands/inline-objects; live-editor toggle). Note any review findings and their resolution.

- [ ] **Step 3: Commit**

```bash
git add docs/show-deleted-verdict.md
git commit -m "docs(show-deleted): verdict — track-changes as a reading, live byte-identical"
```

---

## Self-Review (completed during planning)

**Spec coverage** (against `docs/superpowers/specs/2026-07-22-show-deleted-design.md`):
- §A (`segment` emits deleted text, no offset advance) → Task 1 Step 3. ✓
- §B (`project` forwards `opts`; incremental projector NOT changed) → Task 1 Step 4; the projector is untouched (constraint stated, no task modifies it). ✓
- §C (render `<del class="del-author-<slug>">`, bare `<del>` when no `deletedBy`) → Task 3. ✓
- §D (read-only panel + e2e; `del.del-author-*` CSS) → Task 4. ✓
- §E (doc-purity / no `@zettel/model` change) → global constraint; no task touches `@zettel/model`. ✓
- Gate: live byte-identical → Task 1 Step 1 test. ✓
- Gate: tombstone at document position → Task 1 Step 1 test. ✓
- Gate: `deletedBy === deleterOf` differential (`@zettel/fuzz`, deletion-heavy corpus) + live preservation → Task 2. ✓
- Gate: render `<del>` + deleter colour + bare `<del>` → Task 3 tests. ✓
- Gate: read-only panel + Playwright (real Chromium), `escapes()===0`, live editor no `<del>` → Task 4 e2e. ✓
- Deferrals named → Task 5 verdict Step 2. ✓

**Placeholder scan:** no TBD/TODO; every code step shows complete code; every command has an expected result. The two "confirm the exact script name" notes (Task 4 Steps 4/6/7) are the only lookups — the implementer confirms them against root `package.json`, which lists the real script names; this is not a placeholder in the deliverable, it is the one repo-specific fact the plan cannot hard-code without risking staleness.

**Type consistency:** `ProjectOpts` defined in Task 1 (`segment.ts`), consumed by `project` (Task 1) and re-exported/consumed by the demo (Task 4). `showDeleted?: boolean` spelled identically throughout. `deletedBy` is `r.livenessId?.agent` (an `AgentId` = `string | undefined`) in Task 1, read as `attrs["deletedBy"]` and slugged in Task 3, compared against `deleterOf`'s `AgentId | undefined` in Task 2 — consistent. `render` signature `(doc, tree)` matches its call in Task 4.
