# Suggested Edits Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent proposes a text change to a block through the MCP door; the proposal lives in the record as marked text plus a comment thread; a human accepts or rejects it with one tap in Newsprint, and every reader tells the truth about it.

**Architecture:** The proposal's words are inserted into the sequence by the agent (ordinary splices, marked `suggest-insert`); the words to remove stay put (marked `suggest-delete`); a `comment-thread` island carries a `proposal` prop naming, by position id, the atoms to remove and the atoms inserted. Accept and reject are one transaction each: a splice naming those ids (whichever are still live), retirement of both mark types by name, and an LWW status change. Builders live in `@zettel/marginalia`, are wrapped by `Client`, and are shared by the MCP tools and the browser writer, exactly like `buildQuestionRuling`.

**Tech Stack:** TypeScript strict, pnpm workspace, vitest (packages, newsprint), `node --test` (zettel-cli), Playwright (newsprint e2e), Preact (newsprint pane).

**Spec:** `docs/superpowers/specs/2026-09-02-suggested-edits-design.md` — read it first; every task below cites its section.

## Global Constraints

- **Worktree:** all work in `.worktrees/suggested-edits` on branch `cc/suggested-edits`. Before trusting a test, `realpath node_modules/@zettel/model` must resolve inside the worktree (AGENTS.md § Worktrees). Never run any `pnpm` verb inside the worktree; run tests with the raw commands given per task.
- **The whole-record fence** (`scripts/whole-record-fence.test.ts`): no new `doc.markOps`, `store.runs()`, `allRuns`, `allMarkOps` call sites anywhere under `packages/marginalia/src`, `packages/view-dom/src`, `packages/editor/src`, `tools/newsprint/web`. New marginalia code reads claims through the exported `liveMarkClaims` and `anchorAddOp` wrappers (Task 3) and ids through `isDeleted`; `readThreads` folds the new claims into its **existing** `for (const op of doc.markOps)` loop.
- **Mark names, verbatim:** `suggest-insert`, `suggest-delete`. Both registered non-expanding in `packages/model/src/marks.ts` `markConfig` (`{ startBias: "before", endBias: "after" }`). Their `value` is the thread handle string.
- **Doors, verbatim:** `suggest/mcp`, `accept/mcp`, `reject/mcp`, `editor/accept`, `editor/reject`. Origins: `suggest`, `accept`, `reject`.
- **Refusal type:** `ProposalRefusedError` in `packages/marginalia/src/proposals.ts`, thrown before any op is minted.
- **Reader strings, verbatim:** CriticMarkup `{++text++}` / `{--text--}`; `--comments` line `  proposes: … · open`, `  proposes: accepted by <seat>`, `  proposes: rejected by <seat>`, suffix ` · text since removed` when `survives` is false. Card: "accepted by <seat>", "rejected by <seat>", "accepted by <seat>, but the accepted text was since removed", "rejected by <seat>, but the kept text was since removed".
- **DOM, verbatim:** `<ins class="zsuggest">` for `suggest-insert`, `<del class="zsuggest">` for `suggest-delete`. Buttons: `button.pane-proposal-accept[data-proposal-accept]`, `button.pane-proposal-reject[data-proposal-reject]`. Header: `p.pane-proposal` (open), `p.pane-proposal-decided` (decided).
- **Version:** `tools/zettel-cli` ships **0.69.0** (minor) with one CHANGELOG entry (Task 11). Nothing is pushed; merge to local `main` is the last step and is Julian-gated by the merge question.
- **Never write under another seat's id; never edit txn JSON by hand; never `git add -A`.**

---

## File map

| File | Responsibility |
|---|---|
| `packages/model/src/marks.ts` | register the two mark types non-expanding |
| `packages/island-comment/src/index.ts` | `IdRange`, `ProposalProps`, `CommentProps.proposal`, `setProposal` change + reducer/invert/ids, `commentThreadIsland(id, body, props?)` |
| `packages/marginalia/src/proposals.ts` (new) | `SUGGEST_INSERT_MARK`, `SUGGEST_DELETE_MARK`, `ProposalRefusedError`, `buildSuggestion`, `buildAccept`, `buildReject`, `proposalReading` |
| `packages/marginalia/src/comments.ts` | export `liveMarkClaims`, `anchorAddOp`; `Thread.proposal`; fold suggest claims in `readThreads`; `buildRetractThread` refuses an open proposal |
| `packages/marginalia/src/index.ts` | re-export proposals |
| `packages/collaboration/src/client-core.ts` | `Client.suggest`, `acceptProposal`, `rejectProposal` |
| `tools/zettel-cli/src/mcp-tools.ts` | `zettel_suggest`, `zettel_accept`, `zettel_reject`; `SEAT_BEARING_TOOLS`; revise refusal pointer |
| `tools/zettel-cli/src/reading.ts` | CriticMarkup in `rendered`, `proposals` in JSON, `proposes:` in `renderThread` |
| `packages/markdown/src/from-doc.ts` | drop `suggest-insert` text on export |
| `packages/view-dom/src/render.ts` | `<ins>`/`<del>` wrappers |
| `tools/newsprint/web/threads.ts` | cache declines translation while a proposal is open |
| `tools/newsprint/web/pane-view.tsx` | proposal header, Accept/Reject in the header slot |
| `tools/newsprint/web/writes.ts` | `Writer.accept`, `Writer.reject` |
| `tools/newsprint/web/main.ts` | wire the two handlers |
| `tools/newsprint/web/newsprint.css` | `.zsuggest`, `.pane-proposal*` |
| `tools/newsprint/e2e/seed-suggestion.ts`, `suggested-edit.e2e.ts` (new) | the browser gate |
| `tools/zettel-cli/package.json`, `CHANGELOG.md` | 0.69.0 |

---

### Task 1: Register the two mark types non-expanding

**Files:**
- Modify: `packages/model/src/marks.ts` (the `markConfig` table, ~line 121)
- Test: `packages/model/src/marks.test.ts`

**Interfaces:**
- Produces: `configFor("suggest-insert")` and `configFor("suggest-delete")` both return `{ startBias: "before", endBias: "after" }`.

- [ ] **Step 1: Write the failing test** (append to `packages/model/src/marks.test.ts`)

```ts
import { configFor } from "./marks.js";

test("suggest-insert and suggest-delete are registered non-expanding (spec §3.1)", () => {
  // A proposal names a span; a human typing at its edge must not grow it. Same reason
  // `in-reply-to` is pinned: the expanding default would let a mark over an empty span swallow
  // whatever is typed next.
  expect(configFor("suggest-insert")).toEqual({ startBias: "before", endBias: "after" });
  expect(configFor("suggest-delete")).toEqual({ startBias: "before", endBias: "after" });
  expect(configFor("some-unknown-mark")).toEqual({ startBias: "after", endBias: "before" }); // control
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run packages/model/src/marks.test.ts -t "non-expanding"`
Expected: FAIL — `expected { startBias: 'after', endBias: 'before' } to deeply equal { startBias: 'before', … }`.

- [ ] **Step 3: Register the types** — in `markConfig`, after the `"in-reply-to"` entry:

```ts
  // A PROPOSAL'S SPAN (docs/superpowers/specs/2026-09-02-suggested-edits-design.md §3.1): the
  // marks say WHERE a suggestion paints; the decision acts on named ids. Non-expanding so a
  // human typing at either edge does not grow the painted span.
  "suggest-insert": { startBias: "before", endBias: "after" },
  "suggest-delete": { startBias: "before", endBias: "after" },
```

- [ ] **Step 4: Run the test and the file's suite**

Run: `npx vitest run packages/model/src/marks.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/model/src/marks.ts packages/model/src/marks.test.ts
git commit -m "feat(model): register suggest-insert/suggest-delete marks non-expanding"
```

---

### Task 2: The `proposal` prop on the comment island

**Files:**
- Modify: `packages/island-comment/src/index.ts`
- Test: `packages/island-comment/src/index.test.ts`, `packages/island-comment/src/invert.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface IdRange { readonly id: PositionId; readonly length: number }
  export type ProposalStatus = "open" | "accepted" | "rejected";
  export interface ProposalProps {
    readonly status: ProposalStatus;
    readonly decidedBy?: PositionId;
    readonly removes: readonly IdRange[];
    readonly inserts: readonly IdRange[];
  }
  // CommentProps gains: readonly proposal?: ProposalProps;
  // CommentChange gains: { kind: "setProposal"; id: PositionId; status: ProposalStatus }
  export const setProposal = (islandId: PositionId, id: PositionId, status: ProposalStatus, path?: Path): IslandChange;
  export const commentThreadIsland = (id: PositionId, body: Doc, props?: CommentProps): IslandRun;
  export const expandIdRanges = (ranges: readonly IdRange[]): PositionId[];
  ```

- [ ] **Step 1: Write the failing tests** (append to `index.test.ts`)

```ts
import { setProposal, expandIdRanges, type ProposalProps } from "./index.js";

describe("comment-thread island — proposal prop (spec §3.8)", () => {
  const apply = (i: IslandRun, c: unknown) => getIslandModel("comment-thread")!.applyChange(i, c);
  const open: ProposalProps = {
    status: "open",
    removes: [{ id: pid("julian", 5), length: 3 }],
    inserts: [{ id: pid("cc/x", 10), length: 4 }],
  };

  test("commentThreadIsland carries props given at filing time", () => {
    const i = commentThreadIsland(pid("c", 0), doc(), { proposal: open });
    expect(props(i).proposal).toEqual(open);
    expect(commentThreadIsland(pid("c", 1), doc()).props).toEqual({}); // the old two-arg form is byte-identical
  });

  test("setProposal writes status + decidedBy and keeps the ranges", () => {
    const i = apply(commentThreadIsland(pid("c", 0), doc(), { proposal: open }), { kind: "setProposal", id: pid("julian", 9), status: "accepted" });
    expect(props(i).proposal).toEqual({ ...open, status: "accepted", decidedBy: pid("julian", 9) });
  });

  test("two concurrent decisions CONVERGE in either order (highest op id wins), like setResolved", () => {
    const base = commentThreadIsland(pid("c", 0), doc(), { proposal: open });
    const a = { kind: "setProposal", id: pid("julian", 9), status: "accepted" };
    const r = { kind: "setProposal", id: pid("nik", 3), status: "rejected" };
    const ar = apply(apply(base, a), r);
    const ra = apply(apply(base, r), a);
    expect(ar.props).toEqual(ra.props);
    expect((ar.props as CommentProps).proposal!.status).toBe("rejected"); // "nik" > "julian" by pidCompare
  });

  test("setProposal on a thread with no proposal is identity (faithful, no throw)", () => {
    const i = apply(commentThreadIsland(pid("c", 0), doc()), { kind: "setProposal", id: pid("a", 1), status: "accepted" });
    expect(i.props).toEqual({});
  });

  test("setProposal builder names the island op", () => {
    expect(setProposal(pid("c", 0), pid("a", 1), "rejected")).toEqual(
      { op: "island", islandId: pid("c", 0), change: { kind: "setProposal", id: pid("a", 1), status: "rejected" } });
  });

  test("expandIdRanges walks consecutive counters", () => {
    expect(expandIdRanges([{ id: pid("a", 4), length: 2 }, { id: pid("b", 0), length: 1 }]))
      .toEqual([pid("a", 4), pid("a", 5), pid("b", 0)]);
  });

  test("idsInProps reports decidedBy and the first id of every range", () => {
    const i = commentThreadIsland(pid("c", 0), doc(), { proposal: { ...open, decidedBy: pid("julian", 9) } });
    const ids = getIslandModel("comment-thread")!.idsInProps!(i.props).map((p) => `${p.agent}.${p.counter}`);
    expect(ids).toEqual(expect.arrayContaining(["julian.9", "julian.5", "cc/x.10"]));
  });
});
```

