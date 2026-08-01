# Silence at a Boundary — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No path in the record's apply/replay/present chain may return an outcome
indistinguishable from success — writes refuse loudly, readers skip visibly.

**Architecture:** A typed `Skip { code, detail }` plus an injectable `SkipSink`, added to
`@zettel/model` and threaded as an **optional** parameter through `applyOp`/`apply` into both
replay engines (`loadDoc` for node, `Store` for the browser). The three silent drops in
`applyOp` report instead of vanishing; the doc they produce is byte-identical to today's, which
is a characterization test rather than a promise. `mount`'s content-placement fallback refuses
under a view filter; `txn-loop`'s presentation hooks are contained *and* reported.

**Tech Stack:** TypeScript (ESM, `.js` import specifiers inside `packages/`, `.ts` specifiers
inside `tools/`), pnpm workspaces, vitest (`packages/**`, `tools/newsprint/web/**`),
`node --test` (`tools/collab-proto/test/*.test.ts`).

**Spec:** [docs/superpowers/specs/2026-07-31-silence-at-a-boundary-design.md](../specs/2026-07-31-silence-at-a-boundary-design.md)

## Global Constraints

- **Red-first AND mutation for every pin.** Red-before-fix proves a gate *can* fail; deleting
  the line the gate claims to guard proves it fails for the *right* reason. Both, for every gate
  in this plan.
- **Prove the fixture before the property.** Assert the transaction/doc is the shape you think
  it is, then assert what it does. An assertion against `undefined` passes for free.
- **Characterization baselines come from the PRE-change implementation.** A baseline recomputed
  from new code is a tautology. Task 1 captures its baseline before touching `ops.ts`, in its own
  commit.
- **The record is append-only.** No test or fixture touches `site/homepage.zettel/`. Nothing in
  this plan reads or writes the live record.
- **The dateline is Julian's alone.** No test or fixture asserts on it.
- **`SkipCode` is a closed union, never free strings.** Gates assert on a code.
- **Never pass a bare function reference to `Array.prototype.reduce`** once that function takes
  an optional third parameter — see Task 1, Step 1.
- Run `pnpm test` and `pnpm typecheck` before every commit.
- **`pnpm typecheck` is RED at this branch's base, and that is not yours to fix.** Verified by
  running it on the primary checkout at the same commit, not inferred from a label — "pre-existing"
  is a provenance claim and the board carries a whole row (25) about someone asserting one without
  a witness. The baseline is **exactly these three lines** (`mount.ts:269` appears twice; `tsc -b`
  reports it once per referencing project):

  ```
  packages/editor/src/editor.ts(257,32): error TS2379: ... 'alloc: Allocator | undefined' ... exactOptionalPropertyTypes
  packages/view-dom/src/mount.ts(269,51): error TS2379: ... 'alloc: Allocator | undefined' ... exactOptionalPropertyTypes
  packages/view-dom/src/mount.ts(269,51): error TS2379: ... 'alloc: Allocator | undefined' ... exactOptionalPropertyTypes
  ```

  **Re-pinned after Task 5b** (which added an option to both of those object literals): still
  **exactly three** errors at the same **two locations**, but the line numbers moved and the
  message text now also enumerates `onSkip: SkipSink | undefined`. Count by LOCATION and
  COUNT, not by line number — both shift whenever a file above them grows:

  ```
  1 × packages/editor/src/editor.ts(263,32): error TS2379
  2 × packages/view-dom/src/mount.ts(275,51): error TS2379
  ```

  Before each commit, run `pnpm typecheck` and confirm the error list is **exactly** those three —
  no more, no fewer, no new locations. A fourth line is yours. Do not "fix" the three: they are out
  of this plan's scope, and touching `editor.ts` invites exactly the scope creep this constraint
  exists to prevent.
- **All three baseline errors are the same shape — passing an optional property as
  `T | undefined` under `exactOptionalPropertyTypes: true`.** Tasks 3 and 5 add optional
  properties (`StoreOptions.onSkip`, `createTxnLoop`'s `opts.onSkip`) and can easily produce a
  fourth of the same kind. If you do, fix YOUR error (omit the key rather than passing
  `undefined`); do not add `| undefined` to the target's type.
- **`tools/*` are NOT pnpm workspace projects** — `pnpm-workspace.yaml` declares only
  `packages/*`. `pnpm --filter @zettel-tools/... test` matches nothing and exits without running a
  thing. Run collab-proto's suite as `cd tools/collab-proto; npm run test:model` (87 tests at
  baseline). Use `;` and never `&&` after `cd`: this environment's `cd` is nvm-wrapped and returns
  non-zero without a `.nvmrc`, so `cd X && cmd` silently runs nothing and reports success.

---

### Task 1: The vocabulary, `applyOp`'s voice, and the reduce trap

The whole family lives inside one 34-line function. This task gives it a way to speak, proves the
document it produces does not change, and disarms the JS footgun that the new parameter creates.

**Files:**
- Create: `packages/model/src/skip.ts`
- Create: `packages/model/src/ops.silence.test.ts`
- Modify: `packages/model/src/index.ts` (add the export)
- Modify: `packages/model/src/ops.ts:41-74`
- Modify: `packages/model/src/transaction.ts:18` and `:113`

**Interfaces:**
- Produces: `Skip { readonly code: SkipCode; readonly detail: string }`,
  `SkipCode = "unregistered-island-type" | "island-absent" | "unaddressable-offset" | "hook-threw"`,
  `SkipSink = (skip: Skip) => void`, all exported from `@zettel/model`.
  `applyOp(doc: Doc, op: Op, onSkip?: SkipSink): Doc` and
  `apply(doc: Doc, t: Transaction, onSkip?: SkipSink): Doc` — every later task consumes these
  exact signatures.
- Consumes: nothing.

**Read first:** `packages/model/src/ops.ts:41-74` (the three silent returns are lines 47, 63, 65)
and `packages/model/src/transaction.ts:18`.

**The trap, stated once so it is designed around rather than discovered:** `apply` is
`t.ops.reduce(applyOp, doc)`. `Array.prototype.reduce` calls its callback with
`(accumulator, value, index, array)`. The moment `applyOp` takes a third parameter, `reduce`
feeds it the op's **index** — `0, 1, 2…` — as the sink. Index `0` is falsy so `onSkip?.(…)`
silently does nothing for the first op and then throws `onSkip is not a function` on the second.
There are **two** such sites: `transaction.ts:18` (`apply`) and `transaction.ts:113` (inside
`invert`). Both must become explicit lambdas.

`invert` deliberately passes **no sink**. It is computing a hypothetical inverse, not applying to
the record, and a skip reported from there would be a phantom event no user action caused. Its
`reduce` still gets fixed, because the trap is about argument arity, not about whether a sink was
wanted.

- [ ] **Step 1: Capture the characterization baseline from the CURRENT code**

This runs before any source change, so the numbers it records are the old implementation's. Create
`packages/model/src/ops.silence.test.ts`:

```ts
import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { doc, marker, text, island } from "./fixtures.js";
import { applyOp } from "./ops.js";
import { serialize } from "./serialize.js";
import type { IslandChange } from "./ops.js";
import type { Doc } from "./doc.js";

// A type name deliberately registered NOWHERE in this repo. The island registry is module-global,
// so a name any other suite might register would make this fixture depend on file execution order.
const UNREGISTERED = "no-such-island-type/v1";

const base: Doc = doc(
  marker(pid("a", 0), "paragraph"),
  text(pid("a", 1), "hello"),
  island(pid("a", 2), UNREGISTERED),
);

// The three silent returns in applyOp, as three ops. Named by the line each one reaches.
const unregisteredType: IslandChange =
  { op: "island", islandId: pid("a", 2), change: { kind: "irrelevant" } };        // ops.ts:65
const targetAbsent: IslandChange =
  { op: "island", islandId: pid("a", 99), change: { kind: "irrelevant" } };       // ops.ts:63
const pathStepAbsent: IslandChange =
  { op: "island", islandId: pid("a", 2), change: { kind: "irrelevant" },
    path: [{ islandId: pid("a", 98), slotId: "body" }] };                          // ops.ts:47

// PROVE THE FIXTURE BEFORE THE PROPERTY: if `base` did not actually contain an island of the
// unregistered type, every assertion below would pass against a doc that never reached line 65.
test("fixture: base holds exactly one island, of the unregistered type", () => {
  const islands = [...base.store.runs()].filter((r) => r.kind === "island");
  expect(islands).toHaveLength(1);
  expect(islands[0]).toMatchObject({ islandType: UNREGISTERED });
});

// CHARACTERIZATION BASELINE (captured 2026-07-31 from the PRE-change implementation). The doc each
// of these three ops produces must not change when they learn to report. This is the convergence
// claim of the spec's §4 as a test: every existing consumer that forgets to register keeps loading
// the document it loads today.
test("baseline: all three silent paths leave the doc byte-identical to its input", () => {
  const bytes = serialize(base);
  expect(serialize(applyOp(base, unregisteredType))).toBe(bytes);
  expect(serialize(applyOp(base, targetAbsent))).toBe(bytes);
  expect(serialize(applyOp(base, pathStepAbsent))).toBe(bytes);
});
```

- [ ] **Step 2: Run it against unchanged source — it must PASS**

Run: `pnpm vitest run packages/model/src/ops.silence.test.ts`
Expected: 2 passed. This is the one test in the plan that starts green on purpose — it is a
baseline, not a red-first gate. If it fails now, the fixture is wrong and everything built on it
would be measuring the wrong document.

- [ ] **Step 3: Commit the baseline alone**

```bash
git add packages/model/src/ops.silence.test.ts
git commit -m "test(model): characterization baseline for applyOp's three silent returns

Captured from the pre-change implementation, per the plan's global constraint:
a baseline recomputed from new code is a tautology. Pins that reporting must
not move the document."
```

- [ ] **Step 4: Write the failing gates**

Append to `packages/model/src/ops.silence.test.ts`:

```ts
import { apply, tx } from "./transaction.js";
import type { Skip } from "./skip.js";

const collect = (): { skips: Skip[]; sink: (s: Skip) => void } => {
  const skips: Skip[] = [];
  return { skips, sink: (s) => skips.push(s) };
};

test("an island op against an unregistered type reports, and still returns the doc", () => {
  const { skips, sink } = collect();
  const out = applyOp(base, unregisteredType, sink);
  expect(skips).toEqual([{ code: "unregistered-island-type", detail: UNREGISTERED }]);
  expect(serialize(out)).toBe(serialize(base));
});

test("an island op whose target is absent reports island-absent", () => {
  const { skips, sink } = collect();
  applyOp(base, targetAbsent, sink);
  expect(skips).toHaveLength(1);
  expect(skips[0]!.code).toBe("island-absent");
});

test("a path step naming an absent island reports island-absent", () => {
  const { skips, sink } = collect();
  applyOp(base, pathStepAbsent, sink);
  expect(skips).toHaveLength(1);
  expect(skips[0]!.code).toBe("island-absent");
});

// THE ≥2-OPS HONESTY CONDITION (spec §7 gate 1). A single-op fixture cannot distinguish
// "reported once per op" from "reported once per transaction", AND it passes under the reduce
// trap for the wrong reason: reduce would feed index 0, which is falsy, so `onSkip?.()` would
// no-op and the test would see zero skips only if it expected zero. Two ops, both skipping, is
// the smallest fixture that can tell the truth here.
test("apply reports once PER OP, not once per transaction", () => {
  const { skips, sink } = collect();
  const t = tx({ origin: "test", agent: "a" }, unregisteredType, targetAbsent);
  expect(t.ops).toHaveLength(2); // prove the fixture before the property
  apply(base, t, sink);
  expect(skips.map((s) => s.code)).toEqual(["unregistered-island-type", "island-absent"]);
});

// THE EXPLICIT-LAMBDA GATE (spec §7 gate 2). If `apply` is ever restored to
// `t.ops.reduce(applyOp, doc)`, reduce hands applyOp the op's INDEX as its sink: op 0 gets the
// falsy 0 (silently no sink at all) and op 1 gets 1, which is not callable. This test fails on
// both halves of that — it is the gate for a footgun that has no other symptom.
test("apply threads the caller's sink, never reduce's index argument", () => {
  const { skips, sink } = collect();
  const t = tx({ origin: "test", agent: "a" }, unregisteredType, unregisteredType);
  expect(() => apply(base, t, sink)).not.toThrow();
  expect(skips).toHaveLength(2);
});
```

- [ ] **Step 5: Run the new gates — they must FAIL**

Run: `pnpm vitest run packages/model/src/ops.silence.test.ts`
Expected: FAIL. The import of `./skip.js` does not resolve — "Failed to resolve import". That is
the correct first failure; the behaviour assertions cannot even be reached yet.

- [ ] **Step 6: Create the vocabulary**

Create `packages/model/src/skip.ts`:

```ts
// A path is silent when its outcome is indistinguishable from success (ADR 021).
//
// This module is that ADR's vocabulary. A `Skip` is what a reader says instead of going quiet:
// it names WHAT was not done and WHY, in a form a caller can count, aggregate, surface, or
// assert on. It is deliberately NOT an error — the paths that emit it are ones where continuing
// is correct (a replay must tolerate what it finds; validity is interpretation at read time).
// What is not correct is continuing WITHOUT SAYING SO.
//
// `SkipCode` is a closed union rather than a free string on purpose: a gate asserts on a code,
// so rewording a `detail` cannot silently un-guard a test, and a new member of the family cannot
// be added without the type system asking where it belongs.
export type SkipCode =
  // An op:island change against an island whose type has no registered model facet. The op is
  // dropped (the doc is unchanged) — the surface simply lacks the capability to interpret it.
  | "unregistered-island-type"
  // An op names an island — as its target, or as a step in its path — that is not in the doc.
  | "island-absent"
  // An offset that the view cannot address, because a view filter renders a subset of the model.
  | "unaddressable-offset"
  // A presentation hook threw. The doc mutation it accompanied stands; the hook's effect does not.
  | "hook-threw";

export interface Skip {
  readonly code: SkipCode;
  readonly detail: string;
}

// Where a skip goes. Injectable everywhere it is accepted, exactly as `loadDoc`'s `onQuarantine`
// already is — the shape this generalizes.
export type SkipSink = (skip: Skip) => void;
```

Add to `packages/model/src/index.ts`, immediately after the `./ops.js` line:

```ts
export * from "./skip.js";
```

- [ ] **Step 7: Give `applyOp` its voice**

