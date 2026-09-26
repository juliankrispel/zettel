# Maintained Reading Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The host holds one reading per record and stops re-deriving it on every request.

**Architecture:** A `RecordReadings` object, created once in `serve-verb.ts` and threaded like
`metadataOf` is today, holds `{landed, txns, baseJson, cls, doc}` per record keyed on
`landedStateOf`. Stage one rebuilds on any change. Stage two applies an append-only tail onto the
held document when nothing sorts canonically early and no grant or revoke arrived.

**Tech Stack:** TypeScript, `node --test` + tsx for `tools/zettel-cli`, vitest for `packages/*`.

**Spec:** `docs/superpowers/specs/2026-09-26-maintained-reading-design.md`

## Global Constraints

- **Equivalence is `sameDocument(a, b) === null`, never `serialize(a) === serialize(b)`.** A full
  replay's encoding is order-dependent even when its document is not.
- **Every claim in this plan about how a named mechanism behaves carries the file and line it was
  read from, or is marked *unverified* in the text.** An unverified claim is a step's first job,
  not its premise. Four of ten claims in the snapshot plan were wrong or stale, each of which
  would have produced a test that passed for the wrong reason.
- **Every gate is proved red-first**, and every gate carries a non-vacuity assertion. A test that
  passes with the mechanism disabled is worse than no test.
- **Count work, not syntax.** Use `classifyCountForTests()`. A source-counting gate on
  `open-record.ts` reported one fold while the code performed two, because the second was reached
  through a helper in another file.
- `node scripts/typecheck-all.mjs` must print `typecheck-all: clean` before any merge.
- Derive the version bump: read the live `tools/zettel-cli/package.json`, assert it matches the
  newest `CHANGELOG.md` heading, increment from there.
- Never run any `pnpm` verb from a worktree.
- Every code snippet in this plan is executable against the interfaces named in the table below.

## Names that already exist — use them, do not re-create them

Verified by reading, 2026-09-26:

| name | where | shape |
|---|---|---|
| `landedStateOf` | `tools/zettel-cli/src/landed-state.ts:9` | `(dir: string) => number`; recursive dirent count; `-1` when `txns/` is absent |
| `openRecord` | `tools/zettel-cli/src/open-record.ts` | `(recordDir: string, opts?: OpenOpts) => Opened`; `Opened extends ReadRecord` so it already carries `{doc, txns, baseJson, cls, sealedAbsent}` plus `usedSnapshot`, `reason` |
| `OpenOpts` | same | `ReadOpts & { stateRoot?: string; rebuildAfter?: number }` |
| `applyFrom` | `tools/zettel-cli/src/read-record.ts:121` | `(baseJson, apply, cls, chain, subject, opts?, basePlaintext?) => { doc, sealedAbsent }` |
| `classifyCountForTests` | `packages/collaboration/src/identity.ts` | `() => number`; counts folds, added 0.176.1 |
| `highKeyOf` | `tools/zettel-cli/src/snapshot.ts:65` | `(txns) => OrderKey \| null` |
| `compareOrder` | `@zettel/editor-core` | the one canonical replay comparator |
| `orderKeyOf`, `parseAnyTxn`, `txnIdentity`, `identitySetOf` | `@zettel/collaboration` | |
| `metadataOf` | `tools/zettel-cli/src/serve-verb.ts:911` | the prior art: caches `{landed, txns, signed, birthSalt, recordId, regime}` on landed count and **discards `cls`** |
| `reading`, `causalPrefix` | `tools/zettel-cli/test/helpers/record-reading.ts` | fixture reading helpers |
| `signedSealedRecord`, `signedClearRecord`, `unsignedRecord` | `tools/zettel-cli/test/signed-fixtures.ts` | `() => Fixture` |

**Does not exist yet and must be built:** a doc-level apply (`replay` at
`packages/collaboration/src/doc-dir.ts:206` takes a `Doc` but is **not exported**), and a way for
a test to append a transaction to an existing fixture.

## File Structure

