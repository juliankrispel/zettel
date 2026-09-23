# Record Snapshots Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make opening a record cost O(what changed since the last snapshot) instead of O(its entire history), without ever touching the transaction log.

**Architecture:** A snapshot is a derived cache stored outside the record directory, naming the exact set of transactions it absorbed by `{agent, range}` identity. A reader applies it and replays only the transactions it does not name. Any disagreement, corruption, staleness or epoch change deletes the cache and falls back to a full replay, which is always correct.

**Tech Stack:** TypeScript, Node's built-in test runner (`node --import tsx --test`) for `tools/`, vitest for `packages/`, the existing `replayRecord` / `parseAnyTxn` / epoch-key primitives.

**Spec:** `docs/superpowers/specs/2026-09-24-record-snapshot-design.md`

## Global Constraints

Copied verbatim from the spec. Every task's requirements implicitly include these.

- **This is not compaction.** Nothing in `txns/` is ever rewritten, merged, re-serialized or removed.
- A snapshot is a **derived cache** — deletable at any moment, by anyone, with no harm to the record.
- A snapshot names **the exact set of transactions it absorbed**, by transaction identity — never a high-water mark, never a filename comparison.
- **A cursor is the host's own arrival order — a sequence number the host assigns and never reuses — or an explicit set. Never a filename comparison.**
- A snapshot lives **under its record's regime**: clear record → plaintext; sealed record → sealed under the current epoch's per-file subkey; **any epoch change invalidates it**.
- A snapshot lives **outside the record directory** — never in `txns/`, never inside the record folder, never in an export, never in git. A record must still export as a plain folder that reads correctly with no server.
- If snapshot and log disagree, **the log is right and the snapshot is deleted.**
- Version and changelog: any user-visible change bumps `tools/zettel-cli/package.json` and gains a `CHANGELOG.md` entry in the same commit. When in doubt, patch.

### Facts established by measurement (do not re-derive)

- A transaction envelope carries `{agent, range, seq, tv, key, sig}` plus `epoch` when sealed and `meta`/`ops` when clear. **`agent` and `range` are readable without unsealing.** Verified against real records, 2026-09-24.
- `seq` is the **writer's Lamport clock**, not host arrival order. It is not a safe cursor across agents. Do not reach for it.
- `listTxnFiles` (`tools/butler/src/server.ts:58`) sorts lexicographically, and `julian.10-12.json` sorts **before** `julian.5-7.json`.

---

## File Structure

| File | Responsibility |
|---|---|
| `tools/butler/src/server.ts` (modify, ~104) | `handleGetTxns` — stop filtering by filename; refuse `since=` by name. |
| `tools/butler/test/butler.test.ts` (modify, ~371) | Replace the test that pins the lexicographic contract. |
| `packages/collaboration/src/txn-identity.ts` (create) | `txnIdentity` / `identitySetOf` — the one definition of a transaction's name. |
| `packages/collaboration/src/txn-identity.test.ts` (create) | Its tests, including sealed envelopes. |
| `tools/zettel-cli/src/snapshot.ts` (create) | Pure build/apply over bytes already in hand. No IO. |
| `tools/zettel-cli/test/snapshot.test.ts` (create) | Round-trip and fallback properties. |
| `tools/zettel-cli/src/snapshot-store.ts` (create) | Where a snapshot lives on disk, and its regime. |
| `tools/zettel-cli/test/snapshot-store.test.ts` (create) | Location, sealing, epoch invalidation, deletion. |

---

### Task 1: Disarm `GET /txns?since=` (row 171)

Independent of everything else. Mergeable alone. Do this first.

**Files:**
- Modify: `tools/butler/src/server.ts:104-107`
- Modify: `tools/butler/test/butler.test.ts:371-378`

**Interfaces:**
- Consumes: nothing.
- Produces: nothing. `/txns` returns every transaction, always.

**Why removal rather than a correct cursor:** no caller passes `since=` today (`known.has(f.name)` at `tools/newsprint/web/main.ts:2273` is Set membership). A correct arrival-order cursor needs a sequence the host assigns, which does not exist yet. Removing the wrong one now is smaller than building the right one before anything needs it, and leaves nothing to trust by mistake. Refusing by name rather than ignoring silently is this codebase's law — silence is the expensive part.

- [ ] **Step 1: Re-run the audit. Do not take "no caller" as settled.**

```bash
grep -rIn "since=" tools packages --exclude-dir=node_modules | grep -v "\.test\."
grep -rIn "/txns" tools packages --exclude-dir=node_modules | grep -v "\.test\."
```

