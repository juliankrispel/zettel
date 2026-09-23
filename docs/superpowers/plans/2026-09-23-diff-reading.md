# Diff Reading Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A reading that shows what a named set of writes did to a record — removals struck in place, additions flagged — through the CLI, the MCP door, and (later, elsewhere) the browser.

**Architecture:** `packages/projection` already emits tombstones at their document position under `showDeleted`. This slice adds *scope* (a change set of `{agent, from, to}` counter ranges, which is exactly the identity of a set of txn files) and *insertion attribution*, exposes them as `diffReading(doc, changes)`, and threads them through the CLI's per-block reading path to `zettel read --changes` and `zettel_read {changes}`.

**Tech Stack:** TypeScript, vitest, `@zettel/model` / `@zettel/projection`, `tools/zettel-cli`.

**Spec:** `docs/superpowers/specs/2026-09-23-diff-reading-design.md`

## Global Constraints

- **The reading writes nothing and mints nothing.** No transaction, no receipt, no mark.
- **Empty change set ⇒ byte-identical to `project(doc)`.** Asserted by `JSON.stringify` equality, as `show-deleted.test.ts` does.
- **`packages/projection` imports `@zettel/model` and nothing else.** The change set type is defined structurally in projection; the CLI builds change sets from filenames using `rangeStart`/`rangeEnd` (packages/collaboration/src/txn-io.ts:145-146).
- **A diff reading backs a `render()`, never a `mount()`** — packages/view-dom/src/block-text.ts:98-121 is binding. This slice adds no browser surface at all.
- **`showDeleted` behaviour is untouched.** Every existing `show-deleted.test.ts` assertion stays green, unmodified.
- **CriticMarkup is proposed; wdiff is happened.** `{--…--}`/`{++…++}` are a pending suggestion (tools/zettel-cli/src/reading.ts:42-43); `[-…-]`/`{+…+}` are a landed change. Never one in the other's place.
- **`BlockReading.text` stays the live sequence.** Diff markup goes in `rendered` only — `text` is what `revise --old` quotes against (reading.ts:38-39), so markup there would break every named write.
- **`--changes`, never `--since`.** `zettel read --since <seq>` already ships (help.ts:191, since.ts:35) as a causal before/after reading, and `zettel_wait` takes a `since` cursor (mcp-wait.ts:56-68). The word is taken, twice.
- **Version + changelog in the same commit as the user-visible change.** CLI is at 0.168.0; this slice adds a flag and an MCP parameter, so it is a **minor** — 0.169.0 with a `CHANGELOG.md` entry under the copy guard.

---

### Task 1: The change set and its membership test

**Files:**
- Create: `packages/projection/src/change-set.ts`
- Test: `packages/projection/src/change-set.test.ts`

**Interfaces:**
- Consumes: `PositionId` from `@zettel/model`.
- Produces: `WriteRange`, `ChangeSet`, `membershipOf(changes: ChangeSet): (id: PositionId) => boolean`, `serializeChangeSet(changes: ChangeSet): string`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/projection/src/change-set.test.ts
import { expect, test } from "vitest";
import { pid } from "@zettel/model";
import { membershipOf, serializeChangeSet } from "./change-set.js";

test("a counter inside a named write is in the set; its neighbours are not", () => {
  const has = membershipOf({ writes: [{ agent: "alex", from: 12, to: 19 }] });
  expect(has(pid("alex", 11))).toBe(false);
  expect(has(pid("alex", 12))).toBe(true);  // `from` is inclusive
  expect(has(pid("alex", 19))).toBe(true);  // `to` is inclusive -- rangeEnd's own semantics
  expect(has(pid("alex", 20))).toBe(false);
});

test("the agent is part of the identity: same counters, different seat, not in the set", () => {
  const has = membershipOf({ writes: [{ agent: "alex", from: 12, to: 19 }] });
  expect(has(pid("nik", 15))).toBe(false);
});

test("an empty set contains nothing", () => {
  const has = membershipOf({ writes: [] });
  expect(has(pid("alex", 12))).toBe(false);
});

// Writes arrive in directory order, which is neither sorted nor disjoint.
test("unsorted, overlapping and adjacent ranges answer the same as one merged range", () => {
  const has = membershipOf({ writes: [
    { agent: "alex", from: 30, to: 39 },
    { agent: "alex", from: 12, to: 19 },
    { agent: "alex", from: 20, to: 29 }, // adjacent to both
  ] });
  for (let c = 12; c <= 39; c++) expect(has(pid("alex", c)), `counter ${c}`).toBe(true);
  expect(has(pid("alex", 11))).toBe(false);
  expect(has(pid("alex", 40))).toBe(false);
});

test("serialization is order-independent, so the memo key is stable", () => {
  const a = { writes: [{ agent: "alex", from: 12, to: 19 }, { agent: "nik", from: 4, to: 4 }] };
  const b = { writes: [{ agent: "nik", from: 4, to: 4 }, { agent: "alex", from: 12, to: 19 }] };
  expect(serializeChangeSet(a)).toBe(serializeChangeSet(b));
});
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `npx vitest run packages/projection/src/change-set.test.ts`
Expected: FAIL — `Cannot find module './change-set.js'`.

