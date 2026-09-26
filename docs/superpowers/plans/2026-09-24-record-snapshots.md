# Record Snapshots Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make opening a record cost O(what changed since the last snapshot) instead of O(its entire history), without ever touching the transaction log.

**Architecture:** A snapshot is a derived cache stored outside the record directory, naming the exact set of transactions it absorbed by `{agent, range}` identity and carrying a digest over their signatures. A reader verifies the digest, applies the snapshot, and replays only the transactions the set does not name. Any disagreement, corruption, staleness, incompleteness or epoch change deletes the cache and falls back to a full replay, which is always correct.

**Tech Stack:** TypeScript; `node --import tsx --test` for `tools/`, vitest for `packages/`; the existing `replayRecord`, `parseAnyTxn`, `epochsOf`, `serialize` and epoch-key primitives.

**Spec:** `docs/superpowers/specs/2026-09-24-record-snapshot-design.md`

**Review:** revised 2026-09-24 against `advisor/claude`'s six pins on `dd8d2b6d`. Pins 3, 4 and 5 were holes, not polish.

## Global Constraints

- **This is not compaction.** Nothing in `txns/` is ever rewritten, merged, re-serialized or removed.
- A snapshot is a **derived cache** — deletable at any moment, by anyone, with no harm to the record.
- A snapshot names **the exact set of transactions it absorbed**, by transaction identity — never a high-water mark, never a filename comparison.
- **A cursor is the host's own arrival order, or an explicit set. Never a filename comparison.**
- A snapshot lives **under its record's regime**: clear → plaintext; sealed → sealed under the current epoch; **any epoch change invalidates it**.
- A snapshot lives **outside the record directory** — never in `txns/`, never inside the record folder, never in an export, never in git. A record must still export as a plain folder that reads correctly with no server.
- If snapshot and log disagree, **the log is right and the snapshot is deleted.**
- **Equivalence is `sameDocument` (`packages/collaboration/src/same-document.ts`), never a byte
  comparison.** It returns `null` or a sentence naming the first difference. Byte equality answers
  a stricter question and once called a correct snapshot a defect.
- **Every claim in this plan about how a named mechanism behaves carries the file and line it was
  read from, or is marked *unverified* in the text.** A reader can then tell the two apart at a
  glance, and an unverified claim is a step's FIRST JOB, not its premise. This exists because three
  claims were written from reasoning, sat under prose that had been corrected, and were then
  trusted: `replayRecord` on a tail (it withholds everything), byte equality as the equivalence
  gate (the constraint above forbids it), and a mis-named seal "decrypting to nothing, silently"
  (it throws — `seal.ts:69-95`, probed). One in three of the claims audited on 2026-09-25 was
  stale. See the audit table in `receipts/2026-09-25-snapshot-audit.md`.
- **Every code snippet in this plan is executable against the interfaces named in the file table.
  A snippet that calls something the plan has since superseded is a defect in the plan, fixed
  before the step runs — not worked around while running it.** This is a rule because it was a
  rescue: the ruling above changed the apply path, the prose was updated, and the snippets under
  it were not. Task 3's proof called `replayRecord` on a tail (the 827-withheld failure, written
  into its own test), took its prefix by slicing a filename-ordered list (the flaw that condemned
  `dfc117a3`), and asserted byte equality the constraint above forbids — and Task 5's READER did
  the same `replayRecord` call in production, inside a `catch` that cannot fire, because a
  withheld replay returns a wrong document rather than throwing. Audited and corrected 2026-09-25:
  one reader, four equivalence assertions, one prefix, one proof.
- Version and changelog: any user-visible change bumps `tools/zettel-cli/package.json` and gains a `CHANGELOG.md` entry in the same commit. When in doubt, patch.

### Facts established by measurement (do not re-derive)

- A transaction envelope carries `{agent, range, seq, tv, key, sig}` plus `epoch` when sealed, `meta`/`ops` when clear. **`agent`, `range` and `sig` are all readable without unsealing** — verified against real records; `sig` is an 86-character string.
- `seq` on a transaction is the **writer's Lamport clock**, not host arrival order. Not a safe cursor across agents.
- **A host-assigned arrival-order sequence does exist**: `nextEventSeq` (`tools/butler/src/server.ts:724`, incremented at `:731`), consumed by `GET /events?since=<seq>&epoch=`, which already refuses with `409` and a `retainedFloor` when a cursor falls below what is retained. What does **not** exist is a *durable* one — the event log is in-memory, bounded by `eventRetentionLimit` (`:408`) and epoch-scoped. So it is a correct cursor for resuming a live stream and not a foundation for a snapshot boundary.
- `listTxnFiles` (`tools/butler/src/server.ts:58`) sorts lexicographically, and `julian.10-12.json` sorts **before** `julian.5-7.json`.
- **A namespaced seat NESTS its transactions**: `agent/probe` writes `txns/agent/probe.0.json`, not `txns/probe.0.json`. `listTxnFiles` and `readDir` recurse; a hand-rolled `readdirSync(dir + "/txns")` does not, and sees **zero files while reporting success**. Measured 2026-09-24 — Task 2's first identity probe globbed flat and its "identities equal files" check passed trivially on the files it could see.
- **`zettel init` cannot create a signed record.** `init --help` says an agent-shaped `--agent` "signs the record"; the envelopes it writes are `tv: 0` with no `key` and no `sig` (row 172). Signed records are born through `custodyHandlers` (`tools/zettel-cli/src/custody.ts`), written through `txn-door.ts`, and read via `viewsOf(dir, keysRoot)` — a sealed record's `base.json` is ciphertext a plain `Client` cannot deserialize. `tools/zettel-cli/test/sync-tracer.test.ts` is the working precedent.
- **There is no existing on-disk derived cache in this codebase.** `unsealTxnCached` / `unsealBaseCached` (`packages/collaboration/src/doc-dir.ts:160`) are an **in-memory** memo (`unsealMemo`), so they are not a precedent for `stateRoot`. The snapshot would be the first artifact of its kind, which is why its location is a contract line rather than a detail.

### Measured facts, current as of 2026-09-24 (do not re-derive; correct only with a new measurement)

- **Apply is 63.2% / 74.0% / 82.9%** of a cold open on Colophon Roadmap / Guru Board / meki, and
  its share GROWS with record size. Read+parse is 1–5%. The prize is in apply time.
  - **AMENDED 2026-09-26 — apply's SHARE is not the saving.** A snapshot does not remove apply, it
    substitutes `deserialize(snapshotBase)` for it, and that is not free: 186ms of Guru Board's
    609ms. The realized figures, `readRecord` → `openRecord` end to end, are **1.9x / 1.7x / 3.3x**
    on those same three records — 48% off Guru Board, not 74%. Every one of the eight signed
    records measured is faster, 1.1x–3.3x, none slower.
  - **The remaining floor is validation, and it is structural.** `classifyRecord` verifies the
    whole chain: 316ms, now **52%** of what an open costs. A snapshot shortens application and
    never validation, so Guru Board's ceiling is ~3.1x however good the cache gets. Quote these
    numbers, not the share above, when arguing for further work.
  - Full table and method: `receipts/2026-09-26-snapshot-wireup.md`.
- **81% of meki's state is tombstones** (49,995 of 61,552 characters). State is larger than a
  reading for this reason, and no prefix is "safe": anchors outnumber live text four to one.
- **`serialize` is a complete base for continued application.** It preserves identity, tombstones,
  anchors and liveness. Under a causally closed prefix, snapshot-plus-tail is the SAME DOCUMENT as
  a full replay — proven on `meki`, on `Testing things`, and at **every** causal cut of the signed
  clear and unsigned fixtures. No new state format is required. `stateOf`/`fromState` is CANCELLED.