Expected: no caller passes `since=` to `/txns`. **If you find one, stop and report it** — this task changes from "disarm" to "migrate that caller first", and the plan is wrong.

- [ ] **Step 2: Replace the test that pins the bug**

Delete the existing `GET /txns?since filters to lexicographically-newer files` test and write these two in its place:

```ts
test("GET /txns returns a file that sorts earlier but arrived later", async (t) => {
  t.after(cleanup);
  // `julian.10-12.json` sorts BEFORE `julian.5-7.json`, and arrived after it.
  await startWith({ "julian.5-7.json": txnBytes(1), "julian.10-12.json": txnBytes(2) });
  const res = await fetch(`${base}/txns`);
  const body = (await res.json()) as { txns: { name: string }[] };
  assert.deepEqual(body.txns.map((t) => t.name).sort(), ["julian.10-12.json", "julian.5-7.json"]);
});

test("GET /txns?since= is refused by name, never silently ignored", async (t) => {
  t.after(cleanup);
  await startWith({ "a.0-0.json": txnBytes(1) });
  const res = await fetch(`${base}/txns?since=a.0-0.json`);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /arrival order|explicit set/);
});
```

- [ ] **Step 3: Run them and watch both fail**

```bash
node --import tsx --test tools/butler/test/butler.test.ts
```

Expected: the first test FAILS (the route filters `julian.10-12.json` away, returning one name); the second FAILS with status 200 instead of 400.

- [ ] **Step 4: Change the route**

```ts
const handleGetTxns = (res: ServerResponse, docDir: string, since: string | null, opts: RecordOptions): void => {
  // `since` USED TO FILTER BY FILENAME, and a filename is not a cursor: names are seat plus
  // counter range, so `julian.10-12.json` sorts BEFORE `julian.5-7.json`. A caller treating that
  // as a high-water mark silently loses every transaction that arrived later but sorts earlier --
  // no error, just a record missing edits. Nothing in this repository passed it (the browser
  // de-duplicates with a Set of names), so the wrong semantics are removed rather than corrected
  // in place. A cursor here will be the host's own arrival order or an explicit set (row 171).
  if (since !== null) {
    return sendError(res, 400, "since= compared filenames, which is not arrival order; ask for all transactions and select by an explicit set, or wait for a host-assigned arrival-order cursor");
  }
  const view = readView(docDir, opts);
  sendJson(res, 200, `{"txns":${txnsArray(view.txns)}}`);
};
```

- [ ] **Step 5: Run the whole butler suite, not just this file**

```bash
node --import tsx --test tools/butler/test/*.test.ts
```

Expected: both new tests PASS. Compare the failure count against `main` before believing it — run the same command on a clean `main` checkout and diff the failing test NAMES, not the counts.

- [ ] **Step 6: Bump and changelog**

`tools/zettel-cli/package.json` patch bump, and an entry whose bullet a reader can act on:

```markdown
- `GET /txns?since=` is refused instead of filtering by filename. It compared names as text, so a
  transaction that arrived later but sorts earlier could be skipped silently.
```

- [ ] **Step 7: Commit**

```bash
git add tools/butler/src/server.ts tools/butler/test/butler.test.ts tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git commit -m "fix(butler): refuse GET /txns?since=, which compared filenames as a cursor"
```

---

### Task 2: Transaction identity

**Files:**
- Create: `packages/collaboration/src/txn-identity.ts`
- Test: `packages/collaboration/src/txn-identity.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `txnIdentity(json: string): string` returning `"<agent>:<range>"`, and `identitySetOf(txns: readonly {name: string; json: string}[]): Set<string>`. Tasks 3–6 name transactions **only** through these.

- [ ] **Step 1: Write the failing test**

```ts
import { expect, test } from "vitest";
import { txnIdentity, identitySetOf } from "./txn-identity.js";

const clear = JSON.stringify({ agent: "julian", range: "1-914", seq: 2, tv: 2, ops: [], meta: {} });
const sealed = JSON.stringify({ agent: "claude", range: "0-87", seq: 93, tv: 2, epoch: "julian.0.json", enc: "…" });

test("identity is agent and range, and a sealed envelope needs no unsealing", () => {
  expect(txnIdentity(clear)).toBe("julian:1-914");
  expect(txnIdentity(sealed)).toBe("claude:0-87");
});

test("identity does not depend on the filename", () => {
  // The same transaction under a different filename is the same transaction. This is the whole
  // reason identity exists: when segments land, one file may hold many transactions.
  expect(txnIdentity(clear)).toBe(txnIdentity(clear));
});