- [ ] **Step 3: Write the implementation**

```ts
// packages/projection/src/change-set.ts
//
// A CHANGE SET IS A SET OF WRITES, and a write's identity is the one the record already
// carries: an agent plus the counter range that batch consumed -- `julian.695-705.json`, the
// `{agent, range}` of its envelope (packages/collaboration/src/txn-io.ts:43). That range is the
// authoritative ledger of EVERY counter the batch spent -- runs, markOps, livenessIds, island
// seats alike (txn-io.ts:140-144) -- so membership of a PositionId is two integer comparisons,
// and no doc walk is needed to decide whether a position belongs to a write.
//
// Structural on purpose: this package depends on `@zettel/model` and nothing else, so the type
// is defined here and the txn-filename parsing stays with the callers that own filenames.
import type { PositionId } from "@zettel/model";

/** One write: every counter in `[from, to]`, inclusive at both ends, minted by `agent`. */
export interface WriteRange {
  readonly agent: string;
  readonly from: number;
  readonly to: number;
}

export interface ChangeSet { readonly writes: readonly WriteRange[] }

/**
 * A membership test over a change set: O(log k) per call, k = writes for that agent.
 *
 * Built ONCE per change set (sorted and merged up front) because the reading calls it per run
 * -- twice per run, for the run's own id and its livenessId -- and a linear scan per call would
 * make the reading O(runs x writes) on exactly the records that have many writes.
 */
export const membershipOf = (changes: ChangeSet): ((id: PositionId) => boolean) => {
  const byAgent = new Map<string, { from: number; to: number }[]>();
  for (const w of changes.writes) {
    const list = byAgent.get(w.agent) ?? [];
    list.push({ from: w.from, to: w.to });
    byAgent.set(w.agent, list);
  }
  for (const [agent, list] of byAgent) {
    list.sort((a, b) => a.from - b.from);
    const merged: { from: number; to: number }[] = [];
    for (const r of list) {
      const last = merged[merged.length - 1];
      // `r.from <= last.to + 1` merges ADJACENT ranges too (…19 then 20…): counters are
      // integers, so there is no position between them to distinguish the two answers.
      if (last && r.from <= last.to + 1) last.to = Math.max(last.to, r.to);
      else merged.push({ from: r.from, to: r.to });
    }
    byAgent.set(agent, merged);
  }
  return (id) => {
    const list = byAgent.get(id.agent);
    if (list === undefined) return false;
    let lo = 0, hi = list.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1, r = list[mid]!;
      if (id.counter < r.from) hi = mid - 1;
      else if (id.counter > r.to) lo = mid + 1;
      else return true;
    }
    return false;
  };
};

/** A stable key for memoizing a reading on its change set. Order-independent by construction. */
export const serializeChangeSet = (changes: ChangeSet): string =>
  changes.writes.map((w) => `${w.agent}:${w.from}-${w.to}`).sort().join(",");
```

- [ ] **Step 4: Run the tests and make sure they pass**

Run: `npx vitest run packages/projection/src/change-set.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/projection/src/change-set.ts packages/projection/src/change-set.test.ts
git commit -m "projection: a change set is a set of writes, with O(log k) membership"
```

---

### Task 2: `diffReading` — tombstones scoped to the named writes

**Files:**
- Modify: `packages/projection/src/segment.ts:69-120` (`ProjectOpts`, the `r.deleted` arm)
- Create: `packages/projection/src/diff-reading.ts`
- Modify: `packages/projection/src/index.ts` (exports)
- Test: `packages/projection/src/diff-reading.test.ts`

**Interfaces:**
- Consumes: `membershipOf`, `ChangeSet` (Task 1); `segment`, `ProjectOpts`.
- Produces: `diffReading(doc, changes, decorations?): ProjTree`; `ProjectOpts.changes?: ChangeSet`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/projection/src/diff-reading.test.ts
import { expect, test } from "vitest";
import { pid, text, marker, doc, applyOp, type Doc } from "@zettel/model";
import { project } from "./project.js";
import { diffReading } from "./diff-reading.js";
import { rootBlocks, type TextNode } from "./tree.js";

// "one two three"; alex (counters 100-109) deletes "two", nik (counters 200-209) deletes "three".
const twoDeleters = (): Doc => {
  const d0 = doc(
    marker(pid("m", 0), "paragraph"),
    text(pid("A", 10), "one"),
    text(pid("X", 20), "two"),
    text(pid("C", 30), "three"),
  );
  const d1 = applyOp(d0, { op: "splice", deleteIds: [pid("X", 20), pid("X", 21), pid("X", 22)], livenessId: pid("alex", 100) });
  return applyOp(d1, { op: "splice", deleteIds: [pid("C", 30), pid("C", 31), pid("C", 32), pid("C", 33), pid("C", 34)], livenessId: pid("nik", 200) });
};

const inline = (t: ReturnType<typeof project>) =>
  rootBlocks(t).flatMap((b) => b.inline).filter((n): n is TextNode => n.kind === "text");

test("an empty change set reads byte-identically to the live projection", () => {
  const d = twoDeleters();
  expect(JSON.stringify(diffReading(d, { writes: [] }))).toBe(JSON.stringify(project(d)));
});