| file | responsibility |
|---|---|
| `packages/collaboration/src/doc-dir.ts` (modify) | export `loadOnto`; `loadDoc` becomes deserialize + `loadOnto` |
| `tools/zettel-cli/src/read-record.ts` (modify) | add `applyOnto`, the `Doc`-taking sibling of `applyFrom` |
| `tools/zettel-cli/src/record-readings.ts` (create) | the reading: hold, rebuild, and (stage two) grow |
| `tools/zettel-cli/src/serve-verb.ts` (modify) | create the readings once; `metadataOf` becomes a facade over it |
| `tools/zettel-cli/src/mcp-tools.ts` (modify) | accept an optional `readings` and read through it |
| `tools/zettel-cli/test/signed-fixtures.ts` (modify) | export `appendToFixture` |
| `tools/zettel-cli/test/record-readings.test.ts` (create) | the reading's own gates |
| `receipts/2026-09-26-maintained-reading.md` (create) | census before, measurement after |

---

### Task 0: The fold census — measure before caching anything

Some of the prize is deleting duplicate work rather than caching it. Three folds were found in one
dispatch block by reading (`serve-verb.ts:640, 644, 645` — an explicit `classifyRecord(txns)`, then
`openRecord`, then `viewsOf`, each folding independently). Nobody has counted the rest.

**No production code changes in this task.** Its deliverable is a number.

**Files:**
- Create: `receipts/2026-09-26-maintained-reading.md`

**Interfaces:**
- Consumes: `classifyCountForTests()` from `@zettel/collaboration`.
- Produces: a census table in the receipt that later tasks measure against.

- [ ] **Step 1: Write a throwaway probe in the scratchpad, not the repo**

A probe placed under `tools/zettel-cli/` trips the `mkdtempSync` ratchet and fails the suite. Put
it in the session scratchpad and run it with `node --import tsx`.

```ts
import { registerCommentIsland } from "@zettel/island-comment";
import { registerFigureIsland } from "@zettel/island-figure";
import { classifyCountForTests } from "@zettel/collaboration";
import { openRecord } from "<repo>/tools/zettel-cli/src/open-record.ts";
import { defaultKeysRoot } from "<repo>/tools/zettel-cli/src/keystore.ts";
registerCommentIsland(); registerFigureIsland();

const dir = process.argv[2]!;
const opts = { keysRoot: defaultKeysRoot(), warn: () => {} };
const before = classifyCountForTests();
openRecord(dir, opts);
console.log("openRecord folds:", classifyCountForTests() - before);
```

- [ ] **Step 2: Count the folds on each real path**

Run the probe against `~/.local/share/zettel/held/Guru Board.zettel` for each of:
`openRecord`, `viewsOf`, `metadataOf`'s body (`readDir` + `classifyRecord`), and the
`serve-verb.ts:638-650` dispatch block reproduced inline.

Record each as a row: path, folds, ms. Expect `openRecord` to be 1 (gated since 0.176.1) and the
dispatch block to be 3.

- [ ] **Step 3: Write the census into the receipt**

Table with columns: path, folds today, folds that are necessary, ms per fold. A path folding more
than once is a defect to name, not a caching opportunity.

- [ ] **Step 4: Commit**

```bash
git add receipts/2026-09-26-maintained-reading.md
git commit -m "receipt: the fold census, before any reading is held"
```

---

### Task 1: A fixture can grow

Every stage-two test needs "land one more transaction on this record". `signed-fixtures.ts`
exports only `Fixture`, `signedSealedRecord`, `signedClearRecord`, `unsignedRecord` — there is no
way to append after birth (verified 2026-09-26).

**Files:**
- Modify: `tools/zettel-cli/test/signed-fixtures.ts`
- Test: `tools/zettel-cli/test/signed-fixtures.test.ts`

**Interfaces:**
- Produces: `appendToFixture(fx: Fixture, text: string, seat?: string): TxnFile` — mints, signs
  through the door and writes one transaction; returns the file that landed.

- [ ] **Step 1: Write the failing test**