test("a set of identities is order-independent", () => {
  const a = { name: "julian.5-7.json", json: clear };
  const b = { name: "claude.0-87.json", json: sealed };
  expect(identitySetOf([a, b])).toEqual(identitySetOf([b, a]));
});

test("an envelope missing agent or range throws rather than inventing a name", () => {
  expect(() => txnIdentity(JSON.stringify({ agent: "julian" }))).toThrow(/range/);
  expect(() => txnIdentity(JSON.stringify({ range: "0" }))).toThrow(/agent/);
});
```

- [ ] **Step 2: Run it and watch it fail**

```bash
npx vitest run packages/collaboration/src/txn-identity.test.ts
```

Expected: FAIL — module not found.

- [ ] **Step 3: Write the minimal implementation**

```ts
/**
 * A transaction's NAME, independent of the file that carries it.
 *
 * Filenames are not names: `julian.10-12.json` sorts before `julian.5-7.json`, so any ordering or
 * high-water comparison over them is wrong (row 171). And when segments land (row 107) one file
 * may hold many transactions, at which point filenames stop being one-to-one with transactions at
 * all. `{agent, range}` is stable across both, and both fields sit in the clear on a sealed
 * envelope, so identity never requires a key.
 */
export const txnIdentity = (json: string): string => {
  const env = JSON.parse(json) as { agent?: unknown; range?: unknown };
  if (typeof env.agent !== "string") throw new Error("transaction envelope has no agent; cannot name it");
  if (typeof env.range !== "string") throw new Error("transaction envelope has no range; cannot name it");
  return `${env.agent}:${env.range}`;
};

export const identitySetOf = (txns: readonly { name: string; json: string }[]): Set<string> =>
  new Set(txns.map((t) => txnIdentity(t.json)));
```

- [ ] **Step 4: Run it and watch it pass**

```bash
npx vitest run packages/collaboration/src/txn-identity.test.ts
```

Expected: 4 passed.

- [ ] **Step 5: Prove it on a real record, not fixtures**

```bash
node --import tsx -e '
import { txnIdentity } from "./packages/collaboration/src/txn-identity.ts";
import { readdirSync, readFileSync } from "node:fs";
const dir = process.env.REC + "/txns";
const ids = new Set(readdirSync(dir).filter(f => f.endsWith(".json")).map(f => txnIdentity(readFileSync(dir + "/" + f, "utf8"))));
console.log("files:", readdirSync(dir).length, "identities:", ids.size);
' 
```

Run with `REC` pointing at a real record. Expected: identity count equals file count today (one txn per file). **Record the two numbers in the commit message** — when segments land they will diverge, and that is the point.

- [ ] **Step 6: Commit**

```bash
git add packages/collaboration/src/txn-identity.ts packages/collaboration/src/txn-identity.test.ts
git commit -m "feat(collaboration): name a transaction by agent and range, not by filename"
```

---

### Task 3: Build and apply a snapshot — pure, no IO

**Files:**
- Create: `tools/zettel-cli/src/snapshot.ts`
- Test: `tools/zettel-cli/test/snapshot.test.ts`

**Interfaces:**
- Consumes: `txnIdentity` / `identitySetOf` (Task 2); `replayRecord(baseJson, txns, subject, opts)` from `tools/zettel-cli/src/read-record.ts`, which returns `{doc, cls, sealedAbsent}`.
- Produces:
  - `type Snapshot = { readonly version: 1; readonly baseJson: string; readonly absorbed: readonly string[]; readonly epoch: string | null }`
  - `buildSnapshot(baseJson: string, txns: readonly TxnFile[], subject: string, opts?: ReadOpts): Snapshot`
  - `tailOf(snapshot: Snapshot, txns: readonly TxnFile[]): TxnFile[]`

`baseJson` on a snapshot is the **serialized document state** at the absorbed set — the same shape a record's `base.json` has, so `replayRecord` can consume it unchanged. That is why no new replay path is needed.

- [ ] **Step 1: Write the failing test**

```ts
test("snapshot plus tail equals full replay", () => {
  const { baseJson, txns } = readDir(rec);
  const full = replayRecord(baseJson, txns, rec).doc;
  const snap = buildSnapshot(baseJson, txns.slice(0, 3), rec);
  const tail = tailOf(snap, txns);
  const viaSnapshot = replayRecord(snap.baseJson, tail, rec).doc;
  assert.deepEqual(serialize(viaSnapshot), serialize(full));
});

