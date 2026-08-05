# Reading API v1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give keypress-reachable layers a `Reading` interface whose every method is bounded by construction, and migrate audit rows 3 and 5 onto it — taking `hasChildBlocks` from O(record²) to O(1).

**Architecture:** A `Reading` in `@zettel/model` that structurally lacks `runs()`/`chunks()`/`markOps`, so an unbounded read is not a rule an implementer might break but a method that does not exist. Position-space methods sit directly on the store's existing bounded primitives (`blockAt` is summary-guided, `idIndex` is a HAMT). Mark-space (`blockType`/`parent`) is answered by an incremental index written in fold shape, memoized in a `WeakMap` keyed on the `RunStore` object, updated through a verified hint chain and recomputing — counted, reasoned — whenever it cannot verify.

**Tech Stack:** TypeScript (ES2022 lib), vitest, pnpm workspaces. Packages: `@zettel/model`, `@zettel/editor`, `@zettel/view-dom`, `packages/fuzz` (gates), `tools/newsprint/web` (wiring).

**Spec:** [docs/superpowers/specs/2026-08-04-reading-api-v1-design.md](../specs/2026-08-04-reading-api-v1-design.md). Read it before Task 0. Its Decisions section is the authority on *why*; this plan is only *how*.

## Global Constraints

- **Branch:** `agent/reading-api-v1`, off `main` at `8fd4985`. Nothing is pushed. Merging to local main is normal; pushing is Julian's call alone.
- **`lib` stays `ES2022`.** Do not raise it. `WeakMap` keys are `RunStore` objects, never symbols — measured: `lib ES2022` gives `TS2344: Type 'symbol' does not satisfy the constraint 'object'`.
- **Plain-data returns.** Every value a `Reading` returns is an id, offset, string, or small frozen struct. Never an iterator, never a live reference to a store/doc/run. One leak restores the path back to `Doc` and voids the enforcement claim.
- **Call-site surgery only in `mount.ts`.** Replace the reads. Touch nothing else. Its ~2900 lines and DOM-weld debt are a different slice, and a diff mixing them is unreviewable.
- **No methods on anticipation.** The five methods in the spec's surface table are v1. A sixth requires a real caller with a real read.
- **Counted, never timed.** No `performance.now` / `Date.now` in any assertion. This repo has zero wall-clock assertions and does not gain one here.
- **Prove the gate red first.** Every gate is proven capable of failing before it is trusted, by the named mutation. A gate that cannot fail is not a gate — this repo shipped three of them last branch and the review caught all three.
- **Baselines are measured, never assumed.** Stash and run to get a pre-change number.
- **`cd X && cmd` is banned.** The nvm-wrapped `cd` exits non-zero without a `.nvmrc` and silently skips the command. Use `git -C`, absolute paths, or `;`.
- **Commit at every step that says commit.** Small commits, house style: a subject that says what changed and why, not what file moved.
- **The code in this plan is UNVERIFIED against the toolchain.** It was written by reading the repo, not by running it. On this project, plan snippets caused four of one slice's defects — a file the plan called "existing" did not exist, and a test snippet did not typecheck while all fourteen of its tests passed, because vitest strips types. So: if a snippet here does not compile, does not typecheck, or contradicts the code you find, **the plan is wrong, not the repo**. Fix it, keep going, and write it in the task report. A plan is a record of what was planned, never of what shipped.

**Run the suite:** `pnpm test` (full, ~18s) · **one file:** `pnpm exec vitest run <path>` · **one test:** `pnpm exec vitest run <path> -t "<name>"` · **typecheck:** `pnpm exec tsc -b`

## File Structure

| file | responsibility |
|---|---|
| `packages/model/src/store.ts` (modify) | `RunStore` gains `runsFrom(id)` — the bounded primitive `blockSpan` needs |
| `packages/model/src/sumtree.ts` (modify) | `runsFrom` via `idIndex` → leaf → forward iterate: O(log n) to arrive |
| `packages/model/src/array-store.ts` (modify) | `runsFrom` linear, slot-bounded, by design |
| `packages/model/src/reading.ts` (create) | `Reading`, `BlockInfo`, `BlockSpan`, `readingOf`, the memo, the sink |
| `packages/model/src/reading-index.ts` (create) | index state + the pure `(state, txn) => state` update + the frozen oracle |
| `packages/model/src/reading.test.ts` (create) | surface behaviour + the boundary gate |
| `packages/model/src/reading-index.test.ts` (create) | differential gate vs the frozen oracle |
| `packages/fuzz/src/reading-fallback.test.ts` (create) | corpus-driven negative gate, hint red-proofs, eviction test |
| `packages/fuzz/src/op-corpus.ts` (modify) | new members: retirement-promotes-runner-up, input-rule, indent-batch |
| `packages/editor/src/input-rule-ops.ts` (modify) | row 3 migration |
| `packages/view-dom/src/mount.ts` (modify) | row 5 migration, call sites only |

---

## Task 0: The day-one probe — is mark attribution by id sound?

The index attributes a `blockType`/`parent` claim to a marker **by position id**, never by resolved offset. The spec's justification is that both are non-expanding in `markConfig`, so their anchors are ids. If that is false for even one shape, the index needs offset resolution per claim and it is no longer bounded — the design changes and this plan stops.

**Prove the fixture before the property.** This probe is discardable; nothing it writes is committed.

**Files:**
- Create (temporary, deleted in step 4): `packages/model/src/probe-anchor-shape.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: a go/no-go answer recorded in the task report. No code.

- [ ] **Step 1: Capture the pre-change baseline**

```bash
pnpm test 2>&1 | tail -6
pnpm exec tsc -b; echo "tsc rc=$?"
```

Record the exact file/test counts in the task report. Every later "the suite grew by N" claim is measured against this line, never assumed.

- [ ] **Step 2: Write the probe**

```ts
// packages/model/src/probe-anchor-shape.test.ts
import { test, expect } from "vitest";
import { emptyDoc, marker, text, pid, spliceAt, turnInto, indent, apply, tx } from "./index.js";

// Every blockType/parent claim must anchor on a POSITION ID, not "doc-start"/"doc-end",
// or id-attribution in the index is unsound.
test("PROBE: blockType and parent claims anchor on position ids", () => {
  let d = emptyDoc();
  d = apply(d, tx({ origin: "probe", agent: "p" },
    spliceAt(d, 0, 0, [marker(pid("p", 1), "paragraph"), text(pid("p", 2), "hello")])));
  const markerId = pid("p", 1);
  d = apply(d, tx({ origin: "probe", agent: "p" }, turnInto(d, markerId, "list-item", pid("p", 3))));
  d = apply(d, tx({ origin: "probe", agent: "p" }, indent(d, markerId, "root", pid("p", 4))));

  const claims = d.markOps.filter((op) => op.type === "blockType" || op.type === "parent");
  expect(claims.length, "fixture check: both claims were really minted").toBe(2);
  for (const op of claims) {
    expect(typeof op.start.ref, `claim ${op.type} start is not a position id`).toBe("object");
    expect(typeof op.end.ref, `claim ${op.type} end is not a position id`).toBe("object");
  }
});
```

- [ ] **Step 3: Run it**

Run: `pnpm exec vitest run packages/model/src/probe-anchor-shape.test.ts`

**GREEN** ⇒ id-attribution is sound; continue to Task 1.
**RED** ⇒ **STOP.** Do not proceed. Write the failure into the task report and bring it back: the index design in the spec's "Update" section is refuted and needs a new decision, not a workaround.

- [ ] **Step 4: Delete the probe, commit nothing**

```bash
rm packages/model/src/probe-anchor-shape.test.ts
git status --short   # must be clean
```

---

## Task 1: `RunStore.runsFrom(id)` — the bounded primitive `blockSpan` needs

`blockSpan(markerId)` must read one block's runs. `RunStore` today offers only `runs()`, which always starts at the beginning — so a "bounded" `blockSpan` built on it would be O(record) and the whole slice would be theatre. `runsFrom` is the missing primitive, and it is demanded, not anticipated.

**Files:**
- Modify: `packages/model/src/store.ts` (the `RunStore` interface)
- Modify: `packages/model/src/sumtree.ts`
- Modify: `packages/model/src/array-store.ts`
- Test: `packages/model/src/runs-from.test.ts` (create)

**Interfaces:**
- Consumes: nothing.
- Produces: `RunStore.runsFrom(id: PositionId): Iterable<Run>` — yields runs in document order **starting with the run that contains `id`**, including tombstones (callers filter). Empty iterable if `id` is unknown.

- [ ] **Step 1: Write the failing test**

```ts
// packages/model/src/runs-from.test.ts
import { test, expect } from "vitest";
import { sumTree } from "./sumtree.js";
import { arrayStore } from "./array-store.js";
import { marker, text, pid } from "./index.js";
import type { RunStore } from "./store.js";

const runs = () => [
  marker(pid("a", 1), "paragraph"), text(pid("a", 2), "one"),
  marker(pid("a", 5), "paragraph"), text(pid("a", 6), "two"),
];

const backends: readonly [string, () => RunStore][] = [
  ["sumTree", () => sumTree(runs())],
  ["arrayStore", () => arrayStore(runs())],
];