test("only the deletion made by a named write is shown; the other stays invisible", () => {
  const d = twoDeleters();
  const nodes = inline(diffReading(d, { writes: [{ agent: "alex", from: 100, to: 109 }] }));

  expect(nodes.map((n) => n.text)).toEqual(["one", "two"]); // "three" absent: nik is not in the set
  expect(nodes[1]!.attrs).toEqual({ deleted: true, deletedBy: "alex" });
  expect(nodes[0]!.attrs).toEqual({});
});

test("showDeleted stays unscoped and unchanged", () => {
  const d = twoDeleters();
  expect(inline(project(d, undefined, { showDeleted: true })).map((n) => n.text)).toEqual(["one", "two", "three"]);
});
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `npx vitest run packages/projection/src/diff-reading.test.ts`
Expected: FAIL — `Cannot find module './diff-reading.js'`.

- [ ] **Step 3: Write the implementation**

In `packages/projection/src/segment.ts`, extend the options and the tombstone arm. Replace the `ProjectOpts` declaration:

```ts
export interface ProjectOpts {
  readonly showDeleted?: boolean;
  /**
   * A DIFF READING: emit only the tombstones whose deleter falls inside these writes, and flag
   * live text minted by them. `showDeleted` is the unscoped special case and is unaffected.
   */
  readonly changes?: ChangeSet;
}
```

and in the `r.deleted === true` arm, replace the `showDeleted` condition with:

```ts
      // A tombstone is shown when `showDeleted` asks for all of them, or when a change set
      // names the write that removed it. `livenessId` is the DELETER (ADR 006) -- the question
      // "did these writes remove this text" is a question about the deleter, never the author.
      const named = opts?.changes !== undefined && r.livenessId !== undefined && inSet(r.livenessId);
      if ((opts?.showDeleted === true || named) && r.kind === "text") {
```

with `inSet` built once at the top of `segment`, beside `marks`:

```ts
  // Built ONCE per segmentation, never per run (Task 1's header states the cost argument).
  const inSet = opts?.changes === undefined ? () => false : membershipOf(opts.changes);
```

Then the named entry point:

```ts
// packages/projection/src/diff-reading.ts
//
// THE DIFF READING: what a NAMED SET OF WRITES did to this record -- removals shown in place,
// additions flagged, everything else exactly as the live reading has it.
//
// READ-ONLY, and that is structural, not stylistic. A DOM built from this reading contains
// characters that occupy NO model position (a tombstone advances no live offset, segment.ts:111),
// so `blockTextOf` and `blockModelTextOf` would disagree over it by construction and an inverter
// diffing them would read the disagreement as a real edit. packages/view-dom/src/block-text.ts:98-121
// writes that boundary down in full. This backs a `render()`; it must never back a `mount()`.
import type { Doc } from "@zettel/model";
import type { ProjTree } from "./tree.js";
import type { Decoration } from "./segment.js";
import type { ChangeSet } from "./change-set.js";
import { project } from "./project.js";

export const diffReading = (doc: Doc, changes: ChangeSet, decorations?: readonly Decoration[]): ProjTree =>
  project(doc, decorations, { changes });
```

and export from `packages/projection/src/index.ts`:

```ts
export { diffReading } from "./diff-reading.js";
export type { ChangeSet, WriteRange } from "./change-set.js";
export { membershipOf, serializeChangeSet } from "./change-set.js";
```

- [ ] **Step 4: Run the tests and make sure they pass**

Run: `npx vitest run packages/projection/src/diff-reading.test.ts packages/projection/src/show-deleted.test.ts`
Expected: PASS — the three new tests, and every existing `show-deleted` test still green **without edits to that file**.

- [ ] **Step 5: Commit**

```bash
git add packages/projection/src/diff-reading.ts packages/projection/src/diff-reading.test.ts packages/projection/src/segment.ts packages/projection/src/index.ts
git commit -m "projection: diffReading shows only the tombstones a named write left"
```

---

### Task 3: Insertion attribution

**Files:**
- Modify: `packages/projection/src/segment.ts:157-164` (the live text loop)
- Test: `packages/projection/src/diff-reading.test.ts` (append)

**Interfaces:**
- Produces: live `TextNode`s carrying `{ inserted: true, insertedBy }` when their position is in the set.

- [ ] **Step 1: Write the failing test**