And in `invert.test.ts`, next to the existing `setResolved` inversion test, add:

```ts
import { setProposal } from "./index.js";

const proposalStatusOf = (d: Doc): string | undefined => (findThread(d).props as CommentProps).proposal?.status;

test("setProposal -> invert -> apply restores the prior status (open), with a fresh op id", () => {
  const open = { status: "open" as const, removes: [{ id: pid("julian", 5), length: 3 }], inserts: [{ id: pid("bot", 10), length: 4 }] };
  const before = doc(commentThreadIsland(THREAD, doc(), { proposal: open }));
  expect(proposalStatusOf(before)).toBe("open");

  const t = tx({ origin: "test", agent: "a" }, setProposal(THREAD, pid("a", 1), "accepted"));
  const after = apply(before, t);
  expect(proposalStatusOf(after)).toBe("accepted");

  const inv = invert(t, before);
  if (inv.barrier) throw new Error("unexpected barrier");
  const change = inv.tx.ops.find((op) => op.op === "island");
  expect(change && change.op === "island" ? change.change : null).toMatchObject({ kind: "setProposal", status: "open" });
  expect(change && change.op === "island" ? (change.change as { id: unknown }).id : null).not.toEqual(pid("a", 1)); // fresh, never the original
  const restored = apply(after, inv.tx);
  expect(proposalStatusOf(restored)).toBe("open");
  expect((findThread(restored).props as CommentProps).proposal!.removes).toEqual(open.removes); // the ranges never move
});
```

- [ ] **Step 2: Run, watch them fail**

Run: `npx vitest run packages/island-comment`
Expected: FAIL — `setProposal is not exported`, `props(i).proposal` undefined.

- [ ] **Step 3: Implement** in `packages/island-comment/src/index.ts`:

```ts
export interface IdRange { readonly id: PositionId; readonly length: number }
export type ProposalStatus = "open" | "accepted" | "rejected";
// THE DECISION'S SUBJECT, BY NAME (spec §2.3, §3.8): the atoms a proposal wants removed and the
// atoms it inserted, as run-shaped ranges. The marks paint; these decide.
export interface ProposalProps {
  readonly status: ProposalStatus;
  readonly decidedBy?: PositionId;
  readonly removes: readonly IdRange[];
  readonly inserts: readonly IdRange[];
}
export const expandIdRanges = (ranges: readonly IdRange[]): PositionId[] => {
  const out: PositionId[] = [];
  for (const r of ranges) for (let i = 0; i < r.length; i++) out.push({ agent: r.id.agent, counter: r.id.counter + i });
  return out;
};

export interface CommentProps {
  readonly resolved?: boolean;
  readonly resolvedBy?: PositionId;
  readonly reactions?: Readonly<Record<string, ReactionEntry>>;
  readonly proposal?: ProposalProps;
}

export type CommentChange =
  | { readonly kind: "setResolved"; readonly id: PositionId; readonly value: boolean }
  | { readonly kind: "react"; readonly id: PositionId; readonly target: PositionId; readonly emoji: string; readonly value: boolean }
  | { readonly kind: "setProposal"; readonly id: PositionId; readonly status: ProposalStatus };

export const commentThreadIsland = (id: PositionId, body: Doc, props: CommentProps = {}): IslandRun => ({
  kind: "island", id, islandType: "comment-thread", props, slots: { [BODY]: body },
});
```

In `applyComment`, before the `react` arm:

```ts
  if (c.kind === "setProposal") {
    if (p.proposal === undefined) return island; // not a proposal: identity, faithful
    if (p.proposal.decidedBy !== undefined && pidCompare(c.id, p.proposal.decidedBy) <= 0) return island; // stale writer loses
    return { ...island, props: { ...p, proposal: { ...p.proposal, status: c.status, decidedBy: c.id } } };
  }
```

In `invertCommentChange`, before the final `setResolved` fallback:

```ts
  if (c.kind === "setProposal") {
    return { kind: "setProposal", id: freshId, status: p.proposal?.status ?? "open" };
  }
```

In `idsInCommentChange`'s `switch`, add a `case "setProposal": break; // carries no extra ids`. In `idsInCommentProps`:

```ts
  if (props.proposal !== undefined) {
    if (props.proposal.decidedBy !== undefined) ids.push(props.proposal.decidedBy);
    for (const r of [...props.proposal.removes, ...props.proposal.inserts]) ids.push(r.id);
  }
```

Add the builder next to `setResolved`:

```ts
export const setProposal = (islandId: PositionId, id: PositionId, status: ProposalStatus, path?: Path): IslandChange =>
  change(islandId, { kind: "setProposal", id, status }, path); // touches proposal.status, proposal.decidedBy
```

- [ ] **Step 4: Run the package suite and typecheck**

Run: `npx vitest run packages/island-comment && npx tsc -b packages/island-comment`
Expected: PASS, no type errors. (`reMintComment` copies props with `...island`, so the prop travels on re-mint with no change.)

- [ ] **Step 5: Commit**

```bash
git add packages/island-comment/src/index.ts packages/island-comment/src/index.test.ts packages/island-comment/src/invert.test.ts
git commit -m "feat(island-comment): proposal prop, setProposal LWW change, id ranges"
```

---

### Task 3: The builders — `buildSuggestion`, `buildAccept`, `buildReject`

**Files:**
- Create: `packages/marginalia/src/proposals.ts`
- Modify: `packages/marginalia/src/comments.ts` (export `liveMarkClaims`, `anchorAddOp`; refuse retract on an open proposal), `packages/marginalia/src/index.ts`
- Test: `packages/marginalia/src/proposals.test.ts` (new)

**Interfaces:**
- Consumes: Task 1's mark config; Task 2's `ProposalProps`, `setProposal`, `expandIdRanges`, `commentThreadIsland(id, body, props)`.
- Produces:
  ```ts
  export const SUGGEST_INSERT_MARK = "suggest-insert";
  export const SUGGEST_DELETE_MARK = "suggest-delete";
  export class ProposalRefusedError extends Error {}
  export interface SuggestionHunk { readonly deleted: string; readonly inserted: string }
  export const buildSuggestion = (doc: Doc, agent: AgentId, alloc: Allocator, from: number, to: number, newText: string, note?: string):
    { txn: Transaction; handle: string; hunks: SuggestionHunk[] };
  export const buildAccept = (doc: Doc, agent: AgentId, alloc: Allocator, handle: string): Transaction;
  export const buildReject = (doc: Doc, agent: AgentId, alloc: Allocator, handle: string): Transaction;
  ```
  Comments.ts also exports `liveMarkClaims(body, types, selects)` and `anchorAddOp(doc, handle)` (both already exist, private).

- [ ] **Step 1: Write the failing tests** — `packages/marginalia/src/proposals.test.ts`:

