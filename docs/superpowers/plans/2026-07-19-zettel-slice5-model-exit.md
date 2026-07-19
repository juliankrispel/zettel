# Zettel Slice 5 — Model Exit (tombstones + 100k fuzz) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the sequence model converge under genuine cross-agent concurrency by retaining tombstones for deleted positions (exact re-anchoring, no `survivorsBefore` heuristic), then verify convergence + projection totality + correction determinism at 100k fuzz iterations, and write the human-sampled correction-reasonableness verdict.

**Architecture:** Deleted positions are marked dead and RETAINED in the run sequence. Two coordinate systems: *live offset* (index among live positions — what materialize/projection/users see, externally unchanged) and *full order* (all positions including tombstones — for anchor resolution and insert placement). `offsetOf(id)` returns the live offset, and for a *dead* id it returns the exact collapse-point live offset (the tombstone is retained, so this is exact). Re-anchoring an insert whose `after` is deleted simply finds the tombstone and inserts after it. `survivorsBefore` is deleted.

**Tech Stack:** pnpm workspaces, TypeScript 7 strict, Vitest, fast-check.

## Global Constraints

- `@zettel/model` zero runtime deps, no DOM. `@zettel/projection` no DOM. TS strict + `noUncheckedIndexedAccess` + `verbatimModuleSyntax`.
- No classes. Sequence is truth. Convergence is non-negotiable — a divergence is a bug to fix, never a bound to accept.
- Tombstones are retained unboundedly (compaction is the M1 store's job — log, don't build).
- Live-facing behavior (materialize, projection, `positionCount`, live offsets) is EXTERNALLY UNCHANGED — tombstones are invisible to consumers.
- Every fuzz counterexample becomes a committed named regression test. Conventional commits; commit per task; stage only each task's files (never `git add -A`).

## The confirmed divergence (drives Task 1)

```
base "BA": B=b:0@0, A=a:0@1;  t1 deletes b:0;  t2 inserts "Y" after b:0
LEFT  apply(apply(base,t1), rebase(t2,t1)) = "AY"
RIGHT apply(apply(base,t2), rebase(t1,t2)) = "YA"   ← must both be "YA"
```

---

## File Structure

```
packages/model/src/
  runs.ts        # MODIFY: `deleted?: boolean` on each run variant; liveLength(r)
  doc.ts         # MODIFY: positionCount/positionIdAt/offsetOf/materialize tombstone-aware; isDeleted(doc,id)
  ops.ts         # MODIFY: applyOp splice marks-dead instead of removing; exact insert placement; recompress live/dead boundary
  anchor.ts      # MODIFY: resolveAnchor exact via offsetOf+isDeleted; DELETE survivorsBefore
  islands.ts     # MODIFY (Task 5, if needed): retain removed row/col ids as dead entries
  *.test.ts
packages/projection/src/
  project.ts     # MODIFY: skip dead runs (don't advance live offset for them)
packages/fuzz/src/
  arbitraries.ts # MODIFY: multi-agent interleaved bases; deletion-heavy ops
  properties.ts  # MODIFY: convergence properties run under broadened generators
  properties.test.ts # MODIFY: broadened block; regression corpus entry
  regressions/   # the "BA" divergence as a named test
package.json     # MODIFY (Task 6): fuzz:exhaustive script (100k)
docs/correction-verdict.md # CREATE (Task 7)
```

---

### Task 1: ADR + cross-agent divergence regression (corpus, RED) + broadened generators

**Files:**
- Create: `docs/decisions/006-tombstones-cross-agent-convergence.md`, `packages/fuzz/src/regressions/002-cross-agent-reanchor.test.ts`
- Modify: `packages/fuzz/src/arbitraries.ts`

**Interfaces:**
- Produces: ADR 006 pinning the tombstone decision; the "BA" divergence as a named regression-corpus test (`test.fails`, so the suite stays green while documenting the bug — Task 3 flips it); broadened `arbMultiAgentBase` / deletion-heavy edit generators.

- [ ] **Step 0: Write ADR 006** — `docs/decisions/006-tombstones-cross-agent-convergence.md`