```ts
// append to packages/projection/src/diff-reading.test.ts

// PER-CHARACTER, not per-run: `apply()` coalesces adjacent runs, so one run's characters can
// come from two different batches. Testing per-run would pass on a fixture built op-by-op and
// fail on the same record after a serialize/load round trip.
test("live text minted by a named write is flagged, character-exactly", () => {
  const d = doc(
    marker(pid("m", 0), "paragraph"),
    text(pid("alex", 12), "new"),   // counters 12,13,14 -- inside
    text(pid("alex", 40), "old"),   // counters 40,41,42 -- outside
  );
  const nodes = inline(diffReading(d, { writes: [{ agent: "alex", from: 12, to: 19 }] }));

  expect(nodes.map((n) => n.text)).toEqual(["new", "old"]);
  expect(nodes[0]!.attrs).toEqual({ inserted: true, insertedBy: "alex" });
  expect(nodes[1]!.attrs).toEqual({});
});

test("a run straddling the boundary splits at the character the write stopped at", () => {
  const d = doc(marker(pid("m", 0), "paragraph"), text(pid("alex", 18), "abcd")); // 18,19 in; 20,21 out
  const nodes = inline(diffReading(d, { writes: [{ agent: "alex", from: 12, to: 19 }] }));

  expect(nodes.map((n) => n.text)).toEqual(["ab", "cd"]);
  expect(nodes[0]!.attrs).toEqual({ inserted: true, insertedBy: "alex" });
  expect(nodes[1]!.attrs).toEqual({});
});
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `npx vitest run packages/projection/src/diff-reading.test.ts`
Expected: FAIL — both new tests: received `{}` for node 0's attrs, and `["abcd"]` for the straddle.

- [ ] **Step 3: Write the implementation**

In `segment.ts`, replace the live text loop body:

```ts
    // text: one inline item per character (pre-seam-merge)
    for (let i = 0; i < r.text.length; i++) {
      const ch = r.text[i]!, off = offset++;
      const base = marks.attrsAt(off);
      const cls = classAt(off);
      const a = cls === undefined ? base : { ...base, class: cls };
      // A DIFF READING flags the characters a named write minted. Per character, because
      // `apply()` coalesces adjacent runs: one TextRun's characters can belong to two batches
      // (see the run-coalescing provenance note in `canonicalizeTxn`). `mergeInline` folds the
      // equal-attrs neighbours back into one node afterwards, so the cost is the same and the
      // split lands exactly where the write stopped.
      const charId = { agent: r.startId.agent, counter: r.startId.counter + i };
      const flagged = opts?.changes !== undefined && inSet(charId)
        ? { ...a, inserted: true, insertedBy: r.startId.agent }
        : a;
      items.push({ kind: "inline", node: { kind: "text", text: ch, attrs: flagged } });
    }
```

- [ ] **Step 4: Run the tests and make sure they pass**

Run: `npx vitest run packages/projection/src/`
Expected: PASS — the whole projection suite, including `projector.test.ts` and `segment.test.ts` (the live path is untouched when `changes` is absent).

- [ ] **Step 5: Commit**

```bash
git add packages/projection/src/segment.ts packages/projection/src/diff-reading.test.ts
git commit -m "projection: flag live text a named write minted, character-exactly"
```

---

### Task 4: Born and buried inside the same set

**Files:**
- Modify: `packages/projection/src/segment.ts` (the tombstone arm)
- Test: `packages/projection/src/diff-reading.test.ts` (append)

- [ ] **Step 1: Write the failing test**

```ts
// append to packages/projection/src/diff-reading.test.ts

// THE RULE A READER COULD NOT GUESS: text that arrived and left inside the window the reader is
// asking about was never live for them. Showing it struck through reports a keystroke, not a
// change.
test("text inserted and deleted within the same change set is emitted by neither arm", () => {
  const d0 = doc(marker(pid("m", 0), "paragraph"), text(pid("alex", 12), "gone"), text(pid("C", 40), "kept"));
  const d1 = applyOp(d0, {
    op: "splice",
    deleteIds: [pid("alex", 12), pid("alex", 13), pid("alex", 14), pid("alex", 15)],
    livenessId: pid("alex", 16),
  });
  const nodes = inline(diffReading(d1, { writes: [{ agent: "alex", from: 12, to: 19 }] }));

  expect(nodes.map((n) => n.text)).toEqual(["kept"]);
  expect(nodes[0]!.attrs).toEqual({});
});

// The companion case, and a KNOWN GAP rather than a rule: inserted inside the set, removed by a
// write outside it. It is not live, and its deleter is not named, so it is invisible. Pinned so
// the day someone changes it, they change it deliberately.
test("text a later, unnamed write removed is invisible (known gap, v1)", () => {
  const d0 = doc(marker(pid("m", 0), "paragraph"), text(pid("alex", 12), "gone"), text(pid("C", 40), "kept"));
  const d1 = applyOp(d0, {
    op: "splice",
    deleteIds: [pid("alex", 12), pid("alex", 13), pid("alex", 14), pid("alex", 15)],
    livenessId: pid("nik", 200),
  });
  const nodes = inline(diffReading(d1, { writes: [{ agent: "alex", from: 12, to: 19 }] }));

  expect(nodes.map((n) => n.text)).toEqual(["kept"]);
});
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `npx vitest run packages/projection/src/diff-reading.test.ts`
Expected: FAIL on the first test only — received `["gone", "kept"]`, with `gone` struck. The second passes already; it is a pin, not a change.

- [ ] **Step 3: Write the implementation**

In the tombstone arm, skip a run whose own birth is also inside the set:

```ts
      // BORN AND BURIED inside the same set: the reader never saw this text live, so neither arm
      // claims it. Tested per FIRST CHARACTER, which is the only position a wholly-deleted run
      // can be identified by here; a run split across the boundary is split by the store before
      // this point, because a splice's deleteIds address characters.
      const bornHere = r.kind === "text" && inSet(r.startId);
      const named = opts?.changes !== undefined && r.livenessId !== undefined && inSet(r.livenessId) && !bornHere;
```