test("the tail is chosen by identity, not by filename order", () => {
  // `julian.10-12` arrived after `julian.5-7` but sorts before it. A filename comparison drops it;
  // set membership keeps it.
  const txns = [file("julian.5-7.json"), file("julian.10-12.json")];
  const snap = buildSnapshot(baseJson, [txns[0]!], rec);
  assert.deepEqual(tailOf(snap, txns).map((t) => t.name), ["julian.10-12.json"]);
});

test("an empty absorbed set is a full replay", () => {
  const snap = buildSnapshot(baseJson, [], rec);
  assert.equal(tailOf(snap, txns).length, txns.length);
});
```

- [ ] **Step 2: Run and watch it fail**

```bash
node --import tsx --test tools/zettel-cli/test/snapshot.test.ts
```

Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

```ts
export interface Snapshot {
  readonly version: 1;
  readonly baseJson: string;
  readonly absorbed: readonly string[];
  readonly epoch: string | null;
}

export const buildSnapshot = (
  baseJson: string, txns: readonly TxnFile[], subject: string, opts: ReadOpts = {},
): Snapshot => {
  const { doc } = replayRecord(baseJson, txns, subject, opts);
  return {
    version: 1,
    baseJson: serialize(doc),
    absorbed: [...identitySetOf(txns)].sort(),
    epoch: epochOf(txns),
  };
};

/** Every transaction the snapshot did NOT absorb, in the order given. Set membership, never a
 *  name comparison -- see row 171. */
export const tailOf = (snapshot: Snapshot, txns: readonly TxnFile[]): TxnFile[] => {
  const absorbed = new Set(snapshot.absorbed);
  return txns.filter((t) => !absorbed.has(txnIdentity(t.json)));
};
```

- [ ] **Step 4: Run and watch it pass**

```bash
node --import tsx --test tools/zettel-cli/test/snapshot.test.ts
```

- [ ] **Step 5: Prove the property on a real record, not a fixture**

Run the round-trip test against the largest record on the machine. Expected: byte-identical documents. **If it differs, stop** — a snapshot that does not reproduce the log is the one failure this design cannot absorb.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/snapshot.ts tools/zettel-cli/test/snapshot.test.ts
git commit -m "feat(cli): build a snapshot and derive its tail by transaction identity"
```

---

### Task 4: Where a snapshot lives, and its regime

**Files:**
- Create: `tools/zettel-cli/src/snapshot-store.ts`
- Test: `tools/zettel-cli/test/snapshot-store.test.ts`

**Interfaces:**
- Consumes: `Snapshot`, `buildSnapshot`, `tailOf` (Task 3); the epoch-key primitives that seal a transaction.
- Produces: `snapshotPathFor(recordDir: string, stateRoot: string): string`, `readSnapshot(recordDir, stateRoot, opts): Snapshot | null`, `writeSnapshot(recordDir, stateRoot, snap, regime, opts): void`, `dropSnapshot(recordDir, stateRoot): void`.

- [ ] **Step 1: Write the failing tests — location first, because it is a property of the record format**

```ts
test("a snapshot is never written inside the record directory", () => {
  writeSnapshot(recordDir, stateRoot, snap, "clear");
  // The record must still export as a plain folder that reads with no server.
  assert.deepEqual(listAll(recordDir).filter((f) => f.includes("snapshot")), []);
  assert.ok(snapshotPathFor(recordDir, stateRoot).startsWith(stateRoot));
});

test("a sealed record's snapshot is not readable as plaintext on disk", () => {
  writeSnapshot(recordDir, stateRoot, snap, "sealed", { keysRoot });
  const bytes = readFileSync(snapshotPathFor(recordDir, stateRoot), "utf8");
  assert.ok(!bytes.includes(knownPlaintextFromTheRecord));
});

test("an epoch change invalidates the snapshot", () => {
  writeSnapshot(recordDir, stateRoot, { ...snap, epoch: "julian.0.json" }, "sealed", { keysRoot });
  assert.equal(readSnapshot(recordDir, stateRoot, { epoch: "julian.9.json", keysRoot }), null);
});

test("dropping a snapshot alters nothing about the record", () => {
  const before = listAll(recordDir);
  dropSnapshot(recordDir, stateRoot);
  assert.deepEqual(listAll(recordDir), before);
});
```

- [ ] **Step 2: Run and watch them fail**

```bash
node --import tsx --test tools/zettel-cli/test/snapshot-store.test.ts
```