Terse ADR pinning, at minimum:
- **Status/context:** the confirmed cross-agent re-anchor divergence (the "BA" case); this supersedes the "first cut" comments in `anchor.ts` (`survivorsBefore`) and `islands.ts` (`insertOrdered`).
- **Decision — representation:** dead positions are retained as **dead runs in the sequence** (a `deleted` flag on runs; a partial delete splits the run so a run is uniformly live or dead) — NOT a side-set of ids, because a tombstone's entire value is preserving the dead position's *document order*, which a bare `Set` cannot.
- **Decision — two address spaces:** *live/visible offset* (skips dead) vs *full order* (includes dead). Naming convention: every `doc.ts` function's doc-comment declares which space it consumes/returns; `positionCount`/`positionIdAt`/`offsetOf`/`materialize` are LIVE-space; tombstones are visible only to anchor resolution / insert placement / `isDeleted`.
- **Decision — GC deferred:** safe tombstone compaction needs version-vector "all peers have seen this delete" machinery (sync-layer); unbounded retention is accepted for M0. Logged, not built.
- **Consequence:** `survivorsBefore` is deleted; re-anchoring is exact.

- [ ] **Step 1: Write the divergence regression** — `packages/fuzz/src/regressions/002-cross-agent-reanchor.test.ts` (uses the bare `@zettel/model` specifier)

```ts
import { expect, test } from "vitest";
import { pid, text, doc, materialize, spliceAt, tx, apply, rebase } from "@zettel/model";

// Cross-agent re-anchor: a deleted anchor must re-anchor to its exact (tombstoned) spot.
// KNOWN-FAILING until Task 3's tombstone fix — `test.fails` keeps the suite green while
// asserting the divergence really is present. Task 3 flips `test.fails` -> `test`.
test.fails("regression: cross-agent delete + insert-after-deleted converge (RED until Task 3)", () => {
  const base = doc(text(pid("b", 0), "B"), text(pid("a", 0), "A")); // "BA" from two agents
  const t1 = tx({ origin: "x", agent: "x" }, spliceAt(base, 0, 1));                          // delete b:0
  const t2 = tx({ origin: "y", agent: "y" }, spliceAt(base, 1, 0, [text(pid("y", 0), "Y")])); // insert Y after b:0
  const left = materialize(apply(apply(base, t1), rebase(t2, t1)));
  const right = materialize(apply(apply(base, t2), rebase(t1, t2)));
  expect(left).toBe(right);  // currently "AY" !== "YA"
  expect(left).toBe("YA");
});
```

- [ ] **Step 2: Run — expect PASS** (the `test.fails` passes *because* the body diverges — this confirms the bug exists while keeping the suite green). Record that the underlying divergence is `"AY" !== "YA"`.

Run: `pnpm vitest run packages/model/src/regressions.test.ts`
Expected: PASS (the `test.fails` wrapper passes because the assertions inside fail).

- [ ] **Step 3: Broaden `arbitraries.ts`** — a multi-agent, deletion-heavy base + edit pair

Add (keep existing generators intact):
```ts
// A base built by interleaving inserts from >=3 agents so positions from different
// agents are adjacent in document order (the cross-agent re-anchor risk surface).
export const arbMultiAgentBase: fc.Arbitrary<Doc> = fc.array(
  fc.record({ agent: fc.constantFrom("p", "q", "r"), ch: fc.stringMatching(/^[a-z]$/) }),
  { minLength: 1, maxLength: 8 },
).map((cells) => {
  const runs = cells.filter((c) => c.ch).map((c, i) => text(pid(c.agent, i), c.ch));
  return doc(...runs);
});

// Deletion-heavy edit: delete a range and/or insert after an arbitrary existing position.
const arbCrossEdit = (base: Doc, agent: string): fc.Arbitrary<Transaction> => {
  const n = positionCount(base);
  return fc.record({ at: fc.integer({ min: 0, max: n }), del: fc.integer({ min: 0, max: Math.min(4, n) }), ins: fc.stringMatching(/^[A-Z]{0,2}$/) })
    .map(({ at, del, ins }) => {
      const off = Math.min(at, n), delCount = Math.min(del, n - off);
      const content = ins.length ? [text(pid(agent, 0), ins)] : undefined;
      return tx({ origin: agent, agent }, spliceAt(base, off, delCount, content));
    });
};

export const arbCrossPair = (base: Doc): fc.Arbitrary<[Transaction, Transaction]> =>
  fc.tuple(arbCrossEdit(base, "s"), arbCrossEdit(base, "t"));
```

