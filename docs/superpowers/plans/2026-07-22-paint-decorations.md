# Paint decorations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `editor.decorate(blockType, tokenize)` paints render-time ranges (syntax highlighting) as `<span class>` wrappers through the existing mark-segment pipeline — no offset-map/caret change — re-tokenizing only blocks whose text changed.

**Architecture:** A `Decoration` overlays a computed `class` attr at `segment`'s per-offset `attributesAt` hook; it threads through `project`/`projector.project`; render maps `class` → an inner `<span>`; the editor computes decorations with a per-block retokenize memo and passes them to the projector.

**Tech Stack:** TypeScript (strict, `.js` suffixes), `@zettel/projection` + `@zettel/view-dom` + `@zettel/editor`, Vitest (jsdom), Playwright.

## Global Constraints

- No `class` keyword (JS/TS `class` — unrelated to the `class` HTML attr). `.js` suffixes; `@zettel/*`; TS strict, no `any` leak.
- **No `@zettel/model` change.** The only signature changes are an optional trailing `decorations` arg on `segment`/`project`/`projector.project`, backward-compatible (absent ⇒ byte-identical output).
- Decorations are computed at render time, NEVER written to the doc; `attributesAt`/the model are untouched.
- Canonical class strings: a covered offset's class = the covering decorations' classes split on whitespace, deduped, **sorted**, space-joined — so equal coverage ⇒ equal string (seam-merge + reconcile stability).

---

### Task 1: `Decoration` + `segment`/`project` overlay (`@zettel/projection` pure path)

**Files:**
- Modify: `packages/projection/src/segment.ts` (the `Decoration` type + overlay), `packages/projection/src/project.ts` (forward the arg), `packages/projection/src/index.ts` (export `Decoration`)
- Test: `packages/projection/src/decoration.test.ts` (new)

**Interfaces:**
- Produces: `type Decoration = { readonly from: number; readonly to: number; readonly className: string }`; `segment(doc, decorations?: readonly Decoration[])`; `project(doc, decorations?: readonly Decoration[])`.

- [ ] **Step 1: Write the failing tests** — `packages/projection/src/decoration.test.ts`:

```ts
import { test, expect } from "vitest";
import { doc, marker, text, pid } from "@zettel/model";
import { project, type Decoration } from "./index.js";

// helper: flatten a block's inline TextNodes to [{text, class}]
const inlineOf = (tree: any): { text: string; cls: unknown }[] =>
  (tree.children[0].inline as any[]).map((n) => ({ text: n.text, cls: n.attrs["class"] }));

const abcDoc = () => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcde"));

test("no decorations => output is byte-identical to project(doc)", () => {
  const d = abcDoc();
  expect(JSON.stringify(project(d))).toBe(JSON.stringify(project(d, [])));
  expect(JSON.stringify(project(d))).toBe(JSON.stringify(project(d, undefined)));
});

test("a decoration overlays class on exactly the covered offsets", () => {
  const d = abcDoc();
  // text "abcde" sits at offsets 1..5 (marker at 0). Decorate [2,4) -> chars 'b','c' (offsets 2,3).
  const decos: Decoration[] = [{ from: 2, to: 4, className: "kw" }];
  const inl = inlineOf(project(d, decos));
  // seam-merged: "a" (no class) | "bc" (class kw) | "de" (no class)
  expect(inl).toEqual([
    { text: "a", cls: undefined },
    { text: "bc", cls: "kw" },
    { text: "de", cls: undefined },
  ]);
});

test("overlapping decorations merge into a canonical (sorted, deduped) class string", () => {
  const d = abcDoc();
  const decos: Decoration[] = [
    { from: 1, to: 4, className: "z-outer kw" },
    { from: 2, to: 6, className: "kw a-inner" },
  ];
  const inl = inlineOf(project(d, decos));
  // offset1 'a': "kw z-outer"(sorted); 2-3 'bc': "a-inner kw z-outer"; 4-5 'de': "a-inner kw"
  expect(inl).toEqual([
    { text: "a", cls: "kw z-outer" },
    { text: "bc", cls: "a-inner kw z-outer" },
    { text: "de", cls: "a-inner kw" },
  ]);
});

test("a decoration never overrides a real mark attr (class is additive)", () => {
  // (build a bold run via addMark, decorate it, assert bold stays true AND class added)
  // -- construct with addMark over [1,6) then project(d, [{1,6,"kw"}]); assert every
  //    covered TextNode has attrs.bold === true AND attrs.class === "kw".
  // (Implementer: use addMark/tx/apply from @zettel/model to bold "abcde".)
});
```

