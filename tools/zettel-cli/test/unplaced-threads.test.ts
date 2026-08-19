import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, cpSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { registerCommentIsland } from "@zettel/island-comment";
import { markAuthorOf } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { readDir, writeTxn } from "../src/doc-io.ts";
import { VERBS } from "../src/help.ts";
import { Client } from "../../collab-proto/src/client-core.ts";

// Task 12: the CLI — end-to-end mixed record, Pin 1 sweep, Pin 3 honesty.
//
// ---------------------------------------------------------------------------------------------
// PIN 1 — the raw-surface sweep (brief step 1), run verbatim and pasted here:
//
//   $ grep -rn "\.markOps" tools/zettel-cli/src tools/newsprint/web packages/marginalia/src \
//         packages/model/src --include='*.ts' | grep -v test
//
//   tools/zettel-cli/src/block-marks.ts:113:  const retired = retiredSet(doc.markOps);
//   tools/zettel-cli/src/block-marks.ts:117:  for (const op of doc.markOps) {
//   tools/zettel-cli/src/block-marks.ts:189:  const retired = retiredSet(doc.markOps);
//   tools/zettel-cli/src/block-marks.ts:191:  for (const op of doc.markOps) {
//   tools/zettel-cli/src/block-marks.ts:241:  const retired = retiredSet(doc.markOps);
//   tools/zettel-cli/src/block-marks.ts:256:  for (const op of doc.markOps) {
//   tools/zettel-cli/src/batch-input.ts:9:// `bodyReadings` memo lives on `doc.store` + `doc.markOps`, ...
//   tools/zettel-cli/src/reading.ts:190:  if (cached !== undefined && cached.markOps === doc.markOps) return cached.rows;
//   tools/zettel-cli/src/reading.ts:192:  readingsMemo.set(doc.store, { markOps: doc.markOps, rows });
//   tools/zettel-cli/src/index.ts:723:  // ...memo (keyed on doc.store + doc.markOps) is hit once...
//   tools/zettel-cli/src/index.ts:1706:  const op = c.doc.markOps.find((o) => serializePositionId(o.id) === chosen!.mark);
//   tools/newsprint/web/threads.ts:97://   mark-log-changed     `d.markOps` is a different array: ...
//   tools/newsprint/web/threads.ts:135:// (resolve/reopen/react) on an UNPLACED thread touches NEITHER `d.store` NOR `d.markOps` ...
//   tools/newsprint/web/threads.ts:140:// or reacting to an unplaced thread is invisible to this cache: `entry.markOps === d.markOps` ...
//   tools/newsprint/web/threads.ts:144:  threadCache.get(d.store.lineage)?.find((entry) => entry.markOps === d.markOps && ...);
//   tools/newsprint/web/threads.ts:173:  const retired = retiredSet(d.markOps);
//   tools/newsprint/web/threads.ts:175:  for (const op of d.markOps) {
//   tools/newsprint/web/threads.ts:209:  if (d.markOps !== previous.markOps) return declined("mark-log-changed");
//   tools/newsprint/web/threads.ts:368:    markOps: d.markOps,
//   packages/marginalia/src/annotations.ts:62:  const retired = retiredSet(doc.markOps);
//   packages/marginalia/src/annotations.ts:64:  for (const op of doc.markOps)
//   packages/marginalia/src/comments.ts:487:  return tx(meta("reply", agent), splice, ...markOps);
//   packages/marginalia/src/comments.ts:722:  return tx(meta("edit-reply", agent), splice, ...retirements, ...markOps, ...kindMarks);
//   packages/marginalia/src/comments.ts:739:  const retired = retiredSet(body.markOps);
//   packages/marginalia/src/comments.ts:741:  for (const op of body.markOps) {
//   packages/marginalia/src/comments.ts:755:  const retired = retiredSet(doc.markOps);
//   packages/marginalia/src/comments.ts:756:  for (const op of doc.markOps) {
//   packages/marginalia/src/comments.ts:867:  // ...unplaced fold below reads `retirers` instead of a second doc.markOps walk...
//   packages/marginalia/src/comments.ts:869:  const retirers = retirerMap(doc.markOps);
//   packages/marginalia/src/comments.ts:872:  for (const op of doc.markOps)
//   packages/marginalia/src/comments.ts:948-949:  // ...a per-row `retirerOf(doc.markOps, k)` call is a new unbounded read...
//   packages/marginalia/src/comments.ts:1046:  const retired = retiredSet(body.markOps);
//   packages/marginalia/src/comments.ts:1048:  for (const op of body.markOps) {
//   packages/marginalia/src/mentions.ts:228:    for (const op of d.markOps) seats.add(op.id.agent);
//   packages/model/src/whole-record.ts:31:export const allMarkOps = (doc: Doc): readonly MarkOp[] => doc.markOps;
//   packages/model/src/marks.ts:40:// ...this map's keyset IS retiredSet's set...
//   packages/model/src/marks.ts:67:  const retired = retiredSet(doc.markOps);
//   packages/model/src/marks.ts:69:  for (const op of doc.markOps) {
//   packages/model/src/ops.ts:61,78,83,86,97,99,105: applyOp's own state-transition threading of markOps
//   packages/model/src/attribution.ts:42:  const retired = retiredSet(doc.markOps);
//   packages/model/src/attribution.ts:44:  for (const op of doc.markOps) {
//   packages/model/src/attribution.ts:129:  const retired = retiredSet(doc.markOps);
//   packages/model/src/attribution.ts:131:  for (const op of doc.markOps) {
//   packages/model/src/reading-index.ts:164:  const retired = retiredSet(doc.markOps);
//   packages/model/src/reading-index.ts:165:  for (const op of doc.markOps) {
//   packages/model/src/reading.ts:210,293,304,313,483,492,508: cache-identity checks on doc.markOps
//   packages/model/src/serialize.ts:34,68,74: canonical log ordering / wire round-trip of markOps
//
// DISPOSITIONS, one per surface (every hit above is exactly one of these; none is a NEW risk):
//
//  1. tools/zettel-cli/src/block-marks.ts (threadAnchorStates, effectiveMarkerClaim, blockMarks)
//     — KNOWN (brief). All three fold `isLiveClaim(op, retiredSet(doc.markOps))`, so an
//     `island-retire` remove never prints as a claim. Gated below.
//  2. tools/zettel-cli/src/batch-input.ts, reading.ts (memo), index.ts:723,1332 —
//     `doc.markOps === cached.markOps` REFERENCE-IDENTITY memo keys, or a count
//     (`allMarkOps(doc).length` for `zettel stat`). Not claim-presenting folds; out of scope.
//  3. tools/zettel-cli/src/index.ts:1706 — looks a mark op up BY THE ID `chosen.mark` already
//     named, and `chosen` was already drawn from `blockMarks(...).state`, itself isLiveClaim-
//     filtered (disposition 1). Inherits the filtering; not an independent fold.
//  4. tools/newsprint/web/threads.ts:173 (`liveAnchorMarksByHandle`) — KNOWN successor of
//     `readThreads`'s own markByHandle fold: `op.action === "add" && isLiveClaim(...)`, so an
//     `island-retire` (a `remove`) can never match `action === "add"` regardless of liveness.
//     Correct, mirrors comments.ts.
//  5. tools/newsprint/web/threads.ts:144,209,368 — cache-identity comparisons / pass-through
//     fields on the pure-edit fast path (`cacheEntryFor`/`pureEditFromPrevious`). Not folds.
//  6. packages/marginalia/src/annotations.ts (`readGlosses`) — a NEW-to-this-list but structurally
//     IDENTICAL successor: `op.action === "add" && isLiveClaim(...)` over `GLOSS_MARK_TYPES`
//     ("gloss"/"xrefgloss"), which excludes `"comment"` entirely — an `island-retire` targeting a
//     comment-thread anchor can never reach this fold's type filter. Correct, same family as (1)/(4).
//  7. packages/marginalia/src/comments.ts — the design under test itself (`readThreads`,
//     `readReplies`, `anchorAddOp`, `retirerMap`) — KNOWN, Task 6/7/9's own work.
//  8. packages/marginalia/src/mentions.ts:228 (`seatsInDoc`) — deliberately UNFILTERED: it walks
//     every markOp, including id-form removes, to build the @-mention seat census (a retired
//     claim's author should still be mentionable — they did write something). Never presents a
//     removed op AS a claim; just collects `op.id.agent`. Out of scope by design.
//  9. packages/model/src/whole-record.ts:31 (`allMarkOps`) — raw passthrough, used only for
//     `zettel stat`'s `markOps: N` count (a census, not a claim fold). Out of scope.
// 10. packages/model/src/ops.ts — `applyOp`'s own state-transition threading of `markOps` through
//     doc-to-doc application. This is the mechanism marks flow through, not a reader that folds
//     them into a presented claim. Out of scope structurally.
// 11. packages/model/src/attribution.ts (`markOpAt`/`markAuthorOf`) — KNOWN. Gated below.
// 12. packages/model/src/reading-index.ts (`recomputeIndex`/`applyMarkOp`, blockType/parent) —
//     KNOWN successor family ("attributesAt/marksInRange successors"); already island-file aware
//     (`applyOne` explicitly no-ops `op.op === "island-file"`, inserting no marker positions).
// 13. packages/model/src/marks.ts — DEFINES `retiredSet`/`isLiveClaim`/`attributesAt`, the shared
//     primitive every disposition above cites. `attributesAt` is itself the generic instance of
//     the "attributesAt/marksInRange successors" family named in the brief.
// 14. packages/model/src/reading.ts — `sameDoc`/memo hits, reference-identity only. Not folds.
// 15. packages/model/src/serialize.ts — canonical wire ordering of the FULL markOps log
//     (retirements included, by ADR 019 design: the retirement itself must round-trip). Not a
//     liveness-presentation fold; out of scope by design.
//
// No surface outside the brief's known list turned out to need a decision beyond "correct, same
// family" — nothing STOPPED this task.
// ---------------------------------------------------------------------------------------------