```ts
test("a fixture can grow, and the new transaction sorts last", () => {
  const fx = signedSealedRecord();
  const before = readDir(fx.dir).txns;
  const landed = appendToFixture(fx, "One more paragraph.");
  const after = readDir(fx.dir).txns;

  assert.equal(after.length, before.length + 1);
  assert.ok(after.some((t) => t.name === landed.name));
  // The point of the helper: it appends. A transaction that sorted early would silently make
  // every stage-two test exercise the rebuild path instead of the incremental one.
  const hi = highKeyOf(before)!;
  assert.equal(compareOrder(orderKeyOf(parseAnyTxn(landed.json)), hi) > 0, true,
    "appendToFixture produced a transaction that does not sort after the record");
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `node scripts/with-fresh-tmpdir.mjs node --import tsx --test tools/zettel-cli/test/signed-fixtures.test.ts`
Expected: FAIL, `appendToFixture is not exported` (or not defined).

- [ ] **Step 3: Implement**

`land` and `clientFor` already exist as module-private helpers in `signed-fixtures.ts`; reuse them
rather than writing a second signing path.

```ts
/** One more transaction on an existing fixture, through the same signing door birth used.
 *  Returns the file that landed so a test can name it. */
export const appendToFixture = (fx: Fixture, text: string, seat: string = FOUNDER): TxnFile => {
  const file = clientFor(fx.dir, fx.keysRoot, seat).append(text, "fixture");
  land(fx.dir, fx.keysRoot, file);
  return file;
};
```

- [ ] **Step 4: Run it and watch it pass**

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/test/signed-fixtures.ts tools/zettel-cli/test/signed-fixtures.test.ts
git commit -m "test: a fixture can grow after birth"
```

---

### Task 2: A doc-level apply

Stage two must apply a tail onto the document already in memory. Every public entry takes a
`baseJson`: `applyFrom` deserializes it, and deserializing Guru Board's state costs **186ms**
(measured 2026-09-25), which is most of what stage two exists to save. `replay(base: Doc, …)` at
`packages/collaboration/src/doc-dir.ts:206` is exactly right and is **not exported**.

Same decomposition used twice already in this work: `buildSnapshot` became `snapshotFrom` plus a
replay; `loadDoc` becomes `loadOnto` plus a deserialize.

**Files:**
- Modify: `packages/collaboration/src/doc-dir.ts`
- Modify: `tools/zettel-cli/src/read-record.ts`
- Test: `packages/collaboration/src/doc-dir.test.ts`, `tools/zettel-cli/test/read-record.test.ts`

**Interfaces:**
- Produces: `loadOnto(base: Doc, txns, onQuarantine?, onSkips?, seal?, precomputed?) => Doc` —
  `loadDoc`'s body with the base already deserialized.
- Produces: `applyOnto(doc: Doc, apply, cls, chain, subject, opts?) => { doc, sealedAbsent }` —
  `applyFrom`'s signature with a `Doc` in place of `baseJson`.

- [ ] **Step 1: Write the failing test — the two doors agree**

```ts
test("a prefix through applyFrom plus a tail through applyOnto equals a full replay", () => {
  const fx = signedSealedRecord();
  const { baseJson, txns, cls, opts } = reading(fx);
  const full = replayRecord(baseJson, txns, fx.dir, opts).doc;

  // Split the log, then enter the second half one step later — with a DOCUMENT, not a baseJson.
  const prefix = causalPrefix(txns, 3);
  const partial = applyFrom(baseJson, prefix, cls, txns, fx.dir, opts).doc;
  const rest = txns.filter((t) => !prefix.includes(t));
  assert.ok(rest.length > 0, "the split left nothing for applyOnto to do");

  const viaOnto = applyOnto(partial, rest, cls, txns, fx.dir, opts).doc;
  assert.equal(sameDocument(viaOnto, full), null);
});
```