- [ ] **Step 4: Commit the RED regression + generators**

```bash
git add docs/decisions/006-tombstones-cross-agent-convergence.md packages/fuzz/src/regressions/002-cross-agent-reanchor.test.ts packages/fuzz/src/arbitraries.ts
git commit -m "docs+test: ADR 006 tombstones + RED cross-agent re-anchor regression (test.fails) + multi-agent generators"
```
> The regression uses `test.fails` so the suite stays GREEN (the wrapper passes because the body diverges). Task 3 flips it to `test(...)` after the tombstone fix. This is the house rule: every counterexample is a committed, named regression in the corpus before the fix lands.

---

### Task 2: Tombstone data model (runs + doc offset functions)

**Files:**
- Modify: `packages/model/src/runs.ts`, `packages/model/src/doc.ts`
- Test: `packages/model/src/doc.test.ts` (append)

**Interfaces:**
- Produces:
  - each `Run` variant gains `readonly deleted?: boolean`.
  - `liveLength(r): number` — `r.deleted ? 0 : runLength(r)`.
  - `positionCount(doc)` counts live only; `positionIdAt(doc, liveOffset)` maps a live offset to an id (skips dead); `offsetOf(doc, id)` returns the LIVE offset, and for a *dead* id the exact collapse-point live offset; `materialize` skips dead runs; `isDeleted(doc, id): boolean`.

- [ ] **Step 1: Write failing tests** — `doc.test.ts` (append)

```ts
import { runLength, liveLength } from "./runs.js";
import { isDeleted } from "./doc.js";

test("a dead run has liveLength 0 but retains full runLength", () => {
  const dead = { kind: "text", startId: pid("a", 0), text: "ab", attrs: {}, deleted: true } as const;
  expect(runLength(dead)).toBe(2);
  expect(liveLength(dead)).toBe(0);
});

test("positionCount/materialize skip dead runs; offsetOf gives the collapse point for a dead id", () => {
  const d = doc(
    { kind: "text", startId: pid("b", 0), text: "B", attrs: {}, deleted: true }, // dead B
    text(pid("a", 0), "A"),                                                        // live A
  );
  expect(positionCount(d)).toBe(1);         // only A is live
  expect(materialize(d)).toBe("A");
  expect(offsetOf(d, pid("a", 0))).toBe(0); // A at live offset 0
  expect(offsetOf(d, pid("b", 0))).toBe(0); // dead B collapses to live offset 0 (before A)
  expect(isDeleted(d, pid("b", 0))).toBe(true);
  expect(isDeleted(d, pid("a", 0))).toBe(false);
});
```

- [ ] **Step 2: Run — expect FAIL** (`liveLength`/`isDeleted` undefined; `deleted` not honored).

- [ ] **Step 3: Update `runs.ts`**

Add `readonly deleted?: boolean;` to `TextRun`, `MarkerRun`, `IslandRun`, `InlineObjectRun`. Keep `runLength` as the FULL span; add:
```ts
export const liveLength = (r: Run): number => (r.deleted ? 0 : runLength(r));
```

- [ ] **Step 4: Update `doc.ts`** — tombstone-aware functions

> ADDRESS-SPACE NAMING CONVENTION (per ADR 006): every exported `doc.ts` function gets a one-line doc-comment declaring which space it speaks — LIVE (skips tombstones: `positionCount`, `positionIdAt`, `offsetOf` return, `materialize`) vs FULL (includes tombstones: `isDeleted`, and the internal `runContains` walk). This is the main new bug surface — be explicit so callers never mix spaces.

