# Unplaced Islands Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Comment threads stop occupying a position in the body sequence: an island may exist
unplaced, in a doc-level collection keyed by its id, anchored by reference to a mark — per
`docs/superpowers/specs/2026-08-18-unplaced-islands-design.md` (APPROVED, PR #147, incl. §13's
four pins).

**Architecture:** One non-optional `unplaced: ReadonlyMap<string, IslandRun>` on `Doc`; one new
op kind `island-file`; retirement rides ADR 019 id-form mark `remove`s targeting the island id
and folds via the existing `retiredSet`; one resolution seam (`findIsland`/`requireIsland`) in
`packages/model` that every island lookup calls, absence refusing. Reader (`readThreads`) folds
both storage forms through one row builder forever.

**Tech Stack:** TypeScript strict; vitest for `packages/*`; node's native test runner for
`tools/zettel-cli`; no new dependencies.

## Global Constraints

- **Rename (2026-08-19, Julian):** the op kind `unplaced-add` is named `island-file` (pairs with
  `island-retire`); §13's older mentions read accordingly.
- **Spec sections are cited as §N; pins as Pin 1–4 (spec §13). Read the spec before Task 1.**
- **Fixtures only — no live record is written by anything in this plan.** Fixture `.zettel`
  dirs and vendored frozen docs commit in their own commit (`records:`/`fixtures:` prefix),
  never mixed into code commits. Never `git add -A`; stage explicit paths.
- **Worktree discipline:** all work in the feature worktree. Never run any `pnpm` verb inside
  the worktree (it deletes/rebuilds `node_modules`); mirror the primary's `node_modules`
  symlinks additively and verify with `realpath` that `@zettel/*` under test resolve inside the
  worktree. Test commands below are pnpm-free except the per-project typechecks, which run in
  the PRIMARY after merge-back or via direct `tsc -p`.
- **Run commands with `;` or `git -C`, never `cd X && cmd`** (the nvm-wrapped `cd` exits 1).
- **Prove every gate red first, at gate granularity** — remove the mechanism the gate protects,
  see THAT gate fail, restore. Assert a mutation's anchor text exists before substituting;
  revert mutations from a pristine copy (`git checkout -- <file>`), never by re-editing.
- **Typecheck verification is per-project by name** (spec §10 table): root `tsc -b` PLUS
  `tools/zettel-cli`, `tools/collab-proto` (+web — the web half retired with the surface, row 74, 2026-08-23), `tools/homepage` (+web), `tools/butler`,
  `packages/island-gloss`, `packages/test-islands` via direct `tsc --noEmit -p <dir>/tsconfig.json`.
  `tsc -b` alone does not count.
- **Vitest suite baseline:** 2574 passed / 6 skipped / 312 files. zettel-cli baseline: 958.
  A run that collects zero files and exits 0 is decorative, not green — demand counts.
  `question-card.perf.test.ts` has a known wall-clock flake; 3/3 isolated passes clears it.
- **Newsprint e2e:** export `ZETTEL_NO_BROWSER=1`; 3 known pre-existing reds at 8 workers
  (board row 70) are not yours.
- **The whole-record fence** (`scripts/whole-record-fence.test.ts`) ratchets `store.runs()`
  sites downward on keypress-reachable layers. No task may add an unbounded read to
  `packages/marginalia` or any fenced layer.
- After every task: commit. Version/changelog for `tools/zettel-cli` land in Task 12, same
  commit as the last CLI-visible change.

---

### Task 1: `Doc.unplaced` — the field, `emptyDoc()`, and the compile wave

**Files:**
- Modify: `packages/model/src/doc.ts` (the `Doc` interface, line 8)
- Modify: `packages/model/src/islands.ts` (local `emptyDoc` at line 17 → exported)
- Modify: `packages/model/src/index.ts` (export `emptyDoc`)
- Modify: every `Doc` construction site the compiler flags — known files (grep `markOps: []`,
  24 hits today; the COMPILER is the enumerator, this list is the map): `packages/model/src/ops.ts`,
  `islands.ts`, `fixtures.ts`, `packages/marginalia/src/comments.ts` (`emptyBody`, line 1121),
  `packages/island-comment/src/index.ts`, `packages/island-table/src/index.ts`,
  `packages/island-figure/src/index.ts`, `packages/island-gloss/src/index.ts`,
  `packages/editor/src/editor.ts`, `packages/view-dom/demo/entry.ts`, `packages/fuzz/src/*`
  (5 files), `tools/homepage/web/gloss-command.ts`, `tools/homepage/src/record.ts`,
  `tools/homepage/scripts/migrate-gloss-to-island.ts`, `packages/model/src/serialize.ts`
  (`bodyToDoc`), `tools/collab-proto` + `tools/zettel-cli` sites their typechecks flag,
  plus test files.
- Test: `packages/model/src/unplaced-field.test.ts` (create)

**Interfaces:**
- Produces: `Doc.unplaced: ReadonlyMap<string, IslandRun>` (key = `serializePositionId(island.id)`);
  `emptyDoc(): Doc` exported from `@zettel/model`. Every later task relies on both.

- [ ] **Step 1: Write the failing test**

```ts
// packages/model/src/unplaced-field.test.ts
import { describe, test, expect } from "vitest";
import { emptyDoc } from "./index.js";

describe("Doc.unplaced (spec §1.1)", () => {
  test("emptyDoc carries an empty, non-optional unplaced map", () => {
    const d = emptyDoc();
    expect(d.unplaced).toBeInstanceOf(Map);
    expect(d.unplaced.size).toBe(0);
  });
  test("the field is non-optional: a Doc without unplaced does not compile", () => {
    // @ts-expect-error — {store, markOps} alone is no longer a Doc (spec §1.1, ruling 2)
    const bad: import("./doc.js").Doc = { store: emptyDoc().store, markOps: [] };
    expect(bad).toBeDefined(); // the assertion is the @ts-expect-error line above
  });
});
```

- [ ] **Step 2: Run it** — `npx vitest run packages/model/src/unplaced-field.test.ts` —
  Expected: FAIL (`emptyDoc` not exported).

- [ ] **Step 3: Implement**

```ts
// doc.ts — the interface (keep the existing comment block, add the field with this comment):
import type { IslandRun } from "./runs.js";
export interface Doc {
  readonly store: RunStore;
  readonly markOps: readonly MarkOp[];
  // Unplaced islands (spec 2026-08-18): current island state keyed by serializePositionId(id) —
  // the same relationship `store` has to the txn log. NON-OPTIONAL by ruling: every {store,
  // markOps} rebuild must be forced by the compiler to decide what happens to this map.
  // Retirement is NOT stored here — it folds from markOps via retiredSet (ADR 019).
  readonly unplaced: ReadonlyMap<string, IslandRun>;
}
```

```ts
// islands.ts — export the helper (keep the TDZ comment; it still applies):
export const emptyDoc = (): Doc => ({ store: arrayStore([]), markOps: [], unplaced: new Map() });
```