In `packages/model/src/ops.ts`, add the import:

```ts
import type { Skip, SkipSink } from "./skip.js";
```

Change the signature and the three returns (lines 41, 47, 63, 65 in the current file):

```ts
export const applyOp = (doc: Doc, op: Op, onSkip?: SkipSink): Doc => {
  const skip = (code: Skip["code"], detail: string): Doc => {
    onSkip?.({ code, detail });
    return doc;
  };
  const path = op.path ?? [];
  if (path.length > 0) {
    const [step, ...rest] = path;
    const runs = [...doc.store.runs()];
    const idx = runs.findIndex((r) => r.kind === "island" && pidEquals(r.id, step!.islandId));
    if (idx < 0) return skip("island-absent", `path step names island ${step!.islandId.agent}@${step!.islandId.counter}, not in doc`);
    const isl = runs[idx] as IslandRun;
    const slot = isl.slots[step!.slotId] ?? { store: arrayStore([]), markOps: [] };
    const newSlot = applyOp(slot, { ...op, path: rest }, onSkip);
    // ... unchanged remainder of the path branch ...
```

and, in the `op:"island"` branch:

```ts
  if (op.op === "island") {
    const runs = [...doc.store.runs()];
    const idx = runs.findIndex((r) => r.kind === "island" && pidEquals(r.id, op.islandId));
    if (idx < 0) return skip("island-absent", `op targets island ${op.islandId.agent}@${op.islandId.counter}, not in doc`);
    const islandType = (runs[idx] as IslandRun).islandType;
    const facet = getIslandModel(islandType);
    if (!facet) return skip("unregistered-island-type", islandType);
    // ... unchanged remainder ...
```

Note the recursion at the path branch now forwards `onSkip`, so a skip inside a nested island
slot reaches the same sink as a top-level one.

- [ ] **Step 8: Disarm both reduce sites**

In `packages/model/src/transaction.ts`, line 18:

```ts
// NOT `t.ops.reduce(applyOp, doc)`: reduce calls its callback with (acc, value, index, array), so
// a bare `applyOp` reference would receive the op's INDEX as its `onSkip` argument — 0 for the
// first op (falsy, so the sink silently vanishes) and 1 for the second (not callable, so it
// throws). An API whose misuse is indistinguishable from correct use is itself a member of the
// family this parameter exists to end. Gated by ops.silence.test.ts's explicit-lambda test.
export const apply = (doc: Doc, t: Transaction, onSkip?: SkipSink): Doc =>
  t.ops.reduce((d, op) => applyOp(d, op, onSkip), doc);
```

and line 113, inside `invert` — same trap, no sink by design:

```ts
    // `invert` computes a HYPOTHETICAL inverse; it does not apply to the record. A skip reported
    // from here would be a phantom event no user action caused, so no sink is threaded. The
    // lambda is still required: see the reduce note on `apply` above.
    after = t.ops.reduce((d, op) => applyOp(d, op), before);
```

Add `SkipSink` to the import from `./skip.js` at the top of `transaction.ts`.

- [ ] **Step 9: Run the gates — they must PASS**

Run: `pnpm vitest run packages/model/src/ops.silence.test.ts`
Expected: 7 passed (2 baseline + 5 new).

- [ ] **Step 10: Mutation-prove each gate**

For each, make the change, confirm the named test goes red, then revert:

1. Delete `onSkip?.({ code, detail })` from `skip` → the three per-code tests fail.
2. Restore `t.ops.reduce(applyOp, doc)` at `transaction.ts:18` → "apply threads the caller's
   sink" fails with `onSkip is not a function`, and "reports once PER OP" fails.
3. Change `skip("unregistered-island-type", …)` to `skip("island-absent", …)` → the code
   assertion fails, proving the closed union is actually being asserted.

- [ ] **Step 11: Full suite, typecheck, commit**

Run: `pnpm test && pnpm typecheck`
Expected: all green. `apply`'s new parameter is optional, so no existing caller changes.

```bash
git add packages/model/src/skip.ts packages/model/src/ops.ts packages/model/src/transaction.ts packages/model/src/index.ts packages/model/src/ops.silence.test.ts
git commit -m "feat(model): applyOp's three silent returns learn to speak

Skip/SkipCode/SkipSink, and an optional sink on applyOp/apply. The doc each
path produces is unchanged (characterization baseline, captured pre-change) —
what changes is that the drop is now sayable.

Both reduce(applyOp, ...) sites become explicit lambdas: reduce feeds a bare
callback the op's INDEX as its third argument, which is an API whose misuse is
indistinguishable from correct use — the family this parameter exists to end."
```

---

### Task 2: The sink at `loadDoc` (the node replay engine)

**Files:**
- Modify: `tools/collab-proto/src/doc-dir.ts:36-80`
- Create: `tools/collab-proto/test/loader-skips.test.ts`

**Interfaces:**
- Consumes: `Skip`, `SkipSink`, `apply(doc, t, onSkip?)` from Task 1.
- Produces: `LoadSkip extends Skip { readonly file: string }`;
  `loadDoc(baseJson, txns, onQuarantine?, onSkips?)` where
  `onSkips: (skips: readonly LoadSkip[]) => void`.

**Read first:** `tools/collab-proto/src/doc-dir.ts:30-80`. This is the shape being generalized —
match its idiom (typed record, injectable callback, `console.warn` default) rather than inventing
a parallel one.

**Why a batch callback here and a per-skip sink in the model:** `applyOp` cannot aggregate — it
sees one op. `loadDoc` replays a whole record and knows when it is finished, so it collects and
reports **once**, which is what makes "2 ops skipped: unregistered island type" a single line
instead of a scroll. This mirrors `onQuarantine` exactly, and keeps a skip distinguishable from a
quarantine: a quarantined file is corrupt or hostile, a skip is a **local capability gap**. Filing
one under the other would be a lie about what happened.

- [ ] **Step 1: Write the failing test**

Create `tools/collab-proto/test/loader-skips.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { serialize, doc, marker, text, island, pid, tx } from "@zettel/model";
import type { IslandChange } from "@zettel/model";
import { loadDoc, type TxnFile, type LoadSkip } from "../src/doc-dir.ts";
import { envelopeOf, txnToJson } from "../src/txn-io.ts";

// A type name registered nowhere in this repo: the record holds an island whose meaning this
// reader cannot interpret. That is a CAPABILITY GAP, not a corrupt file — the distinction this
// test exists to keep visible.
const UNREGISTERED = "no-such-island-type/v1";

const seed = (): string => serialize(doc(
  marker(pid("julian", 0), "paragraph"),
  text(pid("julian", 1), "The quick brown fox"),
  island(pid("julian", 2), UNREGISTERED),
));

const islandOp: IslandChange =
  { op: "island", islandId: pid("julian", 2), change: { kind: "setResolved", value: true } };

const files = (): readonly TxnFile[] => {
  const txn = tx({ origin: "user", agent: "julian" }, islandOp);
  return [{ name: "julian.10.json", json: txnToJson(envelopeOf(txn, "10", { seq: 1 })) }];
};

test("an op against an unregistered island type is skipped VISIBLY, not silently", () => {
  const seen: LoadSkip[][] = [];
  const d = loadDoc(seed(), files(), undefined, (s) => seen.push([...s]));
  // Prove the fixture: the record really does still hold that island after the load.
  assert.equal([...d.store.runs()].filter((r) => r.kind === "island").length, 1);
  assert.equal(seen.length, 1, "onSkips is called exactly once, after the whole replay");
  assert.deepEqual(seen[0], [
    { code: "unregistered-island-type", detail: UNREGISTERED, file: "julian.10.json" },
  ]);
});

test("a clean record calls onSkips not at all", () => {
  const clean = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "hi")));
  let called = 0;
  loadDoc(clean, [], undefined, () => { called += 1; });
  assert.equal(called, 0);
});
```

