# Record-Scoped Threads Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A thread whose scope is the whole record — filed with `zettel post` / `zettel_post`, read honestly by every surface with no anchor and no "on" line, owed exactly like an anchored thread when it mentions the viewer.

**Architecture:** Same `comment-thread` island, filed by one `island-file` op into the doc-level `unplaced` map with `scope: "record"` in its props and **no** comment mark. `readThreads` reads scope by strict equality on the prop (absence = anchored, the ground state) and never consults the anchor-mark map for a record row. Every "no anchor ⇒ orphan" predicate reads scope first. Resolve/reopen/react/retract/undo are the existing handle-keyed paths, gated for identity. `unansweredFor` is untouched; the shelf-band agreement gate grows two shapes.

**Tech Stack:** TypeScript strict, pnpm workspace (never run `pnpm` verbs in the worktree), vitest (packages, newsprint), `node --test` (zettel-cli), Playwright (newsprint e2e), Preact (newsprint pane).

**Spec:** `docs/superpowers/specs/2026-09-02-record-scoped-threads-design.md` — approved §13. Read it first; every task cites its section.

## Global Constraints

- **Worktree:** `.worktrees/record-scoped-threads`, branch `cc/record-scoped-threads`. Before trusting any test: `realpath .worktrees/record-scoped-threads/node_modules/@zettel/model` must resolve INSIDE the worktree. Mirror node_modules from the primary if absent (Task 0). Never run any `pnpm` verb in the worktree.
- **Test commands (verbatim):**
  - packages / newsprint unit: `cd .worktrees/record-scoped-threads && npx vitest run <path>`
  - zettel-cli: `cd .worktrees/record-scoped-threads/tools/zettel-cli && node --import tsx --test test/<file>.test.ts`
  - types: `cd .worktrees/record-scoped-threads && npx tsc --noEmit -p tools/zettel-cli/tsconfig.json` and `npx tsc --noEmit -p tools/newsprint/tsconfig.json` (never `tsc -b`)
  - e2e: `cd .worktrees/record-scoped-threads && ZETTEL_NO_BROWSER=1 npx playwright test tools/newsprint/e2e/record-thread.e2e.ts`
- **The whole-record fence** (`scripts/whole-record-fence.test.ts`): no new `doc.markOps` / `store.runs()` call sites under `packages/marginalia/src` or `tools/newsprint/web`. Task 2 adds none: scope is read from `r.props`, and the record row simply skips the existing `markByHandle` lookup.
- **Stored claim, verbatim:** `props.scope === "record"`. Nothing ever writes `"anchored"`.
- **Strings, verbatim:** CLI head `● (this record)  thread=<h>` (two spaces before `thread=`, state tag before the parenthesis as today: `● [resolved] (this record)  thread=<h>`); CLI receipt `posted to <dir> → thread <h>`; refusals `zettel post: empty markdown` (via `emptyMarkdownRefusal("post")`) and `zettel_post: takes no handle — it posts to the record itself. To comment on a block, use zettel_comment.`; Newsprint aria-label `Thread to this record, N turns, last from <seat>` / `Thread to this record, no turns yet`.
- **Doors, verbatim:** `post` (CLI), `post/mcp` (MCP). Origin of the filing txn: `comment` (spec §3.2).
- **Version:** `tools/zettel-cli` ships **0.70.0** (minor) with one CHANGELOG entry (Task 11). Nothing is pushed. Merge to local `main` is the last step and is Julian-gated by the merge question (Task 12).
- **Never `git add -A`; stage paths explicitly. Never edit txn JSON. Never write under another seat.**

---

## File map

| File | Responsibility |
|---|---|
| `packages/island-comment/src/index.ts` | `ThreadScope`, `CommentProps.scope` |
| `packages/marginalia/src/comments.ts` | `buildRecordThread`; `Thread.scope`; `readThreads` scope-first row; `buildRetractThread` skips the anchor lookup for a record thread |
| `packages/marginalia/test-fixtures/pre-ship.rows.json` | re-frozen with `"scope": "anchored"` on every row (precedent `d9249271`) |
| `packages/collaboration/src/client-core.ts` | `Client.recordThread(door, time)` |
| `tools/zettel-cli/src/args.ts` | `TEXT_AFTER.post = 2` |
| `tools/zettel-cli/src/help.ts` | `VERBS.post`; front page "Arguments:" names `post` |
| `tools/zettel-cli/src/index.ts` | `cmdPost` + dispatch |
| `tools/zettel-cli/src/reading.ts` | `renderThread` head line for a record thread |
| `tools/zettel-cli/src/unanswered.ts` | `OwedThread.scope`; `on:` gated on scope |
| `tools/zettel-cli/src/mcp-tools.ts` | `zettel_post`; `SEAT_BEARING_TOOLS` |
| `tools/newsprint/web/threads.ts` | `ThreadView.scope`; `viewOf`; translation skips record rows |
| `tools/newsprint/web/comments-root.tsx` | `Row` for a record thread |
| `tools/newsprint/web/pane-view.tsx` | no quote, no locate for a record thread |
| `tools/newsprint/e2e/record-thread.e2e.ts` (new) | G21 |
| `tools/zettel-cli/CHANGELOG.md`, `package.json` | 0.70.0 |

Tests touched or created: `packages/island-comment/src/invert.test.ts`, `packages/marginalia/src/record-thread.test.ts` (new), `packages/marginalia/src/undo-unplaced.test.ts`, `packages/marginalia/src/reply-branches-parity.test.ts`, `packages/marginalia/src/pre-ship-reading.test.ts` (fixture only), `packages/collaboration/src/record-thread-client.test.ts` (new), `tools/zettel-cli/test/post.test.ts` (new), `tools/zettel-cli/test/unanswered.test.ts`, `tools/zettel-cli/test/owed-notice.test.ts`, `tools/zettel-cli/test/mcp-tools.test.ts`, `tools/zettel-cli/test/dispatch.test.ts`, `tools/zettel-cli/test/sweep-vs-retract-label.test.ts` (compile fix), `tools/zettel-cli/test/unplaced-threads.test.ts` (comment + regex), `tools/newsprint/web/threads.test.ts`, `tools/newsprint/web/comments-root.test.ts`, `tools/newsprint/web/pane.test.ts`, `tools/newsprint/web/shelf-state-agreement.test.ts`.

---

### Task 0: Worktree is real

**Files:** none (environment only).

- [ ] **Step 1: Mirror node_modules if the worktree has none**

```bash
WT=/Users/juliankrispel/projects/zettel/.worktrees/record-scoped-threads
P=/Users/juliankrispel/projects/zettel
[ -e $WT/node_modules ] || ln -s $P/node_modules $WT/node_modules
for nm in $(find $P/packages $P/tools -maxdepth 2 -name node_modules -type d); do
  mkdir -p $WT/${nm#$P/}; cp -RP $nm/. $WT/${nm#$P/}/
done
realpath $WT/packages/marginalia/node_modules/@zettel/model
```
Expected: the last line prints a path under `.worktrees/record-scoped-threads/packages/model`. If it prints the primary's path, stop and fix the links before any test is trusted.

- [ ] **Step 2: Baseline the suites you will extend**

```bash
cd $WT && npx vitest run packages/marginalia packages/island-comment tools/newsprint/web/threads.test.ts tools/newsprint/web/comments-root.test.ts tools/newsprint/web/pane.test.ts tools/newsprint/web/shelf-state-agreement.test.ts
cd $WT/tools/zettel-cli && node --import tsx --test test/unanswered.test.ts test/owed-notice.test.ts test/dispatch.test.ts test/help.test.ts test/unplaced-threads.test.ts
```
Expected: all green. Record the counts; a later "green" is only meaningful against these.

---

### Task 1: The claim — `CommentProps.scope`

**Files:**
- Modify: `packages/island-comment/src/index.ts` (the `CommentProps` interface, ~line 66)
- Test: `packages/island-comment/src/invert.test.ts` (append; it already drives the reducer through the public `apply`/`invert` seam with the island registered)

**Interfaces:**
- Produces: `export type ThreadScope = "record"`; `CommentProps.scope?: ThreadScope`. No change kind, no builder, no facet change.

- [ ] **Step 1: Write the failing test (spec G1), appended to `invert.test.ts`**

```ts
import { react, setProposal } from "./index.js"; // add to the existing import line

test("G1: scope survives every change kind and every inverse", () => {
  const SCOPED = pid("s", 0);
  const scopeOf = (d: Doc): unknown => {
    const isl = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island" && r.id.agent === "s");
    return (isl!.props as CommentProps).scope;
  };
  const base = doc(commentThreadIsland(SCOPED, doc(), { scope: "record" }));
  const changes = [
    setResolved(SCOPED, pid("a", 1), true),
    react(SCOPED, pid("a", 2), SCOPED, "👍", true),
    setProposal(SCOPED, pid("a", 3), "accepted"), // identity on a non-proposal; scope must still ride through
  ];
  for (const change of changes) {
    const t = tx({ origin: "test", agent: "a" }, change);
    const after = apply(base, t);
    expect(scopeOf(after), `after ${JSON.stringify(change)}`).toBe("record");
    const inv = invert(t, base, createAllocator("a", 100));
    expect(inv.barrier).toBe(false);
    const back = apply(after, (inv as { tx: Transaction }).tx);
    expect(scopeOf(back), `after inverting ${JSON.stringify(change)}`).toBe("record");
  }
});
```
(add `type Transaction` to the `@zettel/model` type import.)