**Do not simplify this to `applyOnto(deserialize(baseJson), txns, …)`.** A sealed record's
on-disk `base.json` is CIPHERTEXT, so `deserialize` throws
`unsupported doc format version undefined` and the test never reaches its assertion. `applyFrom`
is what unseals a base (`loadDoc`'s sealed branch); `applyOnto` is handed a document and never
decides how one was obtained. **And do not "fix" it by switching to a clear fixture** — sealed is
the shape every real record has, and testing only the clear path is exactly how an inert feature
shipped on 2026-09-25.

- [ ] **Step 2: Run it and watch it fail**

Expected: FAIL, `applyOnto is not exported`.

- [ ] **Step 3: Implement — split, do not duplicate**

In `doc-dir.ts`, take everything in `loadDoc` after the base is established and move it into
`loadOnto`; `loadDoc` keeps the classification, the sealed-base handling and the `basePlaintext`
branch, then calls `loadOnto`. **The sealed-base logic stays in `loadDoc`** — `loadOnto` is handed
a document and never decides how one was obtained.

In `read-record.ts`:

```ts
/**
 * `applyFrom`, entered one step later: the caller already holds the document.
 *
 * The reason this exists is cost, and it is measured: `applyFrom` deserializes its `baseJson`, and
 * on a 2955-transaction record that is 186ms — most of what applying a one-transaction tail is
 * trying to save.
 */
export const applyOnto = (
  doc: Doc, apply: readonly TxnFile[], cls: RecordClass, chain: readonly TxnFile[],
  subject: string, opts: ReadOpts = {},
): { readonly doc: Doc; readonly sealedAbsent: readonly SealedAbsence[] } => { /* mirrors applyFrom, calling loadOnto */ };
```

- [ ] **Step 4: Run the test and the two suites**

Run: the test above, then
`node scripts/with-fresh-tmpdir.mjs node node_modules/vitest/vitest.mjs run packages/collaboration`
and the CLI's `read-record.test.ts`. Expected: all pass, no change in counts.

- [ ] **Step 5: Prove the split changed nothing — red-first on the equivalence**

Mutate `loadOnto` to skip its quarantine reporting; the test above must fail. Restore.

- [ ] **Step 6: Commit**

```bash
git add packages/collaboration/src/doc-dir.ts tools/zettel-cli/src/read-record.ts packages/collaboration/src/doc-dir.test.ts tools/zettel-cli/test/read-record.test.ts
git commit -m "refactor: a doc-level apply, so a tail need not deserialize the base"
```

---

### Task 3: `RecordReadings` — hold and rebuild (stage one)

**Files:**
- Create: `tools/zettel-cli/src/record-readings.ts`
- Test: `tools/zettel-cli/test/record-readings.test.ts`

**Interfaces:**
- Consumes: `landedStateOf`, `openRecord`, `classifyCountForTests`.
- Produces:

```ts
export interface Reading {
  readonly landed: number;
  readonly txns: readonly TxnFile[];
  readonly baseJson: string;
  readonly cls: RecordClass;
  readonly doc: Doc;
}
export interface ReadingStats {
  readonly held: number; readonly txns: number;
  readonly rebuilds: number; readonly tails: number; readonly hits: number;
}
export interface RecordReadings {
  readonly of: (dir: string) => Reading;
  readonly forget: (dir: string) => void;
  readonly stats: () => ReadingStats;
}
export const createRecordReadings = (opts: {
  readonly keysRoot?: string; readonly stateRoot?: string;
  readonly budget?: number; readonly warn?: (m: string) => void;
}) => RecordReadings;
```

- **Budget:** default `200_000` transactions (~24MB at the measured 121 bytes/txn; ~25x this
  machine's whole 38-record corpus). Evict least-recently-read until under budget.

- [ ] **Step 1: Write the failing tests**

```ts
test("a second read of an unchanged record folds the chain zero times", (t) => {
  const fx = signedSealedRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "rr-hit") });

  const first = readings.of(fx.dir);
  const before = classifyCountForTests();
  const second = readings.of(fx.dir);

  assert.equal(classifyCountForTests() - before, 0, "a held reading folded the chain again");
  assert.equal(second, first, "the same reading object must come back");
  assert.equal(readings.stats().hits, 1);
});

test("the held reading is the document the log produces", (t) => {
  const fx = signedSealedRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "rr-same") });
  const { baseJson, txns, opts } = reading(fx);
  assert.equal(sameDocument(readings.of(fx.dir).doc, replayRecord(baseJson, txns, fx.dir, opts).doc), null);
});

test("a changed record is rebuilt, not served stale", (t) => {
  const fx = signedClearRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "rr-change") });
  const before = readings.of(fx.dir);
  appendToFixture(fx, "A paragraph that must appear.");

  const after = readings.of(fx.dir);
  assert.notEqual(after, before, "the stale reading was served after a write");
  assert.equal(after.landed, before.landed + 1);
  const fresh = reading(fx);
  assert.equal(sameDocument(after.doc, replayRecord(fresh.baseJson, fresh.txns, fx.dir, fresh.opts).doc), null);
});

test("the budget evicts, and eviction never changes an answer", (t) => {
  // BOTH FIXTURES ARE CLEAR ON PURPOSE. One `RecordReadings` holds one `keysRoot`, and each
  // fixture is born with its own — but a clear record never consults the keystore (`applyFrom`
  // builds an unsealer only when `cls.regime === "sealed"`, read-record.ts:133-140), so one
  // keysRoot serves both. Do not "fix" this into a sealed pair; it cannot work.
  const a = signedClearRecord(); const b = signedClearRecord();
  const readings = createRecordReadings({
    keysRoot: a.keysRoot, stateRoot: tmpDirFor(t, "rr-evict"), budget: 1,
  });
  const first = readings.of(a.dir);
  readings.of(b.dir);                       // evicts a
  const again = readings.of(a.dir);
  assert.notEqual(again, first, "nothing was evicted, so this proves nothing");
  assert.equal(sameDocument(again.doc, first.doc), null, "eviction changed the document");
});
```

- [ ] **Step 2: Run and watch every one fail**

Expected: FAIL, `createRecordReadings is not exported`.

- [ ] **Step 3: Implement stage one**

```ts
/**
 * ONE READING PER RECORD, HELD.
 *
 * `metadataOf` (serve-verb.ts:911) already does this for four scalars and discards the fold it
 * computed to get them. This holds the fold and the document too.
 *
 * Invalidation is `landedStateOf`'s count, and the claim that makes it complete is that file's
 * own: "File contents are immutable; a count change is therefore the complete invalidation
 * signal." Its limit — a 1:1 content swap at equal count — is accepted in the spec, bounded by
 * the fact that this delays RE-verification and never weakens it: the next append moves the
 * count and the chain is folded in full.
 */
export const createRecordReadings = (opts: { … }): RecordReadings => {
  const held = new Map<string, Reading>();          // insertion order === least-recently-read
  let rebuilds = 0, tails = 0, hits = 0;
  const budget = opts.budget ?? 200_000;

  const evict = (): void => {
    let total = 0;
    for (const r of held.values()) total += r.txns.length;
    for (const [dir, r] of held) {
      if (total <= budget) break;
      total -= r.txns.length;
      held.delete(dir);
    }
  };
  const rebuild = (dir: string, landed: number): Reading => {
    rebuilds++;
    const open = openRecord(dir, { keysRoot: opts.keysRoot, stateRoot: opts.stateRoot, warn: opts.warn });
    const r: Reading = { landed, txns: open.txns, baseJson: open.baseJson, cls: open.cls, doc: open.doc };
    held.delete(dir); held.set(dir, r); evict();
    return r;
  };
  const of = (dir: string): Reading => {
    const landed = landedStateOf(dir);
    const hit = held.get(dir);
    if (hit !== undefined && hit.landed === landed) {
      hits++; held.delete(dir); held.set(dir, hit);   // touch for recency
      return hit;
    }
    return rebuild(dir, landed);
  };
  return { of, forget: (dir) => { held.delete(dir); }, stats: () => ({ … }) };
};
```

- [ ] **Step 4: Run and watch them pass**

- [ ] **Step 5: Red-first, one mutation at a time**

Each must fail its own test and no other; restore between:
1. Ignore `landed` in the hit check (`if (hit !== undefined)`) → "a changed record is rebuilt" fails.
2. Never store (`held.set` removed) → the zero-fold test fails.
3. `budget: Infinity` internally → the eviction test's non-vacuity assertion fails.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/record-readings.ts tools/zettel-cli/test/record-readings.test.ts
git commit -m "feat(cli): hold one reading per record, rebuilt when the record changes"
```

---

### Task 4: Wire the host to it

**Files:**
- Modify: `tools/zettel-cli/src/serve-verb.ts` (create the readings; `metadataOf` becomes a facade)
- Modify: `tools/zettel-cli/src/mcp-tools.ts` (optional `readings` parameter)
- Test: `tools/zettel-cli/test/serve-dispatch.test.ts`, `tools/zettel-cli/test/mcp-tools.test.ts`

**Interfaces:**
- Consumes: `createRecordReadings`, `RecordReadings` from Task 3.
- Produces: `zettelTools(custody, identity?, sync?, waits?, readings?)` — a **fifth optional
  parameter**, matching this function's existing idiom where each capability is optional and
  fixtures that omit it get the uncached behaviour (`mcp-tools.ts:488-505`).

- [ ] **Step 1: Write the failing test**

```ts
test("two MCP reads of an unchanged record fold the chain once in total", async (t) => {
  const fx = signedSealedRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "wire") });
  const tools = zettelTools(null, { keysRoot: fx.keysRoot }, undefined, undefined, readings);
  const read = tools.find((x) => x.name === "zettel_read")!;

  const before = classifyCountForTests();
  await read.call({ record: fx.dir }, ctx);
  await read.call({ record: fx.dir }, ctx);
  assert.equal(classifyCountForTests() - before, 1, "two reads folded more than once");
});
```

`McpTool` is `{ name, description, inputSchema, call(args, ctx): Promise<string> }` (`mcp.ts:17-22`)
— the method is `call`, not `run`. `ctx` is the `McpCtx` the existing tests in `mcp-tools.test.ts`
already build; reuse theirs rather than inventing one.

- [ ] **Step 2: Run and watch it fail** — expect more than 1 fold.

- [ ] **Step 3: Wire `serve-verb.ts`**

Create once, beside the other per-host state (near `serve-verb.ts:911`):

```ts
const readings = createRecordReadings({ keysRoot, stateRoot: agentStateDir, warn: log });
```

Then `metadataOf` becomes a facade over it, keeping its four scalars so no caller changes:

```ts
const metadataOf = (dir: string) => {
  const r = readings.of(dir);
  return {
    landed: r.landed, txns: r.txns,
    signed: r.cls.kind !== "unsigned",
    birthSalt: r.cls.kind === "signed" ? r.cls.salt : null,
    regime: r.cls.kind === "signed" ? r.cls.regime : null,
    recordId: recordIdOf(r.txns),
  };
};
```

Then delete the now-duplicate folds the census named, starting with `serve-verb.ts:640` (use
`readings.of(dir).cls`) and `1005-1011` (whose comment already claims to reuse a fold — make that
true).

- [ ] **Step 4: Run and watch it pass, then run the host suites**

Run `serve-*.test.ts`, `mcp-*.test.ts`, `shelf*.test.ts`. Compare failures against `main` **by
name**, never by count.

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/src/serve-verb.ts tools/zettel-cli/src/mcp-tools.ts tools/zettel-cli/test/serve-dispatch.test.ts tools/zettel-cli/test/mcp-tools.test.ts
git commit -m "feat(cli): the host reads through one held reading per record"
```