```ts
import { expect, test } from "vitest";
import {
  apply, arrayStore, createAllocator, marker, text, tx, spliceAt, materialize, isDeleted, authorOf, deleterOf,
  positionIdAt, attributesAt, type Doc, type PositionId, type Allocator,
} from "@zettel/model";
import { registerCommentIsland, type CommentProps } from "@zettel/island-comment";
import { readThreads, buildRetractThread, buildComment, buildResolve } from "./comments.js";
import {
  buildSuggestion, buildAccept, buildReject, ProposalRefusedError, SUGGEST_INSERT_MARK, SUGGEST_DELETE_MARK,
} from "./proposals.js";

registerCommentIsland();

// One paragraph: marker at 0, "the quick brown fox" at 1..20. Same allocator returned, same
// reason question-ruling.test.ts's seed returns its own: a second createAllocator for one
// agent would restart at counter 0 and collide.
const seed = (agent = "julian"): { doc: Doc; alloc: Allocator; from: number; to: number } => {
  const alloc = createAllocator(agent);
  const m = alloc.alloc(1)[0]!;
  const t = alloc.alloc(19)[0]!;
  const doc: Doc = { store: arrayStore([marker(m, "paragraph"), text(t, "the quick brown fox")]), markOps: [], unplaced: new Map() };
  return { doc, alloc, from: 1, to: 20 };
};
const suggest = (doc: Doc, from: number, to: number, newText: string, note?: string) => {
  const agent = createAllocator("cc/bot");
  const r = buildSuggestion(doc, "cc/bot", agent, from, to, newText, note);
  return { ...r, after: apply(doc, r.txn), agent };
};
const decide = (doc: Doc, seat: string, handle: string, verb: "accept" | "reject") => {
  const alloc = createAllocator(seat);
  const txn = (verb === "accept" ? buildAccept : buildReject)(doc, seat, alloc, handle);
  return { txn, after: apply(doc, txn) };
};
const claimsFor = (doc: Doc, handle: string) =>
  doc.markOps.filter((op) => (op.type === SUGGEST_INSERT_MARK || op.type === SUGGEST_DELETE_MARK) && String(op.value) === handle);

test("suggest files marked inserts, marked removes, a thread with the proposal prop, and NO delete (spec §3.1)", () => {
  const { doc, from, to } = seed();
  const { txn, handle, hunks, after } = suggest(doc, from, to, "the slow brown dog", "tighter");
  expect(txn.ops.some((op) => op.op === "splice" && op.deleteIds.length > 0)).toBe(false);
  expect(hunks).toEqual([{ deleted: "quick", inserted: "slow" }, { deleted: "fox", inserted: "dog" }]);
  // Old then new, in the sequence (the reading order §3.1 fixes). `materialize` renders the
  // marker as one space, hence the slice(1) every assertion in this file uses.
  expect(materialize(after).slice(1)).toBe("the quickslow brown foxdog");
  const thread = readThreads(after).find((t) => t.handle === handle)!;
  expect(thread.proposal).toMatchObject({ status: "open", survives: true });
  expect(thread.proposal!.deletes.map((s) => s.text)).toEqual(["quick", "fox"]);
  expect(thread.proposal!.inserts.map((s) => s.text)).toEqual(["slow", "dog"]);
  expect(thread.replies.map((r) => r.text)).toEqual(["tighter"]);
  // The unchanged middle keeps its author; the inserted words are the agent's.
  const full = materialize(after);
  expect(authorOf(positionIdAt(after, full.indexOf("brown")))).toBe("julian");
  expect(authorOf(positionIdAt(after, full.indexOf("slow")))).toBe("cc/bot");
  // Paint: attributesAt sees both marks valued with the handle.
  expect(attributesAt(after, full.indexOf("quick"))[SUGGEST_DELETE_MARK]).toBe(handle);
  expect(attributesAt(after, full.indexOf("slow"))[SUGGEST_INSERT_MARK]).toBe(handle);
});

test("suggest with no note files a thread with zero replies", () => {
  const { doc, from, to } = seed();
  const { handle, after } = suggest(doc, from, to, "the quick brown cat");
  expect(readThreads(after).find((t) => t.handle === handle)!.replies).toEqual([]);
});

test("suggest refuses an unchanged text before minting", () => {
  const { doc, from, to } = seed();
  expect(() => buildSuggestion(doc, "cc/bot", createAllocator("cc/bot"), from, to, "the quick brown fox"))
    .toThrow(ProposalRefusedError);
});

test("accept: the block reads as proposed, authorship is exact, no live claim names the handle (spec §3.2)", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown dog");
  const { after } = decide(proposed, "julian", handle, "accept");
  const full = materialize(after);
  expect(full.slice(1)).toBe("the slow brown dog");
  expect(authorOf(positionIdAt(after, full.indexOf("slow")))).toBe("cc/bot");
  const quickId = positionIdAt(proposed, materialize(proposed).indexOf("quick"));
  expect(isDeleted(after, quickId)).toBe(true);
  expect(deleterOf(after, quickId)).toBe("julian");
  expect(claimsFor(after, handle).filter((op) => op.action === "add").length).toBeGreaterThan(0); // history keeps the adds
  const thread = readThreads(after).find((t) => t.handle === handle)!;
  expect(thread.proposal).toMatchObject({ status: "accepted", decidedBy: "julian", survives: true, inserts: [], deletes: [] });
});

test("reject: the block reads as before, the agent's words are tombstoned under the decider", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown dog");
  const { after } = decide(proposed, "julian", handle, "reject");
  expect(materialize(after).slice(1)).toBe("the quick brown fox");
  const slowId = positionIdAt(proposed, materialize(proposed).indexOf("slow"));
  expect(deleterOf(after, slowId)).toBe("julian");
  const thread = readThreads(after).find((t) => t.handle === handle)!;
  expect(thread.proposal).toMatchObject({ status: "rejected", decidedBy: "julian", survives: true });
});

test("a second decision refuses by name and writes nothing (spec §3.4)", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown dog");
  const { after } = decide(proposed, "julian", handle, "accept");
  expect(() => buildAccept(after, "julian", createAllocator("julian"), handle)).toThrow(/already accepted by julian/);
  expect(() => buildReject(after, "julian", createAllocator("julian"), handle)).toThrow(/already accepted by julian/);
});

test("accept on a plain comment thread refuses: not a proposal", () => {
  const { doc, alloc } = seed();
  const comment = buildComment(doc, "julian", alloc, 1, 4);
  const after = apply(doc, comment.txn);
  expect(() => buildAccept(after, "julian", alloc, comment.handle)).toThrow(/is a comment, not a proposal/);
  expect(() => buildReject(after, "julian", alloc, comment.handle)).toThrow(/is a comment, not a proposal/);
});

test("accept on a RESOLVED proposal lands without reopening it (spec §3.7: two state machines)", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown dog");
  const julian = createAllocator("julian");
  const resolved = apply(proposed, buildResolve(proposed, "julian", julian, handle));
  const open = readThreads(resolved).find((t) => t.handle === handle)!;
  expect(open.resolved).toBe(true);
  expect(open.proposal!.status).toBe("open"); // resolve did not decide
  expect(open.proposal!.inserts.length).toBeGreaterThan(0); // still painting
  const decided = apply(resolved, buildAccept(resolved, "julian", julian, handle));
  const t = readThreads(decided).find((x) => x.handle === handle)!;
  expect(t.resolved).toBe(true); // deciding did not reopen
  expect(t.proposal!.status).toBe("accepted");
});

test("a human word typed inside the INSERT span survives both decisions; the agent's own reject still lands (spec §3.5)", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown dog");
  const julian = createAllocator("julian");
  const at = materialize(proposed).indexOf("slow") + 2; // inside "slow"
  const typed = apply(proposed, tx({ origin: "type", agent: "julian" }, spliceAt(proposed, at, 0, [text(julian.alloc(2)[0]!, "XY")])));
  expect(materialize(typed)).toContain("slXYow");
  const accepted = decide(typed, "julian", handle, "accept").after;
  expect(materialize(accepted).slice(1)).toBe("the slXYow brown dog");
  const rejected = decide(typed, "cc/bot", handle, "reject");
  const bid = rejected.txn.ops.find((op) => op.op === "splice");
  expect(bid !== undefined && bid.op === "splice" && bid.deleteIds.every((id) => id.agent === "cc/bot")).toBe(true); // the agent's bid names only its own atoms
  expect(materialize(rejected.after).slice(1)).toBe("the quickXY brown fox");
});

test("a human word typed inside the DELETE span survives both decisions", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown dog");
  const julian = createAllocator("julian");
  const at = materialize(proposed).indexOf("quick") + 2;
  const typed = apply(proposed, tx({ origin: "type", agent: "julian" }, spliceAt(proposed, at, 0, [text(julian.alloc(2)[0]!, "XY")])));
  expect(materialize(decide(typed, "julian", handle, "accept").after).slice(1)).toBe("the XYslow brown dog");
  expect(materialize(decide(typed, "julian", handle, "reject").after).slice(1)).toBe("the quXYick brown fox");
});

test("marked text hand-deleted before the decision: accept still lands, and nothing is double-deleted", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown dog");
  const julian = createAllocator("julian");
  const q = materialize(proposed).indexOf("quick");
  const cut = apply(proposed, tx({ origin: "cut", agent: "julian" }, spliceAt(proposed, q, 5, undefined, undefined, undefined, julian.alloc(1)[0]!)));
  const { txn, after } = decide(cut, "julian", handle, "accept");
  const splice = txn.ops.find((op) => op.op === "splice");
  expect(splice === undefined || (splice.op === "splice" && splice.deleteIds.length === 3)).toBe(true); // only "fox" is still live
  expect(materialize(after).slice(1)).toBe("the slow brown dog");
});

test("TWO DECISIONS (spec §3.6): accept and reject from two replicas converge to neither text, status = pidCompare winner, survives = false", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown dog");
  const accept = buildAccept(proposed, "julian", createAllocator("julian"), handle);
  const reject = buildReject(proposed, "nik", createAllocator("nik"), handle);
  const ar = apply(apply(proposed, accept), reject);
  const ra = apply(apply(proposed, reject), accept);
  expect(materialize(ar)).toBe(materialize(ra));
  expect(materialize(ar).slice(1)).toBe("the  brown ");
  const quickId = positionIdAt(proposed, materialize(proposed).indexOf("quick"));
  const slowId = positionIdAt(proposed, materialize(proposed).indexOf("slow"));
  expect(deleterOf(ar, quickId)).toBe("julian");
  expect(deleterOf(ar, slowId)).toBe("nik");
  for (const d of [ar, ra]) {
    const p = readThreads(d).find((t) => t.handle === handle)!.proposal!;
    expect(p.status).toBe("rejected"); // "nik" sorts above "julian"
    expect(p.decidedBy).toBe("nik");
    expect(p.survives).toBe(false);
    expect(p.inserts).toEqual([]); expect(p.deletes).toEqual([]);
  }
  // Control: one decision alone survives.
  expect(readThreads(apply(proposed, accept)).find((t) => t.handle === handle)!.proposal!.survives).toBe(true);
});

test("retract refuses an OPEN proposal and points at reject; a decided one retracts (spec §3.7)", () => {
  const { doc, from, to } = seed();
  const { handle, after: proposed } = suggest(doc, from, to, "the slow brown dog");
  expect(() => buildRetractThread(proposed, "cc/bot", createAllocator("cc/bot"), handle)).toThrow(/reject/);
  const { after } = decide(proposed, "julian", handle, "reject");
  expect(() => buildRetractThread(after, "cc/bot", createAllocator("cc/bot"), handle)).not.toThrow();
});
```

Then finish the "accept on a plain comment thread refuses" test properly: import `buildComment` from `./comments.js`, file `buildComment(doc, "julian", createAllocator("julian"), 1, 4)`, apply it, and assert `buildAccept(applied, "julian", createAllocator("julian"), comment.handle)` throws `/not a proposal/`. Delete the placeholder lines.

- [ ] **Step 2: Run, watch it fail**

Run: `npx vitest run packages/marginalia/src/proposals.test.ts`
Expected: FAIL — cannot resolve `./proposals.js`.

- [ ] **Step 3: Export the two wrappers from `comments.ts`** — change `const liveMarkClaims = …` to `export const liveMarkClaims = …` and `const anchorAddOp = …` to `export const anchorAddOp = …`. (Both are existing functions; no new banned-name site.)

- [ ] **Step 4: Write `packages/marginalia/src/proposals.ts`**

```ts
// SUGGESTED EDITS -- the builders (docs/superpowers/specs/2026-09-02-suggested-edits-design.md §3).
//
// The proposal's words go INTO the sequence (agent-authored splices, marked `suggest-insert`);
// the words to remove stay put (marked `suggest-delete`); the thread's `proposal` prop names,
// by position id, the atoms to remove and the atoms inserted. Accept and reject each mint ONE
// splice naming those ids -- never offsets, never the painted span -- plus a retirement of every
// live claim of both mark types by name (ADR 019) and an LWW status change.
//
// FENCE (scripts/whole-record-fence.test.ts): this file is inside packages/marginalia/src and
// reads NO `doc.markOps` / `store.runs()` directly. Claims come through comments.ts's exported
// `liveMarkClaims` / `anchorAddOp`; liveness through the model's `isDeleted`.
import {
  addMark, anchorAt, apply, isDeleted, materialize, parsePositionId, positionIdAt, requireIsland, retireMark,
  resolveAnchor, serializePositionId, spliceAt, text, tx,
  type AgentId, type Allocator, type Doc, type MarkOp, type Op, type PositionId, type Transaction,
} from "@zettel/model";
import { textDiffHunks } from "@zettel/text-diff";
import {
  commentThreadIsland, expandIdRanges, setProposal, COMMENT_MARK,
  type CommentProps, type IdRange, type ProposalProps, type ProposalStatus,
} from "@zettel/island-comment";
import { anchorAddOp, buildReplyRich, liveMarkClaims } from "./comments.js";

export const SUGGEST_INSERT_MARK = "suggest-insert";
export const SUGGEST_DELETE_MARK = "suggest-delete";

/** A refusal about RECORD STATE, thrown before any op is minted (shape of RulingRefusedError). */
export class ProposalRefusedError extends Error {
  constructor(message: string) { super(message); this.name = "ProposalRefusedError"; }
}

export interface SuggestionHunk { readonly deleted: string; readonly inserted: string }

const meta = (origin: string, agent: AgentId) => ({ origin, agent });

// Consecutive counters from one agent fold into one range -- the run-shaped spelling.
const idRanges = (ids: readonly PositionId[]): IdRange[] => {
  const out: IdRange[] = [];
  for (const id of ids) {
    const last = out[out.length - 1];
    if (last && last.id.agent === id.agent && last.id.counter + last.length === id.counter) out[out.length - 1] = { ...last, length: last.length + 1 };
    else out.push({ id, length: 1 });
  }
  return out;
};

const positionIds = (doc: Doc, from: number, to: number): PositionId[] => {
  const out: PositionId[] = [];
  for (let at = from; at < to; at++) out.push(positionIdAt(doc, at));
  return out;
};

export const buildSuggestion = (
  doc: Doc, agent: AgentId, alloc: Allocator, from: number, to: number, newText: string, note?: string,
): { txn: Transaction; handle: string; hunks: SuggestionHunk[] } => {
  const oldText = materialize(doc).slice(from, to);
  const hunks = textDiffHunks(oldText, newText);
  if (hunks.length === 0) throw new ProposalRefusedError("suggest: the proposed text is the block's text -- nothing to propose, nothing was written.");

  const threadId = alloc.alloc(1)[0]!;
  const handle = serializePositionId(threadId);

  // Descending oldStart: an insert at a higher offset never moves a lower one, so every hunk's
  // offsets stay valid in `working` without rebasing. Splices are applied to `working` as they
  // are built so the marks (below) can be anchored with `addMark` against a doc that already
  // holds the inserted atoms.
  let working = doc;
  const splices: Op[] = [];
  const removes: PositionId[] = [];
  const inserts: IdRange[] = [];
  const deleteSpans: { from: number; to: number }[] = [];
  const insertSpans: { from: number; to: number }[] = [];
  const shapes: SuggestionHunk[] = [];
  for (const h of [...hunks].sort((a, b) => b.oldStart - a.oldStart)) {
    const at = from + h.oldStart;
    if (h.deleteCount > 0) { removes.unshift(...positionIds(working, at, at + h.deleteCount)); deleteSpans.push({ from: at, to: at + h.deleteCount }); }
    if (h.insertText.length > 0) {
      const startId = alloc.alloc(h.insertText.length)[0]!;
      const op = spliceAt(working, at + h.deleteCount, 0, [text(startId, h.insertText)]);
      working = apply(working, tx(meta("suggest", agent), op));
      splices.push(op);
      inserts.unshift({ id: startId, length: h.insertText.length });
      insertSpans.push({ from: at + h.deleteCount, to: at + h.deleteCount + h.insertText.length });
    }
    shapes.unshift({ deleted: oldText.slice(h.oldStart, h.oldStart + h.deleteCount), inserted: h.insertText });
  }

  const marks: Op[] = [
    ...deleteSpans.map((s) => addMark(working, s.from, s.to, SUGGEST_DELETE_MARK, alloc.alloc(1)[0]!, handle)),
    ...insertSpans.map((s) => addMark(working, s.from, s.to, SUGGEST_INSERT_MARK, alloc.alloc(1)[0]!, handle)),
  ];

  const props: CommentProps = { proposal: { status: "open", removes: idRanges(removes), inserts } };
  const file: Op = { op: "island-file", island: commentThreadIsland(threadId, emptyDoc(), props) }; // body slot: an EMPTY doc, exactly as buildComment files one

  const blockTo = to + inserts.reduce((n, r) => n + r.length, 0);
  const anchorFrom = blockTo > from ? from : from - 1; // an empty block anchors on its marker
  const anchorTo = blockTo > from ? blockTo : from;
  const anchor: Op = { op: "mark", markOp: { id: alloc.alloc(1)[0]!, type: COMMENT_MARK, action: "add", start: anchorAt(working, anchorFrom, "before"), end: anchorAt(working, anchorTo, "after"), value: handle } };

  const filed = apply(working, tx(meta("suggest", agent), file, anchor));
  const reply = note === undefined || note.trim() === "" ? [] : buildReplyRich(filed, agent, alloc, handle, [{ text: note, spans: [] }]).ops;
  return { txn: tx(meta("suggest", agent), ...splices, ...marks, file, anchor, ...reply), handle, hunks: shapes };
};
```