- [ ] **Step 2: Run it — it must FAIL**

Run: `cd tools/collab-proto; npm run test:model`
Expected: FAIL — `loadDoc` takes three parameters, so the fourth argument is ignored and
`seen.length` is 0, and `LoadSkip` does not exist (a type error under `pnpm typecheck`).

- [ ] **Step 3: Implement**

In `tools/collab-proto/src/doc-dir.ts`, add to the imports from `@zettel/model`:
`type Skip`. Then, next to `QuarantinedTxn`:

```ts
// A skip carries WHICH FILE it came from, which `Skip` alone cannot know — the model reports per
// op, the loader is the layer that knows the op's provenance. Kept distinct from QuarantinedTxn on
// purpose: a quarantined file is corrupt or hostile and its contents never applied; a skip is a
// LOCAL CAPABILITY GAP — the file was fine, this reader simply cannot interpret one of its ops.
// Filing the second under the first would mislabel a missing `registerCommentIsland()` call as a
// damaged record.
export interface LoadSkip extends Skip {
  readonly file: string;
}

// Default surface for skips: one aggregated console.warn, counted by code. Aggregated rather than
// per-skip because a replay of a long record can hit the same capability gap on every txn, and a
// thousand identical lines is a way of being silent.
const warnSkips = (skips: readonly LoadSkip[]): void => {
  const byCode = new Map<string, number>();
  for (const s of skips) byCode.set(s.code, (byCode.get(s.code) ?? 0) + 1);
  const summary = [...byCode].map(([code, n]) => `${n} ${code}`).join(", ");
  console.warn(`loadDoc: ${skips.length} op(s) skipped: ${summary}`);
};
```

Change the signature and the apply call:

```ts
export const loadDoc = (
  baseJson: string,
  txns: readonly TxnFile[],
  onQuarantine: (bad: readonly QuarantinedTxn[]) => void = warnQuarantine,
  onSkips: (skips: readonly LoadSkip[]) => void = warnSkips,
): Doc => {
```

and inside phase 2:

```ts
  const skips: LoadSkip[] = [];
  let doc = base;
  for (const l of loaded) {
    try { doc = apply(doc, txnOf(l.env), (s) => skips.push({ ...s, file: l.name })); }
    catch (e) { quarantined.push({ name: l.name, reason: reasonOf(e) }); }
  }
  if (quarantined.length > 0) onQuarantine(quarantined);
  if (skips.length > 0) onSkips(skips);
  return doc;
```

- [ ] **Step 4: Run — it must PASS**

Run: `cd tools/collab-proto; npm run test:model`
Expected: both new tests pass, and `loader-quarantine.test.ts` still passes untouched (the
default parameter keeps every existing caller working).

- [ ] **Step 5: Mutation-prove**

Delete `if (skips.length > 0) onSkips(skips);` → the first test fails on `seen.length`. Change
`{ ...s, file: l.name }` to `{ ...s, file: "?" }` → the `deepEqual` fails, proving the file
attribution is asserted and not decorative. Revert both.

- [ ] **Step 6: Commit**

```bash
git add tools/collab-proto/src/doc-dir.ts tools/collab-proto/test/loader-skips.test.ts
git commit -m "feat(collab-proto): loadDoc surfaces skipped ops, aggregated and attributed

Generalizes the quarantine shape it already had. A skip is kept distinct from a
quarantine deliberately: a quarantined file is corrupt, a skip is a local
capability gap — mislabelling the second as the first would blame the record for
a missing registration call."
```

---

### Task 3: The sink at `Store` (the browser replay engine), and the engine differential

Newsprint's `Client` builds a `Store`, whose memoized `getDoc` performs the full replay.
`loadDoc` is **never** on that path — so Task 2 alone would leave the exact surface row 27 was
found on still silent.

**Files:**
- Modify: `packages/editor-core/src/store.ts:125-140` (`StoreOptions`) and `:218` (the replay)
- Modify: `tools/collab-proto/src/client-core.ts:155-158`
- Create: `packages/editor-core/src/store.skips.test.ts`
- Modify: `tools/collab-proto/test/loader-skips.test.ts` (add the differential)

**Interfaces:**
- Consumes: `apply(doc, t, onSkip?)`, `SkipSink` (Task 1); `LoadSkip`, `loadDoc(…, onSkips)` (Task 2).
- Produces: `StoreOptions.onSkip?: SkipSink`; `new Client(agent, baseJson, txns?, onSkip?)`.

- [ ] **Step 1: Write the failing Store gate**

Create `packages/editor-core/src/store.skips.test.ts`:

```ts
import { expect, test } from "vitest";
import { doc, marker, text, island, pid, tx, type Skip, type IslandChange } from "@zettel/model";
import { createStore } from "./store.js";

const UNREGISTERED = "no-such-island-type/v1";

const base = doc(
  marker(pid("julian", 0), "paragraph"),
  text(pid("julian", 1), "hello"),
  island(pid("julian", 2), UNREGISTERED),
);

const islandOp: IslandChange =
  { op: "island", islandId: pid("julian", 2), change: { kind: "setResolved", value: true } };

test("the browser replay engine reports a skip too, not only loadDoc", () => {
  const skips: Skip[] = [];
  const store = createStore(base, { agent: "obs", onSkip: (s) => skips.push(s) });
  store.applyExternal([{
    txn: tx({ origin: "user", agent: "julian" }, islandOp),
    order: { seq: 1, agent: "julian", counter: 10 },
  }]);
  store.getDoc(); // the replay is memoized and lazy — nothing happens until the doc is asked for
  expect(skips.map((s) => s.code)).toEqual(["unregistered-island-type"]);
});
```

**Note for the implementer:** check `ExternalEntry`'s exact shape at
`packages/editor-core/src/store.ts` before running — if it names its fields differently, use the
real ones; the assertion is what matters, not the literal.

- [ ] **Step 2: Run it — it must FAIL**

Run: `pnpm vitest run packages/editor-core/src/store.skips.test.ts`
Expected: FAIL — `onSkip` is not a property of `StoreOptions` (type error), and `skips` is empty.

- [ ] **Step 3: Implement in `store.ts`**

Add to `StoreOptions`:

```ts
  // Where this replica's skipped ops go (ADR 021). The Store is the BROWSER's replay engine —
  // `loadDoc` is never on that path — so a sink installed only there would leave every browser
  // surface silent, which is the exact shape row 27 was found in.
  readonly onSkip?: SkipSink;
```

and thread it at the replay (line 218):

```ts
      docMemo = ordered.reduce((d, e) => apply(d, e.txn, opts.onSkip), base);
```

Add `type SkipSink` to the `@zettel/model` import.

- [ ] **Step 4: Thread it through `Client`**

In `tools/collab-proto/src/client-core.ts`:

```ts
  constructor(agent: string, baseJson: string, txns: readonly TxnFile[] = [], onSkip?: SkipSink) {
    // ...
    this.store = createStore(deserialize(baseJson), { agent, canonicalizeTxn, onSkip });
```

Add `type SkipSink` to its `@zettel/model` import.

- [ ] **Step 5: Write the engine differential gate**

Append to `tools/collab-proto/test/loader-skips.test.ts`:

```ts
import { Client } from "../src/client-core.ts";
import type { Skip } from "@zettel/model";

// THE ENGINE DIFFERENTIAL (spec §7 gate 4). This repo replays a record two ways, and they are
// already pinned equal on ORDER (store.ts's compareOrder is "IDENTICAL to doc-dir.ts's orderKey,
// by contract"). Their skip reporting inherits that obligation: the same record must produce the
// same skips through either engine, or a defect is visible to CLI readers and invisible to
// browser readers — which is how this family stayed hidden in the first place.
test("loadDoc and Store report the SAME skips for the same record", () => {
  const loaderSkips: Skip[] = [];
  loadDoc(seed(), files(), undefined, (s) => loaderSkips.push(...s.map(({ file: _f, ...rest }) => rest)));

  const storeSkips: Skip[] = [];
  const client = new Client("obs", seed(), files(), (s) => storeSkips.push(s));
  void client.doc; // force the lazy replay

  assert.deepEqual(storeSkips, loaderSkips);
  assert.equal(loaderSkips.length, 1); // prove the fixture: a differential over two empty arrays proves nothing
});
```

The last assertion is not decoration. A differential test whose two sides are both empty passes
forever and guards nothing — the exact failure mode the board's "three gates that were green for
the wrong reason" entry records.

- [ ] **Step 6: Run both suites — they must PASS**

Run, from the repo root: `pnpm vitest run packages/editor-core/src/store.skips.test.ts`
Then, separately: `cd tools/collab-proto; npm run test:model`
Expected: all green.

- [ ] **Step 7: Mutation-prove**

Revert `store.ts:218` to `apply(d, e.txn)` → the Store gate and the differential both fail.
Delete the `assert.equal(loaderSkips.length, 1)` line and also break both engines → observe that
the differential alone still passes, which is why that line is there. Revert everything.

- [ ] **Step 8: Commit**

```bash
git add packages/editor-core/src/store.ts packages/editor-core/src/store.skips.test.ts tools/collab-proto/src/client-core.ts tools/collab-proto/test/loader-skips.test.ts
git commit -m "feat(editor-core): the browser replay engine reports skips too

Store is the browser's replay path — loadDoc is never on it — so a sink at the
loader alone would leave every browser surface silent, which is the exact shape
row 27 was found in. Differential gate pins the two engines to the same skips,
extending the order-oracle contract they already hold."
```

---

### Task 4: Row 28 — content refuses, carets clamp

**Files:**
- Modify: `packages/view-dom/src/mount.ts:1059-1064` (`insertText`) and `:1088-1092` (`dispatch`)
- Create: `packages/view-dom/src/mount.showblock-insert.test.ts`

**Interfaces:**
- Consumes: `nearestRenderedOffset(doc, map, offset)` from `./selection.js` (already imported by
  `mount.ts:4`).
- Produces: nothing consumed downstream.

**Read first:** `packages/view-dom/src/mount.ts:825-860` (`restoreCaretFromAnchor` — the
filter-conditional shape this follows) and `packages/view-dom/src/mount.showblock-caret.test.ts`
(the harness to copy: jsdom env, `isBody` predicate, `bodyOnly` doc).

**The two sites are NOT the same case, and the spec's §4 heading is corrected here.** Both
currently fall back to `positionCount(doc)`, which counts the whole document including blocks a
view filter hides. But:

- `insertText` (`:1062`) uses its fallback to decide **where text goes**. That is content.
- `dispatch` (`:1091`) uses its fallback only to snapshot a **selection** it will re-write
  afterwards. That is a caret.

The spec's own principle — *a caret may be clamped; content may not*, because a content guess
becomes a permanent attributed fact in an append-only record while a caret guess self-corrects on
the next keystroke — therefore splits them: **`insertText` refuses, `dispatch` clamps.** Applying
"refuse" to both would break `dispatch` for a cosmetic reason; applying "clamp" to both would let
the editor guess where a sentence lands.

`insertText` is the **programmatic** path — it is where the DX façade's `editor.type()` lands, and
its own comment says the fallback exists for "right after mount, before any user caret". A real
keystroke always resolves a selection, so refusing here cannot break typing for a user.

- [ ] **Step 1: Write the failing tests**

Create `packages/view-dom/src/mount.showblock-insert.test.ts`:

```ts
// @vitest-environment jsdom
// Row 28. `insertText`'s no-selection fallback is positionCount(doc) — the WHOLE document,
// including blocks a view filter deliberately does not render — so under `showBlock` it hands
// offsetToDomPoint an offset with no DOM and the editor throws instead of doing something
// defensible. The fix is not to clamp: a content guess becomes a permanent, attributed fact in an
// append-only record, where a misplaced sentence cannot be edited away, only annotated. So the
// content path REFUSES and the caret path (dispatch's selection snapshot) clamps.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, positionCount, materialize, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

const isBody = (blockType: string): boolean => blockType === "paragraph";

// One rendered block and one the filter hides — the newsprint shape in miniature.
const mixed: Doc = doc(
  marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"),
  marker(pid("a", 2), "marginalia"), text(pid("a", 3), "a thread nobody rendered"),
);

test("fixture: the hidden block really is beyond the rendered space", () => {
  // Prove the fixture before the property: if `mixed` rendered entirely, the fallback offset
  // would be addressable and every assertion below would pass for the wrong reason.
  handle = mount(root, mixed, { agent: "a", showBlock: isBody });
  expect(root.textContent).toContain("hello");
  expect(root.textContent).not.toContain("a thread nobody rendered");
  expect(positionCount(handle.getDoc())).toBeGreaterThan(materialize(handle.getDoc()).indexOf("a thread"));
});

test("with a view filter and no selection, insertText REFUSES by name", () => {
  handle = mount(root, mixed, { agent: "a", showBlock: isBody });
  expect(() => handle!.type("X")).toThrow(/no resolvable selection.*filtered subset/i);
  // And it refuses BEFORE committing: the document is untouched.
  expect(materialize(handle.getDoc())).not.toContain("X");
});

test("with NO view filter, the doc-end fallback still inserts — the fix is not a regression", () => {
  handle = mount(root, mixed, { agent: "a" });
  handle.type("X");
  expect(materialize(handle.getDoc())).toContain("X");
});
```