---

### Task 5: The incremental tail (stage two)

The case that motivated the work: a keystroke must cost "apply one transaction", not "replay
2,955". This is also where a wrong answer becomes a wrong document served confidently, so the
trigger starts strict.

**A tail may be applied incrementally only when ALL of these hold:**
1. the count went **up**, and every held identity is still on disk;
2. every new transaction sorts **strictly after** the held reading's high key
   (`compareOrder(orderKeyOf(parseAnyTxn(t.json)), highKeyOf(held.txns)) > 0`);
3. no new transaction carries a `grant` or a `revoke`.

Otherwise rebuild. (2) is the cascade guard: `classifyRecord` binds a seat to the
canonically-**earliest** grant, and a rebinding "can invalidate grants the losing key had itself
issued" (`identity.ts`, case 1 commentary).

**Files:**
- Modify: `tools/zettel-cli/src/record-readings.ts`
- Test: `tools/zettel-cli/test/record-readings.test.ts`

**Interfaces:**
- Consumes: `applyOnto` (Task 2), `appendToFixture` (Task 1), `highKeyOf`, `compareOrder`.

- [ ] **Step 1: Write the failing tests**

```ts
test("an appended transaction is applied, not replayed", (t) => {
  const fx = signedSealedRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "tail") });
  readings.of(fx.dir);
  appendToFixture(fx, "A paragraph that must appear.");

  const before = classifyCountForTests();
  const after = readings.of(fx.dir);

  assert.equal(classifyCountForTests() - before, 0, "an append refolded the chain");
  assert.equal(readings.stats().tails, 1);
  const fresh = reading(fx);
  assert.equal(sameDocument(after.doc, replayRecord(fresh.baseJson, fresh.txns, fx.dir, fresh.opts).doc), null);
});

test("a canonically-early arrival rebuilds rather than appending", (t) => {
  // The cascade guard. A transaction can land on disk with a LOWER causal key than one already
  // there -- signed-fixtures.ts does it on purpose at birth, and `fx.inversions` counts it.
  const fx = signedClearRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "early") });
  const first = readings.of(fx.dir);
  const hi = highKeyOf(first.txns)!;

  const low = JSON.stringify({ ...JSON.parse(first.txns[0]!.json), seq: 0, range: "0-0" });
  writeFileSync(join(fx.dir, "txns", `${hi.agent}.0-0.json`), low, "utf8");

  const before = classifyCountForTests();
  const after = readings.of(fx.dir);
  assert.equal(classifyCountForTests() - before, 1, "an early arrival was appended instead of rebuilt");
  assert.equal(readings.stats().tails, 0);
  const fresh = reading(fx);
  assert.equal(sameDocument(after.doc, replayRecord(fresh.baseJson, fresh.txns, fx.dir, fresh.opts).doc), null);
});

test("a grant rebuilds rather than appending", (t) => {
  // A grant can rebind a seat and cascade, invalidating transactions the losing key issued.
  const fx = signedSealedRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "grant") });
  readings.of(fx.dir);
  grantAtDoor({ resolveDir: () => ({ dir: fx.dir }) }, fx.keysRoot)(
    { record: fx.dir, seat: fx.seat, grantee: "cc/late-arrival" });

  const before = classifyCountForTests();
  readings.of(fx.dir);
  assert.equal(classifyCountForTests() - before, 1, "a grant was appended instead of rebuilt");
});

test("a count that went DOWN rebuilds", (t) => {
  const fx = signedClearRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "down") });
  const first = readings.of(fx.dir);
  rmSync(join(fx.dir, "txns", first.txns[first.txns.length - 1]!.name));
  const before = classifyCountForTests();
  readings.of(fx.dir);
  assert.equal(classifyCountForTests() - before, 1, "a shrinking record was treated as an append");
});
```