- [ ] **Step 2: Run it — expect a compile failure on `scope`**

Run: `cd $WT && npx vitest run packages/island-comment`
Expected: FAIL — `scope` is not a known property of `CommentProps`.

- [ ] **Step 3: Add the claim**

In `packages/island-comment/src/index.ts`, above `CommentProps`:
```ts
// THE ONE SCOPE CLAIM (record-scoped-threads spec §3.1). A thread that says nothing is anchored
// -- the ground state, like `paragraph` for a reply block -- so "anchored" is never written and
// `ThreadScope` has exactly one member. Set at birth by `buildRecordThread` (marginalia); no
// CommentChange kind names it, so no verb can write or strip it after birth. `applyComment`
// spreads `...p` on every change, which is what carries it; G1 pins that.
export type ThreadScope = "record";
```
and inside `CommentProps`, first field:
```ts
  readonly scope?: ThreadScope;
```
- [ ] **Step 4: Run — expect PASS**

Run: `cd $WT && npx vitest run packages/island-comment`
Expected: PASS. Then prove the gate bites: temporarily change `return { ...island, props: { ...p, resolved: c.value, resolvedBy: c.id } };` to `props: { resolved: c.value, resolvedBy: c.id }` (dropping `...p`), rerun, expect FAIL on `setResolved`, restore.

- [ ] **Step 5: Commit**

```bash
cd $WT && git add packages/island-comment/src/index.ts packages/island-comment/src/*.test.ts
git commit -m "feat(island-comment): CommentProps.scope -- the one record-scope claim, immutable by construction (spec §3.1, G1)"
```

---

### Task 2: The builder and the reader — `buildRecordThread`, `Thread.scope`

**Files:**
- Modify: `packages/marginalia/src/comments.ts` — beside `buildComment` (~line 145); `Thread` interface (~line 1085); `readThreads`'s `rowFor` (~line 1195); `unplacedRows.sort` comment (~line 1255); `buildRetractThread` (~line 1000)
- Modify: `packages/marginalia/src/index.ts` — export `buildRecordThread`
- Create: `packages/marginalia/src/record-thread.test.ts`

**Interfaces:**
- Consumes: `commentThreadIsland(id, body, props)` from Task 1.
- Produces: `buildRecordThread(_doc: Doc, agent: AgentId, alloc: Allocator): { txn: Transaction; handle: string }`; `Thread.scope: "anchored" | "record"` (always present, immediately after `handle` in property order).

- [ ] **Step 1: Write the failing tests (G3, G4, G5, G6, G7)**

`packages/marginalia/src/record-thread.test.ts`:
```ts
import { test, expect, beforeAll } from "vitest";
import {
  doc, marker, text, createAllocator, apply, tx, anchorAt, serializePositionId, parsePositionId,
  retiredSet, isLiveClaim, type Doc, type MarkOp, type Op,
} from "@zettel/model";
import { commentThreadIsland, registerCommentIsland } from "@zettel/island-comment";
import {
  buildComment, buildRecordThread, buildReply, buildRetractThread, readThreads, COMMENT_MARK,
} from "./index.js";

beforeAll(() => registerCommentIsland());

// One paragraph "hello world": marker at 0, text at 1..11 -- the seed unplaced-writers.test.ts uses.
const seed = (agent = "julian") => {
  const alloc = createAllocator(agent, 0);
  const ids = alloc.alloc(12);
  return { base: doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world")), alloc };
};

const liveAnchorsFor = (d: Doc, handle: string): MarkOp[] => {
  const retired = retiredSet(d.markOps);
  return d.markOps.filter((op) => op.type === COMMENT_MARK && op.action === "add" && String(op.value) === handle && isLiveClaim(op, retired));
};

test("G3: buildRecordThread files exactly one op, and buildComment on the same doc files two", () => {
  const { base, alloc } = seed();
  const rec = buildRecordThread(base, "julian", alloc);
  expect(rec.txn.ops.map((o) => o.op)).toEqual(["island-file"]);
  const filed = rec.txn.ops[0] as Extract<Op, { op: "island-file" }>;
  expect(filed.island.islandType).toBe("comment-thread");
  expect(filed.island.props).toEqual({ scope: "record" });
  expect(serializePositionId(filed.island.id)).toBe(rec.handle);
  // POSITIVE CONTROL in the same gate (unplaced §13 pin 4): the anchored filing still mints both.
  const anchored = buildComment(base, "julian", alloc, 1, 6);
  expect(anchored.txn.ops.map((o) => o.op)).toEqual(["island-file", "mark"]);
});

test("G4: scope is strict equality -- absent, record, and a hostile third value", () => {
  const { base, alloc } = seed();
  const plain = commentThreadIsland(alloc.alloc(1)[0]!, doc(), {});
  const record = commentThreadIsland(alloc.alloc(1)[0]!, doc(), { scope: "record" });
  const banana = commentThreadIsland(alloc.alloc(1)[0]!, doc(), { scope: "banana" as never });
  const d = apply(base, tx({ origin: "comment", agent: "julian" },
    { op: "island-file", island: plain }, { op: "island-file", island: record }, { op: "island-file", island: banana }));
  const rows = readThreads(d);
  const by = (id: typeof plain.id) => rows.find((t) => t.handle === serializePositionId(id))!;
  expect(by(plain.id).scope).toBe("anchored");
  expect(by(banana.id).scope).toBe("anchored");
  expect(by(record.id).scope).toBe("record");
  expect(by(record.id).anchor).toBeNull();
  expect(by(record.id).anchorText).toBe("");
  // property order: scope sits right after handle (the frozen-rows fixture depends on this)
  expect(Object.keys(by(record.id)).slice(0, 2)).toEqual(["handle", "scope"]);
});

test("G5: a forged anchor mark on a record-scoped handle is inert -- reading and retract alike", () => {
  const { base, alloc } = seed();
  const rec = buildRecordThread(base, "julian", alloc);
  let d = apply(base, rec.txn);
  const forged: MarkOp = {
    id: alloc.alloc(1)[0]!, type: COMMENT_MARK, action: "add",
    start: anchorAt(d, 1, "before"), end: anchorAt(d, 6, "after"), value: rec.handle,
  };
  d = apply(d, tx({ origin: "hostile", agent: "julian" }, { op: "mark", markOp: forged }));
  expect(liveAnchorsFor(d, rec.handle).length, "the forged claim is live in the log").toBe(1);
  const row = readThreads(d).find((t) => t.handle === rec.handle)!;
  expect(row.scope).toBe("record");
  expect(row.anchor).toBeNull();
  expect(row.anchorText).toBe("");
  const retract = buildRetractThread(d, "julian", alloc, rec.handle);
  expect(retract.ops.length, "one op: retireIsland; the forged mark is not the thread's to retire").toBe(1);
  expect((retract.ops[0] as Extract<Op, { op: "mark" }>).markOp.type).toBe("island-retire");
});

test("G6: retract is the unplaced no-anchor arm; a lower-sorting seat's retract lands", () => {
  const { base, alloc } = seed();
  const rec = buildRecordThread(base, "julian", alloc);
  let d = apply(base, rec.txn);
  d = apply(d, buildReply(d, "julian", alloc, rec.handle, "first"));
  const low = createAllocator("agent/low", 0); // "agent/low" < "julian"
  const retract = buildRetractThread(d, "agent/low", low, rec.handle);
  expect(retract.ops.length).toBe(1);
  const op = (retract.ops[0] as Extract<Op, { op: "mark" }>).markOp;
  expect(op.type).toBe("island-retire");
  expect(op.start.ref).toBe("doc-start");
  const after = apply(d, retract);
  expect(readThreads(after).some((t) => t.handle === rec.handle)).toBe(false);
  const shown = readThreads(after, { showDeleted: true }).find((t) => t.handle === rec.handle)!;
  expect(shown.deleted).toBe(true);
  expect(shown.deletedBy).toBe("agent/low");
  expect(shown.removedWithText).toBe(false);
  expect(shown.scope).toBe("record");
});

test("G7: record rows sort last, by handle, after anchored-unplaced rows sorted by anchor", () => {
  const { base, alloc } = seed();
  let d = base;
  const late = buildComment(d, "julian", alloc, 7, 11); d = apply(d, late.txn);   // "world"
  const recB = buildRecordThread(d, "julian", alloc); d = apply(d, recB.txn);
  const early = buildComment(d, "julian", alloc, 1, 6); d = apply(d, early.txn);  // "hello"
  const recA = buildRecordThread(d, "agent/a", createAllocator("agent/a", 0)); d = apply(d, recA.txn);
  const order = readThreads(d).map((t) => t.handle);
  // anchored by anchor.from, then record rows by pidCompare(handle): "agent/a" sorts before "julian"
  expect(order).toEqual([early.handle, late.handle, recA.handle, recB.handle]);
});
```

- [ ] **Step 2: Run — expect FAIL (`buildRecordThread` not exported; `scope` not on `Thread`)**

Run: `cd $WT && npx vitest run packages/marginalia/src/record-thread.test.ts`

- [ ] **Step 3: Implement**