```ts
import { runLength, liveLength, type Run } from "./runs.js";

export const positionCount = (doc: Doc): number => doc.runs.reduce((n, r) => n + liveLength(r), 0);

export const positionIdAt = (doc: Doc, offset: number): PositionId => {
  let acc = 0;
  for (const r of doc.runs) {
    if (r.deleted) continue;            // dead runs contribute no live positions
    const len = runLength(r);
    if (offset < acc + len) return atomOrTextIdAt(r, offset - acc);
    acc += len;
  }
  throw new RangeError(`offset ${offset} out of range (live count ${acc})`);
};

// Live offset of a position; for a DEAD position, the live count before it (collapse point).
export const offsetOf = (doc: Doc, id: PositionId): number | null => {
  let acc = 0;
  for (const r of doc.runs) {
    const here = runContains(r, id); // does this run cover `id`? (agent+counter range for text, id equality for atoms)
    if (here.found) {
      if (r.deleted) return acc;                       // collapse point
      return r.kind === "text" ? acc + here.within : acc; // live position's own offset
    }
    acc += liveLength(r);
  }
  return null;
};

export const isDeleted = (doc: Doc, id: PositionId): boolean => {
  for (const r of doc.runs) if (runContains(r, id).found) return r.deleted === true;
  return false;
};

export const materialize = (doc: Doc): string =>
  doc.runs.filter((r) => !r.deleted).map((r) => (r.kind === "text" ? r.text : r.kind === "marker" ? " " : "￼")).join("");
```
Add the small helpers `atomOrTextIdAt(r, i)` (the existing `atomId`/text logic: atom → `r.id`, text → `pid(startId.agent, startId.counter+i)`) and `runContains(r, id)` (returns `{found, within}`: for text, agent match + counter in `[startId.counter, startId.counter+text.length)`, `within = id.counter-startId.counter`; for atoms, `pidEquals(r.id, id)`). Refactor the existing `atomId` usage into these.

- [ ] **Step 5: Run — expect PASS** (`pnpm test` — existing doc tests still pass because no run is `deleted` in them; `pnpm typecheck`).

- [ ] **Step 6: Commit**

```bash
git add packages/model/src/runs.ts packages/model/src/doc.ts packages/model/src/doc.test.ts
git commit -m "feat(model): tombstone-aware doc functions (deleted runs, liveLength, isDeleted, collapse-point offsetOf)"
```

---

### Task 3: applyOp marks-dead + exact re-anchor + resolveAnchor (turns the divergence GREEN)

**Files:**
- Modify: `packages/model/src/ops.ts`, `packages/model/src/anchor.ts`
- Modify: `packages/fuzz/src/regressions/002-cross-agent-reanchor.test.ts` (flip `test.fails` → `test`)
- Test: `packages/model/src/ops.test.ts` (append)

**Interfaces:**
- Consumes: `runContains`/`isDeleted`/`offsetOf`, `liveLength`.
- Produces: `applyOp` splice-delete marks positions dead (retained), insert places exactly after `after` (live or dead), `recompress` never merges across a live/dead boundary; `resolveAnchor` exact via `offsetOf`+`isDeleted`; `survivorsBefore` DELETED.

- [ ] **Step 1: Write failing tests** — `ops.test.ts` (append)

```ts
import { isDeleted } from "./doc.js";

test("delete marks positions dead (retained as tombstones), not removed", () => {
  const d = doc(text(pid("a", 0), "abc"));
  const d2 = applyOp(d, spliceAt(d, 1, 1)); // delete 'b'
  expect(materialize(d2)).toBe("ac");
  expect(isDeleted(d2, pid("a", 1))).toBe(true);  // 'b' retained as tombstone
});

test("insert after a deleted anchor lands exactly at the tombstone", () => {
  const base = doc(text(pid("b", 0), "B"), text(pid("a", 0), "A"));
  const deleted = applyOp(base, spliceAt(base, 0, 1)); // tombstone b:0
  const op = { op: "splice" as const, deleteIds: [], insert: { after: pid("b", 0), content: [text(pid("y", 0), "Y")] } };
  expect(materialize(applyOp(deleted, op))).toBe("YA"); // Y goes where B was, before A
});
```