- **Byte equality is the wrong gate** and cost a day: `meki` differed only in run grouping. Row 173
  has since made `serialize` canonical, so bytes and `sameDocument` now agree — and
  `same-document.test.ts` pins that agreement. Use `sameDocument` everywhere regardless.
- **A prefix must be causally CLOSED, not merely sorted.** `readDir` and `listTxnFiles` return
  FILENAME order. Any slice of that is a wrong prefix. This defeated the first three experiments.
- **Name-order inversions are NOT late arrivals.** `meki` has 16 filename-order inversions and only
  **2** by arrival (mtime vs causal key). Measured across records: Colophon Roadmap 0 of 2,143;
  Guru Board 1 of 1,900; Rafyo board 0 of 310 — and **`Nik demo`, the one relayed record, 16 of 200
  (8%)**, worst rewind 5 seq. Out-of-order arrival tracks remoteness. The high-key rule is
  therefore cheap locally and real for shared records.
- **`apply` drops an op whose anchor has not arrived and never recovers** (row 174). Not reachable
  in production: the Store is a canonical-order replay engine that rewinds. The snapshot would be
  the first thing to apply onto a derived state, which is why the high-key rule exists.
- **At the crypto layer a sealed snapshot is interchangeable with a `base.json`** — `sealBase`
  binds ciphertext to the filename, not the path. The reader's guard is the digest and the absorbed
  set; `base.json`'s own integrity is whatever it is today. Noted, not a task.

### Still owed (carried, not done)

- **The txn-loop check.** The Store's header says txn-loop integrates peers in arrival order for
  the DOM mount. Show by code trace that no peer transaction travels that path in production —
  that after `client.integrate` the on-screen editor is set from the Store's replayed doc at the
  flush-safe boundary and never patched incrementally. Write the trace down.
- **Row 174's gate**: `apply` counting and reporting unresolved ops rather than swallowing them.

### Names that already exist — use them, do not re-create them

| Name | Where | Shape |
|---|---|---|
| `readDir` | `tools/zettel-cli/src/doc-io.ts:14` | `(dir) => { baseJson: string; txns: TxnFile[] }` |
| `serialize` | `packages/model/src/serialize.ts:49` | `(d: Doc) => string` |
| `replayRecord` | `tools/zettel-cli/src/read-record.ts:73` | `(baseJson, txns, subject, opts) => { doc, cls, sealedAbsent }` |
| `epochsOf` | `packages/collaboration/src/epochs.ts` | `(cls, txns) => …` — the record's epoch fold |
| `classifyRecord` | `packages/collaboration` | `(txns) => RecordClass` |
| `sealForWriter` | `tools/zettel-cli/src/identity-door.ts:198` | the sealing entry point to read first |

**`TxnFile` is ambiguous — two are exported.** This plan means **`packages/collaboration/src/doc-dir.ts:15`**, the one `readDir` and `replayRecord` already use. Not `tools/zettel-cli/src/relay-store.ts:12`.

**Read before writing Task 3 or 4:** `packages/collaboration/src/doc-dir.ts` (base sealing and the memo), `tools/zettel-cli/src/identity-door.ts` (`sealForWriter`), `tools/zettel-cli/src/epoch-keys.ts` (`epochsOf` usage, `unsealBase`). `epochOf` and `openRecord` did **not** exist when this plan was written; Tasks 3 and 5 create them.

---

## File Structure

| File | Responsibility |
|---|---|
| `tools/butler/src/server.ts` (modify, ~104) | `handleGetTxns` — stop filtering by filename; refuse `since=` naming the remedy. |
| `tools/butler/README.md` (modify, ~28, ~32, ~55) | The door's documented contract must stop advertising `since`. |
| `tools/butler/test/butler.test.ts` (modify, ~371) | Replace the test pinning the lexicographic contract. |
| `packages/collaboration/src/txn-identity.ts` (create) | `txnIdentity` / `identitySetOf` / `sigDigestOf` — the one definition of a transaction's name and of the absorbed set's fingerprint. |
| `packages/editor-core/src/store.ts` (modify, ~246) | `compareOrder` becomes exported: the ONE canonical replay comparator. |
| `packages/editor-core/src/index.ts` (modify, ~21) | Export `compareOrder` beside `OrderKey`. |
| `packages/collaboration/src/txn-identity.ts` (modify) | `orderKeyOf(envelope)` — the ONE adapter from a transaction to its `OrderKey`. |
| `packages/collaboration/src/doc-dir.ts` (modify, ~31) | Private `orderKey`/`fromCounter` DELETED; calls the pair. |
| `tools/newsprint/web/main.ts` (modify, ~329) | Private `compareOrder` DELETED; calls the pair. |
| `tools/zettel-cli/src/snapshot.ts` (create) | Pure build/apply over bytes in hand. No IO. |
| `tools/zettel-cli/src/snapshot-store.ts` (create) | Where a snapshot lives, and its regime. |
| `tools/zettel-cli/src/open-record.ts` (create) | The reader: verify, choose snapshot-plus-tail or full replay, drop on failure. |
| `tools/zettel-cli/test/signed-fixtures.ts` (create, **Task 0**) | The one place a test record is born. Exports `signedClearRecord(dir)`, `signedSealedRecord(dir)`, `unsignedRecord(dir)` — each returning `{ dir, keysRoot, seat }`. Later tasks import these; none rebuilds its own. |

---

### Task 0: A signed-record fixture helper — **DONE** (`16f881fe`, merged)

`tools/zettel-cli/test/signed-fixtures.ts` exports `signedSealedRecord`, `signedClearRecord`,
`unsignedRecord`. Each writes a REAL history — two seats interleaved, each deleting some of the
other's text, a mark, an island, and a deliberate **causal inversion**; 12 transactions sealed and
clear, 11 unsigned. No server: `acceptTxn` seals and signs a `tv:0` carrier as a plain function and
`grantAtDoor` admits the second seat. The inversion earned itself immediately by failing a
`readDir`-order slice in `apply-split.test.ts`.

Original brief, kept for the reasoning:

### Task 0 (original brief): A signed-record fixture helper

**Every task after this one depends on it.** The first implementation passed nine unit tests
against an unsigned fixture while being wrong on all six real records. That is not an acceptable
weaker case — it is the failure mode itself. And the six real records are **proof, not tests**:
they live on one machine, not in CI, and they change daily.

**Files:** Create `tools/zettel-cli/test/signed-fixtures.ts`.

**Interfaces — produces three builders, and later tasks import them rather than rolling their own:**
- `signedClearRecord(dir): { dir, keysRoot, seat }` — signed, clear regime. Clear records carry a
  founding salt since 143b, so this is a real regime and not a degenerate one.
- `signedSealedRecord(dir): { dir, keysRoot, seat }` — signed, sealed. **The shape Colophon Roadmap
  actually has**, and therefore the one that matters.
- `unsignedRecord(dir): { dir, seat }` — what `zettel init` makes. **Kept, and labelled the
  exception**, so a future reader cannot mistake it for the normal case again.

**How, from the working precedent** (`tools/zettel-cli/test/sync-tracer.test.ts`):
born through `custodyHandlers` (`custody.ts`), written through `txn-door.ts` — which seals and
signs a `tv:0` body at the door — and read back with `viewsOf(dir, keysRoot)`, never a bare
`readDir`, because a sealed record's `base.json` is ciphertext a plain `Client` cannot deserialize.