In `comments.ts`, directly after `buildComment`:
```ts
// A thread scoped to the RECORD (record-scoped-threads spec §3.2): the same island, filed the
// same way (`island-file` into `doc.unplaced`), with `scope: "record"` in its props and NO
// comment mark. A sibling of `buildComment`, never a flag on it -- a `from`/`to` that could be
// omitted is how a caller files a fake anchor by accident, and the wrong shape must be
// unconstructible rather than discouraged. `_doc` is unused on purpose: nothing about the
// document decides anything here, and the signature stays parallel to `buildResolve`'s.
export const buildRecordThread = (
  _doc: Doc, agent: AgentId, alloc: Allocator,
): { txn: Transaction; handle: string } => {
  const threadId = alloc.alloc(1)[0]!;
  const handle = serializePositionId(threadId);
  const thread = commentThreadIsland(threadId, emptyDoc(), { scope: "record" });
  return { txn: tx(meta("comment", agent), { op: "island-file", island: thread }), handle };
};
```

In the `Thread` interface, directly after `readonly handle: string;`:
```ts
  /**
   * WHAT THIS THREAD IS ABOUT: prose it points at, or the record itself (spec §4.1). Derived by
   * STRICT EQUALITY on the island's own `props.scope === "record"`; absence -- and any third
   * value this reader does not know -- is the anchored ground state, not a fallback. A future
   * scope is a new named claim with its own reader update (spec §4.1's inheritance warning).
   * ALWAYS present; for `"record"`, `anchor` is null and `anchorText` is "" unconditionally.
   */
  readonly scope: "anchored" | "record";
```

In `rowFor`, replace the first lines through the anchor resolution:
```ts
  const rowFor = (r: Extract<Run, { kind: "island" }>, dead: ThreadDeath): Thread => {
    const handle = serializePositionId(r.id);
    const props = r.props as CommentProps;
    // SCOPE FIRST (spec §3.3): a record-scoped row never asks `markByHandle` at all -- its anchor
    // is null because the question was never put, not because a lookup came back empty. A forged
    // `comment` mark valued with this handle is therefore inert here (G5).
    const scope: Thread["scope"] = props.scope === "record" ? "record" : "anchored";
    const mark = scope === "record" ? undefined : markByHandle.get(handle);
    let anchor: Thread["anchor"] = null;
    let anchorText = "";
    if (mark && !dead.deleted) {
      const from = resolveAnchor(doc, mark.start), to = resolveAnchor(doc, mark.end);
      anchor = { from, to };
      anchorText = full.slice(from, to);
    }
```
(delete the later `const props = r.props as CommentProps;` line that this replaces) and in the returned object add `scope,` immediately after `handle,`.

Update the comment above `unplacedRows.sort` — replace the parenthetical "(an orphan whose mark is gone entirely — not reachable via retraction … kept total rather than partial)" with: "(a RECORD-SCOPED thread, spec §4.2 -- every one of them has a null anchor by construction, so they follow every anchored row, in pidCompare(handle) order; this is the rule, not an incidental null arm)".

In `buildRetractThread`, replace `const add = anchorAddOp(doc, thread);` with:
```ts
  // Spec §3.3: a record-scoped thread never owned an anchor, so a live `comment` claim valued
  // with its handle is somebody else's forgery, not this thread's to retire. Skip the lookup.
  const add = (hit.island.props as CommentProps).scope === "record" ? undefined : anchorAddOp(doc, thread);
```

In `packages/marginalia/src/index.ts`, add `buildRecordThread` to the `comments.js` export list.

- [ ] **Step 4: Run — expect PASS on record-thread.test.ts, and expect pre-ship-reading.test.ts to go RED**

Run: `cd $WT && npx vitest run packages/marginalia`
Expected: record-thread.test.ts PASS; `pre-ship-reading.test.ts` FAILS because every row now carries `"scope": "anchored"` and the frozen rows do not. That red is the point of Step 5.

- [ ] **Step 5: Re-freeze the rows fixture, and prove the diff is only the new key**

```bash
cd $WT && node --import tsx -e '
import { readFileSync, writeFileSync } from "node:fs";
import { deserialize } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { readThreads } from "./packages/marginalia/src/comments.ts";
registerCommentIsland();
const p = "packages/marginalia/test-fixtures/pre-ship.rows.json";
const doc = deserialize(readFileSync("packages/marginalia/test-fixtures/pre-ship.doc.json", "utf8"));
writeFileSync(p, JSON.stringify(readThreads(doc), null, 2));
'
git diff --stat packages/marginalia/test-fixtures/
git diff packages/marginalia/test-fixtures/pre-ship.rows.json | grep '^[+-]' | grep -v '^[+-][+-]' | sort | uniq -c
```
Expected: `pre-ship.doc.json` is NOT in the diff (the doc is untouched); the rows diff consists ONLY of `+    "scope": "anchored",` lines, one per thread (2), and nothing removed. If any other line differs, stop: the reader changed something it must not have.

Run: `cd $WT && npx vitest run packages/marginalia` — expect all green.

- [ ] **Step 6: Commit (fixture in its own commit, then the code)**

```bash
cd $WT && git add packages/marginalia/test-fixtures/pre-ship.rows.json
git commit -m "fixtures: re-freeze pre-ship rows with scope: anchored on every row (record-scoped-threads G8; precedent d9249271)"
git add packages/marginalia/src/comments.ts packages/marginalia/src/index.ts packages/marginalia/src/record-thread.test.ts
git commit -m "feat(marginalia): buildRecordThread + Thread.scope -- scope-first reading, forged anchors inert, retract skips the lookup (spec §3-§4, G3-G7)"
```

---

### Task 3: Undo re-mint and both-forms parity (G2, G9)

**Files:**
- Modify: `packages/marginalia/src/undo-unplaced.test.ts` (append two tests)
- Modify: `packages/marginalia/src/reply-branches-parity.test.ts` (add a third fixture arm)

**Interfaces:**
- Consumes: `buildRecordThread` (Task 2), `reMintComment` via `invert` (existing).

- [ ] **Step 1: Append to `undo-unplaced.test.ts`**

```ts
import { buildRecordThread } from "./index.js"; // add to the existing import list

test("G2: retract → undo of a RECORD thread re-mints one island-file carrying scope, and ZERO comment adds", () => {
  const { base, alloc } = seed();
  const rec = buildRecordThread(base, "julian", alloc);
  let d = apply(base, rec.txn);
  d = apply(d, buildReply(d, "julian", alloc, rec.handle, "to the record"));
  const retract = buildRetractThread(d, "julian", alloc, rec.handle);
  const retracted = apply(d, retract);
  const undo = inverseOf(invert(retract, d, createAllocator("julian", 6000)));
  expect(undo.ops.filter((o) => o.op === "island-file").length).toBe(1);
  expect(undo.ops.filter((o) => o.op === "mark" && (o as { markOp: MarkOp }).markOp.type === COMMENT_MARK).length).toBe(0);
  const back = apply(retracted, undo);
  const rows = readThreads(back);
  expect(rows.length).toBe(1);
  expect(rows[0]!.scope).toBe("record");
  expect(rows[0]!.anchor).toBeNull();
  expect(rows[0]!.handle).not.toBe(rec.handle); // a second life, never a resurrection
  expect(rows[0]!.replies.map((r) => r.text)).toEqual(["to the record"]);
  expect(liveAnchors(back).length).toBe(0);
});
```

- [ ] **Step 2: Add the third arm to `reply-branches-parity.test.ts`**

Read the file's two fixture builders (`placedFixture`, `unplacedFixture`) and the conversation function they share. Add:
```ts
/** RECORD-SCOPED: the same conversation in a thread with no anchor at all (record-scoped-threads G9). */
const recordFixture = (): Doc => {
  const d = prose();
  const island = commentThreadIsland(THREAD, emptyDoc(), { scope: "record" });
  return apply(d, tx({ origin: "comment", agent: "t" }, { op: "island-file", island }));
};
```
(import `emptyDoc` from `@zettel/model` and `commentThreadIsland` is already imported). Then, wherever the file asserts `deep-equal` between the placed and unplaced readings, add the record arm to the same assertion: the branch rows (`foldBranches`), `branchMembers`, and each reply's `inReplyTo` must be deep-equal across all three, with the single known difference being `scope`/`anchor`/`anchorText` on the `Thread` row — compare `replies`, `replyBoundaries` and `foldBranches(...)` outputs, not whole `Thread` objects.

- [ ] **Step 3: Run — expect PASS**

Run: `cd $WT && npx vitest run packages/marginalia/src/undo-unplaced.test.ts packages/marginalia/src/reply-branches-parity.test.ts`
Expected: PASS. Mutation check for G2: in `reMintComment`, temporarily replace `if (anchor) {` with `if (true) {` and make `start`/`end` `{ ref: "doc-start", bias: "before" }` — G2 must FAIL on the zero-adds clause; restore.

- [ ] **Step 4: Commit**

```bash
cd $WT && git add packages/marginalia/src/undo-unplaced.test.ts packages/marginalia/src/reply-branches-parity.test.ts
git commit -m "test(marginalia): record-scoped threads -- undo re-mint carries scope and mints no anchor; branches read identically across three storage forms (G2, G9)"
```

---

### Task 4: `Client.recordThread`

**Files:**
- Modify: `packages/collaboration/src/client-core.ts` — beside `comment(` (~line 1290); add `buildRecordThread` to the marginalia import on line 14
- Create: `packages/collaboration/src/record-thread-client.test.ts`