(`emptyDoc` is exported by `@zettel/model`; add it to the import list at the top of the file.)

```ts
const proposalOf = (doc: Doc, handle: string, verb: string): { threadId: PositionId; proposal: ProposalProps } => {
  const threadId = parsePositionId(handle);
  const hit = requireIsland(doc, threadId); // IslandAbsentError if the thread never existed
  if (anchorAddOp(doc, handle) === undefined) throw new ProposalRefusedError(`${verb}: thread ${handle} was retracted -- nothing was written.`);
  const proposal = (hit.island.props as CommentProps).proposal;
  if (proposal === undefined) throw new ProposalRefusedError(`${verb}: thread ${handle} is a comment, not a proposal -- nothing was written.`);
  if (proposal.status !== "open") {
    throw new ProposalRefusedError(`${verb}: this proposal was already ${proposal.status} by ${proposal.decidedBy?.agent ?? "?"} -- nothing was written.`);
  }
  return { threadId, proposal };
};

const decide = (doc: Doc, agent: AgentId, alloc: Allocator, handle: string, status: Exclude<ProposalStatus, "open">): Transaction => {
  const verb = status === "accepted" ? "accept" : "reject";
  const { threadId, proposal } = proposalOf(doc, handle, verb);
  const named = expandIdRanges(status === "accepted" ? proposal.removes : proposal.inserts);
  const live = named.filter((id) => !isDeleted(doc, id));
  const ops: Op[] = [];
  if (live.length > 0) ops.push({ op: "splice", deleteIds: live, livenessId: alloc.alloc(1)[0]! });
  const claims = liveMarkClaims(doc, [SUGGEST_INSERT_MARK, SUGGEST_DELETE_MARK], (op: MarkOp) => String(op.value) === handle);
  for (const claim of claims) ops.push(retireMark(claim, alloc.alloc(1)[0]!));
  ops.push(setProposal(threadId, alloc.alloc(1)[0]!, status));
  return tx(meta(verb, agent), ...ops);
};

export const buildAccept = (doc: Doc, agent: AgentId, alloc: Allocator, handle: string): Transaction => decide(doc, agent, alloc, handle, "accepted");
export const buildReject = (doc: Doc, agent: AgentId, alloc: Allocator, handle: string): Transaction => decide(doc, agent, alloc, handle, "rejected");

// ---- reading (called by readThreads's rowFor; the claims are handed in, never re-walked) ----

export interface ProposalSpan { readonly from: number; readonly to: number; readonly text: string }
export interface ProposalReading {
  readonly status: ProposalStatus;
  readonly decidedBy?: AgentId | undefined;
  readonly inserts: readonly ProposalSpan[];
  readonly deletes: readonly ProposalSpan[];
  readonly survives: boolean;
}

export const proposalReading = (doc: Doc, full: string, props: ProposalProps, claims: readonly MarkOp[]): ProposalReading => {
  const span = (op: MarkOp): ProposalSpan => { const from = resolveAnchor(doc, op.start), to = resolveAnchor(doc, op.end); return { from, to, text: full.slice(from, to) }; };
  const inserts = claims.filter((op) => op.type === SUGGEST_INSERT_MARK).map(span).sort((a, b) => a.from - b.from);
  const deletes = claims.filter((op) => op.type === SUGGEST_DELETE_MARK).map(span).sort((a, b) => a.from - b.from);
  const kept = props.status === "accepted" ? props.inserts : props.status === "rejected" ? props.removes : [];
  const survives = props.status === "open" || expandIdRanges(kept).some((id) => !isDeleted(doc, id));
  return { status: props.status, decidedBy: props.decidedBy?.agent, inserts, deletes, survives };
};
```

- [ ] **Step 5: Fold the reading into `readThreads`** (`comments.ts`):
  - `Thread` gains `readonly proposal?: ProposalReading | undefined;` (import the type from `./proposals.js` with `import type`).
  - In the existing `for (const op of doc.markOps)` loop that builds `markByHandle`, add a second collector — **inside the same loop, no new loop**:
    ```ts
    const suggestByHandle = new Map<string, MarkOp[]>();
    for (const op of doc.markOps) {
      if (op.type === COMMENT_MARK && op.action === "add" && isLiveClaim(op, retired)) markByHandle.set(String(op.value), op);
      if ((op.type === SUGGEST_INSERT_MARK || op.type === SUGGEST_DELETE_MARK) && op.action === "add" && isLiveClaim(op, retired)) {
        const k = String(op.value);
        suggestByHandle.set(k, [...(suggestByHandle.get(k) ?? []), op]);
      }
    }
    ```
  - In `rowFor`, after `const props = r.props as CommentProps;`:
    ```ts
    const proposal = props.proposal === undefined ? undefined : proposalReading(doc, full, props.proposal, suggestByHandle.get(handle) ?? []);
    ```
    and add `...(proposal === undefined ? {} : { proposal }),` to the returned row.
  - `buildRetractThread`: after `const hit = requireIsland(doc, threadId);` add
    ```ts
    const proposal = (hit.island.props as CommentProps).proposal;
    if (proposal !== undefined && proposal.status === "open") {
      throw new ProposalRefusedError(`retract-thread: ${thread} is an open proposal; retracting it would leave painted text with no card. Reject it instead (zettel_reject), or ask a human to decide it.`);
    }
    ```
    Import `ProposalRefusedError`, `SUGGEST_INSERT_MARK`, `SUGGEST_DELETE_MARK`, `proposalReading` from `./proposals.js`. This is a circular import (proposals.ts imports comments.ts); ESM handles it because every use is inside function bodies — the same shape `question-card.ts` ↔ `comments.ts` already has (see the comment near comments.ts:16-20).
  - `packages/marginalia/src/index.ts`: add `export * from "./proposals.js";`.

- [ ] **Step 6: Run the tests, the fence, and typecheck**

Run: `npx vitest run packages/marginalia && npx vitest run scripts/whole-record-fence.test.ts && npx tsc -b packages/marginalia`
Expected: all PASS. If the fence reds on `comments.ts × doc.markOps`, you added a loop instead of extending the existing one — fix that, do not touch the allowlist.

- [ ] **Step 7: Commit**

```bash
git add packages/marginalia/src/proposals.ts packages/marginalia/src/proposals.test.ts packages/marginalia/src/comments.ts packages/marginalia/src/index.ts
git commit -m "feat(marginalia): buildSuggestion/buildAccept/buildReject, proposal reading, retract refuses an open proposal"
```

---

### Task 4: `Client.suggest`, `acceptProposal`, `rejectProposal`, and the liveness gate

**Files:**
- Modify: `packages/collaboration/src/client-core.ts` (next to `rule`, ~line 1299)
- Test: `packages/collaboration/src/proposal-doors.test.ts` (new)

**Interfaces:**
- Produces:
  ```ts
  suggest(from: number, to: number, newText: string, note: string | undefined, door: string, time?: number): { file: TxnFile; handle: string; hunks: SuggestionHunk[] };
  acceptProposal(handle: string, door: string, time?: number): TxnFile;
  rejectProposal(handle: string, door: string, time?: number): TxnFile;
  ```

- [ ] **Step 1: Write the failing test**

```ts
import { expect, test } from "vitest";
import { doc, marker, pid, text, serialize, materialize } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { readThreads } from "@zettel/marginalia";
import { Client } from "./client-core.js";

registerCommentIsland();
const base = () => serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "the quick brown fox")));

test("suggest → accept through the Client: doors and origins as specified", () => {
  const b = base();
  const bot = new Client("cc/bot", b);
  const s = bot.suggest(1, 20, "the slow brown dog", "tighter", "suggest/mcp");
  expect(JSON.parse(s.file.json).meta.door).toBe("suggest/mcp");
  expect(s.hunks).toEqual([{ deleted: "quick", inserted: "slow" }, { deleted: "fox", inserted: "dog" }]);
  const julian = new Client("julian", b, [s.file]);
  const a = julian.acceptProposal(s.handle, "accept/mcp");
  expect(JSON.parse(a.json).meta.door).toBe("accept/mcp");
  expect(materialize(julian.doc).slice(1)).toBe("the slow brown dog");
  expect(readThreads(julian.doc)[0]!.proposal!.status).toBe("accepted");
});

test("accept against STAMPED text from a lower seat is refused whole-write by Client.commit; against unstamped text it lands (spec §3.4)", () => {
  const b = base();
  const julian = new Client("julian", b);
  // Stamp "quick" with julian's liveness: delete then undo (the watermark fixture's own shape).
  const del = julian.deleteRange(5, 5, "test/fixture");
  const undone = julian.undo("test/fixture");
  if (undone === null || "barrier" in undone) throw new Error("fixture: must be undoable");
  const bot = new Client("cc/bot", b, [del, undone.file]);
  const s = bot.suggest(1, 20, "the slow brown fox", undefined, "suggest/mcp");
  const low = new Client("advisor/claude", b, [del, undone.file, s.file]);
  const before = low.doc;
  expect(() => low.acceptProposal(s.handle, "accept/mcp")).toThrow(/^zettel accept: \d+ positions? in this write carry a liveness stamp held by julian/);
  expect(low.doc).toBe(before); // nothing minted, nothing integrated
  // Control: the same seat accepting a proposal against unstamped text lands.
  const bot2 = new Client("cc/bot", b);
  const s2 = bot2.suggest(1, 20, "the quick brown dog", undefined, "suggest/mcp");
  const low2 = new Client("advisor/claude", b, [s2.file]);
  expect(() => low2.acceptProposal(s2.handle, "accept/mcp")).not.toThrow();
  expect(materialize(low2.doc).slice(1)).toBe("the quick brown dog");
});

test("reject refuses when the agent's own atoms were stamped by julian (spec §3.3), and julian's reject lands", () => {
  const b = base();
  const bot = new Client("cc/bot", b);
  const s = bot.suggest(1, 20, "the slow brown fox", undefined, "suggest/mcp");
  const julian = new Client("julian", b, [s.file]);
  const at = materialize(julian.doc).indexOf("slow");
  const del = julian.deleteRange(at, 4, "test/fixture");
  const undone = julian.undo("test/fixture");
  if (undone === null || "barrier" in undone) throw new Error("fixture: must be undoable");
  const bot2 = new Client("cc/bot", b, [s.file, del, undone.file]);
  expect(() => bot2.rejectProposal(s.handle, "reject/mcp")).toThrow(/held by julian/);
  const julian2 = new Client("julian", b, [s.file, del, undone.file]);
  julian2.rejectProposal(s.handle, "reject/mcp");
  expect(materialize(julian2.doc).slice(1)).toBe("the quick brown fox");
});
```

