# Reply Block Types Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The reply format carries block types, so a list typed in the composer *or* written through `zettel reply` reaches the record as a list — and anything the format cannot keep is refused loudly rather than flattened.

**Architecture:** `markerType` goes on saying "a reply starts here"; a `turnInto` mark says what the block is. Effective type resolves as `blockTypeAt(slot, markerOffset) ?? "paragraph"`. Nothing about `opensNewReply` changes — that is the design's central property, and Task 2's gate exists to keep it true.

**Tech Stack:** TypeScript · vitest (`packages/`) · `node --test` + tsx (`tools/collab-proto`, `tools/zettel-cli`) · Playwright (`tools/newsprint/e2e`)

**Spec:** `docs/superpowers/specs/2026-08-07-reply-block-types-design.md` (approved 2026-08-07). Read § 2 and § 4.1 before Task 1 — the fallback subtlety there is the thing most likely to be "simplified" into a bug.

## Global Constraints

- **Accepted kinds (R-1, binding):** `list-item`, `ordered-list-item`, `task-list-item`, `blockquote`, `code`. **No headings. No images.** Images are out as *scope, not principle* — keep that annotation wherever the set is written down.
- **Refusal is whole-write, never per-block (R-2).** Accepting four blocks and dropping the fifth is a silent edit of the author's text. The message names the offending block **and** the accepted set.
- **Flat lists only (R-3).** Nested input is *refused*, never silently unindented.
- **`?? "paragraph"`, never `?? markerType`.** The first block's raw type is `"reply"`, a boundary signal. Falling back to it leaks the delimiter into the reading API.
- **Never touch `opensNewReply`.** If a task seems to need it changed, stop and re-read spec § 2.
- **A claim about content is verified at the record** (`42c65ef` doctrine). Gates about stored content assert on the record, never on a DOM or a renderer.
- House rules: **red-first**, and **mutation-proof** for load-bearing gates — delete the guarded line, the gate must go red *for the right reason*.
- Do not push to any remote. Do not touch `site/homepage.zettel/` (frozen).

---

## Pre-flight measurements — already taken, do not redo

Both were run during planning on 2026-08-07. Recorded here so execution does not repeat them, and so a future reader can tell measurement from assumption.

### M-1 · Consumer inventory (the enumerated denominator)

"Readers learn kinds" needs a denominator, or a missed consumer renders a list item as a bare paragraph — quieter than the original defect, same family. Found by grep for the type names **and** for structural access (`.blocks`, `blockToHtml`, `replyToMarkdown`), because a consumer that never names the type is invisible to a type-name grep.

| # | Consumer | File | Role |
|---|---|---|---|
| 1 | `parseMarkdownToParas` | `tools/collab-proto/src/client-core.ts:295` | **produces** `InlinePara[]` (CLI **and** browser) |
| 2 | `parseMentions` | `packages/marginalia/src/mentions.ts` | transforms `InlinePara[]` |
| 3 | `buildReplyRich` | `packages/marginalia/src/comments.ts:94` | **builds** the record |
| 4 | `buildEditReply` | `packages/marginalia/src/comments.ts:258` | **builds** the record (edit path) |
| 5 | `readReplies` | `packages/marginalia/src/comments.ts:529` | **produces** `ReplyBlock[]` |
| 6 | `blockToHtml` | `packages/marginalia/src/reply-render.ts:50` | renders a block's **inline** HTML |
| 7 | newsprint pane | `tools/newsprint/web/pane.ts:145` | wraps each block in `<p class="turn-body">` |
| 8 | homepage panel | `tools/homepage/web/panel.ts:165` | wraps each block in `<p>` |
| 9 | collab-proto seam demo | `tools/collab-proto/web/seam-demo.ts:354` | wraps each block in `<p>` |
| 10 | `replyToMarkdown` | `tools/newsprint/web/turn-editor.ts:42` | seeds the **edit box** |
| 11 | newsprint `marginalia.ts` | `tools/newsprint/web/marginalia.ts:31` | pass-through of `r.blocks` |
| 12 | CLI `renderThread` | `tools/zettel-cli/src/reading.ts:172` | **reads `reply.text`, not `reply.blocks`** |

**Two findings the inventory produced, which the spec's § 4.3 understated:**