- [ ] **Step 1:** Write a test asserting each builder produces what it claims — `classifyRecord`
  reports `signed`/`clear`, `signed`/`sealed`, and not-signed respectively, and the sealed one's
  envelopes are `tv: 2` carrying `epoch`.
- [ ] **Step 2:** Run it; it fails (no module).
- [ ] **Step 3:** Implement on the sync-tracer pattern.
- [ ] **Step 4:** Run it green, then assert the negative that motivated this task: the unsigned
  builder's envelopes have **no `sig`**, and the signed ones do.
- [ ] **Step 5:** Commit. No version bump — test-only.

---

### Task 1: Disarm `GET /txns?since=` (row 171)

Independent of everything else. Mergeable alone. Start here.

**Files:**
- Modify: `tools/butler/src/server.ts:104-107`
- Modify: `tools/butler/README.md` (the `/txns` row, the "convenience" sentence, the coverage list)
- Modify: `tools/butler/test/butler.test.ts:371-378`

**Interfaces:** consumes nothing; produces nothing. `/txns` returns every transaction, always.

**Why removal rather than a correct cursor:** no caller passes `since=` today. A *durable* arrival-order cursor does not exist — `nextEventSeq` is in-memory and epoch-scoped — so there is nothing to migrate the parameter onto. Removing the wrong semantics is smaller than inventing durable ones before anything needs them. The refusal **names the remedy that does exist**, because a refusal that does not is the failure row 167 is about.

- [ ] **Step 1: Re-run the audit. Do not take "no caller" as settled.**

```bash
grep -rIn "since=" tools packages --exclude-dir=node_modules | grep -v "\.test\."
grep -rIn "/txns" tools packages --exclude-dir=node_modules | grep -v "\.test\."
```

Expected: the only `since=` hits are `read --since`, `GET /events?since=`, and a changes-pane prop — none of them this route. **If you find a caller of `/txns?since=`, stop and report**: this task becomes "migrate that caller first" and the plan is wrong.

- [ ] **Step 2: Replace the test that pins the bug**

Delete `GET /txns?since filters to lexicographically-newer files` and write:

```ts
test("GET /txns returns a file that sorts earlier but arrived later", async (t) => {
  t.after(cleanup);
  // `julian.10-12.json` sorts BEFORE `julian.5-7.json`, and arrived after it.
  await startWith({ "julian.5-7.json": txnBytes(1), "julian.10-12.json": txnBytes(2) });
  const res = await fetch(`${base}/txns`);
  const body = (await res.json()) as { txns: { name: string }[] };
  assert.deepEqual(body.txns.map((t) => t.name).sort(), ["julian.10-12.json", "julian.5-7.json"]);
});

test("GET /txns?since= is refused by name, and the refusal names the remedy", async (t) => {
  t.after(cleanup);
  await startWith({ "a.0-0.json": txnBytes(1) });
  const res = await fetch(`${base}/txns?since=a.0-0.json`);
  assert.equal(res.status, 400);
  const text = await res.text();
  assert.match(text, /explicit set/);
  assert.match(text, /\/events\?since=/);
});
```

- [ ] **Step 3: Run them and watch both fail**

```bash
node --import tsx --test tools/butler/test/butler.test.ts
```

Expected: the first FAILS (one name returned, `julian.10-12.json` filtered away); the second FAILS with 200 instead of 400.

- [ ] **Step 4: Change the route**

```ts
const handleGetTxns = (res: ServerResponse, docDir: string, since: string | null, opts: RecordOptions): void => {
  // `since` USED TO FILTER BY FILENAME, and a filename is not a cursor: names are seat plus counter
  // range, so `julian.10-12.json` sorts BEFORE `julian.5-7.json`. A caller treating that as a
  // high-water mark silently loses every transaction that arrived later but sorts earlier -- no
  // error, just a record missing edits. Nothing passed it (the browser de-duplicates with a Set of
  // names), so the wrong semantics are removed rather than corrected. Row 171.
  //
  // The remedy is named because a refusal that does not name one gets an invented one (row 167).
  // `/events?since=<seq>` IS host-assigned arrival order -- in-memory and epoch-scoped, so it
  // resumes a live stream rather than bounding a history.
  if (since !== null) {
    return sendError(res, 400, "since= compared filenames, which is neither causal nor arrival order; ask for all transactions and select by an explicit set of {agent, range} identities, or resume a live stream from /events?since=<seq>");
  }
  const view = readView(docDir, opts);
  sendJson(res, 200, `{"txns":${txnsArray(view.txns)}}`);
};
```

- [ ] **Step 5: Change the README in the same commit**

Three edits. A refused parameter still advertised in prose is the silent landing in another form:
1. The `GET /txns?since=<name>` row becomes `GET /txns` — "every txn file. A `since` parameter is refused; see row 171."
2. Delete the sentence *"`since` ordering and the `/doc` txn order are filename-lexicographic — a convenience for clients, never a correctness dependency."* It is the sentence that made this a hazard: it invites a client to depend on the order while promising it is safe. Replace with: *"`/doc` and `/txns` are ordered by filename, which is neither causal nor arrival order. Never derive a cursor from it; select by an explicit set of `{agent, range}` identities."*
3. In the coverage list, replace "`since` filtering" with "`since` refusal".

- [ ] **Step 6: Run the whole butler suite and compare against main by NAME**

```bash
node --import tsx --test tools/butler/test/*.test.ts
```

Run the identical command on a clean `main` checkout and diff the failing test **names**, not the counts. Equal counts with different names is a regression wearing a disguise.

- [ ] **Step 7: Bump and changelog**

```markdown
- `GET /txns?since=` is refused instead of filtering by filename. It compared names as text, so a
  transaction that arrived later but sorts earlier could be skipped silently.
```

- [ ] **Step 8: Commit**

```bash
git add tools/butler/src/server.ts tools/butler/README.md tools/butler/test/butler.test.ts tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git commit -m "fix(butler): refuse GET /txns?since=, which compared filenames as a cursor"
```

---

### Task 2: Transaction identity, and the absorbed set's fingerprint

**Files:**
- Create: `packages/collaboration/src/txn-identity.ts`
- Test: `packages/collaboration/src/txn-identity.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `txnIdentity(json: string): string` → `"<agent>:<range>"`
  - `identitySetOf(txns: readonly TxnFile[]): Set<string>`
  - `sigDigestOf(txns: readonly TxnFile[]): string` → sha256 over each transaction's **envelope bytes**, sorted by identity, so the digest is order-independent.
  - **Exported from `packages/collaboration/src/index.ts`.** Not optional: the first pass created the module, passed its own tests, and broke Task 3 with "does not provide an export named `identitySetOf`". A task that creates a module is not done until something *outside its own test file* imports it — here, `tools/zettel-cli/src/snapshot.ts` in Task 3.

**Digest over envelope bytes, not over `sig`.** The review suggested `sig`, which is sound for signed records and absent on unsigned ones: `zettel init` makes an unsigned record, and the first fixture built that way threw "has no sig". Hashing the bytes is equally byte-sensitive, needs no key either, and assumes nothing about which dialect the envelope is written in.

`sigDigestOf` exists because identity alone cannot detect disagreement (Pin 4): a file whose bytes changed but whose `{agent, range}` did not would be excluded from the tail by identity and never read. `sig` is in the clear on every envelope and covers content, so a digest over the absorbed set's signatures is determined by the bytes without unsealing anything.

- [ ] **Step 1: Write the failing test**

```ts
import { expect, test } from "vitest";
import { txnIdentity, identitySetOf, sigDigestOf } from "./txn-identity.js";