- [ ] **Step 4: Run the tests and make sure they pass**

Run: `npx vitest run packages/projection/src/`
Expected: PASS — whole suite.

- [ ] **Step 5: Commit**

```bash
git add packages/projection/src/segment.ts packages/projection/src/diff-reading.test.ts
git commit -m "projection: text born and buried inside one change set stays invisible"
```

---

### Task 5: Memoization and the cost gate

**Files:**
- Modify: `packages/projection/src/diff-reading.ts`
- Test: `packages/projection/src/diff-reading-scaling.test.ts`

**Interfaces:**
- Produces: `diffReading` memoized on `(doc.store, serializeChangeSet(changes))`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/projection/src/diff-reading-scaling.test.ts
//
// SCALING GATE (ADR 022's rule: pin a COUNT, never wall time). The reading must cost one pass
// over the runs regardless of how many writes the change set names -- a linear membership scan
// would make it O(runs x writes), which is worst exactly on the records that have most history.
//
// What is counted: runs yielded by `store.runs()`, the walk `segment` makes. The bound is stated
// in terms of RUNS ONLY -- if the count grows with `writes`, the per-run scan is back.
import { expect, test } from "vitest";
import { pid, text, marker, doc, type Doc, type RunStore } from "@zettel/model";
import { diffReading } from "./diff-reading.js";
import type { ChangeSet } from "./change-set.js";

const countingDoc = (d: Doc): { doc: Doc; runs: () => number } => {
  let n = 0;
  const inner = d.store.runs.bind(d.store);
  const store: RunStore = { ...d.store, runs: () => { n++; return inner(); } };
  return { doc: { ...d, store }, runs: () => n };
};

const fixture = (): Doc => doc(marker(pid("m", 0), "paragraph"), text(pid("alex", 12), "hello world"));
const writes = (k: number): ChangeSet =>
  ({ writes: Array.from({ length: k }, (_, i) => ({ agent: `seat${i}`, from: i * 10, to: i * 10 + 9 })) });

test("the walk does not grow with the number of writes named", () => {
  const counts = [1, 64, 1024].map((k) => {
    const c = countingDoc(fixture());
    diffReading(c.doc, writes(k));
    return c.runs();
  });
  expect(counts[1]).toBe(counts[0]);
  expect(counts[2]).toBe(counts[0]);
});

test("the same doc and the same change set are read once", () => {
  const c = countingDoc(fixture());
  const changes = writes(4);
  diffReading(c.doc, changes);
  const after = c.runs();
  diffReading(c.doc, { writes: [...changes.writes].reverse() }); // same set, different order
  expect(c.runs()).toBe(after);
});
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `npx vitest run packages/projection/src/diff-reading-scaling.test.ts`
Expected: the first test PASSES (Task 1 already made membership O(log k)); the second FAILS — no memo yet, so the walk runs twice.

- [ ] **Step 3: Write the implementation**

```ts
// in packages/projection/src/diff-reading.ts, replacing the one-line body
const memo = new WeakMap<object, Map<string, ProjTree>>();

export const diffReading = (doc: Doc, changes: ChangeSet, decorations?: readonly Decoration[]): ProjTree => {
  // Decorations are caller state and change per keystroke in a live surface; memoizing across
  // them would serve a stale reading. Only the undecorated reading is cached -- which is the one
  // the CLI and the MCP ask for, and the only one asked for repeatedly.
  if (decorations !== undefined) return project(doc, decorations, { changes });
  const key = serializeChangeSet(changes);
  const perDoc = memo.get(doc.store) ?? new Map<string, ProjTree>();
  const hit = perDoc.get(key);
  if (hit !== undefined) return hit;
  const tree = project(doc, undefined, { changes });
  perDoc.set(key, tree);
  memo.set(doc.store, perDoc);
  return tree;
};
```

- [ ] **Step 4: Run the tests and make sure they pass**

Run: `npx vitest run packages/projection/src/`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/projection/src/diff-reading.ts packages/projection/src/diff-reading-scaling.test.ts
git commit -m "projection: memoize the diff reading, and gate its walk against write count"
```

---

### Task 6: The CLI's per-block reading carries the diff

**Files:**
- Modify: `packages/projection/src/block-reading.ts:11,40` (`readBlockProjection` takes opts)
- Modify: `tools/zettel-cli/src/reading.ts:40-46` (`wdiffOf` beside `criticOf`), `:232-251` (`scopedBodyRow`, `bodyReadings`)
- Test: `tools/zettel-cli/test/diff-reading.test.ts`

**Interfaces:**
- Consumes: `ChangeSet` from `@zettel/projection`.
- Produces: `bodyReadings(doc, changes?)` whose `rendered` carries `[-…-]`/`{+…+}` and whose `text` does not.

- [ ] **Step 1: Write the failing test**

```ts
// tools/zettel-cli/test/diff-reading.test.ts
import { expect, test } from "vitest";
import { pid, text, marker, doc, applyOp } from "@zettel/model";
import { bodyReadings } from "../src/reading.ts";