for (const [name, make] of backends) {
  test(`${name}: runsFrom starts at the run holding the id`, () => {
    const s = make();
    const got = [...s.runsFrom(pid("a", 5))];
    expect(got.map((r) => r.kind)).toEqual(["marker", "text"]);
    expect(got[0]!.id).toEqual(pid("a", 5));
  });

  test(`${name}: runsFrom from an id INSIDE a text run yields that run first`, () => {
    const s = make();
    // pid("a",6) starts a 3-position text run; ask for its interior.
    const got = [...s.runsFrom(pid("a", 7))];
    expect(got.length).toBe(1);
    expect(got[0]!.kind).toBe("text");
  });

  test(`${name}: runsFrom on an unknown id is empty, not a throw`, () => {
    expect([...make().runsFrom(pid("zzz", 99))]).toEqual([]);
  });
}
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm exec vitest run packages/model/src/runs-from.test.ts`
Expected: FAIL — `s.runsFrom is not a function`.

- [ ] **Step 3: Add it to the interface**

In `packages/model/src/store.ts`, inside `RunStore`, directly under `runs()`:

```ts
  // Runs in document order STARTING at the run holding `id` (inclusive), tombstones included.
  // Empty when `id` is unknown. This is the bounded counterpart to `runs()`: sumTree arrives in
  // O(log n) via idIndex, so a caller reading ONE block pays block length, not record length.
  // Reading (reading.ts) is built on this; `runs()` is the unbounded door and is not on Reading.
  runsFrom(id: PositionId): Iterable<Run>;
```

- [ ] **Step 4: Implement in `sumtree.ts`**

Beside the existing `runs()` implementation in the returned store object:

```ts
    runsFrom: function* (id: PositionId): Iterable<Run> {
      const leaf = built.idIndex.get(idKey(id));
      if (leaf === undefined) return;
      const from = built.leafIndex.get(leaf.id);
      if (from === undefined) return;
      let started = false;
      for (let i = from; i < built.leaves.length; i++) {
        for (const r of leafRuns(built.leaves[i]!)) {
          if (!started) {
            if (!runHolds(r, id)) continue; // skip earlier runs inside the arrival leaf
            started = true;
          }
          yield r;
        }
      }
    },
```

`runHolds(run, id)` — a local helper next to it; a text run holds `id` when the agent matches and the counter falls in `[id.counter, id.counter + length)`, any other run holds it on exact id equality. Reuse `atomOrTextIdAt` if a helper already covers this; do not duplicate the arithmetic.

- [ ] **Step 5: Implement in `array-store.ts`**

```ts
    runsFrom: function* (id: PositionId): Iterable<Run> {
      // O(n), slot-bounded, BY DESIGN -- this is the oracle backend (see the file header).
      let started = false;
      for (const r of allRuns) {
        if (!started) {
          if (!runHolds(r, id)) continue;
          started = true;
        }
        yield r;
      }
    },
```

- [ ] **Step 6: Run the tests**

Run: `pnpm exec vitest run packages/model/src/runs-from.test.ts`
Expected: PASS, 6 tests (3 × 2 backends).

- [ ] **Step 7: Add it to the differential conformance harness**

`packages/fuzz/src/conformance.ts` already proves `sumTree` against `arrayStore`. Add `runsFrom` to whatever list of read operations it compares, so the two backends are proven to agree on it under generated edits rather than only on these three fixtures. Follow the file's existing shape exactly — do not invent a second harness.

- [ ] **Step 8: Prove the new conformance check can fail**

Temporarily make `sumtree`'s `runsFrom` yield from index `0` instead of `from`. Run the conformance suite. It **must** go red. Restore.

```bash
git checkout -- packages/model/src/sumtree.ts   # ONLY after confirming no other edits are pending in this file
```

Record the red count in the task report.

- [ ] **Step 9: Full suite and typecheck**

```bash
pnpm test 2>&1 | tail -6
pnpm exec tsc -b; echo "tsc rc=$?"
```

- [ ] **Step 10: Commit**

```bash
git add packages/model/src/store.ts packages/model/src/sumtree.ts packages/model/src/array-store.ts packages/model/src/runs-from.test.ts packages/fuzz/src/conformance.ts
git commit -m "feat(store): runsFrom -- the bounded primitive a one-block read needs

runs() always starts at the beginning, so a blockSpan built on it would be O(record)
and a Reading built on THAT would be theatre. runsFrom arrives at the run holding an
id -- O(log n) in sumTree via idIndex, linear-but-slot-bounded in arrayStore, which is
the oracle backend and says so. Proven equal across backends by the conformance
harness, and the check is proven able to fail by yielding from leaf 0."
```

---

## Task 2: `Reading` v0 — the position-space methods and the boundary gate

Three of the five methods need no index. Land them first so the interface's shape is real before the hard part.

**Files:**
- Create: `packages/model/src/reading.ts`
- Test: `packages/model/src/reading.test.ts` (create)

**Interfaces:**
- Consumes: `RunStore.runsFrom` (Task 1).
- Produces:
  - `interface BlockSpan { readonly key: string; readonly structuralType: string; readonly text: string; readonly contentStart: number }` — **`structuralType`, never `type`**: it is the marker run's own type with NO mark resolution. Effective type is a mark-space read and does not exist until Task 7.
  - `interface BlockInfo { readonly markerId: PositionId; readonly off: number; readonly type: string; readonly parent: PositionId | "root" }`
  - `interface Reading` with `blockAt`, `blockSpan`, `blockSpanAt` live in this task; `blockInfo` and `hasChildren` are added in Task 7.
  - `readingOf(doc: Doc): Reading`

- [ ] **Step 1: Write the failing test, including the boundary gate**

```ts
// packages/model/src/reading.test.ts
import { test, expect } from "vitest";
import { emptyDoc, marker, text, pid, spliceAt, apply, tx } from "./index.js";
import { readingOf } from "./reading.js";

// "one" at offsets 1-3 (marker at 0), "two" at offsets 5-7 (marker at 4).
const twoBlocks = () => {
  const d = emptyDoc();
  return apply(d, tx({ origin: "test", agent: "t" }, spliceAt(d, 0, 0, [
    marker(pid("t", 1), "paragraph"), text(pid("t", 2), "one"),
    marker(pid("t", 5), "heading"), text(pid("t", 6), "two"),
  ])));
};

test("blockSpanAt returns the block a caret sits in, with text and contentStart", () => {
  const r = readingOf(twoBlocks());
  expect(r.blockSpanAt(2)?.text).toBe("one");
  expect(r.blockSpanAt(2)?.contentStart).toBe(1);
  expect(r.blockSpanAt(6)?.type).toBe("heading");
  expect(r.blockSpanAt(6)?.text).toBe("two");
});

test("blockSpan reads ONE block by marker id", () => {
  const r = readingOf(twoBlocks());
  expect(r.blockSpan(pid("t", 5))?.text).toBe("two");
  expect(r.blockSpan(pid("zzz", 9))).toBe(null);
});

// THE BOUNDARY GATE. The asymmetry that is REAL is marker-offset vs caret-offset: blockAt is
// strictly preceding, so asking it about a MARKER'S OWN offset returns the PRECEDING block.
// blockInfo(markerId) is that question's answer and no caller should ever compose it by hand.
//
// (The spec's original claim -- that blockAt and blockSpanAt diverge at a block's contentStart
// -- was REFUTED by measurement before this was written; see the spec's struck paragraph. They
// agree at every caret offset, and that equivalence is now itself pinned below.)
test("BOUNDARY: a marker's own offset is not its own block", () => {
  const d = twoBlocks();
  const r = readingOf(d);
  const markerOff = 4;            // marker "t":5 sits here; its contentStart is 5

  // The real trap: blockAt at the marker's OWN offset names the block BEFORE it.
  expect(r.blockAt(markerOff)).toEqual(pid("t", 1));
  // ...which is why the marker question has its own method, and it answers correctly.
  expect(r.blockInfo(pid("t", 5))?.markerId).toEqual(pid("t", 5));
  expect(r.blockInfo(pid("t", 5))?.off).toBe(markerOff);
});

// THE GUARDED EQUIVALENCE. blockAt and blockSpanAt agree at EVERY caret offset, because a
// block's contentStart is its marker's offset + 1 -- the two definitions are one statement
// shifted by the marker. Measured, then pinned: if they ever diverge at a caret offset, a
// contract changed and this says so.
test("BOUNDARY: blockAt and blockSpanAt agree at every caret offset", () => {
  const d = twoBlocks();
  const r = readingOf(d);
  for (let o = 0; o <= 8; o++) {          // contentStart (5), one before, one after, and the rest
    const viaBlockAt = r.blockAt(o);
    const expected = viaBlockAt === null ? null : r.blockSpan(viaBlockAt);
    expect(r.blockSpanAt(o), `blockAt and blockSpanAt diverged at caret offset ${o}`)
      .toEqual(expected);
  }
});