- [ ] **Step 2: Run — expect FAIL.**

- [ ] **Step 3: Rewrite the `applyOp` splice branch (`ops.ts`)** — mark dead, exact insert, boundary-aware recompress

Replace the delete-by-filter with mark-dead, and place inserts after the found (possibly-dead) `after`:
```ts
// (inside applyOp, splice branch — after path routing / mark / island branches)
const del = new Set(op.deleteIds.map(key));
type Atom = { id: PositionId; run: Run; index: number; deleted: boolean };
const atoms: Atom[] = [];
for (const r of doc.runs)
  for (let i = 0; i < runLength(r); i++) {
    const id = idOfPositionInRun(r, i);
    atoms.push({ id, run: r, index: i, deleted: r.deleted === true || del.has(key(id)) }); // mark, don't drop
  }
const out: Atom[] = [];
const insert = op.insert;
const content: Atom[] = [];
if (insert) for (const r of insert.content) for (let i = 0; i < runLength(r); i++) content.push({ id: idOfPositionInRun(r, i), run: r, index: i, deleted: false });
if (insert && insert.after === "doc-start") out.push(...content);
for (const a of atoms) {
  out.push(a);
  if (insert && insert.after !== "doc-start" && pidEquals(a.id, insert.after)) out.push(...content);
}
return { runs: recompress(out), markOps: doc.markOps };
```
Update `recompress` to carry and split on `deleted`: build each run with `deleted` from its atom, and the merge condition additionally requires `last.deleted === a.deleted`:
```ts
const recompress = (atoms: { id: PositionId; run: Run; index: number; deleted: boolean }[]): Run[] => {
  const runs: Run[] = [];
  for (const a of atoms) {
    const last = runs[runs.length - 1];
    if (a.run.kind !== "text") { runs.push(a.deleted ? { ...a.run, deleted: true } : { ...a.run, deleted: false }); continue; }
    const ch = a.run.text[a.index]!;
    if (last && last.kind === "text" && (last.deleted === true) === a.deleted && last.attrs === a.run.attrs &&
        last.startId.agent === a.id.agent && last.startId.counter + last.text.length === a.id.counter) {
      runs[runs.length - 1] = { ...last, text: last.text + ch };
    } else runs.push(a.deleted ? { kind: "text", startId: a.id, text: ch, attrs: a.run.attrs, deleted: true } : { kind: "text", startId: a.id, text: ch, attrs: a.run.attrs });
  }
  return runs;
};
```
Remove the `anchorPresent`/`collapseIndex`/`survivorsBefore(atoms, after)` machinery entirely — with tombstones the `after` id is always retained, so the exact-match loop above always finds it. (Defensive: if `after` is genuinely absent — a foreign id — the loop simply doesn't emit; acceptable, and unreachable for well-formed ops. Keep a comment.)

- [ ] **Step 4: Rewrite `resolveAnchor` and DELETE `survivorsBefore` (`anchor.ts`)**

```ts
import { positionCount, offsetOf, isDeleted, type Doc } from "./doc.js";

export const resolveAnchor = (doc: Doc, a: Anchor): number => {
  if (a.ref === "doc-start") return 0;
  if (a.ref === "doc-end") return positionCount(doc);
  const at = offsetOf(doc, a.ref);
  if (at === null) return positionCount(doc); // foreign ref -> end (defensive, unreachable for in-doc anchors)
  if (isDeleted(doc, a.ref)) return at;        // dead ref: exact collapse point, bias has no live width
  return a.bias === "after" ? at + 1 : at;     // live ref
};
```
Delete the `survivorsBefore` function entirely.

- [ ] **Step 5: Flip `packages/fuzz/src/regressions/002-cross-agent-reanchor.test.ts` from `test.fails(...)` to `test(...)` (it now genuinely passes), then run.**

- [ ] **Step 6: Run — expect PASS**, INCLUDING: the "BA" regression now green; the four M0 convergence tests; all Slice 2/3/4 convergence tests; full `pnpm test`; `pnpm typecheck`. If ANY prior convergence test regresses, STOP and report — the tombstone rewrite must preserve them.

- [ ] **Step 7: Commit**

```bash
git add packages/model/src/ops.ts packages/model/src/anchor.ts packages/model/src/ops.test.ts packages/fuzz/src/regressions/002-cross-agent-reanchor.test.ts
git commit -m "feat(model): tombstone re-anchoring — delete marks dead, insert-after exact, survivorsBefore removed; cross-agent convergence green"
```

---

### Task 4: Projection skips tombstones

**Files:**
- Modify: `packages/projection/src/project.ts`
- Test: `packages/projection/src/project.test.ts` (append)

**Interfaces:**
- Produces: `project` skips dead runs (no live offset advance, no node emitted), staying pure and total; `attributesAt`/offset accounting stays in live-offset space.

- [ ] **Step 1: Write failing test** — `project.test.ts` (append)

```ts
test("projection ignores tombstoned runs", () => {
  const d = doc(
    marker(pid("a", 0), "paragraph"),
    { kind: "text", startId: pid("a", 1), text: "X", attrs: {}, deleted: true }, // dead
    text(pid("a", 2), "ab"),
  );
  const block = project(d).children[0]!;
  expect(block.inline.map((i) => ("text" in i ? i.text : "")).join("")).toBe("ab"); // dead X not rendered
});
```

- [ ] **Step 2: Run — expect FAIL** (dead run rendered / offset misaligned).

- [ ] **Step 3: Update `project.ts`** — skip dead runs at the top of the run loop

```ts
for (const r of doc.runs) {
  if (r.deleted) continue; // tombstone: invisible to projection, contributes no live offset
  // ... existing marker/inline-object/island/text handling ...
}
```
(Confirm `attributesAt` uses the same live-offset space — it does, because `resolveAnchor`/`offsetOf` now return live offsets.)

- [ ] **Step 4: Run — expect PASS** (`pnpm test` + `pnpm typecheck`).

- [ ] **Step 5: Commit**

```bash
git add packages/projection/src/project.ts packages/projection/src/project.test.ts
git commit -m "feat(projection): skip tombstoned runs (invisible to the projected tree)"
```

---

### Task 5: Broadened fuzz at 2k + id-list convergence

**Files:**
- Modify: `packages/fuzz/src/properties.ts`, `packages/fuzz/src/properties.test.ts`, `packages/fuzz/src/arbitraries.ts`
- Modify (only if divergence found): `packages/model/src/islands.ts`

**Interfaces:**
- Produces: the cross-agent convergence property wired over `arbMultiAgentBase`/`arbCrossPair` at numRuns 2000; a table-structural convergence check under concurrent same-list inserts. Any divergence → regression + fix.

- [ ] **Step 1: Wire a cross-agent convergence property block** — `properties.test.ts`

```ts
import { arbMultiAgentBase, arbCrossPair } from "./arbitraries.js";
import { convergence, anchorStability } from "./properties.js"; // reuse existing

test("cross-agent convergence holds over multi-agent deletion-heavy pairs", () => {
  fc.assert(fc.property(arbMultiAgentBase.chain((base) => arbCrossPair(base).map((pair) => ({ base, pair }))),
    ({ base, pair: [t1, t2] }) => { convergence(base, t1, t2); anchorStability(base, t1, t2); }),
    { numRuns: 2000 });
});
```

- [ ] **Step 2: Run — expect PASS** (tombstones from Task 3 make cross-agent converge). If it FAILS, capture the shrunk counterexample, add it as a named regression, and fix the model (do NOT weaken the property). Record the RED→GREEN.

- [ ] **Step 2b: Add a `nonInterleaving` property + a multi-char coincident-insert generator** — the quality oracle convergence alone misses

Convergence only asserts both orders AGREE; it does NOT assert they agree on something *sensible*. Two agents concurrently inserting multi-char blocks (`"Hello"`, `"World"`) at the SAME anchor can converge to interleaved garbage (`"HWeolrllod"`). Add a generator that forces this shape and a property that asserts each agent's block lands CONTIGUOUS (Fugue's "maximal non-interleaving"):