- [ ] **Step 3: Implement, sealing under the current epoch's subkey for a sealed record**

The sealing primitive is the one that seals a transaction, applied to one blob; do not write a second one. A clear record's snapshot is written as plain JSON. Reading returns `null` — never throws — when the file is absent, unparseable, or its `epoch` differs from the record's current epoch.

- [ ] **Step 4: Run and watch them pass**

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/src/snapshot-store.ts tools/zettel-cli/test/snapshot-store.test.ts
git commit -m "feat(cli): store a snapshot outside the record, under the record's own regime"
```

---

### Task 5: The fallback suite — the whole safety story

Every case here must be **exercised**, not assumed. This task adds no production behaviour of its own; it proves the behaviour Tasks 3 and 4 claim. It is a task rather than steps inside them because a reviewer should be able to reject the proof while accepting the mechanism.

**Files:**
- Modify: `tools/zettel-cli/test/snapshot-store.test.ts`

- [ ] **Step 1: Write all five, each asserting the same thing — the reader gets the right document**

```ts
const casesThatMustFallBack = {
  absent:      () => dropSnapshot(recordDir, stateRoot),
  corrupt:     () => writeFileSync(snapshotPathFor(recordDir, stateRoot), "{not json"),
  staleSet:    () => writeSnapshot(recordDir, stateRoot, { ...snap, absorbed: ["nobody:0-0"] }, "clear"),
  epochMoved:  () => writeSnapshot(recordDir, stateRoot, { ...snap, epoch: "julian.0.json" }, "sealed", { keysRoot }),
};

for (const [name, sabotage] of Object.entries(casesThatMustFallBack)) {
  test(`${name}: the reader still produces the log's document`, () => {
    sabotage();
    const viaReader = openRecord(recordDir, stateRoot);
    assert.deepEqual(serialize(viaReader), serialize(replayRecord(baseJson, txns, recordDir).doc));
  });
}

test("disagreement: the log wins and the snapshot is deleted", () => {
  // A transaction on disk whose identity IS in the snapshot's claimed set, but whose bytes differ.
  // This is the one case where a cache could plausibly be treated as authoritative. It must not be.
  writeSnapshot(recordDir, stateRoot, snap, "clear");
  writeFileSync(join(recordDir, "txns", "julian.1-914.json"), differentBytesSameIdentity);
  const viaReader = openRecord(recordDir, stateRoot);
  assert.deepEqual(serialize(viaReader), serialize(replayRecord(baseJson, readDir(recordDir).txns, recordDir).doc));
  assert.equal(existsSync(snapshotPathFor(recordDir, stateRoot)), false);
  assert.deepEqual(listAll(join(recordDir, "txns")).length, txnCountBefore); // nothing removed
});
```

- [ ] **Step 2: Run, watch each fail for its own reason, then make each pass**

Do not batch this. A fallback test that passes for the wrong reason is worse than none — run each case, read the failure, and confirm it fails because of the sabotage rather than a broken fixture.

- [ ] **Step 3: Commit**

```bash
git add tools/zettel-cli/test/snapshot-store.test.ts
git commit -m "test(cli): prove every snapshot fallback, including disagreement"
```

---

## Gated — do not start

**Wire and browser delivery** (`GET /doc` gains the snapshot and its absorbed set; the client applies it and asks for the remainder) is **blocked on the spec's open question 1**: does the snapshot ship to the browser, or only shorten the server's own work? Shipping is the bigger win and the bigger surface, and the answer changes whether a sealed snapshot crosses a process boundary. It is deliberately absent rather than sketched.

**The rebuild trigger** (open question 2 — tail length, wall-clock age, or explicit only) gates the "who builds it, and when" half of Task 4. Tasks 1–5 hold with an explicit-only trigger, which is why they can proceed.

## Self-review

- **Spec coverage:** contract lines 1, 2, 3, 4, 6, 7 → Tasks 2–5. Line 5 (regime) → Task 4. The cursor rule → Task 1. The wire → gated above, by the spec's own open question. No requirement is silently unimplemented.
- **Type consistency:** `txnIdentity` / `identitySetOf` (Task 2) are the only namers used in Tasks 3–5; `Snapshot` keeps one shape throughout; `tailOf` takes the snapshot first in every use.
- **Known soft spots:** Task 4 steps 3 names the sealing primitive without quoting its signature, because the epoch-key API was not read while writing this plan. **Its implementer must read `epoch-keys.ts` before writing that step and correct this plan in place if the signature differs.** Flagged rather than invented.