const clear  = JSON.stringify({ agent: "julian", range: "1-914", seq: 2, tv: 2, sig: "sig-a", ops: [], meta: {} });
const sealed = JSON.stringify({ agent: "claude", range: "0-87", seq: 93, tv: 2, epoch: "julian.0.json", sig: "sig-b", enc: "…" });
const f = (name: string, json: string) => ({ name, json });

test("identity is agent and range, and a sealed envelope needs no unsealing", () => {
  expect(txnIdentity(clear)).toBe("julian:1-914");
  expect(txnIdentity(sealed)).toBe("claude:0-87");
});

test("a set of identities is order-independent", () => {
  const a = f("julian.5-7.json", clear), b = f("claude.0-87.json", sealed);
  expect(identitySetOf([a, b])).toEqual(identitySetOf([b, a]));
});

test("the digest is order-independent but byte-sensitive", () => {
  const a = f("a.json", clear), b = f("b.json", sealed);
  expect(sigDigestOf([a, b])).toBe(sigDigestOf([b, a]));
  const tampered = f("a.json", JSON.stringify({ ...JSON.parse(clear), sig: "sig-z" }));
  expect(sigDigestOf([tampered, b])).not.toBe(sigDigestOf([a, b]));
});

test("an envelope missing agent, range or sig throws rather than inventing a name", () => {
  expect(() => txnIdentity(JSON.stringify({ agent: "julian" }))).toThrow(/range/);
  expect(() => txnIdentity(JSON.stringify({ range: "0" }))).toThrow(/agent/);
  expect(() => sigDigestOf([f("x", JSON.stringify({ agent: "a", range: "0" }))])).toThrow(/sig/);
});
```

- [ ] **Step 2: Run and watch it fail** — `npx vitest run packages/collaboration/src/txn-identity.test.ts`. Expected: module not found.

- [ ] **Step 3: Implement**

```ts
import { createHash } from "node:crypto";
import type { TxnFile } from "./doc-dir.js";

/**
 * A transaction's NAME, independent of the file carrying it.
 *
 * Filenames are not names: `julian.10-12.json` sorts before `julian.5-7.json`, so any ordering or
 * high-water comparison over them is wrong (row 171). And when segments land (row 107) one file may
 * hold many transactions, at which point filenames stop being one-to-one with transactions at all.
 * `{agent, range}` is stable across both and sits in the clear on a sealed envelope.
 */
export const txnIdentity = (json: string): string => {
  const env = JSON.parse(json) as { agent?: unknown; range?: unknown };
  if (typeof env.agent !== "string") throw new Error("transaction envelope has no agent; cannot name it");
  if (typeof env.range !== "string") throw new Error("transaction envelope has no range; cannot name it");
  return `${env.agent}:${env.range}`;
};

export const identitySetOf = (txns: readonly TxnFile[]): Set<string> =>
  new Set(txns.map((t) => txnIdentity(t.json)));

/**
 * A fingerprint of a SET of transactions, determined by their bytes.
 *
 * Identity cannot detect disagreement: a file whose content changed while its `{agent, range}` did
 * not would be excluded from a snapshot's tail by identity and never read. `sig` is in the clear on
 * every envelope and covers content, so this is byte-sensitive without unsealing. Sorted by
 * identity so the digest does not depend on directory order.
 */
export const sigDigestOf = (txns: readonly TxnFile[]): string => {
  const rows = txns.map((t) => {
    const env = JSON.parse(t.json) as { sig?: unknown };
    if (typeof env.sig !== "string") throw new Error(`transaction ${txnIdentity(t.json)} has no sig; cannot fingerprint it`);
    return `${txnIdentity(t.json)} ${env.sig}`;
  }).sort();
  return createHash("sha256").update(rows.join("")).digest("hex");
};
```

- [ ] **Step 4: Run and watch it pass.**

- [ ] **Step 5: Prove it on a real record — RECURSING.** Count files vs identities on the largest
  records and **put both numbers in the commit message** — equal today (one txn per file), diverging
  when segments land, which is the point. **Use `listTxnFiles` or recurse explicitly.** A flat
  `readdirSync(dir + "/txns")` misses every namespaced seat's nested directory and its
  "identities equal files" check then passes trivially on the files it happens to see. The first
  version of this probe did exactly that.

- [ ] **Step 6: Commit**

```bash
git add packages/collaboration/src/txn-identity.ts packages/collaboration/src/txn-identity.test.ts
git commit -m "feat(collaboration): name a transaction by agent and range, and fingerprint a set by sig"
```

---

### Task 3: Build and apply a snapshot — pure, no IO — **REVIVE on `cc/snapshot-core`**

The code exists at `dfc117a3`, committed BLOCKED when the design looked broken. It was not: the
experiment that condemned it sliced a filename-ordered list. **Keep that commit in the branch's
history as the record of why**, and revive on top of it with four changes:

- [ ] `epochTips` (sorted tip set from `epochsOf`), not a single `epoch`. `EpochView` has no
      `current`; a record can stand on several tips at once.
- [ ] **Refuse an incomplete replay.** Non-empty `sealedAbsent` → `null`. Absorbing an identity
      whose content was never applied is invisible to every later check, digest included.
      Generalise it: refuse when the replay failed to resolve anything, for any reason.
- [ ] **Digest over the absorbed transactions' BYTES**, never over a serialized document — a full
      replay's encoding is order-dependent even when its document is not.
- [ ] **The high-key rule.** Record the highest causal key absorbed. On open, any transaction not
      in the absorbed set that sorts BELOW that key drops the snapshot and forces a full replay.
      That is the Store's own rewind, persisted.
- [ ] Equivalence asserted with **`sameDocument`**, at every causal cut, on the Task 0 fixtures.
      Never `serialize(a) === serialize(b)` — that is row 173's gate, not this one.

### Task 3, step 0: One causal comparator

**Contract line 7 is the reason in one sentence: whatever builds a snapshot and whatever replays a
log must produce the same document, and they cannot if each owns its own idea of order.**

The high-key rule is the Store's own rewind, persisted, so it needs the canonical replay order —
`(seq, agent, first counter)`. Audited 2026-09-25: that order was written **four** times, every
copy private, three of them carrying a comment asserting they matched the others.

| where | state |
|---|---|
| `editor-core/src/store.ts:246` `compareOrder(OrderKey, OrderKey)` | becomes the one definition, exported |
| `collaboration/src/doc-dir.ts:31` `orderKey(Loaded, Loaded)` + its private `fromCounter` | deleted |
| `newsprint/web/main.ts:329` `compareOrder({json}, {json})` | deleted |
| a fifth, about to be written inside `snapshot.ts` | never written |

**Where it lives is decided by dependency direction, not by who needed it first.** The Store never
invents a clock — it files what the caller stamps — so the comparator over `OrderKey` is the
lowest layer that can own it. `collaboration` gets the one adapter, `orderKeyOf(envelope) →
OrderKey`, through its barrel; `doc-dir`, `snapshot` and `main` all call the pair.

**The copies are deleted, not tested against each other.** A test that N copies agree is a test
that gets skipped the day the N+1th is written.

- [ ] **Step 0.1:** Export `compareOrder` from `editor-core` (store.ts and the barrel).
- [ ] **Step 0.2:** Add `orderKeyOf` to `collaboration/src/txn-identity.ts`, using the `rangeStart`
      that `txn-io.ts` already exports — never a fourth private `fromCounter`.
- [ ] **Step 0.3:** Delete the copies in `doc-dir.ts` and `main.ts`; both call the pair.
- [ ] **Step 0.4:** Typecheck, then full suites compared to `main` BY NAME. This step changes the
      replay order's definition for every reader in the repo; equal failure counts with different
      names is the regression it could cause.

---

### Task 3 (original brief): Build and apply a snapshot — pure, no IO

**Files:**
- Create: `tools/zettel-cli/src/snapshot.ts`
- Test: `tools/zettel-cli/test/snapshot.test.ts`

**Interfaces:**
- Consumes: `txnIdentity`, `identitySetOf`, `sigDigestOf` (Task 2); `replayRecord` → `{doc, cls, sealedAbsent}`; `serialize`; `readDir`; `classifyRecord` + `epochsOf`.

**A snapshot's base is document state, and is NOT a drop-in for `base.json`.** `buildSnapshot` and `tailOf` stand as written, but nothing may replay a tail against `snap.baseJson` through `replayRecord` — that validates the chain from the founding self-grant, which lives in the transactions, so a tail-only replay withholds everything. Proven on six real records (`dfc117a3`). **Task 3½ builds the apply entry point this needs; Task 3 is not finished until it lands.**
- Produces:
  - `type Snapshot = { readonly version: 1; readonly baseJson: string; readonly absorbed: readonly string[]; readonly digest: string; readonly epochTips: readonly string[] | null }`
  - `buildSnapshot(baseJson, txns, subject, opts?): Snapshot | null`
  - `tailOf(snapshot, txns): TxnFile[]`
  - `absorbedOnDisk(snapshot, txns): TxnFile[]` — the files whose identities the snapshot claims, for digest re-verification by Task 5.

**Two refusals this type carries, both from review:**

**A snapshot is never built from an incomplete replay (Pin 3).** `replayRecord` returns `sealedAbsent`. A reader lacking an epoch key would absorb the *identities* of transactions whose content it never applied; a later reader holding the key trusts the set, skips them, and gets a document missing edits — **with no disagreement to detect, because identity and digest both match**. This is the one failure the "log wins" fallback cannot catch, so it is refused at build time: non-empty `sealedAbsent` → `null`.

**The epoch is a TIP SET, not a value (Pin 6, corrected at implementation).** The plan first wrote `epoch: string | null` and guessed `epochsOf(...).current`. **There is no `current`.** `EpochView` exposes `tips: readonly string[]` — "sorted by name" — because epochs form a DAG and a record can legitimately stand on several at once; `zettel read` prints them as `tips: …` for exactly this reason. So a snapshot records `epochTips`, the sorted tip set, and is invalid the moment that set differs. A record with no epoch fold at all (unsigned, or not sealed) records `null`. Read `packages/collaboration/src/epochs.ts` — `EpochView` also carries `tainted`, which a later task may need and this one deliberately does not use.

- [ ] **Step 1: Write the failing tests**

```ts
test("snapshot plus tail equals full replay", () => {
  const { baseJson, txns } = readDir(rec);
  const full = replayRecord(baseJson, txns, rec).doc;
  // A CAUSAL prefix, never a slice of readDir. `readDir` is filename-ordered, and a filename
  // prefix is not a causal one -- slicing it is the flaw that condemned dfc117a3's experiment.
  const snap = buildSnapshot(baseJson, causalPrefix(txns, 3), rec)!;
  // VALIDATE OVER THE LOG, APPLY THE TAIL. `replayRecord(snap.baseJson, tail, ...)` would
  // classify the TAIL, find no founding self-grant, and withhold everything -- the 827-withheld
  // failure, written into its own proof. `applyFrom` is what Task 3.5 landed for this.
  const cls = classifyRecord(txns);
  const viaSnapshot = applyFrom(snap.baseJson, tailOf(snap, txns), cls, txns, rec).doc;
  // `sameDocument`, never serialized bytes: a full replay's encoding is order-dependent even
  // when its document is not. Bytes are row 173's gate, not this one.
  assert.equal(sameDocument(viaSnapshot, full), null);
});