- [ ] **Step 2: Run, watch it fail**

Run: `npx vitest run packages/collaboration/src/proposal-doors.test.ts`
Expected: FAIL — `bot.suggest is not a function`.

- [ ] **Step 3: Implement** in `client-core.ts`, after `rule`:

```ts
  // SUGGESTED EDITS (docs/superpowers/specs/2026-09-02-suggested-edits-design.md §3): three
  // builders in @zettel/marginalia, wrapped here so the MCP door and the browser writer share one
  // write shape -- the `rule` precedent. `acceptProposal`/`rejectProposal` delete, so both pass
  // through `commit`'s liveness guard and refuse whole-write when the named atoms carry a holder
  // this seat cannot outrank (§3.4). `suggest` never deletes and can never be refused there.
  suggest(from: number, to: number, newText: string, note: string | undefined, door: string, time?: number): { file: TxnFile; handle: string; hunks: SuggestionHunk[] } {
    const { file, extra } = this.commit((doc, alloc) => {
      const r = buildSuggestion(doc, this.agent, alloc, from, to, newText, note);
      return { txn: r.txn, extra: { handle: r.handle, hunks: r.hunks } };
    }, door, time);
    return { file, handle: extra.handle, hunks: extra.hunks };
  }
  acceptProposal(handle: string, door: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: buildAccept(doc, this.agent, alloc, handle), extra: null }), door, time).file;
  }
  rejectProposal(handle: string, door: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: buildReject(doc, this.agent, alloc, handle), extra: null }), door, time).file;
  }
```

Add `buildSuggestion, buildAccept, buildReject, type SuggestionHunk` to the existing `@zettel/marginalia` import.

- [ ] **Step 4: Run, pass, typecheck**

Run: `npx vitest run packages/collaboration && npx tsc -b packages/collaboration`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/collaboration/src/client-core.ts packages/collaboration/src/proposal-doors.test.ts
git commit -m "feat(collaboration): Client.suggest/acceptProposal/rejectProposal through the liveness guard"
```

---

### Task 5: The MCP door — `zettel_suggest`, `zettel_accept`, `zettel_reject`

**Files:**
- Modify: `tools/zettel-cli/src/mcp-tools.ts` (`SEAT_BEARING_TOOLS` ~line 262; tools array after `zettel_revise` ~line 554; `zettel_revise`'s call body)
- Test: `tools/zettel-cli/test/mcp-tools.test.ts`

**Interfaces:**
- Consumes: Task 4's Client methods; existing `withLock`, `found`, `asString`, `clientFor`, `requireBlock`, `requireHandle`, `writeAtDoor`, `receipt`, `survivorReceipt`, `withTxnMessage`.
- Produces: tools named `zettel_suggest` (`{record, handle, text, note?, seat}` → `{"suggested": handle, "thread": handle, "hunks": [...]}`), `zettel_accept` (`{record, handle, seat}` → `{"accepted": handle, "text": …}` + survivors), `zettel_reject` (`{record, handle, seat}` → `{"rejected": handle, "text": …}`).

- [ ] **Step 1: Write the failing tests** (append to `mcp-tools.test.ts`; reuse its `tmp`, `ctxOver`, `toolNamed`, `growParagraph`, `watermarkedRecord`, `WATERMARK_TEXT`)

```ts
test("zettel_suggest → zettel_accept: the agent proposes, julian lands it, authorship is the agent's (spec §6)", async () => {
  const held = tmp("tools-suggest-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "draft", seat: "cc/fixture" }, ctx);
  const dir = join(held, "draft.zettel");
  const handle = growParagraph(dir, "julian", "the quick brown fox");

  const s = JSON.parse(await toolNamed(tools, "zettel_suggest").call(
    { record: "draft", handle, text: "the slow brown dog", note: "tighter", seat: "cc/bot" }, ctx)) as { suggested: string; thread: string; hunks: unknown[] };
  assert.equal(s.suggested, handle);
  assert.deepEqual(s.hunks, [{ deleted: "quick", inserted: "slow" }, { deleted: "fox", inserted: "dog" }]);

  // The plain reading shows the proposal in place (Task 6's string, asserted here end to end).
  const read = await toolNamed(tools, "zettel_read").call({ record: "draft" }, ctx);
  assert.match(read, /the \{--quick--\}\{\+\+slow\+\+\} brown \{--fox--\}\{\+\+dog\+\+\}/);
  assert.match(read, /proposes: .* · open/);

  const a = JSON.parse(await toolNamed(tools, "zettel_accept").call({ record: "draft", handle: s.thread, seat: "julian" }, ctx)) as { accepted: string; text: string };
  assert.equal(a.accepted, s.thread);
  assert.equal(a.text, "the slow brown dog");
  const after = loadDoc(readDir(dir).baseJson, readDir(dir).txns);
  const row = bodyReadings(after).find((r) => r.handle === handle)!;
  assert.equal(row.text, "the slow brown dog");
  const t = readThreads(after).find((x) => x.handle === s.thread)!;
  assert.equal(t.proposal!.status, "accepted");
  assert.equal(t.proposal!.decidedBy, "julian");
  // A second accept refuses by name.
  await assert.rejects(toolNamed(tools, "zettel_accept").call({ record: "draft", handle: s.thread, seat: "julian" }, ctx), /already accepted by julian/);
});

test("zettel_suggest → zettel_reject restores the text; suggest refuses an unchanged text and a non-block handle", async () => {
  const held = tmp("tools-reject-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "draft", seat: "cc/fixture" }, ctx);
  const dir = join(held, "draft.zettel");
  const handle = growParagraph(dir, "julian", "the quick brown fox");
  await assert.rejects(toolNamed(tools, "zettel_suggest").call({ record: "draft", handle, text: "the quick brown fox", seat: "cc/bot" }, ctx), /nothing to propose/);
  await assert.rejects(toolNamed(tools, "zettel_suggest").call({ record: "draft", handle: "advisor/claude.999", text: "x", seat: "cc/bot" }, ctx), /no BLOCK/);
  const s = JSON.parse(await toolNamed(tools, "zettel_suggest").call({ record: "draft", handle, text: "the slow brown dog", seat: "cc/bot" }, ctx)) as { thread: string };
  const r = JSON.parse(await toolNamed(tools, "zettel_reject").call({ record: "draft", handle: s.thread, seat: "julian" }, ctx)) as { rejected: string; text: string };
  assert.equal(r.text, "the quick brown fox");
  const read = await toolNamed(tools, "zettel_read").call({ record: "draft", view: "comments" }, ctx);
  assert.match(read, /proposes: rejected by julian/);
});

test("zettel_accept from a lower seat against STAMPED text is refused whole-write, naming the holder (spec §3.4)", async () => {
  const held = tmp("tools-accept-guard-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "guarded", seat: "cc/fixture" }, ctx);
  const { dir, handle } = watermarkedRecord(held, "guarded");
  const s = JSON.parse(await toolNamed(tools, "zettel_suggest").call({ record: "guarded", handle, text: "entirely new words", seat: "cc/bot" }, ctx)) as { thread: string };
  const before = readDir(dir).txns.length;
  await assert.rejects(
    toolNamed(tools, "zettel_accept").call({ record: "guarded", handle: s.thread, seat: "advisor/claude" }, ctx),
    /^zettel accept: \d+ positions? in this write carry a liveness stamp held by julian, which outranks this seat/,
  );
  assert.equal(readDir(dir).txns.length, before, "nothing was written");
});

test("zettel_revise's liveness refusal now names zettel_suggest as the way through", async () => {
  const held = tmp("tools-revise-pointer-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "guarded", seat: "cc/fixture" }, ctx);
  const { handle } = watermarkedRecord(held, "guarded");
  await assert.rejects(
    toolNamed(tools, "zettel_revise").call({ record: "guarded", handle, markdown: "the replacement text", seat: "advisor/claude" }, ctx),
    /Or propose it: zettel_suggest files the change for a human to accept\./,
  );
});
```

- [ ] **Step 2: Run, watch them fail**

Run: `node --import tsx --test tools/zettel-cli/test/mcp-tools.test.ts`
Expected: FAIL — `no tool named zettel_suggest`. (Also the existing classification test will red the moment the tools exist without the allowlist entry — that is the gate proving itself; Step 3 adds both.)

- [ ] **Step 3: Implement**

Add `"zettel_suggest", "zettel_accept", "zettel_reject"` to `SEAT_BEARING_TOOLS`. After the `zettel_revise` entry, add:

```ts
  {
    name: "zettel_suggest",
    description:
      "Propose a change to a block's text (by handle from zettel_read) without deleting anything: the " +
      "proposed words land marked, the words to remove stay marked, and a human accepts or rejects " +
      "the proposal in one tap. Use it when the block is someone else's prose, or when zettel_revise " +
      "was refused. Text only -- inline formatting is not part of a proposal.",
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "string" }, handle: { type: "string" },
        text: { type: "string", description: "the block's desired new text" },
        note: { type: "string", description: "optional: one line saying why (becomes the thread's first reply)" },
        seat: { type: "string" },
      },
      required: ["record", "handle", "text", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const newText = asString(args, "text");
      const noteArg = args["note"];
      const note = typeof noteArg === "string" && noteArg.trim() !== "" ? noteArg : undefined;
      const seat = asString(args, "seat");
      return withLock(dir, () => {
        const { client: c, txns, unverified } = clientFor(dir, seat);
        const range = requireBlock(c.doc, dir, handle, "suggest");
        if (!range.textOnly) throw new Error(/* copy zettel_revise's `￼` refusal sentence verbatim, with "suggest" for the verb */);
        const r = c.suggest(range.from, range.to, newText, note, "suggest/mcp", Date.now());
        writeAtDoor(dir, r.file, seat, txns, identity, sync);
        return receipt({ suggested: handle, thread: r.handle, hunks: r.hunks }, unverified);
      });
    },
  },
  {
    name: "zettel_accept",
    description: "Accept a proposal (by its thread handle): the marked words to remove are deleted under YOUR seat, the proposed words stay, the marks retire. Bid-guarded like every delete: refused by name if a higher seat holds the marked text.",
    inputSchema: { type: "object", properties: { record: { type: "string" }, handle: { type: "string" }, seat: { type: "string" } }, required: ["record", "handle", "seat"] },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const seat = asString(args, "seat");
      return withLock(dir, () => {
        const { client: c, txns, unverified } = clientFor(dir, seat);
        const t = requireHandle(c.doc, dir, handle, { accept: ["thread"], door: "accept", surface: "mcp" });
        const file = c.acceptProposal(t.handle, "accept/mcp", Date.now());
        writeAtDoor(dir, file, seat, txns, identity, sync);
        const text = readThreads(c.doc).find((x) => x.handle === t.handle)?.anchorText ?? "";
        return survivorReceipt({ accepted: t.handle, text }, c.doc, file, "accept", unverified);
      });
    },
  },
  {
    name: "zettel_reject",
    description: "Reject a proposal (by its thread handle): the proposed words are deleted under YOUR seat, the words to remove stay, the marks retire.",
    inputSchema: { type: "object", properties: { record: { type: "string" }, handle: { type: "string" }, seat: { type: "string" } }, required: ["record", "handle", "seat"] },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const seat = asString(args, "seat");
      return withLock(dir, () => {
        const { client: c, txns, unverified } = clientFor(dir, seat);
        const t = requireHandle(c.doc, dir, handle, { accept: ["thread"], door: "reject", surface: "mcp" });
        const file = c.rejectProposal(t.handle, "reject/mcp", Date.now());
        writeAtDoor(dir, file, seat, txns, identity, sync);
        const text = readThreads(c.doc).find((x) => x.handle === t.handle)?.anchorText ?? "";
        return survivorReceipt({ rejected: t.handle, text }, c.doc, file, "reject", unverified);
      });
    },
  },