**Note for the implementer:** `handle.type` is the DX façade's name for the `insertText` path.
Confirm the exact method on `MountHandle` before running (see `mount.ts`'s returned object); if it
is named differently, use the real name — the three assertions are the contract.

- [ ] **Step 2: Run — the first two must FAIL**

Run: `pnpm vitest run packages/view-dom/src/mount.showblock-insert.test.ts`
Expected: the refusal test fails with `offset N maps to no block` — a throw, but the *wrong* one,
from four frames down. That distinction is the whole task.

- [ ] **Step 3: Implement**

In `mount.ts`, add above `insertText`:

```ts
    // The no-selection fallback, split by what the caller is about to do with it (ADR 021).
    //
    // A CARET may be clamped: it is ephemeral UI state that self-corrects on the next keystroke,
    // and `nearestRenderedOffset` lands it on the pixel it already occupied. CONTENT may not: an
    // insert becomes a permanent, attributed fact in an append-only record, where a misplaced
    // sentence cannot be edited away — only annotated. The covenant is that what I said is what
    // the record holds, and that includes WHERE. So a view filter plus no resolvable selection is
    // a refusal on the content path, with a message naming the condition and the remedy, rather
    // than an `offset N maps to no block` thrown from inside offsetToDomPoint.
    //
    // With no filter installed every model offset is renderable by construction, so the original
    // doc-end fallback stands unchanged — gated, so this cannot silently become a regression.
    const contentFallback = (d: Doc): { lo: number; hi: number } => {
      if (opts?.showBlock !== undefined)
        throw new Error(
          "insertText: no resolvable selection, and this view renders a filtered subset of the document (showBlock) — set a selection before inserting",
        );
      const end = positionCount(d);
      return { lo: end, hi: end };
    };

    // The caret counterpart: clamp to the nearest offset this view can actually address. Falls
    // back to the raw end only when the map holds no blocks at all (an empty projection), where
    // there is no addressable offset to clamp to and nothing will be written anyway.
    const caretFallback = (d: Doc): { lo: number; hi: number } => {
      const end = positionCount(d);
      const near = nearestRenderedOffset(d, map, end) ?? end;
      return { lo: near, hi: near };
    };
```

Then, in `insertText` (line 1062):

```ts
      const r = resolveRange() ?? contentFallback(doc);
```

and in `dispatch` (line 1091):

```ts
      const before = resolveRange() ?? caretFallback(doc);
```

- [ ] **Step 4: Run — all three must PASS**

Run: `pnpm vitest run packages/view-dom/src/mount.showblock-insert.test.ts`
Expected: 4 passed (including the fixture test).

- [ ] **Step 5: Mutation-prove**

Delete the `if (opts?.showBlock !== undefined) throw` → the refusal test fails with the old
`maps to no block`, proving the gate distinguishes the two throws rather than merely observing
that *something* threw. Replace `caretFallback`'s `nearestRenderedOffset` with `end` → run the
full view-dom suite and confirm nothing silently depends on the unclamped value. Revert both.

- [ ] **Step 6: Full suite, commit**

Run: `pnpm test && pnpm typecheck`

```bash
git add packages/view-dom/src/mount.ts packages/view-dom/src/mount.showblock-insert.test.ts
git commit -m "fix(view-dom): content refuses where a caret would clamp (row 28)

insertText's no-selection fallback claimed to insert 'at the end' and computed
that end over the whole document, including blocks showBlock hides. Under a view
filter it now refuses by name instead of throwing a positional error four frames
down; with no filter the doc-end fallback stands, and that half is gated too.

dispatch's fallback is a SELECTION snapshot, not content, so it clamps via
nearestRenderedOffset instead — a caret guess self-corrects on the next
keystroke, a content guess is a permanent attributed fact in an append-only
record."
```

---

### Task 5: Row 29 — the containment half

`ed121e2` fixed the instance (a doc-end caret no longer resolves into the void). It did not fix
the class: any other throw from a presentation hook still takes the repaint with it.

**Files:**
- Modify: `packages/editor-core/src/txn-loop.ts:196` (opts) and `:344-348` (the hook calls)
- Create: `packages/editor-core/src/txn-loop.containment.test.ts`

**Interfaces:**
- Consumes: `Skip`, `SkipSink` (Task 1).
- Produces: `createTxnLoop(doc, { agent?, alloc?, onSkip? })`.

**Read first:** `packages/editor-core/src/txn-loop.ts:316-350`.

**The boundary that must not move:** containment covers the **presentation** hooks only —
`afterApply` and `restoreCaret`. The `doc = apply(doc, t)` loop above them is **not** contained. A
failure to mutate the document is a correctness failure and must stay loud; a failure to paint the
result is survivable, provided it is said. Containment *without* the report would be the same bug
wearing a `try` — a new member of this family, created by the slice that exists to end it.

- [ ] **Step 1: Write the failing test**

Create `packages/editor-core/src/txn-loop.containment.test.ts`:

```ts
import { expect, test } from "vitest";
import { doc, marker, text, pid, tx, spliceAt, materialize, type Skip } from "@zettel/model";
import { createTxnLoop } from "./txn-loop.js";

const base = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));

// GUARD THE FAILURE CLASS, NOT THE CORPSE. Row 29's original trigger — a doc-end caret resolving
// into a region showBlock hides — is FIXED (ed121e2, nearestRenderedOffset). Reproducing it would
// prove nothing about the class. An injected throw is the honest instrument: ANY presentation
// hook that throws must not take the repaint with it.
const throwing = () => { throw new Error("caret restore blew up"); };

test("a throwing restoreCaret does not abort applyExternal, and IS reported", () => {
  const skips: Skip[] = [];
  const loop = createTxnLoop(base, { agent: "obs", onSkip: (s) => skips.push(s) });
  let painted = 0;

  const ok = loop.applyExternal(
    tx({ origin: "user", agent: "peer" }, spliceAt(base, "doc-start", "X", { agent: "peer", counter: 0 })),
    {
      snapshotCaret: () => ({ lo: { ref: "doc-start" }, hi: { ref: "doc-start" } }) as never,
      afterApply: () => { painted += 1; },
      restoreCaret: throwing,
    },
  );

  expect(ok).toBe(true);                              // the caller's post-call notify() is reachable
  expect(painted).toBe(1);                            // the repaint ran
  expect(materialize(loop.getDoc())).toContain("X");  // the peer's write landed
  expect(skips.map((s) => s.code)).toEqual(["hook-threw"]);
  expect(skips[0]!.detail).toContain("restoreCaret");
});

test("a throwing afterApply is contained too, and the doc still integrates", () => {
  const skips: Skip[] = [];
  const loop = createTxnLoop(base, { agent: "obs", onSkip: (s) => skips.push(s) });
  const ok = loop.applyExternal(
    tx({ origin: "user", agent: "peer" }, spliceAt(base, "doc-start", "Y", { agent: "peer", counter: 0 })),
    { afterApply: throwing },
  );
  expect(ok).toBe(true);
  expect(materialize(loop.getDoc())).toContain("Y");
  expect(skips.map((s) => s.code)).toEqual(["hook-threw"]);
});

// THE BOUNDARY. Containment must not creep down into the doc mutation: a transaction that cannot
// apply is a correctness failure, and swallowing it would turn this fix into the bug it fixes.
test("a throw from the APPLY itself is NOT contained", () => {
  const loop = createTxnLoop(base, { agent: "obs", onSkip: () => {} });
  const forged = { ops: [{ op: "splice", deleteIds: [pid("a", 1)] }], meta: { origin: "user", agent: "peer" } } as never;
  expect(() => loop.applyExternal(forged, {})).toThrow(/livenessId/);
});
```

**Note for the implementer:** `snapshotCaret`'s real return type is `CaretAnchorSpan | null`;
build a genuine one with `anchorAt` if the `as never` cast fights the compiler — the point is only
that a snapshot exists so `restoreCaret` is reached. The forged transaction in the third test
relies on `spliceRuns`' existing `livenessId is required` throw (`packages/model/src/ops.ts:102`);
confirm the message before asserting on it.

- [ ] **Step 2: Run — the first two must FAIL**

Run: `pnpm vitest run packages/editor-core/src/txn-loop.containment.test.ts`
Expected: FAIL — the throw propagates out of `applyExternal`, so the test never reaches its
assertions. The third test should already pass; if it does not, stop and report, because the
`apply` boundary is not where this plan assumes it is.

- [ ] **Step 3: Implement**

In `createTxnLoop`'s options:

```ts
export const createTxnLoop = (
  initialDoc: Doc,
  opts?: { agent?: string; alloc?: Allocator; onSkip?: SkipSink },
): TxnLoop => {
```

and replace the two bare hook calls at the end of `applyExternal`:

```ts
    // CONTAINMENT (ADR 021, row 29). These two hooks are PRESENTATION: they repaint and they move
    // a caret. A throw in either used to propagate out of applyExternal and skip the caller's
    // notify(), so a cosmetic failure silently killed a correctness one — the surface simply
    // stopped repainting when a peer's write landed, with nothing a user could see.
    //
    // The `doc = apply(...)` loop ABOVE is deliberately NOT contained: failing to mutate the
    // document is a correctness failure and stays loud. Failing to paint it is survivable —
    // provided it is said, which is what the sink is for. Containment without the report would be
    // this same bug wearing a `try`.
    const runHook = (what: "afterApply" | "restoreCaret", fn: () => void): void => {
      try { fn(); }
      catch (e) {
        opts?.onSkip?.({ code: "hook-threw", detail: `${what}: ${e instanceof Error ? e.message : String(e)}` });
      }
    };
    runHook("afterApply", () => hooks.afterApply?.());
    if (snap && hooks.restoreCaret) runHook("restoreCaret", () => hooks.restoreCaret!(snap, doc));
    return true;
```

Add `type SkipSink` to the `@zettel/model` import in `txn-loop.ts`.

- [ ] **Step 4: Run — all three must PASS**

Run: `pnpm vitest run packages/editor-core/src/txn-loop.containment.test.ts`
Expected: 3 passed.

- [ ] **Step 5: Mutation-prove, both directions**

1. Delete the `try`/`catch` inside `runHook` (call `fn()` bare) → the first two tests fail.
2. Keep the `try` but delete the `opts?.onSkip?.(…)` line → the first two tests **still fail**, on
   the skip assertion. This is the important half: it proves the gate rejects silent containment,
   not merely un-contained throws.
3. Wrap the `doc = apply(doc, t)` loop in the same `runHook` → the third test fails.

Revert all three.

- [ ] **Step 6: Full suite, commit**

Run: `pnpm test && pnpm typecheck`

```bash
git add packages/editor-core/src/txn-loop.ts packages/editor-core/src/txn-loop.containment.test.ts
git commit -m "fix(editor-core): a presentation hook can no longer kill the repaint (row 29)

ed121e2 fixed the instance; this fixes the class. afterApply and restoreCaret are
contained AND reported — containment without the report would be the same bug
wearing a try. The doc mutation above them stays uncontained on purpose: failing
to mutate is a correctness failure and stays loud.

Proved by an injected throw rather than by reproducing the original doc-end
caret, which is fixed — the failure class is what is being guarded."
```

---

### Task 6: Newsprint installs a collecting sink

A counted skip that only ever reaches a developer console has made row 27's scenario diagnosable,
not answered. The collection point is what makes the eventual UI line a one-line change.

**Files:**
- Modify: `tools/newsprint/web/boot.ts` (add the collector, next to `registerCommentIsland()`)
- Modify: `tools/newsprint/web/main.ts:290` (pass it to the `Client`)
- Create: `tools/newsprint/web/skip-collector.test.ts`

**Interfaces:**
- Consumes: `Skip`, `SkipSink` (Task 1); `new Client(agent, baseJson, txns?, onSkip?)` (Task 3).
- Produces: `skipCollector(): { sink: SkipSink; count(): number; codes(): ReadonlyMap<SkipCode, number> }`
  exported from `tools/newsprint/web/boot.ts`.

**Why `boot.ts` and not `main.ts`:** `main.ts` cannot be imported by a test — it runs `fetch`,
`EventSource` and `location.search` at module top level, none of which exist under vitest+jsdom.
That is the stated reason `boot.ts` exists at all. The collector goes where it can be gated; the
one-line wiring goes in `main.ts`.

**V1 scope, explicitly:** the collector aggregates and its default surface is still a
`console.warn`. What this task buys is that the aggregate **exists and is askable**, so rendering
"2 ops skipped: unregistered island type" in the pane later is a surface change, not a re-plumb.
Do **not** build the UI surface in this task.

- [ ] **Step 1: Write the failing test**

Create `tools/newsprint/web/skip-collector.test.ts`:

```ts
import { test, expect } from "vitest";
import { skipCollector } from "./boot.ts";

test("the collector counts skips and keeps them broken down by code", () => {
  const c = skipCollector();
  expect(c.count()).toBe(0);

  c.sink({ code: "unregistered-island-type", detail: "comment/v1" });
  c.sink({ code: "unregistered-island-type", detail: "comment/v1" });
  c.sink({ code: "island-absent", detail: "julian@2" });

  expect(c.count()).toBe(3);
  expect(c.codes().get("unregistered-island-type")).toBe(2);
  expect(c.codes().get("island-absent")).toBe(1);
});

// The pin that makes the later UI line cheap: a surface can ask for the exact sentence without
// knowing how skips are stored.
test("the collector can render the line a surface will eventually show", () => {
  const c = skipCollector();
  c.sink({ code: "unregistered-island-type", detail: "comment/v1" });
  c.sink({ code: "unregistered-island-type", detail: "comment/v1" });
  expect(c.summary()).toBe("2 ops skipped: unregistered island type");
});
```

- [ ] **Step 2: Run — it must FAIL**

Run: `pnpm vitest run tools/newsprint/web/skip-collector.test.ts`
Expected: FAIL — `skipCollector` is not exported from `./boot.ts`.

- [ ] **Step 3: Implement in `boot.ts`**

Directly below the existing `registerCommentIsland()` call:

```ts
import type { Skip, SkipCode, SkipSink } from "@zettel/model";

// THE COLLECTION POINT (ADR 021 §5). Row 27's scenario was a human reading a resolved thread as
// unresolved; a skip that only reaches a devtools console makes that diagnosable, not answered.
// This aggregates so the pane can eventually say "2 ops skipped: unregistered island type" as a
// ONE-LINE surface change rather than a re-plumbing.
//
// It lives here rather than in main.ts for the same reason `registerCommentIsland()` does: main.ts
// runs fetch/EventSource/location.search at module top level and cannot be imported by a test, so
// anything that only exists there is ungated by construction.
//
// V1 still only warns. What is load-bearing is that the aggregate EXISTS and is askable.
export interface SkipCollector {
  readonly sink: SkipSink;
  count(): number;
  codes(): ReadonlyMap<SkipCode, number>;
  summary(): string;
}

export const skipCollector = (): SkipCollector => {
  const all: Skip[] = [];
  const codes = new Map<SkipCode, number>();
  return {
    sink: (s) => {
      all.push(s);
      codes.set(s.code, (codes.get(s.code) ?? 0) + 1);
      console.warn(`newsprint: op skipped — ${s.code}: ${s.detail}`);
    },
    count: () => all.length,
    codes: () => codes,
    summary: () => {
      const parts = [...codes].map(([code, n]) => `${n} ops skipped: ${code.split("-").join(" ")}`);
      return parts.join("; ");
    },
  };
};
```

- [ ] **Step 4: Run — it must PASS**

Run: `pnpm vitest run tools/newsprint/web/skip-collector.test.ts`
Expected: 2 passed. If `summary()`'s exact string differs from the test, fix the **implementation**
to match the test's sentence, not the other way round — that sentence is the spec's wording.

- [ ] **Step 5: Wire it in `main.ts`**

At the top, alongside the existing `boot.ts` import, add `skipCollector`; then above `load()`:

```ts
// One collector for the page's lifetime — the Store replays into it on first doc access and on
// every peer txn thereafter.
const skips = skipCollector();
```

and change the `Client` construction at line 290:

```ts
  client = new Client(AGENT, JSON.stringify(body.base), files, skips.sink);
```

- [ ] **Step 6: Verify the wiring by hand, and say what was verified**

Run: `pnpm --filter @zettel-tools/newsprint build` (or the package's declared build script), then
`pnpm typecheck`.
Expected: builds clean. The end-to-end path (a real record with an unregistered type producing a
console line in a browser) is **not** gated by this task — the unit gate covers the collector and
Task 3's differential covers the engine. Record that honestly in the commit rather than implying
browser verification that did not happen.

- [ ] **Step 7: Commit**

```bash
git add tools/newsprint/web/boot.ts tools/newsprint/web/main.ts tools/newsprint/web/skip-collector.test.ts
git commit -m "feat(newsprint): the surface collects its skips instead of dropping them

Row 27's scenario was a human reading a resolved thread as unresolved — a skip
that only reaches a console makes that diagnosable, not answered. The aggregate
now exists and is askable, so the pane line is a one-line change later.

V1 still only console.warns; no UI surface in this commit. Verified by unit gate
and typecheck — not by driving a browser."
```

---

### Task 7: ADR 021, the war stories, and closing the board

**Files:**
- Create: `docs/decisions/021-silence-at-a-boundary.md`
- Modify: `docs/war-stories.md` (append to § "Silence at a boundary (2026-07-31, M2 — rows 27, 28, 29)", which begins at line 577)
- Modify: `docs/task-board.md` (rows 27, 28, 29)

**Read first:** `docs/decisions/019-retirement-by-name.md` for the house ADR shape, and
`docs/war-stories.md:577-630` for the entry being completed.

- [ ] **Step 1: Write ADR 021**

Create `docs/decisions/021-silence-at-a-boundary.md`. It **must** open with the definition
verbatim — this is the sentence the family produced and the ADR's entire load-bearing claim:

> A path is silent when its outcome is indistinguishable from success.

The ADR then covers, in this order:

1. **The mechanical test** — *can the caller distinguish this return from success?* — stated as
   the thing a reviewer applies, so the sweep is a detector rather than a judgment call.
2. **Why ADR 016's graceful barrier is not a member.** `{ barrier: true }` is speech; `return doc`
   is silence. The tension the board recorded dissolves rather than being adjudicated. Say this
   explicitly, because a future reader will otherwise re-open it.
3. **The rule** — writes refuse loudly, readers skip visibly, nothing ever goes silently.
4. **The asymmetry** — a caret may be clamped; content may not, because a content guess becomes a
   permanent attributed fact in an append-only record where a misplaced sentence cannot be edited
   away, only annotated. The covenant *what I said is what the record holds* includes **where**.
5. **The vocabulary** — `Skip`/`SkipCode`/`SkipSink`, the closed union, both replay engines.
6. **Consequences** — every new island type, every new view filter, and every new presentation
   hook inherits this; the boarded non-members from the spec's §8 are listed so the sweep's
   remainder is a record rather than a gap.

- [ ] **Step 2: Append the detector to the war-stories entry**

At the end of § "Silence at a boundary", add a closing paragraph recording that the family now has
a **detector**, not just a name:

> **The question future reviewers inherit:** *can the caller distinguish this return from
> success?* If not, the path is silent, whatever its comment says. The three members here were
> found from three directions by three tasks, none of them looking — which is what a family
> without a detector costs. ADR 021 carries the rule; this is the question that finds the next one.

- [ ] **Step 3: Close the board rows**

In `docs/task-board.md`, for rows 27, 28 and 29: fill the **Claimed** column with the session's
agent id and the **Landed** column with the merge commit. Amend row 29's text — it currently reads
"THIS ROW's instance is fixed … its containment half is not" — to record that the containment half
landed, with Task 5's commit. Do **not** rewrite the rows' histories; append, as everywhere else in
this repo.

Also correct the footer, which will again be stale: it currently reads "Active row: 26 only".

- [ ] **Step 4: Commit**

```bash
git add docs/decisions/021-silence-at-a-boundary.md docs/war-stories.md docs/task-board.md
git commit -m "docs: ADR 021 — silence at a boundary, and the detector it leaves behind

A path is silent when its outcome is indistinguishable from success. The
definition's real work is the test it carries — can the caller distinguish this
return from success? — which turns the sweep from judgment into mechanism and
dissolves the ADR 016 tension instead of adjudicating it.

Board rows 27, 28, 29 closed."
```

---

## Self-Review

**Spec coverage.** §1 definition → Task 7 Step 1. §2 rule → Tasks 4, 5. §3 vocabulary → Task 1;
both replay engines → Tasks 2, 3 (with §7's differential in Task 3 Step 5). §4 three `ops.ts`
sites → Task 1; row 28 → Task 4; row 29 → Task 5. §5 newsprint collector → Task 6. §6 reduce trap
→ Task 1 Steps 1, 8, 10. §7 gates → gate 1 in Task 1 Step 4, gate 2 in Task 1 Step 4, gate 3 in
Task 1 Steps 1–3, gate 4 in Task 3 Step 5, gate 5 in Task 4 Step 1, gate 6 in Task 5 Step 1. §8
out-of-scope → Task 7 Step 1 item 6. §9 war stories → Task 7 Step 2. §10 deliverables → all seven
tasks.

**One correction to the spec, made deliberately rather than silently.** Spec §4 files both
`mount.ts:1062` and `:1091` under "refuse". Task 4 splits them: `insertText` refuses (content),
`dispatch` clamps (a selection snapshot it rewrites anyway). This follows from the spec's own
caret/content principle — applying "refuse" to `dispatch` would break it for a cosmetic reason.
The spec should be amended to match before implementation begins.

**Type consistency.** `SkipCode`, `Skip`, `SkipSink` are defined once (Task 1) and used with those
exact names in Tasks 2, 3, 5, 6. `LoadSkip` is defined in Task 2 and consumed in Task 3.
`onSkip` is the per-skip parameter name everywhere (`applyOp`, `apply`, `StoreOptions`,
`createTxnLoop`, `Client`); `onSkips` (plural) is the batch callback and appears only on `loadDoc`,
where the aggregation happens.

**Three places the implementer is told to verify a name against the real source before running**
(`ExternalEntry`'s shape in Task 3, `MountHandle`'s type method in Task 4, `CaretAnchorSpan` and
the `livenessId` throw message in Task 5). These are deliberate: each is a name I did not read in
full, and inventing one would be worse than saying so.