Fill the last test with a real bold-run construction (`addMark`/`tx`/`apply`) — assert `bold===true` AND `class==="kw"` coexist on the covered nodes.

- [ ] **Step 2: Run to verify fail** — `npx vitest run packages/projection/src/decoration.test.ts` → FAIL (`Decoration`/the 2-arg forms don't exist).

- [ ] **Step 3: Implement** in `segment.ts`:
  - Add and export `export type Decoration = { readonly from: number; readonly to: number; readonly className: string };`
  - Add a helper that sweeps `decorations` into a per-offset canonical class string: build `Map<number, string>` (or an interval structure) so `classAt(offset): string | undefined` returns the sorted-deduped space-joined class of all decorations covering `[from,to)` that include `offset`, or `undefined` if none. (Split each `className` on `/\s+/`, collect into a `Set`, sort, join with `" "`.)
  - Change `segment(doc: Doc, decorations: readonly Decoration[] = [])`. At the text-char hook (`const ch = r.text[i]!, a = attributesAt(doc, offset++)`), overlay: `const base = attributesAt(doc, off); const cls = classAt(off); const a = cls === undefined ? base : { ...base, class: cls };` (increment `offset` exactly as today). The overlay applies ONLY to text runs (marker/inline-object/island unaffected).
  - In `project.ts`: `export const project = (doc: Doc, decorations?: readonly Decoration[]): ProjTree => assembleForest(segment(doc, decorations).items);`
  - Export `Decoration` from `packages/projection/src/index.ts`.

- [ ] **Step 4: Run to verify pass + typecheck** — tests green; `npx vitest run packages/projection` (all green — the byte-identical test proves no regression); `npx tsc -b` clean.

- [ ] **Step 5: Commit**

```bash
git add packages/projection/src/segment.ts packages/projection/src/project.ts packages/projection/src/index.ts packages/projection/src/decoration.test.ts
git commit -m "feat(projection): Decoration + segment/project class overlay (canonical, additive; no-deco byte-identical)"
```

---

### Task 2: `projector.project(doc, decorations?)` — thread decorations through the incremental projector (CRUX)

**Files:**
- Modify: `packages/projection/src/projector.ts`
- Test: `packages/projection/src/projector-decoration.test.ts` (new)

**Interfaces:**
- `Projector.project(doc: Doc, decorations?: readonly Decoration[]): ProjTree`.

- [ ] **Step 1: Read the projector thoroughly.** `projector.project` rebuilds each DIRTY block's inline by concatenating its contributing chunks' cached per-char inline and re-seam-merging (search `blockCache`, `provenanceOfBlock`, the inline-assembly + seam-merge step). Decorations overlay a `class` attr per offset, so they must be applied to a block's per-char inline BEFORE its seam-merge, for blocks whose offset range overlaps a decoration — and a change in a block's decoration coverage must invalidate that block's cached inline.

- [ ] **Step 2: Write the failing tests** — `projector-decoration.test.ts`. Assert:
  - **Parity with pure `project`:** for a doc + decorations, `projector().project(doc, decos)` deep-equals `project(doc, decos)` (JSON) — on a fresh projector AND after an incremental edit (project, edit via a tx, re-project) so the incremental path is exercised.
  - **No-decorations byte-identical + reference-stable:** `projector().project(doc)` unchanged vs today; `blockRecomputes()`/reference-skip guarantees intact (a text edit in one block still recomputes O(dirty) blocks).
  - **Decoration change invalidates only the affected block:** project with decos on block A; re-project with decos changed on block A only → block A's inline reflects the new class; block B is reference-stable (same BlockNode identity).
  - **Decoration on a decorated block after a text edit elsewhere:** editing block B doesn't drop block A's decoration.

- [ ] **Step 3: Implement.** Add `decorations` to `projector.project`. Apply the decoration overlay to a block's per-char inline during inline assembly (reuse Task 1's `classAt` sweep — export it from `segment.ts` or replicate the canonical-class logic). A block must be treated as dirty-for-inline when its decoration coverage differs from the last project's (cache the decoration coverage per block, or — the MVP per the spec — treat any block overlapping the current decoration set as inline-dirty when the decoration set is non-empty/changed; correctness first, the retokenize savings is in the editor memo, Task 4). PRESERVE: the no-decorations path stays byte-identical and keeps `blockRecomputes`/reference-skip; a decorated block that is otherwise clean must still get a reference-stable BlockNode when its decoration coverage is unchanged across projects (else reconcile churns every render). If full incremental decoration-invalidation is too intricate, the acceptable MVP is: when `decorations` is non-empty, re-assemble (with overlay) exactly the blocks the decorations overlap, and return cached BlockNodes (reference-stable) for all others — as long as an unchanged decoration set across two projects yields reference-stable decorated blocks too. REPORT precisely which incremental guarantee you achieved.