```

`readThreads` is already imported in mcp-tools.ts (check; if not, add it to the `@zettel/marginalia` import).

In `zettel_revise`'s `call`, wrap the `c.replaceBlockMarkdown(...)` line:

```ts
        let result;
        try { result = c.replaceBlockMarkdown(/* existing args unchanged */); }
        catch (err) {
          if (err instanceof Error && /liveness stamp held by/.test(err.message)) {
            throw new Error(`${err.message} Or propose it: zettel_suggest files the change for a human to accept.`);
          }
          throw err;
        }
```

- [ ] **Step 4: Run the whole CLI suite and typecheck**

Run: `node --import tsx --test tools/zettel-cli/test/*.test.ts 2>&1 | tail -20 && npx tsc --noEmit -p tools/zettel-cli/tsconfig.json`
Expected: all green except `version.test.ts` may still pass (no bump yet). The classification test is green with the three names in `SEAT_BEARING_TOOLS`. **Task 6 must be done before the `zettel_read` assertions in the first test pass** — if you run Task 5 before Task 6, expect those two `assert.match` lines to fail and nothing else; do Task 6 next.

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/src/mcp-tools.ts tools/zettel-cli/test/mcp-tools.test.ts
git commit -m "feat(mcp): zettel_suggest, zettel_accept, zettel_reject; revise refusal points at suggest"
```

---

### Task 6: The CLI reading — CriticMarkup, `proposes:`, `proposals` in JSON

**Files:**
- Modify: `tools/zettel-cli/src/reading.ts` (`displayOf`/`inlineText` ~line 27; `computeBodyReadings` ~line 262; `renderBodyJson` ~line 323; `renderThread` ~line 407)
- Test: `tools/zettel-cli/test/read-proposals.test.ts` (new)

**Interfaces:**
- Produces: `BlockReading.rendered` folds live claims as CriticMarkup while `BlockReading.text` stays plain; `BlockReading.proposals?: readonly string[]`; JSON rows carry `proposals` when non-empty; `renderThread` prints the `proposes:` line for a thread with `proposal`.

- [ ] **Step 1: Write the failing test**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doc, marker, pid, text, serialize, materialize } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "@zettel/collaboration";
import { readThreads } from "@zettel/marginalia";
import { bodyReadings, renderBody, renderBodyJson, renderThread } from "../src/reading.ts";

registerCommentIsland();
const base = () => serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "the quick brown fox")));

test("read: a pending proposal renders as CriticMarkup in `rendered`, plain in `text`, and lists its handle in JSON (spec §4)", () => {
  const b = base();
  const bot = new Client("cc/bot", b);
  const s = bot.suggest(1, 20, "the slow brown dog", undefined, "suggest/mcp");
  const rows = bodyReadings(bot.doc);
  assert.equal(rows[0]!.rendered, "the {--quick--}{++slow++} brown {--fox--}{++dog++}");
  assert.equal(rows[0]!.text, materialize(bot.doc).slice(1)); // what --old quotes against: the sequence
  assert.deepEqual(rows[0]!.proposals, [s.handle]);
  assert.match(renderBodyJson(rows), new RegExp(`"proposals":\\["${s.handle.replace(/[.\\/]/g, "\\$&")}"\\]`));
  assert.match(renderBody(rows), /\{--quick--\}\{\+\+slow\+\+\}/);

  const open = readThreads(bot.doc).find((t) => t.handle === s.handle)!;
  assert.match(renderThread(open), /\n  proposes: \{--quick--\}\{\+\+slow\+\+\} … \{--fox--\}\{\+\+dog\+\+\} · open$/m);

  const julian = new Client("julian", b, [s.file]);
  julian.acceptProposal(s.handle, "accept/mcp");
  const after = bodyReadings(julian.doc);
  assert.equal(after[0]!.rendered, "the slow brown dog");
  assert.equal(after[0]!.proposals, undefined);
  assert.doesNotMatch(renderBodyJson(after), /proposals/);
  const decided = readThreads(julian.doc).find((t) => t.handle === s.handle)!;
  assert.match(renderThread(decided), /\n  proposes: accepted by julian$/m);
});

test("read: a decision whose text was since removed says so (spec §3.6)", () => {
  const b = base();
  const bot = new Client("cc/bot", b);
  const s = bot.suggest(1, 20, "the slow brown fox", undefined, "suggest/mcp");
  const julian = new Client("julian", b, [s.file]);
  julian.acceptProposal(s.handle, "accept/mcp");
  const at = materialize(julian.doc).indexOf("slow");
  julian.deleteRange(at, 4, "test/edit");
  const t = readThreads(julian.doc).find((x) => x.handle === s.handle)!;
  assert.equal(t.proposal!.survives, false);
  assert.match(renderThread(t), /proposes: accepted by julian · text since removed$/m);
});
```

- [ ] **Step 2: Run, watch it fail**

Run: `node --import tsx --test tools/zettel-cli/test/read-proposals.test.ts`
Expected: FAIL on `rendered` (no markup) and `proposals` undefined.

- [ ] **Step 3: Implement** in `reading.ts`:

```ts
// CRITICMARKUP FOR A PENDING PROPOSAL (spec §4): `rendered` shows the proposal in place; `text`
// stays the sequence, because it is what `--old` quotes against.
const criticOf = (node: BlockNode["inline"][number]): string => {
  if (node.kind !== "text") return displayOf(node);
  if (typeof node.attrs["suggest-insert"] === "string") return `{++${node.text}++}`;
  if (typeof node.attrs["suggest-delete"] === "string") return `{--${node.text}--}`;
  return node.text;
};
const criticText = (block: BlockNode): string => block.inline.map(criticOf).join("");
const proposalsOf = (block: BlockNode): string[] => {
  const out: string[] = [];
  for (const n of block.inline) {
    if (n.kind !== "text") continue;
    for (const k of ["suggest-insert", "suggest-delete"] as const) {
      const v = n.attrs[k];
      if (typeof v === "string" && !out.includes(v)) out.push(v);
    }
  }
  return out;
};
```

In `BlockReading` add `/** Thread handles of proposals painting this block; absent when none. */ readonly proposals?: readonly string[];`. In `computeBodyReadings`, compute `const shown = criticText(block);` and use `shown` (not `value`) inside the `rendered` expression; keep `text: value`. Add `const proposals = proposalsOf(block);` and `...(proposals.length === 0 ? {} : { proposals }),` to the pushed row. In `renderBodyJson` add `...(row.proposals === undefined ? {} : { proposals: row.proposals }),` after `checked`.

In `renderThread`, after `const head = …`, compute:

```ts
  const proposes = thread.proposal === undefined ? "" : `\n  proposes: ${proposalLine(thread.proposal)}`;
```
with
```ts
const critic = (p: NonNullable<Thread["proposal"]>): string =>
  [...p.deletes.map((s) => ({ at: s.from, s: `{--${s.text}--}` })), ...p.inserts.map((s) => ({ at: s.from, s: `{++${s.text}++}` }))]
    .sort((a, b) => a.at - b.at).map((x) => x.s).join(" … ").replace(/--\} … \{\+\+/g, "--}{++");
const proposalLine = (p: NonNullable<Thread["proposal"]>): string => {
  if (p.status === "open") return `${critic(p)} · open`;
  return `${p.status} by ${p.decidedBy ?? "?"}${p.survives ? "" : " · text since removed"}`;
};
```
and return `body ? `${head}${proposes}\n${body}` : `${head}${proposes}``. (A delete immediately followed by its insert prints joined, `{--quick--}{++slow++}`; separate hunks are joined by ` … `.)

- [ ] **Step 4: Run the new test and every read test**

Run: `node --import tsx --test tools/zettel-cli/test/read*.test.ts tools/zettel-cli/test/reading*.test.ts tools/zettel-cli/test/mcp-tools.test.ts`
Expected: PASS, including Task 5's two `zettel_read` assertions.

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/src/reading.ts tools/zettel-cli/test/read-proposals.test.ts
git commit -m "feat(cli): read folds pending proposals as CriticMarkup; proposes: line; proposals in JSON"
```

---

### Task 7: Markdown export drops proposed insertions

**Files:**
- Modify: `packages/markdown/src/from-doc.ts` (`inlineOf`, ~line 40)
- Test: `packages/markdown/src/from-doc.test.ts`

