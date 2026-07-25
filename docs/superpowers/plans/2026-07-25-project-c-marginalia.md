# Project C — Marginalia (gloss+comment shared surface) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring Comments v2's depth (panel, reactions, deletion, rich replies) to the homepage editing flow, on ONE shared surface with gloss — two island types, distinct affordances — and reconcile the homepage's mark resolution toward the model. Spec: `docs/superpowers/specs/2026-07-25-project-c-marginalia-surface-design.md`.

**Architecture:** Three independently-green landings. **(1)** Extract the DOM-free shared helpers (`readThreads`/`build*`/`Thread`/`Reply`, `layoutRail`, `blockToHtml`) into a new package `@zettel/marginalia` — a pure move proven zero-change by the golden + §6 panel gates. **(2)** The homepage gains a unified annotation reader (comments + glosses), one rail styled by type, and the Comments v2 panel — with the affordance matrix enforced (glosses have no reply/reaction). **(3)** A differential test over the real `site/homepage.zettel` compares the homepage's `marksInRange` (seq-LWW) against the model's `attributesAt` (id-order); on agreement the migration is byte-identical, on disagreement the findings are surfaced to Julian and the golden is re-blessed by hand — never silently.

**Tech Stack:** TypeScript; `packages/` workspace package (pnpm + `tsc -b` references); `@zettel/model`/`@zettel/island-comment`/`@zettel/island-gloss`; `tools/homepage` web (esbuild, jsdom via root devDep, Playwright for geometry); Node `node:test`.

## Global Constraints

- **The type name is the publish boundary.** `comment` never publishes; `gloss` always publishes. No `kind`/`audience` prop. Two island types, one surface.
- **Affordance matrix (verbatim from the spec):**
  | | reply | react | resolve | retract | edit body |
  |---|:--:|:--:|:--:|:--:|:--:|
  | **comment** | ✓ | ✓ | ✓ | ✓ | — |
  | **gloss** | — | — | — | ✓ | ✓ |
  A gloss has **no reply affordance and no reaction picker, ever** (v1). Enforced by the affordance helper, asserted in tests.