- **`blockToHtml` has three production call sites, not one** (#7, #8, #9). Each chooses its own block-level wrapper element. So "learn kinds" is not a change to `blockToHtml` alone — see Task 7.
- **The CLI renderer does not consume `ReplyBlock` at all** (#12). It reads `reply.text`, the flattened whole-reply string. Teaching it kinds is a *change of data source*, not a formatting tweak — see Task 8.

**Re-run before Task 7** if the branch has been open a while:

```bash
grep -rn "ReplyBlock\|InlinePara\|blockToHtml\|replyToMarkdown" \
  --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=.claude . | grep -v "\.md:"
```

### M-2 · Historical continuation `markerType` scan

`?? "paragraph"` deliberately ignores `markerType` for replies. Correct for everything `buildReplyRich` has ever minted — but if a historical writer set a continuation's `markerType` directly, that block silently retypes to paragraph the day the fallback lands.

Scanned all 7 records in the repo (worktree copies are duplicates), read-only, homepage included:

| record | body slots | reply-body markers | non-`{reply,paragraph}` |
|---|---|---|---|
| `thesis.zettel` | 4 | 14 | 0 |
| `test.zettel` | 2 | 1 | 0 |
| `docs/roadmap.zettel` | 9 | 173 | 0 |
| `docs/collab-stress.zettel` | 3 | 20 | 0 |
| `docs/replying-to-alex.zettel` | 20 | 114 | 0 |
| `docs/margin.zettel` | 13 | 57 | 0 |
| `site/homepage.zettel` | 37 | 45 | 0 |
| **TOTAL** | **88** | **424** | **0** |

**The scan was proven capable of reporting non-zero** before its zero was believed: widening the predicate to `t !== "reply"` reported **107 offenders** over two records. A scan that has never returned non-zero is decorative.

**Result: the fallback's safety is measured, not presumed.** No migration note needed. Script preserved at `scratchpad/scan-continuations.ts`; re-run it if a record is imported from outside this repo.

---

## File Structure

**Modified — record layer (`packages/marginalia/src/`)**
- `comments.ts` — `InlinePara`/`ReplyBlock` gain `kind`; `buildReplyRich` emits `turnInto`; `readReplies` resolves it; `buildEditReply` retires a stale kind
- `reply-render.ts` — gains `blocksToHtml` (the grouping fold); `blockToHtml`'s contract is **unchanged**
- `reply-markdown.ts` — **new.** Blocks → markdown, in one place, for both the edit box and the CLI

**Modified — tools**
- `tools/collab-proto/src/client-core.ts` — `parseMarkdownToParas` uses the block parser; the refusal lives here
- `tools/newsprint/web/turn-editor.ts` — `replyToMarkdown` delegates to the package
- `tools/newsprint/web/pane.ts`, `tools/homepage/web/panel.ts`, `tools/collab-proto/web/seam-demo.ts` — adopt `blocksToHtml`
- `tools/zettel-cli/src/reading.ts` — `renderThread` reads `reply.blocks`
- `tools/newsprint/web/surfaces.ts` — `REPLY_FEATURES.blocks` re-derived

**Already committed (`806ae7e`)** — do not rewrite: `packages/marginalia/src/reply-blocktype-probe.test.ts`, `tools/collab-proto/test/reply-blocktype-roundtrip.test.ts`.

---

## Task 1: `kind` on the reply types, and `buildReplyRich` emits it

**Files:**
- Modify: `packages/marginalia/src/comments.ts:88` (`InlinePara`), `:94` (`buildReplyRich`), `:341` (`ReplyBlock`)
- Test: `packages/marginalia/src/reply-blocktype.test.ts` (create)

**Interfaces:**
- Consumes: `turnInto`, `blockTypeAt`, `addMark` from `@zettel/model`
- Produces: `ReplyBlockKind`; `InlinePara.kind?`, `.lang?`, `.checked?`; `ReplyBlock.kind`, `.lang?`, `.checked?`

`kind` is **optional on `InlinePara`** (absent = paragraph) and **required on `ReplyBlock`**. Absence means paragraph because paragraph is the ground state, not a grant — the same reasoning `surfaces.ts` already gives for `paragraph` not being a `BlockFeature`. Producers may omit it; readers may not ignore it.

- [ ] **Step 1: Write the failing test**

```ts
// packages/marginalia/src/reply-blocktype.test.ts
import { test, expect, beforeAll } from "vitest";
import { doc, marker, text, createAllocator, apply } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { buildComment, buildReplyRich, readThreads, type InlinePara } from "./index.js";

beforeAll(() => registerCommentIsland());

const seedThread = () => {
  const alloc = createAllocator("julian", 0);
  const ids = alloc.alloc(12);
  const base = doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world"));
  const { txn, handle } = buildComment(base, "julian", alloc, 1, 6);
  return { doc: apply(base, txn), handle };
};

test("a list-item reply block reaches the record as a list item", () => {
  const { doc: seeded, handle } = seedThread();
  const alloc = createAllocator("julian", 100);
  const paras: InlinePara[] = [
    { text: "one", spans: [], kind: "list-item" },
    { text: "two", spans: [], kind: "list-item" },
  ];
  const after = apply(seeded, buildReplyRich(seeded, "julian", alloc, handle, paras));
  const reply = readThreads(after).find((t) => t.handle === handle)!.replies[0]!;
  expect(reply.blocks.map((b) => b.kind)).toEqual(["list-item", "list-item"]);
  expect(reply.blocks.map((b) => b.text)).toEqual(["one", "two"]);
});

test("an omitted kind reads back as paragraph", () => {
  const { doc: seeded, handle } = seedThread();
  const alloc = createAllocator("julian", 100);
  const after = apply(seeded, buildReplyRich(seeded, "julian", alloc, handle, [{ text: "plain", spans: [] }]));
  const reply = readThreads(after).find((t) => t.handle === handle)!.replies[0]!;
  expect(reply.blocks[0]!.kind).toBe("paragraph");
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run packages/marginalia/src/reply-blocktype.test.ts`
Expected: FAIL — `kind` does not exist on `InlinePara`, and `b.kind` is `undefined`.

- [ ] **Step 3: Add the types**

```ts
// comments.ts — near InlinePara
export type ReplyBlockKind =
  | "paragraph" | "list-item" | "ordered-list-item" | "task-list-item"
  | "blockquote" | "code";

export interface InlinePara {
  readonly text: string;
  readonly spans: readonly ReplyMarkSpan[];
  readonly objects?: readonly { readonly offset: number; readonly seat: string }[];
  // ABSENT = paragraph. Paragraph is the ground state, not a grant.
  readonly kind?: ReplyBlockKind;
  readonly lang?: string;        // `code` only
  readonly checked?: boolean;    // `task-list-item` only
}
```

And on the reading side:

```ts
export interface ReplyBlock {
  readonly text: string;
  readonly marks: readonly ReplyMarkSpan[];
  readonly objects?: readonly { readonly offset: number; readonly seat: string }[];
  readonly kind: ReplyBlockKind;   // REQUIRED: a reader may not ignore it
  readonly lang?: string;
  readonly checked?: boolean;
}
```

- [ ] **Step 4: Make `buildReplyRich` emit the mark**

Collect each paragraph's marker id as it is minted, then emit one `turnInto` per non-paragraph block. Marks resolve against `postSlot` (post-splice), exactly as the existing `addMark` loop does.

```ts
// inside buildReplyRich — replace the marker push so the id is retained
const markerIds: PositionId[] = [];
source.forEach((para, i) => {
  const mid = alloc.alloc(1)[0]!;
  markerIds.push(mid);
  content.push(marker(mid, i === 0 ? REPLY_FIRST : REPLY_CONT));
  off += 1;
  // ... existing span/object/text handling unchanged ...
});

// ... after `const postSlot = applyToSlot(doc, threadId, splice);`
const markOps: MarkChange[] = markSpecs.map((m) =>
  addMark(postSlot, m.from, m.to, m.type, alloc.alloc(1)[0]!, m.value, path));

// THE BLOCK KIND. markerType keeps saying "a reply starts here"; this says what the block IS.
source.forEach((para, i) => {
  const kind = para.kind ?? "paragraph";
  if (kind === "paragraph") return;
  markOps.push(turnInto(postSlot, markerIds[i]!, kind, alloc.alloc(1)[0]!, path));
});

return tx(meta("reply", agent), splice, ...markOps);
```

- [ ] **Step 5: Make `readReplies` resolve it**

The internal block record must retain the marker's own offset. **Capture `offset` directly — do
not derive it as `start - 1`.** `start` is `live ? offset + 1 : offset` (`comments.ts:541`), so
`start - 1` is off by one for a tombstoned marker, which `readThreads(doc, {showDeleted: true})`
reaches. A deleted marker occupies no live offset and its `blockTypeAt` is meaningless either
way; capturing `offset` keeps the live case exactly right and the dead case harmless.

```ts
// in the marker branch, BEFORE `offset += 1`:
const markerOffset = offset;
// where a block is pushed (both the new-reply and continuation arms):
current.blocks.push({ text: "", start, end: start, objects: [], markerOffset });

// where blocks are flushed into the Reply:
blocks: current.blocks.map((b) => ({
  text: b.text,
  marks: blockMarks(body, b.start, b.end),
  ...(b.objects.length > 0 ? { objects: b.objects } : {}),
  // ?? "paragraph", NEVER ?? markerType -- the first block's raw type is "reply", a boundary
  // signal, and falling back to it would leak the delimiter into the reading API.
  kind: (blockTypeAt(body, b.markerOffset) ?? "paragraph") as ReplyBlockKind,
})),
```

- [ ] **Step 6: Run the test and confirm it passes**

Run: `npx vitest run packages/marginalia/src/reply-blocktype.test.ts`
Expected: PASS (2 tests)

- [ ] **Step 7: Run the whole package — the boundary must be untouched**

Run: `npx vitest run packages/marginalia`
Expected: PASS. `reply-boundary.test.ts` and `reply-blocktype-probe.test.ts` are the ones that matter; if either goes red, the mark is disturbing segmentation and the design is violated.

- [ ] **Step 8: Mutation-prove the fallback**

Change `?? "paragraph"` to `?? "reply"` temporarily. Expected: the first block of every reply reads back as kind `"reply"` and the "omitted kind reads back as paragraph" test goes red. Restore. This proves the fallback choice is load-bearing rather than decorative.

- [ ] **Step 9: Commit**

```bash
git add packages/marginalia/src/comments.ts packages/marginalia/src/reply-blocktype.test.ts
git commit -m "marginalia: a reply block carries its kind in a mark, not in markerType"
```

---

## Task 2: The boundary gate (G-2)

**Files:**
- Test: `packages/marginalia/src/reply-blocktype.test.ts` (extend)

This is the gate that keeps the design's central property true as the rest of the slice lands. It is separate from Task 1 so a reviewer can reject it independently.

**Interfaces:**
- Consumes: `buildReplyRich` with `kind` (Task 1)

- [ ] **Step 1: Write the gate**

```ts
test("G-2: two same-agent replies stay two, even when both are retyped", () => {
  const { doc: seeded, handle } = seedThread();

  const a = createAllocator("julian", 100);
  const afterFirst = apply(seeded, buildReplyRich(seeded, "julian", a, handle,
    [{ text: "first", spans: [], kind: "list-item" }]));

  const b = createAllocator("julian", 200);
  const afterSecond = apply(afterFirst, buildReplyRich(afterFirst, "julian", b, handle,
    [{ text: "second", spans: [], kind: "blockquote" }]));

  const replies = readThreads(afterSecond).find((t) => t.handle === handle)!.replies;
  // Same agent twice: opensNewReply's other two arms cannot rescue this. Only the untouched
  // markerType="reply" keeps them apart.
  expect(replies.length, "retyping must not merge two same-agent replies").toBe(2);
  expect(replies.map((r) => r.blocks[0]!.kind)).toEqual(["list-item", "blockquote"]);
});
```

- [ ] **Step 2: Run it and confirm it passes**

Run: `npx vitest run packages/marginalia/src/reply-blocktype.test.ts -t "G-2"`
Expected: PASS

- [ ] **Step 3: Mutation-prove it**

In `buildReplyRich`, replace the `turnInto` emission with a direct marker retype — mint the first block's marker as `para.kind` instead of `REPLY_FIRST`:

```ts
content.push(marker(mid, i === 0 ? (para.kind ?? REPLY_FIRST) : REPLY_CONT));
```

Run the gate. Expected: **RED with `expected 1 to be 2`** — the two replies fold. This is the § 2 hazard reproduced through the shipping builder. Restore the `turnInto` version.

- [ ] **Step 4: Commit**

```bash
git add packages/marginalia/src/reply-blocktype.test.ts
git commit -m "gate: retyping a reply block must not merge two same-agent replies"
```

---

## Task 3: `parseMarkdownToParas` parses blocks, and refuses what the format cannot keep

**Files:**
- Modify: `tools/collab-proto/src/client-core.ts:295`
- Test: `tools/collab-proto/test/reply-block-parse.test.ts` (create)

This is where R-1, R-2 and R-3 land. It fixes **both** callers at once.

**Interfaces:**
- Consumes: `parse as parseMarkdown` (already imported at `client-core.ts:13`), `ReplyBlockKind` (Task 1)
- Produces: `parseMarkdownToParas(md): InlinePara[]`, throwing on an unaccepted or nested block

- [ ] **Step 1: Write the failing tests**

```ts
// tools/collab-proto/test/reply-block-parse.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { readThreads } from "@zettel/marginalia";
import { importMarkdown } from "../../md-import/src/import.ts";

registerCommentIsland();

const seed = () => {
  const base = importMarkdown("Hello world paragraph here.\n", "import/md");
  const c = new Client("julian", base, []);
  const { handle } = c.comment(1, 6, 1000);
  return { c, handle };
};

// G-1 + G-3: the defect measured on 2026-08-07, asserted AT THE RECORD.
test("G-1/G-3: a two-item bullet list reaches the record as two list items", () => {
  const { c, handle } = seed();
  c.reply(handle, "- one\n- two", 1001);
  const blocks = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks;
  assert.deepEqual(blocks.map((b) => b.kind), ["list-item", "list-item"]);
  assert.deepEqual(blocks.map((b) => b.text), ["one", "two"]);
});

test("blockquote and code reach the record as themselves", () => {
  const { c, handle } = seed();
  c.reply(handle, "> quoted\n\n```\nx = 1\n```", 1001);
  const blocks = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks;
  assert.deepEqual(blocks.map((b) => b.kind), ["blockquote", "code"]);
});

// G-4: whole-write refusal. A "did it throw" assertion would pass a per-block drop; this cannot.
test("G-4: a heading refuses the WHOLE write, and the record is unwritten", () => {
  const { c, handle } = seed();
  const before = c.files().length;
  assert.throws(() => c.reply(handle, "ok para\n\n# a heading\n\nalso ok", 1001));
  assert.equal(c.files().length, before, "no txn was filed");
  assert.equal(readThreads(c.doc).find((t) => t.handle === handle)!.replies.length, 1,
    "only the opening comment exists -- not one accepted block was kept");
});

// G-5: the message names the offender and the accepted set.
test("G-5: the refusal names the offending block and the accepted set", () => {
  const { c, handle } = seed();
  try {
    c.reply(handle, "# a heading", 1001);
    assert.fail("expected a refusal");
  } catch (e) {
    const m = (e as Error).message;
    assert.match(m, /heading/, "names the offending block");
    assert.match(m, /list-item/, "names the accepted set");
  }
});

// G-6: nesting refuses rather than flattening (R-3).
test("G-6: a nested list refuses rather than being silently unindented", () => {
  const { c, handle } = seed();
  assert.throws(() => c.reply(handle, "- one\n  - nested", 1001), /nest|flat/i);
});

// G-8: marks still round-trip through the new parser.
test("G-8: inline marks survive the block parser", () => {
  const { c, handle } = seed();
  c.reply(handle, "plain **bold** here", 1001);
  const block = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks[0]!;
  assert.equal(block.text, "plain bold here");
  assert.ok(block.marks.some((m) => m.type === "bold"));
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `cd tools/collab-proto; node --import tsx --test test/reply-block-parse.test.ts`
Expected: FAIL. G-1/G-3 report `["paragraph"]` and `["- one - two"]` — the measured defect. G-4/G-5/G-6 fail because nothing throws.

> Use `;` not `&&` after `cd` — the nvm-wrapped `cd` returns non-zero and an `&&` chain silently runs nothing.

- [ ] **Step 3: Replace `parseMarkdownToParas`**

```ts
// client-core.ts — replaces the split/parseInline version at :295
const ACCEPTED_REPLY_KINDS = [
  "list-item", "ordered-list-item", "task-list-item", "blockquote", "code",
] as const;

// Images are out as SCOPE, not principle -- the door reopens without relitigating R-1.
const refuseBlock = (what: string): never => {
  throw new Error(
    `reply: a ${what} cannot be stored in a reply. ` +
    `Replies accept paragraphs plus: ${ACCEPTED_REPLY_KINDS.join(", ")}. ` +
    `Nothing was written.`,
  );
};

const inlineOf = (i: Inline): Pick<InlinePara, "text" | "spans"> => ({
  text: i.text,
  spans: i.spans.map((s) => ({ type: s.type, from: s.from, to: s.to, value: s.value })),
});

// THE REFUSAL IS WHOLE-WRITE: this runs to completion (or throws) BEFORE any op is minted, so a
// refused reply leaves the record untouched. Accepting four blocks and dropping the fifth is a
// silent edit of the author's text -- the same sin at finer grain.
const parseMarkdownToParas = (md: string): InlinePara[] => {
  const out: InlinePara[] = [];
  for (const b of parseMarkdown(md)) {
    if (b.kind === "heading") refuseBlock("heading");
    if (b.kind === "image") refuseBlock("image");
    if (b.kind === "paragraph") { out.push({ ...inlineOf(b.inline) }); continue; }
    if (b.kind === "blockquote") { out.push({ ...inlineOf(b.inline), kind: "blockquote" }); continue; }
    if (b.kind === "code") { out.push({ text: b.text, spans: [], kind: "code", ...(b.lang === undefined ? {} : { lang: b.lang }) }); continue; }
    if (b.kind === "list") {
      for (const item of b.items) {
        // R-3: flat only, and nested input REFUSES rather than being silently unindented.
        if (item.children.length > 0)
          throw new Error("reply: replies take flat lists today — a nested list cannot be stored. Nothing was written.");
        const kind = item.checked !== undefined ? "task-list-item" : b.ordered ? "ordered-list-item" : "list-item";
        out.push({
          ...inlineOf(item.inline), kind,
          ...(item.checked === undefined ? {} : { checked: item.checked }),
        });
      }
      continue;
    }
    refuseBlock(b.kind);
  }
  return out;
};
```

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `cd tools/collab-proto; node --import tsx --test test/reply-block-parse.test.ts`
Expected: PASS (6 tests)

- [ ] **Step 5: Mutation-prove G-4**

Change `refuseBlock` for headings into a `continue` (drop the block and keep going). Expected: **G-4 goes red on the `c.files().length` assertion**, not on a "did it throw" check — a per-block drop files a txn containing the two acceptable blocks. This is the gate Julian asked be protected from simplification; if a later reviewer proposes replacing it with `assert.throws` alone, this mutation is the argument against. Restore.

- [ ] **Step 6: Run the full suite**

Run: `cd tools/collab-proto; npm test`
Expected: PASS. Baseline before this task is **112/112**. If `rich-reply.test.ts` fails, it is because its local copy of `parseMarkdownToParas` has drifted from the real one — update the copy, do not weaken the source.

- [ ] **Step 7: Commit**

```bash
git add tools/collab-proto/src/client-core.ts tools/collab-proto/test/reply-block-parse.test.ts
git commit -m "reply: parse blocks instead of flattening them, and refuse the whole write otherwise"
```

---

## Task 4: The two-mark emit — `lang` and `checked`

**Files:**
- Modify: `packages/marginalia/src/comments.ts` (`buildReplyRich`)
- Test: `packages/marginalia/src/reply-blocktype.test.ts` (extend)

A fenced block's `lang` and a task item's `checked` are **also marks over the marker** (`marks.ts:72`, `input-rule-ops.ts:106`, `from-doc.ts:84`) — there is no attrs slot on a marker run. So these two kinds make the builder emit **two mark ops on one marker**, which is the one place an emit can be forgotten. Hence its own task and its own gate.

**Interfaces:**
- Consumes: `InlinePara.lang`, `InlinePara.checked` (Task 1); `addMark` from `@zettel/model`

- [ ] **Step 1: Write the failing test**

```ts
test("a fenced block carries BOTH its kind and its lang", () => {
  const { doc: seeded, handle } = seedThread();
  const alloc = createAllocator("julian", 100);
  const after = apply(seeded, buildReplyRich(seeded, "julian", alloc, handle,
    [{ text: "x = 1", spans: [], kind: "code", lang: "python" }]));
  const block = readThreads(after).find((t) => t.handle === handle)!.replies[0]!.blocks[0]!;
  expect(block.kind).toBe("code");
  expect(block.lang, "the second mark is the one that gets forgotten").toBe("python");
});

test("a task item carries BOTH its kind and its checked state", () => {
  const { doc: seeded, handle } = seedThread();
  const alloc = createAllocator("julian", 100);
  const after = apply(seeded, buildReplyRich(seeded, "julian", alloc, handle, [
    { text: "done", spans: [], kind: "task-list-item", checked: true },
    { text: "todo", spans: [], kind: "task-list-item", checked: false },
  ]));
  const blocks = readThreads(after).find((t) => t.handle === handle)!.replies[0]!.blocks;
  expect(blocks.map((b) => b.kind)).toEqual(["task-list-item", "task-list-item"]);
  expect(blocks.map((b) => b.checked)).toEqual([true, false]);
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `npx vitest run packages/marginalia/src/reply-blocktype.test.ts -t "carries BOTH"`
Expected: FAIL — `block.lang` and `block.checked` are `undefined`.

- [ ] **Step 3: Emit the second mark, and read it back**

In `buildReplyRich`, extend the kind loop:

```ts
source.forEach((para, i) => {
  const kind = para.kind ?? "paragraph";
  if (kind === "paragraph") return;
  const mid = markerIds[i]!;
  markOps.push(turnInto(postSlot, mid, kind, alloc.alloc(1)[0]!, path));
  // SECOND MARK on the SAME marker -- there is no attrs slot on a marker run.
  const off = offsetOf(postSlot, mid)!;
  if (kind === "code" && para.lang !== undefined)
    markOps.push(addMark(postSlot, off, off + 1, "lang", alloc.alloc(1)[0]!, para.lang, path));
  if (kind === "task-list-item" && para.checked !== undefined)
    markOps.push(addMark(postSlot, off, off + 1, "checked", alloc.alloc(1)[0]!, para.checked, path));
});
```

And in `readReplies`, alongside `kind`:

```ts
const attrs = attributesAt(body, b.markerOffset);
// ...
...(typeof attrs["lang"] === "string" ? { lang: attrs["lang"] } : {}),
...(typeof attrs["checked"] === "boolean" ? { checked: attrs["checked"] } : {}),
```

- [ ] **Step 4: Run and confirm pass**

Run: `npx vitest run packages/marginalia/src/reply-blocktype.test.ts`
Expected: PASS

- [ ] **Step 5: Mutation-prove the second emit**

Delete the `lang` `addMark` line only. Expected: the `kind` assertion still passes and **only** the `lang` assertion goes red — proving the gate distinguishes "emitted one mark" from "emitted both". Restore.

- [ ] **Step 6: Commit**

```bash
git add packages/marginalia/src/comments.ts packages/marginalia/src/reply-blocktype.test.ts
git commit -m "marginalia: a code block keeps its lang and a task item its checked state"
```

---

## Task 5: The edit path must not leave a stale kind behind

**Files:**
- Modify: `packages/marginalia/src/comments.ts:258` (`buildEditReply`)
- Test: `packages/marginalia/src/edit-reply.test.ts` (extend)

`buildEditReply` **preserves the reply's first marker** and replaces only what follows (`:268-270`). So a `blockType` mark anchored to that surviving marker outlives the edit. Edit a list reply into a paragraph and the first block silently stays a list item.

ADR 019 is the mechanism: a `remove` **names the op id it retires**. Retire by name; do not attempt to overwrite with a competing claim.

**Interfaces:**
- Consumes: `retireMark` from `@zettel/model` (already used by `buildRetractThread`, `comments.ts:331`)

- [ ] **Step 1: Write the failing test**

```ts
test("editing a list reply into a paragraph clears the surviving marker's kind", () => {
  const { doc: seeded, handle } = seedThread();
  const alloc = createAllocator("julian", 100);
  const after = apply(seeded, buildReplyRich(seeded, "julian", alloc, handle,
    [{ text: "was a list", spans: [], kind: "list-item" }]));
  const replyHandle = readThreads(after).find((t) => t.handle === handle)!.replies[0]!.handle;

  const e = createAllocator("julian", 300);
  const edited = apply(after, buildEditReply(after, "julian", e, handle, replyHandle,
    [{ text: "now a paragraph", spans: [] }]));

  const block = readThreads(edited).find((t) => t.handle === handle)!.replies[0]!.blocks[0]!;
  expect(block.text).toBe("now a paragraph");
  expect(block.kind, "the surviving marker must not keep its old kind").toBe("paragraph");
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `npx vitest run packages/marginalia/src/edit-reply.test.ts -t "clears the surviving"`
Expected: FAIL — `expected 'list-item' to be 'paragraph'`.

- [ ] **Step 3: Retire the stale claim, and apply the new one**

```ts
// buildEditReply, after the splice is built and postSlot resolved.
// The FIRST marker survives the edit; its old blockType/lang/checked claims must not.
const firstMarkerId = parsePositionId(replyHandle);
const stale = liveMarkClaimsOn(doc, threadId, firstMarkerId, ["blockType", "lang", "checked"]);
const retirements = stale.map((opId) => retireMark(opId, alloc.alloc(1)[0]!));

const firstKind = source[0]?.kind ?? "paragraph";
const reapply: MarkChange[] = [];
if (firstKind !== "paragraph") {
  reapply.push(turnInto(postSlot, firstMarkerId, firstKind, alloc.alloc(1)[0]!, path));
  const off = offsetOf(postSlot, firstMarkerId)!;
  if (firstKind === "code" && source[0]?.lang !== undefined)
    reapply.push(addMark(postSlot, off, off + 1, "lang", alloc.alloc(1)[0]!, source[0].lang, path));
  if (firstKind === "task-list-item" && source[0]?.checked !== undefined)
    reapply.push(addMark(postSlot, off, off + 1, "checked", alloc.alloc(1)[0]!, source[0].checked, path));
}

return tx(meta("edit-reply", agent), splice, ...retirements, ...markOps, ...reapply);
```

> **⚠️ CORRECTED DURING EXECUTION (2026-08-07). The snippet above is wrong in three ways —
> kept, struck through by this note, because the corrections are the useful part.**
>
> 1. **`liveMarkClaimsOn` must return `MarkOp[]`, not op ids.** `retireMark(target: MarkOp, id, path?)`
>    reuses the target's own anchors by design, so `stale.map((opId) => retireMark(opId, …))`
>    does not typecheck.
> 2. **`path` is missing, and its absence is a SILENT NO-OP.** Without it the retirement lands in
>    the top-level doc's `markOps` instead of the thread's body slot (`ops.ts:63`): the op is
>    written, nothing throws, and the stale kind survives anyway. Every mark op in the edit path —
>    retirement and re-application both — must be path-scoped.
> 3. **The `(doc, threadId, markerId)` signature is unnecessary.** `replyBlockRange` already returns
>    `start`, which *is* the surviving marker's live offset — so the helper takes an offset, and the
>    "marker not found" case becomes unconstructible rather than guarded.
>
> Model it on `anchorAddOp` (the `retiredSet` + `isLiveClaim` fold, `action === "add"` filter) and
> `resolveLiveMarks`. **Read those before writing; where this plan's prose and the shipping code
> disagree, the code wins.**

**Retirement concerns only the surviving first marker** — continuation markers are replaced by the
splice, so their marks die with them. **But *setting* concerns every block.** Continuations are
freshly minted and need `buildReplyRich`'s full emission — a `turnInto` per non-paragraph kind, plus
the `lang` mark for a `code` block and the `checked` mark for a `task-list-item`. Mirror that loop
rather than writing a second shape.

> Omitting this yields `["list-item", "paragraph", "paragraph"]` for an edit into a three-item list,
> and it breaks **Task 6's G-9 directly** — that gate round-trips a two-item list through the edit
> path and asserts both kinds survive an untouched save.

**A same-agent fixture does not discriminate here.** A monotonic same-agent allocator wins
`pidCompare` on counter alone, so a same-agent test passes *without the retirement pass at all*.
Use a cross-agent fixture (`EDITOR = "cc/peer"` against `AUTHOR = "julian"`, the construction in
`retract-honesty.test.ts`) so the editor cannot outrank the author.

- [ ] **Step 4: Run and confirm pass**

Run: `npx vitest run packages/marginalia/src/edit-reply.test.ts`
Expected: PASS

- [ ] **Step 5: Add the inverse case and run it**

```ts
test("editing a paragraph reply into a list sets the surviving marker's kind", () => {
  const { doc: seeded, handle } = seedThread();
  const alloc = createAllocator("julian", 100);
  const after = apply(seeded, buildReplyRich(seeded, "julian", alloc, handle, [{ text: "plain", spans: [] }]));
  const replyHandle = readThreads(after).find((t) => t.handle === handle)!.replies[0]!.handle;
  const e = createAllocator("julian", 300);
  const edited = apply(after, buildEditReply(after, "julian", e, handle, replyHandle,
    [{ text: "now a list", spans: [], kind: "list-item" }]));
  expect(readThreads(edited).find((t) => t.handle === handle)!.replies[0]!.blocks[0]!.kind).toBe("list-item");
});
```

Run: `npx vitest run packages/marginalia`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add packages/marginalia/src/comments.ts packages/marginalia/src/edit-reply.test.ts
git commit -m "edit-reply: retire the surviving marker's stale kind instead of inheriting it"
```

---

## Task 6: One "blocks → markdown", owned by the package (G-9)

**Files:**
- Create: `packages/marginalia/src/reply-markdown.ts`
- Modify: `packages/marginalia/src/index.ts` (export), `tools/newsprint/web/turn-editor.ts:42`
- Test: `packages/marginalia/src/reply-markdown.test.ts` (create)

`replyToMarkdown` seeds the edit box, and it currently hardcodes `kind: "paragraph" as const` (`turn-editor.ts:57`). So an untouched save of a list reply retypes every block to paragraph — the original sin through the back door.

The CLI needs the same blocks-to-markdown spelling (Task 8). Two implementations of one fact is the shape of the bug this slice exists to kill, so the function moves into the DOM-free package and both callers consume it.

**Interfaces:**
- Produces: `replyToMarkdown(blocks: readonly ReplyBlock[]): string`, exported from `@zettel/marginalia`

- [ ] **Step 1: Write the failing test**

```ts
// packages/marginalia/src/reply-markdown.test.ts
import { test, expect } from "vitest";
import { replyToMarkdown } from "./reply-markdown.js";

const b = (text: string, kind = "paragraph", extra = {}) => ({ text, marks: [], kind, ...extra }) as never;

test("a list reply spells its bullets", () => {
  expect(replyToMarkdown([b("one", "list-item"), b("two", "list-item")])).toBe("- one\n- two");
});

test("an ordered list renumbers from 1", () => {
  expect(replyToMarkdown([b("a", "ordered-list-item"), b("b", "ordered-list-item")])).toBe("1. a\n2. b");
});

test("a task item spells its checkbox", () => {
  expect(replyToMarkdown([b("done", "task-list-item", { checked: true })])).toBe("- [x] done");
});

test("a blockquote spells its marker", () => {
  expect(replyToMarkdown([b("quoted", "blockquote")])).toBe("> quoted");
});

test("a fenced block spells its lang", () => {
  expect(replyToMarkdown([b("x = 1", "code", { lang: "python" })])).toBe("```python\nx = 1\n```");
});

test("paragraphs are separated by a blank line, list items are not", () => {
  expect(replyToMarkdown([b("one"), b("two")])).toBe("one\n\ntwo");
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `npx vitest run packages/marginalia/src/reply-markdown.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the module**

Move the mention-sentinel expansion from `turn-editor.ts:44-58` verbatim (it is a marginalia concern — `mentions.ts` already lives here), then spell each kind.

```ts
// packages/marginalia/src/reply-markdown.ts
import type { ReplyBlock } from "./comments.js";
import { MENTION_SENTINEL } from "./mentions.js";

// A mention is stored as an inline OBJECT with a U+FFFC sentinel in `text`. Serializing that
// sentinel straight through would put an invisible character in the edit box, and saving would
// file a reply whose mention had become a glyph nobody typed. Expand it back to `@seat` source
// text; the write path's own parseMentions re-mints the object. Source in, source out.
const expandMentions = (block: ReplyBlock): string => {
  let text = block.text;
  for (const o of [...(block.objects ?? [])].sort((a, b) => b.offset - a.offset))
    text = text.slice(0, o.offset) + `@${o.seat}` + text.slice(o.offset + 1);
  return text.split(MENTION_SENTINEL).join("");
};

const LIST_KINDS = new Set(["list-item", "ordered-list-item", "task-list-item"]);

export const replyToMarkdown = (blocks: readonly ReplyBlock[]): string => {
  const lines: string[] = [];
  let ordinal = 0;
  blocks.forEach((block, i) => {
    const text = expandMentions(block);
    const prev = blocks[i - 1];
    // A blank line separates paragraph-ish blocks; consecutive list items stay tight.
    if (i > 0 && !(LIST_KINDS.has(block.kind) && prev !== undefined && LIST_KINDS.has(prev.kind))) lines.push("");
    if (block.kind !== "ordered-list-item") ordinal = 0;
    switch (block.kind) {
      case "list-item": lines.push(`- ${text}`); break;
      case "ordered-list-item": lines.push(`${++ordinal}. ${text}`); break;
      case "task-list-item": lines.push(`- [${block.checked === true ? "x" : " "}] ${text}`); break;
      case "blockquote": lines.push(`> ${text}`); break;
      case "code": lines.push(`\`\`\`${block.lang ?? ""}`, text, "```"); break;
      default: lines.push(text);
    }
  });
  return lines.join("\n");
};
```

> **Marks are deliberately not re-serialized here.** The existing `turn-editor` version routes text through `@zettel/markdown`'s `serialize` to restore `**bold**`. Step 5 restores that; this step gets the block spelling under test first.

- [ ] **Step 4: Run and confirm pass**

Run: `npx vitest run packages/marginalia/src/reply-markdown.test.ts`
Expected: PASS (6 tests)

- [ ] **Step 5: Restore inline-mark serialization and gate it**

Add the mark round trip the old implementation had, and a test that pins it:

```ts
test("inline marks survive the round trip", () => {
  const block = { text: "make this strong", marks: [{ type: "bold", from: 5, to: 9 }], kind: "paragraph" } as never;
  expect(replyToMarkdown([block])).toBe("make **this** strong");
});
```

Route each block's `{text, spans}` through `@zettel/markdown`'s `serialize` for the inline half, then apply the block prefix. Run: `npx vitest run packages/marginalia/src/reply-markdown.test.ts` — expected PASS (7 tests).

- [ ] **Step 6: Delegate from `turn-editor.ts`**

Replace the local implementation with a re-export so existing importers (`main.ts:20`, `writes.test.ts:15`, `turn-editor.test.ts:10`) keep working:

```ts
export { replyToMarkdown } from "@zettel/marginalia";
```

Run: `npx vitest run tools/newsprint/web/turn-editor.test.ts tools/newsprint/web/writes.test.ts`
Expected: PASS — the existing paragraph and mention tests must be untouched by this move.

- [ ] **Step 7: Add G-9 — the edit round trip preserves kinds**

This is the gate Julian asked for, and it belongs beside the mention round-trip gate in `writes.test.ts`.

```ts
test("G-9: opening a list reply for edit and saving unchanged preserves kinds and boundary", () => {
  const { c, handle } = seed();
  c.reply(handle, "- one\n- two", 1001);
  const before = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;

  // The edit box is seeded with exactly this, and an untouched save sends it straight back.
  c.editReply(handle, before.handle, replyToMarkdown(before.blocks), 1002);

  const after = readThreads(c.doc).find((t) => t.handle === handle)!;
  assert.equal(after.replies.length, 1, "boundary intact");
  assert.deepEqual(after.replies[0]!.blocks.map((b) => b.kind), ["list-item", "list-item"]);
  assert.deepEqual(after.replies[0]!.blocks.map((b) => b.text), ["one", "two"]);
});
```

- [ ] **Step 8: Mutation-prove G-9**

Withhold the block spelling — make `replyToMarkdown`'s `switch` fall through to `default` for every kind. Expected: **G-9 goes red reporting `["paragraph", "paragraph"]`**, which is the original defect arriving through the edit path. Restore.

- [ ] **Step 9: Commit**

```bash
git add packages/marginalia/src/reply-markdown.ts packages/marginalia/src/reply-markdown.test.ts \
        packages/marginalia/src/index.ts tools/newsprint/web/turn-editor.ts tools/newsprint/web/writes.test.ts