- [ ] **Step 2: Run and watch them fail** — stage one rebuilds, so the fold counts read 1 where
      the first test wants 0, and `stats().tails` is 0.

- [ ] **Step 3: Implement the grow path**

```ts
/** The new files, when this change is a pure append this reading may absorb. `null` means rebuild.
 *  STRICT BY DESIGN: every "not sure" answers null, because the cost of a wrong rebuild is one
 *  fold and the cost of a wrong append is a document no replica agrees with. */
const appendOnly = (held: Reading, txns: readonly TxnFile[]): readonly TxnFile[] | null => {
  if (txns.length <= held.txns.length) return null;
  const known = new Set(held.txns.map((t) => txnIdentity(t.json)));
  if (held.txns.length !== txns.filter((t) => known.has(txnIdentity(t.json))).length) return null;
  const hi = highKeyOf(held.txns);
  if (hi === null) return null;
  const fresh = txns.filter((t) => !known.has(txnIdentity(t.json)));
  for (const t of fresh) {
    const env = parseAnyTxn(t.json) as { grant?: unknown; revoke?: unknown };
    if (env.grant !== undefined || env.revoke !== undefined) return null;
    if (compareOrder(orderKeyOf(parseAnyTxn(t.json)), hi) <= 0) return null;
  }
  return fresh;
};
```