- [ ] **Step 1: Write the failing test** (append; uses the file's `collect`)

```ts
test("export is the CURRENT text: a pending suggest-insert is dropped and reported, a suggest-delete stays (spec §4)", () => {
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "the quick brown fox"));
  d = applyOp(d, { op: "splice", deleteIds: [], insert: { after: pid("a", 9), content: [text(pid("bot", 0), "slow")] } });
  // "the quick" + "slow" + " brown fox": offsets 1..9 are "the quick" (a.1..a.9), 10..13 "slow".
  d = applyOp(d, { op: "mark", markOp: addMark(d, 5, 10, "suggest-delete", pid("bot", 50), "bot.99") });
  d = applyOp(d, { op: "mark", markOp: addMark(d, 10, 14, "suggest-insert", pid("bot", 51), "bot.99") });
  const { md, skips } = collect(d);
  expect(md.trim()).toBe("the quick brown fox");
  expect(skips).toContainEqual({ code: "no-markdown-spelling", detail: "proposed text (pending suggestion)" });
  expect(skips).toContainEqual({ code: "no-markdown-spelling", detail: "mark 'suggest-delete'" });
});
```
(Adjust the two `addMark` offsets after asserting `materialize(d)` in a scratch `console.log` if the fixture's offsets differ; the assertion on `md` is the gate.)

- [ ] **Step 2: Run, watch it fail**

Run: `npx vitest run packages/markdown/src/from-doc.test.ts -t "CURRENT text"`
Expected: FAIL — `md` contains "slow".

- [ ] **Step 3: Implement** — in `inlineOf`, before `const from = text.length;`:

```ts
    // A PENDING PROPOSAL'S WORDS ARE NOT THE DOCUMENT (spec §4): the export is the current text.
    if (typeof n.attrs["suggest-insert"] === "string") {
      if (!reported.has("suggest-insert")) { reported.add("suggest-insert"); onSkip?.({ code: "no-markdown-spelling", detail: "proposed text (pending suggestion)" }); }
      continue;
    }
```
(`suggest-delete` needs no code: it is an unspellable mark, so the existing loop reports it once and keeps the text.)

- [ ] **Step 4: Run the package**

Run: `npx vitest run packages/markdown`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/markdown/src/from-doc.ts packages/markdown/src/from-doc.test.ts
git commit -m "feat(markdown): export drops pending suggest-insert text, keeps suggest-delete"
```

---

### Task 8: Paint — `<ins class="zsuggest">` and `<del class="zsuggest">`

**Files:**
- Modify: `packages/view-dom/src/render.ts` (`wrapMarks` ~line 104; `captureInline` ~line 580)
- Test: `packages/view-dom/src/render-suggest.test.ts` (new)

- [ ] **Step 1: Write the failing test**

```ts
// @vitest-environment jsdom
import { expect, test } from "vitest";
import { doc, marker, pid, text, applyOp, addMark } from "@zettel/model";
import { project } from "@zettel/projection";
import { captureInline } from "./render.js";

test("a suggest-insert run paints as <ins class=zsuggest>, a suggest-delete run as <del class=zsuggest> (spec §5)", () => {
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "the quick brown fox"));
  d = applyOp(d, { op: "mark", markOp: addMark(d, 5, 10, "suggest-delete", pid("bot", 50), "bot.99") });
  d = applyOp(d, { op: "mark", markOp: addMark(d, 11, 16, "suggest-insert", pid("bot", 51), "bot.99") });
  const block = project(d).children[0]!;
  if (block.kind !== "block") throw new Error("fixture");
  const el = document.createElement("p");
  captureInline(el, block);
  expect(el.querySelector("del.zsuggest")?.textContent).toBe("quick");
  expect(el.querySelector("ins.zsuggest")?.textContent).toBe("brown");
  expect(el.querySelectorAll("del").length).toBe(1); // the tombstone <del> (showDeleted) is a different, classless-of-zsuggest element
  expect(el.textContent).toBe("the quick brown fox");
});
```

- [ ] **Step 2: Run, watch it fail**

Run: `npx vitest run packages/view-dom/src/render-suggest.test.ts`
Expected: FAIL — `querySelector` returns null.

- [ ] **Step 3: Implement** — after `wrapMarks`:

```ts
// A PROPOSAL'S PAINT (docs/superpowers/specs/2026-09-02-suggested-edits-design.md §5). Valued
// marks (the value is the thread handle), so `wrapMarks`'s boolean table cannot carry them.
// <ins>/<del> are the semantic pair for "proposed to add / proposed to remove"; the class keeps
// them distinct from the showDeleted reading's tombstone <del> (which carries `del-author-*`).
const wrapSuggest = (core: Node, attrs: Attrs): Node => {
  let node = core;
  for (const [attr, tag] of [["suggest-insert", "ins"], ["suggest-delete", "del"]] as const) {
    if (typeof attrs[attr] === "string") {
      const w = document.createElement(tag);
      w.className = "zsuggest";
      w.appendChild(node);
      node = w;
    }
  }
  return node;
};
```
In `captureInline`, change `let inner = inl.kind === "text" ? wrapMarks(node, inl.attrs) : node;` to `let inner = inl.kind === "text" ? wrapSuggest(wrapMarks(node, inl.attrs), inl.attrs) : node;`.

- [ ] **Step 4: Run view-dom, the fence, typecheck**

Run: `npx vitest run packages/view-dom && npx vitest run scripts/whole-record-fence.test.ts && npx tsc -b packages/view-dom`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/view-dom/src/render.ts packages/view-dom/src/render-suggest.test.ts
git commit -m "feat(view-dom): paint suggest-insert/suggest-delete as ins/del.zsuggest"
```

---

### Task 9: Newsprint — the card, the buttons, the writer, the cache

**Files:**
- Modify: `tools/newsprint/web/threads.ts` (`translateClassification` ~line 337), `tools/newsprint/web/pane-view.tsx` (`ThreadActionOpts` ~line 76, `PaneThreadActions` ~line 125, `PaneContextView` ~line 215), `tools/newsprint/web/writes.ts` (`Writer` ~line 128, `createWriter` `rule` ~line 349), `tools/newsprint/web/main.ts` (`threadActionOpts` ~line 1072), `tools/newsprint/web/newsprint.css` (after `.zthread` ~line 2421)
- Test: `tools/newsprint/web/pane.test.ts`, `tools/newsprint/web/writes.test.ts`, `tools/newsprint/web/thread-cache.test.ts`

**Interfaces:**
- `ThreadActionOpts` gains `readonly onAccept?: (handle: string) => void; readonly onReject?: (handle: string) => void;`
- `Writer` gains `accept(handle: string): void; reject(handle: string): void;`

- [ ] **Step 1: Write the failing tests**

`pane.test.ts` (append; reuse its `paneEl`, `registerCommentIsland`, `Client`, `classify`, `PaneThreadActions`, `h`, `render`, `act`):

```ts
test("an open proposal's card shows the diff and Accept/Reject; a decided one shows the decision line (spec §5)", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "the quick brown fox")));
  const bot = new Client("cc/bot", base);
  const s = bot.suggest(1, 20, "the slow brown dog", "tighter", "suggest/mcp");
  const julian = new Client("julian", base, [s.file]);
  const view = classify(julian.doc).open.find((v) => v.thread.handle === s.handle)!;
  const el = paneEl();
  renderPane({ view, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  const header = el.querySelector("p.pane-proposal")!;
  expect(header.querySelectorAll("del").length).toBe(2);
  expect(header.querySelectorAll("ins").length).toBe(2);
  expect(header.textContent).toContain("quick"); expect(header.textContent).toContain("slow");

  const clicked: string[] = [];
  const opts: ThreadActionOpts = { onResolve: () => {}, onReopen: () => {}, onAccept: (h) => clicked.push(`accept:${h}`), onReject: (h) => clicked.push(`reject:${h}`) };
  const host = paneEl();
  act(() => { render(h(PaneThreadActions, { view, opts }), host); });
  (host.querySelector("[data-proposal-accept]") as HTMLButtonElement).click();
  (host.querySelector("[data-proposal-reject]") as HTMLButtonElement).click();
  expect(clicked).toEqual([`accept:${s.handle}`, `reject:${s.handle}`]);

  julian.acceptProposal(s.handle, "editor/accept");
  const decided = [...classify(julian.doc).open, ...classify(julian.doc).group].find((v) => v.thread.handle === s.handle)!;
  renderPane({ view: decided, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(el.querySelector("p.pane-proposal")).toBeNull();
  expect(el.querySelector("p.pane-proposal-decided")?.textContent).toBe("accepted by julian");
  act(() => { render(h(PaneThreadActions, { view: decided, opts }), host); });
  expect(host.querySelector("[data-proposal-accept]")).toBeNull();
});

test("a resolved-but-open proposal still shows its buttons (spec §3.7)", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "the quick brown fox")));
  const bot = new Client("cc/bot", base);
  const s = bot.suggest(1, 20, "the slow brown dog", undefined, "suggest/mcp");
  const julian = new Client("julian", base, [s.file]);
  julian.resolve(s.handle, "editor/resolve");
  const view = classify(julian.doc).group.find((v) => v.thread.handle === s.handle)!;
  const host = paneEl();
  act(() => { render(h(PaneThreadActions, { view, opts: { onResolve: () => {}, onReopen: () => {}, onAccept: () => {}, onReject: () => {} } }), host); });
  expect(host.querySelector("[data-proposal-accept]")).not.toBeNull();
});
```