git commit -m "reply-markdown: one blocks-to-markdown, and an untouched edit stops retyping blocks"
```

---

## Task 7: The renderers — `blocksToHtml` and its three call sites

**Files:**
- Modify: `packages/marginalia/src/reply-render.ts`, `packages/marginalia/src/index.ts`
- Modify: `tools/newsprint/web/pane.ts:143-147`, `tools/homepage/web/panel.ts:163-166`, `tools/collab-proto/web/seam-demo.ts:352-355`
- Test: `packages/marginalia/src/reply-render.test.ts` or `tools/collab-proto/test/reply-render.test.ts` (extend)

`blockToHtml` returns a block's **inline** HTML; every call site picks its own wrapper (`<p class="turn-body">`). Two consequences:

1. A per-block function cannot group — consecutive `list-item` blocks need **one** `<ul>`. That is a fold over the sequence, not a map.
2. Three call sites each choosing wrappers means three implementations of one fact.

So: add `blocksToHtml(blocks, opts)` owning the grouping and the block elements; leave `blockToHtml`'s contract **unchanged** (it still renders inline content, and its escaping/`javascript:` guarantees are untouched).

- [ ] **Step 1: Write the failing test**

```ts
test("consecutive list items group into ONE <ul>", () => {
  const html = blocksToHtml([
    { text: "one", marks: [], kind: "list-item" },
    { text: "two", marks: [], kind: "list-item" },
  ] as never);
  expect(html).toBe("<ul><li>one</li><li>two</li></ul>");
});

