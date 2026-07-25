# Comments v2 — 3b: Rich-reply model + markdown CLI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make comment replies rich text at the model + CLI layer — a reply is one-or-more paragraphs with inline bold/italic/link/code marks — with a reply-boundary so a multi-paragraph reply reads as ONE reply, and a markdown-aware CLI `reply` verb.

**Architecture:** Rides existing generic machinery — **zero core edits**. A reply's FIRST block marker gets markerType `"reply"`; continuation paragraphs stay `"paragraph"`. `readReplies` groups a run of blocks from one `"reply"` marker to the next into a single `Reply` (fixing today's flush-on-every-marker), and `replyBlockRange` (feature 2's retract/react target) widens to span the whole multi-block reply — which also closes feature 2's Minor-1 landmine (the inner length loop now skips tombstones). A new `buildReplyRich` ports md-import's inline parser (`parseInline`) onto the LIVE model runtime (real `alloc`, real `anchorAt` against the body slot, `marker()`/`text()` + path-scoped `addMark`), emitting bold/italic/link/code marks. The CLI `reply` verb + `Client.reply` route through it. Replies expose a structured `blocks` reading (paragraph text + inline mark spans) that the 3a panel renders; `Reply.text` stays a joined plain string for existing consumers.

**Design amendments in force (Julian, 2026-07-25 — see memory `comments-v2-composer-amendments`):**
- **Composer is 3c (deferred), draft-then-submit** — not this plan. This plan's `buildReplyRich` is the exact Doc shape 3c's Send will also produce, so the cross-modal equivalence gate stays meaningful.
- **Code marks hybrid:** the CLI emits `code` marks from backticks (never stripped); no composer code-toggle. The panel (3a) styles them. This plan's equivalence gate tests bold/italic/links/paragraphs shared subset + one code-asymmetry case.

**Tech Stack:** TypeScript; `@zettel/model` (`marker`, `text`, `spliceAt`, `addMark`, `anchorAt`, `attributesAt`, `positionCount`); md-import's `parseInline` (reused, standalone tools import); Node ≥22.18 native type-stripping + `node --test`.

## Global Constraints

- **Zero core edits.** Everything in `tools/collab-proto/src/comments.ts`, `tools/collab-proto/src/client-core.ts`, `tools/zettel-cli/src/index.ts`, and the deletion/reply tests. Reuses `@zettel/model` builders verbatim; reuses `parseInline` from `tools/md-import/src/markdown.ts`.
- **`tools/**` native type-stripping** — no parameter properties/enums/namespaces; explicit fields/plain functions.
- **Reply-boundary rule:** a reply's first block marker has markerType `"reply"`; continuation blocks `"paragraph"`. `readReplies` starts a new `Reply` on a `"reply"` marker and appends `"paragraph"` blocks to the current reply. `Reply.handle` = the `"reply"` marker's serialized id (the stable react/retract target).
- **v1 reply formatting:** paragraphs (blocks) + inline marks bold/italic/link/`code`. No headings/lists/blockquotes inside replies this slice (paragraph-split only).
- **Marks route into the slot:** every inline mark op carries `path = [{ islandId: threadId, slotId: "body" }]` and resolves anchors against the SLOT doc (`bodyDocOf`), with slot-local offsets shifted by the reply's insertion offset.
- **Equivalence is id-agnostic:** compare reading output (block text + block types + mark type/value over offset ranges), never serialized bytes/ids (different allocators mint different ids).
- **Test command** (from `tools/collab-proto`): `node --import tsx --test test/rich-reply.test.ts`; full: `npm test`. Add `test/rich-reply.test.ts` to `package.json`'s `test:model` (Task 1). Symlinks for `@zettel/*` may need additive mirroring (known worktree gap) — add if resolution fails, not a task defect. **Sandbox:** `node`/`npm` exec may be swallowed — use `dangerouslyDisableSandbox: true`, avoid `cd` in `&&` chains.

---

### Task 1: Reply boundary — `"reply"` first-marker + grouped `readReplies` + widened `replyBlockRange`

**Files:**
- Modify: `tools/collab-proto/src/comments.ts` (`buildReply`, `readReplies`, `replyBlockRange`)
- Modify: `tools/collab-proto/package.json` (`test:model` += `test/rich-reply.test.ts`)
- Test: `tools/collab-proto/test/rich-reply.test.ts` (created here)

**Interfaces:**
- Consumes: existing `marker`, `text`, `spliceAt`, `serializePositionId`, `bodyDocOf`, `meta`.
- Produces:
  - `buildReply` now emits `[marker(id, "reply"), text(body)]` (first marker is the boundary).
  - `readReplies` groups blocks between `"reply"` markers into one `Reply`; `Reply.handle` = the `"reply"` marker id.
  - `replyBlockRange(body, replyMarkerId)` spans from the `"reply"` marker through all runs up to the next `"reply"` marker or slot end (skipping tombstones in BOTH the offset and length accumulation).

- [ ] **Step 1: Write the failing test**

Create `tools/collab-proto/test/rich-reply.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { readThreads } from "../src/comments.ts";
import { importMarkdown } from "../../md-import/src/import.ts";

registerCommentIsland();

const seed = () => {
  const base = importMarkdown("Hello world paragraph here.\n", "import/md");
  const c = new Client("julian", base, []);
  const { handle } = c.comment(1, 6, 1000); // derive a real in-block range if 1..6 don't fit
  return { c, handle };
};

test("a plain reply is ONE reply whose first block markerType is 'reply'", () => {
  const { c, handle } = seed();
  c.reply(handle, "just one line", 1001);
  const replies = readThreads(c.doc).find((t) => t.handle === handle)!.replies;
  assert.equal(replies.length, 1);
  assert.equal(replies[0]!.text, "just one line");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tools/collab-proto && node --import tsx --test test/rich-reply.test.ts`
Expected: FAIL initially only if the harness can't find the file; the single-block assertion likely PASSES against current code (one marker = one reply). This test is the guardrail for Task-2/3 multi-block behavior — it must keep passing. (If it passes immediately, that's fine; proceed to make the boundary explicit so multi-block works later.)