```ts
// arbitraries.ts — two agents each insert a distinct multi-char block at the SAME offset.
export const arbCoincidentInsertTriple = (base: Doc): fc.Arbitrary<[Transaction, Transaction, Transaction]> => {
  const n = positionCount(base);
  return fc.record({ at: fc.integer({ min: 0, max: n }) }).map(({ at }) => {
    const off = Math.min(at, n);
    return [
      tx({ origin: "a", agent: "a" }, spliceAt(base, off, 0, [text(pid("a", 0), "AAA")])),
      tx({ origin: "b", agent: "b" }, spliceAt(base, off, 0, [text(pid("b", 0), "BBB")])),
      tx({ origin: "c", agent: "c" }, spliceAt(base, off, 0, [text(pid("c", 0), "CCC")])),
    ];
  });
};
```
```ts
// properties.ts — each agent's inserted block must appear as a contiguous substring in every
// interleaving order (assert AAA, BBB, CCC each occur intact, none shredded).
export const nonInterleaving = (base: Doc, t1: Transaction, t2: Transaction, t3: Transaction): void => {
  const applyAll = (order: Transaction[]): string => { /* rebase each over composed prefix, materialize */ };
  const orders = [[t1, t2, t3], [t3, t2, t1], [t2, t3, t1]];
  for (const o of orders) {
    const s = applyAll(o);
    for (const block of ["AAA", "BBB", "CCC"]) if (!s.includes(block)) throw new Error(`interleaved: ${JSON.stringify(s)} shreds ${block}`);
  }
  // and convergence across the orders (all materialize equal)
};
```
Wire it at numRuns 2000. **If it FAILS** (three-way interleaving is the likely culprit — the pairwise block-re-anchor tiebreak may not compose for triples), that is a genuine finding: capture the counterexample as a named regression, and fix the insert-ordering rule (a Fugue/RGA-style origin-and-side rule that composes for N-way), recording it in ADR 006. Do NOT weaken the property.