const record = () => {
  const d0 = doc(marker(pid("m", 0), "paragraph"), text(pid("C", 40), "keep "), text(pid("X", 20), "old"), text(pid("alex", 12), " new"));
  return applyOp(d0, { op: "splice", deleteIds: [pid("X", 20), pid("X", 21), pid("X", 22)], livenessId: pid("alex", 18) });
};
const changes = { writes: [{ agent: "alex", from: 12, to: 19 }] };

test("rendered carries wdiff: removals struck in place, additions flagged", () => {
  const [row] = bodyReadings(record(), changes);
  expect(row!.rendered).toBe("keep [-old-]{+ new+}");
});

// `text` is what `revise --old` quotes against (reading.ts:38-39). Markup there would move every
// named write by the width of the markup, silently.
test("text stays the live sequence, with no markup in it", () => {
  const [row] = bodyReadings(record(), changes);
  expect(row!.text).toBe("keep  new");
});

test("without a change set the reading is exactly what it is today", () => {
  const [withOut] = bodyReadings(record());
  expect(withOut!.rendered).toBe("keep  new");
});
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `npx vitest run tools/zettel-cli/test/diff-reading.test.ts`
Expected: FAIL — `bodyReadings` takes one argument; `rendered` has no markers.

- [ ] **Step 3: Write the implementation**

`readBlockProjection` already receives the block's tombstones: `blockContent` pushes deleted runs into `runs` before skipping them (packages/model/src/block-reading.ts:29-30). Thread the options through:

```ts
// packages/projection/src/block-reading.ts
export const readBlockProjection = (doc: Doc, id: PositionId, opts?: ProjectOpts): { block: BlockNode; width: number } | null => {
  …
  const items = segment(marked, undefined, opts).items;
```

Then in `tools/zettel-cli/src/reading.ts`, a sibling of `criticOf`:

```ts
// WDIFF FOR WHAT HAPPENED (spec: "CriticMarkup is proposed, wdiff is happened"). `criticOf`
// above renders a PENDING suggestion; this renders a LANDED change. The two never share a
// delimiter, so a reader (or a script) can always tell a proposal from history.
const wdiffOf = (node: BlockNode["inline"][number]): string => {
  if (node.kind !== "text") return displayOf(node);
  if (node.attrs["deleted"] === true) return `[-${node.text}-]`;
  if (node.attrs["inserted"] === true) return `{+${node.text}+}`;
  return criticOf(node);
};
const wdiffText = (block: BlockNode): string => block.inline.map(wdiffOf).join("");
```

`inlineText` (which feeds `text`) already uses `displayOf` per node, so deleted nodes would leak into `text`. Filter them there, in one place:

```ts
// A tombstone occupies no live position, so it is not part of the sequence `--old` quotes
// against. `rendered` shows it; `text` cannot contain it.
const inlineText = (block: BlockNode): string =>
  block.inline.filter((n) => !(n.kind === "text" && n.attrs["deleted"] === true)).map(displayOf).join("");
```

Then thread the change set through the two reading entry points, keeping the memo keyed by it:

```ts
const scopedBodyRow = (doc: Doc, layout: BodyLayout, changes?: ChangeSet): BlockReading | null => {
  const key = serializePositionId(layout.id);
  const suffix = changes === undefined ? "" : `:${serializeChangeSet(changes)}`;
  const row = scopedReading(doc, `cli:body-row:${key}${suffix}`, [`block:${key}`, ...bodyScopes(doc)], () => {
    const projected = readBlockProjection(doc, layout.id, changes === undefined ? undefined : { changes });
    …

export const bodyReadings = (doc: Doc, changes?: ChangeSet): readonly BlockReading[] => {
  // The memo holds the UNDIFFED reading only: it is the one read repeatedly (every keystroke
  // path goes through it), while a diff reading is asked for once per command.
  if (changes !== undefined) {
    return bodyLayout(doc).flatMap((l) => { const r = scopedBodyRow(doc, l, changes); return r ? [r] : []; });
  }
  …unchanged…
```

and have `rowOfBlock` fill `rendered` from `wdiffText` when any node carries a diff attribute, `criticText` otherwise.

- [ ] **Step 4: Run the tests and make sure they pass**

Run: `npx vitest run tools/zettel-cli/test/diff-reading.test.ts tools/zettel-cli/test/reading*.test.ts && npx vitest run packages/projection/src/`
Expected: PASS, including every existing reading test unmodified.

- [ ] **Step 5: Commit**

```bash
git add packages/projection/src/block-reading.ts tools/zettel-cli/src/reading.ts tools/zettel-cli/test/diff-reading.test.ts
git commit -m "cli: the body reading can carry wdiff for a named set of writes"
```

---

### Task 7: `zettel read --changes`

**Files:**
- Modify: `tools/zettel-cli/src/args.ts:228` (flag list), `tools/zettel-cli/src/index.ts:185-275` (the read verb), `tools/zettel-cli/src/help.ts:191,209`
- Modify: `tools/zettel-cli/package.json`, `tools/zettel-cli/CHANGELOG.md`
- Test: `tools/zettel-cli/test/diff-reading.test.ts` (append), `tools/zettel-cli/test/version.test.ts` (already gates the pair)