`writes.test.ts` (append; mirror the file's own `rule` test for how `createWriter` is built with a real `Client` + editor + `post` spy):

```ts
test("Writer.accept and Writer.reject go through the shared builders at the editor doors and post the file", () => {
  // Same assembly as "minting a thread advances the editor's own allocator" above: a file-backed
  // seed, a mounted editor, a `post` spy. The suggestion arrives from a SECOND client (the agent)
  // and is folded into julian's client the way SSE delivery does -- `applyExternal` on a txn file.
  const client = seedRecord("the quick brown fox");
  const bot = new Client("cc/bot", serialize(client.doc));
  const s = bot.suggest(1, 20, "the slow brown dog", "tighter", "suggest/mcp");
  client.integrate([s.file]);
  const editor = mountSeeded(client);
  const posted: { name: string; json: string }[] = [];
  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: (f) => posted.push(f),
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    boundary: immediateBoundary(editor, client),
  });

  writer.accept(s.handle);
  expect(JSON.parse(posted.at(-1)!.json).meta.door).toBe("editor/accept");
  expect(materialize(client.doc).slice(1, 19)).toBe("the slow brown dog");
  expect(readThreads(client.doc).find((t) => t.handle === s.handle)!.proposal!.status).toBe("accepted");

  const bot2 = new Client("cc/bot", serialize(client.doc));
  const s2 = bot2.suggest(1, 19, "the slow brown cat", undefined, "suggest/mcp");
  client.integrate([s2.file]);
  writer.reject(s2.handle);
  expect(JSON.parse(posted.at(-1)!.json).meta.door).toBe("editor/reject");
  expect(materialize(client.doc).slice(1, 19)).toBe("the slow brown dog");
});
```
(`Client.integrate(files)` is the fold-a-peer-file method, client-core.ts ~line 673. Do not construct a second Client over the file list instead, because the writer's client must be the one that mounted the editor.)

`thread-cache.test.ts` (append; reuse its fixtures):

```ts
test("a pure text splice while a proposal is OPEN declines translation, so spans are re-read (spec §5, cache)", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const bot = new Client("cc/bot", base);
  const s = bot.suggest(1, 1 + PROSE.length, `NEW ${PROSE}`, undefined, "suggest/mcp");
  const { editor, editorHost, railEl } = mountDoc(bot.doc);
  try {
    const before = classify(editor.doc).open.find((v) => v.thread.handle === s.handle)!;
    expect(before.thread.proposal!.inserts[0]).toMatchObject({ from: 1, to: 5, text: "NEW " });

    // A pure insertion BEFORE the proposal: exactly the shape the cache translates for anchors.
    editor.dispatch(spliceAt(editor.doc, 1, 0, [text(pid("typing-before", 0), "xx")]), { select: { lo: 3, hi: 3 } });

    const after = classify(editor.doc).open.find((v) => v.thread.handle === s.handle)!;
    const fresh = readThreads(editor.doc).find((t) => t.handle === s.handle)!;
    expect(after.thread.proposal!.inserts[0]).toEqual(fresh.proposal!.inserts[0]); // { from: 3, to: 7, text: "NEW " }, never the stale 1..5
    expect(after.thread.proposal!.inserts[0]!.from).toBe(3);
  } finally {
    editor.destroy(); editorHost.remove(); railEl.remove();
  }
});
```

- [ ] **Step 2: Run, watch them fail**

Run: `npx vitest run tools/newsprint/web/pane.test.ts tools/newsprint/web/writes.test.ts tools/newsprint/web/thread-cache.test.ts`
Expected: FAIL — no `p.pane-proposal`, `writer.accept` not a function, stale span.

- [ ] **Step 3: Implement**

`threads.ts`, in `translateClassification`'s loop, first line inside `for`:
```ts
    // A proposal's spans are offsets this arithmetic does not model (spec §4): decline, full read.
    if (view.thread.proposal !== undefined && view.thread.proposal.status === "open") return null;
```

`pane-view.tsx`:
```tsx
export interface ThreadActionOpts {
  readonly onGoToAnchor?: (handle: string) => void;
  readonly onResolve: (handle: string) => void;
  readonly onReopen: (handle: string) => void;
  readonly onAgentWorkAction?: (seat: string) => void;
  readonly onAccept?: (handle: string) => void;
  readonly onReject?: (handle: string) => void;
}

const decisionLine = (p: NonNullable<ThreadView["thread"]["proposal"]>): string => {
  const by = `${p.status} by ${p.decidedBy ?? "?"}`;
  if (p.survives) return by;
  return p.status === "accepted" ? `${by}, but the accepted text was since removed` : `${by}, but the kept text was since removed`;
};

// THE PROPOSAL HEADER (spec §5): the diff, from the reading's live spans, in document order.
const ProposalHeader = ({ proposal }: { readonly proposal: NonNullable<ThreadView["thread"]["proposal"]> }) => {
  if (proposal.status !== "open") return <p className="pane-proposal-decided">{decisionLine(proposal)}</p>;
  const parts = [
    ...proposal.deletes.map((s) => ({ from: s.from, to: s.to, node: <del>{s.text}</del> })),
    ...proposal.inserts.map((s) => ({ from: s.from, to: s.to, node: <ins>{s.text}</ins> })),
  ].sort((a, b) => a.from - b.from);
  // A delete immediately followed by its insert reads joined ("quick" struck, "slow" underlined);
  // separate hunks are joined by an ellipsis, same as the CLI's `proposes:` line.
  return <p className="pane-proposal">{parts.map((p, i) => <span key={`${p.from}-${p.to}`}>{i > 0 && parts[i - 1]!.to < p.from ? " … " : null}{p.node}</span>)}</p>;
};
```
In `PaneThreadActions`, before the locate `IconButton`:
```tsx
  {view.thread.proposal?.status === "open" && opts.onAccept !== undefined && <button type="button" className="pane-proposal-accept" data-proposal-accept onClick={() => opts.onAccept?.(view.thread.handle)}>Accept</button>}
  {view.thread.proposal?.status === "open" && opts.onReject !== undefined && <button type="button" className="pane-proposal-reject" data-proposal-reject onClick={() => opts.onReject?.(view.thread.handle)}>Reject</button>}
```
In `PaneContextView`, right after `<PaneQuote … />`: `{view.thread.proposal !== undefined && <ProposalHeader proposal={view.thread.proposal} />}`.

`writes.ts`: add to `Writer`
```ts
  // SUGGESTED EDITS (spec §5): one transaction each, the shared builders, the editor doors.
  accept(handle: string): void;
  reject(handle: string): void;
```
and in `createWriter`, after `rule`:
```ts
    accept(handle) { ensureFlushed(); postAndApply(client.acceptProposal(handle, "editor/accept")); },
    reject(handle) { ensureFlushed(); postAndApply(client.rejectProposal(handle, "editor/reject")); },
```

`main.ts`, in `threadActionOpts`:
```ts
  onAccept: (handle: string) => {
    try { writer?.accept(handle); }
    catch (err) { if (!(err instanceof MintRefusedError) && !(err instanceof ProposalRefusedError)) throw err; reportRefusal(); }
  },
  onReject: (handle: string) => {
    try { writer?.reject(handle); }
    catch (err) { if (!(err instanceof MintRefusedError) && !(err instanceof ProposalRefusedError)) throw err; reportRefusal(); }
  },
```
Import `ProposalRefusedError` from `@zettel/marginalia`. (A liveness refusal from `commit` is a plain `Error`; let it throw as `onResolve` would — it is unreachable for the human seat in this repo and a real bug elsewhere.)

`newsprint.css`, after the `.zthread` block:
```css
/* SUGGESTED EDITS (spec §5): proposed words underlined, words to remove struck; one fixed style each. */
ins.zsuggest { text-decoration: underline; text-decoration-color: rgb(var(--accent-rgb) / 0.7); text-decoration-thickness: 2px; text-underline-offset: 0.3em; background: rgb(var(--accent-rgb) / 0.08); }
del.zsuggest { text-decoration: line-through; text-decoration-color: rgb(var(--working-rgb) / 0.7); text-decoration-thickness: 2px; background: rgb(var(--working-rgb) / 0.08); }
.pane-proposal { font-family: var(--font-prose, inherit); line-height: 1.5; }
.pane-proposal del { text-decoration: line-through; opacity: 0.7; }
.pane-proposal ins { text-decoration: underline; }
.pane-proposal-decided { opacity: 0.8; font-style: italic; }
.pane-proposal-accept, .pane-proposal-reject { font: inherit; padding: 0.15em 0.6em; border: 1px solid currentColor; border-radius: 4px; background: transparent; cursor: pointer; }
.pane-proposal-accept { color: rgb(var(--accent-rgb)); }
```
(Use `--working-rgb` / `--accent-rgb` because the existing `.zthread` rules already rely on both; if a var is missing in the dark block, add it beside them.)

- [ ] **Step 4: Run the newsprint suite, the fence, and build the bundle**

Run: `npx vitest run tools/newsprint && npx vitest run scripts/whole-record-fence.test.ts && node --import tsx tools/newsprint/web/build.mjs`
Expected: PASS, bundle builds.

- [ ] **Step 5: Commit**

```bash
git add tools/newsprint/web/threads.ts tools/newsprint/web/pane-view.tsx tools/newsprint/web/writes.ts tools/newsprint/web/main.ts tools/newsprint/web/newsprint.css tools/newsprint/web/pane.test.ts tools/newsprint/web/writes.test.ts tools/newsprint/web/thread-cache.test.ts
git commit -m "feat(newsprint): proposal card with Accept/Reject, writer doors, cache declines while open"
```

---

### Task 10: The browser gate (e2e)

**Files:**
- Create: `tools/newsprint/e2e/seed-suggestion.ts`, `tools/newsprint/e2e/suggested-edit.e2e.ts`

- [ ] **Step 1: Write the seed** (the exact shape of `seed-margin-question.ts`, calling `zettel_suggest`):

```ts
// tools/newsprint/e2e/seed-suggestion.ts -- suggested-edit.e2e.ts's seed step. `zettel_suggest`
// is MCP-layer only (spec §2.5), so this calls the REAL tool handler against the session's
// file-backed record, exactly as seed-margin-question.ts does for `zettel_ask`. Not `*.e2e.ts`.
import { registerCommentIsland } from "@zettel/island-comment";
import { zettelTools } from "../../zettel-cli/src/mcp-tools.ts";
import type { McpCtx } from "../../zettel-cli/src/mcp.ts";

registerCommentIsland();
const [, , dir, seat, handle, text, note] = process.argv;
if (dir === undefined || seat === undefined || handle === undefined || text === undefined) {
  console.error("usage: seed-suggestion.ts <dir> <seat> <blockHandle> <newText> [note]");
  process.exit(1);
}
const ctx: McpCtx = {
  list: () => [{ name: "r", dir, custody: "file" }],
  resolveDir: (name) => (name === "r" ? { name: "r", dir, custody: "file" } : null),
};
const tool = zettelTools(null).find((t) => t.name === "zettel_suggest");
if (tool === undefined) throw new Error("seed-suggestion: no zettel_suggest tool registered");
process.stdout.write(await tool.call({ record: "r", seat, handle, text, ...(note ? { note } : {}) }, ctx));
```

- [ ] **Step 2: Write the failing e2e** (copy `margin-question.e2e.ts`'s imports, `startSession`, `blockHandleFor`, `isolatedEnv` verbatim):

```ts
test("an agent's suggestion arrives, the card shows the diff, Accept lands it, and the CLI reads the same thing", async ({ page }) => {
  const s = await startSession();
  try {
    const appended = zettel(["--agent", "cc/asker", "append", s.rec, "the quick brown fox"], s.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);
    const handle = blockHandleFor(s.rec, s.home, "the quick brown fox");

    await page.goto(s.url);
    await waitUntilReady(page);

    // ARRIVAL over SSE: the proposal is seeded AFTER the page is open.
    const r = spawnSync("node", ["--import", TSX_LOADER, SEED_SCRIPT, s.rec, "cc/bot", handle, "the slow brown dog", "tighter"],
      { cwd: s.home, encoding: "utf8", env: isolatedEnv(s.home) });
    expect(r.status, r.stderr || r.stdout).toBe(0);
    const thread = (JSON.parse(r.stdout) as { thread: string }).thread;

    const editor = page.locator("#editor");
    await expect(editor.locator("ins.zsuggest")).toHaveCount(2);
    await expect(editor.locator("del.zsuggest")).toHaveCount(2);

    await openThreadFromComments(page, thread);
    const pane = page.locator("#pane");
    await expect(pane.locator("p.pane-proposal del")).toHaveCount(2);
    await expect(pane.locator("p.pane-proposal ins")).toHaveCount(2);
    await expect(pane).toContainText("tighter");
    const before = new Set(txnNames(s.rec));

    await page.locator("[data-proposal-accept]").click();

    await expect(editor.locator("ins.zsuggest")).toHaveCount(0);
    await expect(editor.locator("del.zsuggest")).toHaveCount(0);
    await expect(editor).toContainText("the slow brown dog");
    await expect(pane.locator("p.pane-proposal-decided")).toHaveText(`accepted by ${s.seat}`);
    await expect(pane.locator("[data-proposal-accept]")).toHaveCount(0);
    await expect.poll(() => txnNames(s.rec).length).toBeGreaterThan(before.size);
    expect(txnNames(s.rec).filter((f) => !before.has(f)).length).toBe(1);

    const read = zettel(["read", s.rec, "--comments"], s.home);
    expect(read.stdout).toContain(`proposes: accepted by ${s.seat}`);
    const body = zettel(["read", s.rec], s.home);
    expect(body.stdout).toContain("the slow brown dog");
    expect(body.stdout).not.toContain("{++");
  } finally { await s.stop(); }
});
```
`SEED_SCRIPT` = `join(HERE, "seed-suggestion.ts")`.

- [ ] **Step 3: Run it**

Run: `export ZETTEL_NO_BROWSER=1; npx playwright test tools/newsprint/e2e/suggested-edit.e2e.ts`
Expected: PASS. (Pre-start nothing; the harness owns the server. If the whole suite has pre-existing reds under many workers, that is known — run this file alone.)

- [ ] **Step 4: Commit**

```bash
git add tools/newsprint/e2e/seed-suggestion.ts tools/newsprint/e2e/suggested-edit.e2e.ts
git commit -m "test(newsprint e2e): an agent suggestion arrives over SSE, Accept lands it"
```

---

### Task 11: Version, changelog, full gates, review

**Files:**
- Modify: `tools/zettel-cli/package.json` (`"version": "0.69.0"`), `tools/zettel-cli/CHANGELOG.md`

- [ ] **Step 1: Bump and write the entry** — above `## 0.68.0`:

```markdown
## 0.69.0

- **Suggested edits.** Three MCP tools: `zettel_suggest {record, handle, text, note?, seat}` files a
  proposal against a block without deleting anything (the proposed words land marked
  `suggest-insert`, the words to remove stay marked `suggest-delete`, and a comment thread carries
  the decision); `zettel_accept` and `zettel_reject` decide it in one transaction from the deciding
  seat. Both decisions are bid-guarded like every delete. Retracting an open proposal is refused
  and points at reject.
- **`read` shows a pending proposal in place** as CriticMarkup — `{++proposed++}` and
  `{--to remove--}` — while `--json` block `text` stays the sequence and gains
  `proposals: [<thread handle>]`. `--comments` prints a `proposes:` line with the diff and its
  status, and says `text since removed` when a decision's text is gone.
- **Markdown export is the current text, never the proposed one:** pending insertions are dropped
  and reported through the skip sink.
- **`zettel_revise`'s liveness refusal now names `zettel_suggest`** as the way through.
- Spec: `docs/superpowers/specs/2026-09-02-suggested-edits-design.md`.
```

- [ ] **Step 2: Run every gate**

```bash
npx vitest run                                      # all packages + newsprint
node --import tsx --test tools/zettel-cli/test/*.test.ts 2>&1 | tail -5
node scripts/typecheck-all.mjs
export ZETTEL_NO_BROWSER=1; npx playwright test tools/newsprint/e2e/suggested-edit.e2e.ts
```
Expected: all green, `version.test.ts` included. Quote the counts in the commit message.

- [ ] **Step 3: Commit**

```bash
git add tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git commit -m "chore(cli): 0.69.0 — suggested edits"
```

- [ ] **Step 4: Whole-branch review, then the merge question** — invoke `superpowers:requesting-code-review` on the whole branch diff against `main` (this slice touches core packages, so the Newsprint-only shortcut does not apply), fix findings, then ask Julian the merge question in so many words before merging `cc/suggested-edits` into local `main` from the primary checkout. Nothing is pushed.