registerCommentIsland();

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const FIXTURE = join(CLI_DIR, "test", "fixtures", "mixed-record.zettel");
const ROOT = mkdtempSync(join(tmpdir(), "zettel-unplaced-threads-"));
const ENV = { ...process.env, ZETTEL_AGENT: "julian", XDG_CONFIG_HOME: join(ROOT, "config"), ZETTEL_NO_BROWSER: "1" };

const zettel = (args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

let mixedCounter = 0;
// A FRESH copy per caller: the vendored fixture is a git-committed artifact, never mutated by a
// test run (the same discipline retract-grain.test.ts and friends apply to `zettel init`'d dirs).
const freshMixedRecord = (): string => {
  const dir = join(ROOT, `mixed-${mixedCounter++}.zettel`);
  cpSync(FIXTURE, dir, { recursive: true });
  return dir;
};

const txnNames = (dir: string): readonly string[] => readdirSync(join(dir, "txns")).sort();

const HANDLE_RE = /^(\d+\.[A-Za-z0-9_-]+) \S/m;
const THREAD_RE = /thread=(\S+)/;
const REPLY_RE = /reply=(\S+)/;

// ---------------------------------------------------------------------------------------------
// G9 — mixed record, write side
// ---------------------------------------------------------------------------------------------

test("G9: 'zettel comment' files a NEW thread unplaced, even into a record that already carries a placed one", () => {
  const dir = freshMixedRecord();
  const before = new Set(txnNames(dir));

  const block = HANDLE_RE.exec(zettel(["read", dir, "--handles"]))![1]!;
  zettel(["comment", dir, block, "A second, unplaced conversation."]);

  const after = txnNames(dir);
  const minted = after.filter((n) => !before.has(n));
  // `cmdComment` mints BOTH the thread-open (island-file + anchor mark) and the first reply as
  // two separate append-only files ("MINT BOTH, THEN WRITE BOTH", index.ts's own comment) --
  // so two new files is correct, and the property under test is which one opens the thread.
  assert.equal(minted.length, 2, `expected the thread-open txn plus its first-reply txn, got: ${minted.join(", ")}`);

  const mintedOps = minted.map((name) => (JSON.parse(readFileSync(join(dir, "txns", name), "utf8")) as { ops: readonly Record<string, unknown>[] }).ops);
  const openers = mintedOps.filter((ops) => ops.some((op) => op["op"] === "island-file"));
  assert.equal(openers.length, 1, `exactly one minted txn must open the thread via island-file: ${JSON.stringify(mintedOps)}`);

  // Pin 4 shape, at the file level: no splice in EITHER minted transaction carries an island in
  // its insert content (the pre-Task-7 placed shape, which the fixture's OWN existing thread
  // still uses on disk).
  for (const ops of mintedOps) {
    for (const op of ops) {
      if (op["op"] !== "splice") continue;
      const insert = op["insert"] as { content?: readonly { kind?: string }[] } | undefined;
      for (const run of insert?.content ?? []) {
        assert.notEqual(run.kind, "island", `a splice in this transaction must not also carry an island: ${JSON.stringify(op)}`);
      }
    }
  }
});

test("G9: 'zettel reply' works against BOTH the old placed handle and a new unplaced one", () => {
  const dir = freshMixedRecord();
  const oldThread = THREAD_RE.exec(zettel(["read", dir, "--comments"]))![1]!;

  const block = HANDLE_RE.exec(zettel(["read", dir, "--handles"]))![1]!;
  zettel(["comment", dir, block, "A second, unplaced conversation."]);
  const threads = [...zettel(["read", dir, "--comments"]).matchAll(/thread=(\S+)/g)].map((m) => m[1]!);
  const newThread = threads.find((t) => t !== oldThread)!;
  assert.ok(newThread, "a second thread handle must exist");

  const oldOut = zettel(["reply", dir, oldThread, "Replying to the old placed thread."]);
  assert.match(oldOut, new RegExp(`replied to ${oldThread}`));

  const newOut = zettel(["reply", dir, newThread, "Replying to the new unplaced thread."]);
  assert.match(newOut, new RegExp(`replied to ${newThread}`));
});

test("G9: 'read --comments' lists both storage forms with IDENTICAL row treatment", () => {
  const dir = freshMixedRecord();
  const oldThread = THREAD_RE.exec(zettel(["read", dir, "--comments"]))![1]!;

  const block = HANDLE_RE.exec(zettel(["read", dir, "--handles"]))![1]!;
  zettel(["comment", dir, block, "A second, unplaced conversation."]);

  const out = zettel(["read", dir, "--comments"]);
  const blocks = out.split("\n--- comments ---\n")[1]!.trim().split("\n\n");
  assert.equal(blocks.length, 2, `expected 2 thread blocks, got:\n${out}`);

  // `Thread` (packages/marginalia/src/comments.ts) carries no placement field at all -- readThreads
  // erases the distinction on purpose (spec §1) -- so `renderThread` (reading.ts) cannot spell a
  // per-placement difference even if it wanted to. Assert that structurally: the SAME head-line
  // shape for both, whichever thread it is.
  const HEAD_LINE = /^● (?:\[[^\]]*\] )?“[^”]*”  thread=\S+(?:  .+)?$/;
  const heads = blocks.map((b) => b.split("\n")[0]!);
  for (const head of heads) assert.match(head, HEAD_LINE, `row shape must match for every thread:\n${head}`);
  assert.ok(heads.some((h) => h.includes(`thread=${oldThread}`)), "the old placed thread must still be listed");
});