**Interfaces:**
- Produces: `Client.recordThread(door: string, time?: number): { file: TxnFile; handle: string }`.

- [ ] **Step 1: Failing test**

```ts
import { test, expect, beforeAll } from "vitest";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { readThreads } from "@zettel/marginalia";
import { Client } from "./client-core.js";

beforeAll(() => registerCommentIsland());

test("Client.recordThread files one island-file under the client's seat and the reply lands on it", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "prose")));
  const c = new Client("cc/x", base);
  const { file, handle } = c.recordThread("post", 1_785_000_000_000);
  const env = JSON.parse(file.json) as { ops: { op: string }[]; meta: { origin: string; agent: string } };
  expect(env.ops.map((o) => o.op)).toEqual(["island-file"]);
  expect(env.meta).toMatchObject({ origin: "comment", agent: "cc/x" });
  c.replyMarkdown(handle, "hello @julian", "post", 1_785_000_000_001, ["julian"]);
  const row = readThreads(c.doc).find((t) => t.handle === handle)!;
  expect(row.scope).toBe("record");
  expect(row.replies[0]!.text).toBe("hello @julian");
});
```

- [ ] **Step 2: Run — expect FAIL (`recordThread` is not a function)**

Run: `cd $WT && npx vitest run packages/collaboration/src/record-thread-client.test.ts`

- [ ] **Step 3: Implement, directly after `comment(...)`**

```ts
  // A thread scoped to the record (record-scoped-threads spec §3.2): the same one-line shape as
  // `comment`, minus the range there is deliberately no way to pass.
  recordThread(door: string, time?: number): { file: TxnFile; handle: string } {
    const { file, extra } = this.commit((doc, alloc) => {
      const { txn, handle } = buildRecordThread(doc, this.agent, alloc);
      return { txn, extra: handle };
    }, door, time);
    return { file, handle: extra };
  }
```

- [ ] **Step 4: Run — expect PASS; then commit**

```bash
cd $WT && npx vitest run packages/collaboration/src/record-thread-client.test.ts
git add packages/collaboration/src/client-core.ts packages/collaboration/src/record-thread-client.test.ts
git commit -m "feat(collaboration): Client.recordThread (spec §3.2)"
```

---

### Task 5: `zettel post`

**Files:**
- Modify: `tools/zettel-cli/src/args.ts` (`TEXT_AFTER`, ~line 244)
- Modify: `tools/zettel-cli/src/help.ts` (`VERBS`, insert `post` after `comment` ~line 273; front page "Arguments:" paragraph ~line 687)
- Modify: `tools/zettel-cli/src/index.ts` (`cmdPost` beside `cmdComment` ~line 527; dispatch beside `comment` ~line 1983; add `emptyMarkdownRefusal` to the existing `@zettel/collaboration` import — it is not imported there today, and `packages/collaboration/src/index.ts` re-exports all of `client-core.ts`)
- Create: `tools/zettel-cli/test/post.test.ts`

**Interfaces:**
- Consumes: `Client.recordThread` (Task 4), `Thread.scope` (Task 2).
- Produces: verb `post`, receipt `posted to <dir> → thread <h>`.

- [ ] **Step 1: Failing test (G13, minus the head-line assertion which is Task 6's)**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// `zettel post` -- record-scoped-threads spec §5.1, G13. A thread to the record itself: no
// handle, no anchor; the text is the first turn; whole-write like `comment`.

const CLI_ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-post-"));
const ENV = { ...process.env, ZETTEL_AGENT: "julian", XDG_CONFIG_HOME: join(ROOT, "config"), ZETTEL_NO_BROWSER: "1" };
const run = (args: string[], seat = "julian"): { out: string; code: number } => {
  try {
    return { out: execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "--agent", seat, ...args],
      { cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), code: 0 };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; status?: number };
    return { out: `${err.stdout ?? ""}${err.stderr ?? ""}`, code: err.status ?? 1 };
  }
};
let n = 0;
const fresh = (): string => { const dir = join(ROOT, `r${n++}.zettel`); run(["init", dir]); run(["append", dir, "Some prose."]); return dir; };
const txnCount = (dir: string): number => readdirSync(join(dir, "txns")).length;

test("post files a thread and its first turn, two txns, and prints the receipt", () => {
  const dir = fresh();
  const before = txnCount(dir);
  const r = run(["post", dir, "@julian is anything missing?"]);
  assert.equal(r.code, 0, r.out);
  const m = /^posted to (\S+) → thread (\S+)/.exec(r.out);
  assert.ok(m, `receipt shape: ${r.out}`);
  assert.equal(m![1], dir);
  assert.equal(txnCount(dir), before + 2);
  const comments = run(["read", dir, "--comments"]).out;
  assert.match(comments, new RegExp(`thread=${m![2]}`));
  assert.match(comments, /is anything missing\?/);
});

test("every thread verb reaches a record thread: reply, answer, resolve, reopen, react, retract", () => {
  const dir = fresh();
  const thread = /thread (\S+)/.exec(run(["post", dir, "a question for the record @agent/x"]).out)![1]!;
  assert.equal(run(["reply", dir, thread, "an answer"], "agent/x").code, 0);
  const reply = [...run(["read", dir, "--comments"]).out.matchAll(/reply=(\S+)/g)].at(-1)![1]!;
  assert.equal(run(["answer", dir, reply, "noted"]).code, 0);
  assert.match(run(["resolve", dir, thread]).out, new RegExp(`resolved ${thread}`));
  assert.match(run(["read", dir, "--comments"]).out, new RegExp(`\\[resolved\\][^\\n]*thread=${thread}`));
  assert.equal(run(["reopen", dir, thread]).code, 0);
  assert.equal(run(["react", dir, thread, "👍"]).code, 0);
  assert.match(run(["retract", dir, thread]).out, new RegExp(`retracted thread ${thread}`));
  assert.doesNotMatch(run(["read", dir, "--comments"]).out, new RegExp(`thread=${thread}`));
});

test("comment with a record-thread handle is refused by the grain sentence, unchanged", () => {
  const dir = fresh();
  const thread = /thread (\S+)/.exec(run(["post", dir, "hello"]).out)![1]!;
  const r = run(["comment", dir, thread, "no"]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /names a THREAD, and comment takes a BLOCK/);
  assert.match(r.out, /'zettel reply' \/ 'zettel resolve' takes a THREAD/);
});

test("empty text is refused with the derived sentence, and nothing is written", () => {
  const dir = fresh();
  const before = txnCount(dir);
  const r = run(["post", dir, "   "]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /zettel post: empty markdown/);
  assert.equal(txnCount(dir), before);
  const none = run(["post", dir]);
  assert.notEqual(none.code, 0, "no text at all is a usage error");
  assert.equal(txnCount(dir), before);
});

test("the receipt names summoned seats like comment does", () => {
  const dir = fresh();
  run(["reply", dir, /thread (\S+)/.exec(run(["post", dir, "seed"]).out)![1]!, "hi"], "agent/y"); // agent/y now exists in the doc
  const r = run(["post", dir, "@agent/y please read"]);
  assert.match(r.out, /agent\/y/);
});
```
Check `summoned()`'s exact output shape in `index.ts:437` before finalising the last assertion's regex.

- [ ] **Step 2: Run — expect FAIL (`post` is not a verb: usage/front page)**

Run: `cd $WT/tools/zettel-cli && node --import tsx --test test/post.test.ts`

- [ ] **Step 3: Implement**

`args.ts` `TEXT_AFTER`, after `append: 2,`:
```ts
  post: 2,    // verb, dir -- no handle: the text is to the record itself
```

`help.ts` `VERBS`, after the `comment` entry:
```ts
  post: {
    usage: "zettel post [--server <origin>] [-m <message>] <dir> <text>",
    example: `zettel post thesis.zettel "@julian is anything missing from the argument?"`,
    prose:
      "Posts to the record itself: a thread scoped to the whole record, not to a\n" +
      "block, with your text as its first reply. Prints the new thread's handle.\n" +
      "'append' adds prose to the document; 'post' starts a conversation about it,\n" +
      "addressed with @ -- mention a seat to summon it. Read, reply, resolve and\n" +
      "retract it like any thread. Options come before the text — anywhere up to\n" +
      "<dir>. Everything after it is your text, verbatim.",
  },
```
Front page, the "Arguments:" paragraph: change `after <dir> for 'append',` to `after <dir> for 'append' and 'post',`.

`index.ts`, after `cmdComment`:
```ts
// `zettel post` -- record-scoped-threads spec §5.1. The same MINT BOTH, THEN WRITE BOTH shape as
// cmdComment (a refused reply must not leave a permanent empty thread in an append-only record),
// with one difference cmdComment does not have: the text is REQUIRED, because a record thread
// with no first turn says nothing to anyone. Emptiness is refused before anything is minted.
const cmdPost = async (
  dir: string,
  textArg: string,
  butler: string | null,
  message: string | null,
): Promise<void> => {
  if (textArg.trim() === "") throw new Error(emptyMarkdownRefusal("post"));
  const c = clientFor(dir, requireAgent(dir));
  const { file: rawFile, handle: thread } = c.recordThread("post", Date.now());
  const rawReply = c.replyMarkdown(thread, textArg, "post", Date.now(), await mintableSeats(c.doc, butler));
  const file = withTxnMessage(rawFile, message);
  const reply = withTxnMessage(rawReply, message);
  writeTxn(dir, file);
  writeTxn(dir, reply);
  console.log(`posted to ${dir} → thread ${thread}${summoned(reply)}${actingSuffix()}`);
};
```
Dispatch, after the `comment` line:
```ts
  else if (verb === "post") { warnIfUnbootstrapped(verb, dir); if (rest[0] === undefined) usage(); else await cmdPost(dir, text(0), serverBaseFor(SERVER_FLAG, dir), message); }
