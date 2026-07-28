# ADR 019 — Retirement by Name: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a mark `remove` name the op id it retires, so deliberate supersession wins
regardless of agent-name ordering — closing the LWW-atemporality defect and lifting freeze
clauses 1–2.

**Architecture:** `MarkOp` gains one optional field, `target?: MarkOpId`. Present ⇒ **id-form**
(retire-by-name); absent ⇒ **legacy key-form**, whose semantics are frozen exactly as they are
today. One shared rule lives in `@zettel/model` (`retiredSet` + `isLiveClaim`) and every reader
in the repo is rewritten to fold through it — that single-source-of-truth is what makes an
"all readers update together" change reviewable. Readers land before writers, so the suite is
green at every commit: until a writer emits an id-form remove, no reader can encounter one.

**Tech Stack:** TypeScript (ESM, `exactOptionalPropertyTypes: true`), vitest for `packages/*`,
`node --test` + tsx for `tools/*`, pnpm workspace.

## Global Constraints

- **Append-only.** No existing op changes shape; no op is ever mutated or deleted. The retired
  set is grow-only.
- **Legacy key-form removes keep today's semantics** — LWW competitor within the
  `(type, start, end)` key. Both forms remain readable forever.
- **`serialize` digests of existing docs must not change.** No existing op gains a field, so
  canonical JSON output over the live record must be byte-identical (ADR 019: "not the JCS
  tripwire"). This is a gate, not an assumption.
- **The dateline is Julian's alone.** No test or fixture may touch or assert it.
- **The live record is not written by this slice.** The migration re-runs against a **copy**
  only. Running it against `site/homepage.zettel` stays frozen until Julian lifts it.
- **Gate discipline (standing board rule).** Every pin whose claim names a specific line gets
  **both**: proven red before the fix, **and** the guarded line deleted to prove it fails for
  the right reason. Prove the fixture before the property.
- **Pre-change baselines** (captured 2026-07-28 on `claude/gate-practice` @ `33fb189`):
  - `npx vitest run` → **118 files passed | 1 skipped**, **857 passed | 6 skipped**
  - `npm --prefix tools/homepage test` → **39 tests: 38 pass, 0 fail, 1 todo**
  - `node --import tsx --test tools/homepage/web/*.test.ts` → **114 pass**
  - `tools/collab-proto` **73 pass** · `tools/butler` **25 pass** · `tools/zettel-cli` **78 pass**
    · `tools/md-import` **16 pass**
  - `npx tsc -b` → **3 pre-existing `error TS` lines**, all in `packages/editor/src/editor.ts`
    (`exactOptionalPropertyTypes` / `alloc`). Baseline saved for byte-comparison. Must stay
    byte-identical; it is not this slice's to fix.

---

## File Structure

**Modified — the rule (one place):**
- `packages/model/src/marks.ts` — `MarkOp.target`; `retiredSet`; `isLiveClaim`; `retireMark`;
  `attributesAt` folds through the rule.

**Modified — readers (must all land together):**
- `packages/projection/src/mark-index.ts` — `buildMarkIndex` (`attrsAt` + `overlap`) and
  `createPositionIndexedMarkIndex` (`indexOps` + `overlap`).
- `tools/homepage/src/record.ts:148-174` — `marksInRange`.
- `packages/marginalia/src/comments.ts:239` — `readThreads`' `markByHandle`.
- `packages/marginalia/src/annotations.ts:61` — `readGlosses`' `markByHandle`.

**Modified — writers (land after readers):**
- `packages/marginalia/src/comments.ts:194-197` — `buildRetractThread`.
- `tools/homepage/web/gloss-command.ts:66-69` — `buildRetractGloss`.
- `tools/homepage/scripts/migrate-gloss-to-island.ts` — `remove(oldId) + add(handle)`.

**Deliberately NOT modified:**
- `packages/model/src/mark-invert.ts` — its `removeMark` calls are **value-diff counter-ops
  over a range** ("this span should have no mark of this type"), which is genuinely key-form
  and stays key-form. Undo of an id-form retirement is handled by base-diff emitting a fresh
  `addMark` with a **new id** — ADR 019 point 5's "a second life, not a resurrection" — which
  is a property to **pin**, not code to write. Task 6 pins it.

**Created (tests):**
- `packages/model/src/mark-retirement.test.ts`
- `packages/projection/src/mark-index-retirement.test.ts`
- `packages/marginalia/src/retract-honesty.test.ts`
- `tools/homepage/test/record-retirement.test.ts`

---

### Task 1: The op shape and the one shared rule

**Files:**
- Modify: `packages/model/src/marks.ts`
- Test: `packages/model/src/mark-retirement.test.ts` (create)

**Interfaces:**
- Consumes: `PositionId`, `pidCompare`, `serializePositionId` from `./ids.js` (marks.ts already
  imports the first two from there; add the third to the same import).
- Produces, all re-exported from `@zettel/model` via `index.ts`'s existing `export * from
  "./marks.js"`:
  - `MarkOp.target?: MarkOpId`
  - `retiredSet(ops: readonly MarkOp[]): ReadonlySet<string>`
  - `isLiveClaim(op: MarkOp, retired: ReadonlySet<string>): boolean`
  - `retireMark(target: MarkOp, id: MarkOpId, path?: Path): MarkChange`

- [ ] **Step 1: Write the failing test**

Create `packages/model/src/mark-retirement.test.ts`:

```ts
import { test } from "vitest";
import assert from "node:assert/strict";
import { arrayStore, marker, text } from "./fixtures.js";
import { anchorAt } from "./anchor.js";
import { attributesAt, retiredSet, isLiveClaim, retireMark, type MarkOp } from "./marks.js";
import type { Doc } from "./doc.js";
import type { PositionId } from "./ids.js";

const pid = (agent: string, counter: number): PositionId => ({ agent, counter });

// Faithful to the live record: "import/html" mints the original, and any migration agent
// ("cc/..." ) sorts BELOW it by pidCompare (agent name first: 'c' < 'i'). That inversion is
// the whole reason this ADR exists — a fixture where the retirer outranked the author would
// pass for the wrong reason.
const IMPORT = "import/html";
const MIGRATE = "cc/gloss-migrate";

// marker at 0, "abc" at 1..3 -> "b" = [2,3)
const seed = (): { doc: Doc; start: MarkOp["start"]; end: MarkOp["end"] } => {
  const runs = [marker(pid(IMPORT, 0), "para", { holeKey: 0 }), text(pid(IMPORT, 1), "abc")];
  const bare: Doc = { store: arrayStore(runs), markOps: [] };
  return { doc: bare, start: anchorAt(bare, 2, "before"), end: anchorAt(bare, 3, "after") };
};

test("fixture: pidCompare really does rank the retirer BELOW the author", () => {
  // Prove the fixture before the property — if this inverts, every assertion below is vacuous.
  assert.ok(MIGRATE < IMPORT, "the migration agent must sort below the original author");
});

test("an add retired by name is not live, whatever its author's rank", () => {
  const { doc, start, end } = seed();
  const original: MarkOp = { id: pid(IMPORT, 50), type: "gloss", action: "add", start, end, value: "a slip" };
  const retire: MarkOp = { id: pid(MIGRATE, 0), type: "gloss", action: "remove", start, end, target: original.id };
  const replacement: MarkOp = { id: pid(MIGRATE, 1), type: "gloss", action: "add", start, end, value: "handle:1" };

  const withMarks: Doc = { ...doc, markOps: [original, retire, replacement] };
  // precondition: the ORIGINAL alone resolves, so the assertion below is about retirement
  assert.equal(attributesAt({ ...doc, markOps: [original] }, 2)["gloss"], "a slip");

  assert.equal(attributesAt(withMarks, 2)["gloss"], "handle:1");
});

test("retirement is order-free: every permutation of the same ops resolves identically", () => {
  const { doc, start, end } = seed();
  const original: MarkOp = { id: pid(IMPORT, 50), type: "gloss", action: "add", start, end, value: "a slip" };
  const retire: MarkOp = { id: pid(MIGRATE, 0), type: "gloss", action: "remove", start, end, target: original.id };
  const replacement: MarkOp = { id: pid(MIGRATE, 1), type: "gloss", action: "add", start, end, value: "handle:1" };

  const perms: MarkOp[][] = [
    [original, retire, replacement], [original, replacement, retire],
    [retire, original, replacement], [retire, replacement, original],
    [replacement, original, retire], [replacement, retire, original],
  ];
  for (const ops of perms) {
    assert.equal(attributesAt({ ...doc, markOps: ops }, 2)["gloss"], "handle:1",
      `delivery order ${ops.map((o) => o.id.agent + ":" + o.id.counter).join(",")} must not change the reading`);
  }
});

test("a legacy key-form remove keeps its old semantics (suppresses the key)", () => {
  const { doc, start, end } = seed();
  const add: MarkOp = { id: pid("aaa", 1), type: "bold", action: "add", start, end, value: true };
  const keyRemove: MarkOp = { id: pid("zzz", 1), type: "bold", action: "remove", start, end }; // no target
  assert.equal(attributesAt({ ...doc, markOps: [add, keyRemove] }, 2)["bold"], undefined);
});

test("a retired add stops SUPPRESSING — an older live add of the same type wins instead", () => {
  // The behavioural difference between retire-by-name and key-form removal, stated as a test:
  // key-form would blank the span; retirement only unseats the op it names.
  const { doc, start, end } = seed();
  const older: MarkOp = { id: pid("aaa", 1), type: "gloss", action: "add", start, end, value: "older" };
  const newer: MarkOp = { id: pid("zzz", 1), type: "gloss", action: "add", start, end, value: "newer" };
  const retireNewer: MarkOp = { id: pid("bbb", 1), type: "gloss", action: "remove", start, end, target: newer.id };
  assert.equal(attributesAt({ ...doc, markOps: [older, newer] }, 2)["gloss"], "newer");
  assert.equal(attributesAt({ ...doc, markOps: [older, newer, retireNewer] }, 2)["gloss"], "older");
});

test("an id-form remove never competes as a claim of its own", () => {
  const { doc, start, end } = seed();
  const add: MarkOp = { id: pid("aaa", 1), type: "bold", action: "add", start, end, value: true };
  // targets an op that is not in this doc at all; it must retire nothing AND claim nothing.
  const stray: MarkOp = { id: pid("zzz", 9), type: "bold", action: "remove", start, end, target: pid("nobody", 7) };
  assert.equal(attributesAt({ ...doc, markOps: [add, stray] }, 2)["bold"], true);
});

test("retireMark builds an id-form remove over the target's exact anchors", () => {
  const { doc, start, end } = seed();
  const original: MarkOp = { id: pid(IMPORT, 50), type: "gloss", action: "add", start, end, value: "a slip" };
  const change = retireMark(original, pid(MIGRATE, 0));
  assert.equal(change.markOp.action, "remove");
  assert.deepEqual(change.markOp.target, original.id);
  assert.equal(change.markOp.type, original.type);
  assert.deepEqual(change.markOp.start, original.start);
  assert.deepEqual(change.markOp.end, original.end);
  assert.equal(attributesAt({ ...doc, markOps: [original, change.markOp] }, 2)["gloss"], undefined);
});

test("retiredSet / isLiveClaim expose the rule directly", () => {
  const { start, end } = seed();
  const add: MarkOp = { id: pid("aaa", 1), type: "bold", action: "add", start, end, value: true };
  const retire: MarkOp = { id: pid("bbb", 1), type: "bold", action: "remove", start, end, target: add.id };
  const keyRemove: MarkOp = { id: pid("ccc", 1), type: "bold", action: "remove", start, end };
  const retired = retiredSet([add, retire, keyRemove]);
  assert.equal(retired.size, 1);
  assert.equal(isLiveClaim(add, retired), false, "retired by name");
  assert.equal(isLiveClaim(retire, retired), false, "an id-form remove is not a claim");
  assert.equal(isLiveClaim(keyRemove, retired), true, "a key-form remove still competes");
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
npx vitest run packages/model/src/mark-retirement.test.ts
```

Expected: FAIL — `retiredSet`, `isLiveClaim`, `retireMark` are not exported from `./marks.js`
(TypeScript/import error), and the retirement assertions fail on value mismatch.

Record the exact failure text for each test in the commit message. The two that must fail on a
**value** rather than an import — once the helpers exist but before `attributesAt` folds
through them — are "an add retired by name…" (`'a slip' !== 'handle:1'`) and "a retired add
stops SUPPRESSING…" (`'newer' !== 'older'`).

- [ ] **Step 3: Add the field and the rule**

In `packages/model/src/marks.ts`, extend the import from `./ids.js` to include
`serializePositionId`, then:

```ts
export interface MarkOp {
  readonly id: MarkOpId;
  readonly type: string;
  readonly action: MarkAction;
  readonly start: Anchor;
  readonly end: Anchor;
  readonly value?: unknown;
  // ADR 019 — retirement by name. Present ⇒ this remove RETIRES the op it names and does not
  // compete in the (type, start, end) key. Absent ⇒ legacy key-form: an LWW competitor within
  // the key, semantics frozen exactly as they were. Both forms are readable forever.
  readonly target?: MarkOpId;
}

// The grow-only retired set (ADR 019 §2): membership is order-free, commutative, idempotent —
// convergent by construction, with no clock and no comparison. Keyed by the serialized id
// because PositionId is a structural object and Set uses reference identity.
export const retiredSet = (ops: readonly MarkOp[]): ReadonlySet<string> => {
  const out = new Set<string>();
  for (const op of ops) {
    if (op.action === "remove" && op.target !== undefined) out.add(serializePositionId(op.target));
  }
  return out;
};

// The single rule every reader in the repo folds through. An op is a live claim iff it is not
// an id-form remove (those are retirements, never claims) and no remove has named it.
export const isLiveClaim = (op: MarkOp, retired: ReadonlySet<string>): boolean => {
  if (op.action === "remove" && op.target !== undefined) return false;
  return !retired.has(serializePositionId(op.id));
};
```

Rewrite `attributesAt` to fold through the rule (note it takes `doc.markOps` twice — once to
build the set, once to fold; both are already O(n) passes over the same array, so the
complexity class is unchanged):

```ts
export const attributesAt = (doc: Doc, offset: number): Attrs => {
  const retired = retiredSet(doc.markOps);
  const winner = new Map<string, MarkOp>();
  for (const op of doc.markOps) {
    if (!isLiveClaim(op, retired)) continue; // ADR 019: retired by name, or a retirement itself
    const s = resolveAnchor(doc, op.start);
    const e = resolveAnchor(doc, op.end);
    if (offset < s || offset >= e) continue; // half-open [s, e)
    const cur = winner.get(op.type);
    if (cur === undefined || pidCompare(op.id, cur.id) > 0) winner.set(op.type, op);
  }
  const out: Record<string, unknown> = {};
  for (const [type, op] of winner) if (op.action === "add") out[type] = op.value ?? true;
  return Object.keys(out).length ? Object.freeze(out) : EMPTY_ATTRS;
};
```

Add the builder next to `removeMark` (it takes the target **op**, not a doc — the anchors come
from the target, which is the whole point: a retirement cannot drift off what it retires):

```ts
// ADR 019: retire a specific prior op by name. Reuses the target's EXACT anchors and type —
// a retirement that re-derived its own anchors from offsets could drift off the op it means
// to retire, which is the bug removeMark's configFor() biases already invite (see
// buildRetractThread's note). Deliberately takes no Doc: there is nothing to resolve.
export const retireMark = (target: MarkOp, id: MarkOpId, path?: Path): MarkChange => {
  const markOp: MarkOp = {
    id, type: target.type, action: "remove", start: target.start, end: target.end, target: target.id,
  };
  const base = { op: "mark" as const, markOp };
  return path && path.length ? { ...base, path } : base;
};
```

- [ ] **Step 4: Run the tests to verify they pass**

```bash
npx vitest run packages/model/src/mark-retirement.test.ts
```

Expected: PASS, 8 tests.

- [ ] **Step 5: Run the full package suite — nothing may regress**

```bash
npx vitest run
```

Expected: **118 files + 1 new = 119 passed | 1 skipped**, **857 + 8 = 865 passed | 6 skipped**.
No existing test may change. If any does, stop: a legacy key-form remove has changed meaning,
which the ADR forbids.

- [ ] **Step 6: Mutation-check the guard**

Delete the `if (!isLiveClaim(op, retired)) continue;` line from `attributesAt`, run the new
suite, and confirm **exactly** the retirement tests fail (the two value assertions and the
permutation test) while "a legacy key-form remove keeps its old semantics" still passes.
Restore the line. Record which tests died in the commit message.

- [ ] **Step 7: Commit**

```bash
git add packages/model/src/marks.ts packages/model/src/mark-retirement.test.ts
git commit -m "feat(model)!: a remove can name the op it retires"
```

---

### Task 2: The projection readers fold through the same rule

**Files:**
- Modify: `packages/projection/src/mark-index.ts`
- Test: `packages/projection/src/mark-index-retirement.test.ts` (create)

**Interfaces:**
- Consumes: `retiredSet`, `isLiveClaim`, `MarkOp` from `@zettel/model` (Task 1).
- Produces: no signature changes. `buildMarkIndex(doc)`, `createPositionIndexedMarkIndex(doc)`
  and `foldAttrsAt(marks, offset)` keep today's exact signatures — `foldAttrsAt` stays
  retirement-unaware because **`overlap()` never reports a retired op or an id-form remove**.
  That boundary is the contract, and Step 1's first test pins it directly rather than leaving
  it implicit.

- [ ] **Step 1: Write the failing test**

Create `packages/projection/src/mark-index-retirement.test.ts`:

```ts
import { test } from "vitest";
import assert from "node:assert/strict";
import {
  arrayStore, marker, text, anchorAt, attributesAt, type Doc, type MarkOp, type PositionId,
} from "@zettel/model";
import { buildMarkIndex, createPositionIndexedMarkIndex } from "./mark-index.js";

const pid = (agent: string, counter: number): PositionId => ({ agent, counter });
const IMPORT = "import/html";
const MIGRATE = "cc/gloss-migrate";

const seed = () => {
  const runs = [marker(pid(IMPORT, 0), "para", { holeKey: 0 }), text(pid(IMPORT, 1), "abc")];
  const bare: Doc = { store: arrayStore(runs), markOps: [] };
  const start = anchorAt(bare, 2, "before"), end = anchorAt(bare, 3, "after");
  const original: MarkOp = { id: pid(IMPORT, 50), type: "gloss", action: "add", start, end, value: "a slip" };
  const retire: MarkOp = { id: pid(MIGRATE, 0), type: "gloss", action: "remove", start, end, target: original.id };
  const replacement: MarkOp = { id: pid(MIGRATE, 1), type: "gloss", action: "add", start, end, value: "handle:1" };
  return { bare, original, retire, replacement };
};

test("fixture: the un-retired doc really does read the original", () => {
  const { bare, original } = seed();
  assert.equal(attributesAt({ ...bare, markOps: [original] }, 2)["gloss"], "a slip");
});

test("buildMarkIndex.attrsAt equals attributesAt across retirement", () => {
  const { bare, original, retire, replacement } = seed();
  const doc: Doc = { ...bare, markOps: [original, retire, replacement] };
  const idx = buildMarkIndex(doc);
  for (let off = 0; off < 5; off++) {
    assert.deepEqual(idx.attrsAt(off), attributesAt(doc, off), `offset ${off}`);
  }
  assert.equal(idx.attrsAt(2)["gloss"], "handle:1");
});

test("overlap() never reports a retired op or an id-form remove — the foldAttrsAt contract", () => {
  const { bare, original, retire, replacement } = seed();
  const doc: Doc = { ...bare, markOps: [original, retire, replacement] };
  for (const idx of [buildMarkIndex(doc), createPositionIndexedMarkIndex(doc)]) {
    const reported = idx.overlap(0, 5).map((m) => m.op);
    assert.deepEqual(reported, [replacement],
      "only the live claim may be reported: the retired add and the retirement itself are both excluded");
  }
});

test("incremental index: a retirement arriving AFTER its target still retires it", () => {
  const { bare, original, retire, replacement } = seed();
  const idx = createPositionIndexedMarkIndex({ ...bare, markOps: [original] });
  assert.equal(idx.attrsAt(2)["gloss"], "a slip", "precondition: the original is live before the retirement lands");
  const after: Doc = { ...bare, markOps: [original, retire, replacement] };
  idx.addOps(after, [retire, replacement]);
  assert.equal(idx.attrsAt(2)["gloss"], "handle:1");
});

test("incremental index: a retirement arriving BEFORE its target still retires it", () => {
  // Out-of-order delivery is the convergence case the ADR's grow-only set exists for.
  const { bare, original, retire, replacement } = seed();
  const idx = createPositionIndexedMarkIndex({ ...bare, markOps: [retire] });
  const after: Doc = { ...bare, markOps: [retire, original, replacement] };
  idx.addOps(after, [original, replacement]);
  assert.equal(idx.attrsAt(2)["gloss"], "handle:1");
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
npx vitest run packages/projection/src/mark-index-retirement.test.ts
```

Expected: FAIL — `attrsAt` returns `"a slip"` where `"handle:1"` is asserted, and `overlap()`
reports all three ops instead of one.

- [ ] **Step 3: Filter in both indexes**

In `packages/projection/src/mark-index.ts`, extend the `@zettel/model` import with
`retiredSet, isLiveClaim`.

`buildMarkIndex` — build the set once and exclude non-claims from `resolved` entirely, so both
`attrsAt` and `overlap` inherit the filter and the fold below stays byte-identical to
`attributesAt`'s:

```ts
export const buildMarkIndex = (doc: Doc): MarkIndex => {
  // ADR 019: retirement is resolved ONCE, here — ops that are not live claims never enter the
  // index, so `attrsAt`'s fold and `overlap`'s report both inherit it and `foldAttrsAt` stays
  // retirement-unaware. Excluding at build time (rather than filtering per query) is what
  // keeps this index's fold provably identical to attributesAt's.
  const retired = retiredSet(doc.markOps);
  const resolved: ResolvedMark[] = doc.markOps
    .filter((op) => isLiveClaim(op, retired))
    .map((op) => ({ op, s: resolveAnchor(doc, op.start), e: resolveAnchor(doc, op.end) }));
```

The rest of `buildMarkIndex` is unchanged.

`createPositionIndexedMarkIndex` — the retired set is closure state that **grows** as ops
arrive, and the filter runs at **query** time so a retirement that arrives before its target
still bites. Add next to the other closure state:

```ts
  const retired = new Set<string>();   // ADR 019: grow-only; consulted at QUERY time, so a
                                       // retirement may arrive before or after its target.
```

Rewrite `indexOps` so id-form removes grow the set instead of entering the sorted arrays (they
must never be reported, and they carry no claim to fold):

```ts
  const indexOps = (ops: readonly MarkOp[]): void => {
    for (const op of ops) {
      if (op.action === "remove" && op.target !== undefined) {
        retired.add(serializePositionId(op.target)); // a retirement is not a claim — never indexed
        continue;
      }
      const entry: MarkEntry = { op, seq: seq++, endRank: -1 };
      insertSorted(currentDoc, byStart, entry, (o) => o.start.ref);
      insertSorted(currentDoc, byEnd, entry, (o) => o.end.ref);
    }
  };
```

Add `serializePositionId` to the `@zettel/model` import. In `overlap`, drop retired entries as
they are reported — one `Set.has` per hit, inside the loop that already resolves each hit:

```ts
    for (const entry of hits) {
      if (retired.has(serializePositionId(entry.op.id))) continue; // ADR 019: retired by name
      const s = resolveAnchor(currentDoc, entry.op.start);
```

- [ ] **Step 4: Run the tests to verify they pass**

```bash
npx vitest run packages/projection/src/mark-index-retirement.test.ts
```

Expected: PASS, 5 tests.

- [ ] **Step 5: Run the differential fuzz — the index must still equal the oracle**

```bash
npx vitest run packages/fuzz packages/projection
```

Expected: all green. These suites already assert `buildMarkIndex.attrsAt ≡ attributesAt` and
the projector's incremental output ≡ its from-scratch output; they are the reason this task can
change two index implementations at once with confidence.

- [ ] **Step 6: Mutation-check both guards**

Two separate mutations, each must kill a **different** test:
1. Delete the `.filter((op) => isLiveClaim(op, retired))` from `buildMarkIndex` → the
   `buildMarkIndex` equality test and the `overlap()` contract test fail; the incremental
   tests still pass.
2. Delete the `if (retired.has(...)) continue;` from `createPositionIndexedMarkIndex`'s
   `overlap` → both incremental tests and the `overlap()` contract test fail; the
   `buildMarkIndex` test still passes.

Restore both. If a mutation kills nothing, the test is aimed at the wrong place — fix the test
before moving on.

- [ ] **Step 7: Commit**

```bash
git add packages/projection/src/mark-index.ts packages/projection/src/mark-index-retirement.test.ts
git commit -m "feat(projection): both mark indexes resolve retirement by name"
```

---

### Task 3: The homepage and marginalia readers

**Files:**
- Modify: `tools/homepage/src/record.ts` (`marksInRange`, ~line 148)
- Modify: `packages/marginalia/src/comments.ts` (`readThreads`, ~line 239)
- Modify: `packages/marginalia/src/annotations.ts` (`readGlosses`, ~line 61)
- Test: `tools/homepage/test/record-retirement.test.ts` (create)

**Interfaces:**
- Consumes: `retiredSet`, `isLiveClaim` from `@zettel/model` (Task 1).
- Produces: no signature changes. `jsonToBlocks`, `readThreads`, `readGlosses` keep their
  shapes.

- [ ] **Step 1: Write the failing test**

Create `tools/homepage/test/record-retirement.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  arrayStore, marker, text, anchorAt, serialize, type Doc, type MarkOp, type PositionId,
} from "@zettel/model";
import { jsonToBlocks } from "../src/record.ts";

const pid = (agent: string, counter: number): PositionId => ({ agent, counter });
const IMPORT = "import/html";
const MIGRATE = "cc/gloss-migrate";

const build = (ops: MarkOp[]): string => {
  const runs = [marker(pid(IMPORT, 0), "para", { holeKey: 0 }), text(pid(IMPORT, 1), "abc")];
  return serialize({ store: arrayStore(runs), markOps: ops });
};

const anchors = () => {
  const runs = [marker(pid(IMPORT, 0), "para", { holeKey: 0 }), text(pid(IMPORT, 1), "abc")];
  const bare: Doc = { store: arrayStore(runs), markOps: [] };
  return { start: anchorAt(bare, 2, "before"), end: anchorAt(bare, 3, "after") };
};

test("fixture: an un-retired gloss mark really does reach the block reading", () => {
  const { start, end } = anchors();
  const original: MarkOp = { id: pid(IMPORT, 50), type: "gloss", action: "add", start, end, value: "a slip" };
  const marks = jsonToBlocks(build([original]))[0]!.inline.marks;
  assert.equal(marks.length, 1);
  assert.equal(marks[0]!.value, "a slip");
});

test("record.ts: a retired gloss add loses to its replacement AFTER serialize's pidCompare sort", () => {
  // This is the live failure path: serialize() canonicalizes markOps into pidCompare order,
  // which puts import/html LAST — so append-order last-wins picks the retired original.
  // Retirement by name must survive that reordering.
  const { start, end } = anchors();
  const original: MarkOp = { id: pid(IMPORT, 50), type: "gloss", action: "add", start, end, value: "a slip" };
  const retire: MarkOp = { id: pid(MIGRATE, 0), type: "gloss", action: "remove", start, end, target: original.id };
  const replacement: MarkOp = { id: pid(MIGRATE, 1), type: "gloss", action: "add", start, end, value: "handle:1" };

  const marks = jsonToBlocks(build([original, retire, replacement]))[0]!.inline.marks;
  assert.equal(marks.length, 1, "exactly one gloss mark survives");
  assert.equal(marks[0]!.value, "handle:1");
});

test("record.ts: a legacy key-form remove still blanks the span", () => {
  const { start, end } = anchors();
  const add: MarkOp = { id: pid("aaa", 1), type: "gloss", action: "add", start, end, value: "x" };
  const keyRemove: MarkOp = { id: pid("zzz", 1), type: "gloss", action: "remove", start, end };
  assert.equal(jsonToBlocks(build([add, keyRemove]))[0]!.inline.marks.length, 0);
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
node --import tsx --test tools/homepage/test/record-retirement.test.ts
```

Expected: FAIL on the second test — `'a slip' !== 'handle:1'` (and possibly `marks.length` 2,
depending on dedup) — with the first and third passing. The first passing is what proves the
fixture reaches the code under test.

- [ ] **Step 3: Filter in all three readers**

`tools/homepage/src/record.ts` — add `retiredSet, isLiveClaim` to the `@zettel/model` import,
then inside `marksInRange`, before the loop and inside it:

```ts
  const retired = retiredSet(doc.markOps);
  const marksInRange = (blockFrom: number, blockTo: number): Mark[] => {
    const winners = new Map<string, { op: MarkOp; s: number; e: number }>();
    for (const op of doc.markOps) {
      if (!isLiveClaim(op, retired)) continue; // ADR 019: retired by name, or a retirement itself
      if (!INLINE_TYPES.has(op.type)) continue;
```

Hoist `const retired = retiredSet(doc.markOps);` to just outside `marksInRange` so it is
computed once per document rather than once per block. Update the long comment above
`marksInRange` (it currently states that array-order-last-wins is what makes a superseding pair
work, and cites cross-agent id comparison as unreliable): that reasoning is now **obsolete for
id-form pairs** — say that retirement by name is what makes supersession win, and that the
array-order tiebreak survives only for legacy key-form contention.

`packages/marginalia/src/comments.ts` — `readThreads`:

```ts
  const retired = retiredSet(doc.markOps);
  const markByHandle = new Map<string, MarkOp>();
  for (const op of doc.markOps)
    if (op.type === COMMENT_MARK && op.action === "add" && isLiveClaim(op, retired))
      markByHandle.set(String(op.value), op);
```

`packages/marginalia/src/annotations.ts` — `readGlosses`, the identical change with
`GLOSS_MARK_TYPES.has(op.type)`.

Add `retiredSet, isLiveClaim` to each file's existing `@zettel/model` import.

- [ ] **Step 4: Run the tests to verify they pass**

```bash
node --import tsx --test tools/homepage/test/record-retirement.test.ts
```

Expected: PASS, 3 tests.

- [ ] **Step 5: Run every affected suite**

```bash
npx vitest run && npm --prefix tools/homepage test && node --import tsx --test tools/homepage/web/*.test.ts
```

Expected: packages **865 passed | 6 skipped** (Task 1's 8 + Task 2's 5 = 870; see note below),
homepage **42 tests: 41 pass, 1 todo**, web **114 pass**. The golden gates inside the homepage
suite are the real assertion here: the published projection must not move.

> Running total after Task 3: packages = 857 + 8 (Task 1) + 5 (Task 2) = **870 passed**;
> homepage = 39 + 3 = **42** (38 + 3 = 41 pass, 1 todo).

- [ ] **Step 6: Mutation-check each of the three guards**

Delete each `isLiveClaim` guard in turn and confirm a test dies:
1. `record.ts` → the second test in `record-retirement.test.ts` fails.
2. `comments.ts` → Task 4's retract-honesty test fails (write Task 4 first if you want this
   check now; otherwise note it and perform the check at the end of Task 4).
3. `annotations.ts` → same, for the gloss half of Task 4.

Restore each.

- [ ] **Step 7: Commit**

```bash
git add tools/homepage/src/record.ts packages/marginalia/src/comments.ts \
        packages/marginalia/src/annotations.ts tools/homepage/test/record-retirement.test.ts
git commit -m "feat(record,marginalia): every reader resolves retirement by name"
```

---

### Task 4: The writers — retract becomes honest

**Files:**
- Modify: `packages/marginalia/src/comments.ts:194-197` (`buildRetractThread`)
- Modify: `tools/homepage/web/gloss-command.ts:66-69` (`buildRetractGloss`)
- Test: `packages/marginalia/src/retract-honesty.test.ts` (create)

**Interfaces:**
- Consumes: `retireMark` from `@zettel/model` (Task 1); the readers of Task 3.
- Produces: no signature changes to `buildRetractThread(doc, agent, alloc, thread)` or
  `buildRetractGloss`.

- [ ] **Step 1: Write the failing test**

Create `packages/marginalia/src/retract-honesty.test.ts`. This is the ADR's named gate: *a
retract by an agent that sorts below the author now removes the anchor mark in `attributesAt`'s
reading, with no island-tombstone rescue required.* Isolating "no tombstone rescue" is the
whole point, so the test asserts on `attributesAt` directly — the reading the tombstone cannot
reach.

```ts
import { test } from "vitest";
import assert from "node:assert/strict";
import { attributesAt, createAllocator, serializePositionId, applyTransaction } from "@zettel/model";
import { buildComment, buildRetractThread, readThreads } from "./comments.js";
// Build the doc with the package's existing comment fixture helpers — mirror whatever
// comments.test.ts already uses to seed a doc with a paragraph of text, rather than inventing
// a second fixture shape here.

// "aaa" sorts BELOW "zzz": under pidCompare the retractor CANNOT outrank the author. Before
// ADR 019 this is exactly the case the code's own comment admitted it lost.
const AUTHOR = "zzz/author";
const RETRACTOR = "aaa/retractor";

test("a retractor that sorts below the author still removes the anchor from attributesAt", () => {
  // 1. AUTHOR comments over an offset range.
  // 2. Assert the anchor mark IS live at that offset (prove the fixture).
  // 3. RETRACTOR retracts.
  // 4. Assert attributesAt no longer carries the comment mark at that offset — WITHOUT
  //    consulting the island tombstone at all.
  // 5. Assert readThreads' default reading also drops it (the user-visible half).
});
```

Fill in steps 1–5 using the exact fixture and allocator idiom already in
`packages/marginalia/src/comments.test.ts` (read it first; do not invent a parallel fixture).
The assertions are:

```ts
  assert.notEqual(attributesAt(afterComment, offset)["comment"], undefined,
    "precondition: the anchor mark is live before the retraction");
  assert.equal(attributesAt(afterRetract, offset)["comment"], undefined,
    "ADR 019: the retirement names the add, so it wins regardless of agent rank");
  assert.equal(readThreads(afterRetract).length, 0);
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
npx vitest run packages/marginalia/src/retract-honesty.test.ts
```

Expected: FAIL on the `attributesAt(afterRetract, ...)` assertion — the key-form remove is
minted by `aaa/retractor`, loses `pidCompare` to `zzz/author`'s add, and the mark stays live.
This is the documented "known limitation" in `buildRetractThread`'s comment, now reproduced.

- [ ] **Step 3: Switch both writers to `retireMark`**

`packages/marginalia/src/comments.ts` — replace the hand-built `markRemove` with:

```ts
  const markRemove: MarkChange = retireMark(add, alloc.alloc(1)[0]!);
```

Delete the now-false "Known limitation" paragraph from `buildRetractThread`'s doc comment and
replace it with the fact: the remove names the add, so it wins by definition; rendering no
longer depends on the island tombstone to be correct. Import `retireMark` from `@zettel/model`.

`tools/homepage/web/gloss-command.ts:68` — the identical replacement:

```ts
    markOp: retireMark(add, alloc.alloc(1)[0]!).markOp,
```

or return `retireMark(add, alloc.alloc(1)[0]!)` directly if the surrounding expression is
already a `MarkChange`. Read lines 60-72 before editing to pick the right form.

- [ ] **Step 4: Run the tests to verify they pass**

```bash
npx vitest run packages/marginalia
node --import tsx --test tools/homepage/web/gloss-command.test.ts
```

Expected: PASS. `gloss-command.test.ts:83` asserts a `remove`+`gloss` op exists — it must still
pass unchanged, since an id-form remove is still `action: "remove"` with `type: "gloss"`.

- [ ] **Step 5: Complete Task 3's deferred mutation checks**

Delete the `isLiveClaim` guard in `comments.ts`'s `readThreads`, confirm the
`readThreads(afterRetract).length === 0` assertion fails, restore. Same for
`annotations.ts`/`readGlosses` against a retracted gloss.

- [ ] **Step 6: Run every suite**

```bash
npx vitest run && npm --prefix tools/homepage test && \
  node --import tsx --test tools/homepage/web/*.test.ts && \
  node --import tsx --test tools/collab-proto/test/*.test.ts
```

Expected: packages **871 passed** (870 + 1 new), homepage **41 pass / 1 todo**, web **114
pass**, collab-proto **73 pass**.

- [ ] **Step 7: Commit**

```bash
git add packages/marginalia/src/comments.ts packages/marginalia/src/retract-honesty.test.ts \
        tools/homepage/web/gloss-command.ts
git commit -m "feat(marginalia): retract names what it retires, and stops losing to the author"
```

---

### Task 5: The migration, and the todo that flips green

**Files:**
- Modify: `tools/homepage/scripts/migrate-gloss-to-island.ts`
- Modify: `tools/homepage/test/gloss-migration-lww.test.ts` (remove the `todo` marker)
- Test: the existing `tools/homepage/test/gloss-migration.test.ts` must stay green

**Interfaces:**
- Consumes: `retireMark` (Task 1); all readers (Tasks 2-3).
- Produces: `migrateGlossToIsland(dir)` — unchanged signature.

- [ ] **Step 1: Read the script and its existing gate**

```bash
sed -n '1,80p' tools/homepage/scripts/migrate-gloss-to-island.ts
```

Find the function that builds the remove+add pair (its header comment claims correctness "by
append/replay order" — that claim is what this task replaces). Read
`tools/homepage/test/gloss-migration.test.ts` so the rewrite does not break it.

- [ ] **Step 2: Flip the todo to a live test and watch it fail**

In `tools/homepage/test/gloss-migration-lww.test.ts`, delete the
`{ todo: "known defect: ..." }` argument from the first `test(...)` call so it runs for real.

```bash
node --import tsx --test tools/homepage/test/gloss-migration-lww.test.ts
```

Expected: FAIL — the migration still emits a key-form remove, so the round-tripped winner is
`import/html`'s original slip string, not the handle. **This is the headline red.** Capture the
exact assertion text.

Note: the second test in that file ("mechanism: serialize() reorders markOps…") asserts the
*old* mechanism and must **still pass** — it pins serialize's pidCompare reordering and the
last-one-wins dedup, both of which remain true. It is deliberately not about retirement. If it
fails, something reordered serialize, which is out of scope.

- [ ] **Step 3: Emit an id-form remove**

In the migration's builder, replace the hand-constructed remove with `retireMark(originalOp,
allocatedId)` — the original op object is already in hand there (its anchors are being reused).
Import `retireMark` from `@zettel/model`.

Update the script's header comment: the invariant is no longer "the new add is the LAST entry
in doc.markOps" (which `serialize()` destroys) but "the remove names the original by id, so no
ordering — append, replay, or canonical — can revive it".

- [ ] **Step 4: Run to verify it passes**

```bash
node --import tsx --test tools/homepage/test/gloss-migration-lww.test.ts \
  tools/homepage/test/gloss-migration.test.ts
```

Expected: both files PASS, **no todo**.

- [ ] **Step 5: Mutation-check**

In `retireMark`, drop the `target: target.id` field (making it emit a key-form remove) and
confirm `gloss-migration-lww.test.ts`'s first test goes red again — proving that test guards
the id-form specifically, not merely "the migration ran". Restore.

- [ ] **Step 6: Full homepage suite**

```bash
npm --prefix tools/homepage test
```

Expected: **42 tests: 42 pass, 0 fail, 0 todo** — the todo count going 1 → 0 is this task's
signature.

- [ ] **Step 7: Commit**

```bash
git add tools/homepage/scripts/migrate-gloss-to-island.ts tools/homepage/test/gloss-migration-lww.test.ts
git commit -m "feat(homepage): the gloss migration retires by name, and its pin goes green"
```

---

### Task 6: The ADR's remaining gates — convergence, legacy fidelity, undo, and the dry run

**Files:**
- Modify: `packages/fuzz/src/arbitraries.ts:54` (generate id-form retirements)
- Test: `packages/model/src/mark-retirement.test.ts` (extend — undo property)
- Test: `tools/homepage/test/record-retirement.test.ts` (extend — legacy fidelity over the
  real record)

**Interfaces:**
- Consumes: everything above. Produces: no new exports.

- [ ] **Step 1: Teach the fuzz arbitrary to retire**

Read `packages/fuzz/src/arbitraries.ts` around line 54 (the `addMark`/`removeMark` chooser).
Add a third branch that, when the doc already has at least one live mark op, emits
`retireMark(pickOne(existingOps), id)`. Keep the existing two branches — legacy key-form
removes must stay in the generated population, since their semantics are part of the contract.

- [ ] **Step 2: Run the differential and conformance fuzz**

```bash
npx vitest run packages/fuzz
```

Expected: PASS. This is the ADR's convergence gate: `projection-differential.test.ts` and
`conformance.ts` already assert that every reader agrees with `attributesAt` under random op
interleavings, so generating retirements makes them cover "a retired op stays retired under
every order" for free. If a seed fails, **do not adjust the arbitrary to dodge it** — it is a
real disagreement between two readers.

- [ ] **Step 3: Pin the undo property (no code change expected)**

Add to `packages/model/src/mark-retirement.test.ts`:

```ts
test("undoing a retirement re-adds with a NEW id — a second life, not a resurrection (ADR 019 §5)", () => {
  // Build a doc with a live mark; retire it in a transaction; invert that transaction;
  // apply the inverse. Assert:
  //   - the mark's VALUE is restored at the offset (attributesAt agrees), and
  //   - the restoring op's id is NOT the original's id (grow-only: the retired set never shrinks), and
  //   - the original id is STILL in retiredSet(doc.markOps).
});
```

Fill it in using the invert idiom already in `packages/model/src/mark-invert.test.ts` (read it
first). If this test passes without touching `mark-invert.ts`, that confirms the plan's
"deliberately NOT modified" claim — record that in the commit message. **If it fails**, stop
and report: base-diff does not restore across retirement, and that is a design question for
Julian, not a fix to improvise.

- [ ] **Step 4: Pin legacy fidelity over the real record**

Add to `tools/homepage/test/record-retirement.test.ts` a test that reads
`site/homepage.zettel` (the same `loadDoc` + `readAllTxns` idiom as
`mark-resolution-differential.test.ts`) and asserts:

```ts
test("legacy fidelity: the live record's reading is unchanged by ADR 019", () => {
  // The record contains 2 legacy key-form removes (both julian, both same-agent contention)
  // and NO id-form removes yet. So retiredSet must be EMPTY and every block's marks must match
  // a checked-in baseline captured from the PRE-change implementation.
  assert.equal(retiredSet(doc.markOps).size, 0, "precondition: the record carries no id-form removes yet");
  assert.equal(serialize(doc), baselineJson, "serialize output is byte-identical — not the JCS tripwire");
});
```

**Capture `baselineJson` from the PRE-change implementation** — check out the pre-Task-1
commit, write `serialize(loadDoc(...))` to a fixture file, then return. A baseline recomputed
from the new code is a tautology and proves nothing. Note the replica identity
(`txns=N · digest=sha256:...`) in the fixture header comment.

- [ ] **Step 5: The migration dry run against a COPY**

```bash
cp -R /Users/juliankrispel/projects/zettel/site/homepage.zettel /tmp/record-copy
```

Run the migration against `/tmp/record-copy`, then a `serialize`→`deserialize`→render
round-trip, and confirm: all 25 gloss-family marks resolve through islands, `readGlosses` and
the mark reading agree, and no gloss renders a literal slip string. **Never point this at
`site/homepage.zettel`** — freeze clause 1 is still Julian's to lift.

- [ ] **Step 6: Every gate, one run**

```bash
npx vitest run && npm --prefix tools/homepage test && \
  node --import tsx --test tools/homepage/web/*.test.ts && \
  node --import tsx --test tools/collab-proto/test/*.test.ts && \
  node --import tsx --test tools/butler/test/*.test.ts && \
  node --import tsx --test tools/zettel-cli/test/*.test.ts && \
  node --import tsx --test tools/md-import/test/*.test.ts
```

Then `npx tsc -b` and **diff its output against the saved baseline** — 3 pre-existing errors in
`packages/editor/src/editor.ts`, byte-identical. Any new error is this slice's to fix.

Also confirm the CLI genuinely inherits the new reading rather than carrying a fourth copy of
it:

```bash
grep -rn "action === \"remove\"\|action === 'remove'" tools/zettel-cli/src/ tools/collab-proto/src/
```

Every hit must either go through a Task-3 reader or be a writer. If a fourth independent
resolution loop turns up, it is a reader and belongs in Task 3 — go back and add it.

- [ ] **Step 7: Commit**

```bash
git add packages/fuzz/src/arbitraries.ts packages/model/src/mark-retirement.test.ts \
        tools/homepage/test/record-retirement.test.ts tools/homepage/test/fixtures/
git commit -m "test: ADR 019's remaining gates — convergence, legacy fidelity, undo, dry run"
```

---

### Task 7: Land the docs — the freeze clauses and the docket

**Files:**
- Modify: `docs/decisions/019-retirement-by-name.md` (Status → Implemented, with the commit)
- Modify: `docs/mark-lww-atemporality-finding.md` (freeze clauses 1–2)
- Modify: `docs/first-principles.md` (docket 002)
- Modify: `CLAUDE.md` (the 🧊 freeze bullet)
- Modify: `docs/task-board.md` (row 10 → Landed)

- [ ] **Step 1: Mark the ADR implemented**

Change the Status line from "Implementation pending (an operator slice; gates below)" to
Implemented, with the merge commit and the gate results (numbers, not adjectives).

- [ ] **Step 2: Lift freeze clauses 1–2 — but only the mechanism half**

In `docs/mark-lww-atemporality-finding.md` and the `CLAUDE.md` 🧊 bullet: the **defect** is
fixed and the migration now wins by construction. State plainly that **running the migration
against the live record remains Julian's to call** — landing the mechanism is not permission to
write the record. Cite the dry-run result from Task 6 Step 5.

Do **not** touch clause 4 (republish) — it is unrelated and already Julian-gated.

- [ ] **Step 3: Close docket 002**

In `docs/first-principles.md`, close entry 002 with the ADR's own framing: LWW by pid is the
tiebreak for the genuinely concurrent; supersession is not a tie and never was. Record that
the mistake was using one mechanism for two meanings, and that the record already contained
the correct precedent — text tombstones — all along.

- [ ] **Step 4: Fill in the board row**

Row 10's Landed column: the merge commit, the gate numbers (packages / homepage / web / cli /
tsc), which mutations killed which gates, and — per the board's own house style — what the
slice found that the plan did not predict.

- [ ] **Step 5: Commit**

```bash
git add docs/ CLAUDE.md
git commit -m "docs(adr-019,board): retirement by name landed; freeze clauses 1-2 lift"
```

---

## Self-Review

**Spec coverage** — every ADR 019 gate maps to a task:

| ADR gate | Task |
|---|---|
| `gloss-migration-lww.test.ts` todo flips to passing | 5 |
| Fuzz: random interleavings converge; a retired op stays retired under every order | 6 (+ Task 1's permutation test) |
| Legacy compatibility: byte-identical readings over the live record pre-migration | 6 Step 4 |
| Retract honesty: a low-sorting retractor wins with no tombstone rescue | 4 |
| `projection-marks.test.ts` + both golden gates stay green | 3 Step 5, 6 Step 6 |
| Migration re-runs against a copy; all 25 glosses resolve through islands | 6 Step 5 |
| Decision §1 remove targets an op id | 1 |
| Decision §2 grow-only retired set | 1 (`retiredSet`) |
| Decision §3 live adds still compete by pidCompare | 1 (fold unchanged below the filter) |
| Decision §4 a later add is untouched by earlier removes | 1 ("stops SUPPRESSING" test) + 2 (out-of-order) |
| Decision §5 undo = re-add with a new id | 6 Step 3 |
| Compatibility: every reader updates together | 2, 3 (+ 6 Step 6's grep for a fourth reader) |
| Consequences: docket 002 closes | 7 |

**Open risk, named rather than hidden:** Task 6 Step 3 asserts a property of existing code
(`mark-invert` restoring across retirement) that this plan predicts but has not measured. Its
step says to stop and report rather than improvise if it fails — that is the honest handling,
since a fix there would be a design decision, not an implementation detail.

**Sequencing invariant:** readers (1-3) land before writers (4-5), so no reader ever meets an
id-form remove it does not understand. Every commit leaves the suite green; the "one
coordinated landing" the ADR requires is the **merge**, not a single commit.