Re-export from `index.ts`. Then run `tsc -b` and fix every flagged site: pure rebuilds spread
the incoming doc's map (`{ store: …, markOps: …, unplaced: doc.unplaced }`); fresh-empty sites
call `emptyDoc()` or add `unplaced: new Map()`. **`applyOp`'s three rebuild sites (`ops.ts:60`,
`:73`, `:79`) must carry `unplaced: doc.unplaced` — this is the exact silent-drop the field
exists to make impossible; do not "fix" one with `emptyDoc()`.** `serialize.ts`'s `bodyToDoc`
gets `unplaced: new Map()` for now (Task 8 finishes it).

- [ ] **Step 4: Run the compile wave to done** — `tsc -b` clean, then each of the six
  out-of-graph projects: `tsc --noEmit -p tools/zettel-cli/tsconfig.json`, same for
  `tools/collab-proto` (+ `web/tsconfig.json`), `tools/homepage` (+ web), `tools/butler`,
  `packages/island-gloss`, `packages/test-islands`. All clean. Record the count of migrated
  sites in the commit message.

- [ ] **Step 5: Run full vitest + zettel-cli suites** — `npx vitest run` (2574/312 baseline;
  test-file constructions also migrate) and the zettel-cli suite via its own runner (958).

- [ ] **Step 6: Commit** — `git add` the explicit file list;
  `git commit -m "model: Doc gains non-optional unplaced map (spec §1.1) — N sites migrated"`.

---

### Task 2: the `island-file` op kind

**Files:**
- Modify: `packages/model/src/ops.ts` (Op union + `applyOp` arm), `packages/model/src/skip.ts`
  (new code), `packages/model/src/transaction.ts:37` (`opInvertible` — excluded for now),
  `packages/model/src/rebase.ts:78-84` (trivial arms; the REAL gate is Task 10)
- Test: `packages/model/src/island-file.test.ts` (create)

**Interfaces:**
- Produces: `interface IslandFile { readonly op: "island-file"; readonly island: IslandRun }`,
  member of `Op`; `SkipCode` gains `"island-file-duplicate"`. Consumed by Tasks 3–12.

- [ ] **Step 1: Write the failing tests**

```ts
// packages/model/src/island-file.test.ts
import { describe, test, expect } from "vitest";
import { emptyDoc, apply, serializePositionId, pid, type Skip } from "./index.js";
import type { IslandRun } from "./runs.js";

const island = (agent: string, counter: number): IslandRun => ({
  kind: "island", id: pid(agent, counter), islandType: "comment-thread", props: {},
  slots: { body: emptyDoc() },
});
const meta = { origin: "test", agent: "t" };

describe("island-file (spec §1.2)", () => {
  test("applying island-file puts the island in doc.unplaced under its serialized id", () => {
    const isl = island("a", 0);
    const d = apply(emptyDoc(), { meta, ops: [{ op: "island-file", island: isl }] });
    expect(d.unplaced.get(serializePositionId(isl.id))).toEqual(isl);
    expect(d.store.liveLength()).toBe(0); // no position taken
  });
  test("a duplicate add skips with a named receipt and leaves the first value (G13)", () => {
    const skips: Skip[] = [];
    const first = island("a", 0);
    const dupe = { ...island("a", 0), props: { hostile: true } };
    let d = apply(emptyDoc(), { meta, ops: [{ op: "island-file", island: first }] });
    d = apply(d, { meta, ops: [{ op: "island-file", island: dupe }] }, (s) => skips.push(s));
    expect(skips).toEqual([expect.objectContaining({ code: "island-file-duplicate" })]);
    expect(d.unplaced.get(serializePositionId(first.id))!.props).toEqual({});
  });
  test("two adds of different islands commute", () => {
    const a = { op: "island-file", island: island("a", 0) } as const;
    const b = { op: "island-file", island: island("b", 0) } as const;
    const ab = apply(apply(emptyDoc(), { meta, ops: [a] }), { meta, ops: [b] });
    const ba = apply(apply(emptyDoc(), { meta, ops: [b] }), { meta, ops: [a] });
    expect([...ab.unplaced.keys()].sort()).toEqual([...ba.unplaced.keys()].sort());
  });
});
```

- [ ] **Step 2: Run** — Expected: FAIL (TS: `"island-file"` not assignable to `Op`).

- [ ] **Step 3: Implement**

```ts
// ops.ts — after IslandChange:
export interface IslandFile {
  readonly op: "island-file";
  // The island being minted into the doc-level collection. No position, no path, no livenessId:
  // an unplaced island is outside the liveness register by construction (spec §1.2).
  readonly island: IslandRun;
}
export type Op = Splice | MarkChange | IslandChange | IslandFile;

// applyOp — new arm BEFORE the splice fallthrough (after the island arm):
if (op.op === "island-file") {
  const k = serializePositionId(op.island.id);
  if (doc.unplaced.has(k))
    return skip("island-file-duplicate", `island-file for ${k}: id already present`);
  const unplaced = new Map(doc.unplaced);
  unplaced.set(k, op.island);
  return { store: doc.store, markOps: doc.markOps, unplaced };
}
```

`skip.ts`: add to the union with this comment:

```ts
  // An island-file naming an id the collection already holds. Ids are minted once (one
  // allocator counter space per agent; a post-retirement second life mints a FRESH id), so a
  // duplicate is redelivery or hostility — either way the first value stands and we say so.
  | "island-file-duplicate"
```

`rebase.ts`: widen both early-returns —
`if (op.op === "mark" || op.op === "island" || op.op === "island-file") return op;` and the
same for `o.op` (an `island-file` carries no offsets; nothing to transform — the convergence
gate for this claim is Task 10, not this line). `transaction.ts:37` `opInvertible`: leave
`island-file` OUT for now — invert barriers whole-txn on it, which is honest until Task 9
implements the real inverse. Add `// Task 9 adds "island-file"` beside it.

- [ ] **Step 4: Run** — the new file green; then `npx vitest run packages/model` (245+ green,
  no regressions); `tsc -b` clean.

- [ ] **Step 5: Commit** — `git commit -m "model: island-file op kind (spec §1.2), G13 duplicate receipt"`.

---

### Task 3: the resolution seam — `findIsland` / `requireIsland`, and the model census sites

**Files:**
- Create: `packages/model/src/resolve-island.ts`
- Modify: `packages/model/src/ops.ts` (path arm :48-62, island arm :66-74),
  `packages/model/src/islands.ts` (`docAtPath`), `packages/model/src/transaction.ts:42-45`
  (`findIslandRun`), `packages/model/src/index.ts` (exports)
- Test: `packages/model/src/resolve-island.test.ts` (create)

**Interfaces:**
- Produces (consumed by Tasks 4, 6, 7, 9):

```ts
export interface IslandHit { readonly island: IslandRun; readonly placement: "placed" | "unplaced" }
export const findIsland: (doc: Doc, id: PositionId) => IslandHit | undefined;
export class IslandAbsentError extends Error { readonly islandId: PositionId }
export const requireIsland: (doc: Doc, id: PositionId) => IslandHit;   // throws IslandAbsentError
export const findIslandAt: (doc: Doc, path: Path | undefined, id: PositionId) => IslandHit | undefined; // the non-throwing path walk for the two named-outcome callers
```