test("G9: 'resolve' and the retract verb both work on the unplaced thread", () => {
  const dir = freshMixedRecord();
  const block = HANDLE_RE.exec(zettel(["read", dir, "--handles"]))![1]!;
  zettel(["comment", dir, block, "A second, unplaced conversation."]);
  const threads = [...zettel(["read", dir, "--comments"]).matchAll(/thread=(\S+)/g)].map((m) => m[1]!);
  const oldThread = threads[0]!;
  const newThread = threads.find((t) => t !== oldThread)!;

  const resolveOut = zettel(["resolve", dir, newThread]);
  assert.match(resolveOut, new RegExp(`resolved ${newThread}`));
  assert.match(zettel(["read", dir, "--comments"]), new RegExp(`\\[resolved\\][^\\n]*thread=${newThread}`));

  const retractOut = zettel(["retract", dir, `thread=${newThread}`]);
  assert.match(retractOut, /retracted thread/);
  const shown = zettel(["read", dir, "--comments", "--show-deleted"]);
  assert.match(shown, new RegExp(`\\[retracted by julian\\][^\\n]*thread=${newThread}`));
});

// ---------------------------------------------------------------------------------------------
// PIN 1 — the gate over a retracted-unplaced-thread record
// ---------------------------------------------------------------------------------------------