test("a name-order prefix that is not a causal prefix is refused, not snapshotted", () => {
  // The negative twin of the test above. Filename order and causal order diverge the moment a
  // second seat writes, so a set that LOOKS like a prefix by name may absorb an effect whose
  // cause it does not carry. buildSnapshot must refuse it rather than produce a base that is
  // missing a cause -- which no later digest or identity check can see.
  const { baseJson, txns } = readDir(twoSeatRec);
  const byName = [...txns].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 3);
  assert.notDeepEqual(byName.map(t => t.name), causalPrefix(txns, 3).map(t => t.name),
    "fixture must really have name order diverging from causal order, or this proves nothing");
  assert.equal(buildSnapshot(baseJson, byName, twoSeatRec), null);
});

test("the tail is chosen by identity, not filename order", () => {
  const txns = [file("julian.5-7.json"), file("julian.10-12.json")];
  const snap = buildSnapshot(baseJson, [txns[0]!], rec)!;
  assert.deepEqual(tailOf(snap, txns).map((t) => t.name), ["julian.10-12.json"]);
});

test("an empty absorbed set is a full replay", () => {
  const snap = buildSnapshot(baseJson, [], rec)!;
  assert.equal(tailOf(snap, txns).length, txns.length);
});

test("a replay that could not open every sealed transaction builds NO snapshot", () => {
  // No key: replayRecord reports sealedAbsent, so the identities are known and the content is not.
  // Absorbing them would be undetectable later -- identity and digest would both match.
  assert.equal(buildSnapshot(sealedBase, sealedTxns, rec, { /* no keysRoot */ }), null);
});

test("epoch is the record's fold, not the newest envelope's field", () => {
  // A rotation with no write after it: the newest transaction still names the OLD epoch.
  const snap = buildSnapshot(baseJson, txnsWithRotationButNoWriteAfter, rec)!;
  assert.deepEqual(snap.epochTips, [...epochsOf(classifyRecord(txnsWithRotationButNoWriteAfter), txnsWithRotationButNoWriteAfter).tips].sort());
});
```

> **Corrected 2026-09-24 by reading the source, as this note instructed.** `epochsOf` returns an `EpochView` whose epoch state is `tips: readonly string[]`, not a single `current`. The guess was wrong in kind, not just in spelling — which is why the plan told its implementer to read rather than trust it.

- [ ] **Step 2: Run and watch them fail.**

- [ ] **Step 3: Implement**

```ts
export interface Snapshot {
  readonly version: 1;
  readonly baseJson: string;
  readonly absorbed: readonly string[];
  readonly digest: string;
  readonly epoch: string | null;
}

export const buildSnapshot = (
  baseJson: string, txns: readonly TxnFile[], subject: string, opts: ReadOpts = {},
): Snapshot | null => {
  const { doc, cls, sealedAbsent } = replayRecord(baseJson, txns, subject, opts);
  // PIN 3. See the note above this task: absorbing an identity whose content was never applied is
  // undetectable downstream, so it is refused here rather than cached.
  if (sealedAbsent.length > 0) return null;
  return {
    version: 1,
    baseJson: serialize(doc),
    absorbed: [...identitySetOf(txns)].sort(),
    digest: sigDigestOf(txns),
    epochTips: epochTipsOf(cls, txns),
  };
};

/** Every transaction the snapshot did NOT absorb. Set membership, never a name comparison. */
export const tailOf = (snapshot: Snapshot, txns: readonly TxnFile[]): TxnFile[] => {
  const absorbed = new Set(snapshot.absorbed);
  return txns.filter((t) => !absorbed.has(txnIdentity(t.json)));
};