- [ ] **Step 1: Write the failing tests**

```ts
// packages/model/src/resolve-island.test.ts
import { describe, test, expect } from "vitest";
import { emptyDoc, apply, pid, findIsland, requireIsland, IslandAbsentError, docAtPath } from "./index.js";
import { arrayStore } from "./array-store.js";
import type { IslandRun } from "./runs.js";

const isl = (agent: string, c: number): IslandRun => ({
  kind: "island", id: pid(agent, c), islandType: "comment-thread", props: {}, slots: { body: emptyDoc() },
});
const meta = { origin: "test", agent: "t" };
const placedDoc = (i: IslandRun) => ({ store: arrayStore([i]), markOps: [], unplaced: new Map() });
const unplacedDoc = (i: IslandRun) => apply(emptyDoc(), { meta, ops: [{ op: "island-file", island: i }] });

describe("the resolution seam (spec §2)", () => {
  test("finds a placed island, placement 'placed'", () => {
    const i = isl("a", 0);
    expect(findIsland(placedDoc(i), i.id)).toEqual({ island: i, placement: "placed" });
  });
  test("finds an unplaced island, placement 'unplaced'", () => {
    const i = isl("a", 0);
    expect(findIsland(unplacedDoc(i), i.id)!.placement).toBe("unplaced");
  });
  test("absence is undefined from findIsland and a NAMED throw from requireIsland", () => {
    expect(findIsland(emptyDoc(), pid("a", 7))).toBeUndefined();
    expect(() => requireIsland(emptyDoc(), pid("a", 7))).toThrow(IslandAbsentError);
    expect(() => requireIsland(emptyDoc(), pid("a", 7))).toThrow(/a@7|a:7/);
  });
  test("docAtPath: a missing ISLAND refuses; a missing SLOT on a found island is an empty doc", () => {
    const i = isl("a", 0);
    expect(() => docAtPath(placedDoc(i), [{ islandId: pid("z", 9), slotId: "body" }])).toThrow(IslandAbsentError);
    const d = docAtPath(unplacedDoc(i), [{ islandId: i.id, slotId: "not-yet-written" }]);
    expect(d.store.liveLength()).toBe(0); // lazily-created state, not an absence (spec §2 census)
  });
  test("a path-scoped splice reaches an UNPLACED island's slot and folds into the map", () => {
    const i = isl("a", 0);
    const d = apply(unplacedDoc(i), { meta, ops: [{
      op: "splice", deleteIds: [],
      insert: { after: "doc-start", content: [{ kind: "text", startId: pid("t", 0), text: "hi", attrs: {} }] },
      path: [{ islandId: i.id, slotId: "body" }],
    }] });
    const body = d.unplaced.get("a.0")!.slots["body"]!; // adjust key to serializePositionId format
    expect([...body.store.runs()].some((r) => r.kind === "text" && r.text === "hi")).toBe(true);
  });
  test("an island change op (via facet) reaches an unplaced island", () => {
    // register a minimal facet inline via defineIslandModel("probe-type", …) whose applyChange
    // writes props; assert the map's island carries the new props after apply.
  });
  test("G13: an op naming an absent island still skips with island-absent", () => {
    // apply a path-scoped splice at a missing island with a sink; expect one skip {code: "island-absent"}
  });
});
```

(Fill the two sketched tests with the same fixture vocabulary as the tests above them —
`defineIslandModel` is exported from `@zettel/model`; the skip-sink shape is in Task 2's test.
The serialized-id key format: assert via `serializePositionId(i.id)`, not a literal.)

- [ ] **Step 2: Run** — FAIL (`findIsland` not exported).

- [ ] **Step 3: Implement `resolve-island.ts`**

```ts
import { pidEquals, serializePositionId, type PositionId } from "./ids.js";
import type { Doc } from "./doc.js";
import type { IslandRun } from "./runs.js";
import type { Path } from "./islands.js";

// THE resolution seam (spec §2). Every "find the island this op names" in the repo goes through
// here. Contract: absence REFUSES — findIsland may return undefined, but no caller may convert
// that into a substitute value (an empty doc, a dropped op). Named outcomes only: a skip with a
// receipt, a barrier, a thrown IslandAbsentError, or a documented nothing-to-observe.
export interface IslandHit { readonly island: IslandRun; readonly placement: "placed" | "unplaced" }

export const findIsland = (doc: Doc, id: PositionId): IslandHit | undefined => {
  const un = doc.unplaced.get(serializePositionId(id)); // map first: O(1), and an id is never in both
  if (un !== undefined) return { island: un, placement: "unplaced" };
  for (const r of doc.store.runs())
    if (r.kind === "island" && pidEquals(r.id, id)) return { island: r, placement: "placed" };
  return undefined;
};

export class IslandAbsentError extends Error {
  constructor(readonly islandId: PositionId) {
    super(`island ${serializePositionId(islandId)} not in doc (placed or unplaced)`);
  }
}

export const requireIsland = (doc: Doc, id: PositionId): IslandHit => {
  const hit = findIsland(doc, id);
  if (hit === undefined) throw new IslandAbsentError(id);
  return hit;
};

// The non-throwing walk for the two callers whose named outcome is "undefined" (invert's
// graceful barrier; the observation layer's nothing-to-observe). Everyone else uses
// docAtPath/requireIsland and gets the refusal.
export const findIslandAt = (doc: Doc, path: Path | undefined, id: PositionId): IslandHit | undefined => {
  let d: Doc = doc;
  for (const step of path ?? []) {
    const hop = findIsland(d, step.islandId);
    if (hop === undefined) return undefined;
    const slot = hop.island.slots[step.slotId];
    if (slot === undefined) return undefined;
    d = slot;
  }
  return findIsland(d, id);
};
```

`ops.ts` path arm and island arm switch from their `runs.findIndex` scans to `findIsland`;
on an `"unplaced"` hit the updated island is written back into a copied map
(`{ store: doc.store, markOps: doc.markOps, unplaced: new Map(doc.unplaced).set(k, updated) }`);
placed hits keep the existing `replaceRun` line verbatim. Both misses keep their existing
`skip("island-absent", …)` receipts. `islands.ts` `docAtPath`: island hop via `findIsland`,
miss throws `IslandAbsentError`, slot miss keeps `?? emptyDoc()`.
`transaction.ts` `findIslandRun` body becomes `findIslandAt(doc, path, islandId)?.island` —
the barrier behavior above it is unchanged.

- [ ] **Step 4: Run** — new file green; `npx vitest run packages/model`; then FULL vitest
  (docAtPath's new throw may surface tests that relied on the empty-doc substitution — each such
  test is either updated to assert the refusal, or reveals a production caller that needs a
  named outcome: STOP and list them in the task report if any are outside the census).