test("Pin 1 gate: a retired anchor's honest state is ABSENCE, not a printed word; no island-retire ever prints as a span claim; markAuthorOf over the old span is undefined", () => {
  const dir = join(ROOT, "pin1.zettel");
  zettel(["init", dir]);
  zettel(["append", dir, "The argument begins here."]);
  const block = HANDLE_RE.exec(zettel(["read", dir, "--handles"]))![1]!;
  zettel(["comment", dir, block, "Is this the strongest form?"]);
  const thread = THREAD_RE.exec(zettel(["read", dir, "--comments"]))![1]!;

  const before = zettel(["read", dir, "--block", block, "--marks"]);
  assert.match(before, new RegExp(`thread=${thread}.*  live`), "before retraction the anchor reads live");

  const beforeDoc = new Client("julian", readDir(dir).baseJson, readDir(dir).txns).doc;
  const beforeThread = readThreads(beforeDoc).find((t) => t.handle === thread)!;
  const anchorOffset = beforeThread.anchor!.from;
  assert.equal(markAuthorOf(beforeDoc, anchorOffset, "comment"), "julian", "sanity: the live claim resolves before retraction");

  zettel(["retract", dir, `thread=${thread}`]);

  const after = zettel(["read", dir, "--block", block, "--marks"]);
  // KNOWN DISPOSITION (block-marks.ts, sweep item 1): threadAnchorStates (block-marks.ts:112-135)
  // calls readThreads(doc) with its DEFAULT options (showDeleted: false), which already excludes
  // a retired thread (comments.ts:933/958, `if (r.deleted && !showDeleted) continue`) before any
  // liveness word is ever computed for its anchor. So the honest signal IS the row's absence --
  // an island-retire remove is not a claim, and this is what "never prints as one" looks like.
  assert.match(after, /anchors: none/, `the retired anchor's state must be absence, got:\n${after}`);
  assert.doesNotMatch(after, /island-retire/, "the retirement op itself must never print as a span claim");

  const afterDoc = new Client("julian", readDir(dir).baseJson, readDir(dir).txns).doc;
  assert.equal(
    markAuthorOf(afterDoc, anchorOffset, "comment"), undefined,
    "markAuthorOf over the OLD anchor span must return undefined once the anchor mark is retired by name",
  );
});