/** The files on disk whose identities the snapshot claims — what Task 5 re-digests. */
export const absorbedOnDisk = (snapshot: Snapshot, txns: readonly TxnFile[]): TxnFile[] => {
  const absorbed = new Set(snapshot.absorbed);
  return txns.filter((t) => absorbed.has(txnIdentity(t.json)));
};
```

- [ ] **Step 4: Run and watch them pass.**

- [ ] **Step 5: Prove the round-trip on the largest real record.** Byte-identical documents. **If it differs, stop** — a snapshot that cannot reproduce the log is the one failure this design cannot absorb.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/snapshot.ts tools/zettel-cli/test/snapshot.test.ts
git commit -m "feat(cli): build a snapshot, refuse an incomplete one, derive its tail by identity"
```

---

### Task 3½: Split validation from application in `read-record`

**Ruled 2026-09-24:** validate over the log, apply only the tail. A snapshot never carries chain
material, because that would make it a second source of truth for who may write — the one thing
"log wins on disagreement" cannot check without redoing the work it exists to skip.

**Gate already measured (spec § "The gate this ruling was conditional on"):** apply is 63.2% /
74.0% / 82.9% of a cold open on Colophon Roadmap / Guru Board / meki, and its share grows with
record size. Shortening application alone delivers the win, so **no separate memo of the
classification result is to be built.**

**TWO FILES, NOT ONE — my first estimate was wrong and reading corrected it.** `loadDoc`
(`packages/collaboration/src/doc-dir.ts`) calls `classifyRecord(txns)` on its **own first line**,
so a split confined to `read-record.ts` changes nothing: the tail-only classification happens
inside `loadDoc`. It is still small — **6 non-test call sites, exactly one production reader**
(`read-record.ts:93`), the rest e2e and bench.

**Files:**
- Modify: `packages/collaboration/src/doc-dir.ts` (`loadDoc` gains an OPTIONAL pre-computed
  classification, defaulting to `classifyRecord(txns)` so every existing caller is unchanged)
- Modify: `tools/zettel-cli/src/read-record.ts:73` (`replayRecord`)
- Modify: `tools/zettel-cli/test/read-record.test.ts` — **extend the structural fence**
- Test: the existing `tools/zettel-cli/test/read-record.test.ts` is the regression suite — every
  current test of `replayRecord` gates this change for free.

**The fence stays, and grows a second gate.** `read-record.test.ts` already forbids the token
`loadDoc(` anywhere in `src/` but the one reader — which is why `links-verb.ts` names its injected
member `docAt` rather than shadow a banned word. Copy that gate for the new parameter: the
pre-computed classification may be passed from `read-record.ts` and nowhere else, so nobody later
hands `loadDoc` a classification computed somewhere it cannot vouch for. A cached classification
arriving from an unvouched caller is the "second source of truth for who may write" this whole
ruling exists to prevent, one call site at a time.

**Interfaces:**
- Produces: `applyFrom(baseState, tail, cls, opts) => { doc, sealedAbsent }`, and `replayRecord`
  **reimplemented as the composition** `classifyRecord(all) → applyFrom(...)`, so no other call
  site moves. Blast radius is one file.

- [ ] **Step 1: Prove the equivalence before changing anything.** Write a test asserting
  `replayRecord(base, txns, dir)` and `applyFrom(base, txns, classifyRecord(txns))` produce
  byte-identical documents. It cannot pass yet; `applyFrom` does not exist.
- [ ] **Step 2: Extract `applyFrom`** from `replayRecord`'s body, taking a pre-computed `cls`
  instead of computing one. `unsealerFrom` already accepts a pre-computed `cls` for exactly this
  reason ("must not pay for a second fold"), so the seam exists.
- [ ] **Step 3: Reimplement `replayRecord` as the composition.** Run the whole
  `tools/zettel-cli` suite and compare failing test NAMES against main.
- [ ] **Step 4: Prove it on all six real records.** `classify ∘ apply` ≡ `replayRecord`, byte for
  byte, on Colophon Roadmap, Guru Board, meki, Rafyo board, Nik demo and Testing things. **This is
  the gate that `dfc117a3` failed.** If any record differs, stop.
- [ ] **Step 5: Re-measure the three phases** — parse / verify-and-classify / apply on Colophon
  Roadmap — now that the split makes them separable through the real API rather than by a probe
  calling `readDir`, `classifyRecord` and `loadDoc` by hand. The probe's numbers (63.2% / 74.0% /
  82.9% apply) are in the spec; this step is the confirmation, and a material disagreement between
  the two is itself a finding.
- [ ] **Step 6: Commit.** No version bump — nothing user-visible changes.

### Task 4: Where a snapshot lives, and its regime

**RULED 2026-09-24 — `applyFrom` KEEPS ITS BYTES SIGNATURE. The store hands it UNSEALED BASE
BYTES, not a `Doc`.** The earlier "takes a `Doc`" ruling was made while a new state form was
expected and the store would own bytes-to-state for it. That premise is gone — `serialize` is the
base — and a ruling whose reason has gone goes with it. Bytes-in keeps a merged interface merged,
keeps the sealed-refusal test in `apply-split.test.ts` meaning what it says, and costs one
deserialize per open: ~5% against a 63–83% prize. It also makes a snapshot's base literally the
shape of `base.json`, which is what the sealing constraint below is saying anyway.

**THE SEAL IS BOUND TO THE FILENAME, NOT THE PATH.** `sealBase` calls
`sealContent({ …, fileName: BASE_FILE_NAME })`, so a snapshot's sealed state must be sealed AND
unsealed under the literal name `base.json`, however it is stored.

