# Comments v2 — Deletion & Three States Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Retract (tombstone, honestly named) comment replies and threads — recoverable under a `showDeleted` reading — keeping the three states open / resolved / deleted distinct forever, reachable from the CLI and the seam-demo web surface.

**Architecture:** Deletion rides **existing generic machinery — zero new model ops, zero `@zettel/island-comment` changes**. A reply is retracted by a path-scoped splice-delete over its `[marker, text]` block in the thread's `body` slot; a thread is retracted by one transaction of `[splice-delete the island's single position (sets `IslandRun.deleted`/`livenessId` via the liveness-register LWW), remove the anchor `comment` mark]`. Undo is the model's inverse transaction (revive island + base-diff the mark back to `add`). The three states are already structurally orthogonal — `resolved` lives in island `props`, `deleted` in the island's liveness register, open = neither. A new `showDeleted` reading is threaded through `readThreads`/`readReplies` (core projection surfaces deleted *text* only, so deleted threads need their own reveal path). The web surface gets "Retract" affordances and a `showDeleted` toggle (module-`let` UI state), with deleted items struck through in the deleter's colour.

**Tech Stack:** TypeScript; `@zettel/model` splice/mark/invert (`spliceAt`, `MarkChange`, `invert`); the Store-based `Client` (`@zettel/editor-core`); vitest is not used here (this feature touches only `tools/**` — Node ≥22.18 native TS type-stripping + `node --test`); esbuild (web).

## Global Constraints

- **Zero new model ops, zero core edits, zero `@zettel/island-comment` changes.** Everything lands in `tools/collab-proto/src/` (`comments.ts`, `client-core.ts`), `tools/zettel-cli/src/index.ts`, and `tools/collab-proto/web/seam-demo.{ts,html}`. Deletion reuses `spliceAt`, `MarkChange`, and `invert` verbatim.
- **`tools/**` is standalone**, run via Node native type-stripping — **no TS parameter properties, enums, or namespaces**; explicit fields/plain functions only.
- **Record stays append-only.** Every retract writes exactly one *new* txn file (`<agent>.<range>.json`); it never rewrites base or existing txns. A retract undo is *also* a new (inverse) txn, never a rewrite.
- **Undo round-trips the READING, not the bytes.** Per ADR 016 a revived run carries the revive fresh `livenessId`, and undoing a mark-remove appends a re-add op — so `serialize()` is NOT byte-identical after delete→undo (verified empirically). Gate undo on `materialize()` / `readThreads()` equality, matching how existing `test/undo.test.ts` asserts `readText`. Nothing is erased; the record keeps the full tombstone+revive history.
- **Anchor-mark remove must reuse the add op's exact anchors.** `buildComment` created the `comment` mark with `start = anchorAt(from, "before")`, `end = anchorAt(to, "after")` (non-expanding). `removeMark(type="comment")` uses `configFor("comment")` = the *expanding* default (`after`/`before`) — a mismatch. Build the remove `MarkChange` **directly** reusing the winning add op's `start`/`end` anchors, not via `removeMark`.
- **Naming (spec §3 pin):** the affordance is honestly **"Retract"** (a recoverable tombstone, not an erase) — CLI verb `retract`, web button "Retract".
- **Known limitation to note, not solve:** the anchor-mark remove is LWW by `pidCompare(op.id, addId)`; a retractor whose agent sorts below the commenter may not win `attributesAt`. Rendering is correct regardless — the tombstoned island drops from `readThreads` and `decorations()`, so no highlight shows. The mark-remove is for record cleanliness + undo symmetry. Gate the same-agent round-trip.
- **Test command** (from `tools/collab-proto`): `node --import tsx --test test/deletion.test.ts`; full suite: `npm test`. Symlinks for `@zettel/*` may need adding (known gitignored-symlink gap) — add them if resolution fails; not a task defect.

---

### Task 1: `buildRetractReply` — path-scoped splice-delete of a reply block

**Files:**
- Modify: `tools/collab-proto/src/comments.ts` (add `replyBlockRange` helper + `buildRetractReply`)
- Test: `tools/collab-proto/test/deletion.test.ts` (created here)

**Interfaces:**
- Consumes: `spliceAt`, `parsePositionId`, `tx`, `positionCount`, `type Doc`, `type Transaction`, `type PositionId`, `type Allocator`, `type AgentId` from `@zettel/model`; the `meta` helper and `bodyDocOf` already in `comments.ts`.
- Produces:
  - `const replyBlockRange = (body: Doc, markerId: PositionId): { start: number; len: number }` — the reply block's live-offset range in the body slot (marker through the run before the next marker, or slot end). Throws if the marker isn't found.
  - `export const buildRetractReply = (doc: Doc, agent: AgentId, alloc: Allocator, thread: string, replyHandle: string): Transaction` — one path-scoped splice-delete over that range with a fresh `livenessId`.

- [ ] **Step 1: Write the failing test**

Create `tools/collab-proto/test/deletion.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { readThreads, buildRetractReply } from "../src/comments.ts";
import { importMarkdown } from "../../md-import/src/import.ts";

registerCommentIsland();

// A tiny seeded doc + a comment with two replies, returning the client and the thread handle.
const seedWithReplies = () => {
  const base = importMarkdown("Hello world paragraph here.\n", "import/md");
  const c = new Client("julian", base, []);
  // comment "Hello" (offsets inside the first block; compute a real in-block range)
  const { handle } = c.comment(1, 6, 1000);
  c.reply(handle, "first reply", 1001);
  c.reply(handle, "second reply", 1002);
  return { c, handle };
};

test("buildRetractReply tombstones a reply block; readThreads hides it by default", () => {
  const { c, handle } = seedWithReplies();
  const t0 = readThreads(c.doc).find((x) => x.handle === handle)!;
  assert.equal(t0.replies.length, 2);
  const target = t0.replies[0]!.handle; // retract the first reply
  c.edit((doc, alloc) => buildRetractReply(doc, "julian", alloc, handle, target), 1003);
  const t1 = readThreads(c.doc).find((x) => x.handle === handle)!;
  assert.equal(t1.replies.length, 1);
  assert.equal(t1.replies[0]!.text, "second reply");
});
```

> `c.comment(1, 6, …)` offsets are illustrative — derive a real in-block range from `c.doc` if 1..6 don't land inside the seeded paragraph (mirror how `test/reactions.test.ts` picks a range).

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tools/collab-proto && node --import tsx --test test/deletion.test.ts`
Expected: FAIL — `buildRetractReply` is not exported.

- [ ] **Step 3: Write minimal implementation**

In `tools/collab-proto/src/comments.ts`, add after `buildReact` (near the other `build*` fns). First confirm the imports at the top include `positionCount`, `positionIdAt`/`offsetOf` — add what's missing to the existing `@zettel/model` import:

```ts
// The live-offset range of the reply block whose marker is `markerId`, within the body slot:
// from the marker through every run up to (excluding) the next marker, or the slot end.
const replyBlockRange = (body: Doc, markerId: PositionId): { start: number; len: number } => {
  const runs = [...body.store.runs()];
  let offset = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    const rlen = r.kind === "text" ? r.text.length : 1;
    if (r.kind === "marker" && r.id.agent === markerId.agent && r.id.counter === markerId.counter && !r.deleted) {
      let len = rlen;
      for (let j = i + 1; j < runs.length; j++) {
        const rr = runs[j]!;
        if (rr.kind === "marker") break;
        len += rr.kind === "text" ? rr.text.length : 1;
      }
      return { start: offset, len };
    }
    if (!r.deleted) offset += rlen; // live-offset space skips tombstones
  }
  throw new Error(`retract-reply: reply block not found: ${serializePositionId(markerId)}`);
};

// Retract a reply: one path-scoped splice-delete over the reply block's [marker, ...text]
// range in the thread's `body` slot, with a fresh livenessId. Invert = revive (same ids,
// text + reactions preserved). No new op kind.
export const buildRetractReply = (
  doc: Doc, agent: AgentId, alloc: Allocator, thread: string, replyHandle: string,
): Transaction => {
  const threadId = parsePositionId(thread);
  const body = bodyDocOf(doc, threadId);
  const { start, len } = replyBlockRange(body, parsePositionId(replyHandle));
  const path = [{ islandId: threadId, slotId: "body" }];
  const op = spliceAt(body, start, len, undefined, undefined, path, alloc.alloc(1)[0]!);
  return tx(meta("retract-reply", agent), op);
};
```

> `bodyDocOf` and `meta` already exist in `comments.ts`. If `positionCount` isn't needed here, don't add it. Ensure `serializePositionId` is imported (it is, used elsewhere in the file).

- [ ] **Step 4: Run test to verify it passes**

Run: `cd tools/collab-proto && node --import tsx --test test/deletion.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/collab-proto/src/comments.ts tools/collab-proto/test/deletion.test.ts
git commit -m "feat(collab): buildRetractReply — path-scoped splice-delete of a reply block"
```

---

### Task 2: `buildRetractThread` — island tombstone + anchor-mark remove

**Files:**
- Modify: `tools/collab-proto/src/comments.ts` (add `buildRetractThread`; export a helper to find the anchor add op)
- Test: `tools/collab-proto/test/deletion.test.ts`

**Interfaces:**
- Consumes: `spliceAt`, `offsetOf` (from `@zettel/model` — `offsetOf(doc, id): number | null`), `type MarkOp`, `type MarkChange`; the existing `COMMENT_MARK` constant and `markByHandle`-style lookup in `readThreads`.
- Produces: `export const buildRetractThread = (doc: Doc, agent: AgentId, alloc: Allocator, thread: string): Transaction` — one txn of `[island splice-delete, comment-mark remove]`.

- [ ] **Step 1: Write the failing test**

Append to `tools/collab-proto/test/deletion.test.ts`:

```ts
import { buildRetractThread } from "../src/comments.ts";
import { materialize } from "@zettel/model";

test("buildRetractThread tombstones the island + removes the anchor; default reading drops it", () => {
  const { c, handle } = seedWithReplies();
  assert.equal(readThreads(c.doc).some((t) => t.handle === handle), true);
  c.edit((doc, alloc) => buildRetractThread(doc, "julian", alloc, handle), 1004);
  // default reading: the thread is gone
  assert.equal(readThreads(c.doc).some((t) => t.handle === handle), false);
});

test("retract thread → undo restores the reading exactly (thread + anchor + replies)", () => {
  const { c, handle } = seedWithReplies();
  const readBefore = materialize(c.doc);
  const threadBefore = readThreads(c.doc).find((t) => t.handle === handle)!;
  c.edit((doc, alloc) => buildRetractThread(doc, "julian", alloc, handle), 1004);
  const un = c.undo(1005);
  assert.ok(un && "file" in un, "undo produced an inverse txn");
  assert.equal(materialize(c.doc), readBefore);                     // the READING round-trips exactly
  const after = readThreads(c.doc).find((t) => t.handle === handle)!;
  assert.deepEqual(after.anchor, threadBefore.anchor);              // anchor mark restored (re-add on undo)
  assert.equal(after.replies.length, threadBefore.replies.length); // replies restored
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tools/collab-proto && node --import tsx --test test/deletion.test.ts`
Expected: FAIL — `buildRetractThread` not exported.

- [ ] **Step 3: Write minimal implementation**

In `tools/collab-proto/src/comments.ts`, add `offsetOf` to the `@zettel/model` import, and add:

```ts
// The winning `comment` add op for `handle` (the anchor), or undefined. Same lookup readThreads
// uses (by op.value === handle among action:"add" comment ops).
const anchorAddOp = (doc: Doc, handle: string): MarkOp | undefined => {
  for (const op of doc.markOps) if (op.type === COMMENT_MARK && op.action === "add" && String(op.value) === handle) return op;
  return undefined;
};

// Retract a thread: ONE transaction = tombstone the island's single position (LWW liveness
// register, sets IslandRun.deleted/livenessId) + remove the anchor `comment` mark. The remove
// reuses the add op's EXACT anchors (buildComment used before/after, non-expanding — removeMark's
// configFor("comment") default biases would not match). Invert restores both (revive island +
// base-diff the mark back to `add`) as one inverse transaction.
export const buildRetractThread = (doc: Doc, agent: AgentId, alloc: Allocator, thread: string): Transaction => {
  const threadId = parsePositionId(thread);
  const islandOffset = offsetOf(doc, threadId);
  if (islandOffset === null) throw new Error(`retract-thread: island not found: ${thread}`);
  const tombstone = spliceAt(doc, islandOffset, 1, undefined, undefined, undefined, alloc.alloc(1)[0]!);

  const add = anchorAddOp(doc, thread);
  const ops = [tombstone] as const;
  if (!add) return tx(meta("retract-thread", agent), ...ops); // no anchor to remove (already gone)

  const markRemove: MarkChange = {
    op: "mark",
    markOp: { id: alloc.alloc(1)[0]!, type: COMMENT_MARK, action: "remove", start: add.start, end: add.end },
  };
  return tx(meta("retract-thread", agent), tombstone, markRemove);
};
```

> `MarkChange`/`MarkOp` types come from `@zettel/model` — add them to the type imports if not present. `tx(meta, ...ops)` accepts a variadic op list (see `buildComment`, which passes two ops).

- [ ] **Step 4: Run test to verify it passes**

Run: `cd tools/collab-proto && node --import tsx --test test/deletion.test.ts`
Expected: PASS (both new tests). The reading round-trip confirms the two-op inverse (revive island + mark re-add) restores the thread. NOTE (ADR 016): serialization is NOT byte-identical after undo — a revived run carries the revive fresh livenessId and the mark log gains remove+re-add ops; the record keeps that full history (nothing is erased). Byte-identity holds at the READING (materialize) level, which is what the spec byte-identical gate means in practice. Do NOT assert serialize() equality after undo.

- [ ] **Step 5: Commit**

```bash
git add tools/collab-proto/src/comments.ts tools/collab-proto/test/deletion.test.ts
git commit -m "feat(collab): buildRetractThread — island tombstone + anchor-mark remove (undo restores both)"
```

---

### Task 3: `showDeleted` reading + three-state fields on `Thread`/`Reply`

**Files:**
- Modify: `tools/collab-proto/src/comments.ts` (`readThreads` gains an opts param; `Thread`/`Reply` gain `deleted`/`deletedBy`; `readReplies` gains `showDeleted`)
- Test: `tools/collab-proto/test/deletion.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces:
  - `Thread` gains `readonly deleted: boolean` and `readonly deletedBy?: AgentId`.
  - `Reply` gains `readonly deleted: boolean` and `readonly deletedBy?: AgentId`.
  - `readThreads(doc: Doc, opts?: { showDeleted?: boolean }): Thread[]` — default (no opts / false) is **byte-for-byte the current behavior** (deleted threads/replies absent). `showDeleted: true` includes deleted threads (and deleted replies) carrying the deleter agent.
  - A three-state is derivable by the caller: `deleted ? "deleted" : resolved ? "resolved" : "open"`.

- [ ] **Step 1: Write the failing test**

Append to `tools/collab-proto/test/deletion.test.ts`:

```ts
test("showDeleted reveals a retracted thread with its deleter; default hides it", () => {
  const { c, handle } = seedWithReplies();
  c.edit((doc, alloc) => buildRetractThread(doc, "julian", alloc, handle), 1004);
  assert.equal(readThreads(c.doc).some((t) => t.handle === handle), false);                 // default: absent
  const shown = readThreads(c.doc, { showDeleted: true }).find((t) => t.handle === handle);
  assert.ok(shown, "present under showDeleted");
  assert.equal(shown!.deleted, true);
  assert.equal(shown!.deletedBy, "julian");
});

test("showDeleted reveals a retracted reply with its deleter", () => {
  const { c, handle } = seedWithReplies();
  const target = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.handle;
  c.edit((doc, alloc) => buildRetractReply(doc, "julian", alloc, handle, target), 1003);
  const t = readThreads(c.doc, { showDeleted: true }).find((x) => x.handle === handle)!;
  const del = t.replies.find((r) => r.deleted);
  assert.ok(del, "deleted reply present under showDeleted");
  assert.equal(del!.deletedBy, "julian");
  assert.equal(t.replies.filter((r) => !r.deleted).length, 1); // the surviving reply
});

test("default readThreads is unchanged: no deleted field leakage breaks existing shape", () => {
  const { c, handle } = seedWithReplies();
  const t = readThreads(c.doc).find((x) => x.handle === handle)!;
  assert.equal(t.deleted, false);
  assert.equal(t.replies.every((r) => r.deleted === false), true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tools/collab-proto && node --import tsx --test test/deletion.test.ts`
Expected: FAIL — `readThreads` takes no opts; `Thread.deleted`/`Reply.deleted` undefined.

- [ ] **Step 3: Write minimal implementation**

In `tools/collab-proto/src/comments.ts`:

- Extend the interfaces:

```ts
export interface Reply {
  readonly author: AgentId;
  readonly handle: string;
  readonly text: string;
  readonly reactions: readonly ReactionSummary[];
  readonly deleted: boolean;
  readonly deletedBy?: AgentId;   // the retractor (reply run's livenessId agent), when deleted
}
export interface Thread {
  readonly handle: string;
  readonly resolved: boolean;
  readonly deleted: boolean;
  readonly deletedBy?: AgentId;   // the retractor (island livenessId agent), when deleted
  readonly replies: readonly Reply[];
  readonly reactions: readonly ReactionSummary[];
  readonly anchor: { readonly from: number; readonly to: number } | null;
  readonly anchorText: string;
}
```

- Change `readThreads` to accept opts and stop unconditionally skipping deleted islands:

```ts
export const readThreads = (doc: Doc, opts?: { showDeleted?: boolean }): Thread[] => {
  const showDeleted = opts?.showDeleted === true;
  const markByHandle = new Map<string, MarkOp>();
  for (const op of doc.markOps) if (op.type === COMMENT_MARK && op.action === "add") markByHandle.set(String(op.value), op);
  const full = materialize(doc);

  const out: Thread[] = [];
  for (const r of doc.store.runs()) {
    if (r.kind !== "island" || r.islandType !== "comment-thread") continue;
    if (r.deleted && !showDeleted) continue;              // default reading hides deleted threads
    const handle = serializePositionId(r.id);
    const mark = markByHandle.get(handle);
    let anchor: Thread["anchor"] = null;
    let anchorText = "";
    if (mark && !r.deleted) {                             // a retracted thread's anchor mark was removed
      const from = resolveAnchor(doc, mark.start), to = resolveAnchor(doc, mark.end);
      anchor = { from, to };
      anchorText = full.slice(from, to);
    }
    const props = r.props as CommentProps;
    out.push({
      handle,
      resolved: props.resolved === true,
      deleted: r.deleted === true,
      deletedBy: r.deleted ? r.livenessId?.agent : undefined,
      replies: readReplies(r.slots["body"], props, showDeleted),
      reactions: summarizeReactions(props, r.id),
      anchor,
      anchorText,
    });
  }
  return out;
};
```

- Update `readReplies` to accept `showDeleted` and surface deleted replies:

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
    if (r.deleted && !showDeleted) continue;             // default: hide tombstoned reply runs
    if (r.kind === "marker") {
      flush();
      current = { author: r.id.agent, markerId: r.id, text: "", deleted: r.deleted === true, deletedBy: r.deleted ? r.livenessId?.agent : undefined };
      continue;
    }
    if (r.kind === "text" && current) current.text += r.text;
  }
  flush();
  return replies;
};
```

> Note: all `readReplies` call sites are inside `readThreads` (the only caller); the new third arg is supplied there. `Reply.deleted` defaults to `false` for a live reply — existing consumers reading `.author`/`.text`/`.reactions` are unaffected (fields only added).

- [ ] **Step 4: Run test to verify it passes + no regressions**

Run: `cd tools/collab-proto && node --import tsx --test test/deletion.test.ts`
Expected: PASS. Then the full suite for shape-growth fallout: `cd tools/collab-proto && npm test` — Expected: PASS (existing `collab.test.ts`/`gates.test.ts`/`reactions.test.ts` unaffected; if any deep-asserts `Thread`/`Reply` shape, update it to include `deleted: false`, mirroring how the reactions slice handled shape growth).

- [ ] **Step 5: Commit**

```bash
git add tools/collab-proto/src/comments.ts tools/collab-proto/test/deletion.test.ts
git commit -m "feat(collab): showDeleted reading + open/resolved/deleted state fields on Thread/Reply"
```

---

### Task 4: `Client.retractThread` / `Client.retractReply`

**Files:**
- Modify: `tools/collab-proto/src/client-core.ts` (two methods + imports)
- Test: `tools/collab-proto/test/deletion.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2's `buildRetractThread`/`buildRetractReply`; the existing private `commit` helper.
- Produces:
  - `retractThread(thread: string, time?: number): TxnFile`
  - `retractReply(thread: string, replyHandle: string, time?: number): TxnFile`

- [ ] **Step 1: Write the failing test**

Append to `tools/collab-proto/test/deletion.test.ts`:

```ts
test("Client.retractThread / retractReply emit one new txn each (append-only) and hide by default", () => {
  const { c, handle } = seedWithReplies();
  const before = c.files().length;
  const target = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.handle;
  const f1 = c.retractReply(handle, target, 1003);
  const f2 = c.retractThread(handle, 1004);
  assert.equal(c.files().length, before + 2);      // two NEW txn files, nothing rewritten
  assert.notEqual(f1.name, f2.name);
  assert.equal(readThreads(c.doc).some((t) => t.handle === handle), false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tools/collab-proto && node --import tsx --test test/deletion.test.ts`
Expected: FAIL — `retractThread`/`retractReply` are not methods.

- [ ] **Step 3: Write minimal implementation**

In `tools/collab-proto/src/client-core.ts`:
- Add `buildRetractThread, buildRetractReply` to the existing `import { … } from "./comments.ts";`.
- Add the methods next to `react`/`resolve`:

```ts
  retractThread(thread: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: buildRetractThread(doc, this.agent, alloc, thread), extra: null }), time).file;
  }

  retractReply(thread: string, replyHandle: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: buildRetractReply(doc, this.agent, alloc, thread, replyHandle), extra: null }), time).file;
  }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd tools/collab-proto && node --import tsx --test test/deletion.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/collab-proto/src/client-core.ts tools/collab-proto/test/deletion.test.ts
git commit -m "feat(collab): Client.retractThread / retractReply"
```

---

### Task 5: CLI `retract` verb + `read --show-deleted`

**Files:**
- Modify: `tools/zettel-cli/src/index.ts` (`retract` verb, dispatch, usage; `--show-deleted` in `cmdRead`/`commentsText`)
- Test: `tools/collab-proto/test/deletion.test.ts` (a CLI-level behavioral check via `Client`, plus a binary smoke in the steps)

**Interfaces:**
- Consumes: Task 4's `Client.retractThread`/`retractReply`; the existing `clientFor(dir, AGENT)`, `writeTxn`, `commentsText`.
- Produces:
  - CLI verb `retract <dir> <thread> [reply]` — with a reply handle → `retractReply`; without → `retractThread`.
  - `read --comments --show-deleted` renders deleted threads/replies, each tagged `[retracted by <agent>]`.

- [ ] **Step 1: Write the failing test**

Append to `tools/collab-proto/test/deletion.test.ts` (behavioral, exercised through `Client` + `readThreads`, which the CLI verb wraps):

```ts
test("showDeleted CLI reading formats a retracted thread with its retractor", () => {
  const { c, handle } = seedWithReplies();
  c.edit((doc, alloc) => buildRetractThread(doc, "julian", alloc, handle), 1004);
  const shown = readThreads(c.doc, { showDeleted: true }).find((t) => t.handle === handle)!;
  // the CLI's commentsText(--show-deleted) must be able to render this: state + retractor available
  assert.equal(shown.deleted, true);
  assert.equal(shown.deletedBy, "julian");
});
```

- [ ] **Step 2: Run test to verify it fails / passes**

Run: `cd tools/collab-proto && node --import tsx --test test/deletion.test.ts`
Expected: PASS already (this asserts Task 3's reading; it guards the data the CLI formats). The *CLI wiring* itself is verified by the smoke in Step 4.

- [ ] **Step 3: Implement the CLI verb + flag**

In `tools/zettel-cli/src/index.ts`:
- `commentsText` gains a `showDeleted` param and renders deleted items. Replace its signature + head/reply formatting:

```ts
const commentsText = (doc: Doc, showDeleted: boolean): string => {
  const threads = readThreads(doc, { showDeleted });
  if (threads.length === 0) return "(no comments)";
  const tag = (deleted: boolean, by?: string): string => (deleted ? `[retracted by ${by ?? "?"}] ` : "");
  return threads
    .map((t) => {
      const state = t.deleted ? tag(true, t.deletedBy) : t.resolved ? "[resolved] " : "";
      const head = `● ${state}“${t.anchorText || "(deleted)"}”  ${t.handle}${chip(t.reactions)}`;
      const replies = t.replies
        .map((r) => `    ${tag(r.deleted, r.deletedBy)}${r.author}: ${r.text}${chip(r.reactions)}   [${r.handle}]`)
        .join("\n");
      return replies ? `${head}\n${replies}` : head;
    })
    .join("\n\n");
};
```

- `cmdRead` passes the flag:

```ts
const cmdRead = (dir: string, flags: Set<string>): void => {
  const c = clientFor(dir, AGENT);
  if (flags.has("--authors")) console.log(authorsText(c.doc));
  else console.log(readingText(project(c.doc)));
  if (flags.has("--comments")) { console.log("\n--- comments ---"); console.log(commentsText(c.doc, flags.has("--show-deleted"))); }
};
```

- Add the `retract` verb:

```ts
const cmdRetract = (dir: string, thread: string, reply?: string): void => {
  const c = clientFor(dir, AGENT);
  const file = reply ? c.retractReply(thread, reply, Date.now()) : c.retractThread(thread, Date.now());
  writeTxn(dir, file);
  console.log(reply ? `retracted reply ${reply} in ${thread}` : `retracted thread ${thread}`);
};
```

- Dispatch (after the `react` branch):

```ts
  else if (verb === "retract") { if (!args[0]) usage(); else cmdRetract(dir, args[0], args[1]); }
```

- Usage banner: add
```
  zettel retract <dir> <thread> [reply]                   (omit reply to retract the whole thread)
```
and note `--show-deleted` on the `read` line.

- [ ] **Step 4: Smoke-test the binary end-to-end**

```bash
cd tools/collab-proto && npm run seed && rm -rf /tmp/del-smoke && cp -r demo /tmp/del-smoke && mkdir -p /tmp/del-smoke/txns
# comment + reply + retract + read (substitute <blk>/<thread>/<reply> with printed handles)
node ../zettel-cli/src/index.ts comment /tmp/del-smoke <blk> "note" --agent julian
node ../zettel-cli/src/index.ts read    /tmp/del-smoke --comments            # thread visible
node ../zettel-cli/src/index.ts retract /tmp/del-smoke <thread> --agent julian
node ../zettel-cli/src/index.ts read    /tmp/del-smoke --comments            # thread gone (default)
node ../zettel-cli/src/index.ts read    /tmp/del-smoke --comments --show-deleted  # shows [retracted by julian]
```

Expected: default `read --comments` drops the retracted thread; `--show-deleted` shows it tagged `[retracted by julian]`; each `retract` wrote exactly one new file under `/tmp/del-smoke/txns/` (append-only).

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/src/index.ts tools/collab-proto/test/deletion.test.ts
git commit -m "feat(cli): retract verb + read --show-deleted"
```

---

### Task 6: §6 Deletion gates

**Files:**
- Test: `tools/collab-proto/test/deletion.test.ts` (gate block)

**Interfaces:**
- Consumes: everything from Tasks 1–4, plus `serialize` from `@zettel/model`. No new production code — a failing gate means fix Tasks 1–4.

- [ ] **Step 1: Write the gate tests**

Append to `tools/collab-proto/test/deletion.test.ts`:

```ts
// NOTE: replies live in the thread island's `body` SLOT sub-doc, which top-level `materialize()`
// does NOT recurse into — so the reply round-trip must be read via `readThreads` (the slot-aware
// reading), not materialize(). (materialize is the right primitive only for TOP-LEVEL text.)
test("gate: retract-reply → undo restores the reply reading exactly", () => {
  const { c, handle } = seedWithReplies();
  const repliesOf = () => readThreads(c.doc).find((t) => t.handle === handle)!.replies.map((r) => r.text);
  const before = repliesOf();
  const target = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.handle;
  c.retractReply(handle, target, 2001);
  assert.notDeepEqual(repliesOf(), before);        // the reply is gone from the default reading
  const un = c.undo(2002);
  assert.ok(un && "file" in un);
  assert.deepEqual(repliesOf(), before);           // revive restores it. NOT serialize (livenessId lingers, ADR 016).
});

test("gate: record stays append-only — retract + undo only ADD txn files", () => {
  const { c, handle } = seedWithReplies();
  const n0 = c.files().length;
  c.retractThread(handle, 3001);
  c.undo(3002);
  assert.equal(c.files().length, n0 + 2);          // one retract file + one undo file, nothing rewritten
  // every file name is unique (append-only naming)
  const names = c.files().map((f) => f.name);
  assert.equal(new Set(names).size, names.length);
});

test("gate: deleted thread absent from default reading, present under showDeleted; three states distinct", () => {
  const { c, handle } = seedWithReplies();
  c.resolve(handle, 4000);
  assert.equal(readThreads(c.doc).find((t) => t.handle === handle)!.resolved, true);   // resolved ≠ deleted
  c.retractThread(handle, 4001);
  assert.equal(readThreads(c.doc).some((t) => t.handle === handle), false);            // deleted: hidden default
  const shown = readThreads(c.doc, { showDeleted: true }).find((t) => t.handle === handle)!;
  assert.equal(shown.deleted, true);
  assert.equal(shown.resolved, true);              // both flags coexist in the record; state = deleted wins for display
});
```

- [ ] **Step 2: Run the gates**

Run: `cd tools/collab-proto && node --import tsx --test test/deletion.test.ts`
Expected: PASS. If a reading round-trip gate fails, the retract txn is not cleanly invertible — re-check that `buildRetractThread` uses the add op anchors verbatim (Task 2) and that the reply retract targets exactly the block range (Task 1). (These gates assert materialize equality, never serialize equality — see Task 2 ADR-016 note.)

- [ ] **Step 3: Full suite (no regressions)**

Run: `cd tools/collab-proto && npm test`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add tools/collab-proto/test/deletion.test.ts
git commit -m "test(collab): §6 deletion gates — undo byte-identical, append-only, states distinct"
```

---

### Task 7: Web — "Retract" affordances + showDeleted toggle + struck rendering (seam-demo)

**Files:**
- Modify: `tools/collab-proto/web/seam-demo.ts` (Retract buttons; `showDeleted` toggle; render deleted threads/replies struck; build the retract txn via a `build*` import)
- Modify: `tools/collab-proto/web/seam-demo.html` (toggle control + `.deleted`/`del-author` CSS)

**Interfaces:**
- Consumes: `readThreads` (now `showDeleted`-aware) and `buildRetractThread`/`buildRetractReply` from `../src/comments.ts`; `editor.dispatch`. UI state `let showDeleted = false` (module-level, never record).
- Produces: read-write retract (thread + per-reply) on the seam-demo page, a showDeleted toggle, and struck-through deleter-coloured rendering of deleted items when the toggle is on.

- [ ] **Step 1: Wire imports + module state**

In `tools/collab-proto/web/seam-demo.ts`:
- Extend the comments import: `import { buildComment, buildReply, buildResolve, buildRetractThread, buildRetractReply, readThreads, type Thread } from "../src/comments.ts";`
- Add module-level UI state near `let activeHandle`: `let showDeleted = false;`
- Change the two `readThreads(...)` call sites — in `render()` (`readThreads(editor.doc)`) and `decorations()` (`readThreads(doc)`) — to pass `{ showDeleted }` in `render()` only. **`decorations()` must NOT pass `showDeleted`** (a retracted thread has no anchor mark, and deleted islands must never paint an in-text highlight): keep `decorations()` reading the default (live) set.

- [ ] **Step 2: Render deleted threads/replies struck (rail) + a Retract button**

In `renderRail`, the current filter is `threads.filter((t) => !t.resolved)`. Change it so that, with `showDeleted` on, deleted threads are included (struck); by default they remain excluded:

```ts
const visible = threads.filter((t) => !t.resolved && (!t.deleted || showDeleted));
```

In `buildCard(t)`:
- Add a `deleted` class + deleter colour when `t.deleted`:

```ts
if (t.deleted) { card.classList.add("deleted"); const s = slugOf(t.deletedBy); if (s) card.classList.add(`del-author-${s}`); }
```
(add a local `slugOf` mirroring view-dom's: lowercase, non-alnum → `-`, trim `-`; return undefined if empty.)

- Render each reply with a struck style + per-reply Retract button. Where replies are appended, when `r.deleted` add `d.classList.add("deleted")`; and for a LIVE reply add a small "Retract" button:

```ts
if (!r.deleted) {
  const rm = document.createElement("button");
  rm.className = "mini";
  rm.textContent = "Retract";
  rm.onclick = (e) => { e.stopPropagation(); if (editor) editor.dispatch(buildRetractReply(editor.doc, AGENT, freshAlloc(), t.handle, r.handle).ops); };
  d.appendChild(rm);
}
```

- Add a thread-level "Retract" button in the card's button row (beside Resolve), only when `!t.deleted`:

```ts
const retractBtn = document.createElement("button");
retractBtn.textContent = "Retract";
retractBtn.onclick = (e) => { e.stopPropagation(); if (editor) editor.dispatch(buildRetractThread(editor.doc, AGENT, freshAlloc()).ops); };
row.appendChild(retractBtn);
```

> `freshAlloc()` and `AGENT` and `editor.dispatch(txn.ops)` are the exact pattern the existing Resolve button and `wireCommentCreation` use — mirror them. `buildRetractThread(editor.doc, AGENT, freshAlloc())` — confirm `freshAlloc()` returns an `Allocator` (it's what the existing reply/resolve dispatch uses).

- [ ] **Step 3: showDeleted toggle control**

In `seam-demo.html`, add a toggle button near the top (mirror `tools/homepage/web/main.ts`'s `tDeleted` pattern), e.g. `<button id="toggleDeleted">Show retracted</button>`. In `seam-demo.ts`, wire it:

```ts
const td = document.getElementById("toggleDeleted");
if (td) td.onclick = () => { showDeleted = !showDeleted; td.classList.toggle("on", showDeleted); render(); };
```

- [ ] **Step 4: CSS**

In `seam-demo.html` `<style>`:

```css
.card.deleted { opacity: 0.6; }
.card.deleted .snip, .reply.deleted { text-decoration: line-through; }
.reply.deleted { opacity: 0.6; }
button.mini { font-size: 11px; padding: 1px 5px; margin-left: 6px; }
#toggleDeleted.on { background: #333; color: #fff; }
/* deleter colours — one class per agent slug, matching view-dom's del-author-<slug> convention */
.del-author-julian .snip { text-decoration-color: #c0392b; }
```

- [ ] **Step 5: Build + verify**

Run: `cd tools/collab-proto && node web/build.mjs`
Expected: both bundles build with no esbuild error. (Read-write UI; correctness of the retract/undo is already covered by the model/CLI gates. Commit source only — `web/dist/` is gitignored.)

- [ ] **Step 6: Commit**

```bash
git add tools/collab-proto/web/seam-demo.ts tools/collab-proto/web/seam-demo.html
git commit -m "feat(web): Retract affordances + showDeleted toggle + struck rendering (seam-demo)"
```

---

## Self-Review

**Spec coverage (§3 Deletion + §6 Deletion gates):**
- Delete a reply = splice-delete of the block's range in the body slot; invertible, attributed, recoverable under showDeleted → Tasks 1, 3, 6. ✅
- Delete a thread = one txn: tombstone island seat (liveness LWW) + remove anchor mark; undo restores both → Task 2 (reading round-trip gate; serialize is not byte-identical by ADR 016, noted). ✅
- Default hides deleted threads/replies everywhere (rail, paint); showDeleted reveals struck in deleter's colour → Tasks 3 (reading), 7 (rail struck + toggle; `decorations()` stays default so paint never shows deleted). ✅
- Three states open/resolved/deleted distinct forever → Tasks 3 + 6 (resolved+deleted coexist in record; deleted wins display). ✅
- Pin (naming) "Retract" → CLI verb + web button (Global Constraints). ✅
- CLI: retract + show-deleted reading → Task 5. ✅
- §6 gates: delete→undo reading round-trip; deleted absent-default/present-showDeleted; append-only (only added files) → Task 6. ✅
- Zero-core / zero new op: everything in `tools/**`, reusing `spliceAt`/`MarkChange`/`invert` → Global Constraints; no `packages/**` touched. ✅

**Placeholder scan:** No "TBD"/"add error handling"/"similar to Task N". Illustrative-value notes (seed offsets in Task 1; `freshAlloc()` confirmation in Task 7) are flagged inline with how to resolve against sibling code.

**Type consistency:** `buildRetractReply`/`buildRetractThread`/`retractReply`/`retractThread`/`replyBlockRange`/`anchorAddOp` used identically across tasks. `Thread.deleted`/`deletedBy` + `Reply.deleted`/`deletedBy` introduced in Task 3, consumed in Tasks 5 (CLI) and 7 (web). `readThreads(doc, { showDeleted })` signature threaded consistently. The known anchor-mark cross-agent LWW limitation is stated in Global Constraints and does not affect the same-agent gates.

---

## Roadmap — remaining feature plans

This is plan **2 of 4**. Feature 1 (Reactions) is merged to main. After this: **3. Panel + Rich text** (adjustable side panel on seam-demo; composer = a second `createEditor()` mount on the thread `body` slot with its own History; markdown-aware CLI `reply`; the interactive reaction picker + per-reply chips land here), then **4. Links & addressing** (`<record>#thread=<agent>:<counter>` grammar; browser deep-link opens the panel; CLI `thread <id> [--brief]`; a retracted thread resolves under showDeleted — an honest 410, depends on this feature's showDeleted reading + feature 3's panel).