**Interfaces:**
- Consumes: `bodyReadings(doc, changes)` (Task 6); `rangeStart`/`rangeEnd` from `@zettel/collaboration`.
- Produces: `changeSetFromNames(names: readonly string[], txns): ChangeSet`, exported from `tools/zettel-cli/src/change-set-args.ts`.

- [ ] **Step 1: Write the failing test**

```ts
// append to tools/zettel-cli/test/diff-reading.test.ts
import { changeSetFromNames } from "../src/change-set-args.ts";

const txns = [{ name: "alex.12-19.json" }, { name: "nik.4.json" }] as const;

test("a write is named the way the record names it: seat and range", () => {
  expect(changeSetFromNames(["alex.12-19"], txns)).toEqual({ writes: [{ agent: "alex", from: 12, to: 19 }] });
});

test("a single-counter write needs no range token", () => {
  expect(changeSetFromNames(["nik.4"], txns)).toEqual({ writes: [{ agent: "nik", from: 4, to: 4 }] });
});

test("the .json suffix is accepted, because that is what a shell tab-completes", () => {
  expect(changeSetFromNames(["alex.12-19.json"], txns)).toEqual({ writes: [{ agent: "alex", from: 12, to: 19 }] });
});

// A TYPO MUST NOT READ AS "NOTHING CHANGED". An unknown write is indistinguishable, in the
// output, from a write that did nothing -- so it refuses instead, naming what it could not find.
test("a name no txn file carries is refused, not silently empty", () => {
  expect(() => changeSetFromNames(["alex.99-100"], txns)).toThrow(/alex\.99-100/);
});
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `npx vitest run tools/zettel-cli/test/diff-reading.test.ts`
Expected: FAIL — `Cannot find module '../src/change-set-args.ts'`.

- [ ] **Step 3: Write the implementation**

```ts
// tools/zettel-cli/src/change-set-args.ts
//
// `--changes alex.12-19` names a WRITE, spelled the way the record spells it: the txn filename,
// with or without its `.json`. Not `--since`: that word is taken twice already -- `read --since
// <seq>` is a causal before/after reading (since.ts), and `zettel_wait`'s `since` is an opaque
// cursor (mcp-wait.ts:56-68). A cursor answers "what moved after this point"; this answers "what
// did these writes do".
import { rangeStart, rangeEnd } from "@zettel/collaboration";
import type { ChangeSet, WriteRange } from "@zettel/projection";

export const changeSetFromNames = (
  names: readonly string[], txns: readonly { readonly name: string }[],
): ChangeSet => {
  const known = new Set(txns.map((t) => t.name.replace(/\.json$/, "")));
  const writes: WriteRange[] = [];
  for (const raw of names) {
    const name = raw.replace(/\.json$/, "");
    if (!known.has(name)) {
      throw new Error(
        `read --changes: this record has no write named ${JSON.stringify(name)}. ` +
        `Names are <seat>.<counter-range>, as the txn files are named; 'zettel read <dir> --since <seq>' lists what moved.`,
      );
    }
    const dot = name.lastIndexOf(".");
    const agent = name.slice(0, dot), range = name.slice(dot + 1);
    writes.push({ agent, from: rangeStart(range), to: rangeEnd(range) });
  }
  return { writes };
};
```

In `args.ts:228`, `--changes` takes a value and repeats, so it joins the value-taking options rather than the boolean `flags` list. In `index.ts`'s read verb, after the `--unanswered` block and before `scope.since`:

```ts
  if (changeNames.length > 0) {
    // Each of these is its own reading, and a combination would have to invent a precedence
    // nobody specified -- the same refusal shape `--since` and `--unanswered` already use.
    for (const other of ["markdown", "comments", "show-deleted", "handles", "marks"]) {
      if (flags.has(other)) throw new Error(`read --changes: it is its own reading; remove --${other}`);
    }
    if (scope.since !== null) {
      throw new Error("read --changes: --since reads a watermark, --changes reads named writes; choose one");
    }
    const { txns } = readDir(dir);
    const c = clientFor(dir, resolveSeat(dir, ARGV_AGENT)?.seat ?? "anonymous/read");
    console.log(renderBody(bodyReadings(c.doc, changeSetFromNames(changeNames, txns)), { handles: true, authors: true }));
    return;
  }
```

Help text (`help.ts:191` usage line, plus the body at `:209`):

```
zettel read <dir> [--markdown] … [--changes <seat.range>]…

--changes <seat.range> reads what those writes DID: removals struck in place as [-…-],
additions as {+…+}. Repeatable. Not --since, which reads a watermark.
CriticMarkup is proposed, wdiff is happened: {--…--}/{++…++} are a suggestion awaiting a
decision, [-…-]/{+…+} are an edit that has already landed.
```

- [ ] **Step 4: Run the tests and make sure they pass**

Run: `npx vitest run tools/zettel-cli/test/diff-reading.test.ts tools/zettel-cli/test/help.test.ts tools/zettel-cli/test/version.test.ts`
Expected: PASS.

- [ ] **Step 5: Bump and write the changelog entry**

`tools/zettel-cli/package.json` → `0.169.0`. `CHANGELOG.md`, newest entry, under the copy guard — what the reader can now do, in the names they see:

```markdown
## 0.169.0