and in `of`, between the hit check and `rebuild`:

```ts
if (hit !== undefined) {
  const { txns } = readDir(dir);
  const fresh = appendOnly(hit, txns);
  if (fresh !== null) {
    tails++;
    const grown: Reading = {
      landed, txns, baseJson: hit.baseJson, cls: hit.cls,
      doc: applyOnto(hit.doc, fresh, hit.cls, txns, dir, { keysRoot: opts.keysRoot, warn: opts.warn }).doc,
    };
    held.delete(dir); held.set(dir, grown); evict();
    return grown;
  }
}
```

**Note the classification is carried, not recomputed** — that is the whole saving, and it is sound
only because of guards 2 and 3.

**What the grow path still costs, stated so nobody is surprised.** It calls `readDir` (43ms on
Guru Board, measured) because the new transaction has to be read from somewhere, then applies it.
So a keystroke costs roughly `readDir` + one apply — on the order of 45ms, against 609ms today and
1.5ms for an unchanged read. That is ~13x, not ~400x. The ~400x figure is for reads of records
nobody is editing, which is the other, more common case. Do not quote the two interchangeably.

- [ ] **Step 4: Run and watch them pass**

- [ ] **Step 5: Red-first, one mutation at a time**

Each must fail its own test and no other:
1. Drop the grant/revoke check → "a grant rebuilds" fails.
2. Drop the high-key comparison → "a canonically-early arrival rebuilds" fails.
3. Drop the `txns.length <= held.txns.length` guard → "a count that went DOWN rebuilds" fails.
4. Carry a **stale** `txns` into the grown reading (`txns: hit.txns`) → the `sameDocument`
   assertion in the first test must fail. If it does not, the reading's `txns` is not observed by
   anything and the test is weaker than it looks.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/record-readings.ts tools/zettel-cli/test/record-readings.test.ts