test("a paragraph between two lists splits them into two <ul>s", () => {
  const html = blocksToHtml([
    { text: "a", marks: [], kind: "list-item" },
    { text: "mid", marks: [], kind: "paragraph" },
    { text: "b", marks: [], kind: "list-item" },
  ] as never);
  expect(html).toBe(`<ul><li>a</li></ul><p class="turn-body">mid</p><ul><li>b</li></ul>`);
});

test("a fenced block renders as pre/code and escapes its text", () => {
  expect(blocksToHtml([{ text: "<x>", marks: [], kind: "code", lang: "js" }] as never))
    .toBe(`<pre class="turn-body"><code class="language-js">&lt;x&gt;</code></pre>`);
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `npx vitest run packages/marginalia` (or the collab-proto renderer suite) — expected FAIL, `blocksToHtml` is not exported.

- [ ] **Step 3: Implement the fold**

```ts
// reply-render.ts
const LIST_TAG: Record<string, "ul" | "ol"> = {
  "list-item": "ul", "task-list-item": "ul", "ordered-list-item": "ol",
};

export const blocksToHtml = (blocks: readonly ReplyBlock[], opts?: BlockRenderOpts): string => {
  let out = "";
  let open: "ul" | "ol" | null = null;
  const close = () => { if (open !== null) { out += `</${open}>`; open = null; } };
  for (const b of blocks) {
    const tag = LIST_TAG[b.kind];
    if (tag !== undefined) {
      if (open !== tag) { close(); out += `<${tag}>`; open = tag; }
      const box = b.kind === "task-list-item"
        ? `<input type="checkbox" disabled${b.checked === true ? " checked" : ""}> ` : "";
      out += `<li>${box}${blockToHtml(b, opts)}</li>`;
      continue;
    }
    close();
    if (b.kind === "blockquote") { out += `<blockquote class="turn-body">${blockToHtml(b, opts)}</blockquote>`; continue; }
    if (b.kind === "code") {
      const cls = b.lang === undefined ? "" : ` class="language-${escapeHtml(b.lang)}"`;
      out += `<pre class="turn-body"><code${cls}>${escapeHtml(b.text)}</code></pre>`;
      continue;
    }
    out += `<p class="turn-body">${blockToHtml(b, opts)}</p>`;
  }
  close();
  return out;
};
```

A fenced block's text is escaped directly rather than passed through `blockToHtml`, because code content must render its characters literally — inline marks inside a fence are not meaningful.

- [ ] **Step 4: Run and confirm pass**

Run: `npx vitest run packages/marginalia`
Expected: PASS

- [ ] **Step 5: Adopt at all three call sites**

Replace the per-block `<p>` loop. Newsprint (`pane.ts`):

```ts
const body = document.createElement("div");
body.className = "turn-bodies";
body.innerHTML = blocksToHtml(reply.blocks); // SAFE escaped HTML (see reply-render.ts)
turn.appendChild(body);
```

Apply the same shape at `tools/homepage/web/panel.ts:165` (pass `{ selfSeat: opts.agent }`) and `tools/collab-proto/web/seam-demo.ts:354`.

- [ ] **Step 6: Update the CSS selectors and run the pane tests**

`newsprint.css:1010-1020` styles `.turn-body`; the element still carries that class, so paragraph styling survives. Add rules for `.turn-bodies ul`, `ol`, `blockquote`, `pre`.

Run: `npx vitest run tools/newsprint/web/pane.test.ts tools/homepage`
Expected: PASS. `pane.test.ts:94` counts `.turn-body` per block — it must still pass, because paragraphs still emit that class. **If it fails, do not weaken the assertion**: it is a cardinality gate and this repo has a recorded case of node-count blindness hiding a doubled-turn bug.

- [ ] **Step 7: Commit**

```bash
git add packages/marginalia/src/reply-render.ts packages/marginalia/src/index.ts \
        tools/newsprint/web/pane.ts tools/newsprint/web/newsprint.css \
        tools/homepage/web/panel.ts tools/collab-proto/web/seam-demo.ts
git commit -m "render: one blocks-to-html with the list grouping, adopted by all three panels"
```

---

## Task 8: The CLI reads blocks, not the flattened string

**Files:**
- Modify: `tools/zettel-cli/src/reading.ts:172` (`renderThread`)
- Test: `tools/zettel-cli/test/` — a new `reply-blocks-render.test.ts`

`renderThread` reads `reply.text` — the flattened whole-reply string. So a list reply prints as bare lines with no bullets even after Tasks 1–3 land. It must switch data source to `reply.blocks` and spell them via the Task 6 function, so the CLI and the edit box cannot drift.

- [ ] **Step 1: Write the failing test**

```ts
test("a list reply prints its bullets", () => {
  const thread = {
    handle: "t", resolved: false, deleted: false, anchor: null, anchorText: "x", reactions: [],
    replies: [{
      author: "julian", handle: "r", text: "one\ntwo", reactions: [], deleted: false,
      blocks: [
        { text: "one", marks: [], kind: "list-item" },
        { text: "two", marks: [], kind: "list-item" },
      ],
    }],
  } as never;
  const out = renderThread(thread);
  assert.match(out, /- one/);
  assert.match(out, /- two/);
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `cd tools/zettel-cli; npm test -- reply-blocks-render`
Expected: FAIL — the output contains `one` and `two` with no bullets.

- [ ] **Step 3: Switch the data source**

```ts
// reading.ts — inside renderThread's replies map
const body = replyToMarkdown(reply.blocks)
  .split("\n")
  .map((line, i) => (i === 0 ? line : `    ${line}`)) // continuation lines keep the reply indent
  .join("\n");
return `    ${deletionTag(reply.deleted, reply.deletedBy)}${reply.author}: ${body}` +
  `${reactionChip(reply.reactions)}   reply=${reply.handle}`;
```

- [ ] **Step 4: Run and confirm pass**

Run: `cd tools/zettel-cli; npm test`
Expected: PASS. Several existing CLI tests assert reply text; `replyToMarkdown` on all-paragraph blocks joins with `\n\n` where `reply.text` used `\n`. **Fix the expectations, not the function** — and check each changed expectation is still asserting something.

- [ ] **Step 5: End-to-end against a real record**

```bash
Z=tools/zettel-cli/dist/zettel.js; D=$(mktemp -d)/probe.zettel
node tools/zettel-cli/build.mjs
node $Z --agent cc/verify init $D
node $Z --agent cc/verify append $D "A sentence."
node $Z --agent cc/verify comment $D <handle-from-read> "Opening."
node $Z --agent cc/verify reply $D <thread-handle> "$(printf -- '- one\n- two')"
node $Z read $D --comments
```

Expected: two bullets, and `- one - two` **nowhere** in the output. This is the § 1 defect, re-measured through the shipping binary.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/reading.ts tools/zettel-cli/test/reply-blocks-render.test.ts
git commit -m "cli: print a reply's blocks instead of its flattened text"
```

---

## Task 9: Every door into the surface is bounded by the surface's vocabulary

**Files:**
- Modify: `packages/view-dom/src/mount.ts` (options type; the Tab branch at `:2375`; the paste sibling inheritance at `:2734`)
- Modify: `tools/newsprint/web/composer.ts` (pass the capability from `REPLY_FEATURES`)
- Test: `packages/view-dom/src/mount.capabilities.test.ts` (create)
- Test: `tools/newsprint/web/composer-doors.test.ts` (create)

**Why this exists, and why it is before Task 10.** R-3 says nested input refuses. A refusal must
never fire on something the surface itself helped build — that is `0b3d770`'s defect restated
("it gains the gestures, and the record cannot hold the result"). The moment Task 10 grants
`list` and `blockquote`, two doors can manufacture structure the reply format has no way to keep.
**Bound the doors first; open the vocabulary second.** A task order that opens first leaves a
window in which G-7 could pass with the door open.

**Ruling (Julian, 2026-08-07) — the shape is constrained, not just the outcome:**
- **`view-dom` stays ignorant of `SurfaceFeatures`.** It takes a plain capability option; newsprint
  does the deriving. The features type must not leak down into a package that predates it.
- **The option gates Tab and Shift+Tab together.** An outdent on a surface that cannot indent is
  dead weight — one option, one gesture pair.
- Indent is *the first-found instance of a class, not the class*. The audit below is the task's
  first deliverable, and every gesture that can produce something outside the reply vocabulary
  gets the same treatment. Found by audit now, not by the next Send refusal.

**Interfaces:**
- Produces: `MountOptions.capabilities?: { indent?: boolean; inheritBlockContextOnPaste?: boolean }` — plain booleans, defaulting to today's behaviour (`true`) so every existing caller is unchanged.

- [ ] **Step 1: Complete the audit, and write it into the task report**

A starting denominator from the planning sweep — **verify it rather than trust it**, then record
the finished table in the report file.

| door | site | can it produce out-of-vocabulary structure? |
|---|---|---|
| Tab / Shift+Tab | `mount.ts:2375` | **YES — nesting.** The finding that started this task |
| paste, default | `input.ts:97` | No — mints flat `paragraph` markers |
| paste, sibling inheritance | `mount.ts:2734` | **YES —** three branches; two need only `blockquote` |
| Backspace / Delete | `:2342`, `:2392`, `:2428` | Merge/delete — verify they cannot re-parent |
| Cmd+ArrowDown | `:2352` | Atomic island select — verify a composer can hold no island |
| Cmd+Z | `:2465` | Replays prior ops only |
| Cmd+B / I / K | `:2478`, `:2487` | Marks — all four are granted, in vocabulary |

- [ ] **Step 2: Write the failing tests**

```ts
// packages/view-dom/src/mount.capabilities.test.ts
test("capabilities.indent=false makes Tab inert, and Shift+Tab with it", () => {
  const ed = mountWithList({ capabilities: { indent: false } });
  const before = structureOf(ed);
  press(ed, "Tab");
  expect(structureOf(ed), "Tab must not indent").toEqual(before);
  press(ed, "Tab", { shift: true });
  expect(structureOf(ed), "one option, one gesture pair").toEqual(before);
});

test("capabilities.indent defaults to true — every existing caller is unchanged", () => {
  const ed = mountWithList({});           // no capabilities passed at all
  const before = structureOf(ed);
  press(ed, "Tab");
  expect(structureOf(ed), "the document surface still indents").not.toEqual(before);
});

test("inheritBlockContextOnPaste=false keeps pasted blocks flat inside a blockquote", () => {
  const ed = mountInBlockquote({ capabilities: { inheritBlockContextOnPaste: false } });
  paste(ed, "one\ntwo");
  // Every pasted block is a ROOT paragraph -- no parent inherited from the blockquote.
  expect(blocksOf(ed).map((b) => b.parent)).toEqual(["root", "root"]);
});
```

- [ ] **Step 3: Run and confirm failure**

Run: `npx vitest run packages/view-dom/src/mount.capabilities.test.ts`
Expected: FAIL — the option does not exist, Tab indents regardless.

- [ ] **Step 4: Implement the option**

Gate the Tab branch and the paste sibling inheritance. Both default to today's behaviour so no
existing caller changes:

```ts
// mount.ts:2375 — the Tab branch
if (key === "tab" && !e.metaKey && !e.ctrlKey && !e.altKey) {
  // A surface whose vocabulary has no nesting must not be able to BUILD nesting. Absence is
  // real at the layer that owns the gesture -- not asserted in a features table this package
  // cannot see. Tab and Shift+Tab fall together: an outdent on a surface that cannot indent
  // is dead weight.
  if (opts.capabilities?.indent === false) return;   // no preventDefault: the gesture is not ours
  // ... existing indent/outdent unchanged ...
}
```

```ts
// mount.ts:2734 — the paste sibling inheritance
if (intent.kind === "paste" && opts.capabilities?.inheritBlockContextOnPaste !== false) {
  // ... the three existing branches, unchanged ...
}
```

> **Do not `preventDefault()` on the declined Tab.** A bare Tab in a contenteditable moves focus
> out of the editor, which is the correct browser behaviour for a surface that has no indent —
> and `mount.ts:2384`'s "ALWAYS preventDefault" comment applies to the branch that *owns* the
> gesture, not to one that has declined it. This is "absence refuses, never substitutes".

- [ ] **Step 5: Run and confirm pass**

Run: `npx vitest run packages/view-dom`
Expected: PASS. The whole view-dom suite must be green — the defaults exist precisely so the
document surface is untouched. Any red here means the default leaked.

- [ ] **Step 6: Derive the capability in the composer**

```ts
// composer.ts, where the draft editor is mounted
capabilities: {
  // R-3: flat lists only, so the surface must not be able to build nesting.
  indent: REPLY_FEATURES.blocks.size > 0 && false,   // see note
  inheritBlockContextOnPaste: false,
},
```

Derive it from `REPLY_FEATURES`, not from a literal — the point of the ruling is that newsprint
does the deriving. If `SurfaceFeatures` needs an `indent: boolean` field to make that derivation
honest, add one; it belongs in newsprint's vocabulary, never in view-dom's.

- [ ] **Step 7: Gate the composer end of it**

```ts
// tools/newsprint/web/composer-doors.test.ts
test("Tab in the composer does not build a nested list", () => {
  const c = mountComposer();
  typeInto(c, "- one");
  press(c, "Enter"); typeInto(c, "two"); press(c, "Tab");
  expect(nestingDepthOf(c), "the composer must not be able to build what Send would refuse").toBe(0);
});

test("pasting two lines inside a blockquote does not parent them to it", () => {
  const c = mountComposer();
  typeInto(c, "> quoted");
  paste(c, "one\ntwo");
  expect(blocksOf(c).every((b) => b.parent === "root")).toBe(true);
});
```

- [ ] **Step 8: Mutation-prove both doors**

Remove the `indent` guard → the Tab test goes red with a nested list. Restore. Remove the paste
guard → the blockquote test goes red with parented blocks. Restore. **Each mutation must redden
its own test and not the other's** — if one mutation reddens both, the tests are not
distinguishing the two doors and one of them is not really gated.

- [ ] **Step 9: Commit**

```bash
git add packages/view-dom/src/mount.ts packages/view-dom/src/mount.capabilities.test.ts \
        tools/newsprint/web/composer.ts tools/newsprint/web/composer-doors.test.ts
git commit -m "mount: a surface that cannot keep nesting cannot build it -- Tab and paste both"
```

---

## Task 9b: the third door — Enter's split block-context fold

**Files:**
- Modify: `packages/view-dom/src/mount.ts` (the `split` block-context fold, ~`:2752`)
- Test: `packages/view-dom/src/mount.capabilities.test.ts` (extend)
- Test: `tools/newsprint/web/composer-doors.test.ts` and the turn-editor door tests (extend)

**Why this exists.** Found by the Task 9 implementer, escalated, and ruled on by Julian
(2026-08-07). Enter's `split` fold is the sibling of the paste fold Task 9 gated. Its blockquote
branches normalise a leaf quote into `blockquote > paragraph, paragraph` — outside the flat
reply vocabulary. Unreachable while `REPLY_FEATURES.blocks` is empty; **reachable the instant
Task 10 grants `blockquote`**, at which point Send refuses what the surface just helped build.

**The ruling, and the three options it rejected:**
- **Chosen: gate only the blockquote branches.** Smallest change that closes the door. The
  `list-item` branch **stays live** — flat lists need it, and it produces nothing out of
  vocabulary.
- Rejected — fixing `fromDoc`'s blockquote serialisation instead: that defect is real,
  pre-existing, and affects the *document* surface (`"> quoted\n>\n> more"` exports as
  `"> quoted  more"`). It "deserves its own slice with its own red-first gates, not a
  shared-package change riding in mid-slice on someone else's ticket." Filed at
  `docs/blockquote-serialization-finding.md` with the repro.
- Rejected — dropping `blockquote` from R-1: "would overturn a binding ruling for the refuser's
  convenience — R-1's door reopens on evidence, not implementation cost."
- Rejected — proceeding and accepting the refusal: "forbidden by the slice's own founding
  sentence."

**Interfaces:** extends Task 9's `MountCapabilities`. **`packages/view-dom` stays ignorant of
`SurfaceFeatures`** — plain booleans only; newsprint derives, via `capabilitiesFor` and the
single birthplace `reply-editor.ts`.

- [ ] **Step 1: Establish the shape before gating**

Read the fold at `mount.ts:~2752` and write down, in the report, exactly which branches produce
which structures. The Task 9 audit's lesson applies: enumerate by construction, not from memory.
Confirm which branches are blockquote-related and which is the `list-item` branch that must
stay live.

- [ ] **Step 2: Write the failing tests**

```ts
// packages/view-dom/src/mount.capabilities.test.ts
test("Enter inside a blockquote does not build a container quote when the capability is off", () => {
  const ed = mountInBlockquote({ capabilities: { inheritBlockContextOnSplit: false } });
  pressEnter(ed);
  // No block may be parented to the blockquote marker: the reply vocabulary is flat.
  expect(blocksOf(ed).every((b) => b.parent === "root")).toBe(true);
});

test("the list-item split branch STAYS LIVE with the capability off", () => {
  const ed = mountWithFlatList({ capabilities: { inheritBlockContextOnSplit: false } });
  pressEnter(ed);   // Enter at the end of a list item continues the list
  expect(blocksOf(ed).map((b) => b.type)).toEqual(["list-item", "list-item"]);
});

test("absent capability is today's behaviour — the document surface still folds", () => {
  const ed = mountInBlockquote({});
  pressEnter(ed);
  expect(blocksOf(ed).some((b) => b.parent !== "root")).toBe(true);
});
```

- [ ] **Step 3: Run and confirm failure**

Run: `npx vitest run packages/view-dom/src/mount.capabilities.test.ts`
Expected: the first test FAILS (the fold parents the new block to the blockquote).

- [ ] **Step 4: Gate the blockquote branches only**

Default to today's behaviour (`!== false`), exactly as Task 9's two options do. Do **not** gate
the `list-item` branch.

- [ ] **Step 5: Derive it in newsprint**

Extend `capabilitiesFor` so reply surfaces get it through `reply-editor.ts` — the single
birthplace. Nothing may pass this option at a mount site directly; that is what Task 9's seam
exists to prevent.

- [ ] **Step 6: Run everything**

Run: `npx vitest run packages/view-dom` (was 453/453) · `npx vitest run tools/newsprint/web`
(was 384/384) · `npx tsc -b; echo $?` (expect 0). Any red in view-dom means the default leaked.

- [ ] **Step 7: Mutation-prove, and prove the list branch survives**

Remove the new guard → the blockquote test reddens. Restore. Then **gate the `list-item` branch
too** → the "stays live" test must redden, proving that test discriminates rather than passing
on the blockquote branch's behalf. Restore both; `git diff` clean before committing.

- [ ] **Step 8: Commit**

```bash
git add packages/view-dom/src/mount.ts packages/view-dom/src/mount.capabilities.test.ts \
        tools/newsprint/web/
git commit -m "mount: the split fold's blockquote branches fall with the other doors"
```

---

## Task 10: `REPLY_FEATURES` re-derived, and the counted gap closes

**Files:**
- Modify: `tools/newsprint/web/surfaces.ts:70` (`REPLY_FEATURES`)
- Modify: `tools/newsprint/e2e/composer-vocabulary.e2e.ts:44` (remove `test.fail()`)
- Test: `tools/newsprint/web/surfaces.test.ts` (extend)

The feature list stops being a guess and becomes a reading of what the format accepts — which is what closes the Task 1 error recorded in `0b3d770`.

> **Two vocabularies, deliberately.** `BlockFeature` (`surfaces.ts:17`) is the **UI** vocabulary —
> `list`, `ordered-list`, `todo-list`, `blockquote`, `code-block`. `ReplyBlockKind` (Task 1) is the
> **record** vocabulary — `list-item`, `ordered-list-item`, `task-list-item`, `blockquote`, `code`.
> They are not the same words for the same things: a UI feature names a *gesture set*, a record kind
> names *one block*. Do not "unify" them. Write the mapping down as a single exported constant so the
> two sets cannot drift, and so "re-derived from the format" is a mechanical fact rather than a
> matching pair of hand-maintained literals.

- [ ] **Step 1: Write the failing test**

```ts
test("REPLY_FEATURES.blocks is exactly what the reply format accepts", () => {
  expect([...REPLY_FEATURES.blocks].sort())
    .toEqual(["blockquote", "code-block", "list", "ordered-list", "todo-list"].sort());
  expect(REPLY_FEATURES.blocks.has("heading"), "R-1: headings are outline vocabulary").toBe(false);
  expect(REPLY_FEATURES.image, "R-1: images are out as SCOPE, not principle").toBe(false);
});
```

- [ ] **Step 2: Run and confirm failure**

Run: `npx vitest run tools/newsprint/web/surfaces.test.ts`
Expected: FAIL — `blocks` is currently the empty set.

- [ ] **Step 3: Re-derive the set**

Replace the `new Set()` and rewrite the comment block above it — the current one says the cut is waiting for "the day the reply format can carry block types," which is now today.

```ts
// A REPLY'S BLOCK VOCABULARY IS A READING OF WHAT THE FORMAT ACCEPTS, not a judgement about
// what a composer should offer. That distinction is the whole point: REPLY_FEATURES was first
// written as a guess (0b3d770 -- "it gains the gestures, and the record cannot hold the
// result"), and the 2026-08-07 slice made the guess unnecessary.
//
// R-1: headings are outline vocabulary, and a reply with an outline is a document pretending to
// be a turn -- the margin argues, it doesn't structure. IMAGES ARE OUT AS SCOPE, NOT PRINCIPLE:
// the door reopens without relitigating the ruling.
//
// R-3: flat lists only in v1. Tab-to-indent is absent rather than declined-with-a-message --
// honest by absence. Nested input through the CLI refuses; see client-core's parseMarkdownToParas.
export const REPLY_FEATURES: SurfaceFeatures = {
  blocks: new Set(["list", "ordered-list", "todo-list", "blockquote", "code-block"]),
  marks: new Set(ALL_MARKS),
  comment: false,
  image: false,
};
```

- [ ] **Step 4: Run and confirm pass**

Run: `npx vitest run tools/newsprint/web`
Expected: PASS. `input-rules-wiring.test.ts` and `floating-toolbar.test.ts` read this set — expect changes there, and confirm each is asserting the new truth rather than being loosened.

- [ ] **Step 5: Confirm R-3 holds now that the vocabulary is open**

The first draft of this plan asserted `REPLY_FEATURES.blocks.has("indent")` here. **That test could
never have failed** — `indent` was never a member of `BlockFeature`, so the assertion was vacuously
true: a decorative gate in test form. It is recorded rather than quietly replaced, because the
class (an assertion whose failure mode does not exist) is worth more than the instance.

R-3 is enforced by Task 9's gates, at the layer that owns the gestures. What belongs *here* is the
proof that opening the vocabulary did not reopen a door:

```ts
test("R-3 survives the vocabulary opening: the composer still cannot build nesting", () => {
  const c = mountComposer();          // with the REAL REPLY_FEATURES, now non-empty
  typeInto(c, "- one");
  press(c, "Enter"); typeInto(c, "two"); press(c, "Tab");
  expect(nestingDepthOf(c), "granting `list` must not re-grant indent").toBe(0);
});
```

Run it **after** Step 3's change, not before — its whole value is that it runs against the opened
vocabulary. If it passes with `blocks` empty and fails with it full, Task 9's gate was keyed to the
empty set rather than to the capability.

- [ ] **Step 6: Flip the counted gate (G-7)**

Remove `test.fail()` at `composer-vocabulary.e2e.ts:44` and update the comment above it — it currently explains why the test is EXPECTED RED, which is now false. Replace with what it pins today.

Run: `npx playwright test tools/newsprint/e2e/composer-vocabulary.e2e.ts --project=newsprint`
Expected: PASS. If it still fails, the composer's DOM is right but something between the surface and the record is not — do **not** re-add `test.fail()`; that mechanism is for a counted gap, not for a regression.

- [ ] **Step 7: Full verification**

```bash
npx vitest run
cd tools/collab-proto; npm test
cd tools/zettel-cli; npm test
npx playwright test --project=newsprint
```

Record actual numbers against these baselines: marginalia **84/84**, collab-proto **112/112**. Report what each suite says, including any failure — a summary that omits a red suite is worse than no summary.

- [ ] **Step 8: Commit**

```bash
git add tools/newsprint/web/surfaces.ts tools/newsprint/web/surfaces.test.ts \
        tools/newsprint/e2e/composer-vocabulary.e2e.ts
git commit -m "REPLY_FEATURES is a reading of the format, and the counted gap closes green"
```

---

## Self-review

**Spec coverage.** § 4.1 → T1, T4, T5. § 4.2 → T3. § 4.3 → T7, T8. § 4.4 → T10. R-1 → T3 (refusal), T10 (composer). R-2 → T3 (G-4, G-5). R-3 → T3 (G-6 at the write), **T9 (the doors), T10 (proof they stayed shut)**. G-1/G-3 → T3. G-2 → T2. G-7 → T10. G-8 → T3. G-9 → T6. § 6's staging is a recorded decision, not a task — correct; **only `markdownOf()` in `composer.ts` is condemned by it, and this plan does not touch that line.** § 5's `code`-block `lang` open detail → T4.

**Findings that changed the plan versus the spec.** Three, all from the pre-flight work:
- `blockToHtml` has three call sites and cannot group lists → T7 grew a new function rather than editing one.
- The CLI renderer reads `reply.text`, not `reply.blocks` → T8 is a data-source change, which § 4.3 understated.
- `checked` is a mark too, so the two-mark hazard covers task items as well as fences → T4 gates both.
- `buildEditReply` preserves the first marker, so a stale kind outlives an edit → T5 exists at all, and is not in the spec.

**And one correction to a ruling's stated mechanism, found in the pre-flight scan.** Spec R-3 says
Tab-to-indent is held out by being absent from `REPLY_FEATURES`. It is not: `main.ts:1020` records
that Tab is `mount()`'s own gesture, and `packages/view-dom` has no knowledge of `SurfaceFeatures`.
The sweep that followed found the paste door is wider still — `mount.ts:2734` inherits the caret's
block context into pasted blocks, and two of its three branches need only `blockquote`, which R-1
grants. **R-3's intent stands and its mechanism was wrong**; Task 9 implements the intent at the
layer that owns the gestures. The spec is left as committed — this plan records the correction,
per § 6's own principle that a ruling which exists only in memory is the failure mode.

**Type consistency.** `ReplyBlockKind` defined once (T1) and used in T3, T4, T6, T7, T8. `replyToMarkdown(blocks: readonly ReplyBlock[]): string` — one signature, consumed by T6 (edit box) and T8 (CLI). `blocksToHtml(blocks, opts?)` defined T7, consumed by three call sites in the same task.

**Known soft spot.** T5's `liveMarkClaimsOn` is described rather than written out, because the exact retired-set idiom should be copied from `comments.ts`'s existing `retiredSet` usage rather than reinvented from this plan's prose. Its implementer should read `buildRetractThread` (`comments.ts:~325`) first. Flagged rather than faked.

---

## Follow-ups (unchanged from spec § 8)

- **Nesting in replies** — trigger: the first real refusal hit in practice.
- **The runs-splice** — trigger: the first composer capability markdown cannot spell. The mention sentinel is the standing tell.
- **Images in replies** — scope, not principle.
- **`italic`/`code`/`link` marks individually exercised at the record** — `bold` was verified; the others share its path, which is not the same as verified.