- [ ] **Step 4: Run to verify pass + typecheck** — tests green; `npx vitest run packages/projection` all green; `npx tsc -b` clean.

- [ ] **Step 5: Commit**

```bash
git add packages/projection/src/projector.ts packages/projection/src/projector-decoration.test.ts packages/projection/src/segment.ts
git commit -m "feat(projection): projector.project threads decorations through incremental block assembly (parity with pure project; no-deco reference-stable)"
```

---

### Task 3: `class` attr → `<span class>` inner wrapper (`@zettel/view-dom` render)

**Files:**
- Modify: `packages/view-dom/src/render.ts` (`captureInline`/`wrapMarks`)
- Test: `packages/view-dom/src/render-decoration.test.ts` (new)

- [ ] **Step 1: Write the failing tests** — `render-decoration.test.ts` (jsdom): render a block whose inline has a TextNode with `attrs.class === "kw"` → the text node is wrapped in `<span class="kw">` (INNERMOST — a bold+decorated run is `<strong><span class="kw">…</span></strong>`); a class change re-wraps; the recorded OffsetMap text-node reference is the SAME text node as an undecorated render (offset-map invariance); no `<span>` when class is absent/empty.

- [ ] **Step 2: Run to verify fail.**

- [ ] **Step 3: Implement.** In `render.ts`, add a `classOf(attrs): string | undefined` (non-empty string `class`), and in `captureInline` wrap the text node in an innermost `<span class>` BEFORE `wrapMarks` runs (so marks wrap the span): e.g. `let core: Node = node; const cls = classOf(inl.attrs); if (cls !== undefined) { const s = document.createElement("span"); s.className = cls; s.appendChild(node); core = s; } const inner = inl.kind === "text" ? wrapMarks(core, inl.attrs) : node;`. The recorded `node` (the TEXT node) is unchanged — offset map records the text node exactly as before. Confirm `wrapMarks` wraps `core` (which may be the span) not the bare node.

- [ ] **Step 4: Run + full view-dom suite + typecheck** — `npx vitest run packages/view-dom` green (no regression to existing render/reconcile/selection tests); `npx tsc -b` clean.

- [ ] **Step 5: Commit**

```bash
git add packages/view-dom/src/render.ts packages/view-dom/src/render-decoration.test.ts
git commit -m "feat(view-dom): render a class attr as an innermost <span class> wrapper (offset-map invariant; marks wrap it)"
```

---

### Task 4: `editor.decorate` + retokenize memo + mount threading

**Files:**
- Modify: `packages/view-dom/src/mount.ts` (accept a decorations provider; pass to `p.project`), `packages/editor/src/editor.ts` (`decorate`/`retokenized`)
- Test: `packages/editor/src/decoration.test.ts` (new)

- [ ] **Step 1: Decide the mount hook.** `mount(el, doc, opts?)` gains an optional `opts.decorations?: (doc: Doc) => readonly Decoration[]` provider (called on every `p.project(doc)` — initial + each syncDom). Pass its result to `p.project(doc, decorations)` at BOTH project call sites (mount.ts:106 and :400). Default (no provider) ⇒ `p.project(doc)` unchanged. Add `type Decoration` re-export path so editor can build them.

- [ ] **Step 2: Write the failing editor tests** — `packages/editor/src/decoration.test.ts` (jsdom): `createEditor()` → `editor.decorate("paragraph", tokenize)` where `tokenize(text)` returns a range for each occurrence of a keyword (e.g. every "fn") → mount → type text containing the keyword → the keyword renders in a `<span class>`; `editor.retokenized()` rises by exactly 1 per edited block; a caret inside a decorated run resolves correctly (typing lands the char, caret stays); a block whose type has no registered tokenizer is never tokenized (retokenized unchanged).