git commit -m "feat(cli): apply an appended tail onto the held reading instead of replaying"
```

---

### Task 6: Measure, receipt, version

**Files:**
- Modify: `receipts/2026-09-26-maintained-reading.md`
- Modify: `tools/zettel-cli/package.json`, `tools/zettel-cli/CHANGELOG.md`

- [ ] **Step 1: Re-run the census from Task 0**

Same probe, same records. Every row's fold count must be 1 or 0. A row still above 1 is a finding
to write down, not to round off.

- [ ] **Step 2: Measure the three cases on the real records**

`~/.local/share/zettel/held/` — Guru Board (2955), Colophon Roadmap (2145), meki (1654), Rafyo
board (316). For each: an unchanged re-read, a re-read after one appended transaction, and a
re-read after a grant. Report ms and folds for each against `openRecord` today.

- [ ] **Step 3: Write the receipt**

Census before and after; the three-case table; every claim carrying its measurement. Say plainly
what did **not** improve.

- [ ] **Step 4: Derive and apply the version bump**

```bash
node -e "const p=require('./tools/zettel-cli/package.json');const fs=require('fs');
const head=fs.readFileSync('tools/zettel-cli/CHANGELOG.md','utf8').split('\n').find(l=>/^#+ /.test(l)&&/\d+\.\d+\.\d+/.test(l));
if(!head.includes(p.version)){console.error('MISMATCH — abort');process.exit(1);}
console.log('at',p.version);"
```

Minor: reads that used to re-derive now don't, which is new behaviour a reader learns, not only
speed.

- [ ] **Step 5: Full verification before merge**

```bash
node scripts/typecheck-all.mjs
node scripts/with-fresh-tmpdir.mjs node --import tsx --test tools/zettel-cli/test/*.test.ts
node scripts/with-fresh-tmpdir.mjs node node_modules/vitest/vitest.mjs run packages/collaboration packages/editor-core packages/model
```

Compare failures against `main` **by name**.

- [ ] **Step 6: Commit**

```bash
git add receipts/2026-09-26-maintained-reading.md tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git commit -m "receipt: the host holds its readings, measured"
```

---

## Self-review

**Spec coverage.** The reading's shape → Task 3. Invalidation by landed count → Task 3. Stage one
→ Task 3. Stage two and its three guards → Task 5. Where it lives, not a singleton → Task 4. The
bound → Task 3 (budget, default 200,000). The fold census → Tasks 0 and 6. `metadataOf` absorbed
as a facade → Task 4, which also answers the spec's open question about it. "How it is proven" →
the red-first steps in Tasks 2, 3 and 5.

**Placeholders.** None: every code step carries the code. Two deliberate ellipses (`stats: () => ({ … })`,
`applyOnto`'s body) are mechanical mirrors of a signature given in full in the same task.

**Type consistency.** `Reading` is `{landed, txns, baseJson, cls, doc}` in Tasks 3, 4 and 5.
`createRecordReadings` takes `{keysRoot, stateRoot, budget, warn}` everywhere. `of`/`forget`/`stats`
are the same three names throughout. `applyOnto` has one signature, given in Task 2 and used in
Task 5. `appendToFixture(fx, text, seat?)` is defined in Task 1 and used in Tasks 3 and 5.

**Not covered, deliberately.** Cross-process sharing, persistence, the browser, and the sweeper
children — all out of scope per the spec.
