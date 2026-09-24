# Change awareness, slice 1 — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The shelf says what moved — a ring for a record this device has never opened, the
changer's disc and the time for one that changed, sections from `shelf.zettel` that collapse —
with every mark derived from the attention ledger the device already keeps.

**Architecture:** The CLI gains one scan (`scanChanges`) that walks a record's transactions,
classifies each as body/title or margin, and caps the result; the sweeper calls it and
`/.shelf/state` publishes the result as `activity`. The browser never gets a "new" or "changed"
flag from the server: `zoom/record-marks.ts` projects the published files against the read files
in IndexedDB (`attention-persistence.ts`) and the shelf renders that projection. Reading writes
nothing.

**Tech Stack:** TypeScript, Node's `node --test` (CLI), vitest (web), Playwright (e2e), Preact-free
imperative DOM in `.shell/zoom/`, IndexedDB.

**Spec:** `docs/superpowers/specs/2026-09-18-change-awareness-design.md`

## Global Constraints

- **ONE LEDGER.** No second store of "what I have seen". The only durable read state is
  `attention-persistence.ts` (IndexedDB, scope `[record, reader]`). Collapse state is a
  preference and may use localStorage (`colophon:sections:v1`).
- **Reading writes nothing to the record.** No transaction is ever written by anything in this plan.
- **The server publishes facts, never conclusions.** `/.shelf/state` must not gain an `unread` or
  `new` variant; `ShelfStateReason` is unchanged. (See `shelf-state.ts`'s header on rule 3 and
  task-board row 94 — the reason that rule was refused is that the server cannot know what a
  reader has seen. That is still true; the projection is the client's.)
- **Absence refuses, never substitutes.** Unreadable record → a reason. Storage unavailable → no
  marks and no count, never "everything is new". Server without `activity` → no marks; never fall
  back to `active` times.
- **The cap is one constant shared with row 170** (`zettel_read {since}`): `CHANGE_SCAN_CAP = 50`,
  and `truncated` means "older changes exist" in both callers.
- **Identity hues never mean state** (spec decision 6). A disc says *who*; `--obligation` is only
  ever "waiting on you".
- **Version + changelog:** this slice bumps `tools/zettel-cli/package.json` (minor — new wire
  field and new shelf surface) with a `CHANGELOG.md` entry in the same commit.
- **Gates before "done":** `pnpm test`, `pnpm --filter zettel test`, `node scripts/typecheck-all.mjs`
  (the baseline may only shrink), `pnpm test:e2e --project=newsprint`, and a browser check at
  1440px and 768px.

---

### Task 1: `scanChanges` — one scan, shared with row 170

**Files:**
- Create: `tools/zettel-cli/src/change-scan.ts`
- Test: `tools/zettel-cli/test/change-scan.test.ts`

**Interfaces:**
- Consumes: `readRecord` (`src/read-record.ts`), `TxnFile` (`@zettel/collaboration`),
  `txnFromJson` (`@zettel/collaboration`), `readThreads` (`@zettel/marginalia`).
- Produces:
  ```ts
  export const CHANGE_SCAN_CAP = 50;
  export interface ScannedEdit { readonly file: string; readonly seat: string; readonly seq: number }
  export interface ChangeScan {
    readonly edits: readonly ScannedEdit[];   // body/title only, oldest → newest, capped
    readonly truncated: boolean;              // older body/title edits exist beyond the cap
    readonly through: number;                 // highest seq seen; row 170's cursor
    readonly retitledBy: string | null;
    readonly createdBy: string;
  }
  export const scanChanges: (
    baseJson: string,
    txns: readonly TxnFile[],
    opts?: { readonly since?: number; readonly keysRoot?: string; readonly dir?: string },
  ) => ChangeScan;
  ```

- [ ] **Step 1: Read the neighbours before writing anything**

Read, in this order, and do not skip: `tools/zettel-cli/src/since.ts` (`readSince` — the existing
seq-based before/after reader, and the shape this scan sits beside), `tools/zettel-cli/src/read-record.ts`
(`readRecord`, `replayRecord`), and `packages/marginalia/src/comments.ts:1329` (the line that
recognises a reply island: `r.kind === "island" && r.islandType === "comment-thread"`).

The classification rule this task implements: **a transaction is margin when every position it
writes lies inside a `comment-thread` island; otherwise it is a body/title edit.** Take the island
set from the record's current document, not from a claim in the transaction's `meta` — `meta.origin`
is written by the writer and this repository does not order or classify on claims.

- [ ] **Step 2: Write the failing test**

```ts
// tools/zettel-cli/test/change-scan.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRecord } from "../src/read-record.ts";
import { CHANGE_SCAN_CAP, scanChanges } from "../src/change-scan.ts";
import { makeRecord } from "./helpers/record.ts"; // see step 3

test("a reply does not count as a change; a paragraph does", () => {
  const dir = mkdtempSync(join(tmpdir(), "change-scan-"));
  const record = makeRecord(dir, [
    { seat: "julian", kind: "heading", text: "Open questions" },
    { seat: "alex", kind: "paragraph", text: "The update installed." },
    { seat: "alex", kind: "reply", on: "Open questions", text: "Are you happy to publish?" },
  ]);
  const { baseJson, txns } = readRecord(record);

  const scan = scanChanges(baseJson, txns);

  assert.equal(scan.createdBy, "julian");
  assert.deepEqual(scan.edits.map((e) => e.seat), ["julian", "alex"]);
  assert.equal(scan.truncated, false);
  assert.equal(scan.retitledBy, null);
});

test("the cap is the shared constant and truncated says older ones exist", () => {
  const dir = mkdtempSync(join(tmpdir(), "change-scan-cap-"));
  const blocks = Array.from({ length: CHANGE_SCAN_CAP + 5 }, (_, i) =>
    ({ seat: "alex", kind: "paragraph" as const, text: `line ${i}` }));
  const record = makeRecord(dir, [{ seat: "julian", kind: "heading", text: "T" }, ...blocks]);
  const { baseJson, txns } = readRecord(record);

  const scan = scanChanges(baseJson, txns);

  assert.equal(scan.edits.length, CHANGE_SCAN_CAP);
  assert.equal(scan.truncated, true);
  // The cap keeps the NEWEST edits: the last one scanned is the last one written.
  assert.equal(scan.edits.at(-1)!.seq, scan.through);
});

test("since returns only what followed the cursor, and through round-trips", () => {
  const dir = mkdtempSync(join(tmpdir(), "change-scan-since-"));
  const record = makeRecord(dir, [
    { seat: "julian", kind: "heading", text: "T" },
    { seat: "alex", kind: "paragraph", text: "one" },
  ]);
  const first = readRecord(record);
  const cursor = scanChanges(first.baseJson, first.txns).through;

  const grown = makeRecord(record, [{ seat: "nik", kind: "paragraph", text: "two" }]);
  const after = readRecord(grown);
  const scan = scanChanges(after.baseJson, after.txns, { since: cursor });

  assert.deepEqual(scan.edits.map((e) => e.seat), ["nik"]);
  assert.ok(scan.through > cursor);
});

test("a title change names its seat", () => {
  const dir = mkdtempSync(join(tmpdir(), "change-scan-title-"));
  const record = makeRecord(dir, [
    { seat: "julian", kind: "heading", text: "Old title" },
    { seat: "nik", kind: "retitle", text: "New title" },
  ]);
  const { baseJson, txns } = readRecord(record);

  assert.equal(scanChanges(baseJson, txns).retitledBy, "nik");
});
```

- [ ] **Step 3: Write the fixture helper**

`tools/zettel-cli/test/helpers/record.ts`. Build records through the same doors the CLI uses, so
the fixture cannot drift from real transactions. Read `tools/zettel-cli/test/` for an existing
record-building helper first (`grep -rln "zettel init\|initRecord\|appendBlock" tools/zettel-cli/test | head`)
and reuse it if one exists; only write a new helper if none does. A `reply` step must go through
marginalia's reply door (`packages/marginalia/src/comments.ts`), never by hand-writing JSON.

- [ ] **Step 4: Run the tests to verify they fail**

Run: `pnpm --filter zettel test`
Expected: FAIL — `Cannot find module '../src/change-scan.ts'`.

- [ ] **Step 5: Implement `scanChanges`**

```ts
// tools/zettel-cli/src/change-scan.ts
import { txnFromJson, type TxnFile } from "@zettel/collaboration";
import { replayRecord, type ReadOpts } from "./read-record.ts";

/** Shared with `zettel_read {since}` (task-board row 170): one cap, one meaning for `truncated`. */
export const CHANGE_SCAN_CAP = 50;

export interface ScannedEdit { readonly file: string; readonly seat: string; readonly seq: number }

export interface ChangeScan {
  readonly edits: readonly ScannedEdit[];
  readonly truncated: boolean;
  readonly through: number;
  readonly retitledBy: string | null;
  readonly createdBy: string;
}
```

Then the body, in this order:

1. Parse every transaction to `{ file, seq, agent, ops }`, skipping unparseable ones silently (the
   replay owns the visible quarantine warning — copy `readSince`'s `try/catch` comment).
2. `through` = highest seq seen.
3. Replay the record once (`replayRecord`) and collect the id set of every `comment-thread`
   island's content, following `comments.ts:1329`'s recognition.
4. A transaction is a body/title edit when at least one op writes a position outside that set.
5. `retitledBy` = the agent of the newest body/title transaction that writes inside the first
   level-one heading's range (`bodyReadings(doc)[0]`), else `null`.
6. `createdBy` = the agent of the lowest-seq transaction.
7. Filter by `since` when given, keep the newest `CHANGE_SCAN_CAP`, set `truncated` when any
   body/title edit was dropped by the cap (not by `since` — a `since` scan is complete by
   construction).

- [ ] **Step 6: Run the tests to verify they pass**

Run: `pnpm --filter zettel test`
Expected: PASS, all four.

- [ ] **Step 7: Prove the classifier is load-bearing**

Comment out the island-set filter (step 5.4) so every transaction counts, and re-run. The first
test must fail on `["julian", "alex"]` vs three seats. Restore the line. Do not delete the line to
test it — comment it out, so the restore is exact (source-text gates strip comments; a deleted
line is retyped from memory).

- [ ] **Step 8: Commit**

```bash
git add tools/zettel-cli/src/change-scan.ts tools/zettel-cli/test/change-scan.test.ts tools/zettel-cli/test/helpers/
git commit -m "feat(cli): scanChanges — body/title transactions, capped, shared with row 170"
```

---

### Task 2: Publish `activity` on `/.shelf/state`

**Files:**
- Modify: `tools/zettel-cli/src/shelf-state-kernel.ts` (types only)
- Modify: `tools/zettel-cli/src/state-sweeper-child.ts:125` (the replay that already loads the record)
- Modify: `tools/zettel-cli/src/state-sweeper.ts` (carry the field through the IPC reply)
- Modify: `tools/newsprint/web/shelf-state.ts` (wire validation)
- Test: `tools/zettel-cli/test/shelf-state.test.ts`, `tools/newsprint/web/shelf-state.test.ts`

**Interfaces:**
- Consumes: `scanChanges`, `CHANGE_SCAN_CAP`, `ChangeScan` from Task 1.
- Produces:
  ```ts
  // shelf-state-kernel.ts — pure types only, so the butler's zero-dependency law holds
  export interface RecordActivity {
    readonly edits: readonly { readonly file: string; readonly seat: string }[];
    readonly truncated: boolean;
    readonly retitledBy: string | null;
    readonly createdBy: string;
  }
  // ShelfRecordState gains:  readonly activity?: RecordActivity | null;
  ```
  and on the web side `ShelfState` gains the same optional field, validated.

- [ ] **Step 1: Write the failing server test**

```ts
// tools/zettel-cli/test/shelf-state.test.ts — add
test("state carries the record's activity, replies excluded", async () => {
  const record = makeRecord(mkdtempSync(join(tmpdir(), "shelf-activity-")), [
    { seat: "julian", kind: "heading", text: "Open questions" },
    { seat: "alex", kind: "paragraph", text: "installed" },
    { seat: "alex", kind: "reply", on: "Open questions", text: "publish?" },
  ]);

  const state = await sweepStateFor([record], "julian"); // existing helper in this file

  assert.deepEqual(state[0]!.activity!.edits.map((e) => e.seat), ["julian", "alex"]);
  assert.equal(state[0]!.activity!.createdBy, "julian");
  assert.equal(state[0]!.activity!.truncated, false);
});

test("an unreadable record carries no activity and keeps its reason", async () => {
  const state = await sweepStateFor([brokenRecord()], "julian");
  assert.equal(state[0]!.activity ?? null, null);
  assert.equal(state[0]!.reason.rule, "unknown");
});
```

If `sweepStateFor`/`brokenRecord` do not exist in that file under those names, use whatever the
file already uses to drive a sweep, and keep the assertions identical.

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm --filter zettel test`
Expected: FAIL — `activity` is undefined.

- [ ] **Step 3: Implement the server side**

- `shelf-state-kernel.ts`: add `RecordActivity` and the optional field on `ShelfRecordState`.
  Import nothing — types only, or the butler's zero-dependency gate
  (`tools/butler/test/zero-dependency.test.ts`) fails.
- `state-sweeper-child.ts:125`: the record is already read there for `conversationOf`. Call
  `scanChanges(read.baseJson, read.txns)` on the same `read` — never read the directory twice —
  and put the result on the state it sends. An unreadable record keeps its existing arm; do not
  synthesise an empty `activity`.
- `state-sweeper.ts`: carry the field through the IPC reply unchanged.

- [ ] **Step 4: Run the server test to verify it passes**

Run: `pnpm --filter zettel test`
Expected: PASS.

- [ ] **Step 5: Write the failing wire-validation test**

```ts
// tools/newsprint/web/shelf-state.test.ts — add
it("keeps activity when every field is the right shape", () => {
  const parsed = parseShelfState([{
    record: "notes", waiting: false, reason: { rule: "silent" },
    activity: { edits: [{ file: "alex.4.json", seat: "alex" }], truncated: false, retitledBy: null, createdBy: "julian" },
  }]);
  expect(parsed[0]!.activity!.edits[0]!.seat).toBe("alex");
});

it("drops activity that is the wrong shape rather than half-trusting it", () => {
  const parsed = parseShelfState([{
    record: "notes", waiting: false, reason: { rule: "silent" },
    activity: { edits: [{ file: "alex.4.json" }], truncated: false, retitledBy: null, createdBy: "julian" },
  }]);
  expect(parsed[0]!.activity ?? null).toBeNull();
});
```

Use the module's real exported parse/fetch seam; read `tools/newsprint/web/shelf-state.ts` and
follow `isReason`'s discipline — check every field of every variant, never just the tag.

- [ ] **Step 6: Run it to verify it fails, implement, run again**

Run: `pnpm test -- shelf-state`
Expected: FAIL, then PASS after adding `isActivity` beside `isReason`.

- [ ] **Step 7: Commit**

```bash
git add tools/zettel-cli/src tools/zettel-cli/test tools/newsprint/web/shelf-state.ts tools/newsprint/web/shelf-state.test.ts
git commit -m "feat: publish per-record activity on /.shelf/state"
```

---

### Task 3: The projection — marks from the attention ledger

**Files:**
- Create: `tools/newsprint/web/.shell/zoom/record-marks.ts`
- Create: `tools/newsprint/web/.shell/zoom/record-marks.test.ts`
- Modify: `tools/newsprint/web/attention-persistence.ts` (add a read-only scopes reader)

**Interfaces:**
- Consumes: `ShelfState` (with `activity`) from Task 2; `attention-persistence.ts`.
- Produces:
  ```ts
  export type Mark = "new" | "changed" | "quiet" | "unknown";
  export interface SeenState {
    /** Records this device has opened: scope exists in the attention meta store. */
    readonly opened: ReadonlySet<string>;
    /** record → transaction filenames this reader has read. */
    readonly read: ReadonlyMap<string, ReadonlySet<string>>;
  }
  export const markFor: (state: ShelfState, seen: SeenState | null, reader: string) => Mark;
  export const changerOf: (state: ShelfState, seen: SeenState, reader: string) =>
    { readonly seat: string; readonly others: number } | null;
  export const readSeenState: (reader: string, indexedDB?: IDBFactory | null) => Promise<SeenState | null>;
  export const baselineFresh: (states: readonly ShelfState[], reader: string) => Promise<void>;
  ```

- [ ] **Step 1: Write the failing tests**

```ts
// record-marks.test.ts
const state = (over: Partial<ShelfState> = {}): ShelfState => ({
  record: "notes", waiting: false, reason: { rule: "silent" },
  activity: { edits: [{ file: "alex.4.json", seat: "alex" }], truncated: false, retitledBy: null, createdBy: "julian" },
  ...over,
});
const seen = (opened: string[], read: [string, string[]][]): SeenState =>
  ({ opened: new Set(opened), read: new Map(read.map(([k, v]) => [k, new Set(v)])) });

it("a record this device never opened is new", () => {
  expect(markFor(state(), seen([], []), "julian")).toBe("new");
});

it("another seat's unread edit is changed", () => {
  expect(markFor(state(), seen(["notes"], [["notes", []]]), "julian")).toBe("changed");
});

it("my own edit never marks the record", () => {
  const mine = state({ activity: { edits: [{ file: "julian.9.json", seat: "julian" }], truncated: false, retitledBy: null, createdBy: "julian" } });
  expect(markFor(mine, seen(["notes"], [["notes", []]]), "julian")).toBe("quiet");
});

it("an edit already read is quiet", () => {
  expect(markFor(state(), seen(["notes"], [["notes", ["alex.4.json"]]]), "julian")).toBe("quiet");
});

it("no ledger at all is unknown, never new", () => {
  expect(markFor(state(), null, "julian")).toBe("unknown");
});

it("a server without activity yields no mark", () => {
  expect(markFor(state({ activity: undefined }), seen(["notes"], []), "julian")).toBe("quiet");
});

it("names the most recent changer and how many others", () => {
  const many = state({ activity: { edits: [
    { file: "nik.2.json", seat: "nik" }, { file: "alex.4.json", seat: "alex" },
  ], truncated: false, retitledBy: null, createdBy: "julian" } });
  expect(changerOf(many, seen(["notes"], [["notes", []]]), "julian")).toEqual({ seat: "alex", others: 1 });
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm test -- record-marks`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the pure half**

`markFor`: `seen === null` → `"unknown"`; no `activity` → `"quiet"`; `!seen.opened.has(record)` →
`"new"`; any edit with `seat !== reader` not in `seen.read.get(record)` → `"changed"`; else
`"quiet"`. `changerOf` returns the newest such edit's seat (edits are oldest → newest) and the
count of other distinct seats among unread edits.

- [ ] **Step 4: Run to verify they pass**

Run: `pnpm test -- record-marks`
Expected: PASS.

- [ ] **Step 5: Add the ledger reader and the fresh-device baseline**

In `attention-persistence.ts`, add a read-only function that opens the same database (`DATABASE`,
`VERSION`, stores `META` and `READ`, `BY_SCOPE` index) and returns every scope for one reader,
plus a writer that marks files read for a record without opening its page. Do not change
`openAttentionReadLedger` or the schema — this reads and writes the same stores.

`baselineFresh` writes `initialized` meta and the current `activity` files as read for every
listed record **only when the meta store holds nothing for this reader**. That is the
fresh-install quiet rule (spec decision 5), and it must be impossible to run twice — assert this
with a test that calls it on a populated ledger and expects no writes.

- [ ] **Step 6: Test the IndexedDB seam under Node**

Follow `attention-persistence.test.ts` — it already injects a factory (`indexedDB` option). Write:
one test that a fresh reader's `readSeenState` returns empty sets rather than null; one that
`baselineFresh` on an empty ledger marks everything read, and on a populated one writes nothing;
one that a refusal (a factory that throws) yields `null`, which `markFor` turns into `"unknown"`.

Run: `pnpm test -- attention-persistence record-marks`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add tools/newsprint/web/.shell/zoom/record-marks.ts tools/newsprint/web/.shell/zoom/record-marks.test.ts tools/newsprint/web/attention-persistence.ts tools/newsprint/web/attention-persistence.test.ts
git commit -m "feat(shell): project shelf marks from the attention ledger"
```

---

### Task 4: Shelf rows — marks, the changer's disc, the time, the sentence

**Files:**
- Modify: `tools/newsprint/web/.shell/zoom/documents-view.ts` (rows; `renderDocuments` at :49)
- Modify: `tools/newsprint/web/.shell/zoom/sidebar.ts` (pass the projection in; it already fetches
  shelf state at :285/:297)
- Modify: `tools/newsprint/web/.shell/zoom/zoom.css` (row columns, disc, meta)
- Test: `tools/newsprint/web/.shell/zoom/documents-view.test.ts`

**Interfaces:**
- Consumes: `markFor`, `changerOf`, `SeenState` (Task 3); the existing `documentRows` (:26-39).
- Produces: rows carrying `.zoom-doc-mark` (new/changed), the existing `.zoom-doc-dot` (owed,
  unchanged), `.zoom-doc-changer` (16px disc), `.zoom-doc-when` (short time), and an
  `aria-describedby` sentence element per row.

- [ ] **Step 1: Write the failing tests**

```ts
it("a new record shows a ring named New and no disc", () => {
  const view = renderDocuments(rowsWith({ mark: "new" }));
  const mark = view.querySelector(".zoom-doc-mark")!;
  expect(mark.getAttribute("aria-label")).toBe("New");
  expect(view.querySelector(".zoom-doc-changer")).toBeNull();
});

it("a changed record shows the changer's disc and the time, and no ink dot", () => {
  const view = renderDocuments(rowsWith({ mark: "changed", changer: { seat: "alex", others: 0 }, active: eightMinutesAgo }));
  expect(view.querySelector(".zoom-doc-changer")!.textContent).toBe("A");
  expect(view.querySelector(".zoom-doc-when")!.textContent).toBe("8m");
  expect(view.querySelector(".zoom-doc-mark")).toBeNull();
});

it("a changed record with no nameable changer keeps the ink dot", () => {
  const view = renderDocuments(rowsWith({ mark: "changed", changer: null }));
  expect(view.querySelector(".zoom-doc-mark")!.getAttribute("aria-label")).toBe("Changed");
});

it("the row's sentence says who and when, and names the others", () => {
  const view = renderDocuments(rowsWith({ mark: "changed", changer: { seat: "alex", others: 1 }, active: eightMinutesAgo }));
  const row = view.querySelector(".zoom-doc-row")!;
  const said = view.querySelector(`#${row.getAttribute("aria-describedby")}`)!;
  expect(said.textContent).toBe("Alex and 1 other changed this · 8m ago");
});

it("waiting on you keeps its own column beside a changed record", () => {
  const view = renderDocuments(rowsWith({ mark: "changed", changer: { seat: "alex", others: 0 }, waiting: true }));
  expect(view.querySelector(".zoom-doc-dot")!.getAttribute("aria-label")).toBe("waiting on you");
  expect(view.querySelector(".zoom-doc-changer")).not.toBeNull();
});

it("an unknown ledger draws no marks at all", () => {
  const view = renderDocuments(rowsWith({ mark: "unknown" }));
  expect(view.querySelector(".zoom-doc-mark")).toBeNull();
  expect(view.querySelector(".zoom-doc-changer")).toBeNull();
});
```

Write `rowsWith` in the test file against `documentRows`' real row type; read :26-39 first.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm test -- documents-view`
Expected: FAIL.

- [ ] **Step 3: Implement the row**

- Two fixed columns after the title, each `width: 16px; flex-shrink: 0`: activity, then waiting.
  A column with nothing in it still occupies its width, so marks line up down the list.
- Changed with a nameable changer: a 16px disc — reuse the disc vocabulary in `topbar.ts:238`'s
  neighbours (fill for people, ring for agents, initial inside); do not invent a second disc
  builder, extract the existing one if it is inline.
- Short time from the server's `active`: `8m`, `3h`, `2d`. Put the formatter beside the existing
  claimed-time helper (`web/attribution.ts` `formatClaimedTime`) and name it for what it is — this
  one is an observation, not a claim.
- The sentence element is visually hidden and referenced by `aria-describedby`; CSS reveals it on
  `:hover` and `:focus-visible` of the row.
- Seat display names come from the same place the discs get them; never render a raw seat string
  where a name exists.

- [ ] **Step 4: Run to verify they pass**

Run: `pnpm test -- documents-view`
Expected: PASS, six tests.

- [ ] **Step 5: Wire it in `sidebar.ts` and look at it**

`sidebar.ts` already fetches shelf state. Call `readSeenState` once per paint and pass the
projection to `renderDocuments`. Then build and look:

```bash
pnpm --filter @zettel-tools/newsprint build
```

Open a record with `zettel edit <dir>` and check at 1440px and 768px: marks align in their
columns, the disc reads at 16px, the sentence appears on hover and on Tab, nothing shifts when a
mark appears.

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/.shell/zoom/documents-view.ts tools/newsprint/web/.shell/zoom/documents-view.test.ts tools/newsprint/web/.shell/zoom/sidebar.ts tools/newsprint/web/.shell/zoom/zoom.css
git commit -m "feat(shell): shelf rows say what moved and who moved it"
```

---

### Task 5: Sections and collapse

**Files:**
- Modify: `tools/newsprint/web/.shell/zoom/documents-view.ts`
- Create: `tools/newsprint/web/.shell/zoom/sections.ts` + `sections.test.ts`
- Modify: `tools/newsprint/web/.shell/zoom/zoom.css`

**Interfaces:**
- Consumes: the arrangement `sidebar.ts` already fetches (`fetchArrangement`, :285/:297;
  `ArrangedGroup`/`ArrangedMember` in `web/documents.ts:333-349`), `markFor` (Task 3).
- Produces:
  ```ts
  export interface Section { readonly name: string; readonly records: readonly string[] }
  export const sectionsFrom: (groups: readonly ArrangedGroup[], records: readonly string[]) =>
    { readonly sections: readonly Section[]; readonly ungrouped: readonly string[] };
  export const rollUp: (marks: readonly Mark[], waiting: readonly boolean[]) =>
    { readonly mark: Mark; readonly waiting: boolean };
  export const collapsed: () => ReadonlySet<string>;      // colophon:sections:v1
  export const setCollapsed: (name: string, value: boolean) => void;
  ```

- [ ] **Step 1: Write the failing tests**

```ts
it("resolved members sit under their section; ambiguous and dangling do not", () => {
  const { sections, ungrouped } = sectionsFrom(
    [{ name: "Rafyo", members: [
      { name: "staff-identity", outcome: "resolved" },
      { name: "ghost", outcome: "dangling" },
    ] }],
    ["staff-identity", "scratchpad"],
  );
  expect(sections).toEqual([{ name: "Rafyo", records: ["staff-identity"] }]);
  expect(ungrouped).toEqual(["scratchpad"]);
});

it("a collapsed section rolls up the strongest mark and any waiting", () => {
  expect(rollUp(["quiet", "changed", "new"], [false, true, false]))
    .toEqual({ mark: "new", waiting: true });
});

it("collapse is a preference and survives a paint", () => {
  setCollapsed("Rafyo", true);
  expect(collapsed().has("Rafyo")).toBe(true);
});

it("a ledger-unknown member never becomes new in a roll-up", () => {
  expect(rollUp(["unknown", "unknown"], [false, false]).mark).toBe("unknown");
});
```

Read `web/documents.ts:333-349` first and use the real `ArrangedMember` shape and outcome names in
place of the sketch above; keep the assertions.

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm test -- sections`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `sectionsFrom` keeps the server's group order, each section's records in the existing activity
  order, and everything unplaced in `ungrouped`.
- `rollUp` precedence: `unknown` (nothing is known) > `new` > `changed` > `quiet`; `waiting` is
  any member's.
- `collapsed`/`setCollapsed` wrap localStorage in try/catch and degrade to "everything expanded".
- In `documents-view.ts`: a section label (small caps, `--ink-muted`), its count when collapsed, a
  caret button revealed on `:hover`/`:focus-visible` only, `aria-expanded` on it, and the
  ungrouped records below a hairline. Titles are rendered in full — no prefix stripping.

- [ ] **Step 4: Run to verify they pass**

Run: `pnpm test -- sections documents-view`
Expected: PASS.

- [ ] **Step 5: Make a real arrangement and look at it**

Create a `shelf.zettel` with two headings and links under each (the spec's arrangement model:
headings open groups, `[[links]]` are members), serve it, and check: sections appear, collapse
holds across a reload, a collapsed section shows its count and its members' marks, and the caret
is invisible until hover or Tab.

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/.shell/zoom/sections.ts tools/newsprint/web/.shell/zoom/sections.test.ts tools/newsprint/web/.shell/zoom/documents-view.ts tools/newsprint/web/.shell/zoom/zoom.css
git commit -m "feat(shell): shelf sections from shelf.zettel, collapsible per device"
```

---

### Task 6: Staff link out, e2e, gates, release

**Files:**
- Modify: `tools/newsprint/web/.shell/zoom/sidebar.ts:108-139` (remove `a.zoom-staff`)
- Modify: `tools/newsprint/e2e/shell-zoom-staff.e2e.ts` (enter through ⌘P)
- Create: `tools/newsprint/e2e/shelf-marks.e2e.ts`
- Modify: `tools/zettel-cli/package.json`, `tools/zettel-cli/CHANGELOG.md`

- [ ] **Step 1: Move the Staff e2e entry to ⌘P, and watch it fail first**

In `shell-zoom-staff.e2e.ts`, replace the `.zoom-staff` click with the quick-find route
(`find-sources.ts:43-48` has the "Staff" place row; `mount.ts:289-293` routes it). Run it before
touching `sidebar.ts`:

Run: `pnpm test:e2e --project=newsprint -- shell-zoom-staff`
Expected: PASS (both doors exist at this point) — this proves the new entry works before the old
one goes.

- [ ] **Step 2: Remove the footer link and re-run**

Delete `a.zoom-staff` and its CSS (`zoom.css:141-173`'s staff rules only — leave the seat disc and
theme control). Re-run the same e2e.
Expected: PASS, through ⌘P.

- [ ] **Step 3: Write the shelf-marks e2e**

```ts
// tools/newsprint/e2e/shelf-marks.e2e.ts
test("a record another seat changed shows a changed row; reading it clears the mark", async ({ page }) => {
  // seed: two records; `alex` edits the second while `julian` reads the first
  await openRecord(page, "open-questions");
  const row = page.locator('.zoom-doc-row', { hasText: "release-notes" });
  await expect(row.locator('.zoom-doc-changer')).toBeVisible();
  await expect(row).toHaveAccessibleDescription(/changed this · \d+[smhd] ago/);

  await row.click();
  await readToTheEnd(page);            // reach the changed passages
  await backToShelf(page);
  await expect(row.locator('.zoom-doc-changer')).toHaveCount(0);
});

test("a fresh profile starts quiet", async ({ browser }) => {
  const context = await browser.newContext();           // no IndexedDB
  const page = await context.newPage();
  await openRecord(page, "open-questions");
  await expect(page.locator('.zoom-doc-mark')).toHaveCount(0);
});
```

Follow `e2e/harness.ts` for seeding and `export ZETTEL_NO_BROWSER=1` so a run does not open a tab
per test. Assert marks by `aria-label`/accessible description, never by colour.

- [ ] **Step 4: Run every gate**

```bash
pnpm test
pnpm --filter zettel test
node scripts/typecheck-all.mjs
pnpm test:e2e --project=newsprint
```

Record the counts (tests passed, baseline totals). A gate that collected zero tests is a failed
gate, not a pass.

- [ ] **Step 5: Version and changelog**

Minor bump (new wire field, new shelf surface) in `tools/zettel-cli/package.json`, with a
`CHANGELOG.md` entry in the same commit. Write it for someone deciding whether to update:

```markdown
## 0.166.0

- The shelf now shows which records changed since you last read them: a ring for one you have
  never opened, and the changer's initial with how long ago for one that moved.
- Records can be grouped into sections by `shelf.zettel`; click a section's name to collapse it.
- Staff moved out of the sidebar footer — open it with ⌘P.
```

- [ ] **Step 6: Commit and report**

```bash
git add -u tools/newsprint tools/zettel-cli
git commit -m "feat(shell): shelf change marks, sections, Staff via quick find (0.166.0)"
```

Report: the four gate outputs with counts, and a screenshot of the shelf at 1440px and 768px.
Do not merge — the merge is a named pause and Julian's call.

---

## Notes for whoever executes this

- **Never `git add -A`.** Records under `*.zettel/` appear from other seats at any moment.
- **Work in this worktree** (`.worktrees/change-awareness`, branch `cc/change-awareness`), and
  verify with `realpath` that `@zettel/*` resolves inside it before trusting a test result.
- **Do not run any `pnpm` verb from inside a worktree whose `node_modules` is symlinked** — it
  fires a destructive dependency check. Run the root scripts from the primary checkout, or use
  the non-pnpm equivalents (`node --import tsx --test`, `npx vitest run`, `npx playwright test`).
- If a task turns out to need a decision the spec does not make, stop and ask. Do not invent one.