- `zettel read <dir> --changes alex.12-19` shows what those writes did to the record:
  text they removed struck in place as `[-…-]`, text they added as `{+…+}`. Repeat the flag
  to read several writes together.
- Pending suggestions keep CriticMarkup (`{--…--}` / `{++…++}`), so a proposal awaiting a
  decision never looks like an edit that already landed.
```

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/change-set-args.ts tools/zettel-cli/src/index.ts tools/zettel-cli/src/args.ts tools/zettel-cli/src/help.ts tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md tools/zettel-cli/test/diff-reading.test.ts
git commit -m "cli: zettel read --changes reads what a named set of writes did"
```

---

### Task 8: The JSON shape and the MCP door

**Files:**
- Modify: `tools/zettel-cli/src/reading.ts` (`renderBodyJson` / `structuredBody` spans), `tools/zettel-cli/src/mcp-tools.ts:713-740`
- Test: `tools/zettel-cli/test/diff-reading.test.ts` (append), `tools/zettel-cli/test/mcp-tools.test.ts` (append)

**Interfaces:**
- Produces: per-block `changes` spans, identical in `read --changes --json` and `zettel_read {changes}`.

- [ ] **Step 1: Write the failing test**

```ts
// append to tools/zettel-cli/test/diff-reading.test.ts

// AN INSERTION IS A RANGE; A REMOVAL IS A POINT PLUS ITS WORDS. A tombstone consumes no live
// offset (segment.ts:111), so there is no {from,to} in the live reading to name it with, and
// inventing one would hand every consumer positions the model does not have.
test("the JSON shape names insertions by range and removals by point", () => {
  const [row] = bodyReadings(record(), changes);
  expect(row!.changes).toEqual([
    { kind: "deleted", at: 5, text: "old", seat: "alex" },
    { kind: "inserted", from: 5, to: 9, seat: "alex" },
  ]);
});

// THE TWO SYNTAXES STAY APART (spec gate 8). Asserted as one exact string, not two `toContain`s:
// a pair of contains would pass on a reading that printed the landed removal in CriticMarkup and
// the proposal in wdiff -- the exact confusion this gate exists to catch.
test("a pending suggestion and a landed change print in their own syntaxes, in one reading", () => {
  // "keep old new" where alex.12-19 deleted "old" and added " new", and a pending suggestion
  // proposes deleting "keep".
  const [row] = bodyReadings(bothRecord(), changes);
  expect(row!.rendered).toBe("{--keep--} [-old-]{+ new+}");
});
```

Build `bothRecord()` in this file from Task 6's `record()` plus one `suggest-delete` mark over
"keep", following the mark-building fixture in `tools/zettel-cli/test/suggested-edits.test.ts`.
`wdiffOf` falls through to `criticOf` for any node carrying neither diff attribute, which is what
makes one reading able to print both.

- [ ] **Step 2: Run it to make sure it fails**

Run: `npx vitest run tools/zettel-cli/test/diff-reading.test.ts`
Expected: FAIL — `row.changes` is `undefined`.

- [ ] **Step 3: Write the implementation**

Add `changes?` to `BlockReading` (the shape the spec fixes), fill it in `rowOfBlock` by walking `block.inline` while tracking the live offset — deleted nodes advance nothing and contribute `{kind:"deleted", at, text, seat}`; runs carrying `inserted` contribute `{kind:"inserted", from, to, seat}` and advance. Then give `zettel_read` the parameter:

```ts
        changes: { type: "array", items: { type: "string" },
          description: "Read what these writes did, each named <seat>.<counter-range> as the record names them: removals shown in place, additions flagged. Pending suggestions stay in CriticMarkup ({--…--}/{++…++}); landed changes read as wdiff ([-…-]/{+…+})." },
```

and in its `call`, when `changes` is present, build the set with `changeSetFromNames` and pass it to `bodyReadings` / `structuredBody`, so the JSON arm returns the same `changes` spans the CLI's `--json` prints.

- [ ] **Step 4: Run the tests and make sure they pass**

Run: `npx vitest run tools/zettel-cli/test/diff-reading.test.ts tools/zettel-cli/test/mcp-tools.test.ts tools/zettel-cli/test/mcp-structured.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/src/reading.ts tools/zettel-cli/src/mcp-tools.ts tools/zettel-cli/test/diff-reading.test.ts tools/zettel-cli/test/mcp-tools.test.ts
git commit -m "cli+mcp: one diff shape for both doors"
```

---

## Verification before the merge question

- [ ] `npx vitest run packages/projection/src/` — whole projection suite, `show-deleted.test.ts` unmodified.
- [ ] `npx vitest run tools/zettel-cli/` — whole CLI suite; compare failures against `main` before claiming a regression (a baseline must match the blast radius).
- [ ] `npx tsc -b` across the touched packages.
- [ ] Read `zettel read <dir> --changes <a real write>` against a real record (`docs/margin.zettel`) and confirm by eye that the struck text is text that actually went.
- [ ] The merge is a named pause: this branch merges to local `main` on Julian's word, independently of `cc/change-awareness`.