// ---------------------------------------------------------------------------------------------
// PIN 3 — the honesty rider on 'read --comments' help
// ---------------------------------------------------------------------------------------------

// The mechanism this sentence claims is EXACTLY readThreads' own ordering
// (packages/marginalia/src/comments.ts:965-974): placed rows keep "TODAY's byte-stable document
// order untouched"; unplaced rows have no sequence position, so they sort by anchor offset with
// pidCompare(handle) as a total tiebreak, and the unplaced fold is appended AFTER the placed one
// (`out.push(...unplacedRows)`) — so a mixed record's list position is never document order.
test("Pin 3: 'read --comments' help states the mixed-record ordering rule", () => {
  const prose = VERBS["read"]!.prose;
  assert.match(
    prose,
    /Threads print stored-placed first \(document order\), then unplaced\s+threads by anchor; list position is not document order in a mixed\s+record\./,
  );
});

// ---------------------------------------------------------------------------------------------
// Task 9's review ledger: the re-mint's identical reply handles
// ---------------------------------------------------------------------------------------------

// Investigated per Task 12's brief. handles.ts:65-69's resolveHandle does a first-match scan over
// `readThreads(doc)` called with NO options, i.e. `showDeleted: false` (the module's only call
// site). comments.ts:933/958 `continue` past a retired thread -- AND every one of its replies --
// before either enters that array. A re-mint (Task 9's `invert` of an id-form remove) retires the
// thread's FIRST life and gives its second life a NEW thread handle while the interior reply ids
// (and so their handles) recur unchanged (Task 9 report, finding 1). So the two copies of one
// reply handle are never BOTH live at once: the old thread's copy is always hidden by the same
// `!showDeleted` guard that hides the thread itself. RULING: no code change -- the ambiguity
// cannot occur through any CLI write verb, because every one of them resolves handles through
// this same default (non-showDeleted) scan. Proven below by actually producing a re-mint (the CLI
// itself has no undo verb -- grepped, nothing under src/index.ts mints a txn via `invert(` -- so
// this reproduces it exactly as a co-editing browser session would, via collab-proto's Client).
test("Task 9 ledger: a re-mint's identical reply handle is never ambiguous through the CLI", () => {
  const dir = join(ROOT, "remint.zettel");
  zettel(["init", dir]);
  zettel(["append", dir, "The argument begins here."]);
  const block = HANDLE_RE.exec(zettel(["read", dir, "--handles"]))![1]!;
  zettel(["comment", dir, block, "Is this the strongest form?"]);
  const threadOld = THREAD_RE.exec(zettel(["read", dir, "--comments"]))![1]!;
  const replyHandle = REPLY_RE.exec(zettel(["read", dir, "--comments"]))![1]!;

  const { baseJson, txns } = readDir(dir);
  const client = new Client("julian", baseJson, txns);
  writeTxn(dir, client.retractThread(threadOld, "test"));

  const undone = client.undo("test");
  if (undone === null || "barrier" in undone) {
    throw new Error(`expected the retract to invert as a re-mint, got: ${JSON.stringify(undone)}`);
  }
  writeTxn(dir, undone.file);

  const live = readThreads(client.doc).filter((t) => !t.deleted);
  assert.equal(live.length, 1, "exactly one live thread after retract + undo");
  const threadNew = live[0]!.handle;
  assert.notEqual(threadNew, threadOld, "a re-mint gets a NEW thread handle (Task 9)");
  assert.equal(live[0]!.replies[0]?.handle, replyHandle, "the SAME reply handle carries into the second life");

  const out = zettel(["reply", dir, replyHandle, "one more beat, after the re-mint"]);
  assert.match(
    out, new RegExp(`replied to ${threadNew}`),
    "reply resolves to the LIVE re-minted thread, deterministically and without any ambiguity error",
  );
});