- [ ] **Step 3: Implement the boundary**

In `tools/collab-proto/src/comments.ts`:
- Add a constant near `REPLY_BLOCK`:

```ts
const REPLY_FIRST = "reply";       // markerType of a reply's FIRST block — the boundary signal
const REPLY_CONT = "paragraph";    // continuation blocks within a reply
```

- Change `buildReply` (`:53-61`) to use `REPLY_FIRST` for its single marker:

```ts
export const buildReply = (doc: Doc, agent: AgentId, alloc: Allocator, handle: string, body: string): Transaction => {
  const threadId = parsePositionId(handle);
  const slot = bodyDocOf(doc, threadId);
  const path = [{ islandId: threadId, slotId: "body" }];
  const content: Run[] = [marker(alloc.alloc(1)[0]!, REPLY_FIRST), text(alloc.alloc(body.length)[0]!, body)];
  const op = spliceAt(slot, positionCount(slot), 0, content, undefined, path);
  return tx(meta("reply", agent), op);
};
```

- Rewrite `readReplies` (`:209-235`) to flush only on a `REPLY_FIRST` marker; `REPLY_CONT` markers add a paragraph break to the current reply's text:

```ts
const readReplies = (body: Doc | undefined, props: CommentProps, showDeleted: boolean): Reply[] => {
  if (!body) return [];
  const replies: Reply[] = [];
  let current: { author: AgentId; markerId: PositionId; text: string; deleted: boolean; deletedBy?: AgentId } | null = null;
  const flush = () => {
    if (!current) return;
    replies.push({
      author: current.author,
      handle: serializePositionId(current.markerId),
      text: current.text,
      reactions: summarizeReactions(props, current.markerId),
      deleted: current.deleted,
      deletedBy: current.deletedBy,
    });
  };
  for (const r of body.store.runs()) {
    if (r.deleted && !showDeleted) continue;
    if (r.kind === "marker") {
      if (r.markerType === REPLY_FIRST) {                 // a new reply begins
        flush();
        current = { author: r.id.agent, markerId: r.id, text: "", deleted: r.deleted === true, deletedBy: r.deleted ? r.livenessId?.agent : undefined };
      } else if (current) {                               // a continuation paragraph of the current reply
        current.text += "\n";
      }
      continue;
    }
    if (r.kind === "text" && current) current.text += r.text;
  }
  flush();
  return replies;
};
```