test("Reading exposes no unbounded door", () => {
  const r = readingOf(twoBlocks()) as Record<string, unknown>;
  for (const forbidden of ["runs", "chunks", "markOps", "store", "doc"]) {
    expect(r[forbidden], `Reading must not expose ${forbidden}`).toBeUndefined();
  }
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm exec vitest run packages/model/src/reading.test.ts`
Expected: FAIL — cannot resolve `./reading.js`.

- [ ] **Step 3: Write `reading.ts`**

```ts
// packages/model/src/reading.ts
//
// THE READING API. Keypress-reachable layers receive a `Reading`, not a `Doc`.
//
// `Reading` structurally lacks runs(), chunks() and markOps, and there is no path from a Reading
// back to the Doc it was made from. Within a layer holding one, an O(record) read is not a rule
// that might be broken -- it is a method that does not exist. That is ADR 022's "not an option
// the type system offers", delivered by the compiler rather than by a lint rule.
//
// ── THE NARROWING MUST SURVIVE THE RETURN VALUES ──────────────────────────────────────────────
//
// Every value returned here is PLAIN DATA: ids, offsets, strings, small frozen structs. Never an
// iterator, never a live reference to a store, doc or run, never an object with a `.store` three
// fields deep. ONE leaked reference restores the path back to Doc and the enforcement claim above
// quietly becomes false. The types are written to prove this; keep them that way.
//
// Cost class is part of each method's contract and is stated on each signature.
import type { Doc } from "./doc.js";
import type { PositionId } from "./ids.js";
import { serializePositionId } from "./ids.js";

export interface BlockSpan {
  readonly key: string;
  readonly type: string;
  readonly text: string;
  readonly contentStart: number;
}

export interface BlockInfo {
  readonly markerId: PositionId;
  readonly off: number;
  readonly type: string;
  readonly parent: PositionId | "root";
}

export interface Reading {
  /**
   * The nearest STRICTLY PRECEDING block marker, for a CARET offset. O(log n), summary-guided.
   *
   * NEVER ask this about a marker's OWN offset: strictly-preceding means it answers with the
   * block BEFORE that marker. `blockInfo(markerId)` is that question's answer. This is the real
   * asymmetry on this interface and the one the BOUNDARY test in reading.test.ts pins.
   *
   * For a caret offset it agrees with `blockSpanAt` everywhere -- a block's contentStart is its
   * marker's offset + 1, so the two definitions coincide. That equivalence is measured and
   * pinned, not assumed.
   */
  blockAt(offset: number): PositionId | null;
  /** One block, by marker id. O(block length) -- arrives via runsFrom, never scans the record. */
  blockSpan(markerId: PositionId): BlockSpan | null;
  /**
   * The block a caret at `offset` sits in: the last block whose content starts AT OR BEFORE it.
   * O(log n) + O(block length). Equals `blockSpan(blockAt(offset))` -- pinned, see above.
   *
   * It is a method because row 3 (`input-rule-ops.ts`) demands exactly this shape, not because
   * it removes a hazard: the hazard this was originally justified by was refuted by measurement
   * before implementation began (see the spec's struck paragraph).
   */
  blockSpanAt(offset: number): BlockSpan | null;
}

const spanFrom = (doc: Doc, markerId: PositionId): BlockSpan | null => {
  const off = doc.store.offsetOf(markerId);
  if (off === null) return null;
  let type: string | null = null;
  let text = "";
  for (const r of doc.store.runsFrom(markerId)) {
    if (r.deleted) continue;
    if (r.kind === "marker") {
      if (type !== null) break;          // the NEXT marker ends this block
      type = r.markerType;
      continue;
    }
    if (type === null) return null;      // arrived mid-run before our marker: not a block start
    if (r.kind === "text") text += r.text;
    // islands / inline-objects occupy an offset but contribute no text -- same rule as segment.ts
  }
  if (type === null) return null;
  return Object.freeze({ key: serializePositionId(markerId), type, text, contentStart: off + 1 });
};

export const readingOf = (doc: Doc): Reading => ({
  blockAt: (offset) => doc.store.blockAt(offset),
  blockSpan: (markerId) => spanFrom(doc, markerId),
  blockSpanAt: (offset) => {
    const markerId = doc.store.blockAt(offset);
    return markerId === null ? null : spanFrom(doc, markerId);
  },
});
```

**No adjustment on `blockSpanAt`** — it is exactly `blockSpan(blockAt(offset))`. An earlier draft
of this plan wrote `blockAt(offset + 1)` on the strength of the boundary claim the spec has since
struck; measurement refuted it, and `+ 1` would return the *next* block at every `contentStart`.
If the guarded-equivalence test disagrees with this line, **the test is right**; fix the
implementation, never the pin.

- [ ] **Step 4: Run the tests**

Run: `pnpm exec vitest run packages/model/src/reading.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 5: Prove the boundary gate can fail**

Change `blockSpanAt` to use `offset` instead of `offset + 1`. Run the file. The BOUNDARY test **must** go red. Restore, and record the red count in the report.

- [ ] **Step 6: Export from the package index**

Add `export * from "./reading.js";` to `packages/model/src/index.ts`, positioned with the other re-exports.

- [ ] **Step 7: Suite, typecheck, commit**

```bash
pnpm test 2>&1 | tail -6
pnpm exec tsc -b; echo "tsc rc=$?"
git add packages/model/src/reading.ts packages/model/src/reading.test.ts packages/model/src/index.ts
git commit -m "feat(model): Reading -- the interface with no unbounded door

Three position-space methods, each with its cost class in the signature. The narrowing
is structural: no runs(), no chunks(), no markOps, no path back to the Doc, and every
return value plain frozen data so nothing leaks one. blockSpanAt is a method rather than
a composition callers write, because blockAt is strictly-preceding and the naive
composition returns the block BEFORE the right one at a contentStart -- pinned by a
boundary gate at that offset, one before and one after, proven red by using the wrong
one."
```

---

## Task 3: Migrate row 3 — `blockSpanAt` — **RE-SEQUENCED, runs after Task 7**

> ### The premise this task was sequenced on was false, and the correction is the point
>
> **Original premise, struck:** *"The first real client. It needs nothing from the index, so it
> proves the interface's shape before the hard part lands."*
>
> **Row 3's `type` consumer is a mark-space read.** `BlockSpan.type` was always the *effective*
> block type — `walkBlocks` built it as `types.get(markerOffset) ?? markerType` over
> `effectiveBlockTypes(doc, doc.markOps)`. `turnInto` is a **mark op by design** and never changes
> a marker's structural type, so a reader that consults only `runsFrom`'s `markerType` sees a stale
> type forever after any conversion. Mark space is bounded only through the index, which Tasks 4–7
> build. **So row 3 migrates only after Task 7 makes effective type index-resolved.**
>
> This was caught by migrating early and shipping a regression: `- [ ] ` on an already-converted
> list item took the "mint a fresh container" branch (4 ops) instead of the "add a `checked` mark"
> branch (1 op), nesting a second list inside the first. Reverted in `<revert commit>`.
>
> **Whether `BlockSpan` gains an `effectiveType` field — affordable at O(1) once the index exists —
> or whether these callers compose `blockInfo` instead is Task 7's design decision, made under the
> cost-class rule at that point. It is deliberately not pre-decided here.**
>
> **The irony is the lesson, not an embarrassment.** The early migration did its job: it proved the
> interface's shape. It proved it wrong. That is what proving is for, and the bet cost one revert
> while buying a silent-corruption catch before any user typed `- [ ]` on a converted list.

**Files:**
- Modify: `packages/editor/src/input-rule-ops.ts:20-27` (delete `blockSpanAt`), `:60`
- Modify: `packages/editor/src/editor.ts` (`BlockSpan` now comes from model)
- Modify: `tools/newsprint/web/input-rules-wiring.ts:52`
- Test: `packages/editor/src/input-rule-ops.test.ts:131-139` (existing tests move to the new call shape)

**Interfaces:**
- Consumes: `readingOf`, `Reading.blockSpanAt`, `BlockSpan` (Task 2).
- Produces: `inputRuleOps` unchanged in behaviour; `blockSpanAt` no longer exported from `@zettel/editor`.

- [ ] **Step 1: Rewrite the existing tests against the new shape**

In `packages/editor/src/input-rule-ops.test.ts`, replace the `blockSpanAt` import and the four assertions at `:136-139` with the `Reading` form:

```ts
import { readingOf } from "@zettel/model";
// ...
test("blockSpanAt finds the block a caret sits in, with its type and content start", () => {
  const d = /* the fixture already in this test, unchanged */;
  const r = readingOf(d);
  expect(r.blockSpanAt(2)?.type).toBe("paragraph");
  expect(r.blockSpanAt(2)?.contentStart).toBe(1);
  expect(r.blockSpanAt(6)?.type).toBe("heading");
  expect(r.blockSpanAt(6)?.text).toBe("two");
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm exec vitest run packages/editor/src/input-rule-ops.test.ts`
Expected: FAIL — `readingOf` is fine, but the old local `blockSpanAt` is still what `inputRuleOps` uses; this test now covers the new path and the old export is unused. Confirm the failure names the missing behaviour, not a typo.

- [ ] **Step 3: Delete the walk and use the Reading**

In `packages/editor/src/input-rule-ops.ts`, delete the exported `blockSpanAt` (lines 20-27, including its comment) and change `:60`:

```ts
  const span = readingOf(doc).blockSpanAt(caretOffset);
```

Add `readingOf` to the `@zettel/model` import. Remove the now-unused `walkBlocks` import **only if nothing else in the file uses it** — check first.

- [ ] **Step 4: Update the newsprint caller**

`tools/newsprint/web/input-rules-wiring.ts:52`:

```ts
  const span = readingOf(editor.doc).blockSpanAt(sel.from);
```

Import `readingOf` from `../../../packages/model/src/index.ts`, matching the file's existing import style for model.

- [ ] **Step 5: Move `BlockSpan` to model**

`BlockSpan` is now defined in `reading.ts`. In `packages/editor/src/editor.ts`, delete the local `BlockSpan` interface (`:139-144`) and re-export the model one so existing importers keep working:

```ts
export type { BlockSpan } from "@zettel/model";
```

Leave `WalkedBlock` and `walkBlocks` alone — `walkBlocks` is audit row 2, a named post-v1 migration, and touching it here would mix two intents.

- [ ] **Step 6: Run the tests**

```bash
pnpm exec vitest run packages/editor/src/input-rule-ops.test.ts
pnpm test 2>&1 | tail -6
pnpm exec tsc -b; echo "tsc rc=$?"
```

- [ ] **Step 7: Commit**

```bash
git add packages/editor/src/input-rule-ops.ts packages/editor/src/input-rule-ops.test.ts packages/editor/src/editor.ts tools/newsprint/web/input-rules-wiring.ts
git commit -m "refactor(editor): row 3 stops materialising every block to find one

blockSpanAt walked walkBlocks -- which materialises the whole record -- on every Space
and every Enter, BEFORE deciding whether any rule applies. It now asks a Reading, which
arrives via blockAt and reads one block through runsFrom. Behaviour identical; the
existing assertions moved to the new call shape and still pass. walkBlocks itself is
untouched: that is audit row 2, a named post-v1 migration, and mixing it in here would
put two intents in one diff."
```

---

## Task 4: The index — state, the pure update, and the frozen oracle

The correctness core. No memo, no hint, no wiring: a pure function and a differential gate proving it equals a recompute.

**Files:**
- Create: `packages/model/src/reading-index.ts`
- Test: `packages/model/src/reading-index.test.ts` (create)
- Modify: `packages/fuzz/src/op-corpus.ts` (add the retirement member)

**Interfaces:**
- Consumes: `Doc`, `Transaction`, `MarkOp`, `retiredSet`, `pidCompare`.
- Produces:
  - `interface MarkerEntry { readonly blockType: readonly Claim[]; readonly parent: readonly Claim[]; readonly runType: string; readonly runParent: PositionId | "root" }`
  - `interface Claim { readonly opId: MarkOpId; readonly value: unknown }`
  - `interface IndexState { readonly byMarker: ReadonlyMap<string, MarkerEntry>; readonly children: ReadonlyMap<string, number> }`
  - `foldTxn(state: IndexState, txn: Transaction): IndexState` — the pure update
  - `recomputeIndex(doc: Doc): IndexState` — **the frozen oracle**
  - `effectiveOf(entry: MarkerEntry): { type: string; parent: PositionId | "root" }`

- [ ] **Step 1: Write the differential test first**

```ts
// packages/model/src/reading-index.test.ts
import { test, expect } from "vitest";
import { OP_CORPUS } from "../../fuzz/src/op-corpus.js";
import { buildAgedRecord } from "../../fuzz/src/aged-record.js";
import { foldTxn, recomputeIndex } from "./reading-index.js";

// THE DIFFERENTIAL GATE. What it proves, precisely: the incremental update function is
// CORRECT -- equal to a from-scratch recompute at every generation. It is NOT the wall
// between us and corruption: under the memo design (reading.ts) a miss recomputes, so a
// bug here is slow, not wrong. Stating that here so nobody later mistakes this gate's
// scope and builds something load-bearing on a claim it does not make.
test("the incremental fold equals the frozen oracle at every corpus generation", () => {
  for (const member of OP_CORPUS) {
    if (member.pending !== undefined) continue;
    const start = buildAgedRecord(8);
    let state = recomputeIndex(start);
    let doc = start;
    for (const [i, next] of member.steps(start).entries()) {
      const txn = txnBetween(doc, next);       // see step 3 -- the corpus exposes its txns
      state = foldTxn(state, txn);
      expect(state, `corpus shape "${member.name}" generation ${i + 1} diverged from the oracle`)
        .toEqual(recomputeIndex(next));
      doc = next;
    }
  }
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm exec vitest run packages/model/src/reading-index.test.ts`
Expected: FAIL — cannot resolve `./reading-index.js`.

- [ ] **Step 3: Give the corpus a way to expose its transactions**

`CorpusMember.steps` returns docs, not txns, and the fold needs txns. Add a third field to `RawMember` and `CorpusMember`, following the file's existing `member()` derivation shape:

```ts
  /**
   * The transactions `steps` applies, one per generation, in the same order. Added for the
   * Reading index's differential gate, which folds txns rather than diffing docs. A member
   * whose steps() and txns() disagree in length is a broken member, asserted in op-corpus.test.ts.
   */
  readonly txns: (d: Doc) => readonly Transaction[];
```

Every existing member already builds its transactions internally; lift them into this accessor rather than reconstructing them. Add the length-agreement assertion to `op-corpus.test.ts`.

- [ ] **Step 4: Add the retirement member**

The spec names retirement-promotes-runner-up as the edge an incremental fold gets wrong first, and no member covers it. Add to `RAW_CORPUS`, with its measured deltas in the header per the corpus's own admission standard:

```ts
  {
    name: "retire-promotes-runner-up",
    // Two competing blockType claims on one marker, then an ADR 019 retirement of the WINNER.
    // The effective type must fall back to the loser, which is impossible from a winner-only
    // state -- which is why IndexState holds claim SETS. This member exists to make that
    // structural decision falsifiable rather than merely argued.
    steps: (d) => retireSteps(d).docs,
    txns: (d) => retireSteps(d).txns,
  },
```

with the shared builder beside it, so `steps` and `txns` cannot drift apart:

```ts
// gen1: claim A on the first marker. gen2: claim B, which OUTRANKS A by pidCompare.
// gen3: an ADR 019 remove naming B. The effective type must fall back to A -- impossible
// from a winner-only state, which is exactly what this member exists to falsify.
const retireSteps = (d: Doc): { docs: Doc[]; txns: Transaction[] } => {
  const markerId = firstMarkerOf(d);
  const meta = { origin: "corpus", agent: "retire" } as const;
  const a = tx(meta, addMark(d, offsetOf(d, markerId)!, offsetOf(d, markerId)! + 1,
    "blockType", pid("retire", 1), "list-item").op);
  const d1 = apply(d, a);
  const b = tx(meta, addMark(d1, offsetOf(d1, markerId)!, offsetOf(d1, markerId)! + 1,
    "blockType", pid("retire", 2), "heading").op);
  const d2 = apply(d1, b);
  const r = tx(meta, removeMarkById(pid("retire", 2), pid("retire", 3)));
  return { docs: [d1, d2, apply(d2, r)], txns: [a, b, r] };
};
```

Check `addMark`'s actual return shape (`marks.ts:77` returns a `MarkChange`) and `removeMark`'s
id-form signature against the code before running this — the names above are read from the
repo, not executed.

Measure each generation's live/full delta with `tools/newsprint/web/op-corpus-bench.ts` and write the numbers into the corpus header. **A member ships with its measured deltas or it does not ship** — the file's standing rule.

- [ ] **Step 5: Write `reading-index.ts`**

```ts
// packages/model/src/reading-index.ts
//
// The marker index: for every live marker, the effective blockType and parent.
//
// STATE HOLDS CLAIM SETS, NOT WINNERS. ADR 019 retires a mark by NAMING its op id, and retiring
// the current winner must promote the runner-up -- which a winner-only state cannot do. Sets are
// bounded by the claims on one marker, never by the record.
//
// `foldTxn` is a future `derive()` instance: a pure (state, txn) => state with no other inputs.
// When the fold primitive is eventually extracted -- at the point where this index and the
// attribution envelope index both exist -- the memo wrapper in reading.ts is the framework and
// this is its proof. Do not give this function a doc, a store, or a closure.
import { pidCompare, serializePositionId, type PositionId } from "./ids.js";
import type { Doc } from "./doc.js";
import type { Transaction } from "./transaction.js";
import type { MarkOp, MarkOpId } from "./marks.js";

// `MarkOpId` is `PositionId` (marks.ts:11), which is why pidCompare orders claims.
export interface Claim { readonly opId: MarkOpId; readonly value: unknown }

export interface MarkerEntry {
  readonly blockType: readonly Claim[];   // live claims, unordered; the winner is max by pidCompare
  readonly parent: readonly Claim[];
  readonly runType: string;               // the marker RUN's own markerType -- the fallback
  readonly runParent: PositionId | "root";
}

export interface IndexState {
  readonly byMarker: ReadonlyMap<string, MarkerEntry>;
  readonly children: ReadonlyMap<string, number>;   // serialized parent id -> live child count
}

const winner = (claims: readonly Claim[]): Claim | undefined =>
  claims.reduce<Claim | undefined>((best, c) =>
    best === undefined || pidCompare(c.opId, best.opId) > 0 ? c : best, undefined);

export const effectiveOf = (e: MarkerEntry): { type: string; parent: PositionId | "root" } => {
  const t = winner(e.blockType);
  const p = winner(e.parent);
  return {
    type: typeof t?.value === "string" ? t.value : e.runType,
    parent: p?.value === "root" ? "root"
      : p?.value && typeof p.value === "object" && "agent" in (p.value as object)
        ? p.value as PositionId
        : e.runParent,
  };
};

// THE FROZEN ORACLE. Written for OBVIOUSNESS and never optimised: it is what the incremental
// fold is proven against, so a later reader who "improves" it destroys the gate rather than
// speeding anything up. Nothing on a hot path calls this except a counted, reasoned recompute.
export const recomputeIndex = (doc: Doc): IndexState => {
  const byMarker = new Map<string, MarkerEntry>();
  for (const r of doc.store.runs()) {
    if (r.deleted || r.kind !== "marker") continue;
    byMarker.set(serializePositionId(r.id), {
      blockType: [], parent: [], runType: r.markerType, runParent: r.parent ?? "root",
    });
  }
  const retired = new Set<string>();
  for (const op of doc.markOps)
    if (op.action === "remove" && op.target !== undefined) retired.add(serializePositionId(op.target));
  for (const op of doc.markOps) {
    if (op.type !== "blockType" && op.type !== "parent") continue;
    if (op.action !== "add" || retired.has(serializePositionId(op.id))) continue;
    const key = anchorMarkerKey(op);          // the marker this claim is anchored ON, by id
    const e = byMarker.get(key);
    if (e === undefined) continue;            // claim on a marker that is gone: not effective
    const claim: Claim = { opId: op.id, value: op.value };
    byMarker.set(key, op.type === "blockType"
      ? { ...e, blockType: [...e.blockType, claim] }
      : { ...e, parent: [...e.parent, claim] });
  }
  return { byMarker, children: childCounts(byMarker) };
};

// Derived in one place so the incremental path and the oracle cannot disagree about it.
const childCounts = (byMarker: ReadonlyMap<string, MarkerEntry>): Map<string, number> => {
  const out = new Map<string, number>();
  for (const e of byMarker.values()) {
    const { parent } = effectiveOf(e);
    if (parent === "root") continue;
    const k = serializePositionId(parent);
    out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
};

export const foldTxn = (state: IndexState, txn: Transaction): IndexState => {
  const byMarker = new Map(state.byMarker);
  for (const op of txn.ops) applyOne(byMarker, op);
  return { byMarker, children: childCounts(byMarker) };
};
```

`anchorMarkerKey(op)` reads the claim's anchor ref as a position id and serializes it — sound because Task 0 proved every `blockType`/`parent` claim anchors on an id. `applyOne` handles the three op shapes: a splice adding/removing/reviving markers updates `byMarker`; a `blockType`/`parent` add appends a claim; a `remove` naming an op id drops that claim from whichever set holds it, which is what promotes the runner-up for free.

**`childCounts` is deliberately recomputed from `byMarker` rather than maintained separately.** It is O(markers) per fold, which is *not* what the spec's O(1) `hasChildren` claim needs at scale — so if Task 8's call-count gate shows this is the new bottleneck, maintaining `children` incrementally inside `applyOne` is the fix, and the single-place derivation above is what makes that change safe. Report the number either way; do not optimise it before it is measured.

- [ ] **Step 6: Run the differential gate**

Run: `pnpm exec vitest run packages/model/src/reading-index.test.ts`
Expected: PASS.

- [ ] **Step 7: Prove the gate can fail**

Two mutations, both must go red, both restored afterwards. Record the red counts.

1. In `foldTxn`, ignore `remove` ops entirely. The `retire-promotes-runner-up` member must go red.
2. In `foldTxn`, keep only the winning claim rather than the set. The same member must go red.

If mutation 2 leaves the suite green, the claim-set state is not actually load-bearing and that is a finding to report, not to paper over.

- [ ] **Step 8: Suite, typecheck, commit**

```bash
pnpm test 2>&1 | tail -6
pnpm exec tsc -b; echo "tsc rc=$?"
git add packages/model/src/reading-index.ts packages/model/src/reading-index.test.ts packages/fuzz/src/op-corpus.ts packages/fuzz/src/op-corpus.test.ts
git commit -m "feat(model): the marker index, fold-shaped, and the oracle that proves it

State holds live claim SETS, not winners: ADR 019 retires by name, and retiring the
winner must promote the runner-up, which a winner-only state cannot do. Proven by a new
corpus member built for exactly that edge, with its deltas measured per the corpus's
admission standard -- and proven load-bearing by a mutation that keeps only the winner
and goes red.

foldTxn takes (state, txn) and nothing else, so the eventual derive() extraction is a
unification of things that already share a signature rather than a migration. The
recompute oracle is FROZEN: written for obviousness, never optimised, because an
improved oracle is a destroyed gate."
```

---

## Task 5: The memo — `WeakMap` on the store, and the reasons

**Files:**
- Modify: `packages/model/src/reading.ts`
- Test: `packages/fuzz/src/reading-fallback.test.ts` (create)

**Interfaces:**
- Consumes: `IndexState`, `recomputeIndex` (Task 4); `FallbackSink`, `Fallback` from `./fallback.js`.
- Produces: `debugSetFallbackSinkForTest(sink: FallbackSink): () => void` — same shape as `sumtree.ts:532` and `threads.ts:122`. Reasons emitted under layer `"reading"`: `cold-start`, `foreign-lineage`, `mark-log-changed`, `hint-rejected` (the last arrives in Task 6).

- [ ] **Step 1: Write the failing tests**

```ts
// packages/fuzz/src/reading-fallback.test.ts
import { test, expect } from "vitest";
import { readingOf, debugSetFallbackSinkForTest } from "@zettel/model";
import { fallbackCollector } from "@zettel/model";
import { buildAgedRecord } from "./aged-record.js";

const collect = (fn: () => void) => {
  const c = fallbackCollector();
  const restore = debugSetFallbackSinkForTest(c.sink);
  try { fn(); } finally { restore(); }
  return c.all().map((f) => f.reason);
};

test("a first read is cold-start, a second read of the same doc is free", () => {
  const d = buildAgedRecord(8);
  expect(collect(() => { readingOf(d).blockSpanAt(1); })).toEqual(["cold-start"]);
  expect(collect(() => { readingOf(d).blockSpanAt(1); })).toEqual([]);
});

// THE EVICTION TEST. mount.ts:1731 builds synthetic probe docs in a loop. Under a
// single-slot memo every probe would evict the live document's entry, so the next real
// keypress pays foreign-lineage for the crime of having probed. The WeakMap makes this
// deterministic rather than probabilistic: the live doc is REACHABLE, so its entry cannot
// be evicted by traffic at all.
test("probe traffic does not evict the live document's entry", () => {
  const live = buildAgedRecord(8);
  readingOf(live).blockSpanAt(1);                       // prime
  const probes = Array.from({ length: 5 }, () => buildAgedRecord(8));
  for (const p of probes) readingOf(p).blockSpanAt(1);  // five probe docs through the memo
  expect(collect(() => { readingOf(live).blockSpanAt(1); }), "the live doc was evicted").toEqual([]);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm exec vitest run packages/fuzz/src/reading-fallback.test.ts`
Expected: FAIL — `debugSetFallbackSinkForTest` is not exported from the model.

- [ ] **Step 3: Add the memo and the sink to `reading.ts`**

```ts
// ── THE MEMO ──────────────────────────────────────────────────────────────────────────────────
//
// A WeakMap keyed on the RunStore OBJECT. LRU rejected: eviction-by-reachability is exactly the
// semantics wanted -- any doc someone still holds stays fast BY CONSTRUCTION, probe docs' entries
// die with the docs, and there is no capacity number to tune. Any fixed LRU capacity merely
// re-admits probe-thrash under a bigger storm.
//
// Keyed on the store object rather than its `lineage` symbol, which is what the symbol was
// standing in for anyway: symbols as WeakMap KEYS are ES2023 and this repo pins `lib: ES2022`
// (measured: TS2344, "Type 'symbol' does not satisfy the constraint 'object'"). Raising lib
// repo-wide is an ambient-type change to every package and does not belong in this slice.
// Lineage symbols keep their separate role as the hint chain's joint identity -- symbols as
// VALUES are unaffected.
const memo = new WeakMap<RunStore, { readonly markOps: readonly MarkOp[]; readonly state: IndexState }>();

let fallbackSink: FallbackSink = () => {};
export const debugSetFallbackSinkForTest = (sink: FallbackSink): (() => void) => {
  const previous = fallbackSink;
  fallbackSink = sink;
  return () => { fallbackSink = previous; };
};
```

Above the sink, write **the reason table** — one row per reason string, each naming its client and what a triager does about it — in the shape `threads.ts`, `projector.ts` and `sumtree.ts` already use. Row `foreign-lineage` names audit row 6's straggler/multi-entry pin explicitly, per the spec's "one debt, not two".

`readingOf(doc)` consults the memo: hit on `(store identity, markOps identity)` returns; otherwise recompute, report the reason, and store.

- [ ] **Step 4: Run the tests**

Run: `pnpm exec vitest run packages/fuzz/src/reading-fallback.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Prove the eviction test can fail**

Replace the `WeakMap` with a single-slot variable. The eviction test **must** go red. Restore.

This is the mutation that matters most in this task: a single slot is the design that was explicitly rejected, and if the test stays green under it, the test is not testing the decision.

- [ ] **Step 6: Add one positive control per reason**

`cold-start`, `foreign-lineage`, `mark-log-changed` each get a test that produces exactly that reason and asserts the **exact reason list**, not a count — matching the three instrumented layers. A reason with no control is a row that can silently stop matching the code.

- [ ] **Step 7: Suite, typecheck, commit**

```bash
pnpm test 2>&1 | tail -6
pnpm exec tsc -b; echo "tsc rc=$?"
git add packages/model/src/reading.ts packages/fuzz/src/reading-fallback.test.ts
git commit -m "feat(model): the memo is a WeakMap on the store, and every miss says why

Eviction-by-reachability is the wanted semantics and has no capacity number to tune,
where any fixed LRU capacity just re-admits probe-thrash under a bigger storm -- proven
by an eviction test that goes red when the WeakMap is replaced with the single slot the
design rejected. Keyed on the store OBJECT, not its lineage symbol: the runtime clears
symbol keys but lib ES2022 does not, and raising lib is a repo-wide ambient change that
does not belong in this slice.

Three reasons, each with a positive control asserting exact lists rather than counts.
foreign-lineage names audit row 6's pin, so this layer's residual is that debt and not a
second one."
```

---

## Task 6: The hint chain — a type that cannot decay into a length check

**Files:**
- Modify: `packages/model/src/reading.ts`
- Test: `packages/fuzz/src/reading-fallback.test.ts`

**Interfaces:**
- Consumes: Task 5's memo.
- Produces:
  - `interface HintLink { readonly txn: Transaction; readonly beforeLineage: symbol; readonly afterLineage: symbol }`
  - `readingOf(doc: Doc, hint?: readonly HintLink[]): Reading`

- [ ] **Step 1: Write the failing tests, including both red-proofs as first-class tests**

```ts
// Shared fixture: two transactions applied between two readingOf calls -- the co-typing shape.
const twoStep = () => {
  const meta = { origin: "test", agent: "h" } as const;
  const before = buildAgedRecord(8);
  const t1 = tx(meta, spliceAt(before, 1, 0, [text(pid("h", 1), "x")]));
  const mid = apply(before, t1);
  const t2 = tx(meta, spliceAt(mid, 1, 0, [text(pid("h", 2), "y")]));
  const after = apply(mid, t2);
  const chain = [
    { txn: t1, beforeLineage: before.store.lineage, afterLineage: mid.store.lineage },
    { txn: t2, beforeLineage: mid.store.lineage, afterLineage: after.store.lineage },
  ];
  return { before, mid, after, chain };
};

test("a verified hint chain keeps a compound transaction on the fast path", () => {
  const { before, after, chain } = twoStep();
  readingOf(before).blockSpanAt(1);                       // prime
  expect(collect(() => { readingOf(after, chain).blockSpanAt(1); })).toEqual([]);
});

test("a hint whose chain is broken is REJECTED, not believed", () => {
  // same chain, but link[1].beforeLineage replaced with an unrelated store's lineage
  expect(collect(() => { readingOf(after, brokenChain).blockSpanAt(1); })).toEqual(["hint-rejected"]);
});

// THE MUTATION THAT WOULD SURVIVE A DECAYED CHECK: correct LENGTH, one swapped symbol.
test("a correct-length chain with one swapped lineage symbol is REJECTED", () => {
  const swapped = [chain[0]!, { ...chain[1]!, beforeLineage: unrelated.store.lineage }];
  expect(swapped.length, "fixture check: the chain is still the right length").toBe(chain.length);
  expect(collect(() => { readingOf(after, swapped).blockSpanAt(1); })).toEqual(["hint-rejected"]);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm exec vitest run packages/fuzz/src/reading-fallback.test.ts`
Expected: the three new tests FAIL — `readingOf` takes one argument.

- [ ] **Step 3: Implement chain verification**

```ts
// A hint is VERIFIED, never trusted. `lineage` is a process-unique, unforgeable symbol, so this
// cannot be quietly weakened into a length check -- and the swapped-symbol test above exists to
// prove it never is.
//
// Why verification rather than trust: a missed memo is SLOW and correct; folding a txn the doc
// did not actually absorb would be silently WRONG, which is the failure-mode inversion the whole
// architecture refuses (see the spec's decision 4).
const verifies = (chain: readonly HintLink[], fromLineage: symbol, doc: Doc): boolean => {
  if (chain.length === 0) return false;
  if (chain[0]!.beforeLineage !== fromLineage) return false;
  for (let i = 1; i < chain.length; i++) {
    if (chain[i - 1]!.afterLineage !== chain[i]!.beforeLineage) return false;
  }
  return chain[chain.length - 1]!.afterLineage === doc.store.lineage;
};
```

On a memo miss with a hint that verifies: fold each link's txn through `foldTxn` in order, store, and report nothing. On a hint that does not verify: recompute and report `hint-rejected`.

- [ ] **Step 4: Run the tests**

Run: `pnpm exec vitest run packages/fuzz/src/reading-fallback.test.ts`
Expected: PASS.

- [ ] **Step 5: Prove the guard, not the happy path**

Both mutations must go red **through verification rejecting the chain**, never through a wrong answer reaching an assertion. If a mutation makes a test fail on a wrong *value*, the test is asserting the wrong thing — fix the test.

1. Make `verifies` return `true` unconditionally → the two rejection tests must go red.
2. Make `verifies` check only `chain.length > 0` → the **swapped-symbol** test must go red. This is the decay this task exists to prevent.

Record both red counts.

- [ ] **Step 6: Suite, typecheck, commit**

```bash
pnpm test 2>&1 | tail -6
pnpm exec tsc -b; echo "tsc rc=$?"
git add packages/model/src/reading.ts packages/fuzz/src/reading-fallback.test.ts
git commit -m "feat(model): the hint is a chain of triples, verified at every joint

A link is {txn, beforeLineage, afterLineage}, recorded by the seam at apply time when
both stores are in hand, and verification is symbol identity end to end. One txn was the
wrong unit: a local dispatch and a peer arrival in the same frame is the routine
co-typing case, and a single-txn hint would miss its before-endpoint on the second and
recompute the whole frame.

Two red-proofs, because one was not enough. Trusting the hint reddens the rejection
tests; checking only the LENGTH reddens the swapped-symbol test, which is precisely the
mutation a decayed check would wave through. The load-bearing paragraph is now a
load-bearing type."
```

---

## Task 7: `blockInfo`, `hasChildren`, and the effective-type decision

**Files:**
- Modify: `packages/model/src/reading.ts`
- Test: `packages/model/src/reading.test.ts`

**Interfaces:**
- Consumes: `IndexState`, `effectiveOf` (Task 4); the memo (Task 5).
- Produces: `Reading.blockInfo(markerId): BlockInfo | null` and `Reading.hasChildren(parentId): boolean`.

> ### This task also owns a decision handed to it by Task 3's revert
>
> `BlockSpan.structuralType` is deliberately named for what it is: the marker run's own type, with
> no mark resolution. Row 3's callers need the **effective** type, which only exists once this
> task's index does. Decide here, under the cost-class rule and with the index in hand, **either**:
>
> - **`BlockSpan` gains an `effectiveType` field**, resolved through the index at O(1) — cheap now,
>   and it keeps row 3's callers a one-call migration; **or**
> - **callers compose `blockInfo(markerId)`** for effective type and `blockSpan` stays purely
>   positional.
>
> Do not pre-decide this from the plan text. Whichever is chosen, `structuralType` keeps its name —
> the rename is what makes the two meanings unable to be substituted for one another, and it is the
> permanent fix for the incident that produced this note.
>
> **Task 3 (row 3's migration) runs after this task**, and its acceptance is the named regression
> test added during the revert: `- [ ] ` on a `turnInto`-converted list item must mint one
> `checked` mark, not a nested second list.

- [ ] **Step 1: Write the failing tests**

```ts
// append to packages/model/src/reading.test.ts
test("blockInfo: a blockType mark beats the marker run's own type", () => {
  let d = twoBlocks();
  d = apply(d, tx({ origin: "test", agent: "t" }, turnInto(d, pid("t", 1), "list-item", pid("t", 20))));
  expect(readingOf(d).blockInfo(pid("t", 1))?.type).toBe("list-item");
});

test("blockInfo: with no mark, the run's own markerType stands", () => {
  expect(readingOf(twoBlocks()).blockInfo(pid("t", 5))?.type).toBe("heading");
});

test("blockInfo: a parent of \"root\" reads as top-level, and off is the marker's offset", () => {
  const info = readingOf(twoBlocks()).blockInfo(pid("t", 5));
  expect(info?.parent).toBe("root");
  expect(info?.off).toBe(4);
});

test("hasChildren: true for a parent with one child, false for a leaf", () => {
  let d = twoBlocks();
  d = apply(d, tx({ origin: "test", agent: "t" }, indent(d, pid("t", 5), pid("t", 1), pid("t", 21))));
  const r = readingOf(d);
  expect(r.hasChildren(pid("t", 1))).toBe(true);
  expect(r.hasChildren(pid("t", 5))).toBe(false);
});

test("blockInfo and hasChildren are safe on an unknown id", () => {
  const r = readingOf(twoBlocks());
  expect(r.blockInfo(pid("zzz", 9))).toBe(null);
  expect(r.hasChildren(pid("zzz", 9))).toBe(false);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm exec vitest run packages/model/src/reading.test.ts`
Expected: FAIL — `blockInfo is not a function`.

- [ ] **Step 3: Implement both against the index**

```ts
// in readingOf's returned object -- `state` is the memoized IndexState from Task 5
  blockInfo: (markerId) => {
    const off = doc.store.offsetOf(markerId);
    if (off === null) return null;
    const e = state().byMarker.get(serializePositionId(markerId));
    if (e === undefined) return null;
    const { type, parent } = effectiveOf(e);
    return Object.freeze({ markerId, off, type, parent });
  },
  hasChildren: (parentId) => (state().children.get(serializePositionId(parentId)) ?? 0) > 0,
```

`hasChildren` is **one map lookup — no iteration of any kind**. If the implementation grows a loop, it is wrong and the headline is void.

- [ ] **Step 4: Run the tests, then the suite and typecheck**

- [ ] **Step 5: Commit**

```bash
git add packages/model/src/reading.ts packages/model/src/reading.test.ts
git commit -m "feat(model): blockInfo and hasChildren, both off the index

blockInfo is offsetOf plus one lookup; hasChildren is one lookup in the parent-keyed map
and contains no loop, which is the whole point of keying it by parent rather than
'arguably linear'."
```

---

## Task 8: Migrate row 5 — the headline

**Files:**
- Modify: `packages/view-dom/src/mount.ts` — `blockInfoForMarker` (`:70`), `infoForMarker` (`:755`), `isBlockEmpty` (`:780`), `hasChildBlocks` (`:793`), `onEmptyLastLine` (`:806`), and the warning comment at `:740`
- Modify: `packages/view-dom/src/block-info.test.ts`
- Test: `packages/view-dom/src/reading-migration.test.ts` (create — the call-count gate)

**Interfaces:**
- Consumes: the full `Reading` (Task 7).
- Produces: `blockInfoForMarker` and `BlockInfo` re-exported from `mount.ts` for existing importers; behaviour unchanged.

- [ ] **Step 1: Write the call-count gate first**

```ts
// packages/view-dom/src/reading-migration.test.ts
//
// THE HEADLINE, ASSERTED. hasChildBlocks walked every run and called infoForMarker per marker,
// and infoForMarker did [...runs()].find() for a marker id it had been HANDED -- while its own
// caller had already computed the bound via store.blockAt and thrown it away. Counted, never
// timed: this repo has no wall-clock assertions.
test("hasChildBlocks does not materialise runs, at any record size", () => {
  for (const blocks of [8, 64, 512]) {
    const d = buildAgedRecord(blocks);
    let runsCalls = 0;
    const counting = { ...d.store, runs: () => { runsCalls++; return d.store.runs(); } };
    // Mount over { ...d, store: counting } using the same jsdom setup the other mount tests
    // use -- copy it from an existing view-dom test rather than inventing a second harness --
    // then trigger the hasChildBlocks path: place the caret in a list item and press Tab.
    expect(runsCalls, `record of ${blocks} blocks materialised runs()`).toBe(0);
  }
});

test("readingOf looks up rather than builds", () => {
  const d = buildAgedRecord(64);
  readingOf(d).blockAt(1);                       // prime
  let recomputes = 0;
  const restore = debugSetFallbackSinkForTest(() => { recomputes++; });
  try { for (let i = 0; i < 100; i++) readingOf(d).blockAt(1); } finally { restore(); }
  expect(recomputes, "readingOf is building, not looking up").toBe(0);
});
```

- [ ] **Step 2: Run to verify it fails**

Expected: FAIL — `runsCalls` is non-zero and grows with `blocks`. **Record the actual numbers at all three sizes**; they are the before half of the headline.

- [ ] **Step 3: Migrate the four functions**

```ts
// mount.ts:70 -- now a pass-through. The `readAttrs` injection parameter goes away with the
// scan it was there to count; block-info.test.ts moves to Reading in step 5.
export const blockInfoForMarker = (reading: Reading, markerId: PositionId): BlockInfo | null =>
  reading.blockInfo(markerId);

// mount.ts:755 -- `doc` still defaults to THIS binding's live doc-view and the multi-item
// indent/outdent batch still passes its evolving PROBE doc, exactly as before. Every lookup
// goes through the SAME doc param; never re-derive via ctx.getDoc() internally.
const infoForMarker = (markerId: PositionId, doc: Doc = ctx.getDoc()): BlockInfo | null =>
  readingOf(doc).blockInfo(markerId);

// mount.ts:780
const isBlockEmpty = (bi: { markerId: PositionId }): boolean =>
  (readingOf(ctx.getDoc()).blockSpan(bi.markerId)?.text ?? "") === "";

// mount.ts:793 -- the headline. One lookup, no loop.
const hasChildBlocks = (parentId: PositionId): boolean =>
  readingOf(ctx.getDoc()).hasChildren(parentId);

// mount.ts:806 -- "the caret stands on the EMPTY LAST LINE of its block": the char before it
// is a literal "\n" and nothing but the block's own end follows.
const onEmptyLastLine = (caret: number): boolean => {
  if (caret <= 0) return false;
  const span = readingOf(ctx.getDoc()).blockSpanAt(caret);
  if (span === null) return false;
  const within = caret - span.contentStart;
  return within > 0 && within === span.text.length && span.text.endsWith("\n");
};
```

**`isBlockEmpty`'s semantics changed shape and must be checked, not assumed.** The old body answered "is the next live run a marker", which is true for a block containing an island or inline-object — those occupy an offset but contribute no text, so the new `text === ""` test would call such a block empty when the old one did not. Decide against the existing tests: if `view-dom`'s suite goes red here, the old semantics are the contract and `blockSpan` is the wrong query for it — report that as a v1 finding rather than adjusting the test to match the new code.

**Every call site constructs the Reading from the doc it already holds** — including `infoForMarker`'s evolving probe doc, which must keep passing the SAME doc through, exactly as its existing comment demands.

**Nothing else in mount.ts changes.** If a change feels tempting, it belongs in a different slice.

- [ ] **Step 4: Replace the `:740` warning comment**

The comment warns that `blockAt(offsetOf(markerId))` returns the block *before* the right one. That hazard is **real** — it is the marker→block composition, not the caret→block one — and the cure is `blockInfo(markerId)`, which answers the marker question directly. Point the comment at the cure, not at `blockSpanAt`:

```ts
    // The marker question -- "what is THIS marker's block" -- is `Reading.blockInfo(markerId)`.
    // Never re-derive it via blockAt on the marker's own offset: blockAt is strictly preceding,
    // so it answers with the block BEFORE this one. That composition is gone from this file;
    // the trap is pinned by the BOUNDARY test in packages/model/src/reading.test.ts.
```

A warning that survives its cure is marker-archaeology; comments must postdate their reality.

- [ ] **Step 5: Update `block-info.test.ts`**

It counts an injected `readAttrs` on a one-marker fixture. That injection point is gone. Rewrite it against `Reading` — and use a **multi-marker** fixture, because a single-marker fixture cannot distinguish a bounded lookup from a scan, which is what the audit says was wrong with it in the first place.

- [ ] **Step 6: Run everything**

```bash
pnpm exec vitest run packages/view-dom/src/reading-migration.test.ts
pnpm exec vitest run packages/view-dom/
pnpm test 2>&1 | tail -6
pnpm exec tsc -b; echo "tsc rc=$?"
```

- [ ] **Step 7: Prove the call-count gate can fail**

Restore a `[...doc.store.runs()].find(...)` inside `blockInfoForMarker`. The gate **must** go red at all three sizes. Restore.

- [ ] **Step 8: Commit**

```bash
git add packages/view-dom/src/mount.ts packages/view-dom/src/block-info.test.ts packages/view-dom/src/reading-migration.test.ts
git commit -m "refactor(view-dom): row 5 stops throwing away a bound it already computed

hasChildBlocks goes from O(record^2) to O(1). The quadratic was never subtle:
blockInfo(caretOffset) called the summary-guided store.blockAt, got a markerId, and then
blockInfoForMarker did [...runs()].find() to fetch the run for that same id -- and
hasChildBlocks called it once per marker. The bounded implementation existed the whole
time; the interface offered the unbounded method and did not offer the bounded one.

Call-site surgery only: four functions changed, the rest of the file untouched. The :740
warning about composing blockAt by hand is REPLACED rather than left standing, because
the composition it warns about is gone from this file. block-info.test.ts moves to a
multi-marker fixture -- the audit's own note was that a one-marker fixture counts the
right thing at N=1, where a scan and a lookup are indistinguishable."
```

---

## Task 9: Thread the hints at the seams

**Files:**
- Modify: `packages/model/src/reading.ts` (the single `recordHint` construction site)
- Modify: `packages/editor-core/src/store.ts` (record endpoints at `commit` / `applyExternal`)
- Modify: `packages/view-dom/src/mount.ts` (`:1731` probe chain passes its own txs)
- Test: `packages/fuzz/src/reading-fallback.test.ts` (the compound-member gate)

**Interfaces:**
- Consumes: `HintLink` (Task 6) — `{ txn, before: Doc, after: Doc }`, every joint compared on both fields.
- Produces: `recordHint(beforeDoc, txn, afterDoc): HintLink`, and seams emitting `readonly HintLink[]` covering everything applied since the last one.

> ### The unverifiable residual, and how far it CAN be closed
>
> `verifies` proves the **endpoints**. Nothing ties `link.txn` to the `before → after` transition it
> claims to describe — a seam recording `{ txn: someOtherTxn, before: A, after: B }` verifies
> cleanly and folds the wrong transaction. **Read-time verification genuinely cannot close this:**
> applying the txn to check it is recompute-grade, which defeats the entire point of the hint. The
> trust boundary is the seam, and that is final.
>
> **But it can be narrowed from a discipline into a review surface, and it must be.**
>
> 1. **One construction site.** `HintLink` is built only by a shared `recordHint(beforeDoc, txn,
>    afterDoc)` helper colocated with the apply seam. **No caller may assemble a link literal by
>    hand**, enforced by a grep-gate asserting exactly one construction site in the codebase.
>    "Every seam records honestly" is an N-site discipline that decays; "the one function that
>    builds links is honest" is a single-site property one review can hold forever.
> 2. **Construction backstops it in CI, for free.** The differential gate already drives the real
>    seams end to end over the corpus, so a *systematically* dishonest seam diverges from the
>    oracle in CI even though production cannot check any individual link.
>
> Trust narrowed to one audited function, backstopped by construction. That is as closed as this
> class gets — write the brief that way, not as "the seams must be honest."

- [ ] **Step 1: Write the compound-member gate**

```ts
// packages/fuzz/src/reading-fallback.test.ts
test("compound corpus members stay on the fast path AND equal the oracle", () => {
  for (const member of OP_CORPUS) {
    if (member.pending !== undefined) continue;
    const start = buildAgedRecord(8);
    readingOf(start).blockAt(1);                       // prime the memo
    let doc = start;
    const reasons = collect(() => {
      const txns = member.txns(start);
      for (const [i, next] of member.steps(start).entries()) {
        const link = { txn: txns[i]!, beforeLineage: doc.store.lineage, afterLineage: next.store.lineage };
        expect(readingOf(next, [link]).blockInfo(firstMarkerOf(next)))
          .toEqual(readingOf(next).blockInfo(firstMarkerOf(next)));  // hinted === recomputed
        doc = next;
      }
    });
    expect(reasons, `corpus shape "${member.name}" left the fast path`).toEqual([]);
  }
});

// THE TWO-TXNS-ONE-READ SHAPE -- the reason the hint is a chain rather than one txn. A local
// dispatch and a peer arrival landing in the same frame is the ROUTINE co-typing case, and a
// single-txn hint would miss its before-endpoint on the second and recompute the whole frame.
test("two transactions between two reads stay on the fast path", () => {
  const start = buildAgedRecord(8);
  readingOf(start).blockAt(1);
  const local = applyLocal(start);            // a dispatch
  const after = applyPeer(local);             // a peer arrival, same frame
  const chain = [
    { txn: localTxn, beforeLineage: start.store.lineage, afterLineage: local.store.lineage },
    { txn: peerTxn,  beforeLineage: local.store.lineage, afterLineage: after.store.lineage },
  ];
  expect(collect(() => { readingOf(after, chain).blockAt(1); })).toEqual([]);
});
```

If the input-rule and indent-batch shapes are not already corpus members, add them here **with measured deltas**, per the corpus's admission standard — a member is what it does, not what it is named.

- [ ] **Step 2: Run to verify it fails**

Expected: FAIL with `foreign-lineage` reasons — the seams do not yet emit hints.

- [ ] **Step 3: Record endpoints at apply time**

```ts
// packages/editor-core/src/store.ts -- at each site that advances the log (commit, undoRedo,
// applyExternal), around the existing apply. Capture BOTH endpoints here, at the only moment
// both stores are in hand: reconstructing them later is exactly the guess verification rejects.
const before = doc.store.lineage;
const next = apply(doc, txn);
hints.push({ txn, beforeLineage: before, afterLineage: next.store.lineage });
```

The accumulated chain is handed to the next `readingOf` and cleared. A chain that is never consumed is dropped, not retained — it is a hint, not a log, and keeping it would be the second stateful document-tracker decision 4 rejected.

- [ ] **Step 4: Pass the probe chain's own transactions**

`mount.ts:1731` builds `probe = apply(probe, tx(...))` in a loop, so it *has* every tx in order. Accumulate them into a chain and pass it. This is within row 5's call-site surgery.

- [ ] **Step 5: Run the gate, then the whole suite**

- [ ] **Step 6: Prove it with the corrupt-hint mutation**

Corrupt a hint at one seam. The compound gate must go red **via `hint-rejected`**, never via a wrong answer.

- [ ] **Step 7: Commit**

```bash
git add packages/editor-core/src/store.ts packages/view-dom/src/mount.ts packages/fuzz/src/reading-fallback.test.ts packages/fuzz/src/op-corpus.ts
git commit -m "feat(seams): dispatch, applyExternal and the probe chain say what they applied

A (state, txn) => state that never receives a txn is a fold in name only, and input rules
fire on Space -- so without this the milestone's own headline path recomputed on every
list conversion and every Tab. Each seam records its lineage endpoints AT APPLY TIME,
when both stores are in hand; reconstructing them later is the guess verification exists
to reject. The probe chain at mount.ts:1731 already had its txs and now passes them."
```

---

## Task 10: The report, the record, and the honest numbers

**Files:**
- Create: `.superpowers/sdd/2026-08-04-reading-api-v1/report.md`
- Modify: `docs/roadmap.zettel` (via `zettel append`)
- Modify: `docs/superpowers/specs/2026-08-04-reading-api-v1-design.md` (findings, if any)

- [ ] **Step 1: Re-run everything from a clean tree**

```bash
git status --short          # must be empty -- mutation probes only ever run from a clean tree
pnpm test 2>&1 | tail -6
pnpm exec tsc -b; echo "tsc rc=$?"
```

A probe's `git checkout --` has already destroyed an uncommitted edit once in this project. Clean tree, every time.

- [ ] **Step 2: Write the report, leading with the headline**

Lead with `hasChildBlocks`: quadratic → O(1), with the **measured** before/after `runs()` call counts at 8, 64 and 512 blocks from Task 8 Step 2. That sentence is what the launch material will want.

Then, in the house style: every mutation probe run and its red count; the suite delta measured against Task 0's baseline, never assumed; every gate that had to be re-proven; and — most important — anything the implementation refuted about this plan. **The plan is a record of what was planned, not what shipped.** Three briefs on the last branch carried plan defects into implementation; if a snippet here was wrong, say so in the report rather than quietly fixing it.

- [ ] **Step 3: Append to the roadmap record**

Under a seat of this session's own (`agent/…`), flag **before** the subcommand:

```bash
zettel --agent agent/<seat> append /absolute/path/docs/roadmap.zettel "<text>"
```

> **⚠️ DO NOT APPEND FROM THIS STEP. Julian's Ruling 2 (2026-08-04): the append is DRAFTED and
> HELD.** The text to post lives at `.superpowers/sdd/2026-08-04-reading-api-v1/roadmap-append-draft.md`
> and is Julian's to review and post. **Take the prose from the draft, never from the line below.**

~~State: v1 landed; the acceptance sentence as amended (*bounded on the memo-hit and verified-hint
paths; every other read recomputes, counted, reasoned, and pinned*); the measured headline; and the
named follow-up list unchanged — row 2, the panel's anchor-snippet, `enumerateHostBindings`. Quote a
replica identity (txn count + digest) with any claim about record state.~~

**STRUCK 2026-08-04, by the whole-branch review's fix wave.** The parenthetical is **false**: the
verified-hint path folds in **O(markers)** per txn (`foldTxn` copies `byMarker` and recomputes
`childCounts`), so only the *memo-hit* path is bounded. The corrected sentence is in the draft.

This line is struck rather than deleted because striking preserves what was planned — but it is
struck **loudly**, because unlike the rest of this plan it was not a record of intent: it was a live
instruction pointing an executor at an **append-only** record. A wrong sentence written there is
permanent, with a correction beside it forever. Drafts are cheap; tombstones are not.

- [ ] **Step 4: Check the anchor-snippet question and report the answer**

The spec names it as the scheduled test of whether v1 survives a third caller: *the text of the span an arrival points at, plus a bounded neighbourhood* — expressible as `spanOf(id)` + context, or not. Answer it against the shipped interface and **report either outcome**. If v1 cannot express it without a breaking change, that is a v1 finding to bring back, not a thing to route around.

- [ ] **Step 5: Commit**

```bash
git add .superpowers/sdd/2026-08-04-reading-api-v1/report.md docs/roadmap.zettel docs/superpowers/specs/2026-08-04-reading-api-v1-design.md
git commit -m "report: Reading API v1 -- the headline, the numbers, and what the build refuted"
```

- [ ] **Step 6: Stop before merging**

Do not merge and do not push. Report back with the numbers and let Julian decide.