- [ ] **Step 3: Stress table structural concurrency** — add concurrent same-anchor addRow/addColumn to the island generators (from Slice 3's `arbTableEdit`, allow both agents to add after the same row/col). Run `tableConvergence` over it at 2000.

- [ ] **Step 4: If `insertOrdered` diverges** — apply the tombstone principle to `islands.ts` row/col id-lists: retain removed ids as dead entries and place concurrent inserts relative to the retained (possibly-dead) anchor, exactly as the sequence does. Add a named regression. If it does NOT diverge at 2000, note that in the report and defer (Task 6's 100k is the real test).

- [ ] **Step 5: Commit**

```bash
git add packages/fuzz/src/arbitraries.ts packages/fuzz/src/properties.ts packages/fuzz/src/properties.test.ts
git commit -m "test(fuzz): cross-agent convergence + table structural concurrency at 2k"
```

---

### Task 6: 100k exhaustive run

**Files:**
- Modify: root `package.json`
- Create: `packages/fuzz/src/exhaustive.test.ts`

**Interfaces:**
- Produces: a `fuzz:exhaustive` script running every convergence/totality/determinism property at 100k, separate from the default `pnpm test` (which stays at 2k). Confirms the model exit criterion.

- [ ] **Step 1: Create `exhaustive.test.ts`** — the full property set at 100k, guarded so it only runs on demand

```ts
import { test } from "vitest";
import fc from "fast-check";
// import all base/pair arbitraries + all properties, mirror the property blocks but with numRuns: 100_000.
// Gate on an env flag so it's excluded from the default run:
const RUN = process.env["ZETTEL_EXHAUSTIVE"] === "1";
(RUN ? test : test.skip)("exhaustive: all convergence/totality/determinism properties at 100k", () => {
  // ... fc.assert(..., { numRuns: 100_000 }) for each property family (splice/mark, island, marker, cross-agent) ...
});
```
> Import the existing arbitraries/properties; do not duplicate their logic. If 100k for every family is too slow to complete in a reasonable wall-clock, split into per-family `test`s each at 100k and document per-family timing in the report; if a family is intractably slow on the naive store, cap it at the highest count that completes and record the number (per Global Constraints — do not optimize the store, that is M1).

- [ ] **Step 2: Add the script** — root `package.json`

```json
"scripts": {
  "fuzz:exhaustive": "ZETTEL_EXHAUSTIVE=1 vitest run packages/fuzz/src/exhaustive.test.ts"
}
```

- [ ] **Step 3: Run it** — `pnpm fuzz:exhaustive`

Expected: PASS (or, if a divergence surfaces at scale that 2k missed, capture it as a regression and fix — that is the point of 100k). Record the wall-clock and any per-family caps.

- [ ] **Step 4: Confirm default `pnpm test` still fast** (exhaustive is skipped without the env flag).

- [ ] **Step 5: Commit**

```bash
git add package.json packages/fuzz/src/exhaustive.test.ts
git commit -m "test(fuzz): fuzz:exhaustive script — 100k convergence/totality/determinism"
```

---

### Task 7: Correction-reasonableness verdict

**Files:**
- Create: `docs/correction-verdict.md`
- Optional: `packages/fuzz/src/sample-corrections.ts` (a script that prints N weird docs + their projected trees for human review)

**Interfaces:**
- Produces: a written verdict (the handover's M0 exit requirement) on whether corrections produce *reasonable* — not merely renderable — output, backed by concrete sampled cases.

- [ ] **Step 1: Write a sampler** — `packages/fuzz/src/sample-corrections.ts`

A `tsx`-runnable script that generates ~20 weird documents (orphaned/cyclic/invalid-nested markers, concurrent block-property edits, deleted-then-reanchored content) and prints each doc's `materialize` + `project` tree + any `corrections(doc)` repairs, so a human can judge whether each rendering is sensible.

- [ ] **Step 2: Run it, review the samples, and write `docs/correction-verdict.md`**

The verdict documents: the sampled categories, for each whether the corrected output is reasonable (with the concrete example), any category where the correction is *technically total but arguably surprising* (e.g. cycle → flat-at-root rather than nearest-valid-ancestor), and an overall PASS/CONCERNS verdict against "reasonable, not just renderable." Surface the notable/surprising samples to Julian for the human sign-off the handover requires.

- [ ] **Step 3: Commit**

```bash
git add docs/correction-verdict.md packages/fuzz/src/sample-corrections.ts
git commit -m "docs: correction-reasonableness verdict (M0 exit) with sampled cases"
```

---

## Slice exit check (the M0 model exit)

- [ ] `pnpm test` green across all three packages; `pnpm typecheck` clean; default test run stays fast.
- [ ] The "BA" cross-agent divergence is a committed corpus regression and is GREEN; ADR 006 records the tombstone decision (representation, two address spaces + naming convention, GC deferred).
- [ ] Tombstones retained as dead RUNS (not a side-set); materialize/projection/live-offsets externally unchanged; all prior convergence tests still pass.
- [ ] `survivorsBefore` removed; re-anchoring is exact.
- [ ] `nonInterleaving` holds — concurrent multi-char inserts land contiguous (no `HWeolrllod`), including three-way; if it required a Fugue/RGA ordering fix, that's recorded in ADR 006.
- [ ] `pnpm fuzz:exhaustive` runs the full property set (convergence, non-interleaving, totality, determinism) at 100k over pairs AND triples (or documented per-family caps) — CLEAN.
- [ ] `docs/correction-verdict.md` written; notable samples surfaced to Julian.

## Known limitations (log, out of scope)

- Tombstone compaction/GC deferred to the M1 sum-tree store (unbounded retention here).
- `invert`/undo resurrection semantics across tombstones — undo slice.
- If any fuzz family is intractably slow at 100k on the naive store, its cap is documented (M1 perf, not this slice).