- Rewrite `replyBlockRange` (`:76-94`) to span from the `REPLY_FIRST` marker to the next `REPLY_FIRST` marker or slot end, skipping tombstones in BOTH loops (this closes feature-2 Minor 1):

```ts
const replyBlockRange = (body: Doc, replyMarkerId: PositionId): { start: number; len: number } => {
  const runs = [...body.store.runs()];
  let offset = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    const rlen = r.kind === "text" ? r.text.length : 1;
    if (r.kind === "marker" && r.markerType === REPLY_FIRST && r.id.agent === replyMarkerId.agent && r.id.counter === replyMarkerId.counter && !r.deleted) {
      let len = rlen;
      for (let j = i + 1; j < runs.length; j++) {
        const rr = runs[j]!;
        if (rr.kind === "marker" && rr.markerType === REPLY_FIRST) break; // next reply — stop
        if (rr.deleted) continue;                                          // skip tombstones (Minor-1 fix)
        len += rr.kind === "text" ? rr.text.length : 1;
      }
      return { start: offset, len };
    }
    if (!r.deleted) offset += rlen;
  }
  throw new Error(`retract-reply: reply block not found: ${serializePositionId(replyMarkerId)}`);
};
```

- Add `test/rich-reply.test.ts` to `package.json`'s `test:model` file list.

- [ ] **Step 4: Run tests**

Run: `cd tools/collab-proto && node --import tsx --test test/rich-reply.test.ts` — Expected: PASS. Then `npm test` — Expected: PASS. **The existing `test/deletion.test.ts` and `test/reactions.test.ts` retract/react-on-reply cases must still pass** — `Reply.handle` is now the `"reply"` marker (still the first marker of a single-block reply), so retract/react targeting is unchanged for single-block replies. If a deletion/reaction test constructed a reply and asserted its handle, confirm it still resolves.

- [ ] **Step 5: Commit**

```bash
git add tools/collab-proto/src/comments.ts tools/collab-proto/package.json tools/collab-proto/test/rich-reply.test.ts
git commit -m "feat(collab): reply-boundary marker ('reply' first block) + grouped readReplies + widened replyBlockRange"
```

---

### Task 2: `buildReplyRich` — port md-import's inline parser onto the live model

**Files:**
- Modify: `tools/collab-proto/src/comments.ts` (add `buildReplyRich`; import `parseInline`)
- Test: `tools/collab-proto/test/rich-reply.test.ts`

**Interfaces:**
- Consumes: `parseInline` + `type Span` from `../../md-import/src/markdown.ts`; `marker`, `text`, `spliceAt`, `addMark`, `anchorAt`, `type Run`, `type MarkChange`.
- Produces: `export const buildReplyRich = (doc: Doc, agent: AgentId, alloc: Allocator, handle: string, markdown: string): Transaction` — splits `markdown` into paragraphs (blank-line separated), emits one block per paragraph (first `"reply"`, rest `"paragraph"`) + inline bold/italic/link/code mark ops, all into the body slot in ONE transaction.

- [ ] **Step 1: Write the failing test**

Append to `tools/collab-proto/test/rich-reply.test.ts`:

```ts
import { buildReplyRich } from "../src/comments.ts";
import { attributesAt, materialize } from "@zettel/model"; // confirm exports

// Read the body slot's marks at a slot-local offset (helper for the gate).
test("a rich reply: multi-paragraph reads as ONE reply; inline marks land", () => {
  const { c, handle } = seed();
  c.edit((doc, alloc) => buildReplyRich(doc, "julian", alloc, handle, "first **bold** para\n\nsecond *italic* para"), 1001);
  const reply = readThreads(c.doc).find((t) => t.handle === handle)!.replies;
  assert.equal(reply.length, 1);                     // two paragraphs = ONE reply
  assert.match(reply[0]!.text, /first bold para/);   // paragraph 1 text (marks stripped in .text)
  assert.match(reply[0]!.text, /second italic para/);// paragraph 2 text
});
```