```
Confirm `rest` is the positional list after `<dir>` for this verb (read how `comment`'s `rest[0]`/`text(1)` are derived, ~line 1655 and the dispatch prologue) — if `rest` includes `dir`, use `rest[1]` / `text(1)` instead.

- [ ] **Step 4: Run post.test.ts, help.test.ts and help-examples.test.ts — expect PASS**

```bash
cd $WT/tools/zettel-cli && node --import tsx --test test/post.test.ts test/help.test.ts test/help-examples.test.ts test/help-not-content.test.ts test/args.test.ts
```
Expected: PASS, including "the front page names every verb" and the executed `post` example.

- [ ] **Step 5: Commit**

```bash
cd $WT && git add tools/zettel-cli/src/args.ts tools/zettel-cli/src/help.ts tools/zettel-cli/src/index.ts tools/zettel-cli/test/post.test.ts
git commit -m "feat(cli): zettel post -- a thread to the record itself, whole-write, text required (spec §5.1, G13)"
```

---

### Task 6: The CLI readers — head line, `on:` line, owed rows (G10, G11, G12, G16)

**Files:**
- Modify: `tools/zettel-cli/src/reading.ts` (`renderThread`, ~line 453)
- Modify: `tools/zettel-cli/src/unanswered.ts` (`OwedThread`, `unansweredFor`, `renderUnanswered`)
- Modify: `tools/zettel-cli/test/sweep-vs-retract-label.test.ts` (compile fix: add `scope: "anchored"` to its `Thread` literal(s))
- Modify: `tools/zettel-cli/test/unplaced-threads.test.ts` (~line 211: the comment claiming `Thread` carries no placement field, and the `HEAD_LINE` regex)
- Modify: `tools/zettel-cli/test/post.test.ts`, `test/unanswered.test.ts`, `test/owed-notice.test.ts` (append tests)

**Interfaces:**
- Produces: `OwedThread.scope: "anchored" | "record"`.

- [ ] **Step 1: Failing tests**

Append to `post.test.ts`:
```ts
test("G11: the head line of a record thread is `● (this record)  thread=…`, anchored heads unchanged", () => {
  const dir = fresh();
  const block = /^(\S+)\s+Some prose\./m.exec(run(["read", dir, "--handles"]).out)![1]!;
  const anchored = /thread (\S+)/.exec(run(["comment", dir, block, "on prose"]).out)![1]!;
  const record = /thread (\S+)/.exec(run(["post", dir, "to the record"]).out)![1]!;
  const out = run(["read", dir, "--comments"]).out;
  assert.match(out, new RegExp(`^● \\(this record\\)  thread=${record}$`, "m"));
  assert.match(out, new RegExp(`^● “Some prose\\.”  thread=${anchored}$`, "m"));
  run(["resolve", dir, record]);
  assert.match(run(["read", dir, "--comments"]).out, new RegExp(`^● \\[resolved\\] \\(this record\\)  thread=${record}$`, "m"));
  assert.doesNotMatch(out, /\(deleted\)/);
});
```

Append to `unanswered.test.ts` (use its `run`/`handleOf`/`threadOn` helpers; read the file's existing fixture-building tests and follow their `init`/`append` shape):
```ts
test("G10/G12: a record thread mentioning the seat is owed and prints no on: line; one mentioning nobody is not owed", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-unanswered-record-"));
  const dir = join(root, "r.zettel");
  run(root, ["init", dir], "julian");
  run(root, ["append", dir, "Some prose."], "julian");
  const block = handleOf(root, dir, "Some prose");
  const anchored = threadOn(root, dir, block, "please look @agent/x", "julian");
  const mentioned = /thread (\S+)/.exec(run(root, ["post", dir, "record-level: @agent/x what do you think"], "julian").out)![1]!;
  run(root, ["post", dir, "record-level, addressed to nobody"], "julian");
  const out = run(root, ["read", dir, "--unanswered"], "agent/x").out;
  assert.match(out, /^2 unanswered for agent\/x/);
  const rows = out.split("\n\n").slice(1);
  const anchoredRow = rows.find((r) => r.includes(`thread=${anchored}`))!;
  const recordRow = rows.find((r) => r.includes(`thread=${mentioned}`))!;
  assert.match(anchoredRow, /\n  on: "Some prose\."/);
  assert.doesNotMatch(recordRow, /\n  on: /);
  assert.equal(recordRow.trim().split("\n").length, 3, `three lines, no on: line:\n${recordRow}`);
  rmSync(root, { recursive: true, force: true });
});
```

Append to `owed-notice.test.ts` (G16). The file's fixtures go through the MCP doors, and `zettel_post` does not exist until Task 7, so this one files the record thread through the kernel `Client` directly — the same "fixture setup, not a door" move `mcp-tools.test.ts` makes when it grows a birth block. Add `import { Client } from "@zettel/collaboration";` and `import { writeTxn } from "../src/doc-io.ts";` to the existing imports:
```ts
// ── (g) a RECORD-scoped mention is owed and renders the same sentence, no anchor consulted ──

test("owedNotice: a record-scoped mention renders the same sentence shape (record-scoped-threads G16)", async () => {
  const held = tmp("owed-record-");
  const { dir } = await freshRecord(held, "rec-owed");
  const { baseJson, txns } = readDir(dir);
  const author = new Client("julian", baseJson, txns);
  const { file, handle } = author.recordThread("post");
  const reply = author.replyMarkdown(handle, `for the whole record @${MYSEAT}`, "post", undefined, [MYSEAT]);
  writeTxn(dir, file);
  writeTxn(dir, reply);

  const doc = docOf(dir);
  const owed = unansweredFor(doc, MYSEAT);
  assert.equal(owed.length, 1);
  assert.equal(owed[0]!.scope, "record");
  const replyHandle = readThreads(doc).find((t) => t.handle === handle)!.replies[0]!.handle;
  const expected = `⚠ 1 unanswered in rec-owed — julian, "for the whole record @${MYSEAT}" (reply=${replyHandle})`;
  assert.equal(owedNotice(doc, MYSEAT, "rec-owed"), expected);
});
```

- [ ] **Step 2: Run — expect FAIL**

```bash
cd $WT/tools/zettel-cli && node --import tsx --test test/post.test.ts test/unanswered.test.ts test/owed-notice.test.ts
```
Expected: G11 fails (`“(deleted)”` printed); G12 fails only if the `on:` line is printed — with `anchorText === ""` it is already absent, so G12's assertions may pass before the change; that is why G12's row-count clause and G10's not-owed clause exist. Confirm at least G11 is red.

- [ ] **Step 3: Implement**

`reading.ts` `renderThread`:
```ts
  const about = thread.scope === "record" ? "(this record)" : `“${thread.anchorText || "(deleted)"}”`;
  const head = `● ${state}${about}  thread=${thread.handle}${reactionChip(thread.reactions)}`;
```
with a comment above: `// A record-scoped thread (spec §4.4) quotes nothing: "(this record)" in the reader's parenthetical register, never "(deleted)" -- nothing was deleted.`

`unanswered.ts`: add to `OwedThread` after `thread`:
```ts
  /** What the thread is about -- prose, or the record itself. `anchorText` is "" for `record`. */
  readonly scope: "anchored" | "record";
```
push `scope: thread.scope,` after `thread: thread.handle,`; and in `renderUnanswered`:
```ts
    if (row.scope === "anchored" && row.anchorText.length > 0) lines.push(`  on: ${JSON.stringify(oneLine(row.anchorText, 60))}`);
```

`sweep-vs-retract-label.test.ts`: add `scope: "anchored",` to each `Thread` literal so it compiles.

`unplaced-threads.test.ts` ~line 211: replace the comment with: "`Thread` now carries `scope` (record-scoped-threads), and `renderThread` spells it; PLACEMENT is still erased on purpose -- both threads here are anchored, so the head-line shape must be identical for both." Keep `HEAD_LINE` as is (both fixtures are anchored).

- [ ] **Step 4: Run — expect PASS, then the CLI type check**

```bash
cd $WT/tools/zettel-cli && node --import tsx --test test/post.test.ts test/unanswered.test.ts test/owed-notice.test.ts test/unplaced-threads.test.ts test/sweep-vs-retract-label.test.ts test/read-proposals.test.ts test/reply-branches-render.test.ts
cd $WT && npx tsc --noEmit -p tools/zettel-cli/tsconfig.json
```

- [ ] **Step 5: Commit**

```bash
cd $WT && git add tools/zettel-cli/src/reading.ts tools/zettel-cli/src/unanswered.ts tools/zettel-cli/test/post.test.ts tools/zettel-cli/test/unanswered.test.ts tools/zettel-cli/test/owed-notice.test.ts tools/zettel-cli/test/sweep-vs-retract-label.test.ts tools/zettel-cli/test/unplaced-threads.test.ts
git commit -m "feat(cli): record threads read as (this record), no on: line; owed rows carry scope (spec §4.4, G10-G12, G16)"
```