**Corrected 2026-09-25, measured rather than reasoned.** This first said a mis-named seal "decrypts
to nothing, silently". It does not. `fileName` goes into BOTH the HKDF key derivation
(`contentSubkey`) and the GCM additional data (`contentAad`), so the wrong name fails
authentication and `unsealContent` **THROWS** — probed directly: `Unsupported state or unable to
authenticate data`. `unsealBaseCached` then propagates it on purpose ("a base that fails to unseal
in a way its own type can't express is a defect worth a hard stop, not a quarantine").

The constraint stands; its reason changes, and so does the test. The danger is not a base that
reads empty — it is a THROW on every open of a sealed record, survivable only because the reader
(Task 5) catches anything on the snapshot path and falls back to the log. Getting the name right in
the store is what stops the cache from making a readable record look broken.

- [ ] Name it in the store as a constant with a comment saying why: *the ciphertext is bound to
      the filename it will be read as, not the path it lives at.*
- [ ] **Tripwire test:** seal under the snapshot's own path and prove the unseal THROWS an
      authentication failure — not that it returns empty. A future refactor that "corrects" the
      name to match the path then fails this test instead of breaking every sealed record's open.
- [ ] Do NOT touch the sealing primitive. One pin, not a second.

### Task 4 (original brief): Where a snapshot lives, and its regime

**Files:**
- Create: `tools/zettel-cli/src/snapshot-store.ts`
- Test: `tools/zettel-cli/test/snapshot-store.test.ts`

**Interfaces:**
- Consumes: `Snapshot` (Task 3); `sealForWriter` and the base-sealing path.
- Produces: `snapshotPathFor(recordDir, stateRoot)`, `readSnapshot(recordDir, stateRoot, opts): Snapshot | null`, `writeSnapshot(recordDir, stateRoot, snap, cls, opts): void`, `dropSnapshot(recordDir, stateRoot): void`.

**Read first, then correct this task in place if the signatures differ:** `packages/collaboration/src/doc-dir.ts` (`unsealBase`, `unsealBaseCached`), `tools/zettel-cli/src/identity-door.ts:198` (`sealForWriter`), `tools/zettel-cli/src/epoch-keys.ts`.

**For a sealed record, `base.json` is itself sealed (Pin 6).** So the snapshot's `baseJson` is a **sealed base envelope under the current epoch**, produced by the *base* sealing primitive — not the transaction one. Get that right and `replayRecord` consumes a snapshot's base exactly as it consumes a record's, with no new unseal path.

- [ ] **Step 1: Write the failing tests — location first; it is a property of the record format**

```ts
test("a snapshot is never written inside the record directory", () => {
  writeSnapshot(recordDir, stateRoot, snap, clearCls);
  assert.deepEqual(listAll(recordDir).filter((f) => f.includes("snapshot")), []);
  assert.ok(snapshotPathFor(recordDir, stateRoot).startsWith(stateRoot));
});

test("a sealed record's snapshot is not readable as plaintext on disk", () => {
  writeSnapshot(recordDir, stateRoot, sealedSnap, sealedCls, { keysRoot });
  const bytes = readFileSync(snapshotPathFor(recordDir, stateRoot), "utf8");
  assert.ok(!bytes.includes(knownPlaintextFromTheRecord));
});

test("an epoch change invalidates the snapshot", () => {
  // `epochTips`, a sorted tip SET -- not `epoch`. Same stale field as Task 6's sabotage; see the
  // audit table. Setting `epoch` leaves epochTips valid and the test proves nothing.
  writeSnapshot(recordDir, stateRoot, { ...sealedSnap, epochTips: [oldEpoch] }, sealedCls, { keysRoot });
  assert.equal(readSnapshot(recordDir, stateRoot, { epochTips: [newEpoch], keysRoot }), null);
});

test("readSnapshot returns null rather than throwing on rubbish", () => {
  writeFileSync(snapshotPathFor(recordDir, stateRoot), "{not json");
  assert.equal(readSnapshot(recordDir, stateRoot, {}), null);
});

test("dropping a snapshot alters nothing about the record", () => {
  const before = listAll(recordDir);
  dropSnapshot(recordDir, stateRoot);
  assert.deepEqual(listAll(recordDir), before);
});
```

- [ ] **Step 2: Run and watch them fail.**
- [ ] **Step 3: Implement.** A clear record's snapshot is plain JSON. A sealed record's is sealed under the current epoch by the base primitive. `readSnapshot` returns `null` — never throws — when the file is absent, unparseable, `version !== 1`, or its `epochTips` differ as a SET from what `epochsOf(...).tips` reports now.
- [ ] **Step 4: Run and watch them pass.**
- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/src/snapshot-store.ts tools/zettel-cli/test/snapshot-store.test.ts
git commit -m "feat(cli): store a snapshot outside the record, under the record's own regime"
```

---

### Task 5: The reader (Pin 5)

**THE CACHE MAY NEVER MAKE A RECORD LESS OPENABLE THAN IT WAS WITHOUT ONE.** Any throw anywhere on
the snapshot path — reading it, digesting it, `lateArrival`, applying the tail — is caught by the
reader and answered the same way: **drop the snapshot, replay the full log, and say why in words.**
A snapshot is a derived cache; the one thing it must never do is turn a readable record into an
error.

**Two kinds of throw, and the reason must tell them apart.** Most name a defect in the CACHE
(stale, corrupt, unreadable) and the right response is silent repair — drop and rebuild. But
`lateArrival`'s equality throw names a defect in the **LOG**: two transactions from one agent at
one `seq` and one start counter is a double-sold counter, the shape the reload fix closed, and the
full replay meets it too wherever `insertSorted` puts equal keys. Dropping the snapshot does not
fix that and rebuilding will meet it again, so the reason must say plainly *"two transactions share
a causal key; the record's log has a counter collision"* — a sentence that gets the record FILED
rather than the read RETRIED.

- [ ] **Step 5.x: the collision test.** A colliding pair on disk; `openRecord` returns **the log's
      document** (not an error), the snapshot file is **gone**, and the reported reason **names the
      collision**. Sits beside Task 3's ten: Task 3 proves the primitive refuses, this proves the
      reader survives the refusal.

The previous revision called `openRecord` in every fallback test and claimed to add no production behaviour. Something has to consult the store, verify, choose, and drop on failure. This is it.

**Files:**
- Create: `tools/zettel-cli/src/open-record.ts`
- Test: `tools/zettel-cli/test/open-record.test.ts`

**Interfaces:**
- Consumes: `readDir`; `readSnapshot`/`dropSnapshot` (Task 4); `tailOf`/`absorbedOnDisk` (Task 3); `sigDigestOf` (Task 2); `replayRecord`.
- Produces: `openRecord(recordDir, stateRoot, opts?): { doc: Doc; usedSnapshot: boolean }`.

`usedSnapshot` is returned so tests can assert **which path ran**, not merely that the answer was right. A fallback test that cannot tell the two apart passes when the snapshot is silently never used, which would hide the whole feature failing closed.

- [ ] **Step 1: Write the failing test**

```ts
test("a good snapshot is used, and the document matches a full replay", () => {
  writeSnapshot(recordDir, stateRoot, goodSnap, cls, opts);
  const out = openRecord(recordDir, stateRoot, opts);
  assert.equal(out.usedSnapshot, true);
  assert.equal(sameDocument(out.doc, replayRecord(baseJson, txns, recordDir, opts).doc), null);
});

test("a digest mismatch drops the snapshot and falls back", () => {
  writeSnapshot(recordDir, stateRoot, { ...goodSnap, digest: "0".repeat(64) }, cls, opts);
  const out = openRecord(recordDir, stateRoot, opts);
  assert.equal(out.usedSnapshot, false);
  assert.equal(existsSync(snapshotPathFor(recordDir, stateRoot)), false);
  assert.equal(sameDocument(out.doc, replayRecord(baseJson, txns, recordDir, opts).doc), null);
});
```

- [ ] **Step 2: Run and watch them fail.**

- [ ] **Step 3: Implement**

```ts
export const openRecord = (
  recordDir: string, stateRoot: string, opts: ReadOpts = {},
): { readonly doc: Doc; readonly usedSnapshot: boolean } => {
  const { baseJson, txns } = readDir(recordDir);
  const full = () => ({ doc: replayRecord(baseJson, txns, recordDir, opts).doc, usedSnapshot: false });

  const snap = readSnapshot(recordDir, stateRoot, opts);
  if (snap === null) return full();

  // EVERY CLAIM THE SNAPSHOT MAKES IS CHECKED AGAINST DISK BEFORE ANY OF IT IS TRUSTED.
  const claimed = absorbedOnDisk(snap, txns);
  // Stale set: it names identities that are not on disk any more.
  if (claimed.length !== snap.absorbed.length) { dropSnapshot(recordDir, stateRoot); return full(); }
  // Disagreement: the identities match but the bytes do not. The log wins (Pin 4).
  if (sigDigestOf(claimed) !== snap.digest) { dropSnapshot(recordDir, stateRoot); return full(); }

  try {
    // VALIDATE OVER THE LOG, APPLY THE TAIL. `replayRecord(snap.baseJson, tail, ...)` classifies
    // the TAIL, finds no founding self-grant and withholds every transaction -- and it does so
    // WITHOUT THROWING, so the catch below never fires and this returns a WRONG DOCUMENT under
    // `usedSnapshot: true`. The one failure this whole design must not have.
    const cls = classifyRecord(txns);
    return { doc: applyFrom(snap.baseJson, tailOf(snap, txns), cls, txns, recordDir, opts).doc, usedSnapshot: true };
  } catch {
    // A snapshot that cannot be replayed from is a broken cache, never a broken record.
    dropSnapshot(recordDir, stateRoot);
    return full();
  }
};
```

- [ ] **Step 4: Run and watch them pass.**
- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/src/open-record.ts tools/zettel-cli/test/open-record.test.ts
git commit -m "feat(cli): open a record through a verified snapshot, falling back to the log"
```

---

### Task 6: The fallback suite — the whole safety story

Proves what Tasks 3–5 claim. A separate task because a reviewer should be able to reject the proof while accepting the mechanism.

**Files:** modify `tools/zettel-cli/test/open-record.test.ts`

- [ ] **Step 1: Write all six, each asserting BOTH the document and which path ran**

```ts
const mustFallBack = {
  absent:      () => dropSnapshot(recordDir, stateRoot),
  corrupt:     () => writeFileSync(snapshotPathFor(recordDir, stateRoot), "{not json"),
  wrongVersion:() => writeFileSync(snapshotPathFor(recordDir, stateRoot), JSON.stringify({ ...goodSnap, version: 2 })),
  staleSet:    () => writeSnapshot(recordDir, stateRoot, { ...goodSnap, absorbed: ["nobody:0-0"] }, cls, opts),
  // `epochTips`, NOT `epoch`: Task 3 made it a sorted tip SET, because a record can stand on
  // several at once. `{ ...goodSnap, epoch: … }` sets a field that does not exist, leaves
  // epochTips valid, and the case passes while proving nothing.
  epochMoved:  () => writeSnapshot(recordDir, stateRoot, { ...goodSnap, epochTips: [retiredEpoch] }, cls, opts),
};

for (const [name, sabotage] of Object.entries(mustFallBack)) {
  test(`${name}: falls back, and still produces the log's document`, () => {
    sabotage();
    const out = openRecord(recordDir, stateRoot, opts);
    assert.equal(out.usedSnapshot, false, "must NOT have trusted the snapshot");
    assert.equal(sameDocument(out.doc, replayRecord(baseJson, txns, recordDir, opts).doc), null);
  });
}