> Confirm `parseInline`/`Span` import path and `attributesAt`/`materialize` exports against `tools/md-import/src/markdown.ts` and `@zettel/model`'s barrel; adapt names to reality.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tools/collab-proto && node --import tsx --test test/rich-reply.test.ts`
Expected: FAIL — `buildReplyRich` not exported.

- [ ] **Step 3: Implement `buildReplyRich`**

In `tools/collab-proto/src/comments.ts`, add the import and the builder:

```ts
import { parseInline, type Span } from "../../md-import/src/markdown.ts";
```

```ts
// A rich reply: split `markdown` into paragraphs (blank-line separated), emit one block per
// paragraph (first block markerType "reply" — the boundary; rest "paragraph"), each block a
// [marker, ...text] pair, plus one inline mark op per parseInline Span (bold/italic/link/code).
// Ports md-import's Builder onto the LIVE runtime: real `alloc`, `anchorAt(slot, ...)`,
// `marker()`/`text()`, path-scoped `addMark`. Offsets are slot-local, shifted by the reply's
// insertion offset. ONE transaction (splice + mark ops) so undo/retract is atomic.
export const buildReplyRich = (doc: Doc, agent: AgentId, alloc: Allocator, handle: string, markdown: string): Transaction => {
  const threadId = parsePositionId(handle);
  const slot = bodyDocOf(doc, threadId);
  const path = [{ islandId: threadId, slotId: "body" }];
  const paras = markdown.split(/\n{2,}/).map((p) => p.replace(/\n/g, " ").trim()).filter((p) => p.length > 0);
  const source = paras.length > 0 ? paras : [""];

  const base = positionCount(slot);          // reply is appended at slot end
  const content: Run[] = [];
  const markSpecs: { from: number; to: number; type: string; value?: string }[] = [];
  let off = base;                            // running slot-local offset of the NEXT position to emit
  source.forEach((para, i) => {
    content.push(marker(alloc.alloc(1)[0]!, i === 0 ? "reply" : "paragraph"));
    off += 1;                                // marker occupies one position
    const inline = parseInline(para);
    for (const sp of inline.spans) markSpecs.push({ from: off + sp.from, to: off + sp.to, type: sp.type, value: sp.value });
    if (inline.text.length > 0) { content.push(text(alloc.alloc(inline.text.length)[0]!, inline.text)); off += inline.text.length; }
  });

  const splice = spliceAt(slot, base, 0, content, undefined, path);
  // The marks resolve anchors against a doc that ALREADY contains the inserted content: build the
  // post-splice slot once, then addMark against it. (anchorAt needs the positions to exist.)
  const postSlot = applyToSlot(doc, threadId, splice);
  const markOps: MarkChange[] = markSpecs.map((m) => addMark(postSlot, m.from, m.to, m.type, alloc.alloc(1)[0]!, m.value, path));
  return tx(meta("reply", agent), splice, ...markOps);
};
```

- Add the small helper `applyToSlot` (or reuse an existing apply) so `addMark` resolves against the post-insert slot. If `@zettel/model` exposes `apply`, compute `bodyDocOf(apply(doc, tx(meta("reply", agent), splice)), threadId)`:

```ts
const applyToSlot = (doc: Doc, threadId: PositionId, splice: ReturnType<typeof spliceAt>): Doc =>
  bodyDocOf(apply(doc, tx({ origin: "reply", agent: threadId.agent }, splice)), threadId);
```