---

### Task 7: `zettel_post` (G14)

**Files:**
- Modify: `tools/zettel-cli/src/mcp-tools.ts` — new tool after `zettel_comment` (~line 460); `SEAT_BEARING_TOOLS` (~line 261); import `emptyMarkdownRefusal` from `@zettel/collaboration`
- Modify: `tools/zettel-cli/test/mcp-tools.test.ts` (append)

- [ ] **Step 1: Failing tests**

Append to `mcp-tools.test.ts` (uses the file's `tmp`, `ctxOver`, `toolNamed`, `signedRecord` helpers):
```ts
test("zettel_post: files a record thread with its first turn; every thread tool reaches it; handle is refused", async () => {
  const held = tmp("tools-post-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "nb", seat: "julian" }, ctx);
  const dir = join(held, "nb.zettel");

  const posted = JSON.parse(await toolNamed(tools, "zettel_post").call(
    { record: "nb", text: "to the record: @cc/x please read", seat: "julian" }, ctx)) as { thread: string };
  const rows = readThreads(loadDoc(readDir(dir).baseJson, readDir(dir).txns));
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.scope, "record");
  assert.equal(rows[0]!.anchor, null);
  assert.equal(rows[0]!.handle, posted.thread);
  assert.match(await toolNamed(tools, "zettel_read").call({ record: "nb", view: "comments" }, ctx), /● \(this record\)  thread=/);

  await toolNamed(tools, "zettel_reply").call({ record: "nb", handle: posted.thread, markdown: "read it", seat: "cc/x" }, ctx);
  await toolNamed(tools, "zettel_resolve").call({ record: "nb", handle: posted.thread, seat: "julian" }, ctx);
  await toolNamed(tools, "zettel_reopen").call({ record: "nb", handle: posted.thread, seat: "julian" }, ctx);
  await toolNamed(tools, "zettel_retract").call({ record: "nb", handle: posted.thread, seat: "julian" }, ctx);
  assert.equal(readThreads(loadDoc(readDir(dir).baseJson, readDir(dir).txns)).length, 0);

  await assert.rejects(
    toolNamed(tools, "zettel_post").call({ record: "nb", handle: "anything", text: "x", seat: "julian" }, ctx),
    /^Error: zettel_post: takes no handle — it posts to the record itself\. To comment on a block, use zettel_comment\.$/,
  );
  const before = readDir(dir).txns.length;
  await assert.rejects(
    toolNamed(tools, "zettel_post").call({ record: "nb", text: "  ", seat: "julian" }, ctx),
    /zettel post: empty markdown/,
  );
  assert.equal(readDir(dir).txns.length, before, "nothing written on the empty refusal");
});

test("zettel_post on a SIGNED record: a granted seat lands tv:1, an ungranted seat is refused by name", async () => {
  const held = tmp("tools-post-signed-");
  const keysRoot = tmp("tools-post-signed-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust", "julian");
  await toolNamed(tools, "zettel_grant").call({ record: "trust", seat: "julian", grantee: "cc/x" }, ctx);
  await toolNamed(tools, "zettel_post").call({ record: "trust", text: "hello @julian", seat: "cc/x" }, ctx);
  const after = readDir(dir);
  for (const t of after.txns) assert.match(t.json, /"tv":1/);
  assert.equal(classifyRecord(after.txns).quarantined.length, 0);
  await assert.rejects(
    toolNamed(tools, "zettel_post").call({ record: "trust", text: "hello", seat: "cc/stranger" }, ctx),
    /zettel_grant/,
  );
});
```
The SEAT_BEARING exhaustiveness test (line ~2608) goes red on its own once the tool exists without classification — that is the third assertion, already written.

- [ ] **Step 2: Run — expect FAIL (`no tool named zettel_post`)**

Run: `cd $WT/tools/zettel-cli && node --import tsx --test test/mcp-tools.test.ts`

- [ ] **Step 3: Implement**

After the `zettel_comment` tool object:
```ts
  {
    name: "zettel_post",
    description: "Post to the record itself — open a thread scoped to the whole record, not to a block, with its first reply. Mention a seat with @ to address it. To add prose to the document, use zettel_append; to comment on a block, use zettel_comment.",
    inputSchema: {
      type: "object",
      properties: { record: { type: "string" }, text: { type: "string" }, seat: { type: "string" } },
      required: ["record", "text", "seat"],
    },
    call: async (args, ctx) => {
      // THE MIS-GRAB THAT CANNOT SUCCEED QUIETLY (spec §8): a caller who reached for this tool
      // with a block in mind is told the door that takes one, before anything is minted.
      if (args["handle"] !== undefined) {
        throw new Error("zettel_post: takes no handle — it posts to the record itself. To comment on a block, use zettel_comment.");
      }
      const { dir } = found(ctx, args["record"]);
      const text = asString(args, "text");
      const seat = asString(args, "seat");
      if (text.trim() === "") throw new Error(emptyMarkdownRefusal("post"));
      return withLock(dir, () => {
        const { client: c, txns, unverified } = clientFor(dir, seat);
        // MINT BOTH, THEN WRITE BOTH -- cmdPost's whole-write shape, same reason as zettel_comment.
        const { file, handle: thread } = c.recordThread("post/mcp", Date.now());
        const reply = c.replyMarkdown(thread, text, "post/mcp", Date.now(), seatsInDoc(c.doc));
        writeAtDoor(dir, file, seat, txns, identity, sync);
        writeAtDoor(dir, reply, seat, txns, identity, sync);
        return receipt({ thread }, unverified);
      });
    },
  },
```
Add `"zettel_post"` to `SEAT_BEARING_TOOLS` after `"zettel_comment"`.

- [ ] **Step 4: Run — expect PASS; commit**

```bash
cd $WT/tools/zettel-cli && node --import tsx --test test/mcp-tools.test.ts test/mcp.test.ts
cd $WT && git add tools/zettel-cli/src/mcp-tools.ts tools/zettel-cli/test/mcp-tools.test.ts
git commit -m "feat(mcp): zettel_post -- a thread to the record, seat-bearing, refuses a handle by name (spec §5.2, §8, G14)"
```

---

### Task 8: Dispatch sees a record thread (G17)

**Files:**
- Modify: `tools/zettel-cli/test/dispatch.test.ts` (append)

- [ ] **Step 1: Write the test — a REAL reply transaction, not the hand-shaped envelope**

```ts
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "@zettel/collaboration";

registerCommentIsland();

test("G17: decideDispatch over a real reply in a RECORD thread posts one wake, same as in an anchored thread", () => {
  const base = serialize(doc(marker(pid("nik", 0), "paragraph"), text(pid("nik", 1), "prose")));
  const c = new Client("nik/x", base);
  const record = c.recordThread("post").handle;
  const anchored = c.comment(1, 6, "comment").handle;
  const inRecord = c.replyMarkdown(record, "@cc/foo look", "post", undefined, ["cc/foo"]);
  const inAnchored = c.replyMarkdown(anchored, "@cc/foo look", "reply", undefined, ["cc/foo"]);
  const wakeFor = (file: { json: string }) => decideDispatch(JSON.parse(file.json), ctx());
  const a = wakeFor(inRecord), b = wakeFor(inAnchored);
  assert.equal(a.length, 1);
  assert.equal(b.length, 1);
  assert.equal(a[0]!.wake.seat, "cc/foo");
  assert.deepEqual(Object.keys(a[0]!.wake).sort(), Object.keys(b[0]!.wake).sort());
});
```
If `decideDispatch` reads `seq` from the envelope and a `Client`-minted file lacks one, spread `{ ...JSON.parse(file.json), seq: 5 }` for both — identically.

- [ ] **Step 2: Run — expect PASS on the first run (this gate pins a property that already holds; that is its purpose). Then prove it bites: temporarily make `mentionedSeats` return `[]` when the txn's ops carry no `comment` mark — the record arm must fail. Restore.**

Run: `cd $WT/tools/zettel-cli && node --import tsx --test test/dispatch.test.ts`

- [ ] **Step 3: Commit**

```bash
cd $WT && git add tools/zettel-cli/test/dispatch.test.ts
git commit -m "test(cli): dispatch sees a mention in a record-scoped thread exactly as in an anchored one (G17)"
```

---

### Task 9: Newsprint reads honestly (G15, G18, G19, G20)

**Files:**
- Modify: `tools/newsprint/web/threads.ts` (`ThreadView` ~line 12; `viewOf` ~line 130; `translateClassification` ~line 345)
- Modify: `tools/newsprint/web/comments-root.tsx` (`Row` ~line 70-110)
- Modify: `tools/newsprint/web/pane-view.tsx` (`PaneThreadActions` locate button ~line 156; `PaneQuote` ~line 219)
- Modify: `tools/newsprint/web/threads.test.ts`, `comments-root.test.ts` (the `view()` helper ~line 24), `pane.test.ts`, `shelf-state-agreement.test.ts`

- [ ] **Step 1: Failing tests**

`threads.test.ts` (append; `seeded()` and `classify` exist):
```ts
import { buildRecordThread } from "@zettel/marginalia"; // add to import

test("G18: a record thread is open and never orphaned; a real orphan beside it still is", () => {
  const { c, both } = seeded();
  const record = c.recordThread("post", 1_785_000_000_010).handle;
  const r = classify(c.doc);
  const rec = [...r.open, ...r.group].find((v) => v.thread.handle === record)!;
  expect(rec.scope).toBe("record");
  expect(rec.orphaned).toBe(false);
  expect(rec.open).toBe(true);
  expect(r.open.map((v) => v.thread.handle)).toContain(record);
  expect(r.group.find((v) => v.thread.handle === both)!.orphaned).toBe(true);
  expect(r.counts.orphaned).toBe(1);
  expect(decorationsFor(c.doc).some((d) => d.className.includes(record.replace(/\W/g, "")))).toBe(false);
});

test("G18b: a pure prose edit after a record thread exists still translates (no forced full read)", () => {
  const { c } = seeded();
  c.recordThread("post", 1_785_000_000_010);
  classify(c.doc);
  const seen: string[] = [];
  const restore = debugSetFallbackSinkForTest((f) => seen.push(f.reason));
  c.insertText(8, "X", "test", 1_785_000_000_011); // one-character insert inside "Zettel is…", a pure edit
  classify(c.doc);
  restore();
  expect(seen).toEqual([]);
});
```
(import `debugSetFallbackSinkForTest` from `./threads.ts` — it is exported there; `Client.insertText(offset, s, door, time)` is at `client-core.ts:841`.)

`comments-root.test.ts`: extend the `view()` helper so `thread` carries `scope: over.scope ?? "anchored"` and the returned view carries `scope: over.scope ?? "anchored"`; allow `replies` entries to carry `text`. Then:
```ts
test("G19: a record thread's row leads with its first turn, says 'to this record', and never says a passage was removed", () => {
  const host = paint({ open: [view("t-rec", {
    scope: "record", anchorText: "",
    replies: [{ author: "advisor/claude", handle: "r0", text: "Is the introduction too long?\nSecond paragraph." }],
  })] });
  const row = host.querySelector<HTMLElement>(".comments-row")!;
  expect(row.classList.contains("is-orphaned")).toBe(false);
  expect(row.querySelector(".is-orphaned")).toBeNull();
  expect(row.textContent).not.toContain(ORPHAN_SENTENCE);
  expect(row.textContent).not.toContain("a removed passage");
  expect(row.getAttribute("aria-label")).toMatch(/^Thread to this record, 1 turn, last from advisor\/claude/);
  expect(row.children[0]!.className).toContain("comments-row-anchor");
  expect(row.children[0]!.textContent).toBe("Is the introduction too long?");
  const empty = paint({ open: [view("t-empty", { scope: "record", anchorText: "", replies: [] })] });
  expect(empty.querySelector(".comments-row")!.getAttribute("aria-label")).toBe("Thread to this record, no turns yet");
  expect(empty.querySelector(".comments-row-anchor")).toBeNull();
  // the anchored row in the same render is unchanged
  const anchored = paint({ open: [view("t-a", { anchorText: "the words" })] });
  expect(anchored.querySelector(".comments-row-anchor")!.textContent).toBe("the words");
});
```

`pane.test.ts` (append; uses the file's `actions`/`paneEl`/`renderPane` helpers):
```ts
test("G20: a record thread's pane has no quote, no locate control, no orphan note; an anchored one keeps all three states", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const record = c.recordThread("post", 1_785_000_000_000).handle;
  c.replyMarkdown(record, "About the whole thing.", "post", 1_785_000_000_001);
  const view = classify(c.doc).open.find((v) => v.thread.handle === record)!;
  const el = paneEl();
  renderPane({ view, paneEl: el, agent: "julian", onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(el.querySelector(".pane-quote")).toBeNull();
  expect(el.querySelector(".pane-note")).toBeNull();
  expect(el.textContent).toContain("About the whole thing.");
  const acts = actions(view, { onGoToAnchor: () => {} });
  expect(acts.querySelector(".pane-locate")).toBeNull();
  expect(acts.querySelector(".pane-action")).not.toBeNull(); // resolve is still there
  const anchored = c.comment(1, 7, "test", 1_785_000_000_002).handle;
  const aView = classify(c.doc).open.find((v) => v.thread.handle === anchored)!;
  expect(actions(aView, { onGoToAnchor: () => {} }).querySelector(".pane-locate")).not.toBeNull();
});
```

`shelf-state-agreement.test.ts` — extend `fixtureWithAllFourShapes` (rename to `fixtureWithAllShapes`, update callers) with shapes (e) and (f), and add the band test:
```ts
  // (e) a RECORD-scoped thread; the other seat speaks last and MENTIONS the viewer -> owed, yourTurn.
  const opE = buildRecordThread(doc, "seed", seedAlloc); doc = apply(doc, opE.txn);
  doc = apply(doc, buildReplyRich(doc, OTHER, otherAlloc, opE.handle, [para("@julian for the whole record")]));
  // (f) a RECORD-scoped thread; the other seat speaks last and mentions NOBODY -> yourTurn, NOT owed.
  const opF = buildRecordThread(doc, "seed", seedAlloc); doc = apply(doc, opF.txn);
  doc = apply(doc, buildReplyRich(doc, OTHER, otherAlloc, opF.handle, [para("a note to the record")]));
  // ...return handles e, f too
```
and in the describe block:
```ts
  it("G15: a record-scoped mention is owed by construction, a record-scoped note to nobody is not, and the BAND agrees", () => {
    const { doc, viewer, handles } = fixtureWithAllShapes();
    const owed = new Set(unansweredFor(doc, viewer).map((t) => t.thread));
    expect(owed.has(handles.e), "(e) mentions the viewer in a record thread -- owed").toBe(true);
    expect(owed.has(handles.f), "(f) mentions nobody -- scope does not widen involvement").toBe(false);
    expect(summariseThread(threadByHandle(doc, handles.e), viewer).yourTurn).toBe(true);
    expect(summariseThread(threadByHandle(doc, handles.f), viewer).yourTurn).toBe(true);
    expect(unansweredFor(doc, viewer).find((t) => t.thread === handles.e)!.scope).toBe("record");

    // A SECOND record whose ONLY thread is (e): the band lights with no anchored thread anywhere.
    const seed2 = createAllocator("seed2");
    let only: Doc = { store: arrayStore([marker(seed2.alloc(1)[0]!, "paragraph"), text(seed2.alloc(4)[0]!, "body")]), markOps: [], unplaced: new Map() };
    const rec = buildRecordThread(only, "seed2", seed2); only = apply(only, rec.txn);
    only = apply(only, buildReplyRich(only, OTHER, createAllocator(OTHER, 500), rec.handle, [para("@julian please")]));
    const conversation = conversationOf(only, viewer);
    expect(conversation).toEqual({ owedCount: 1, counterpart: OTHER, counterparts: 1, openCount: 1 });
    expect(shelfStateFor({ conversation, seatsHere: [], now: Date.now() }))
      .toEqual({ rule: "owed", count: 1, counterpart: OTHER, others: 0 });
  });
```
(import `buildRecordThread` from `@zettel/marginalia` and `shelfStateFor` from `../../zettel-cli/src/shelf-state-kernel.ts`).

- [ ] **Step 2: Run — expect FAIL (compile: `scope` missing on `ThreadView`; G19/G20 behaviour)**

```bash
cd $WT && npx vitest run tools/newsprint/web/threads.test.ts tools/newsprint/web/comments-root.test.ts tools/newsprint/web/pane.test.ts tools/newsprint/web/shelf-state-agreement.test.ts
```
G15's first half may already pass (that is the "by construction" claim); its red-first proof is Step 4.

- [ ] **Step 3: Implement**

`threads.ts`:
```ts
export interface ThreadView {
  readonly thread: Thread;
  /** Mirrors `Thread.scope` so a row or pane can branch without reaching into the thread. */
  readonly scope: Thread["scope"];
  readonly open: boolean;
  readonly orphaned: boolean;
  readonly resolved: boolean;
}

const viewOf = (t: Thread): ThreadView => {
  // A RECORD-SCOPED thread has no anchor by construction and is never an orphan (spec §4.3):
  // orphan-ness is a fact about prose that died, and there was never any prose.
  const orphaned = t.scope === "anchored" && (t.anchor === null || t.anchor.to === t.anchor.from);
  return { thread: t, scope: t.scope, orphaned, resolved: t.resolved, open: !t.resolved && !orphaned };
};
```
In `translateClassification`, change the skip line to:
```ts
    // A record-scoped row owns no anchor mark; a forged one valued with its handle must not be
    // resolved into a cached view (spec §3.3).
    if (!mark || view.thread.deleted || view.thread.scope === "record") { views.push(view); continue; }
```

`comments-root.tsx` `Row`: replace the `passage`/`label`/`anchor` derivations with:
```tsx
  const record = view.scope === "record";
  const firstTurn = view.thread.replies.find((r) => !r.deleted);
  // WHAT LEADS THE ROW. An anchored thread is called by its passage. A record-scoped thread has
  // no passage and nothing was removed, so it leads with its opening turn's first line -- the
  // thing an "on" line would have quoted about THIS conversation -- and with nothing at all
  // before its first turn exists (spec §4.4). Never ORPHAN_SENTENCE: no prose died.
  const lead = record
    ? (firstTurn === undefined ? null : (firstTurn.text.split("\n")[0] ?? "").trim() || null)
    : (view.orphaned || view.thread.anchorText.trim() === "" ? ORPHAN_SENTENCE : view.thread.anchorText);
  const passage = view.thread.anchorText.trim() === "" ? "a removed passage" : view.thread.anchorText;
  const where = record ? "Thread to this record" : `Thread on ${passage}`;
  const label = summary.lastSpeaker === null
    ? `${where}, no turns yet`
    : `${where}, ${size}, last from ${summary.lastSpeaker}`;
```
and render the leading span as:
```tsx
      {lead !== null && (
        <span className={`comments-row-anchor${!record && view.orphaned ? " is-orphaned" : ""}${record ? " comments-row-first" : ""}`}>{lead}</span>
      )}
```
Keep the `<button className=...is-orphaned...>` class expression as is (`view.orphaned` is false for a record thread by Task 9's `viewOf`).

`pane-view.tsx`: in `PaneThreadActions`, wrap the locate `IconButton` in `{view.scope === "anchored" && ( … )}`; in `PaneQuote`, first line: `if (view.scope === "record") return null;`.

- [ ] **Step 4: Run — expect PASS; then red-first for G15**

```bash
cd $WT && npx vitest run tools/newsprint/web
cd $WT && npx tsc --noEmit -p tools/newsprint/tsconfig.json
```
Red-first: in `tools/zettel-cli/src/unanswered.ts`, temporarily add `if (thread.anchor === null) continue;` at the top of the loop in `unansweredFor`; rerun `shelf-state-agreement.test.ts` — G15 must FAIL on (e) and on the band assertion. Restore. Then temporarily make `mentions()` return `true` unconditionally; G15 must FAIL on (f) and the pre-existing shape (c) assertion. Restore.

- [ ] **Step 5: Commit**

```bash
cd $WT && git add tools/newsprint/web/threads.ts tools/newsprint/web/comments-root.tsx tools/newsprint/web/pane-view.tsx tools/newsprint/web/threads.test.ts tools/newsprint/web/comments-root.test.ts tools/newsprint/web/pane.test.ts tools/newsprint/web/shelf-state-agreement.test.ts
git commit -m "feat(newsprint): record-scoped threads read honestly -- never orphaned, no passage, no locate; the shelf band agrees (spec §4.3-§4.4, G15, G18-G20)"
```

---

### Task 10: The browser gate (G21)

**Files:**
- Create: `tools/newsprint/e2e/record-thread.e2e.ts`

- [ ] **Step 1: Write the e2e (seeding through the CLI verb — `post` is a CLI door, so no seed script)**

```ts
import { expect, test } from "@playwright/test";
import { openThreadFromComments, startSession as start, waitUntilReady, zettel, type Session } from "./harness.ts";

// record-scoped-threads spec G21: a record-scoped thread mentioning the viewer arrives over SSE,
// the comments list shows it under open with no removed-passage wording, the pane opens on click
// without a quote or a locate control, a reply lands, resolve moves it to resolved.
const startSession = (): Promise<Session> => start({ prefix: "newsprint-record-thread-e2e-", seat: "agent" });

test("a record-scoped thread reads honestly in the list and the pane, and replies and resolves", async ({ page }) => {
  const s = await startSession();
  try {
    const appended = zettel(["--agent", "cc/asker", "append", s.rec, "some prose to have a body"], s.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);

    await page.goto(s.url);
    await waitUntilReady(page);

    // ARRIVAL over SSE: posted AFTER the page is open, by another seat, mentioning the page's seat.
    const posted = zettel(["--agent", "cc/bot", "post", s.rec, `@${s.seat} is the whole thing coherent?`], s.home);
    expect(posted.status, posted.stderr || posted.stdout).toBe(0);
    const thread = /thread (\S+)/.exec(posted.stdout)![1]!;

    await openThreadFromComments(page, thread);
    const row = page.locator(`.comments-row[data-thread="${thread}"]`);
    await expect(row).toHaveAttribute("aria-label", /^Thread to this record, 1 turn, last from cc\/bot/);
    await expect(row).not.toContainText("the text this thread pointed at was deleted");
    await expect(row.locator(".comments-row-anchor")).toHaveText(/is the whole thing coherent\?$/);

    const pane = page.locator("#pane");
    await expect(pane.locator(".pane-quote")).toHaveCount(0);
    await expect(pane.locator(".pane-locate")).toHaveCount(0);
    await expect(pane.locator(".pane-note")).toHaveCount(0);
    await expect(pane).toContainText("is the whole thing coherent?");

    // Reply from the page: the same composer gesture conversation.e2e.ts uses (real keystrokes).
    const composerInput = page.locator(".composer-input");
    await composerInput.click();
    await page.keyboard.type("yes, read end to end", { delay: 15 });
    await page.locator(".composer-send").click();
    await expect(pane).toContainText("yes, read end to end");

    await pane.locator(".pane-action").click(); // Resolve
    await expect(page.locator(`.comments-row[data-thread="${thread}"]`)).toHaveCount(0); // gone from the open tab

    // The CLI reads the same thing.
    const read = zettel(["read", s.rec, "--comments"], s.home).stdout;
    expect(read).toMatch(new RegExp(`^● \\[resolved\\] \\(this record\\)  thread=${thread}$`, "m"));
    expect(read).toContain("yes, read end to end");
  } finally {
    await s.stop();
  }
});
```
`Session` exposes `rec`, `home`, `seat`, `url` and `stop()` (`harness.ts:137-180`).

- [ ] **Step 2: Run**

```bash
cd $WT && ZETTEL_NO_BROWSER=1 npx playwright test tools/newsprint/e2e/record-thread.e2e.ts
```
Expected: PASS. (Pre-start the esbuild demo server if the webServer step is blocked by the primary's pnpm dep state — see memory `primary-pnpm-depstate-blocks-e2e-webserver`.)

- [ ] **Step 3: Commit**

```bash
cd $WT && git add tools/newsprint/e2e/record-thread.e2e.ts
git commit -m "test(newsprint): e2e -- a record-scoped thread arrives, reads honestly, replies and resolves (G21)"
```

---

### Task 11: Version and changelog

**Files:**
- Modify: `tools/zettel-cli/package.json` (`"version": "0.70.0"`)
- Modify: `tools/zettel-cli/CHANGELOG.md` (new entry above `## 0.69.1`)

- [ ] **Step 1: Write the entry**

```markdown
## 0.70.0

- **Record-scoped threads.** `zettel post <dir> <text>` opens a thread scoped to the whole record —
  not to a block — with the text as its first reply; `zettel_post {record, text, seat}` is the MCP
  door. `append` adds prose to the document; `post` starts a conversation about it, addressed with @.
  Same island, filed with no anchor mark and `scope: "record"` in its props; nothing about existing
  records changes.
- **`read --comments` heads a record thread `● (this record)  thread=…`** instead of quoting a
  passage; `read --unanswered` prints no `on:` line for one. `Thread` rows from `readThreads` carry
  `scope: "anchored" | "record"` (always present).
- Reply, answer, resolve, reopen, react, retract and edit reach a record thread exactly as any other.
  `zettel_post` refuses a `handle` by name and points at `zettel_comment`; empty text refuses as
  `zettel post: empty markdown` with nothing written.
```

- [ ] **Step 2: Run the version gate and the whole CLI suite**

```bash
cd $WT/tools/zettel-cli && node --import tsx --test test/version.test.ts
cd $WT/tools/zettel-cli && node --import tsx --test test/*.test.ts
```

- [ ] **Step 3: Commit**

```bash
cd $WT && git add tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git commit -m "chore(cli): 0.70.0 -- record-scoped threads: zettel post, zettel_post, (this record) head, Thread.scope"
```

---

### Task 12: Whole-branch verification, review, and the merge question

- [ ] **Step 1: Full suites, from the worktree, with the realpath check repeated first**

```bash
realpath $WT/packages/marginalia/node_modules/@zettel/model
cd $WT && npx vitest run
cd $WT/tools/zettel-cli && node --import tsx --test test/*.test.ts
cd $WT && npx tsc --noEmit -p tools/zettel-cli/tsconfig.json && npx tsc --noEmit -p tools/newsprint/tsconfig.json
cd $WT && npx vitest run scripts/whole-record-fence.test.ts
```
Expected: green everywhere, and the fence's counts unchanged for `packages/marginalia/src/comments.ts`.

- [ ] **Step 2: Whole-branch read** — `git diff main...cc/record-scoped-threads` as one diff (memory: per-commit review inspects intentions, whole-branch inspects compositions). Check especially: every `ThreadView`/`Thread` literal compiles; no surface still prints `“(deleted)”` or `ORPHAN_SENTENCE` for a record thread (`grep -rn "ORPHAN_SENTENCE\|(deleted)" tools/newsprint/web tools/zettel-cli/src | grep -v test`, and reason about each site).

- [ ] **Step 3: Update memory** — `record-scoped-threads-slice-state.md`: state, commit shas, what was left.

- [ ] **Step 4: Ask the merge question, in so many words** — "The branch is green and reviewed. Merge `cc/record-scoped-threads` into local `main`?" Do not merge without the answer. Do not push, ever, unless Julian asks in his own words. After a yes: `git -C /Users/juliankrispel/projects/zettel merge --no-ff cc/record-scoped-threads`, confirm the primary is on `main`, and do not install to the live host unless asked.