- **`@zettel/marginalia` is DOM-free** (drop `"DOM"` from its tsconfig `lib`) — consumers include the headless CLI and (board task 4) `agent-client`. It depends only on `@zettel/model` + `@zettel/island-comment`; it must NOT import from `tools/**` (the `buildReplyRich`→`parseInline` blocker is dependency-inverted, Task 1.2).
- **Extraction is a pure move, zero behaviour change** — the publish golden gate (`tools/homepage/test/golden.test.ts`, round-trip identity against `site/index.html`) and Comments v2's §6 panel gates stay green as the proof.
- **The published page is never perturbed by the surface** (landings 1–2): panel/rail are overlay chrome; the golden gate stays byte-identical through landings 1 and 2.
- **Mark migration (landing 3) is conditional:** differential agrees everywhere → switch, golden byte-identical. Differential disagrees anywhere → surface the disagreements to Julian (which marks, which text, both readings), do **not** auto-switch, and the golden is re-blessed only by a deliberate, reviewed republish — never silently regenerated to pass the gate.
- **The dateline is Julian's alone** — no test/fixture touches it; no republish machinery regenerates it.
- **`collab-proto/src` keeps `Client`/`txn-io`/`doc-dir`** (board task 3's territory) — not moved here.
- **`tools/**` native type-stripping** where applicable (no parameter properties/enums/namespaces in tools); `packages/**` is normal TS. **Sandbox:** `node`/`npm` exec may be swallowed — use `dangerouslyDisableSandbox: true`, avoid `cd` in `&&` chains and `| tail`, prefer `(cd dir; …)`/`env -C`. `@zettel/*` symlinks may need additive mirroring in a worktree (never `pnpm install` from a worktree).

---

## LANDING 1 — `@zettel/marginalia` extraction (pure move)

### Task 1.1: Scaffold the package + move `layout.ts` (the clean move)

**Files:**
- Create: `packages/marginalia/package.json`, `packages/marginalia/tsconfig.json`, `packages/marginalia/src/index.ts`
- Create: `packages/marginalia/src/layout.ts` (moved from `tools/collab-proto/src/layout.ts`)
- Create: `packages/marginalia/src/layout.test.ts` (moved from `tools/collab-proto/test/layout.test.ts`)
- Delete: `tools/collab-proto/src/layout.ts`, `tools/collab-proto/test/layout.test.ts`
- Modify: root `tsconfig.json` (add the reference)

**Interfaces:**
- Produces: `@zettel/marginalia` exporting (from `src/index.ts` barrel) `layoutRail`, `type Card`, `type Placed`.

- [ ] **Step 1: Scaffold the package**

`packages/marginalia/package.json` (from island-comment's template, deps trimmed to what marginalia needs):

```json
{
  "name": "@zettel/marginalia",
  "version": "0.0.0",
  "type": "module",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "peerDependencies": {
    "@zettel/model": "workspace:*",
    "@zettel/island-comment": "workspace:*"
  },
  "devDependencies": {
    "@zettel/model": "workspace:*",
    "@zettel/island-comment": "workspace:*"
  }
}
```

`packages/marginalia/tsconfig.json` (drop `"DOM"` — DOM-free constraint enforced at compile):

```json
{ "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "rootDir": "src", "types": ["node"], "lib": ["ES2022"] },
  "include": ["src"] }
```

Root `tsconfig.json`: add `{ "path": "packages/marginalia" }` to the `references` array, after the `island-comment` entry. (`pnpm-workspace.yaml` already globs `packages/*` — no change.)

- [ ] **Step 2: Move `layout.ts` verbatim + its test**

`layout.ts` has **zero imports** (pure). Copy `tools/collab-proto/src/layout.ts` → `packages/marginalia/src/layout.ts` unchanged. Copy `tools/collab-proto/test/layout.test.ts` → `packages/marginalia/src/layout.test.ts`, updating its import from `../src/layout.ts` to `./layout.ts`. Create `packages/marginalia/src/index.ts` with `export * from "./layout.ts";`.

- [ ] **Step 3: Delete the originals + verify no dangling reference yet**

Delete `tools/collab-proto/src/layout.ts` + `tools/collab-proto/test/layout.test.ts`. (Consumers of `layoutRail` are updated in Task 1.3 — this step will leave `seam-demo.ts` + `homepage/main.ts` temporarily importing a deleted file; that's fine, they're fixed in 1.3 and nothing builds/tests them between here and there EXCEPT: run only the marginalia test this task.)

- [ ] **Step 4: Verify the package builds + layout test passes**

Run (from repo root): `env -C . ./node_modules/.bin/vitest run packages/marginalia` (or `node --test packages/marginalia/src/layout.test.ts` if layout stays node:test — match the original test's runner). Expected: PASS. Then `./node_modules/.bin/tsc -b packages/marginalia` — clean (proves the DOM-free lib compiles).

- [ ] **Step 5: Commit**

```bash
git add packages/marginalia tsconfig.json
git rm tools/collab-proto/src/layout.ts tools/collab-proto/test/layout.test.ts
git commit -m "feat(marginalia): scaffold @zettel/marginalia + move layoutRail (pure, zero-dep)"
```

---

### Task 1.2: Move `comments.ts` + `reply-render.ts`; dependency-invert `buildReplyRich`

**Files:**
- Create: `packages/marginalia/src/comments.ts` (moved), `packages/marginalia/src/reply-render.ts` (moved)
- Modify: `packages/marginalia/src/index.ts` (barrel), `packages/marginalia/src/comments.ts` (`buildReplyRich` signature)
- Delete: `tools/collab-proto/src/comments.ts`, `tools/collab-proto/src/reply-render.ts`
- Test: `packages/marginalia/src/marginalia.test.ts` (fresh Doc-level unit tests)

**Interfaces:**
- Consumes: `@zettel/model`, `@zettel/island-comment` (`commentThreadIsland`, `setResolved`, `react`, `summarizeReactions`, `CommentProps`, `ReactionSummary`).
- Produces: the barrel re-exports `readThreads`, `buildComment`, `buildReply`, `buildReplyRich` (**new signature**), `buildResolve`, `buildReact`, `buildRetractThread`, `buildRetractReply`, `COMMENT_MARK`, `MARGINALIA`, `blockToHtml`, `timesFromEnvelopes`, and the types `Thread`/`Reply`/`ReplyBlock`/`ReplyMarkSpan`.
- **`buildReplyRich` new signature** (dependency-inverted — the markdown parser stays a tools concern):
  ```ts
  interface InlinePara { readonly text: string; readonly spans: readonly ReplyMarkSpan[] }
  export const buildReplyRich = (doc: Doc, agent: AgentId, alloc: Allocator, handle: string, paras: readonly InlinePara[]): Transaction
  ```

- [ ] **Step 1: Move both files, drop the tools import**

Copy `tools/collab-proto/src/comments.ts` → `packages/marginalia/src/comments.ts` and `reply-render.ts` → `packages/marginalia/src/reply-render.ts`. In `comments.ts`:
- **Delete** the line `import { parseInline, type Span } from "../../md-import/src/markdown.ts";` (the one packages→tools import).
- Change `buildReplyRich` to accept pre-parsed paragraphs instead of a markdown string. The body of the loop stays identical except it iterates `paras` and uses each `para.text`/`para.spans` directly instead of `parseInline(para)`:

```ts
// A rich reply built from PRE-PARSED paragraphs (markdown parsing stays a tools concern — the
// package is DOM-free AND tools-free). Each InlinePara is { text, spans } exactly as the
// markdown parser emits, so the callsite parses and this builds the record ops. One transaction.
export interface InlinePara { readonly text: string; readonly spans: readonly ReplyMarkSpan[] }

export const buildReplyRich = (doc: Doc, agent: AgentId, alloc: Allocator, handle: string, paras: readonly InlinePara[]): Transaction => {
  const threadId = parsePositionId(handle);
  const slot = bodyDocOf(doc, threadId);
  const path = [{ islandId: threadId, slotId: "body" }];
  const source = paras.length > 0 ? paras : [{ text: "", spans: [] as readonly ReplyMarkSpan[] }];
  const base = positionCount(slot);
  const content: Run[] = [];
  const markSpecs: { from: number; to: number; type: string; value?: string }[] = [];
  let off = base;
  source.forEach((para, i) => {
    content.push(marker(alloc.alloc(1)[0]!, i === 0 ? REPLY_FIRST : REPLY_CONT));
    off += 1;
    for (const sp of para.spans) markSpecs.push({ from: off + sp.from, to: off + sp.to, type: sp.type, value: sp.value });
    if (para.text.length > 0) { content.push(text(alloc.alloc(para.text.length)[0]!, para.text)); off += para.text.length; }
  });
  const splice = spliceAt(slot, base, 0, content, undefined, path);
  const postSlot = applyToSlot(doc, threadId, splice);
  const markOps: MarkChange[] = markSpecs.map((m) => addMark(postSlot, m.from, m.to, m.type, alloc.alloc(1)[0]!, m.value, path));
  return tx(meta("reply", agent), splice, ...markOps);
};
```

In `reply-render.ts`: change `import type { ReplyBlock, ReplyMarkSpan } from "./comments.ts";` (now intra-package — same path, works). Extend the barrel `index.ts`: `export * from "./comments.ts"; export * from "./reply-render.ts";`.

- [ ] **Step 2: Write fresh Doc-level unit tests (marginalia owns no Client)**

Create `packages/marginalia/src/marginalia.test.ts` — construct `Doc`s directly (no `Client`, no `importMarkdown`), exercising the moved public helpers. Cover: `buildComment` → `readThreads` sees one open thread; `buildReplyRich` with a two-`InlinePara` input → `readThreads(...).replies[0].blocks` has 2 blocks with the right mark spans; `blockToHtml` of a block with a bold span → `<strong>`; `buildRetractThread` → thread absent by default, present under `showDeleted`. (Mirror the assertions from the collab-proto tests but drive them through the public API with hand-built `Doc`s + a `createAllocator`.) This is the package's own gate.

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, text, createAllocator, apply, tx, pid } from "@zettel/model"; // confirm names
import { registerCommentIsland } from "@zettel/island-comment";
import { buildComment, buildReplyRich, readThreads, blockToHtml } from "./index.ts";
registerCommentIsland();
// ... construct a doc with a text block, buildComment over a range, buildReplyRich with
// [{text:"a b", spans:[{type:"bold",from:2,to:3}]}], assert readThreads/blocks/blockToHtml.
```

- [ ] **Step 3: Delete the originals**

`git rm tools/collab-proto/src/comments.ts tools/collab-proto/src/reply-render.ts`. (The collab-proto tests that imported these — deletion/reactions/rich-reply/reply-render — are updated to import from `@zettel/marginalia` in Task 1.3, alongside the `buildReplyRich` callsite change.)

- [ ] **Step 4: Verify marginalia builds + unit tests pass**

Run: `./node_modules/.bin/vitest run packages/marginalia` (fresh unit tests) + `./node_modules/.bin/tsc -b packages/marginalia` — clean (no DOM, no tools import). Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/marginalia
git rm tools/collab-proto/src/comments.ts tools/collab-proto/src/reply-render.ts
git commit -m "feat(marginalia): move comments/reply-render; buildReplyRich takes pre-parsed paragraphs (tools-free)"
```

---

### Task 1.3: Update all consumers to `@zettel/marginalia`; adapt the `buildReplyRich` callsites

**Files:**
- Modify: `tools/collab-proto/src/client-core.ts`, `tools/collab-proto/web/seam-demo.ts`, `tools/homepage/web/main.ts`, `tools/zettel-cli/src/index.ts`
- Modify: `tools/collab-proto/test/{reactions,deletion,rich-reply,reply-render}.test.ts` (import specifiers + the `buildReplyRich`-driven cases)
- Modify: `tools/collab-proto/package.json` (add `@zettel/marginalia` dep; drop the moved tests from `test:model` if any moved — layout already left in 1.1)

**Interfaces:**
- Consumes: `@zettel/marginalia`. The `buildReplyRich` callers must now pre-parse markdown → `InlinePara[]` before calling.

- [ ] **Step 1: Repoint import specifiers**

Change these imports to `from "@zettel/marginalia"`:
- `client-core.ts:8` — `{ buildComment, buildReplyRich, buildResolve, buildReact, buildRetractThread, buildRetractReply, readThreads, type Thread }`.
- `seam-demo.ts:8-10` — the three imports (`comments`, `layout`, `reply-render`) collapse to one `from "@zettel/marginalia"`.
- `homepage/web/main.ts:8` — `{ layoutRail, type Card }`.
- `zettel-cli/src/index.ts:15` — `{ readThreads }`.
- The four collab-proto tests' `../src/comments.ts`/`../src/reply-render.ts` imports → `@zettel/marginalia`.

Add `"@zettel/marginalia": "workspace:*"` to `tools/collab-proto/package.json` deps (and `tools/homepage`, `tools/zettel-cli` if they don't already resolve it via the workspace — confirm; tools import packages by specifier).

- [ ] **Step 2: Adapt the `buildReplyRich` callsites to pre-parse**

`Client.reply` (`client-core.ts:249`) currently does `buildReplyRich(doc, this.agent, alloc, handle, markdown)`. The markdown parsing moves here. Add a tiny local `parseMarkdownToParas(markdown): InlinePara[]` in `client-core.ts` (or a shared tools helper) that does the `markdown.split(/\n{2,}/)...` + `parseInline` (imported from `../md-import/src/markdown.ts` — a tools→tools import, allowed) and maps `Span → ReplyMarkSpan`. Then `Client.reply` calls `buildReplyRich(doc, this.agent, alloc, handle, parseMarkdownToParas(markdown))`. Update `rich-reply.test.ts`'s direct `buildReplyRich` calls the same way (they pass markdown strings today).

```ts
// client-core.ts (tools — may import md-import, a tool)
import { parseInline } from "../md-import/src/markdown.ts";
const parseMarkdownToParas = (md: string): InlinePara[] =>
  md.split(/\n{2,}/).map((p) => p.replace(/\n/g, " ").trim()).filter((p) => p.length > 0)
    .map((p) => { const i = parseInline(p); return { text: i.text, spans: i.spans.map((s) => ({ type: s.type, from: s.from, to: s.to, value: s.value })) }; });
```

- [ ] **Step 3: Full-suite verification — the zero-change proof**

Run the affected suites; ALL must stay green (this is the pure-move proof):
- `env -C tools/collab-proto npm test` (collab-proto model + layout — layout now absent, comment tests via marginalia).
- `env -C tools/zettel-cli node --import tsx --test test/*.test.ts`.
- `env -C tools/homepage npm test` (the **golden gate**, 28 tests — must be byte-identical; the homepage only imports `layoutRail`, a pure move).
- `env -C tools/homepage node web/build.mjs` + `env -C tools/collab-proto node web/build.mjs` — both web bundles build.
- `./node_modules/.bin/vitest run packages/marginalia` + the §6 panel gates (now the reply-render/rich-reply tests via marginalia).

Expected: ALL PASS, golden byte-identical. If anything changed behaviour, the move wasn't pure — fix the extraction, don't paper over.

- [ ] **Step 4: Commit**

```bash
git add tools/collab-proto tools/homepage/web/main.ts tools/zettel-cli/src/index.ts
git commit -m "refactor: consumers import from @zettel/marginalia; buildReplyRich callers pre-parse markdown"
```

---

## LANDING 2 — panel port + affordance matrix on the homepage

### Task 2.1: Unified annotation reader + affordance helper (in `@zettel/marginalia`)

**Files:**
- Create: `packages/marginalia/src/annotations.ts`; Test: `packages/marginalia/src/annotations.test.ts`
- Modify: `packages/marginalia/src/index.ts` (barrel)

**Interfaces:**
- Consumes: `@zettel/model`; the gloss anchor mark types (`gloss`/`xrefgloss`) and `island-gloss`'s handle convention.
- Produces:
  - `type AnnotationType = "comment" | "gloss"`
  - `interface Affordances { readonly reply: boolean; readonly react: boolean; readonly resolve: boolean; readonly retract: boolean; readonly editBody: boolean }`
  - `export const affordances = (type: AnnotationType): Affordances` — the matrix as one source of truth (comment: all-but-editBody; gloss: retract+editBody only).
  - `export const readGlosses = (doc: Doc, opts?: { showDeleted?: boolean }): Gloss[]` — walk `islandType === "gloss"` islands, join each to its `gloss`/`xrefgloss` anchor mark op by `value === handle` (mirror `readThreads`'s COMMENT_MARK join), returning `{ handle, variant, anchor, anchorText, bodyText, deleted, deletedBy }`.
  - `export const readMarginalia = (doc: Doc, opts?) : Annotation[]` — the union: comments (from `readThreads`, `type:"comment"`) + glosses (from `readGlosses`, `type:"gloss"`), each carrying `type`, `handle`, `anchor`, and `affordances(type)`.

- [ ] **Step 1: Write the failing test**

`annotations.test.ts`: construct a doc with a comment thread AND a gloss island (via `commentThreadIsland` + `glossIsland`, each with an anchor mark), assert `readMarginalia` returns both with correct `type` + `affordances` (gloss: `reply:false, react:false, resolve:false, retract:true, editBody:true`; comment: `reply:true, react:true, resolve:true, retract:true, editBody:false`). Assert `readGlosses` finds the gloss with its anchor + bodyText.

- [ ] **Step 2: Run → fail** (module not defined). `./node_modules/.bin/vitest run packages/marginalia/src/annotations.test.ts`.

- [ ] **Step 3: Implement `annotations.ts`**

`affordances` is a literal table. `readGlosses` mirrors `readThreads` (`comments.ts`): build a `markByHandle` map from `doc.markOps` where `op.type ∈ {"gloss","xrefgloss"} && op.action === "add"`, keyed by `String(op.value)`; walk `doc.store.runs()` for `r.kind === "island" && r.islandType === "gloss"` (skip `r.deleted` unless `showDeleted`); for each, `handle = serializePositionId(r.id)`, look up its mark, resolve the anchor (`resolveAnchor` on `mark.start`/`mark.end`), read `bodyText` from the body slot (`materialize` of `r.slots["body"]`), read `variant` from `r.props`. `readMarginalia` concatenates `readThreads(doc,opts).map(t => ({type:"comment", ...t, affordances: affordances("comment")}))` and `readGlosses(doc,opts).map(g => ({type:"gloss", ...g, affordances: affordances("gloss")}))`.

- [ ] **Step 4: Run → pass** + `tsc -b packages/marginalia` clean.

- [ ] **Step 5: Commit** — `feat(marginalia): readMarginalia (comments+glosses) + affordance matrix helper`.

---

### Task 2.2: Homepage rail renders both types, styled by type

**Files:**
- Modify: `tools/homepage/web/main.ts` (`renderRail`, `paintComments`, `buildSlip`), `tools/homepage/web/*.css`/inline styles

**Interfaces:**
- Consumes: `readMarginalia` (Task 2.1). The rail's `buildSlip` gains a type-styled card (comment vs gloss); `paintComments` paints both anchor types (comment highlight + gloss highlight).

- [ ] **Step 1** — Change `renderRail` to iterate `readMarginalia(client.doc, { showDeleted })` (via a `client.marginalia()` accessor or `readMarginalia(client.doc)` directly) instead of `client.threads()`; filter to `!resolved && anchor` for comments, glosses always shown when they have an anchor. `buildSlip(annotation)` styles by `annotation.type` (`.slip.comment` vs `.slip.gloss`). `paintComments` adds a second Highlight (`CSS.highlights.set("gloss", …)`) for gloss anchors. Keep `activeHandle`/layout unchanged.

- [ ] **Step 2** — `node web/build.mjs` clean; the **golden gate stays byte-identical** (rail is overlay chrome, not the published page). jsdom structure test (region-editors.test.ts's `installDom` pattern): a doc with one comment + one gloss → the rail DOM has a `.slip.comment` and a `.slip.gloss`.

- [ ] **Step 3: Commit** — `feat(homepage/web): rail renders comments + glosses, styled by type`.

---

### Task 2.3: The panel on the homepage — comment content + gloss content (affordance-gated)

**Files:**
- Modify: `tools/homepage/web/main.ts` (panel drawer + `renderPanel`); `seam-demo`'s panel code is the reference — **do not re-derive**, port it reading through `@zettel/marginalia`.
- Test: `tools/homepage/web/panel.test.ts` (jsdom)

**Interfaces:**
- Consumes: `@zettel/marginalia` (`readMarginalia`, `blockToHtml`, `buildReply`/`buildReact`/`buildResolve`/`buildRetract*`, `affordances`), the homepage's `client`/`post`/`freshAlloc`. Panel state module-`let` (open handle, width) — never a record op.
- Produces: a drawer opened by a rail card click, rendering the annotation by type:
  - **comment**: anchor excerpt (orphan-card when `anchorText===""`), replies (author · time · `blockToHtml(blocks)`), reaction chips + picker, resolve/retract.
  - **gloss**: anchor excerpt, the gloss body, retract — **guarded by `affordances(type)`: no reply row, no reaction picker** (assert this).

- [ ] **Step 1: Port the panel shell + comment content** from `seam-demo.ts` (Tasks 4–6 of the 3a panel plan) into `homepage/web/main.ts`, reading via `readMarginalia`. The drawer/CSS mirror the 3a panel; times via the homepage's own envelope correlation (or `timesFromEnvelopes` if the homepage retains envelopes). Reaction dispatch uses the homepage's `client.commitLocal(buildReact(...))` + `post`, not `editor.dispatch` (the homepage drives the headless `Client`, not a mounted editor — confirm the homepage's local-commit path).

- [ ] **Step 2: Affordance-gate the gloss panel** — when `annotation.type === "gloss"`, render the excerpt + body + a Retract button, and render **no** reply input and **no** reaction row (`affordances("gloss").reply === false && .react === false`). Gloss body editing is Task 2.4 (this task shows the body read-only + a Retract).

- [ ] **Step 3: jsdom test** (installDom pattern): open the panel for a comment → assert reply input + reaction row present; open it for a gloss → assert reply input + reaction row ABSENT and a Retract present. This is the affordance-matrix gate rendered as UI truth.

- [ ] **Step 4** — `node web/build.mjs` clean; golden gate byte-identical.

- [ ] **Step 5: Commit** — `feat(homepage/web): comment/gloss panel with affordance matrix (gloss: no reply, no reactions)`.

---

### Task 2.4: SPIKE — gloss-body editing in the panel (with the on-page fallback)

**Files:**
- Modify: `tools/homepage/web/main.ts` (panel gloss "edit" affordance); possibly `tools/homepage/web/region-editors.ts` or a new `panel-editor.ts`
- Test: `tools/homepage/web/panel-editor.test.ts` (jsdom)

**Interfaces:**
- The pin: verify whether an editor can mount over a gloss island's **body-slot sub-doc inside panel DOM**. `RegionEditors` is on-page-`[data-pos]`-bound (map: `mountAll` queries `pageEl`, routing keys on top-level offsets, no `bodyDocOf`/path fold-back). The gloss island already has an on-page `data-z-slot` editable host (`island-gloss` view facet).

- [ ] **Step 1: SPIKE the ambitious path (timeboxed).** Attempt a panel-hosted mount over the body slot: a `bodyDocOf(full, glossId)` extract + `createEditor({ doc: bodySlot, agent, alloc })` mounted into a panel `<div>`, with `onCommit` folding back a **path-scoped** txn (`path=[{islandId, slotId:"body"}]`) through `client.commitLocal`. Write a jsdom test asserting a panel-hosted edit commits a **record-native txn whose ops carry the body-slot path**. If it works cleanly (teardown on panel close, no page↔panel focus fight), adopt it.

- [ ] **Step 2: If the spike fights it (likely, per the map) — adopt the fallback:** the panel's gloss "Edit" button **focuses/scrolls the gloss's existing on-page `data-z-slot` slip host** (already editable via the island-host mount) rather than embedding an editor in the drawer. The panel shows the body read-only + an "Edit on page" affordance; clicking it closes/pins the panel and moves the caret into the on-page slip. **Name which path was taken in the commit + report.**

- [ ] **Step 3: jsdom test** for whichever landed: ambitious → a panel-hosted edit commits a body-slot-path txn; fallback → clicking "Edit" focuses the on-page host element (assert `document.activeElement` is the slip host, or that the affordance targets the right `data-z-slot`).

- [ ] **Step 4** — build clean; golden gate byte-identical.

- [ ] **Step 5: Commit** — `feat(homepage/web): gloss-body editing via <panel-hosted mount | on-page slip focus> (spike outcome: <which>)`.

---

## LANDING 3 — mark reconciliation toward the model (conditional)

### Task 3.1: The differential test — `marksInRange` vs `attributesAt` over the real record

**Files:**
- Test/tool: `tools/homepage/test/mark-resolution-differential.test.ts`

**Interfaces:**
- Consumes: `loadDoc` (`tools/collab-proto/src/doc-dir.ts`) to load `site/homepage.zettel`; `record.ts`'s resolver (export `marksInRange`'s core as a pure `resolveMarksSeqLWW(doc, from, to)` if needed) and the model's `attributesAt`.

- [ ] **Step 1: Build the differential.** Load `site/homepage.zettel` (base.json + txns) via `loadDoc` (pattern: `newsprint.test.ts`/`gloss-migration.test.ts`). For every inline mark op range in the doc, resolve the winner two ways — the homepage's seq-LWW (`type|s|e`, append-order) and the model's `attributesAt` (per-offset, `type`, `pidCompare` id-order) — and collect every position where they disagree: `{ type, from, to, text, seqLWWReading, attributesAtReading }`.

- [ ] **Step 2: Run it and REPORT (do not switch yet).** The test's job is to print, deterministically, either "AGREE over the whole record" or the full list of disagreements with both readings + the spanned text. Assert nothing that would fail on disagreement — this test is a **finding-surfacer**, not a pass/fail gate (its output is the input to Julian's decision). Commit it with the captured output in the report.

- [ ] **Step 3: Commit** — `test(homepage): differential — homepage seq-LWW vs model attributesAt over homepage.zettel`.

---

### Task 3.2: Migrate `record.ts` — conditional on the differential

**Files:**
- Modify: `tools/homepage/src/record.ts` (`marksInRange` → model's `attributesAt` semantics) — **only if the differential agrees, or after Julian's reviewed re-bless**

**This task's steps branch on Task 3.1's outcome. Do NOT auto-switch.**

- [ ] **Step 1: Read the differential output (Task 3.1).**
  - **If AGREE everywhere:** proceed to Step 2 (the switch is latent-bug-free, golden byte-identical).
  - **If DISAGREE anywhere:** STOP. Surface the disagreements to Julian as findings (which marks, which text, both readings — from Task 3.1's output). The switch does **not** happen in this session without Julian's decision — he decides whether the model's id-order is correct (re-bless the golden as a deliberate republish, dateline untouched) or whether the migration ops must be re-authored with dominating ids first. Report BLOCKED-on-review; the unified surface (landings 1–2) is already shipped. **Do not silently regenerate the golden.**

- [ ] **Step 2 (agree-branch only): Switch `record.ts`'s resolver** to the model's semantics (`attributesAt`-equivalent: key by `type`, tie-break by `pidCompare` id-order, half-open `[s,e)`). Run `env -C tools/homepage npm test` — the **golden gate must be byte-identical** (that is the proof it was latent-bug-free). If the golden changes on the agree-branch, the differential was wrong — re-check, do not re-bless.

- [ ] **Step 3: Commit** (agree-branch) — `fix(homepage): resolve inline marks by model id-order (attributesAt), differential agreed, golden byte-identical`.

---

## Self-Review

**Spec coverage:** §1 two-types (no `kind`) → Global Constraints + Task 2.1 affordance helper. §2 affordance matrix → Task 2.1 (`affordances`), 2.3 (gloss panel gating), 2.3 Step 3 gate. §3 `@zettel/marginalia` home + parseInline finding → Landing 1 (Task 1.2 dependency inversion). §4 one rail + panel → Tasks 2.2, 2.3; gloss-body edit → 2.4 (spike + fallback). §5 mark reconciliation, both branches → Landing 3 (3.1 differential surfaces, 3.2 conditional switch, never silent re-bless, dateline untouched). §6 three landings → the three landing groups, each with its own green gate. §7 slice 2 deferred → not in this plan.

**Placeholder scan:** Task 2.4 is an explicit spike with a named fallback (the pin demanded discovering it in the plan) — the fallback is fully specified, so it is not a placeholder; the ambitious path is timeboxed with a concrete adopt/fall-back criterion. Task 3.2 branches on 3.1's runtime output — the branch condition and both arms are spelled out. Test bodies for the pure helpers (1.1, 1.2, 2.1, 3.1) carry concrete assertions; the ported panel tasks (2.2, 2.3) reference the seam-demo panel as the source to port (not re-derive) — the exact DOM is that existing, reviewed code.

**Type consistency:** `readMarginalia`/`readGlosses`/`affordances`/`Annotation`/`Affordances`/`InlinePara` used consistently across 2.1–2.3. `buildReplyRich`'s inverted signature (`InlinePara[]`) is threaded through the callsite change (1.3) and the homepage panel's reply path (2.3). `marksInRange`/`attributesAt` are the two named resolvers throughout Landing 3.

**Landing independence:** Landing 1 lands green alone (unblocks CLI/agent-client). Landing 2 lands green on top (surface shipped). Landing 3 is isolated last, and its risky arm is Julian-gated — the surface is not hostage to the convergence question.

---

## Roadmap

This is Project C **slice 1**. Slice 2 (named in the spec §7): promote-to-gloss, gloss-body comments (discussion anchored inside a gloss body), the full composting cycle. Also downstream: package the markdown subset → relocate each island's domain logic to its own package (marginalia keeps only cross-island pieces); reactions on glosses (deferred, not forbidden); the Comments v2 slice 3c composer + slice 4 links.