- [ ] **Step 5: Red-first proof** — in `resolve-island.ts`, change the map-first branch to
  `if (false)`: the unplaced seam tests must fail; restore from pristine.

- [ ] **Step 6: Commit.**

---

### Task 4: the two callers outside packages/model — editor-core observation + view-dom host-gone

**Files:**
- Modify: `packages/editor-core/src/txn-loop.ts` (`islandTypeAt` :210-214; `idsInOp` :216-234)
- Modify: `packages/view-dom/src/mount.ts:4094,:4116` (nested-host `docAtPath` calls)
- Test: `packages/editor-core/src/txn-loop-unplaced.test.ts` (create),
  `packages/view-dom/src/mount.host-gone.test.ts` (create)

**Interfaces:**
- Consumes: `findIslandAt`, `IslandAbsentError`, `IslandFile` (Tasks 2–3).

- [ ] **Step 1: Write the failing tests.** G12 (allocator observation): build a transaction
  `{ op: "island-file", island }` whose island's `body` slot contains a text run minted at
  `pid("peer", 5)`; feed it through the loop's external-apply path (mirror the fixture style of
  the existing tests in `txn-loop` test files beside it); assert the session allocator's next
  allocation from agent `"peer"`'s observation is > 5 — i.e. `alloc.observe` saw the slot ids.
  Also: an `island` op targeting an unplaced island reports the facet's `idsInChange` ids.
  For mount: mount a doc with a placed island host, then apply an external splice deleting the
  island; assert the surface does NOT throw and the host is gone from the DOM
  (**assert node cardinality, not querySelector-first-match** — the unobservable-failure-modes
  rule).

- [ ] **Step 2: Run** — FAIL (double-allocation / throw respectively).

- [ ] **Step 3: Implement.** `islandTypeAt` → `findIslandAt(doc, path, islandId)?.island.islandType`
  (keep its "nothing to observe" comment, extended: *`applyOp` will skip this op with a receipt;
  the observation layer says nothing because there is nothing*). `idsInOp` gains:

```ts
} else if (op.op === "island-file") {
  ids.push(...idsInRun(op.island)); // idsInRun already walks island slots + slot markOps recursively
}
```

`mount.ts`: both sites route through one local helper:

```ts
// Host-gone (spec §2): the island this nested host mounted was deleted mid-flight. The browser
// surface may not throw on a keypress — the parent reconcile is about to unmount this host, so
// the named state is "defunct, render nothing new", never a silently-empty substitute doc.
const hostDocOr = (getDoc: () => Doc, prefix: Path, last: Doc): Doc => {
  try { return docAtPath(getDoc(), prefix); }
  catch (e) { if (e instanceof IslandAbsentError) return last; throw e; }
};
```

wiring `last` to the host's previously-rendered doc (the loop's current doc at mount time,
updated on each successful call — one `let lastHostDoc` beside the existing host state).

- [ ] **Step 4: Run** — both new files green; `npx vitest run packages/editor-core packages/view-dom`.

- [ ] **Step 5: Red-first** — delete the `idsInOp` arm; the G12 test must fail (double-allocation
  reproduces); restore. Commit.

---

### Task 5: retirement primitives in the model

**Files:**
- Modify: `packages/model/src/marks.ts` (beside `retireMark` :104), `packages/model/src/index.ts`
- Test: `packages/model/src/retire-island.test.ts` (create)

**Interfaces:**
- Produces (consumed by Tasks 6, 7, 9, 12):

```ts
export const ISLAND_RETIRE = "island-retire";
export const retireIsland: (islandId: PositionId, opId: MarkOpId, span?: { start: Anchor; end: Anchor }) => MarkChange;
export const retirerOf: (ops: readonly MarkOp[], targetKey: string) => MarkOp | undefined; // pidCompare-max remove naming targetKey; display only
```

- [ ] **Step 1: Write the failing tests**

```ts
// packages/model/src/retire-island.test.ts
import { describe, test, expect } from "vitest";
import { retireIsland, retirerOf, retiredSet, isLiveClaim, pid, serializePositionId } from "./index.js";

describe("island retirement rides markOps (spec §1.3)", () => {
  const islandId = pid("julian", 100);
  const key = serializePositionId(islandId);
  test("retireIsland mints an id-form remove the existing retiredSet ingests unchanged", () => {
    const r = retireIsland(islandId, pid("cc/x", 3));
    expect(r.markOp.action).toBe("remove");
    expect(retiredSet([r.markOp]).has(key)).toBe(true);
  });
  test("an island id in the retired set cannot corrupt mark liveness (the §1.3 non-collision claim)", () => {
    const markAdd = { id: pid("cc/x", 9), type: "bold", action: "add" as const,
      start: { ref: "doc-start" as const, bias: "after" as const }, end: { ref: "doc-start" as const, bias: "after" as const } };
    expect(isLiveClaim(markAdd, retiredSet([retireIsland(islandId, pid("cc/x", 3)).markOp]))).toBe(true);
  });
  test("G5 (fold half): retirement is order-free and idempotent; retirerOf is pidCompare-max, display only", () => {
    const a = retireIsland(islandId, pid("advisor/claude", 1)).markOp;
    const b = retireIsland(islandId, pid("julian", 1)).markOp;
    expect(retiredSet([a, b])).toEqual(retiredSet([b, a, a]));
    expect(retirerOf([a, b], key)!.id.agent).toBe("julian"); // name prints; BOTH retirements effective
    // a fold over a grow-only log has nothing to gate reachability with — the set is identical either way
  });
});
```

- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** exactly the Interfaces block
  (`retireIsland` body: collapsed `{ ref: "doc-start", bias: "after" }` anchors when no span;
  type `ISLAND_RETIRE`; carry a comment: *anchors are provenance, not machinery — no reader
  resolves them (spec §1.3); the span, when present, is the retired thread's anchor span*).
  `retirerOf` per the Interfaces block, `pidCompare` on op ids.
- [ ] **Step 4: Run green; full model suite. Step 5: Commit.**

---

### Task 6: `readThreads` — both forms, one row builder; the frozen fixture first

**Files:**
- Create: `packages/marginalia/test-fixtures/pre-ship.doc.json` + `pre-ship.rows.json` (vendored, frozen)
- Modify: `packages/marginalia/src/comments.ts` (`readThreads` :838-905, `bodyDocOf` :1105+, `emptyBody`)
- Test: `packages/marginalia/src/unplaced-threads.test.ts` (create),
  `packages/marginalia/src/pre-ship-reading.test.ts` (create)

**Interfaces:**
- Consumes: `findIsland`, `requireIsland`, `retirerOf`, `retiredSet`, `IslandFile`.
- Produces: `readThreads(doc)` reading both forms; `Thread` row type UNCHANGED. Row order:
  placed rows in document order (today's, byte-stable), then unplaced rows by
  `(anchor.from, pidCompare(parsed handle))`, null-anchor rows last within the unplaced block.

- [ ] **Step 1 — FREEZE THE FIXTURE BEFORE TOUCHING ANY WRITER.** Write a one-off script (in
  the scratchpad, not committed) that uses the CURRENT builders — `buildComment`, `buildReply`,
  `buildResolve`, `buildRetractThread` — to construct a doc with: 3 threads over distinct spans
  (one resolved, one with 2 replies, one retracted), on a body of 3 paragraphs. Save
  `serialize(doc)` to `pre-ship.doc.json` and `JSON.stringify(readThreads(doc), null, 2)`
  (and the `showDeleted: true` reading) to `pre-ship.rows.json`. Commit the two fixtures in
  their own `fixtures:` commit. These bytes never change again (don't-pin-to-live-data:
  vendored frozen, exact values asserted).

- [ ] **Step 2: Write the failing gates** (G1, G2, G4, G5-read, ordering, fence):

```ts
// unplaced-threads.test.ts — fixture vocabulary: two docs, storage the ONLY variable.
// placedFixture(): body "hello world…" + comment mark [1,6) + placed comment-thread island in a
//   marginalia region (build with current placed helpers: marker + island splice + commentMark).
// unplacedFixture(): SAME body, SAME mark bytes, island via {op:"island-file"} instead.
// Quarry the probe's fixtures (branch cc/threads-unplaced-probe, probe-unplaced.test.ts) for the
// exact run/anchor construction, re-typed against the merged model.

test("G1: identical Thread rows — fresh, after an insert before the anchor, after anchored-prose death", …);
test("G1/orphan: dead anchor collapses to a point (to === from, never null) in BOTH forms", …);
test("G4: a whole-body delete cannot name an unplaced thread; CONTROL: same gesture tombstones the placed twin with removedWithText true", …);
test("G5 (read half): retired unplaced thread — hidden by default; under showDeleted deleted:true, deletedBy = pidCompare-max retirer, removedWithText false (unconstructible, both directions asserted)", …);
test("ordering: two unplaced threads on ONE span order by pidCompare(handle); Pin 3: placed rows keep document order and precede unplaced rows", …);
```

```ts
// pre-ship-reading.test.ts — G2, byte-level:
test("a pre-ship record reads byte-identically", () => {
  const frozen = readFileSync(new URL("../test-fixtures/pre-ship.doc.json", import.meta.url), "utf8");
  const doc = deserialize(frozen);
  expect(JSON.stringify(readThreads(doc), null, 2)).toBe(readFileSync(…"pre-ship.rows.json"…));
  expect(serialize(doc)).toBe(frozen); // v1 emission stability — the G7 half that lives here
});
```

- [ ] **Step 3: Run** — G2 must PASS already (nothing changed yet — this is the pre-change
  baseline proof); the unplaced gates FAIL (no fold yet). If G2 fails here, STOP: the fixture
  or Task 1–5 broke the placed reading; fix before proceeding.

- [ ] **Step 4: Implement.** Extract `rowFor` exactly as the probe diff shows
  (`git show cc/threads-unplaced-probe -- packages/marginalia/src/comments.ts` is the reference;
  the extracted body is byte-for-byte today's loop body, parameterized by the three-field
  `ThreadDeath`). Add the second fold:

```ts
const unplacedRows: Thread[] = [];
for (const [k, r] of doc.unplaced) {
  if (r.islandType !== "comment-thread") continue;
  const dead = retired.has(k); // the SAME retiredSet computed at the top of readThreads
  if (dead && !showDeleted) continue;
  unplacedRows.push(rowFor(r, {
    deleted: dead,
    deletedBy: dead ? retirerOf(doc.markOps, k)?.id.agent : undefined,
    removedWithText: false, // no position ⇒ no splice can name it ⇒ unconstructible (spec §3)
  }));
}
unplacedRows.sort((x, y) =>
  x.anchor === null ? (y.anchor === null ? pidCompare(parsePositionId(x.handle), parsePositionId(y.handle)) : 1)
  : y.anchor === null ? -1
  : (x.anchor.from - y.anchor.from) || pidCompare(parsePositionId(x.handle), parsePositionId(y.handle)));
out.push(...unplacedRows);
```

`emptyBody` becomes `emptyDoc` from the model (drop the local). `bodyDocOf`:
`const hit = requireIsland(doc, threadId); return hit.island.slots["body"] ?? emptyDoc();`
(deletes the run-scan — the fence's `store.runs()` count in this file goes DOWN by one; verify).

- [ ] **Step 5: Run** — all Task 6 gates green INCLUDING G2 still byte-identical; fence suite
  green; `npx vitest run packages/marginalia`.
- [ ] **Step 6: Red-first (probe mutation 1 re-run)** — delete the unplaced fold; G1/G4/G5 red,
  G2 still green; restore from pristine. Commit.

---

### Task 7: writers — filing unplaced, the builder seam, retract by name

**Files:**
- Modify: `packages/marginalia/src/comments.ts` (`buildComment` :111-125, `applyToSlot` :536,
  `buildRetractThread` :768-779)
- Test: `packages/marginalia/src/unplaced-writers.test.ts` (create)

**Interfaces:**
- Consumes: `requireIsland`, `findIsland`, `retireIsland`, `IslandAbsentError`.
- Produces: `buildComment` mints `[IslandFile, anchor MarkChange]` — signatures of all
  builders UNCHANGED (callers in mount.ts, editor.ts, client-core.ts, gloss-command.ts compile
  untouched).

- [ ] **Step 1: Write the failing gates**

```ts
test("G3 + Pin 4, one gate: filing = island-file + anchor mark, and NO island inside any splice", () => {
  const { txn, handle } = buildComment(doc, "cc/t" as AgentId, alloc, 1, 6);
  // POSITIVE control on values only the filing can mint (Pin 4):
  const adds = txn.ops.filter((o) => o.op === "island-file");
  expect(adds).toHaveLength(1);
  expect(adds[0]!.island.islandType).toBe("comment-thread");
  expect(serializePositionId(adds[0]!.island.id)).toBe(handle);
  const marks = txn.ops.filter((o) => o.op === "mark" && o.markOp.action === "add");
  expect(marks).toHaveLength(1);
  expect((marks[0] as MarkChange).markOp.value).toBe(handle);
  // ABSENCE in the same gate:
  for (const o of txn.ops) if (o.op === "splice")
    expect((o.insert?.content ?? []).every((r) => r.kind !== "island")).toBe(true);
  // and: no marginalia marker minted for a new filing
  expect(txn.ops.every((o) => o.op !== "splice" || (o.insert?.content ?? []).every((r) => r.kind !== "marker"))).toBe(true);
});
test("G11 — THE seam gate, ruling 1 verbatim: a SECOND reply carrying an INLINE MARK", () => {
  // file unplaced → apply → buildReply("first") → apply → buildReplyRich with one para carrying
  // a bold span → apply → readThreads: replies IN ORDER ["first", "second"], and the second
  // reply's marks resolve to the intended offsets. (A one-plain-reply gate is green against
  // both §3.1 defects and does not count — do not weaken this.)
});
test("G13 (builder half): a reply aimed at an absent thread throws IslandAbsentError before any op is minted", …);
test("retract, unplaced arm: [retireIsland(threadId, span=anchor's), retireMark(anchorAdd)] — no splice, no livenessId; a lower-sorting seat's retract of julian's thread lands (G5 write half — retirement cannot lose)", …);
test("setResolved and react reach an unplaced thread (island op through the seam)", …);
```

- [ ] **Step 2: Run** — FAIL (buildComment still splices).
- [ ] **Step 3: Implement** per spec §4 (code in spec + §1.3): `buildComment` drops
  `findMarginalia`/marker/`spliceAt`, becomes
  `tx(meta("comment", agent), { op: "island-file", island }, mark)` — **`findMarginalia`,
  `marginaliaOffset`, `bodyEndOffset` and the placed reading all STAY** (0.23.0 guards are
  permanent). `applyToSlot` body unchanged in shape — with Task 3 in the model, `apply` now
  folds the splice into the unplaced island and `bodyDocOf` (already migrated, Task 6) reads it
  back refusing on absence. `buildRetractThread`: `findIsland` first; `"unplaced"` arm per the
  test above (span = the live anchor add's `{start, end}` when present); placed arm byte-identical.
- [ ] **Step 4: Run** — all green; full marginalia + model suites; fence.
- [ ] **Step 5: Red-first (probe mutations 6 and 8 re-run, REQUIRED):**
  (6) in `ops.ts`'s path arm, replace the folded slot write with a fresh empty slot — G11 red
  (first reply lost); (7) drop the seam's unplaced branch in `findIsland` — G11 red (reply lands
  wrong / refusal); (8) revert `applyToSlot` to compute against the PRE-splice doc (change its
  `apply(...)` call to return `doc` unchanged) — G11 red on the inline-mark clause. Assert each
  anchor before substituting; restore from pristine between mutations. Record all three
  red-counts in the task report.
- [ ] **Step 6: Commit.**

---

### Task 8: serialization v2 + the wire twin

**Files:**
- Modify: `packages/model/src/serialize.ts`, `tools/collab-proto/src/txn-io.ts:74-86,:62`
- Test: `packages/model/src/serialize-unplaced.test.ts` (create),
  `tools/collab-proto/test/txn-io-unplaced.test.ts` (create; mirror the harness of the sibling
  txn-io tests in that directory)

**Interfaces:**
- Produces: `serialize` emits `v:1`/no key when `unplaced.size === 0` (byte-identical to today),
  `v:2` + `unplaced: Record<serializedId, serializedIslandRun>` when non-empty; `deserialize`
  accepts 1 and 2; `opToPlain`/`plainToOp` carry `island-file`; `bodyToDoc` picks `v` by key
  presence.

- [ ] **Step 1: Failing gates (G7):**

```ts
test("v1 emission for unplaced-free docs is byte-identical to the frozen fixture", () => {
  const frozen = readFileSync(…"pre-ship.doc.json"…);
  expect(serialize(deserialize(frozen))).toBe(frozen);
});
test("a doc carrying an unplaced island round-trips at v2, canonically (serialize∘deserialize∘serialize is identity)", …);
test("v2 with no unplaced key deserializes to an empty map; v3 refuses loudly with the version in the message", …);
test("wire: an island-file op (island with a populated body slot + slot marks) round-trips txnToJson∘txnFromJson to byte-identical re-serialization", …);
```

- [ ] **Step 2: Run** — first test PASSES pre-change (baseline), rest FAIL.
- [ ] **Step 3: Implement** per spec §6: in `serialize.ts` —

```ts
const FORMAT_VERSION = 2; // emission is version-by-content: v1 when no unplaced key (spec §6)
interface DocBody { readonly runs: readonly unknown[]; readonly markOps: readonly MarkOp[]; readonly unplaced?: Record<string, unknown> }
const docBody = (d: Doc): DocBody => {
  const base = { runs: [...d.store.runs()].map(runToSer), markOps: [...d.markOps].sort((a, b) => pidCompare(a.id, b.id)) };
  if (d.unplaced.size === 0) return base;
  const unplaced: Record<string, unknown> = {};
  for (const [k, isl] of d.unplaced) unplaced[k] = runToSer(isl); // canonicalJson sorts the keys
  return { ...base, unplaced };
};
export const serialize = (d: Doc): string => {
  const body = docBody(d);
  return canonicalJson({ v: body.unplaced === undefined ? 1 : FORMAT_VERSION, ...body });
};
// deserialize: accept 1 and 2 (`o.v !== 1 && o.v !== 2` → the existing loud refusal, message
// updated to name both); bodyToDoc reads b.unplaced when present: new Map(Object.entries(...).map(
// ([k, r]) => [k, serToRun(r) as IslandRun])) — serToRun already recurses island slots.
```

`txn-io.ts`: `opToPlain` gains
`op.op === "island-file" ? { ...op, island: runToPlain(op.island) } :` before the splice arm;
`plainToOp` the mirror with `plainToRun`; `bodyToDoc` becomes
`deserialize(JSON.stringify({ v: (b as {unplaced?: unknown}).unplaced !== undefined ? 2 : 1, ...(b as object) }))`.

- [ ] **Step 4: Run** — all green; full vitest; collab-proto suite (73 baseline).
- [ ] **Step 5: Red-first** — make `docBody` always attach `unplaced: {}`: the byte-identity
  gate AND G2 (Task 6) both red — this is the digest-drift failure the emission rule exists to
  prevent; restore. Commit.

---

### Task 9: undo — `reMint`, the invert retire arm, and Pin 2's scoped base-diff

**Files:**
- Modify: `packages/model/src/island-registry.ts` (facet hook), `packages/model/src/transaction.ts`
  (`opInvertible` :37, the invert loop :130-170), `packages/island-comment/src/index.ts`
  (facet `reMint` + export `COMMENT_MARK`), `packages/marginalia/src/comments.ts` (import
  `COMMENT_MARK` from island-comment instead of its local literal — marginalia already imports
  island-comment, so the direction is clean)
- Test: `packages/model/src/invert-unplaced.test.ts` (create; drives via marginalia builders —
  if that import direction is wrong for packages/model tests, place it in
  `packages/marginalia/src/undo-unplaced.test.ts` instead and say so in the report)

**Interfaces:**
- Produces: facet hook (consumed by invert only):

```ts
readonly reMint?: (doc: Doc, island: IslandRun, alloc: Allocator) =>
  { readonly ops: readonly Op[]; readonly claimedTargets: readonly PositionId[] } | null;
```

- [ ] **Step 1: Failing gates (G6, all clauses):**

```ts
test("invert(filing) is a retract: undo of a fresh unplaced filing leaves no live thread and a retired id", …);
test("G6: retract → undo → re-mint: NEW handle, SAME replies, SAME anchor span; EXACTLY ONE live comment mark, valued with the NEW handle (cardinality: count live comment-type adds, do not querySelector-style first-match)", …);
test("G6: never a resurrection — the OLD handle stays out of the default reading and stays in retiredSet; redo retires the re-minted thread again", …);
test("a retire of an island whose type lacks reMint inverts as a graceful barrier (existing posture)", …);
```

- [ ] **Step 2: Run** — FAIL (invert barriers on island-file).
- [ ] **Step 3: Implement.**
  - `opInvertible` gains `|| op.op === "island-file"`.
  - Invert loop, new arms:
    - `op.op === "island-file"` → `spliceInvs.push(retireIsland(op.island.id, a.alloc(1)[0]!))`.
    - `op.op === "mark" && op.markOp.action === "remove" && op.markOp.target !== undefined`:
      resolve `findIsland(states[i], op.markOp.target)`; **extend the `states` precondition** so
      the pre-op docs array is built whenever the txn contains an island op OR an id-form remove.
      On an `"unplaced"` hit: `const r = getIslandModel(island.islandType)?.reMint?.(states[i], island, a) ?? null;`
      `if (r === null) return { barrier: true };` push `r.ops` into `spliceInvs`; collect the
      retire op's own id plus `r.claimedTargets` into a `claimed: Set<string>` (serialized).
      Placed / non-island targets fall through to today's mark handling untouched.
  - **Pin 2, the scoped diff:** the `diffMarks(before, D, t.ops, a, mode)` call becomes
    `diffMarks(before, D, opsForDiff, a, mode)` where

```ts
const opsForDiff = t.ops.filter((o) =>
  !(o.op === "mark" && o.markOp.action === "remove" && o.markOp.target !== undefined &&
    (claimed.has(serializePositionId(o.markOp.id)) || claimed.has(serializePositionId(o.markOp.target)))));
```

  — in restricted mode the comment-type domain then contains no span from the retract, so the
  base-diff emits nothing over the old anchor: **reMint owns the anchor add** (Pin 2 verbatim).
  - `@zettel/island-comment` facet gains:

```ts
export const COMMENT_MARK = "comment";
reMint: (doc, island, alloc) => {
  const oldHandle = serializePositionId(island.id);
  const retired = retiredSet(doc.markOps);
  const anchor = doc.markOps.find((op) =>
    op.type === COMMENT_MARK && op.action === "add" && op.value === oldHandle && isLiveClaim(op, retired));
  const [newId, anchorOpId] = alloc.alloc(2);
  const ops: Op[] = [{ op: "island-file", island: { ...island, id: newId! } }];
  const claimedTargets: PositionId[] = [];
  if (anchor) {
    ops.push({ op: "mark", markOp: { id: anchorOpId!, type: COMMENT_MARK, action: "add",
      start: anchor.start, end: anchor.end, value: serializePositionId(newId!) } });
    claimedTargets.push(anchor.id);
  }
  return { ops, claimedTargets };
},
```

  Note in the code: the re-mint deep-copies slots as-is — interior position ids recur under the
  new island's path, which is a copy in a distinct slot space, same as any content copy. Run the
  fuzz conformance suite in Step 4; if any invariant gate objects to the recurrence, STOP and
  report — do not re-key slot content (that would orphan every reply-internal mark).

- [ ] **Step 4: Run** — G6 green; `npx vitest run packages/model packages/marginalia packages/island-comment packages/fuzz`.
- [ ] **Step 5: Red-first, Pin 2's named proof** — delete the `opsForDiff` filter (pass `t.ops`):
  the G6 cardinality clause must go red with TWO live comment marks (the naive both-layers
  version mints two — record the observed count in the report); restore. Also: delete the
  `reMint` dispatch (always barrier): the re-mint clauses red. Commit.

---

### Task 10: rebase — the real gate

**Files:**
- Create: `packages/fuzz/src/regressions/002-unplaced-rebase-convergence.test.ts`
  (mirror the harness of `001-coincident-insert-tiebreak.test.ts` in the same directory)

- [ ] **Step 1: Write the gate (G8):** transaction A = an unplaced filing (`island-file` +
  anchor mark over [1,6)); transaction B = a concurrent body splice inserting 4 chars at
  offset 0 by another agent. Assert: (a) `rebase(A, B)` returns A's `island-file` byte-identical
  (`toEqual` on the op); (b) apply A-then-B and B-then-A from the same base:
  `serialize(dAB) === serialize(dBA)` — store, markOps, AND the map, compared as canonical bytes;
  (c) the thread row's anchor in both orders reflects B's insert (from = 5).
- [ ] **Step 2: Run** — must PASS immediately (the arm landed in Task 2). **This gate must still
  be proven red, twice, for two different reasons:** (a) delete the `op.op === "island-file"`
  clause from `rebase.ts`'s early-return — the compile error that results is the proof the gate
  is compiler-backed (record the TS error code); restore. (b) mutate `applyOp`'s `island-file`
  arm to return `doc` unchanged (skip the map write) — the convergence clause must red because
  neither order carries the thread; restore from pristine. A gate that cannot be made to fail
  is decoration.
- [ ] **Step 3: Commit.**

---

### Task 11: newsprint — the changes pane learns the op; the rail learns the tiebreak

**Files:**
- Modify: `tools/newsprint/web/activity.ts` (beside `threadFromInsert` :70; wire into
  `classifyTxnActivity`), rail sort site (find it: `grep -rn "anchorY\|anchor.from" tools/newsprint/web/threads.ts` — the sort feeding `layoutRail`)
- Test: `tools/newsprint/web/activity-unplaced.test.ts` or the pane's existing test file
  (follow the sibling activity tests' harness), rail-order test beside the threads tests

- [ ] **Step 1: Failing gates:**
  - **G10:** a parsed txn whose ops are `[{op:"island-file", island:{kind:"island",
    islandType:"comment-thread", id:{agent:"cc/t",counter:0}, …}}, {op:"mark", …}]` classifies
    with the SAME activity shape (thread-opened, same handle string) as the vendored placed-form
    filing txn beside it in the fixture — assert both classifications equal each other, not just
    non-undefined (the positive control is the placed twin).
  - **Ruling 4 / Pin 3:** two threads anchored to one span render in the rail in
    `pidCompare(handle)` order in a deterministic test, and `grep -rn "arrival\|first filed\|earliest" tools/newsprint/web` shows no copy presenting that order as time.
- [ ] **Step 2: Run** — G10 FAILS (pane blind). **Step 3: Implement:**

```ts
/** A newly opened UNPLACED thread (spec §9): an island-file is not a splice, and a noticing
 *  seam must learn a new op shape the day that op ships. */
const threadFromIslandFile = (op: Record<string, unknown>): string | undefined => {
  if (op["op"] !== "island-file") return undefined;
  const island = op["island"];
  if (!isRecord(island) || island["islandType"] !== "comment-thread") return undefined;
  return handleOf(island["id"]);
};
```

wired into `classifyTxnActivity`'s loop at the same precedence as `threadFromInsert`
(`const opened = threadFromInsert(raw) ?? threadFromIslandFile(raw);`). Rail: append
`|| pidCompare(parsePositionId(a.handle), parsePositionId(b.handle))` to the anchor sort's
comparator.

- [ ] **Step 4: Run** — green; newsprint unit suite; e2e with `ZETTEL_NO_BROWSER=1` (only the 3
  known reds). **Step 5: Red-first** — remove the `?? threadFromIslandFile(raw)`: G10 red;
  restore. Commit.

---

### Task 12: the CLI — end-to-end mixed record, Pin 1 sweep, Pin 3 honesty, version

**Files:**
- Modify: `tools/zettel-cli/src/help.ts` (read --comments order sentence), `tools/zettel-cli/package.json`
  (minor bump), `tools/zettel-cli/CHANGELOG.md` (same commit)
- Test: `tools/zettel-cli/test/unplaced-threads.test.ts` (create; mirror the sibling tests'
  temp-record harness — they `zettel init` a scratch dir and drive the CLI verbs; run with the
  package's own node-native runner, and report the TOTAL test count, 958 + yours)
- Fixture: `tools/zettel-cli/test/fixtures/mixed-record.zettel/` — a vendored record whose txns
  contain ONE placed-form thread (generate its txn files with a pre-Task-7 checkout:
  `git stash` is not the tool — generate from `main` in the PRIMARY, copy in, own `fixtures:` commit)

- [ ] **Step 1: Failing gates:**
  - **G9 (mixed record, write side):** over the vendored mixed record — `zettel comment` files a
    NEW thread (assert the new txn file's ops contain `"op":"island-file"` and no island in any
    splice — Pin 4 shape again, at the file level); `zettel reply` works against BOTH the old
    placed handle and the new unplaced one; `zettel read <dir> --comments` lists BOTH with
    identical row treatment; `zettel resolve` and the retract verb work on the unplaced one.
  - **Pin 1 (the raw-surface sweep), enumerated then gated.** The enumeration (run it, paste the
    result into the test file's header comment): `grep -rn "\.markOps" tools/zettel-cli/src
    tools/newsprint/web packages/marginalia/src packages/model/src --include='*.ts' | grep -v test`
    — every fold outside the resolving readers. Known members today: `block-marks.ts`
    (`--block <h> --marks` listing: filters `isLiveClaim`, so an `island-retire` remove never
    prints as a claim — DECIDED: correct, it is not a claim; its EFFECT prints as the anchor
    mark's `removed` liveness), `attribution.ts` (`markOpAt`/`markAuthorOf`: live-claim folds,
    structurally skip removes — decided: correct), `attributesAt`/`marksInRange` successors
    (same), activity's mark arm (anchor-scroll only). GATE: over a retracted-unplaced-thread
    record, `zettel read --block <anchor-block> --marks` output asserts the comment mark shows
    its removed/retired state AND contains no `island-retire` row presented as a span claim;
    `markAuthorOf` over the old anchor span returns undefined. If the sweep turns up a surface
    not in this list, STOP and add a decided line + gate for it before proceeding.
  - **Pin 3 (honesty rider):** help text for `read --comments` gains one sentence — *"Threads
    print stored-placed first (document order), then unplaced threads by anchor; list position
    is not document order in a mixed record."* Gate: `zettel read --help` (or the comments verb
    help) contains that sentence via the help test conventions; and the prose-claims rule:
    grep the mechanism — the sentence's claim is exactly Task 6's ordering code.
- [ ] **Step 2: Run** — G9 red (CLI still ships placed until this worktree's packages are the
  ones the binary resolves — verify with `realpath` per Global Constraints).
- [ ] **Step 3: Implement** — the CLI verbs themselves need NO changes beyond what Tasks 6–8
  already gave them (builders + serialize); this task is gates, help text, and any breakage the
  gates surface. Fix what reds.
- [ ] **Step 4: Version + changelog, same commit:** minor bump (new op shape in txn files =
  output a script must learn; the help sentence = new surface). Entry names: unplaced filing,
  retirement by name, mixed-record reading order, the new skip codes. `test/version.test.ts` green.
- [ ] **Step 5: Run the full zettel-cli suite with count; commit.**

---

### Task 13: the mutation pass and the full verification table

No new production code. In order, each mutation asserted-anchor-first, restored-from-pristine,
run at GATE granularity (name the exact failing test, not the suite):

- [ ] Probe mutation 6 re-run (Task 7 step 5 repeated against the FINAL tree) — G11 red.
- [ ] Probe mutation 8 re-run — G11 inline-mark clause red.
- [ ] Delete the unplaced fold in `readThreads` — G1 red, G2 green.
- [ ] Ignore retirement (make the fold's `dead` always false) — G5 read-half red.
- [ ] Drop `threadFromIslandFile` wiring — G10 red.
- [ ] Drop the Pin 2 `opsForDiff` filter — G6 cardinality red with two live anchors.
- [ ] Drop the `idsInOp` unplaced arm — G12 red.
- [ ] Always-emit `unplaced: {}` in `docBody` — G2 + G7 byte gates red.
- [ ] Then the FULL table, with counts recorded in the final report: `tsc -b` + the six named
  per-project typechecks (Global Constraints); full vitest (expect 2574 + new, 0 fail);
  zettel-cli suite (958 + new); collab-proto (73 + new); butler (25); homepage (10/10 typecheck,
  suite untouched); whole-record fence; `mount.hidden-region-delete.test.ts` 6/6 untouched;
  newsprint e2e (`ZETTEL_NO_BROWSER=1`, only the 3 known reds); fixture `.zettel` dirs and
  frozen docs each in their own commits.
- [ ] Final commit; whole-branch review pass (read the branch as ONE diff before handing over —
  per-commit review inspects intentions, whole-branch inspects compositions).

---

## Self-review (performed at plan time)

- **Spec coverage:** §1.1→T1, §1.2→T2, §1.3→T5, §2→T3+T4 (census incl. both out-of-census
  callers; G12, G13), §3→T6 (G1, G2, G4, ordering), §4→T7 (G3+Pin 4, G11, retract), §5→T9
  (Pin 2 ruled mechanism), §6→T8 (G7, emission rule, wire twin), §7→T10 (G8), §8→T6/T8/T12
  (born-under, G9), §9→T11 (G10), §10→T13, §13 Pin 1→T12, Pin 2→T9, Pin 3→T6+T11+T12,
  Pin 4→T7+T12. No spec gate is unowned.
- **Known softness, deliberate:** three test bodies are specified by contract + fixture
  vocabulary rather than full code (marked in place); each names its assertion targets exactly.
  Two discovery points instruct STOP-and-report rather than silent resolution (docAtPath
  fallout beyond the census; Pin 1 sweep surplus; fuzz objection to re-mint id recurrence).
- **Type consistency:** `IslandHit`/`findIsland`/`findIslandAt`/`requireIsland` (T3) match every
  later use; `retireIsland(islandId, opId, span?)` (T5) matches T7/T9 calls; `reMint` signature
  (T9 hook) matches the facet impl; `IslandFile.island` (T2) matches T8's wire code and T11's
  untyped reader.