test("disagreement: identity is in the absorbed set, bytes differ, digest mismatch, log wins", () => {
  writeSnapshot(recordDir, stateRoot, goodSnap, cls, opts);
  const txnCountBefore = listAll(join(recordDir, "txns")).length;
  // Same {agent, range}, different content -- invisible to identity, caught by the sig digest.
  writeFileSync(join(recordDir, "txns", "julian.1-914.json"), differentBytesSameIdentity);
  const out = openRecord(recordDir, stateRoot, opts);
  assert.equal(out.usedSnapshot, false);
  assert.equal(existsSync(snapshotPathFor(recordDir, stateRoot)), false);
  assert.equal(listAll(join(recordDir, "txns")).length, txnCountBefore); // nothing removed
  assert.equal(sameDocument(out.doc, replayRecord(...readDirTuple(recordDir), recordDir, opts).doc), null);
});
```

- [ ] **Step 2: Run each case one at a time.** Do not batch. Read every failure and confirm it fails because of the sabotage, not a broken fixture — a fallback test that passes for the wrong reason is worse than none, which is exactly how the previous revision of this plan claimed a disagreement test it had no mechanism for.

- [ ] **Step 3: Commit**

```bash
git add tools/zettel-cli/test/open-record.test.ts
git commit -m "test(cli): prove every snapshot fallback, including disagreement"
```

---

## Order

Task 1 is independent and merges whenever Julian says. Then **Task 0 → Task 3½ → re-run Tasks 2
and 3 against the signed fixtures** before anything downstream moves. Tasks 2 and 3 are already
written and green against an unsigned fixture; that is exactly the evidence that does not count.

## Status — tasks 1–6 MERGED 2026-09-25 (`5862e03d`), and NOT WIRED

`openRecord` has no production consumer. Nothing user-visible changed and there is no version
bump. Verify that with `grep -rln open-record tools packages apps`, never with this document's
checkboxes.

## Question 2 — RULED 2026-09-25: the rebuild trigger

**After any successful open whose tail exceeded N transactions — including a full replay with no
snapshot, where the tail is the whole log — the reader writes a fresh snapshot.**

Not wall-clock age: a record nobody writes to never needs rebuilding. Not explicit-only either,
because nobody runs maintenance verbs and the prize would sit unclaimed.

- **It can run synchronously.** The cost is one `serialize` of the document the reader already
  holds, plus the identity set and the digest — no second replay — so it does not lengthen the open
  it just finished.
- **N is MEASURED, not chosen.** Time tail-apply per transaction across the six real records and
  set N where rebuilding costs less than the apply it saves. The provisional guess is **64 and is
  meant to be replaced**; a number nobody measured is the thing this plan has been wrong about
  before.
- **Concurrency is a non-issue.** Write atomically (temp file + rename); two readers building at
  once both build something correct, and the digest guards either.
- `zettel maintain` keeps the explicit build for anyone who wants one.
- **"Reading writes nothing" is untouched.** That rule is about the record and the attention
  ledger. A deletable cache in the state root is neither.

## Question 1 — still open, and it needs two FACTS, not more reasoning

Both are cheap, and one has been owed for a while:

1. **Does the browser verify signatures itself, or does it already trust its host's `/doc`
   entirely?**
2. **Who unseals sealed content for the browser** — the host, over loopback, or a webview holding
   keys?

They decide the shape, and neither can be reasoned around:

- *Host unseals, browser does not verify* → the browser already trusts the host completely, so
  `/doc` may carry an optional snapshot base plus absorbed set that the browser applies through the
  same pure core. Every byte at rest stays host-side under the record's regime; nothing crosses
  that was not already crossing.
- *Browser verifies or unseals for itself* → a snapshot cannot ship without shipping trust, and a
  browser-local snapshot is ruled out for sealed records by Task 4's property: no plaintext of
  sealed content at rest, and the webview holds no key to seal with.

## Next slice — Phase A, host-side, blocked by NEITHER question

`openRecord` becomes the path `read-record.ts` takes. The host-side readers — `zettel read`,
`zettel_read` over MCP, every agent's every turn — are where apply's 63–83% share was measured and where most
of the traffic is, and `openRecord` slots underneath without touching the wire. With it: the
rebuild trigger above, N measured, and a receipt giving cold-open times before and after on all six
records. The browser waits on its two facts.

## Self-review

- **Spec coverage:** contract lines 1–4, 6, 7 → Tasks 2, 3, 5, 6. Line 5 (regime) → Task 4. Cursor rule → Task 1. Wire → gated by the spec's own open question.
- **Type consistency:** `Snapshot` carries `{version, baseJson, absorbed, digest, epoch}` in every task that touches it; `tailOf`/`absorbedOnDisk` take the snapshot first everywhere; `TxnFile` means `doc-dir.ts:15` throughout.
- **A module is not done until something outside its own test file imports it.** Task 2 passed its
  own tests and was not exported from the package barrel; Task 3 found it. Every task that creates
  a module names its first external consumer.
- **Fixtures are signed.** Tasks 3, 3½, 4, 5 and 6 build records with `zettel init` **plus at least
  one grant**. The first implementation passed nine tests on an unsigned fixture while being wrong
  on all six real records: unsigned is the exception, and the exception hid the defect.
- **Known soft spots, named rather than invented:** `epochsOf`'s return shape (Task 3 step 1 marks the one line to correct), and the base-sealing signature (Task 4's read-first list). Both instruct the implementer to read the source and fix this plan in place.