> Import `apply` from `@zettel/model` for `applyToSlot`. Confirm `apply` is exported (it is — used across the model). If the anchor-resolution-against-post-splice approach is awkward, an equivalent is to compute the marks' anchors manually with `anchorAt` against a locally-spliced slot; the above keeps it to public builders.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd tools/collab-proto && node --import tsx --test test/rich-reply.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/collab-proto/src/comments.ts tools/collab-proto/test/rich-reply.test.ts
git commit -m "feat(collab): buildReplyRich — multi-paragraph reply + inline marks ported onto the live model"
```

---

### Task 3: Reply mark reading — `Reply.blocks` (paragraph text + inline mark spans)

**Files:**
- Modify: `tools/collab-proto/src/comments.ts` (extend `Reply` + `readReplies` to compute `blocks`)
- Test: `tools/collab-proto/test/rich-reply.test.ts`

**Interfaces:**
- Consumes: `attributesAt` (from `@zettel/model`) folded over the slot; Task 1's grouped reader.
- Produces:
  - `interface ReplyMarkSpan { readonly type: string; readonly from: number; readonly to: number; readonly value?: string }`
  - `interface ReplyBlock { readonly text: string; readonly marks: readonly ReplyMarkSpan[] }`
  - `Reply` gains `readonly blocks: readonly ReplyBlock[]` (one per paragraph; `text` stays the joined plain string). The 3a panel renders `blocks`; the CLI keeps using `text`.

- [ ] **Step 1: Write the failing test**

Append to `tools/collab-proto/test/rich-reply.test.ts`:

```ts
test("Reply.blocks exposes per-paragraph inline mark spans (bold/italic/link/code)", () => {
  const { c, handle } = seed();
  c.edit((doc, alloc) => buildReplyRich(doc, "julian", alloc, handle, "a **b** c `code` [x](http://e)"), 1001);
  const reply = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
  assert.equal(reply.blocks.length, 1);
  const types = reply.blocks[0]!.marks.map((m) => m.type).sort();
  assert.deepEqual(types, ["bold", "code", "link"]);
  const link = reply.blocks[0]!.marks.find((m) => m.type === "link")!;
  assert.equal(link.value, "http://e");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tools/collab-proto && node --import tsx --test test/rich-reply.test.ts`
Expected: FAIL — `Reply.blocks` undefined.

- [ ] **Step 3: Implement `blocks`**

In `tools/collab-proto/src/comments.ts`:
- Add the types (near `Reply`):

```ts
export interface ReplyMarkSpan { readonly type: string; readonly from: number; readonly to: number; readonly value?: string }
export interface ReplyBlock { readonly text: string; readonly marks: readonly ReplyMarkSpan[] }
```

- Add `readonly blocks: readonly ReplyBlock[]` to `Reply`.
- Extend `readReplies` to accumulate per-block text + slot offset ranges as it walks, and after the walk, fold `attributesAt(body, offset)` across each block's `[start, end)` to coalesce mark spans. Track, per current reply, an array of `{ text, start, end }` blocks (start/end are slot-local live offsets). Then compute marks:

```ts
// Coalesce inline mark spans over [start,end) of the slot by folding attributesAt per offset.
const blockMarks = (body: Doc, start: number, end: number): ReplyMarkSpan[] => {
  const spans: ReplyMarkSpan[] = [];
  const open = new Map<string, { from: number; value?: string }>();
  for (let o = start; o < end; o++) {
    const attrs = attributesAt(body, o); // { [type]: value|true }
    // close spans no longer present
    for (const [type, s] of [...open]) {
      if (!(type in attrs)) { spans.push({ type, from: s.from - start, to: o - start, value: s.value }); open.delete(type); }
    }
    // open new spans
    for (const type of Object.keys(attrs)) {
      if (!open.has(type)) { const v = attrs[type]; open.set(type, { from: o, value: typeof v === "string" ? v : undefined }); }
    }
  }
  for (const [type, s] of open) spans.push({ type, from: s.from - start, to: end - start, value: s.value });
  return spans.sort((a, b) => a.from - b.from || (a.type < b.type ? -1 : 1));
};
```

> Confirm `attributesAt(doc, offset)`'s exact signature/return in `packages/model/src/marks.ts` and adapt (it may take `(doc, from, to)` or `(doc, offset)`; the reader in comments.ts/projection is the reference). The block's `start`/`end` are the slot live-offsets the reader already tracks for text accumulation — thread them into the `blocks` build. Keep `Reply.text` as the joined plain text (existing consumers unaffected).

- Populate `blocks` in `flush()` from the accumulated per-block ranges.

- [ ] **Step 4: Run tests**

Run: `cd tools/collab-proto && node --import tsx --test test/rich-reply.test.ts` — Expected: PASS. Then `npm test` — Expected: PASS (existing consumers read `.text`, unaffected).

- [ ] **Step 5: Commit**

```bash
git add tools/collab-proto/src/comments.ts tools/collab-proto/test/rich-reply.test.ts
git commit -m "feat(collab): Reply.blocks — per-paragraph inline mark spans for rich rendering"
```

---

### Task 4: CLI + Client — markdown-aware `reply`

**Files:**
- Modify: `tools/collab-proto/src/client-core.ts` (`reply` → `buildReplyRich`)
- Modify: `tools/zettel-cli/src/index.ts` (usage note that `reply` accepts markdown)
- Test: `tools/collab-proto/test/rich-reply.test.ts`

**Interfaces:**
- Consumes: Task 2's `buildReplyRich`.
- Produces: `Client.reply(handle, markdown, time?)` now builds a rich reply via `buildReplyRich`. The CLI `reply <dir> <thread> <markdown…>` verb (unchanged dispatch) now accepts markdown.

- [ ] **Step 1: Write the failing test**

Append to `tools/collab-proto/test/rich-reply.test.ts`:

```ts
test("Client.reply accepts markdown and produces a rich reply", () => {
  const { c, handle } = seed();
  c.reply(handle, "hi **there** and `code`", 1001);
  const reply = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
  assert.match(reply.text, /hi there and code/);
  assert.deepEqual(reply.blocks[0]!.marks.map((m) => m.type).sort(), ["bold", "code"]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tools/collab-proto && node --import tsx --test test/rich-reply.test.ts`
Expected: FAIL — `Client.reply` still builds a plain reply (no marks), so `blocks[0].marks` is empty.

- [ ] **Step 3: Implement**

In `tools/collab-proto/src/client-core.ts`:
- Add `buildReplyRich` to the `./comments.ts` import.
- Change `reply` (`:183-184`) to use it:

```ts
  reply(handle: string, markdown: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: buildReplyRich(doc, this.agent, alloc, handle, markdown), extra: null }), time).file;
  }
```

> `buildReply` (the plain builder) stays exported for any caller that wants a plain reply, but `Client.reply` now routes through `buildReplyRich`. A plain-text reply still works (no markdown syntax → one paragraph, no marks — identical reading to before, now with a `"reply"` first marker from Task 1).

In `tools/zettel-cli/src/index.ts`: update the `reply` usage line to note markdown, e.g. `zettel reply <dir> <thread-handle> <markdown>   (bold/italic/links/`code`; blank line = new paragraph)`.

- [ ] **Step 4: Run tests + CLI smoke**

Run: `cd tools/collab-proto && node --import tsx --test test/rich-reply.test.ts && npm test` — Expected: PASS.
Then a binary smoke (substitute handles): comment a block, `reply <dir> <thread> "hi **bold**"`, `read --comments` — Expected: the reply text shows "hi bold" (CLI text strips marks; the panel styles them in 3a).

- [ ] **Step 5: Commit**

```bash
git add tools/collab-proto/src/client-core.ts tools/zettel-cli/src/index.ts tools/collab-proto/test/rich-reply.test.ts
git commit -m "feat(cli): markdown-aware reply (bold/italic/links/code, multi-paragraph)"
```

---

### Task 5: §6 structure + equivalence gates

**Files:**
- Test: `tools/collab-proto/test/rich-reply.test.ts` (gate block)

**Interfaces:**
- Consumes: Tasks 1–4. No production code — a failing gate means a defect in Tasks 1–4.

- [ ] **Step 1: Write the gate tests**

Append to `tools/collab-proto/test/rich-reply.test.ts`:

```ts
import { buildRetractReply } from "../src/comments.ts"; // if not already imported

test("gate: multi-paragraph rich reply is ONE reply (not N); retract targets the whole reply", () => {
  const { c, handle } = seed();
  c.reply(handle, "p1\n\np2\n\np3", 1001);
  const before = readThreads(c.doc).find((t) => t.handle === handle)!.replies;
  assert.equal(before.length, 1);                          // three paragraphs = ONE reply
  const target = before[0]!.handle;                        // the "reply" marker id
  c.retractReply(handle, target, 1002);                    // retract whole reply
  const after = readThreads(c.doc).find((t) => t.handle === handle)!.replies;
  assert.equal(after.length, 0);                           // entire multi-block reply gone (not just p1)
});

test("gate: shared-subset equivalence — reading is independent of which allocator minted it", () => {
  // Two clients, different agents → different ids, SAME markdown → SAME reading (blocks/text/mark types+values).
  const md = "a **b** c *d* [e](http://x) `f`";
  const read = (agent: string) => {
    const base = importMarkdown("Hello world here.\n", "import/md");
    const c = new Client(agent, base, []);
    const { handle } = c.comment(1, 6, 1000);
    c.reply(handle, md, 1001);
    const r = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
    return { text: r.text, marks: r.blocks[0]!.marks.map((m) => ({ type: m.type, from: m.from, to: m.to, value: m.value })) };
  };
  assert.deepEqual(read("julian"), read("mira"));          // id-agnostic reading equivalence
});

test("gate: code asymmetry — a CLI backtick reply round-trips a code mark in the reading", () => {
  const { c, handle } = seed();
  c.reply(handle, "run `npm test` now", 1001);
  const marks = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks[0]!.marks;
  const code = marks.find((m) => m.type === "code")!;
  assert.ok(code, "code mark present from backticks");     // panel (3a) styles this monospace
});
```

- [ ] **Step 2: Run the gates + full suite**

Run: `cd tools/collab-proto && node --import tsx --test test/rich-reply.test.ts` — Expected: PASS. Then `npm test` — Expected: PASS (no regressions across deletion/reactions/collab).

- [ ] **Step 3: Commit**

```bash
git add tools/collab-proto/test/rich-reply.test.ts
git commit -m "test(collab): §6 rich-reply gates — multi-paragraph=one reply, id-agnostic equivalence, code asymmetry"
```

---

## Self-Review

**Spec coverage (§2 rich text — CLI/model half; the composer is 3c):**
- Replies are blocks in the body slot with inline marks (bold/italic/link/code) → Tasks 2–3. ✅
- Reply-boundary so a multi-paragraph reply is ONE reply; retract/react target the whole reply → Task 1 + Task 5 gate (also closes feature-2 Minor 1). ✅
- CLI `reply` accepts markdown via the md-import subset (emphasis→marks, paragraphs→markers, links→link marks) → Tasks 2, 4. ✅
- Code marks: CLI emits from backticks, never stripped (hybrid amendment) → Task 2 + Task 5 asymmetry gate; panel styling is 3a. ✅
- Cross-modal equivalence gate (id-agnostic reading) → Task 5 (composer arm lands in 3c; the Send op reuses `buildReplyRich`'s exact shape, so the gate extends trivially). ✅
- Zero core edits → Global Constraints; everything in `tools/**`. ✅
- Emoji in text = Unicode, costs nothing → inherent (text runs carry any Unicode; no special handling). ✅

**Placeholder scan:** No "TBD"/"add error handling". Illustrative notes (seed offsets; `parseInline`/`attributesAt`/`apply` import-name confirmation; the post-splice anchor-resolution approach) are flagged inline with how to resolve against real APIs.

**Type consistency:** `buildReplyRich`/`ReplyBlock`/`ReplyMarkSpan`/`Reply.blocks`/`replyBlockRange`(reply-marker id)/`REPLY_FIRST` used consistently. `Reply.text` preserved for existing consumers (CLI, retract/react); `Reply.blocks` added for the 3a panel. `Client.reply` signature (handle, markdown, time?) unchanged in arity.

---

## Roadmap

This is **3b of feature 3**. Next: **3a Panel** — the side panel (adjustable width/scroll = module-`let` UI state) rendering the full thread from `readThreads`, including `Reply.blocks` with inline mark styling (bold/italic/link + **code monospace** via a web-side class map — the hybrid amendment; fall back + report if it needs a core view-dom change), the interactive reaction picker + per-reply chips (deferred from feature 1), and opening/pinning from a card click. Then **3c Composer** (draft-then-submit; Send reuses `buildReplyRich`'s Doc shape). **4. Links & addressing** follows.