- [ ] **Step 3: Implement.**
  - `editor.decorate(blockType, tokenize)`: store `Map<blockType, tokenize>`. Add `editor.retokenized(): number`.
  - The editor builds the decorations provider it passes to `mount`: on each call, for each block in the doc, if its effective blockType has a tokenizer, look up a per-block memo (`block id -> { text, ranges }`); if the block's current text equals the cached text, reuse `ranges` (no retokenize); else `tokenize(text)` and cache (`retokenized++`). Map each block's LOCAL ranges (offsets within the block's text) to DOC offsets (block content start = the block marker's offset + 1) and collect the `Decoration[]`. Wire this provider into `editor.mount` (pass `{ decorations: provider }` to `mount`).
  - Iterating blocks + their text: use the doc's runs (a marker starts a block; following text runs are its content until the next marker) — mirror how `segment` walks, or reuse a model helper. Compute each block's text + content-start offset.
- [ ] **Step 4: Run + full suite + typecheck** — `npx vitest run packages/editor packages/view-dom` green; `npx vitest run` all green; `npx tsc -b` clean.

- [ ] **Step 5: Commit**

```bash
git add packages/view-dom/src/mount.ts packages/editor/src/editor.ts packages/editor/src/decoration.test.ts
git commit -m "feat(editor): editor.decorate(blockType, tokenize) + per-block retokenize memo; mount threads decorations to the projector"
```

---

### Task 5: syntax-highlight demo + Playwright e2e

**Files:**
- Modify: `packages/view-dom/demo/playground.ts` (a syntax-highlight decorator in the demo), `packages/view-dom/e2e/*.ts` (new e2e), expose `window.__editor.retokenized()` if needed.

- [ ] **Step 1** — add a keyword tokenizer to the playground (e.g. color `function`/`return`/`const`), registered via `editor.decorate`. Add an e2e (real Chromium): type code containing a keyword → the keyword renders in a colored `<span>`; type one more char → `retokenized()` rose by 1 (only the edited block); caret stays; `escapes() === 0`; a non-decorated block gets no span.

- [ ] **Step 2** — `lsof -ti :5599 | xargs kill 2>/dev/null || true`, then `pnpm test:e2e` — all green. If a decoration perturbs the caret/offset map (a keystroke lands wrong, or `escapes()` rises), REPORT (BLOCKED) — do NOT weaken.

- [ ] **Step 3: Commit**

```bash
git add packages/view-dom/demo/playground.ts packages/view-dom/e2e
git commit -m "test(view-dom): e2e — syntax-highlight decorator colors keywords, retokenizes only the edited block, caret stays, 0 escapes"
```

---

### Task 6: Verdict

- [ ] **Step 1: Write** `docs/paint-decorations-verdict.md` — the computed-marks-through-the-mark-pipeline approach (Decoration → segment class overlay → `<span class>`), the offset-map/caret invariance (decorations render like marks; the doc untouched), the projector threading (which incremental guarantee was achieved), the `editor.decorate` + retokenize-≤-dirty memo, real test numbers (unit + e2e), and the deferrals (CSS Custom Highlight tier, widgets/ghost text, per-author ranges, cross-block state, `style` attrs).
- [ ] **Step 2: Commit** `docs(paint-decorations): verdict`.

---

## Self-Review

- **Spec coverage:** Decoration+segment overlay (Task 1), projector threading (Task 2), render span (Task 3), editor.decorate+memo+mount (Task 4), demo+e2e (Task 5), verdict (Task 6). All mapped.
- **Placeholder scan:** Task 1's tests are verbatim (one to fill with a bold construction, explicit); Tasks 2/4 give precise "read X, apply Y, preserve Z" guidance where the exact code depends on projector/mount internals the implementer must read (not placeholders — the invariants and integration points are specified).
- **Type consistency:** `Decoration = {from, to, className}`; `segment/project/projector.project(doc, decorations?)`; render `classOf(attrs): string|undefined`; `editor.decorate(blockType: string, tokenize: (text: string) => readonly {from,to,className}[])`, `editor.retokenized(): number`; mount `opts.decorations?: (doc) => readonly Decoration[]`.
