import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net, { type AddressInfo } from "node:net";
import type { Server } from "node:http";
import {
  Client, classifyCountForTests, classifyRecord, loadDoc, manifestOf, mintKeypair, parseAnyTxn, rangeEnd, rangeStart, recordIdOf, signTxnFile,
  PLAINTEXT_EXPORT_SENTENCE,
} from "@zettel/collaboration";
import { foldBranches, mentionedSeats, mentionableSeats, parseMentions, questionCardOf, readThreads, seatsInDoc, unansweredFor } from "@zettel/marginalia";
import { mentionableFrom } from "../../newsprint/web/mention-menu.ts";
import { applyOp, attributesAt, doc as mkDoc, marker, pid, serialize, text } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { custodyHandlers } from "../src/custody.ts";
import { birthAsPerson, writeAsPerson } from "./person-doors.ts";
import {
  zettelTools, survivorReceipt, unsignedShareRefusal, alreadySharedElsewhereRefusal,
  SEAT_BEARING_TOOLS, EXCLUDED_SEAT_TOOLS,
} from "../src/mcp-tools.ts";
import { handleMcp, type McpCtx, type McpRecordEntry, type McpTool } from "../src/mcp.ts";
import { grantAtDoor, writeAtDoor } from "../src/identity-door.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";
import { blockReading, bodyReadings } from "../src/reading.ts";
import { readRecord } from "../src/read-record.ts";
import { createWaiters } from "../src/mcp-wait.ts";
import { keyFor } from "../src/keystore.ts";
import { relayHandlers } from "../src/relay-handlers.ts";
import { relayClient } from "../src/relay-client.ts";
import { serveRoots } from "../../butler/src/serve.ts";
import { cmdServe } from "../src/serve-verb.ts";
import { addRoot } from "../src/roots.ts";
import { loadBinding, listBindings, saveBinding } from "../src/sync-state.ts";
import { syncOnce, type SyncReport } from "../src/sync-engine.ts";
import { createRecordReadings } from "../src/record-readings.ts";
import { signedSealedRecord } from "./signed-fixtures.ts";
import { tmpDirFor } from "../../../scripts/test-tmp-dir.ts";

// The harness normally registers this at CLI dispatch time (index.ts's own module-scope
// `registerCommentIsland()`); this test file never imports index.ts (its own module-scope CLI
// dispatch would run at import time), so it registers directly — same as every other
// mcp-tools-adjacent test file that constructs a Client without going through the CLI entry.
registerCommentIsland();

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

/** A ctx over ONE held root — the router provides the real one; tests provide the same shape. */
const ctxOver = (heldRoot: string): McpCtx => {
  const list = (): McpRecordEntry[] => readdirSync(heldRoot)
    .filter((n) => n.endsWith(".zettel"))
    .map((n) => ({ name: n.slice(0, -".zettel".length), dir: join(heldRoot, n), custody: "held" as const }));
  return { list, resolveDir: (name) => list().find((e) => e.name === name) ?? null };
};

const toolNamed = (tools: readonly McpTool[], name: string): McpTool => {
  const tool = tools.find((t) => t.name === name);
  assert.ok(tool, `no tool named ${name}`);
  return tool;
};

test("create → read → comment → reply → export, end to end over the tools", async () => {
  const held = tmp("tools-held-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);

  await toolNamed(tools, "zettel_create_record").call({ name: "notebook", seat: "cc/host-test" }, ctx);
  const dir = join(held, "notebook.zettel");
  assert.ok(existsSync(join(dir, "base.json")));

  const listed = await toolNamed(tools, "zettel_list_records").call({}, ctx);
  assert.match(listed, /notebook/);
  assert.doesNotMatch(listed, /"dir"/, "a held record's path is private (spec §5)");

  const read1 = await toolNamed(tools, "zettel_read").call({ record: "notebook" }, ctx);
  const handle = read1.trim().split(/\s+/)[0]!;  // renderBody with handles:true leads each row with its handle
  assert.ok(handle.length > 0, `no handle in: ${JSON.stringify(read1)}`);

  // view: "body" (default) is byte-identical to the un-viewed call.
  const readBodyExplicit = await toolNamed(tools, "zettel_read").call({ record: "notebook", view: "body" }, ctx);
  assert.equal(readBodyExplicit, read1);

  // view: "handles" is the block rendering alone — no thread section, even once one exists later.
  const readHandles1 = await toolNamed(tools, "zettel_read").call({ record: "notebook", view: "handles" }, ctx);
  assert.equal(readHandles1, read1);

  // view: "comments" on a record with no threads yet renders the CLI's own empty line.
  const readComments1 = await toolNamed(tools, "zettel_read").call({ record: "notebook", view: "comments" }, ctx);
  assert.equal(readComments1, "(no comments)");

  // An unknown view refuses, naming the three valid values.
  await assert.rejects(
    toolNamed(tools, "zettel_read").call({ record: "notebook", view: "sideways" }, ctx),
    /body.*comments.*handles|handles.*comments.*body/,
  );

  // zettel_find on an empty query refuses with the CLI's own wording (find.ts's findReadings).
  await assert.rejects(
    toolNamed(tools, "zettel_find").call({ record: "notebook", query: "" }, ctx),
    /the query is empty/,
  );

  // A missing query is its own refusal — never silently coerced.
  await assert.rejects(
    toolNamed(tools, "zettel_find").call({ record: "notebook" }, ctx),
    /query is required/,
  );

  // zettel_find with no matches: the module's rendered text is empty.
  const noMatches = await toolNamed(tools, "zettel_find").call({ record: "notebook", query: "xyzzy-nope" }, ctx);
  assert.equal(noMatches, "");

  // The birth block is EMPTY, and an empty block refuses a comment (the CLI's own rule) —
  // so first give it text via zettel_reply? No: reply targets a thread. Slice-1 comment
  // anchors to the block's range; an empty block therefore refuses. Prove the refusal:
  await assert.rejects(
    toolNamed(tools, "zettel_comment").call({ record: "notebook", handle, text: "hello", seat: "cc/host-test" }, ctx),
    /empty block/,
  );

  // Fixture setup, not a door: grow the empty birth block through the kernel directly.
  // (Appending over MCP is slice-2 surface; the tracer grows it through POST /txn instead.)
  const grown = readDir(dir);
  const author = new Client("cc/host-fixture", grown.baseJson, grown.txns);
  writeTxn(dir, author.append("The first line of the notebook.", "test/fixture"));

  const read2 = await toolNamed(tools, "zettel_read").call({ record: "notebook" }, ctx);
  assert.match(read2, /first line of the notebook/);
  const handle2 = read2.split("\n").find((l) => l.includes("first line"))!.trim().split(/\s+/)[0]!;

  const commented = await toolNamed(tools, "zettel_comment").call(
    { record: "notebook", handle: handle2, text: "A first comment.", seat: "cc/host-test" }, ctx);
  const thread = (JSON.parse(commented) as { thread: string }).thread;
  assert.ok(thread.length > 0);

  await toolNamed(tools, "zettel_reply").call(
    { record: "notebook", handle: thread, markdown: "And a reply.", seat: "cc/host-test" }, ctx);

  const after = readDir(dir);
  const threads = readThreads(loadDoc(after.baseJson, after.txns));
  assert.equal(threads.length, 1);

  // Now that a thread exists: view "comments" carries it, view "handles" still does not, and
  // the default "body" view still carries both (byte-identical to the pre-existing behaviour).
  const readComments2 = await toolNamed(tools, "zettel_read").call({ record: "notebook", view: "comments" }, ctx);
  assert.match(readComments2, /A first comment\./);
  assert.match(readComments2, /And a reply\./);

  const readHandles2 = await toolNamed(tools, "zettel_read").call({ record: "notebook", view: "handles" }, ctx);
  assert.doesNotMatch(readHandles2, /A first comment\./);

  const readBody2 = await toolNamed(tools, "zettel_read").call({ record: "notebook" }, ctx);
  assert.match(readBody2, /first line of the notebook/);
  assert.match(readBody2, /A first comment\./);

  // zettel_find surfaces the block and the reply, each with its own handle.
  const foundBlock = await toolNamed(tools, "zettel_find").call({ record: "notebook", query: "first line" }, ctx);
  assert.match(foundBlock, new RegExp(`^${handle2}\\tblock\\t`));

  const foundReply = await toolNamed(tools, "zettel_find").call({ record: "notebook", query: "a reply" }, ctx);
  assert.match(foundReply, /^reply=\S+\treply\t/);

  const dest = join(tmp("tools-dest-"), "notebook.zettel");
  const receipt = JSON.parse(await toolNamed(tools, "zettel_export_record").call(
    { record: "notebook", dest }, ctx)) as { txns: number; digest: string };
  assert.equal(receipt.txns, after.txns.length);
  assert.match(receipt.digest, /^sha256:/);
});

test("tools refuse the unknown and the unheld with sentences", async () => {
  const held = tmp("tools-refuse-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await assert.rejects(toolNamed(tools, "zettel_read").call({ record: "ghost" }, ctx), /no record named/);
  await assert.rejects(toolNamed(tools, "zettel_find").call({ record: "ghost", query: "x" }, ctx), /no record named/);
  await assert.rejects(toolNamed(tools, "zettel_create_record").call({ name: "x" }, ctx), /seat/);
  const bare = zettelTools(null);
  await assert.rejects(bare.find((t) => t.name === "zettel_create_record")!.call({ name: "x", seat: "s" }, ctx), /custody/);
});

// TASK 4 (2026-09-26): `zettel_read` now takes its opened record from the host's held
// `RecordReadings` when one is passed, instead of a fresh `openRecord` per call — a caller that
// omits `readings` (every other test in this file) still gets the plain uncached `openRecord`.
test("two MCP reads of an unchanged record fold the chain once in total", async (t) => {
  const fx = signedSealedRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "mcp-wire") });
  const tools = zettelTools(null, { keysRoot: fx.keysRoot }, undefined, undefined, readings);
  const read = toolNamed(tools, "zettel_read");
  const ctx: McpCtx = {
    list: () => [{ name: "r", dir: fx.dir, custody: "file" }],
    resolveDir: (name) => (name === "r" ? { name: "r", dir: fx.dir, custody: "file" } : null),
  };

  const before = classifyCountForTests();
  await read.call({ record: "r" }, ctx);
  await read.call({ record: "r" }, ctx);
  assert.equal(classifyCountForTests() - before, 1, "two reads folded the chain more than once");
});

// TASK 5b (2026-09-27, post-Task-4 review gap): `zettel_wait`'s poll was the documented cost --
// it polls about once a second and, whenever `landedStateOf` moves, opened the record itself
// (a full replay) rather than through the host's held `RecordReadings`. On an unchanged record,
// two separate `zettel_wait` calls (`maxSeconds: 0` resolves each immediately, one poll tick
// apiece via `check(true)`) must fold the chain only once between them -- the same shape as
// `zettel_read`'s own fold test just above, proving the poll now reads through the SAME held
// reading rather than opening the record itself on every call.
test("two zettel_wait calls on an unchanged record fold the chain once in total", async (t) => {
  const fx = signedSealedRecord();
  const readings = createRecordReadings({ keysRoot: fx.keysRoot, stateRoot: tmpDirFor(t, "mcp-wait-wire") });
  const waits = createWaiters();
  const tools = zettelTools(null, { keysRoot: fx.keysRoot }, undefined, waits, readings);
  const wait = toolNamed(tools, "zettel_wait");
  const ctx: McpCtx = {
    list: () => [{ name: "r", dir: fx.dir, custody: "file" }],
    resolveDir: (name) => (name === "r" ? { name: "r", dir: fx.dir, custody: "file" } : null),
  };

  const before = classifyCountForTests();
  await wait.call({ record: "r", seat: fx.second, maxSeconds: 0 }, ctx);
  await wait.call({ record: "r", seat: fx.second, maxSeconds: 0 }, ctx);
  assert.equal(classifyCountForTests() - before, 1, "two waits folded the chain more than once");
});

// TASK 5c (2026-09-28, board row 180): the memory abstraction is retired. `zettel_wait` used to
// look up a record named after the seat and hand its whole body back on the first call, and the
// tool description told the agent to read it before working. Whoever brings an agent supplies its
// context; that is what BYO means. The record itself is untouched -- this fixture BUILDS the
// notebook the retired lookup would have found (signed, the seat a member, a non-empty body) and
// then asserts the wait does not carry it. The name is spelled out rather than imported, because
// `notebooks.ts` is deleted by this same task and the gate has to outlive it.
test("a first wait carries no notebook -- the memory abstraction is retired", async () => {
  const held = tmp("wait-no-notebook-held-");
  const keysRoot = tmp("wait-no-notebook-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  const ctx = ctxOver(held);
  const seat = "cc/brought";
  const grant = grantAtDoor(ctx, keysRoot);

  // The record the seat listens in: signed, founded by the person, the seat granted.
  custody.birth("notes", "julian", { clear: true });
  assert.equal(grant({ record: "notes", seat: "julian", grantee: seat }).ok, true);

  // The notebook that WOULD have been delivered: `notebookName(seat)` as notebooks.ts spelled it.
  const notebook = `${seat.replace(/\//gu, "-")}'s notebook`;
  custody.birth(notebook, "julian", { clear: true });
  assert.equal(grant({ record: notebook, seat: "julian", grantee: seat }).ok, true);
  const notebookDir = join(held, `${notebook}.zettel`);
  const grown = readDir(notebookDir);
  const author = new Client("julian", grown.baseJson, grown.txns);
  writeAtDoor(
    notebookDir,
    author.appendBlocks([{ kind: "paragraph", text: "Standing instruction: keep it plain.", spans: [] }], undefined, undefined, "test/fixture", Date.now()),
    "julian", grown.txns, { keysRoot },
  );
  const notebookCls = classifyRecord(readDir(notebookDir).txns);
  assert.ok(notebookCls.kind === "signed" && notebookCls.authorized.has(seat),
    "the fixture notebook must be signed with the seat as a member, or the gate proves nothing");
  assert.ok(bodyReadings(readRecord(notebookDir, { keysRoot }).doc).some((row) => row.text.includes("keep it plain")),
    "the fixture notebook must have a body, or the gate proves nothing");

  const tools = zettelTools(custody, { keysRoot }, undefined, createWaiters());
  const answered = JSON.parse(await toolNamed(tools, "zettel_wait").call(
    { record: "notes", seat, maxSeconds: 0 }, ctx));
  assert.deepEqual(Object.keys(answered).sort(), ["cursor", "event"],
    "a wait answers {event, cursor} and nothing else -- no notebook is carried");
  assert.ok(existsSync(notebookDir), "and the record itself is untouched: 5c deletes code, not writing");
});

// ── Chunk B: the nine write tools ──────────────────────────────────────────────────────────

/** Fixture setup, not a door: grow a body block through the kernel directly, same style as the
 *  end-to-end test above. Returns the handle of the block holding `markdown`'s rendered text. */
const growParagraph = (dir: string, seat: string, markdown: string): string => {
  const grown = readDir(dir);
  const author = new Client(seat, grown.baseJson, grown.txns);
  writeTxn(dir, author.append(markdown, "test/fixture"));
  const after = readDir(dir);
  const row = bodyReadings(loadDoc(after.baseJson, after.txns)).find((r) => r.text === markdown);
  if (row === undefined) throw new Error(`fixture: no row for ${JSON.stringify(markdown)}`);
  return row.handle;
};

test("zettel_append: grows the record, and refuses the M2.5 subset's own way", async () => {
  const held = tmp("tools-append-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "diary", seat: "cc/mcp" }, ctx);
  const dir = join(held, "diary.zettel");

  const before = readDir(dir).txns.length;
  const receipt = JSON.parse(await toolNamed(tools, "zettel_append").call(
    { record: "diary", markdown: "First paragraph.\n\nSecond paragraph.", seat: "cc/mcp" }, ctx)) as { appended: string[] };
  assert.equal(receipt.appended.length, 2, "one handle per appended block");
  assert.ok(readDir(dir).txns.length > before, "a real transaction landed");

  const rows = bodyReadings(loadDoc(readDir(dir).baseJson, readDir(dir).txns));
  assert.ok(rows.some((r) => r.text === "First paragraph."));
  assert.ok(rows.some((r) => r.text === "Second paragraph."));

  // Client.append's own M2.5-subset refusal (a table) propagates unmodified.
  await assert.rejects(
    toolNamed(tools, "zettel_append").call(
      { record: "diary", markdown: "| a | b |\n| --- | --- |\n| 1 | 2 |", seat: "cc/mcp" }, ctx),
    /tables are not yet supported/,
  );
  // Empty markdown refuses too — Client.append's own wording, not invented here. Anchored on the
  // leading "zettel append:" prefix: emptyMarkdownRefusal derives the verb from door.split("/")[0]
  // (client-core.ts's documented door contract — the segment BEFORE the slash is what the user
  // typed), so a reversed door (e.g. "mcp/append") would render "zettel mcp: empty markdown"
  // instead and this regex must catch that, not just the trailing wording. A validator function
  // against `err.message` directly, not a bare regex — assert.rejects tests a bare RegExp against
  // `String(error)`, which prepends "Error: " and would defeat the `^` anchor.
  await assert.rejects(
    toolNamed(tools, "zettel_append").call({ record: "diary", markdown: "   ", seat: "cc/mcp" }, ctx),
    (err: Error) => {
      assert.match(err.message, /^zettel append: empty markdown/);
      return true;
    },
  );
});

for (const signed of [false, true]) test(`zettel_append: positional Markdown is one write (${signed ? "sealed" : "unsigned"})`, async () => {
  const held = tmp("tools-placement-");
  const keysRoot = tmp("tools-placement-keys-");
  const custody = custodyHandlers(held, signed ? { keysRoot } : undefined);
  custody.birth("board", "julian");
  const dir = join(held, "board.zettel");
  const tools = zettelTools(custody, signed ? { keysRoot } : undefined);
  const ctx = ctxOver(held);
  const append = toolNamed(tools, "zettel_append");
  const rows = () => bodyReadings(readRecord(dir, { keysRoot }).doc);
  const args = { record: "board", seat: "julian" };
  await append.call({ ...args, markdown: "# Title\n\nExisting body" }, ctx);
  const title = rows().find((r) => r.text === "Title")!.handle;
  const before = readDir(dir).txns.length;
  const receipt = JSON.parse(await append.call({ ...args, after: title,
    markdown: "## Update\n\nSome **bold** text.\n\n- First\n- Second",
  }, ctx));
  assert.equal(readDir(dir).txns.length, before + 1);
  assert.ok(receipt.appended.length > 1);
  const inserted = rows();
  assert.deepEqual(inserted.filter((r) => r.text !== "").map((r) => r.text),
    ["Title", "Update", "Some bold text.", "First", "Second", "Existing body"]);
  assert.equal(inserted.find((r) => r.text === "Update")!.blockType, "heading-2");
  assert.equal(inserted.find((r) => r.text === "First")!.blockType, "list-item");
  const formatted = inserted.find((r) => r.text === "Some bold text.")!;
  assert.equal(attributesAt(readRecord(dir, { keysRoot }).doc, formatted.from + 5)["bold"], true);
  await append.call({ ...args, before: title, markdown: "Opening" }, ctx);
  assert.equal(rows()[0]!.text, "Opening");
  const count = readDir(dir).txns.length;
  for (const placement of [{ before: title, after: title }, { before: "missing" }, { after: 7 }]) {
    await assert.rejects(append.call({ ...args, ...placement, markdown: "Must not land" }, ctx));
    assert.equal(readDir(dir).txns.length, count);
  }
});

test("zettel_revise: real record state changes, unchanged is a no-op, island guard, and unknown-handle refusal", async () => {
  const held = tmp("tools-revise-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "revisable", seat: "cc/mcp" }, ctx);
  const dir = join(held, "revisable.zettel");
  const handle = growParagraph(dir, "cc/fixture", "old text here");

  const receipt = JSON.parse(await toolNamed(tools, "zettel_revise").call(
    { record: "revisable", handle, markdown: "new text here", seat: "cc/mcp" }, ctx)) as { revised: string };
  assert.equal(receipt.revised, handle);
  const rows1 = bodyReadings(loadDoc(readDir(dir).baseJson, readDir(dir).txns));
  assert.ok(rows1.some((r) => r.text === "new text here"), "the new text is really in the record");
  assert.ok(!rows1.some((r) => r.text === "old text here"), "the old text is really gone");

  // Unchanged: no write, receipt says so.
  const before = readDir(dir).txns.length;
  const same = JSON.parse(await toolNamed(tools, "zettel_revise").call(
    { record: "revisable", handle, markdown: "new text here", seat: "cc/mcp" }, ctx)) as { revised: string; unchanged?: boolean };
  assert.equal(same.unchanged, true);
  assert.equal(readDir(dir).txns.length, before, "an unchanged revise mints nothing");

  // A handle that names no block in this record.
  await assert.rejects(
    toolNamed(tools, "zettel_revise").call(
      { record: "revisable", handle: "advisor/claude.999", markdown: "x", seat: "cc/mcp" }, ctx),
    /no BLOCK/,
  );
});

test("zettel_revise: an optional message threads through to the txn's meta, same mechanism as zettel_rule's note", async () => {
  const held = tmp("tools-revise-message-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "messaged", seat: "cc/mcp" }, ctx);
  const dir = join(held, "messaged.zettel");
  const handle = growParagraph(dir, "cc/fixture", "before message");

  await toolNamed(tools, "zettel_revise").call(
    { record: "messaged", handle, markdown: "after message", seat: "cc/mcp", message: "why this changed" }, ctx);

  const written = readDir(dir).txns.find((t) => (JSON.parse(t.json) as { meta?: { door?: string } }).meta?.door === "revise/mcp");
  assert.ok(written, "the revise transaction landed");
  const meta = (JSON.parse(written!.json) as { meta: { message?: string } }).meta;
  assert.equal(meta.message, "why this changed", "withTxnMessage labelled the act, the way zettel_rule's note does");
});

test("zettel_remove: the block is really gone, and an unknown handle refuses", async () => {
  const held = tmp("tools-remove-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "prunable", seat: "cc/mcp" }, ctx);
  const dir = join(held, "prunable.zettel");
  const handle = growParagraph(dir, "cc/fixture", "gone soon");

  const receipt = JSON.parse(await toolNamed(tools, "zettel_remove").call(
    { record: "prunable", handle, seat: "cc/mcp" }, ctx)) as { removed: string };
  assert.equal(receipt.removed, handle);
  const rows = bodyReadings(loadDoc(readDir(dir).baseJson, readDir(dir).txns));
  assert.ok(!rows.some((r) => r.handle === handle), "the block is gone from the reading");

  await assert.rejects(
    toolNamed(tools, "zettel_remove").call({ record: "prunable", handle: "advisor/claude.999", seat: "cc/mcp" }, ctx),
    /no BLOCK/,
  );
});

// ── The liveness stale-guard, end to end (revise/remove's REQUIRED coverage) ─────────────────
//
// `julian`'s watermark (a delete immediately undone) leaves every position's liveness held by
// `julian` for the life of the record — same fixture shape as write-survivors.test.ts's own
// `recordWith(true)`. `commit()`'s stale-guard (blockedDeletes) refuses the WHOLE write before
// anything is minted, whenever a delete cannot win — so this is what a lower-sorting seat's
// revise/remove actually meets: a refusal that NAMES the survivor's holder, not a receipt that
// claims success while quietly leaving text behind. That is "the receipt reports the survivor
// rather than claiming success" for every write reachable through a single, synchronous MCP
// call — see `survivorReceipt`'s own doc comment (mcp-tools.ts) for why the residual re-read
// case (a stamp arriving strictly between this seat's read and its write) cannot be reached
// this way, and is proven directly below instead.
const WATERMARK_TEXT = "the paragraph under julian's watermark";

const watermarkedRecord = (held: string, name: string): { dir: string; handle: string } => {
  const dir = join(held, `${name}.zettel`);
  const handle = growParagraph(dir, "cc/fixture", WATERMARK_TEXT);
  const before = readDir(dir);
  const julian = new Client("julian", before.baseJson, before.txns);
  const row = bodyReadings(loadDoc(before.baseJson, before.txns)).find((r) => r.handle === handle)!;
  writeTxn(dir, julian.deleteRange(row.from, WATERMARK_TEXT.length, "test/fixture"));
  const undone = julian.undo("test/fixture");
  if (undone === null || "barrier" in undone) throw new Error("fixture: the watermark delete must be undoable");
  writeTxn(dir, undone.file);
  const after = readDir(dir);
  const stillThere = bodyReadings(loadDoc(after.baseJson, after.txns)).some((r) => r.text === WATERMARK_TEXT);
  assert.ok(stillThere, "the watermark must leave the text alone");
  return { dir, handle };
};

test("zettel_revise: an unwinnable delete is refused whole-write, not minted and then reported", async () => {
  const held = tmp("tools-revise-guard-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "guarded", seat: "cc/fixture" }, ctx);
  const { dir, handle } = watermarkedRecord(held, "guarded");

  await assert.rejects(
    toolNamed(tools, "zettel_revise").call(
      { record: "guarded", handle, markdown: "the replacement text", seat: "advisor/claude" }, ctx),
    (err: Error) => {
      // Anchored on "zettel revise:", not just the trailing wording: blockedDeleteRefusal derives
      // the verb from door.split("/")[0] (client-core.ts's documented door contract), so a
      // reversed door (e.g. "mcp/revise") would render "zettel mcp: ..." here instead.
      assert.match(err.message, /^zettel revise: \d+ positions? in this write carry a liveness stamp held by julian, which outranks this seat/);
      assert.match(err.message, /Nothing was written\./);
      return true;
    },
  );
  const rows = bodyReadings(loadDoc(readDir(dir).baseJson, readDir(dir).txns));
  assert.ok(rows.some((r) => r.text === WATERMARK_TEXT), "the block is untouched — nothing was woven together");
});

test("zettel_remove: the same whole-write refusal, so a receipt cannot announce a removal it did not achieve", async () => {
  const held = tmp("tools-remove-guard-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "guarded2", seat: "cc/fixture" }, ctx);
  const { dir, handle } = watermarkedRecord(held, "guarded2");

  await assert.rejects(
    toolNamed(tools, "zettel_remove").call({ record: "guarded2", handle, seat: "advisor/claude" }, ctx),
    // A validator function against `err.message` directly, not a bare regex handed to
    // assert.rejects — assert.rejects tests a bare RegExp against `String(error)`, which prepends
    // "Error: " and would defeat the `^` anchor. Anchored on "zettel remove:" for the same reason
    // as the revise test above.
    (err: Error) => {
      assert.match(err.message, /^zettel remove: \d+ positions? in this write carry a liveness stamp held by julian, which outranks this seat/);
      return true;
    },
  );
  const rows = bodyReadings(loadDoc(readDir(dir).baseJson, readDir(dir).txns));
  assert.ok(rows.some((r) => r.text === WATERMARK_TEXT), "nothing was removed");
});

// The residual TOCTOU window `survivorReceipt` defends — a stamp landing between this seat's
// read and its write — cannot be reached from one synchronous tool call (the test above proves
// the guard catches every case reachable that way). Proven directly instead, exactly as
// write-survivors.test.ts's own Layer-2 tests prove `survivorsOf`/`survivorLines` this way.
test("survivorReceipt: the JSON receipt names the survivor rather than claiming success", () => {
  const HANDLE_A = pid("advisor/claude", 1);
  const base = mkDoc(marker(pid("advisor/claude", 0), "paragraph"), text(HANDLE_A, "keep"));
  const ids = [0, 1, 2, 3].map((i) => pid("advisor/claude", 1 + i));
  const stamped = applyOp(
    applyOp(base, { op: "splice", deleteIds: ids, livenessId: pid("julian", 1) }),
    { op: "splice", deleteIds: [], reviveIds: ids, livenessId: pid("julian", 2) },
  );
  const file = {
    name: "cc/mcp.900.json",
    json: JSON.stringify({
      tv: 0, agent: "cc/mcp", range: "900", seq: 9,
      meta: { agent: "cc/mcp", door: "mcp/revise", origin: "revise" },
      ops: [{ op: "splice", deleteIds: ids, livenessId: { agent: "cc/mcp", counter: 900 } }],
    }),
  };
  const lost = applyOp(stamped, { op: "splice", deleteIds: ids, livenessId: pid("cc/mcp", 900) });

  // A CLEAN write: the same delete, applied with no competing stamp in the way (never
  // previously claimed, so it wins trivially) — the receipt this write actually gets.
  const cleanApplied = applyOp(base, { op: "splice", deleteIds: ids, livenessId: pid("cc/mcp", 900) });
  const clean = JSON.parse(survivorReceipt({ revised: "some-handle" }, cleanApplied, file, "revise")) as { revised: string; notRemoved?: string[] };
  assert.equal(clean.revised, "some-handle");
  assert.equal(clean.notRemoved, undefined, "a clean write's receipt carries no survivor field at all");

  const dirty = JSON.parse(survivorReceipt({ revised: "some-handle" }, lost, file, "revise")) as
    { revised: string; notRemoved: string[]; warning: string };
  assert.equal(dirty.revised, "some-handle", "the receipt still names what was attempted");
  assert.equal(dirty.notRemoved.length, 4, "every lost delete is named, not swallowed");
  assert.match(dirty.warning, /NOT REMOVED: 4 of 4 positions this revise tried to delete are still live/);
  assert.match(dirty.warning, /held by: julian/);
});

test("zettel_resolve / zettel_reopen / zettel_react / zettel_retract / zettel_rule / zettel_edit_reply", async () => {
  const held = tmp("tools-marginalia-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "cards", seat: "cc/mcp" }, ctx);
  const dir = join(held, "cards.zettel");
  const blockHandle = growParagraph(dir, "cc/fixture", "a commentable paragraph");

  // --- resolve / reopen ---
  const commented = JSON.parse(await toolNamed(tools, "zettel_comment").call(
    { record: "cards", handle: blockHandle, text: "first comment", seat: "cc/mcp" }, ctx)) as { thread: string };
  const thread = commented.thread;

  const resolved = JSON.parse(await toolNamed(tools, "zettel_resolve").call(
    { record: "cards", handle: thread, seat: "cc/mcp" }, ctx)) as { resolved: string };
  assert.equal(resolved.resolved, thread);
  let threads = readThreads(loadDoc(readDir(dir).baseJson, readDir(dir).txns));
  assert.equal(threads.find((t) => t.handle === thread)?.resolved, true);

  const reopened = JSON.parse(await toolNamed(tools, "zettel_reopen").call(
    { record: "cards", handle: thread, seat: "cc/mcp" }, ctx)) as { reopened: string };
  assert.equal(reopened.reopened, thread);
  threads = readThreads(loadDoc(readDir(dir).baseJson, readDir(dir).txns));
  assert.equal(threads.find((t) => t.handle === thread)?.resolved, false);

  // --- react: to the thread's own opening comment (target = thread handle) ---
  const reacted = JSON.parse(await toolNamed(tools, "zettel_react").call(
    { record: "cards", thread, target: thread, emoji: "👍", seat: "cc/mcp" }, ctx)) as { reacted: boolean; emoji: string };
  assert.equal(reacted.reacted, true);
  threads = readThreads(loadDoc(readDir(dir).baseJson, readDir(dir).txns));
  const reactedThread = threads.find((t) => t.handle === thread)!;
  assert.ok(reactedThread.reactions.some((r) => r.emoji === "👍"));

  // A target from a DIFFERENT thread refuses (cmdReact's cross-thread guard, index.ts ~1214).
  const blockHandle2 = growParagraph(dir, "cc/fixture", "a second commentable paragraph");
  const commented2 = JSON.parse(await toolNamed(tools, "zettel_comment").call(
    { record: "cards", handle: blockHandle2, text: "second comment", seat: "cc/mcp" }, ctx)) as { thread: string };
  await assert.rejects(
    toolNamed(tools, "zettel_react").call(
      { record: "cards", thread, target: commented2.thread, emoji: "👍", seat: "cc/mcp" }, ctx),
    /not a target in thread/,
  );

  // --- edit_reply: the first reply is thread's own body, addressed by its own reply= handle ---
  const beforeEdit = readThreads(loadDoc(readDir(dir).baseJson, readDir(dir).txns)).find((t) => t.handle === thread)!;
  const replyHandle = beforeEdit.replies[0]!.handle;
  const edited = JSON.parse(await toolNamed(tools, "zettel_edit_reply").call(
    { record: "cards", thread, reply: replyHandle, markdown: "an edited first comment", seat: "cc/mcp" }, ctx)) as { edited: string };
  assert.equal(edited.edited, replyHandle);
  const afterEdit = readThreads(loadDoc(readDir(dir).baseJson, readDir(dir).txns)).find((t) => t.handle === thread)!;
  assert.equal(afterEdit.replies[0]!.text, "an edited first comment");

  // --- retract: two-positional form retracts just the reply ---
  const retractedReply = JSON.parse(await toolNamed(tools, "zettel_retract").call(
    { record: "cards", handle: thread, reply: replyHandle, seat: "cc/mcp" }, ctx)) as { retracted: string; thread: string };
  assert.equal(retractedReply.retracted, replyHandle);
  // showDeleted:true -- a retracted reply drops out of the default reading entirely (Reply.deleted
  // exists precisely to distinguish it, but only when the caller asks to see tombstones at all).
  const afterRetractReply = readThreads(loadDoc(readDir(dir).baseJson, readDir(dir).txns), { showDeleted: true })
    .find((t) => t.handle === thread)!;
  assert.equal(afterRetractReply.replies.find((r) => r.handle === replyHandle)?.deleted, true);

  // --- retract: one-positional form, grain governs — retracts the WHOLE second thread ---
  const retractedThread = JSON.parse(await toolNamed(tools, "zettel_retract").call(
    { record: "cards", handle: commented2.thread, seat: "cc/mcp" }, ctx)) as { retracted: string };
  assert.equal(retractedThread.retracted, commented2.thread);
  const afterRetractThread = readThreads(loadDoc(readDir(dir).baseJson, readDir(dir).txns), { showDeleted: true })
    .find((t) => t.handle === commented2.thread)!;
  assert.equal(afterRetractThread.deleted, true);

  // --- rule: a question card built by markdown append (one level of list nesting), marked
  // kind=question through the fixture kernel (no zettel_mark tool exists in this chunk) ---
  const askerSeat = "cc/asker";
  const beforeRule = readDir(dir);
  const authorClient = new Client(askerSeat, beforeRule.baseJson, beforeRule.txns);
  writeTxn(dir, authorClient.append("- Which color?\n  - red\n  - blue", "test/fixture"));
  const afterQuestion = readDir(dir);
  const qRows = bodyReadings(loadDoc(afterQuestion.baseJson, afterQuestion.txns));
  const questionRow = qRows.find((r) => r.text === "Which color?")!;
  const redRow = qRows.find((r) => r.text === "red")!;
  const markClient = new Client(askerSeat, afterQuestion.baseJson, afterQuestion.txns);
  writeTxn(dir, markClient.setMarkerMark(questionRow.markerOffset, "kind", "question", "test/fixture"));

  const ruled = JSON.parse(await toolNamed(tools, "zettel_rule").call(
    { record: "cards", handle: redRow.handle, seat: "cc/mcp", note: "a ruling note" }, ctx)) as
    { ruled: string; question: string; thread: string; decidedFor: string };
  assert.equal(ruled.ruled, redRow.handle);
  assert.equal(ruled.question, questionRow.handle);
  assert.equal(ruled.decidedFor, askerSeat, "the summoned seat is the question marker's minting agent");
  const ruledThreads = readThreads(loadDoc(readDir(dir).baseJson, readDir(dir).txns));
  const ruleThread = ruledThreads.find((t) => t.handle === ruled.thread);
  assert.ok(ruleThread, "the ruling minted a thread");
  assert.ok(
    ruleThread!.replies.some((r) => r.blocks.some((b) => (b.objects ?? []).some((o) => o.seat === askerSeat))),
    "the asker was summoned (as a mention object) in the ruling thread",
  );

  // rule refuses a handle with no two-hop question-parent chain.
  await assert.rejects(
    toolNamed(tools, "zettel_rule").call({ record: "cards", handle: blockHandle, seat: "cc/mcp" }, ctx),
    /not an option of a question/,
  );
});

// ── Final-review fix wave, Finding 1: zettel_reply / zettel_edit_reply must not leak the
// model's raw parser vocabulary — a garbage handle must refuse with requireHandle's own
// sentence (naming the door and where a real handle is printed), never
// `parsePositionId: ...` or the island builder's own "not in doc" wording. ──────────────────
test("zettel_reply: a garbage handle refuses with a sentence, not the parser's raw vocabulary", async () => {
  const held = tmp("tools-reply-garbage-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "chat", seat: "cc/mcp" }, ctx);

  await assert.rejects(
    toolNamed(tools, "zettel_reply").call(
      { record: "chat", handle: "nonsense-thread", markdown: "hello", seat: "cc/mcp" }, ctx),
    (err: Error) => {
      assert.doesNotMatch(err.message, /parsePositionId/, "the position parser's vocabulary must never reach a user");
      assert.doesNotMatch(err.message, /not in doc \(placed or unplaced\)/, "the island builder's raw refusal must never reach a user");
      assert.match(err.message, /^reply: /, "the requireHandle sentence names the door");
      assert.match(err.message, /zettel_read view="comments"/, "names where a real handle is printed, MCP-worded");
      return true;
    },
  );
});

test("zettel_edit_reply: a garbage handle in either slot refuses with a sentence, not the parser's raw vocabulary", async () => {
  const held = tmp("tools-edit-reply-garbage-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "cards2", seat: "cc/mcp" }, ctx);
  const dir = join(held, "cards2.zettel");
  const blockHandle = growParagraph(dir, "cc/fixture", "a commentable paragraph, take two");
  const commented = JSON.parse(await toolNamed(tools, "zettel_comment").call(
    { record: "cards2", handle: blockHandle, text: "a first comment", seat: "cc/mcp" }, ctx)) as { thread: string };

  // garbage in the thread slot
  await assert.rejects(
    toolNamed(tools, "zettel_edit_reply").call(
      { record: "cards2", thread: "nonsense-thread", reply: "nonsense-reply", markdown: "x", seat: "cc/mcp" }, ctx),
    (err: Error) => {
      assert.doesNotMatch(err.message, /parsePositionId/);
      assert.doesNotMatch(err.message, /not in doc \(placed or unplaced\)/);
      assert.match(err.message, /^edit-reply: /);
      return true;
    },
  );

  // a valid THREAD handle where a REPLY is expected — the reply slot must refuse it as the
  // wrong grain, not hand it to the Client verb's own parser.
  await assert.rejects(
    toolNamed(tools, "zettel_edit_reply").call(
      { record: "cards2", thread: commented.thread, reply: commented.thread, markdown: "x", seat: "cc/mcp" }, ctx),
    (err: Error) => {
      assert.doesNotMatch(err.message, /parsePositionId/);
      assert.doesNotMatch(err.message, /not in doc \(placed or unplaced\)/);
      assert.match(err.message, /^edit-reply: /);
      assert.match(err.message, /names a THREAD/);
      return true;
    },
  );
});

// ── Final-review fix wave, Finding 2: a wrong-handle refusal through an MCP tool must not
// print the held record's private directory (spec §5), and must name the MCP surface's own
// next command rather than a CLI one. ────────────────────────────────────────────────────────
test("a wrong-handle refusal through an MCP tool never prints the held root path, and names zettel_read view=\"handles\"", async () => {
  const held = tmp("tools-refusal-privacy-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "secret", seat: "cc/mcp" }, ctx);
  const dir = join(held, "secret.zettel");

  await assert.rejects(
    toolNamed(tools, "zettel_revise").call(
      { record: "secret", handle: "advisor/claude.999", markdown: "x", seat: "cc/mcp" }, ctx),
    (err: Error) => {
      assert.doesNotMatch(err.message, new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")), "must not print the held record's directory");
      assert.match(err.message, /zettel_read view="handles"/, "must name the MCP surface's own next command");
      return true;
    },
  );
});

// ── Chunk C, fix 8: export containment (fix 1) travels through the tool ─────────────────────
test("zettel_export_record: the inside-held-root containment refusal travels the wire", async () => {
  const held = tmp("tools-export-contain-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "notebook2", seat: "cc/mcp" }, ctx);

  // custody.exportTo (fix 1) refuses a dest that resolves INSIDE the held root -- this is not a
  // second refusal implemented in the tool, it is the same custody-layer refusal reached through
  // the MCP tool interface rather than the butler HTTP route.
  const dest = join(held, "escaped.zettel");
  await assert.rejects(
    toolNamed(tools, "zettel_export_record").call({ record: "notebook2", dest }, ctx),
    /inside the held root/,
  );
  assert.ok(!existsSync(dest), "the refused export planted nothing");
});

// ── Task 6: Kasten signs at the door, plus zettel_grant (spec §3a, §4, §5, §7) ──────────────
//
// A SIGNED record only exists when `custody.birth` is configured with a `keysRoot` (controller
// Ruling 1) — every test in this section births through `custodyHandlers(held, { keysRoot })`,
// never the bare `custodyHandlers(held)` the rest of this file uses. `identity` is threaded into
// `zettelTools` the same way. The rest of this file's 14 tests (all built over
// `custodyHandlers(held)` with no `identity`, i.e. UNSIGNED records and the ORIGINAL 2-arg
// `zettelTools(custody)` call) are, unmodified, the "unsigned-record tools byte-identical" gate
// this task's brief names explicitly — every one of them stayed green (verified above this
// section was added), never touching writeAtDoor's signing branch at all.

// CLEAR, DELIBERATELY, AND PERMANENTLY SO (task 10's ruling). The doors now seal — that is what
// `sealed-doors.test.ts` is for, and it carries the sealed twin of every claim below that has
// one (a write lands under an epoch, a grant wraps, a revoke mints and evicts, a regime mismatch
// is refused at both doors). This helper stays CLEAR because its dependants are about the tv:1
// CHAIN specifically: they assert `"tv":1` on disk, hand-sign tv:1 files with `signTxnFile` to
// force a frontier or a foreign key, and replay through a keyless `loadDoc`. Flipping them would
// not strengthen them — it would delete them and leave a differently-named test in their place.
// The individual `clear: true` sites further down each carry their own one-line reason.

/** A signed record: `custody.birth` (Ruling 1) mints the founding self-grant with `founder`'s
 *  own keystore key. Returns the tools/ctx/dir this section's tests share. */
const signedRecord = (
  held: string, keysRoot: string, name: string, founder: string,
): { readonly tools: readonly McpTool[]; readonly ctx: McpCtx; readonly dir: string } => {
  const custody = custodyHandlers(held, { keysRoot });
  const tools = zettelTools(custody, { keysRoot });
  const ctx = ctxOver(held);
  const dir = join(held, `${name}.zettel`);
  const receipt = custody.birth(name, founder, { clear: true });
  assert.ok(receipt.keyPath, "custody.birth with a keysRoot signs by default (Ruling 1)");
  assert.equal(receipt.regime, "clear");
  return { tools, ctx, dir };
};

test("zettel_grant: the founder grants a HIGHER-sorting seat, and the grantee's write verifies on disk (tv:1, chain-valid)", async () => {
  const held = tmp("tools-grant-founder-");
  const keysRoot = tmp("tools-grant-founder-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust", "julian");

  // "nik" sorts ABOVE "julian" -- exactly the case only a founder may admit (spec §3a rule 1).
  const granted = JSON.parse(await toolNamed(tools, "zettel_grant").call(
    { record: "trust", seat: "julian", grantee: "nik" }, ctx)) as { granted: string; by: string };
  assert.deepEqual(granted, { granted: "nik", by: "julian" });

  // nik's write through an ordinary write tool (zettel_append) actually lands, and verifies —
  // on disk, via classifyRecord, not via the tool's own receipt.
  const before = readDir(dir).txns.length;
  await toolNamed(tools, "zettel_append").call({ record: "trust", markdown: "nik wrote this.", seat: "nik" }, ctx);
  const after = readDir(dir);
  assert.ok(after.txns.length > before, "nik's write really landed");
  for (const t of after.txns) assert.match(t.json, /"tv":1/, `${t.name} must be tv:1 in a signed record`);

  const cls = classifyRecord(after.txns);
  assert.equal(cls.kind, "signed");
  if (cls.kind !== "signed") throw new Error("unreachable");
  assert.equal(cls.founder, "julian");
  assert.equal(cls.quarantined.length, 0, `nothing should quarantine: ${JSON.stringify(cls.quarantined)}`);
  const rows = bodyReadings(loadDoc(after.baseJson, after.txns));
  assert.ok(rows.some((r) => r.text === "nik wrote this."), "nik's paragraph is really in the record");
});

// ── Row 141: a granted seat is mentionable, and an unlinked mention refuses ───────────────────

// THE GATE THE ROW SPECIFIES, and the exact shape that failed on 2026-09-13: an agent seat granted
// in a record it has never written in. Before this, `@archivist/claude` here stayed plain
// characters, `mentionedSeats` returned nothing, and every layer answered ok. The mention is
// asserted against the LANDED TRANSACTION — not against the tool's receipt, which was the thing
// that lied.
//
// Narrowed 2026-09-28 (board row 180): the second half asked `decideDispatch` whether the mention
// would summon a process. There is no in-app runner to summon any more, so the arm went with
// `dispatch.ts`. What is left is the half that was always the point — that the mention really lands
// in the record, and that the composer mints the same object the door does.
test("a granted seat that has never written is mentionable through the door, and the mention really lands", async () => {
  const held = tmp("tools-mention-granted-");
  const keysRoot = tmp("tools-mention-granted-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust", "julian");

  await toolNamed(tools, "zettel_append").call({ record: "trust", markdown: "A paragraph.", seat: "julian" }, ctx);
  await toolNamed(tools, "zettel_grant").call({ record: "trust", seat: "julian", grantee: "archivist/claude" }, ctx);

  // The seat is granted and has STILL written nothing: it is absent from `seatsInDoc`, which is
  // precisely the case the old door could not see.
  const beforeDoc = loadDoc(readDir(dir).baseJson, readDir(dir).txns);
  assert.ok(!seatsInDoc(beforeDoc).includes("archivist/claude"), "the fixture must have the staff seat absent from the doc");

  const handle = bodyReadings(beforeDoc).find((r) => r.text === "A paragraph.")!.handle;
  const commentReceipt = JSON.parse(await toolNamed(tools, "zettel_comment").call(
    { record: "trust", handle, text: "@archivist/claude please look at this.", seat: "julian" }, ctx));

  const landed = readDir(dir).txns;
  const woken = landed.flatMap((t) => mentionedSeats(parseAnyTxn(t.json)));
  assert.ok(woken.includes("archivist/claude"),
    `the mention must summon the granted seat; landed transactions mention ${JSON.stringify(woken)}`);
  assert.deepEqual(woken.filter((seat) => seat === "archivist/claude"), ["archivist/claude"]);

  // The menu set and shared parser mint the same object as the MCP door.
  const seats = mentionableFrom([], [], seatsInDoc(beforeDoc), "julian", ["archivist/claude"]).map((row) => row.seat);
  const composerBlocks = parseMentions([{ text: "@archivist/claude please look at this.", spans: [] }], mentionableSeats(seats));
  const composerClient = new Client("julian", readDir(dir).baseJson, readDir(dir).txns);
  const composerFile = composerClient.replyBlocks(commentReceipt.thread, composerBlocks, "editor/replyBlocks");
  const objects = (json: string): string[] => {
    const emitted: string[] = [];
    JSON.parse(json, (_key, value: unknown) => {
      if (value && typeof value === "object" && (value as { kind?: string }).kind === "inline-object") {
        const { id: _id, ...object } = value as { id: unknown; kind: string };
        emitted.push(JSON.stringify(object));
      }
      return value;
    });
    return emitted;
  };
  assert.deepEqual(objects(landed.at(-1)!.json), objects(composerFile.json), "composer and MCP emit byte-identical mention objects");
});

test("MCP links roster and actively waiting seats before either has written", async () => {
  const held = tmp("tools-mention-presence-");
  const custody = custodyHandlers(held);
  custody.birth("presence", "julian", { clear: true });
  const dir = join(held, "presence.zettel");
  const waits = createWaiters();
  const waiting = waits.wait({ dir, seat: "cc/waiting", maxSeconds: 1, read: () => [] }).catch(() => null);
  const tools = zettelTools(custody, undefined, undefined, waits);
  const ctx = { ...ctxOver(held), seatsHere: () => ["cc/roster"] };
  try {
    await toolNamed(tools, "zettel_post").call({ record: "presence", seat: "julian", text: "@cc/roster and @cc/waiting" }, ctx);
    assert.deepEqual(mentionedSeats(parseAnyTxn(readDir(dir).txns.at(-1)!.json)), ["cc/roster", "cc/waiting"]);
  } finally {
    waits.close();
    await waiting;
  }
});

test("unsupported Markdown structure refuses before any transaction is written", async () => {
  const held = tmp("tools-unknown-structure-");
  const { tools, ctx, dir } = signedRecord(held, tmp("tools-unknown-keys-"), "draft", "julian");
  const append = toolNamed(tools, "zettel_append");
  const revise = toolNamed(tools, "zettel_revise");
  await append.call({ record: "draft", seat: "julian", markdown: "A paragraph." }, ctx);
  const handle = bodyReadings(readRecord(dir).doc).find((row) => row.text === "A paragraph.")!.handle;
  const count = () => readDir(dir).txns.length;
  const before = count();
  for (const [markdown, spelling] of [
    ["<details><summary>Why</summary>", "<details>"], ["<summary>Why</summary>", "<summary>"],
    ["<table><tr><td>x</td></tr></table>", "<table>"], ["<div>why</div>", "<div>"],
    ["+++note", "+++note"],
  ]) {
    await assert.rejects(append.call({ record: "draft", seat: "julian", markdown }, ctx),
      (err: Error) => { assert.ok(err.message.startsWith(`${spelling} is not a spelling this door knows; write `)); return true; });
    assert.equal(count(), before, `${spelling} did not write`);
  }
  assert.equal(count(), before);
  const proseReceipt = await append.call({ record: "draft", seat: "julian", markdown: "a < b in a paragraph" }, ctx);
  assert.ok(JSON.parse(proseReceipt).appended.length);
  assert.equal(count(), before + 1);
  await assert.rejects(revise.call({ record: "draft", seat: "julian", handle, markdown: ":::note\nNew text" }, ctx),
    /:::note is not a spelling this door knows; write /);
  assert.equal(count(), before + 1);
  assert.equal(bodyReadings(readRecord(dir).doc).find((row) => row.handle === handle)?.text, "A paragraph.");
});

test("a mention of a known seat that did not link refuses, naming the seat, and writes nothing", async () => {
  const held = tmp("tools-mention-refuse-");
  const keysRoot = tmp("tools-mention-refuse-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust", "julian");
  await toolNamed(tools, "zettel_append").call({ record: "trust", markdown: "A paragraph.", seat: "julian" }, ctx);
  const doc = loadDoc(readDir(dir).baseJson, readDir(dir).txns);
  const handle = bodyReadings(doc).find((r) => r.text === "A paragraph.")!.handle;

  await toolNamed(tools, "zettel_grant").call({ record: "trust", seat: "julian", grantee: "archivist/claude" }, ctx);
  const append = toolNamed(tools, "zettel_append");
  const beforeKnown = readDir(dir).txns.length;
  await assert.rejects(append.call({ record: "trust", markdown: "Ask @archivist/claude", seat: "julian" }, ctx),
    /archivist\/claude is granted here but was not linked — write the @seat in zettel_comment or zettel_reply/);
  assert.equal(readDir(dir).txns.length, beforeKnown);

  // An @ in front of a word that is nobody's seat is ordinary prose and must stay writable —
  // the arm that stops this refusal making text unwritable.
  const before = readDir(dir).txns.length;
  const nobodyReceipt = await toolNamed(tools, "zettel_comment").call(
    { record: "trust", handle, text: "mail me at me@example.com, around @nobody", seat: "julian" }, ctx);
  assert.ok(JSON.parse(nobodyReceipt).thread);
  assert.ok(readDir(dir).txns.length > before, "prose containing @ must still land");
  const last = readDir(dir).txns.at(-1)!;
  assert.deepEqual(mentionedSeats(parseAnyTxn(last.json)), []);
});

test("zettel_grant: a MEMBER granting a higher-sorting seat is refused at the door with the rank sentence", async () => {
  const held = tmp("tools-grant-member-");
  const keysRoot = tmp("tools-grant-member-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust2", "julian");

  await toolNamed(tools, "zettel_grant").call({ record: "trust2", seat: "julian", grantee: "nik" }, ctx);
  const before = readDir(dir).txns.length;

  // nik (a member, not the founder) tries to grant "zz" -- "zz" sorts ABOVE "nik", the rank rule
  // nik does not get founder's exemption from (spec §3a rule 1).
  await assert.rejects(
    toolNamed(tools, "zettel_grant").call({ record: "trust2", seat: "nik", grantee: "zz" }, ctx),
    (err: Error) => {
      assert.match(err.message, /rank/i);
      assert.match(err.message, /founder/i, "names the founder exemption (FOUNDER_EXEMPT_NOTE)");
      return true;
    },
  );
  assert.equal(readDir(dir).txns.length, before, "a refused grant mints nothing");

  // "zz" was never actually granted -- its write is refused the same way an ungranted seat's is.
  await assert.rejects(
    toolNamed(tools, "zettel_append").call({ record: "trust2", markdown: "zz's write", seat: "zz" }, ctx),
    /zz holds no granted key in this record/,
  );
});

test("zettel_grant: granting an already-bound seat a DIFFERENT key is refused (one seat, one key)", async () => {
  const held = tmp("tools-grant-onekey-");
  const keysRoot = tmp("tools-grant-onekey-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust3", "julian");

  await toolNamed(tools, "zettel_grant").call({ record: "trust3", seat: "julian", grantee: "nik" }, ctx);
  const before = readDir(dir).txns.length;

  const foreignKey = mintKeypair().publicKey;
  await assert.rejects(
    toolNamed(tools, "zettel_grant").call(
      { record: "trust3", seat: "julian", grantee: "nik", key: foreignKey }, ctx),
    /already holds a granted key.*one seat, one key/is,
  );
  assert.equal(readDir(dir).txns.length, before, "a refused grant mints nothing");

  // Re-granting the SAME key nik already holds is not a conflict -- the door allows it, and (task-6
  // review Finding 2 / controller Ruling 10) the fold now agrees: a same-key duplicate grant binds
  // nothing new and does not quarantine. Actually exercised, not just claimed.
  const keyFor2 = keyFor("nik", keysRoot);
  const receipt = JSON.parse(await toolNamed(tools, "zettel_grant").call(
    { record: "trust3", seat: "julian", grantee: "nik", key: keyFor2.publicKey }, ctx)) as { granted: string; by: string };
  assert.deepEqual(receipt, { granted: "nik", by: "julian" });
  const after = readDir(dir).txns;
  assert.equal(after.length, before + 1, "the idempotent re-grant DOES mint a file (the door does not dedupe)");
  const cls = classifyRecord(after);
  assert.equal(cls.kind, "signed");
  if (cls.kind !== "signed") throw new Error("unreachable");
  assert.equal(cls.quarantined.length, 0, `a same-key re-grant must not be landfill: ${JSON.stringify(cls.quarantined)}`);
  assert.equal(cls.authorized.get("nik")?.[0], keyFor2.publicKey);
});

test("zettel_append: an ungranted seat's write is refused at the door with the no-key sentence", async () => {
  const held = tmp("tools-grant-nokey-");
  const keysRoot = tmp("tools-grant-nokey-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust4", "julian");

  const before = readDir(dir).txns.length;
  await assert.rejects(
    toolNamed(tools, "zettel_append").call({ record: "trust4", markdown: "a stranger's write", seat: "cc/stranger" }, ctx),
    /cc\/stranger holds no granted key in this record; ask a member to zettel_grant one/,
  );
  assert.equal(readDir(dir).txns.length, before, "a refused write mints nothing");
});

// ── Task 7: `zettel_revoke` and the unified door sentences (spec §5) ────────────────────────
//
// `signedRecord`'s founder is always "julian" in this section; a granted member's writes are
// crafted directly (Client + signTxnFile, a forced range) rather than through `zettel_append`, so
// each test can PIN the exact frontier number instead of asserting merely "some positive number" —
// mirrors `relay.test.ts`'s and `txn-door.test.ts`'s own `writeAt` fixture idiom.
const writeAtRange = (
  baseJson: string, txns: readonly { name: string; json: string }[],
  seat: string, key: { publicKey: string; privateKeyPem: string }, range: string, text: string,
): { name: string; json: string } => {
  const f = new (Client)(seat, baseJson, txns).append(text, "test/revoke", 0);
  const edited = f.json.replace(/"range":"[^"]*"/, `"range":"${range}"`);
  return signTxnFile({ name: f.name.replace(/\.[^.]+\.json$/, `.${range}.json`), json: edited }, { key: key.publicKey }, key.privateKeyPem);
};

test("zettel_revoke: the founder revokes a granted member; frontier is pinned from the fixture, and the receipt carries all three verbatim sentences", async () => {
  const held = tmp("tools-revoke-founder-");
  const keysRoot = tmp("tools-revoke-founder-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust-revoke", "julian");

  await toolNamed(tools, "zettel_grant").call({ record: "trust-revoke", seat: "julian", grantee: "nik" }, ctx);

  // nik writes two txns at FORCED ranges "0-2" and "3-5" -- the frontier this fixture demands is
  // exactly 5, the higher of the two `rangeEnd`s, never merely "some positive number."
  const nikKey = keyFor("nik", keysRoot);
  const { baseJson: b1, txns: t1 } = readDir(dir);
  const w1 = writeAtRange(b1, t1, "nik", nikKey, "0-2", "nik's first line");
  writeTxn(dir, w1);
  const { baseJson: b2, txns: t2 } = readDir(dir);
  const w2 = writeAtRange(b2, t2, "nik", nikKey, "3-5", "nik's second line");
  writeTxn(dir, w2);
  assert.equal(rangeEnd("3-5"), 5, "fixture sanity: the pinned frontier is 5");

  const before = readDir(dir).txns.length;
  const receipt = JSON.parse(await toolNamed(tools, "zettel_revoke").call(
    { record: "trust-revoke", seat: "julian", target: "nik" }, ctx)) as {
      revoked: string; by: string; frontier: number;
      frontierSentence: string; claimSentence: string; readForeverSentence: string;
    };
  assert.equal(receipt.revoked, "nik");
  assert.equal(receipt.by, "julian");
  assert.equal(receipt.frontier, 5, "the pinned frontier, computed from the local replica");
  assert.equal(readDir(dir).txns.length, before + 1, "the revoke minted exactly one new file");

  // THE THREE VERBATIM SENTENCES (task-7 brief) -- byte-matched, never paraphrased.
  assert.equal(
    receipt.frontierSentence,
    "revoked nik at frontier 5: their transactions numbered above 5 are quarantined everywhere this revocation reaches",
  );
  assert.equal(
    receipt.claimSentence,
    "the frontier is your claim of the highest counter you held; a false-low frontier vandalizes the reading, not the record",
  );
  assert.equal(
    receipt.readForeverSentence,
    "revocation does not revoke reading: anyone holding this record's id can read everything it ever writes; " +
    "read-eviction needs a new record (succession) or E2E encryption (future slice)",
  );

  // The record itself agrees: nik is revoked at frontier 5 in the fold, naming the SAME grant
  // txn `zettel_grant` minted above; the two writes at (0-2, 3-5) stay valid forever (at-or-
  // under), and nothing above 5 exists yet to fall.
  const after = readDir(dir).txns;
  const cls = classifyRecord(after);
  assert.equal(cls.kind, "signed");
  if (cls.kind !== "signed") throw new Error("unreachable");
  const revokedInfo = cls.revoked.get("nik");
  assert.equal(revokedInfo?.frontier, 5);
  assert.equal(revokedInfo?.by, "julian");
  assert.ok(revokedInfo !== undefined && after.some((t) => t.name === revokedInfo.grant), "revoked.grant names a real file in the record");
  assert.equal(cls.quarantined.length, 0, `nothing should quarantine yet: ${JSON.stringify(cls.quarantined)}`);
});

test("zettel_revoke: a non-founder revoking a higher-sorting seat is refused with the rank sentence, and mints nothing", async () => {
  const held = tmp("tools-revoke-rank-");
  const keysRoot = tmp("tools-revoke-rank-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust-revoke-rank", "julian");

  await toolNamed(tools, "zettel_grant").call({ record: "trust-revoke-rank", seat: "julian", grantee: "nik" }, ctx);
  await toolNamed(tools, "zettel_grant").call({ record: "trust-revoke-rank", seat: "julian", grantee: "zz" }, ctx);
  const before = readDir(dir).txns.length;

  // "zz" does not sort strictly below "nik" -- nik has no authority to revoke it, and nik is not
  // the founder, and this is not a self-revoke.
  await assert.rejects(
    toolNamed(tools, "zettel_revoke").call({ record: "trust-revoke-rank", seat: "nik", target: "zz" }, ctx),
    (err: Error) => {
      assert.match(err.message, /revoke:/);
      assert.match(err.message, /rank rule|does not sort strictly below/);
      return true;
    },
  );
  assert.equal(readDir(dir).txns.length, before, "a refused revoke mints nothing");
  const cls = classifyRecord(readDir(dir).txns);
  assert.equal(cls.kind, "signed");
  if (cls.kind !== "signed") throw new Error("unreachable");
  assert.equal(cls.revoked.size, 0, "zz was never actually revoked");
});

test("zettel_revoke: self-revoke succeeds even for a non-founder member", async () => {
  const held = tmp("tools-revoke-self-");
  const keysRoot = tmp("tools-revoke-self-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust-revoke-self", "julian");

  await toolNamed(tools, "zettel_grant").call({ record: "trust-revoke-self", seat: "julian", grantee: "nik" }, ctx);

  const receipt = JSON.parse(await toolNamed(tools, "zettel_revoke").call(
    { record: "trust-revoke-self", seat: "nik", target: "nik" }, ctx)) as { revoked: string; by: string; frontier: number };
  assert.equal(receipt.revoked, "nik");
  assert.equal(receipt.by, "nik");
  assert.equal(receipt.frontier, 0, "nik held no valid writes at all -- frontier is 0");

  const cls = classifyRecord(readDir(dir).txns);
  assert.equal(cls.kind, "signed");
  if (cls.kind !== "signed") throw new Error("unreachable");
  assert.equal(cls.revoked.get("nik")?.by, "nik");
});

test("zettel_revoke: the founder self-revoking does not unfound the record", async () => {
  const held = tmp("tools-revoke-founder-self-");
  const keysRoot = tmp("tools-revoke-founder-self-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust-revoke-founder-self", "julian");

  const receipt = JSON.parse(await toolNamed(tools, "zettel_revoke").call(
    { record: "trust-revoke-founder-self", seat: "julian", target: "julian" }, ctx)) as { revoked: string; by: string };
  assert.equal(receipt.revoked, "julian");

  const cls = classifyRecord(readDir(dir).txns);
  assert.equal(cls.kind, "signed", "the founding txn's own validity is untouched by a self-revoke");
  if (cls.kind !== "signed") throw new Error("unreachable");
  assert.equal(cls.founder, "julian");
});

test("zettel_revoke: revoking a seat that holds no chain-valid grant is refused, mints nothing", async () => {
  const held = tmp("tools-revoke-nomember-");
  const keysRoot = tmp("tools-revoke-nomember-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust-revoke-nomember", "julian");
  const before = readDir(dir).txns.length;

  await assert.rejects(
    toolNamed(tools, "zettel_revoke").call({ record: "trust-revoke-nomember", seat: "julian", target: "ghost" }, ctx),
    /revoke:.*ghost holds no chain-valid grant/,
  );
  assert.equal(readDir(dir).txns.length, before, "a refused revoke mints nothing");
});

test("zettel_comment on a signed record: comment + reply both land tv:1 and chain-valid on disk", async () => {
  const held = tmp("tools-grant-comment-");
  const keysRoot = tmp("tools-grant-comment-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust5", "julian");

  await toolNamed(tools, "zettel_append").call({ record: "trust5", markdown: "a commentable line.", seat: "julian" }, ctx);
  const grown = readDir(dir);
  const row = bodyReadings(loadDoc(grown.baseJson, grown.txns)).find((r) => r.text === "a commentable line.");
  assert.ok(row, "the fixture paragraph landed");

  const commented = JSON.parse(await toolNamed(tools, "zettel_comment").call(
    { record: "trust5", handle: row!.handle, text: "a signed comment", seat: "julian" }, ctx)) as { thread: string };
  assert.ok(commented.thread.length > 0);

  const after = readDir(dir);
  const cls = classifyRecord(after.txns);
  assert.equal(cls.kind, "signed");
  if (cls.kind !== "signed") throw new Error("unreachable");
  assert.equal(cls.quarantined.length, 0, `nothing should quarantine: ${JSON.stringify(cls.quarantined)}`);
  const commentFiles = after.txns.filter((t) => (JSON.parse(t.json) as { meta?: { door?: string } }).meta?.door === "comment/mcp");
  assert.equal(commentFiles.length, 2, "both the comment and its first reply landed");
  for (const t of commentFiles) {
    assert.match(t.json, /"tv":1/);
    assert.ok(cls.valid.has(t.name), `${t.name} must chain-validate`);
  }
});

test("zettel_list_records: signed and unsigned records on the same shelf report their own signed flag", async () => {
  const held = tmp("tools-grant-list-");
  const keysRoot = tmp("tools-grant-list-keys-");
  custodyHandlers(held).birth("plain", "cc/mcp");
  custodyHandlers(held, { keysRoot }).birth("trust6", "julian");

  const tools = zettelTools(custodyHandlers(held, { keysRoot }), { keysRoot });
  const ctx = ctxOver(held);
  const listed = JSON.parse(await toolNamed(tools, "zettel_list_records").call({}, ctx)) as
    readonly { name: string; custody: string; signed: boolean }[];

  const plain = listed.find((e) => e.name === "plain");
  const trust = listed.find((e) => e.name === "trust6");
  assert.ok(plain, "the unsigned record is listed");
  assert.ok(trust, "the signed record is listed");
  assert.equal(plain!.signed, false);
  assert.equal(trust!.signed, true);
});

test("zettel_list_records identifies copies without a relay binding", async () => {
  const held = tmp("tools-copies-");
  const keysRoot = tmp("tools-copies-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("board", "julian");
  custody.birth("unrelated", "julian");
  cpSync(join(held, "board.zettel"), join(held, "snapshot.zettel"), { recursive: true });
  const listed = JSON.parse(await toolNamed(zettelTools(custody, { keysRoot }), "zettel_list_records").call({}, ctxOver(held)));
  assert.deepEqual(listed.find((e: { name: string }) => e.name === "board").copies, ["snapshot"]);
  assert.deepEqual(listed.find((e: { name: string }) => e.name === "snapshot").copies, ["board"]);
  assert.equal(listed.find((e: { name: string }) => e.name === "unrelated").copies, undefined);
});

test("legacy clear records with identical unsalted births are not reported as copies", async () => {
  const held = tmp("tools-legacy-identities-");
  const key = mintKeypair();
  const base = serialize(mkDoc());
  const birth = signTxnFile(new Client("julian", base).birth("host/records", 0),
    { key: key.publicKey, grant: { seat: "julian", keys: [key.publicKey] } }, key.privateKeyPem);
  for (const name of ["Insulin", "GNN Software"]) {
    const dir = join(held, `${name}.zettel`);
    mkdirSync(join(dir, "txns"), { recursive: true });
    writeFileSync(join(dir, "base.json"), base);
    writeTxn(dir, birth);
  }
  const listed = JSON.parse(await toolNamed(zettelTools(custodyHandlers(held)), "zettel_list_records").call({}, ctxOver(held)));
  assert.equal(listed.length, 2);
  assert.ok(listed.every((row: { signed: boolean; copies?: string[] }) => row.signed && row.copies === undefined));
});

// Controller Ruling 8: client-core.ts's constructor/entryOf/integrate parse via `parseAnyTxn`
// (tv:0 OR tv:1) rather than `txnFromJson` (tv:0 only) — a Client is a MATERIALIZER, not a
// verifier (ADR 023), so it must replay a signed record's on-disk tv:1 files the same as `loadDoc`
// does, with no chain-validity check of its own (that stays doors-refuse / readers-quarantine).
// This is what makes EVERY tool above reachable at all past a record's first signed txn: without
// it, `clientFor`'s `new Client(seat, baseJson, txns)` throws the instant a signed record's
// directory holds so much as its own birth file.
test("Client replays a signed record's on-disk files to the SAME digest loadDoc computes (client-core.ts materializes tv:1)", async () => {
  const held = tmp("tools-grant-client-digest-");
  const keysRoot = tmp("tools-grant-client-digest-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust7", "julian");
  await toolNamed(tools, "zettel_grant").call({ record: "trust7", seat: "julian", grantee: "nik" }, ctx);
  await toolNamed(tools, "zettel_append").call({ record: "trust7", markdown: "julian's line.", seat: "julian" }, ctx);
  await toolNamed(tools, "zettel_append").call({ record: "trust7", markdown: "nik's line.", seat: "nik" }, ctx);

  const { baseJson, txns } = readDir(dir);
  assert.ok(txns.some((t) => t.json.includes("\"tv\":1")), "the fixture really is a signed (tv:1) record");
  const viaLoadDoc = loadDoc(baseJson, txns);
  const viaClient = new Client("julian", baseJson, txns).doc;
  assert.equal(serialize(viaClient), serialize(viaLoadDoc), "Client and loadDoc must replay to the SAME doc");
});

// task-6 review Finding 1 / controller Ruling 9: a quarantine-worthy tv:1 file — the reviewer's
// exact live probe, a real content-mutating op signed with a FOREIGN key that was NEVER granted
// in this record, written straight to disk (bypassing every door: filesystem tampering, or a
// future unverified sync/relay ingestion) — must be excluded from the write path's `Client`,
// never silently replayed into what a write tool reads or mints against, and named in the tool's
// own JSON receipt (ADR 021: loud, never silent).
test("writeAtDoor: a quarantine-worthy tv:1 file is excluded from the write path's Client, named in the receipt, and the record still replays to loadDoc's exact digest", async () => {
  const held = tmp("tools-grant-unverified-");
  const keysRoot = tmp("tools-grant-unverified-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust8", "julian");

  // Tamper: exactly the reviewer's probe. A content-mutating append signed with a key that holds
  // no grant anywhere in this record.
  const before = readDir(dir);
  const stolen = new Client("julian", before.baseJson, before.txns).append("smuggled content", "cli", 0);
  const foreign = mintKeypair();
  const tampered = signTxnFile(stolen, { key: foreign.publicKey }, foreign.privateKeyPem);
  writeTxn(dir, tampered);

  const preCls = classifyRecord(readDir(dir).txns);
  assert.equal(preCls.kind, "signed");
  if (preCls.kind !== "signed") throw new Error("unreachable");
  assert.ok(preCls.quarantined.some((q) => q.name === tampered.name), "fixture check: the tampered file must quarantine");

  // A CLEAN replay of the pre-tamper set (the founder's birth alone, exactly what `clientFor`'s
  // own `eligible` filtering reduces to here) plus the SAME legitimate write is the ground truth
  // the tool's resulting on-disk state must match — the "clean-set replay plus the new write"
  // Ruling 9 asks for. `reserveCounters([tampered])` mirrors `clientFor`'s own Ruling-11 step: the
  // excluded file still claimed a counter range, so the ground-truth write must reserve past it
  // too, or this comparison would fail for a reason that has nothing to do with what the tool
  // actually did wrong (task-6 review fix round 2).
  const cleanBase = before.baseJson;
  const cleanTxns = before.txns; // founder birth only, pre-tamper
  const cleanClient = new Client("julian", cleanBase, cleanTxns);
  cleanClient.reserveCounters([tampered]);
  const legitimateFile = cleanClient.append("a legitimate line.", "append/mcp", 0);
  const cleanPlusWrite = new Client("julian", cleanBase, [...cleanTxns, legitimateFile]).doc;

  const receipt = JSON.parse(await toolNamed(tools, "zettel_append").call(
    { record: "trust8", markdown: "a legitimate line.", seat: "julian" }, ctx)) as
    { appended: string[]; unverified?: string[] };
  assert.deepEqual(receipt.unverified, [tampered.name], "the receipt names exactly the excluded file");

  const after = readDir(dir);
  const viaLoadDoc = loadDoc(after.baseJson, after.txns);
  assert.ok(!bodyReadings(viaLoadDoc).some((r) => r.text === "smuggled content"), "loadDoc excludes the tampered content");
  assert.ok(bodyReadings(viaLoadDoc).some((r) => r.text === "a legitimate line."), "the legitimate write really landed");
  assert.equal(serialize(cleanPlusWrite), serialize(viaLoadDoc), "on-disk state must match a clean-set replay plus the new write, digest-equal");

  // And directly: the write path's OWN filtered-Client reading equals loadDoc's, for the exact
  // files now on disk — the guarantee `clientFor` provides, proven independently of the tool call.
  const cls = classifyRecord(after.txns);
  assert.equal(cls.kind, "signed");
  if (cls.kind !== "signed") throw new Error("unreachable");
  const eligible = after.txns.filter((t) => cls.valid.has(t.name));
  const viaFilteredClient = new Client("julian", after.baseJson, eligible).doc;
  assert.equal(serialize(viaFilteredClient), serialize(viaLoadDoc), "the filtered Client must replay to loadDoc's exact digest");
});

// task-6 review Ruling 11 (fix round 2, scoped re-review): the ACTING SEAT'S OWN quarantined file
// (a foreign, never-granted key, but the SAME agent as the writer -- the exact collision-prone
// case named in the finding) still CLAIMED a counter range on disk when it was minted, even
// though its content is excluded. A later local write by that same seat must never mint back
// inside that claimed range -- not an overlapping PositionId under a different filename, not an
// EEXIST collision under an identical one.
test("writeAtDoor: a local write never mints inside the acting seat's OWN quarantined file's claimed counter range", async () => {
  const held = tmp("tools-grant-reserve-");
  const keysRoot = tmp("tools-grant-reserve-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust9", "julian");

  // Tamper: a content-mutating append minted UNDER JULIAN'S OWN AGENT NAME (so its range lives in
  // julian's own counter space), signed with a key that was never granted -- quarantines.
  const before = readDir(dir);
  const stolen = new Client("julian", before.baseJson, before.txns).append("smuggled content, take two", "cli", 0);
  const foreign = mintKeypair();
  const tampered = signTxnFile(stolen, { key: foreign.publicKey }, foreign.privateKeyPem);
  writeTxn(dir, tampered);
  const claimedRange = (JSON.parse(tampered.json) as { range: string }).range;
  const claimedTo = rangeEnd(claimedRange);

  const preCls = classifyRecord(readDir(dir).txns);
  assert.equal(preCls.kind, "signed");
  if (preCls.kind !== "signed") throw new Error("unreachable");
  assert.ok(preCls.quarantined.some((q) => q.name === tampered.name), "fixture check: the tampered file must quarantine");

  // A same-seat write now, through the door.
  const receipt = JSON.parse(await toolNamed(tools, "zettel_append").call(
    { record: "trust9", markdown: "a legitimate line, take two.", seat: "julian" }, ctx)) as
    { appended: string[]; unverified?: string[] };
  assert.deepEqual(receipt.unverified, [tampered.name], "the receipt still names the excluded file");

  const after = readDir(dir);
  const knownBefore = new Set(before.txns.map((t) => t.name));
  knownBefore.add(tampered.name);
  const fresh = after.txns.filter((t) => !knownBefore.has(t.name));
  assert.equal(fresh.length, 1, "exactly one new file landed for the legitimate write");
  const newFile = fresh[0]!;
  assert.notEqual(newFile.name, tampered.name, "the new write lands under a FRESH filename, no EEXIST collision");

  const newRange = (JSON.parse(newFile.json) as { range: string }).range;
  const newFrom = rangeStart(newRange);
  assert.ok(
    newFrom > claimedTo,
    `the new write's range (${newRange}, from=${newFrom}) must start STRICTLY ABOVE the ` +
      `quarantined file's claimed range end (${claimedRange}, to=${claimedTo}) -- no overlapping PositionIds`,
  );

  // And the record still reads clean: the legitimate write landed, the tampered content did not,
  // nothing quarantines beyond the one file that was always going to.
  const cls = classifyRecord(after.txns);
  assert.equal(cls.kind, "signed");
  if (cls.kind !== "signed") throw new Error("unreachable");
  assert.deepEqual(cls.quarantined.map((q) => q.name), [tampered.name]);
  const viaLoadDoc = loadDoc(after.baseJson, after.txns);
  assert.ok(bodyReadings(viaLoadDoc).some((r) => r.text === "a legitimate line, take two."));
  assert.ok(!bodyReadings(viaLoadDoc).some((r) => r.text === "smuggled content, take two"));
});

// I1 (final-review, Important): `reserveCounters` (client-core.ts) used to call `parseAnyTxn`
// UNGUARDED over the excluded set, and that set includes every file `classifyRecord` rejected
// because it failed to PARSE (malformed JSON, an unknown tv:1 field, an unsupported `tv`) -- not
// only ones that parsed fine but failed to VERIFY (the wrong-key case above). A parse failure
// re-thrown out of `reserveCounters` made every subsequent `zettel_append` on a signed record
// throw a raw, unnamed error, where `loadDoc` tolerates the identical file on read. Half-written
// files are EXPECTED traffic on a signed record's own admission (`watch/decide.ts:34-37`), so this
// is the reviewer's exact probe: each of the three parse-failing shapes, dropped directly under a
// filename that claims exactly julian's own next free counters, must still let `zettel_append`
// succeed, name the file `unverified`, land chain-valid, and mint its own range strictly PAST the
// junk file's claimed range (the two-tier fallback's whole point).
for (const [label, junkJson] of [
  ["malformed JSON", "{ this is not valid json"],
  [
    "tv:1 with an unknown field",
    JSON.stringify({ tv: 1, agent: "julian", range: "1-40", seq: 1, meta: {}, ops: [], key: "x", bogus: true }),
  ],
  [
    "tv:2 (unsupported envelope version)",
    JSON.stringify({ tv: 2, agent: "julian", range: "1-40", seq: 1, meta: {}, ops: [] }),
  ],
] as const) {
  test(`zettel_append succeeds beside a parse-failing junk file in a signed record (${label}) -- I1`, async () => {
    const held = tmp(`tools-i1-${label.replace(/[^a-z0-9]+/gi, "-")}-`);
    const keysRoot = tmp(`tools-i1-${label.replace(/[^a-z0-9]+/gi, "-")}-keys-`);
    const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust-i1", "julian");

    // Drop the junk file directly under JULIAN'S OWN AGENT NAME, claiming counters 1-40 -- right
    // where the very next append would otherwise land, since the founding self-grant consumes
    // only the doc's birth-marker counters. This is the collision-prone case (mirrors the
    // Ruling-11 test just above): if the junk file's claimed range is never reserved, the next
    // write mints back inside it.
    const junkName = "julian.1-40.json";
    writeTxn(dir, { name: junkName, json: junkJson });

    // Fixture check: the junk file really does fail to classify valid (it quarantines, or -- for
    // shapes classifyRecord cannot even parse -- is reported some other non-`valid` way), so
    // `clientFor`'s exclusion set really does include it.
    const preCls = classifyRecord(readDir(dir).txns);
    assert.equal(preCls.kind, "signed");
    if (preCls.kind !== "signed") throw new Error("unreachable");
    assert.equal(preCls.valid.has(junkName), false, `fixture check (${label}): the junk file must not classify valid`);

    // Before the I1 fix, this threw a raw JSON.parse error instead of returning a receipt.
    const receipt = JSON.parse(await toolNamed(tools, "zettel_append").call(
      { record: "trust-i1", markdown: "a legitimate line despite the junk.", seat: "julian" }, ctx)) as
      { appended: string[]; unverified?: string[] };
    assert.deepEqual(receipt.unverified, [junkName], `(${label}) the receipt names exactly the junk file`);

    const after = readDir(dir);
    const newFile = after.txns.find((t) => t.json.includes("a legitimate line despite the junk."));
    assert.ok(newFile, `(${label}) the legitimate write actually landed`);
    assert.notEqual(newFile!.name, junkName, `(${label}) the new write lands under a FRESH filename`);

    const newRange = (JSON.parse(newFile!.json) as { range: string }).range;
    assert.ok(
      rangeStart(newRange) > 40,
      `(${label}) the new write's range ${newRange} must start strictly past the junk file's claimed 1-40`,
    );

    // Lands chain-valid, and the record's other content still reads.
    const postCls = classifyRecord(after.txns);
    assert.equal(postCls.kind, "signed");
    if (postCls.kind !== "signed") throw new Error("unreachable");
    assert.ok(postCls.valid.has(newFile!.name), `(${label}) the new write is itself chain-valid`);
    const viaLoadDoc = loadDoc(after.baseJson, after.txns);
    assert.ok(bodyReadings(viaLoadDoc).some((r) => r.text === "a legitimate line despite the junk."));
  });
}

// ── Task 5: `zettel_share` and sync-aware listings (spec §9) ────────────────────────────────
//
// `zettel_share` creates a relay mailbox for a signed held record, pushes the full record
// (`syncOnce`, Task 4), and saves the binding (sync-state.ts). `zettel_list_records` grows an
// optional `sync` block, present only once a binding exists. Fixtures below adapt relay.test.ts's
// and sync-engine.test.ts's own in-process relay helper verbatim -- same shape, same reasoning.

const startRelay = async (label: string): Promise<{ readonly origin: string; readonly stop: () => Promise<void> }> => {
  const stateDir = tmp(label);
  const handlers = relayHandlers(stateDir);
  const server: Server = serveRoots(() => ({ kind: "ok", roots: [] }), { relay: handlers });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
};

test(
  "zettel_share: creates the mailbox, pushes the full record, the id matches recordIdOf, and the listing shows the sync block",
  async () => {
    const held = tmp("tools-share-");
    const keysRoot = tmp("tools-share-keys-");
    const syncRoot = tmp("tools-share-sync-");
    const custody = custodyHandlers(held, { keysRoot });
    const tools = zettelTools(custody, { keysRoot }, { syncRoot });
    const ctx = ctxOver(held);

    custody.birth("shared", "julian", { clear: true }); // clear: this scene SHARES the record end to end, and a sealed share needs the join box's key (task 11) and the sealed tracer (task 15)
    const dir = join(held, "shared.zettel");
    // Grow the record beyond its founding txn -- the founding itself lands via the relay's own
    // `create`, so this is the one file whose PUSH this test can actually observe.
    const grown = readDir(dir);
    const seatKey = keyFor("julian", keysRoot);
    const author = new Client("julian", grown.baseJson, grown.txns);
    const appended = author.append("hello, relay.", "test/share", 0);
    writeTxn(dir, signTxnFile(appended, { key: seatKey.publicKey }, seatKey.privateKeyPem));

    const relay = await startRelay("tools-share-relay-");
    try {
      const receipt = JSON.parse(await toolNamed(tools, "zettel_share").call(
        { record: "shared", relay: relay.origin }, ctx)) as
        { recordId: string; relay: string; regime: string; pushed: string[] };

      const { txns } = readDir(dir);
      assert.equal(receipt.recordId, recordIdOf(txns));
      assert.equal(receipt.relay, relay.origin);
      // A SHARE TAKES NO REGIME FLAG (spec §0.5 ruling 5): it carries whatever the record was born
      // under, and says which. This fixture was born `clear: true`, and the receipt agrees.
      assert.equal(receipt.regime, "clear");
      assert.deepEqual(receipt.pushed, [appended.name]);

      const bindings = listBindings(syncRoot);
      assert.equal(bindings.length, 1);
      assert.equal(bindings[0]!.recordId, receipt.recordId);
      assert.equal(bindings[0]!.relay, relay.origin);
      assert.equal(bindings[0]!.dir, dir);

      const listed = JSON.parse(await toolNamed(tools, "zettel_list_records").call({}, ctx)) as
        { name: string; sync?: { relay: string; recordId: string; pending: string[]; collisions: string[] } }[];
      const entry = listed.find((e) => e.name === "shared");
      assert.ok(entry, "the shared record is still on the shelf");
      assert.deepEqual(entry!.sync, { relay: relay.origin, recordId: receipt.recordId, pending: [], collisions: [] });

      // The relay actually holds the pushed content -- proven independently of the tool's own
      // receipt, straight off the relay's own manifest route.
      const manifest = await relayClient(relay.origin).manifest(receipt.recordId);
      assert.equal(manifest.status, 200);
      const names = (manifest.body as { manifest: { name: string }[] }).manifest.map((m) => m.name);
      assert.ok(names.includes(appended.name), "the appended txn actually landed on the relay");
    } finally {
      await relay.stop();
    }
  },
);

test("zettel_share: refuses an unsigned record, verbatim", async () => {
  const held = tmp("tools-share-unsigned-");
  const keysRoot = tmp("tools-share-unsigned-keys-");
  const syncRoot = tmp("tools-share-unsigned-sync-");
  const custody = custodyHandlers(held); // no keysRoot -- an UNSIGNED birth
  const tools = zettelTools(custody, { keysRoot }, { syncRoot });
  const ctx = ctxOver(held);
  custody.birth("plain", "julian");

  const relay = await startRelay("tools-share-unsigned-relay-");
  try {
    await assert.rejects(
      toolNamed(tools, "zettel_share").call({ record: "plain", relay: relay.origin }, ctx),
      (err: Error) => {
        assert.equal(err.message, unsignedShareRefusal, "the refusal is the verbatim spec §9 sentence, never paraphrased");
        return true;
      },
    );
    assert.deepEqual(listBindings(syncRoot), [], "a refused share mints no binding");
  } finally {
    await relay.stop();
  }
});

test("zettel_share: sharing twice is idempotent -- same recordId, no duplicate binding", async () => {
  const held = tmp("tools-share-dup-");
  const keysRoot = tmp("tools-share-dup-keys-");
  const syncRoot = tmp("tools-share-dup-sync-");
  const custody = custodyHandlers(held, { keysRoot });
  const tools = zettelTools(custody, { keysRoot }, { syncRoot });
  const ctx = ctxOver(held);
  custody.birth("dup", "julian");

  const relay = await startRelay("tools-share-dup-relay-");
  try {
    const r1 = JSON.parse(await toolNamed(tools, "zettel_share").call(
      { record: "dup", relay: relay.origin }, ctx)) as { recordId: string; relay: string; pushed: string[] };
    const r2 = JSON.parse(await toolNamed(tools, "zettel_share").call(
      { record: "dup", relay: relay.origin }, ctx)) as { recordId: string; relay: string; pushed: string[] };

    assert.equal(r1.recordId, r2.recordId);
    assert.equal(r2.relay, relay.origin);
    assert.deepEqual(r2.pushed, [], "nothing new to push the second time");
    assert.equal(listBindings(syncRoot).length, 1, "no duplicate binding was minted");
  } finally {
    await relay.stop();
  }
});

// Fix round 1, MEDIUM: idempotency keys on `recordId` alone, so a bare "binding exists" check
// cannot tell "re-share to the SAME relay" (idempotent) from "re-share to a DIFFERENT relay" (an
// accident) apart. Probed live: before this fix, the second call below reached `syncOnce` against
// a mailbox that was never created on relay B, surfacing a raw wire error naming neither the rule
// nor a remedy. Now it refuses up front, and relay A's binding is provably untouched.
test(
  "zettel_share: re-sharing an already-bound record to a DIFFERENT relay refuses, and the original binding is untouched",
  async () => {
    const held = tmp("tools-share-elsewhere-");
    const keysRoot = tmp("tools-share-elsewhere-keys-");
    const syncRoot = tmp("tools-share-elsewhere-sync-");
    const custody = custodyHandlers(held, { keysRoot });
    const tools = zettelTools(custody, { keysRoot }, { syncRoot });
    const ctx = ctxOver(held);
    custody.birth("elsewhere", "julian");

    const relayA = await startRelay("tools-share-elsewhere-relay-a-");
    const relayB = await startRelay("tools-share-elsewhere-relay-b-");
    try {
      const r1 = JSON.parse(await toolNamed(tools, "zettel_share").call(
        { record: "elsewhere", relay: relayA.origin }, ctx)) as { recordId: string; relay: string; pushed: string[] };
      const before = listBindings(syncRoot);
      assert.equal(before.length, 1);
      assert.equal(before[0]!.relay, relayA.origin);

      await assert.rejects(
        toolNamed(tools, "zettel_share").call({ record: "elsewhere", relay: relayB.origin }, ctx),
        (err: Error) => {
          assert.equal(
            err.message, alreadySharedElsewhereRefusal(relayA.origin),
            "the refusal names the STANDING relay, verbatim, never the one just attempted",
          );
          return true;
        },
      );

      const after = listBindings(syncRoot);
      assert.equal(after.length, 1, "still exactly one binding -- no second one was minted for relay B");
      assert.deepEqual(after, before, "the original binding is byte-identical to before the refused attempt");
      assert.equal(after[0]!.recordId, r1.recordId);

      // And relay B genuinely never learned of this record -- the refusal fired before any
      // network call toward it, not merely before a receipt was returned.
      const manifestB = await relayClient(relayB.origin).manifest(r1.recordId);
      assert.equal(manifestB.status, 404, "relay B holds no mailbox for this record at all");
    } finally {
      await relayA.stop();
      await relayB.stop();
    }
  },
);

// Fix round 1, LOW: a dead relay used to surface Node's own bare `fetch failed` from deep inside
// `syncOnce`. Reuses roster-absence.test.ts's own "closed port" trick (listen on port 0, then
// close it -- freed but unlikely to be reclaimed by anything else mid-test) for a deterministic,
// real ECONNREFUSED rather than a made-up host.
const closedPort = (): Promise<number> =>
  new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as AddressInfo;
      srv.close(() => resolve(port));
    });
  });

test("zettel_share: a dead relay surfaces a named error (operation + origin), never a bare 'fetch failed'", async () => {
  const held = tmp("tools-share-dead-");
  const keysRoot = tmp("tools-share-dead-keys-");
  const syncRoot = tmp("tools-share-dead-sync-");
  const custody = custodyHandlers(held, { keysRoot });
  const tools = zettelTools(custody, { keysRoot }, { syncRoot });
  const ctx = ctxOver(held);
  custody.birth("dead", "julian");

  const port = await closedPort();
  const deadOrigin = `http://127.0.0.1:${port}`;

  await assert.rejects(
    toolNamed(tools, "zettel_share").call({ record: "dead", relay: deadOrigin }, ctx),
    (err: Error) => {
      assert.match(err.message, new RegExp(`relay unreachable at ${deadOrigin.replace(/[.]/g, "\\.")} \\(create\\)`));
      assert.doesNotMatch(err.message, /^fetch failed$/, "never the bare, unnamed Node message");
      return true;
    },
  );
  assert.deepEqual(listBindings(syncRoot), [], "a dead relay at share time leaves no binding");
});

// ── the live loop receives for a binding `zettel_share` mints MID-RUN, no restart ───────────
//
// Task 4's boot loop (serve-verb.ts) only opens an SSE subscription for bindings that already
// exist when `zettel serve` starts. This is the controller note this task's brief carries:
// `zettel_share` must ALSO start the live receive subscription, at share time, via the SAME
// `subscribeSse` the boot loop uses -- wired through `zettelTools`'s `sync.onShared` hook.

const MCP_PATH = "/.well-known/zettel/mcp";
let nextMcpId = 0;
const mcpCall = async (origin: string, method: string, params: unknown): Promise<Record<string, unknown>> => {
  const res = await fetch(`${origin}${MCP_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++nextMcpId, method, params }),
  });
  const parsed = (await res.json()) as { result?: Record<string, unknown>; error?: { message: string } };
  assert.equal(parsed.error, undefined, `MCP error from ${method}: ${parsed.error?.message}`);
  return parsed.result!;
};
const mcpTool = async (origin: string, name: string, args: Record<string, unknown>): Promise<string> => {
  const r = await mcpCall(origin, "tools/call", { name, arguments: args });
  const content = (r["content"] as { text: string }[])[0]!.text;
  assert.equal(r["isError"], false, `${name} refused: ${content}`);
  return content;
};
/** The refusal text of an MCP tool call expected to fail -- the mirror image of `mcpTool` above,
 *  for asserting the EXACT wording of a refusal reached over the wire (not just that it refused). */
const mcpToolRefused = async (origin: string, name: string, args: Record<string, unknown>): Promise<string> => {
  const r = await mcpCall(origin, "tools/call", { name, arguments: args });
  const content = (r["content"] as { text: string }[])[0]!.text;
  assert.equal(r["isError"], true, `${name} was expected to refuse but it did not: ${content}`);
  return content;
};

const withTimeout = <T,>(p: Promise<T>, ms: number, label: string): Promise<T> =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(label)), ms).unref())]);

test(
  "zettel_share: a binding created MID-RUN starts its live receive subscription immediately, with no server restart",
  { timeout: 60_000 },
  async () => {
    const relay = await startRelay("tools-share-live-relay-");
    let stop: (() => Promise<void>) | null = null;
    try {
      const base = tmp("tools-share-live-");
      const root = join(base, "root");
      mkdirSync(root, { recursive: true });
      assert.equal(addRoot(root, { configDir: join(base, "config") }).kind, "added");
      const heldRoot = join(base, "held");
      const keysRoot = join(base, "keys");
      // EMPTY at boot -- proves the binding below is minted DURING this run, not read off disk
      // at startup.
      const syncRoot = join(base, "sync");
      const staticDir = join(base, "static");
      mkdirSync(staticDir, { recursive: true });
      writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>newsprint</title>");

      let recordDir = "";
      let onFetched: (() => void) | null = null;
      const fetched = new Promise<void>((resolve) => { onFetched = resolve; });
      const reports: SyncReport[] = [];

      const { origin, stop: stopServe } = await cmdServe({
        configDir: join(base, "config"), stateDir: join(base, "state"), staticDir,
        heldRoot, keysRoot, syncRoot, noBrowser: true, log: () => {},
        // Port 0 ALWAYS in tests: node runs test files concurrently, and an unpinned fixture would
        // claim the real default (9388) — colliding with sibling suites and with any live host on
        // the developer's machine (and, worse, ADOPTING one — Task 4). See the plan's global rule.
        port: 0,
        onSyncDone: (dir, report) => {
          reports.push(report);
          if (recordDir !== "" && dir === recordDir && report.fetched.length > 0) onFetched?.();
        },
      });
      stop = stopServe;

      // clear: this scene SHARES/JOINS end to end; a sealed one needs the join box's key (task 11) and the sealed tracer (task 15).
      // The person births through the app's own door (`birthAsPerson` IS `custody.birth`): the
      // MCP door refuses a bare human seat since 2026-09-14.
      const birthReceipt = birthAsPerson(heldRoot, keysRoot, "shared3", "julian", { clear: true });
      assert.equal(birthReceipt.regime, "clear");
      recordDir = join(heldRoot, "shared3.zettel");

      assert.deepEqual(listBindings(syncRoot), [], "no binding exists yet -- the share below happens mid-run");

      const shareReceipt = JSON.parse(await mcpTool(origin, "zettel_share", { record: "shared3", relay: relay.origin })) as
        { recordId: string; relay: string; pushed: string[] };
      const recordId = shareReceipt.recordId;
      assert.equal(listBindings(syncRoot).length, 1, "the share minted exactly one binding, mid-run");

      // The brief's "second client/host or direct relay post" alternative: sign a fresh txn with
      // the SAME founder key -- read straight from this host's own keystore, exactly as a second
      // device sharing the seat would -- and post it to the relay directly, bypassing this
      // server's own `/txn` door entirely. If the subscription `zettel_share` started mid-run
      // (via `onShared`) is real, this server's OWN `runSync` fetches it back, through its own
      // door, with no further prompting.
      const { baseJson, txns } = readDir(recordDir);
      const seatKey = keyFor("julian", keysRoot);
      const author = new Client("julian", baseJson, txns);
      const authored = author.append("posted directly to the relay, from elsewhere.", "test/share-live", 0);
      const signed = signTxnFile(authored, { key: seatKey.publicKey }, seatKey.privateKeyPem);
      const posted = await relayClient(relay.origin).postTxn(recordId, { name: signed.name, json: signed.json });
      assert.equal(posted.status, 201, JSON.stringify(posted.body));

      await withTimeout(
        fetched, 30_000,
        "the mid-run binding never received -- the live loop only covers bindings present at boot",
      );

      const landed = readDir(recordDir).txns.find((t) => t.name === signed.name);
      assert.ok(landed, "the directly-posted txn never landed on this server's own disk");
    } finally {
      if (stop) await stop();
      await relay.stop();
    }
  },
);

// ── Task 7: `zettel_revoke` pushes to the relay when bound (spec §9), live in-process ───────
test(
  "zettel_revoke: pushes the revoke to the relay when already shared, and the relay's spam gate then refuses an above-frontier arrival — proved against a live in-process relay",
  async () => {
    const held = tmp("tools-revoke-push-");
    const keysRoot = tmp("tools-revoke-push-keys-");
    const syncRoot = tmp("tools-revoke-push-sync-");
    const custody = custodyHandlers(held, { keysRoot });
    const tools = zettelTools(custody, { keysRoot }, { syncRoot });
    const ctx = ctxOver(held);

    custody.birth("pushed", "julian", { clear: true }); // clear: this scene SHARES the record end to end, and a sealed share needs the join box's key (task 11) and the sealed tracer (task 15)
    const dir = join(held, "pushed.zettel");
    await toolNamed(tools, "zettel_grant").call({ record: "pushed", seat: "julian", grantee: "nik" }, ctx);

    // nik writes at a FORCED range "0-2" so the frontier this test pins is deterministic.
    const nikKey = keyFor("nik", keysRoot);
    const { baseJson, txns } = readDir(dir);
    writeTxn(dir, writeAtRange(baseJson, txns, "nik", nikKey, "0-2", "nik's line"));

    const relay = await startRelay("tools-revoke-push-relay-");
    try {
      // Share EVERYTHING that exists so far (founding, grant, nik's write) to the relay.
      const shareReceipt = JSON.parse(await toolNamed(tools, "zettel_share").call(
        { record: "pushed", relay: relay.origin }, ctx)) as { recordId: string; pushed: string[] };
      const recordId = shareReceipt.recordId;

      const revokeReceipt = JSON.parse(await toolNamed(tools, "zettel_revoke").call(
        { record: "pushed", seat: "julian", target: "nik" }, ctx)) as { revoked: string; frontier: number };
      assert.equal(revokeReceipt.revoked, "nik");
      assert.equal(revokeReceipt.frontier, 2, "the pinned frontier, computed from nik's forced-range write");

      // THE PUSH (spec §9): the revoke file must already be on the relay -- no separate
      // `zettel_share` or sync call was made after `zettel_revoke` returned.
      const { txns: landed } = readDir(dir);
      const revokeFile = landed.find((t) => {
        try { return (JSON.parse(t.json) as { revoke?: unknown }).revoke !== undefined; } catch { return false; }
      });
      assert.ok(revokeFile, "the revoke txn landed locally");
      const manifest = await relayClient(relay.origin).manifest(recordId);
      assert.equal(manifest.status, 200);
      const names = (manifest.body as { manifest: { name: string }[] }).manifest.map((m) => m.name);
      assert.ok(names.includes(revokeFile!.name), "the revoke txn reached the relay WITHOUT any further sync call");

      // THE RELAY'S OWN GATE NOW REFUSES an above-frontier arrival for nik, quoting the same
      // frontier fragment the host door uses (task-1's fragment, verbatim).
      const { baseJson: b2, txns: t2 } = readDir(dir);
      const above = writeAtRange(b2, t2, "nik", nikKey, "3-3", "above the frontier");
      const relayDecision = await relayClient(relay.origin).postTxn(recordId, { name: above.name, json: above.json });
      assert.equal(relayDecision.status, 403);
      assert.match((relayDecision.body as { error: string }).error, /revoked at frontier 2: range ends above it/);
    } finally {
      await relay.stop();
    }
  },
);

// ── Task 6: invites — mint, join, countersign, and the honest pending state (spec §6) ───────
//
// Two real `cmdServe` hosts (A = julian, the founder/inviter; B = nik, the invitee) talking to
// ONE in-process relay, exactly the pattern task 5's mid-run subscription test uses — because the
// countersign loop lives INSIDE `cmdServe`'s own live sync loop (serve-verb.ts), this is the one
// flow that genuinely needs two real servers, not just two `zettelTools` instances sharing a
// process.

interface Host {
  readonly origin: string;
  readonly heldRoot: string;
  readonly keysRoot: string;
  readonly stop: () => Promise<void>;
}

/** A host's fixed roots, minted once — restarting against the SAME `HostRoots` (a fresh
 *  `cmdServe(roots.open(...))` call after a previous one stopped) resumes the SAME held records
 *  and the SAME sync bindings, exactly like a real "the inviter's machine comes back online." */
interface HostRoots {
  readonly open: (opts: { readonly onSyncDone?: (dir: string, report: SyncReport) => void }) => Promise<Host>;
}

const hostRoots = (label: string): HostRoots => {
  const base = tmp(label);
  const root = join(base, "root");
  mkdirSync(root, { recursive: true });
  assert.equal(addRoot(root, { configDir: join(base, "config") }).kind, "added");
  const heldRoot = join(base, "held");
  const staticDir = join(base, "static");
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>newsprint</title>");
  return {
    open: async (opts) => {
      const { origin, stop } = await cmdServe({
        configDir: join(base, "config"), stateDir: join(base, "state"), staticDir,
        heldRoot, keysRoot: join(base, "keys"), syncRoot: join(base, "sync"),
        noBrowser: true, log: () => {}, onSyncDone: opts.onSyncDone,
        // Port 0 ALWAYS in tests: node runs test files concurrently, and an unpinned fixture would
        // claim the real default (9388) — colliding with sibling suites and with any live host on
        // the developer's machine (and, worse, ADOPTING one — Task 4). See the plan's global rule.
        port: 0,
      });
      return { origin, heldRoot, keysRoot: join(base, "keys"), stop };
    },
  };
};

const PENDING_SENTENCE = (granter: string): string =>
  `your join is pending — ${granter} has not countersigned yet; if it never lands, redeem the ` +
  "invite again (a flooded relay join box drops the oldest claims)";

test(
  "invites: mint -> the sleeping inviter shows pending and refuses honestly -> countersign on wake -> grant syncs -> single-use",
  { timeout: 90_000 },
  async () => {
    const relay = await startRelay("tools-invite-relay-");
    const rootsA = hostRoots("tools-invite-a-");
    let hostA: Host | null = null;
    let hostB: Host | null = null;
    let hostC: Host | null = null;
    try {
      hostA = await rootsA.open({});

      // clear: this scene SHARES/JOINS end to end; a sealed one needs the join box's key (task 11) and the sealed tracer (task 15).
      const createReceipt = birthAsPerson(hostA.heldRoot, hostA.keysRoot, "shared6", "julian", { clear: true });
      assert.equal(createReceipt.regime, "clear");

      const shareReceipt = JSON.parse(await mcpTool(hostA.origin, "zettel_share", { record: "shared6", relay: relay.origin })) as
        { recordId: string };
      const recordId = shareReceipt.recordId;

      const inviteReceipt = JSON.parse(await mcpTool(hostA.origin, "zettel_invite", { record: "shared6", seat: "cc/nik" })) as
        { blob: string; seat: string; note: string };
      assert.equal(inviteReceipt.seat, "cc/nik");
      assert.equal(
        inviteReceipt.note,
        "anyone holding this invite can claim the seat cc/nik; send it over a channel you trust",
        "the verbatim possession sentence (spec §6), in the receipt",
      );
      const blob = inviteReceipt.blob;

      // THE SLEEPING INVITER: A goes offline before B ever redeems.
      await hostA.stop();
      hostA = null;

      // Host B joins while A is asleep. The invitee is an AGENT on B (`cc/nik`): it writes
      // through B's MCP door, which refuses a bare human seat; a person on B would post through
      // the browser instead.
      let joinedDir = "";
      let onFetched: (() => void) | null = null;
      const fetched = new Promise<void>((resolve) => { onFetched = resolve; });
      const rootsB = hostRoots("tools-invite-b-");
      hostB = await rootsB.open({
        onSyncDone: (dir, report) => {
          if (joinedDir !== "" && dir === joinedDir && report.fetched.length > 0) onFetched?.();
        },
      });

      const joinReceipt = JSON.parse(await mcpTool(hostB.origin, "zettel_join", { blob })) as
        { name: string; custody: string; recordId: string; seat: string };
      assert.equal(joinReceipt.custody, "held");
      assert.equal(joinReceipt.recordId, recordId);
      assert.equal(joinReceipt.seat, "cc/nik");
      joinedDir = join(hostB.heldRoot, `${joinReceipt.name}.zettel`);
      assert.ok(existsSync(join(joinedDir, "base.json")), "the record is readable at once");

      // B's write refuses -- A is asleep, nothing has countersigned -- with the VERBATIM pending
      // sentence (spec §6, Julian's binding amendment), never the generic no-key sentence.
      const refusal = await mcpToolRefused(
        hostB.origin, "zettel_append", { record: joinReceipt.name, markdown: "nik's first line", seat: "cc/nik" },
      );
      assert.equal(refusal, PENDING_SENTENCE("julian"));

      // And the listing shows the same fact, structurally.
      const listedPending = JSON.parse(await mcpTool(hostB.origin, "zettel_list_records", {})) as
        { name: string; sync?: { pending: string[] } }[];
      assert.deepEqual(listedPending.find((e) => e.name === joinReceipt.name)?.sync?.pending, ["cc/nik"]);

      // A WAKES: restarting against the SAME roots (`rootsA`) picks the SAME held record and the
      // SAME sync binding back up -- the boot loop subscribes, syncs, and the countersign loop
      // finds B's already-posted claim waiting.
      hostA = await rootsA.open({});

      await withTimeout(fetched, 60_000, "the grant never synced to B -- the countersign loop never fired, or never pushed");

      // B's write now lands for real.
      const appendReceipt = JSON.parse(await mcpTool(hostB.origin, "zettel_append", { record: joinReceipt.name, markdown: "nik's first line", seat: "cc/nik" })) as
        { appended: string[] };
      assert.ok(appendReceipt.appended.length > 0);

      const landed = readDir(joinedDir).txns;
      const cls = classifyRecord(landed);
      assert.equal(cls.kind, "signed");
      if (cls.kind !== "signed") throw new Error("unreachable");
      assert.equal(cls.quarantined.length, 0, `nothing should quarantine: ${JSON.stringify(cls.quarantined)}`);
      assert.ok((cls.authorized.get("cc/nik") ?? []).length > 0, "nik is really authorized now");

      const listedGranted = JSON.parse(await mcpTool(hostB.origin, "zettel_list_records", {})) as
        { name: string; sync?: { pending: string[] } }[];
      assert.deepEqual(listedGranted.find((e) => e.name === joinReceipt.name)?.sync?.pending, []);

      // SINGLE-USE: a second redemption of the SAME blob (a fresh key, a fresh host) never gets a
      // second grant, no matter how many countersign rounds run afterward.
      hostC = await hostRoots("tools-invite-c-").open({});
      const used = await mcpToolRefused(hostC.origin, "zettel_join", { blob });
      assert.match(used, /one seat, one key/);
      assert.deepEqual(JSON.parse(await mcpTool(hostC.origin, "zettel_list_records", {})), [], "a used invitation leaves no unreadable copy");

      const manifest = await relayClient(relay.origin).manifest(recordId);
      assert.equal(manifest.status, 200);
      const names = (manifest.body as { readonly manifest: readonly { name: string }[] }).manifest.map((m) => m.name);
      const grantsForNik: string[] = [];
      for (const name of names) {
        const got = await relayClient(relay.origin).fetchTxn(recordId, name);
        const env = JSON.parse((got.body as { readonly json: string }).json) as { readonly grant?: { readonly seat?: string } };
        if (env.grant?.seat === "cc/nik") grantsForNik.push(name);
      }
      assert.equal(grantsForNik.length, 1, `exactly one grant for nik must ever land, found: ${JSON.stringify(grantsForNik)}`);
    } finally {
      if (hostC) await hostC.stop();
      if (hostB) await hostB.stop();
      if (hostA) await hostA.stop();
      await relay.stop();
    }
  },
);

// ── Fix wave (final review, 2026-08-29): C1 (the joins box is not a token oracle), I1 (the
// doorbell rings from every write door, and the countersign loop has an independent trigger), I3
// (the joiner never mints a key under the founder's name) ───────────────────────────────────────
//
// I2 (the frontier at all three write paths) is unit-tested directly against `acceptTxn`/
// `writeAtDoor` in test/txn-door.test.ts -- no live host needed there. These three DO need live
// `cmdServe` hosts (the countersign loop, the doorbell, and the keystore side effect all live
// inside `cmdServe` itself), so this section reuses the "invites" mega-test's own harness shape
// above, but opens hosts directly (rather than through that test's own `hostRoots`) so each test
// can see -- and control -- `keysRoot` and `countersignPollMs`.

interface FixWaveHost {
  readonly origin: string;
  readonly heldRoot: string;
  readonly keysRoot: string;
  readonly stop: () => Promise<void>;
}

const openFixWaveHost = async (
  label: string,
  opts: {
    readonly onSyncDone?: (dir: string, report: SyncReport) => void;
    readonly countersignPollMs?: number;
  } = {},
): Promise<FixWaveHost> => {
  const base = tmp(label);
  const root = join(base, "root");
  mkdirSync(root, { recursive: true });
  assert.equal(addRoot(root, { configDir: join(base, "config") }).kind, "added");
  const heldRoot = join(base, "held");
  const keysRoot = join(base, "keys");
  const staticDir = join(base, "static");
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>newsprint</title>");
  const { origin, stop } = await cmdServe({
    configDir: join(base, "config"), stateDir: join(base, "state"), staticDir,
    heldRoot, keysRoot, syncRoot: join(base, "sync"),
    noBrowser: true, log: () => {},
    onSyncDone: opts.onSyncDone, countersignPollMs: opts.countersignPollMs,
    // Port 0 ALWAYS in tests: node runs test files concurrently, and an unpinned fixture would
    // claim the real default (9388) — colliding with sibling suites and with any live host on
    // the developer's machine (and, worse, ADOPTING one — Task 4). See the plan's global rule.
    port: 0,
  });
  return { origin, heldRoot, keysRoot, stop };
};

/** Event-driven "wait for the NEXT `onSyncDone` that satisfies `check`" -- mirrors
 *  sync-tracer.test.ts's own `makeSyncWatcher` (not imported from there: that file does not
 *  export it, and this is a small enough shape to keep local rather than plumb a new export
 *  through for one test file). NEVER a bare sleep -- `waitUntil` resolves the instant `check()`
 *  is already true, or the instant some FUTURE `onSyncDone` call makes it true, whichever is
 *  first. */
const makeFixWaveWatcher = (): {
  readonly onSyncDone: () => void;
  readonly waitUntil: (check: () => boolean, timeoutMs: number, label: string) => Promise<void>;
} => {
  const waiters: { readonly check: () => boolean; readonly resolve: () => void }[] = [];
  const onSyncDone = (): void => {
    for (const w of [...waiters]) {
      if (w.check()) {
        const i = waiters.indexOf(w);
        if (i !== -1) waiters.splice(i, 1);
        w.resolve();
      }
    }
  };
  const waitUntil = (check: () => boolean, timeoutMs: number, label: string): Promise<void> => {
    if (check()) return Promise.resolve();
    return withTimeout(new Promise<void>((resolve) => { waiters.push({ check, resolve }); }), timeoutMs, label);
  };
  return { onSyncDone, waitUntil };
};

// C1 (CRITICAL, final review): `zettel_join` used to post the invite's RAW one-time secret to the
// relay's join box (`redeemPayload` -> `{ token: blob.secret, seat, pubkey }`), and the relay
// served that box to anyone holding the (public) record id. An attacker who read the box could
// read the secret VERBATIM and repost it under their OWN key; because the box evicts oldest-first
// past 64 entries and `runCountersign` grants to the first entry whose token hash and seat match,
// flooding past the cap could evict the honest claim and let the attacker's replay win instead --
// a public READ capability (the record id) buying a WRITE seat.
//
// The fix: the relay never sees anything reusable. `redeemPayload` now posts a PROOF —
// `sha256(secret + "\n" + pubkey)` — computed over the POSTED pubkey; the inviter's own host kept
// the raw secret (never posted) and recomputes the identical proof over whatever pubkey a claim
// carries. Reading the box now yields a one-way digest bound to ONE specific pubkey — replaying it
// under a DIFFERENT (attacker-controlled) pubkey can never reproduce a matching proof.
test(
  "C1: the joins box carries no reusable secret -- an attacker who reads it and replays the proof under their OWN key never binds the seat to it; the honest invitee's grant still lands",
  { timeout: 60_000 },
  async () => {
    const relay = await startRelay("tools-c1-relay-");
    let hostA: FixWaveHost | null = null;
    let hostB: FixWaveHost | null = null;
    try {
      hostA = await openFixWaveHost("tools-c1-a-");
      // SEALED (task 11's own default -- the earlier "clear: sealed once Task 11..." note is
      // stale as of this task): the join body now carries the joiner's own box key, and the
      // countersign wraps every epoch the founder holds to it, so a sealed record's own C1 proof
      // is exactly as meaningful as the clear one used to be -- and additionally proves the
      // honest joiner's grant is a REAL wrap, not a local placeholder the joiner can never open.
      birthAsPerson(hostA.heldRoot, hostA.keysRoot, "c1rec", "julian");
      // THE FOUNDER'S SENTINEL, written BEFORE the record is even shared -- `zettel_share` pushes
      // the full record synchronously, so it is already on the relay by the time B's join fetches
      // it, sealed under the founding epoch nik will be wrapped into below (task 11).
      await writeAsPerson(hostA.origin, "c1rec", join(hostA.heldRoot, "c1rec.zettel"), hostA.keysRoot, "julian",
        (c) => c.append("hello from the founder", "test/c1", 0));
      const shareReceipt = JSON.parse(await mcpTool(hostA.origin, "zettel_share", { record: "c1rec", relay: relay.origin })) as
        { recordId: string };
      const recordId = shareReceipt.recordId;
      const inviteReceipt = JSON.parse(await mcpTool(hostA.origin, "zettel_invite", { record: "c1rec", seat: "nik" })) as
        { blob: string };
      const blob = inviteReceipt.blob;

      // THE HONEST INVITEE redeems for real.
      const watcherB = makeFixWaveWatcher();
      let joinedDir = "";
      hostB = await openFixWaveHost("tools-c1-b-", { onSyncDone: (dir) => { if (dir === joinedDir) watcherB.onSyncDone(); } });
      const joinReceipt = JSON.parse(await mcpTool(hostB.origin, "zettel_join", { blob })) as { name: string; seat: string };
      assert.equal(joinReceipt.seat, "nik");
      joinedDir = join(hostB.heldRoot, `${joinReceipt.name}.zettel`);
      // zettel_join writes the fetched base VERBATIM -- sealed bytes land exactly as fetched, no
      // re-serialization (task 11 brief).
      assert.equal(
        readFileSync(join(joinedDir, "base.json"), "utf8"),
        readFileSync(join(hostA.heldRoot, "c1rec.zettel", "base.json"), "utf8"),
        "the joined record's base.json is not byte-identical to the founder's own -- it was re-serialized, not written verbatim",
      );

      // THE ATTACKER: reads the (public) joins box using nothing but the record id -- spec §3's
      // own read-capability design -- and inspects what it carries.
      const seen = await relayClient(relay.origin).listJoins(recordId);
      assert.equal(seen.status, 200, "the joins box answers to anyone holding the record id");
      const { joins } = seen.body as { readonly joins: readonly { readonly body: unknown }[] };
      assert.ok(joins.length > 0, "setup: B's real claim must already be in the box");
      const stolen = joins[joins.length - 1]!.body as Record<string, unknown>;
      assert.equal(stolen["seat"], "nik");
      assert.equal(typeof stolen["proof"], "string");
      assert.equal((stolen["proof"] as string).length, 64, "sha256 hex digest");
      // THE POINT OF THE FIX: the relay never held anything an attacker could reuse verbatim --
      // there is no `token`/`secret` field to read at all.
      assert.equal(stolen["token"], undefined, "C1: the box must never carry a raw, replayable token");
      assert.equal(stolen["secret"], undefined, "C1: the box must never carry the raw secret");

      // THE ATTACK: replay the stolen proof, unmodified, under an attacker-chosen key -- exactly
      // what the OLD raw-token scheme let the review's own probe do successfully. Flooded, for
      // good measure (still well under the 64-entry cap, so this is purely about the KEY BINDING,
      // not about eviction/displacement, which is a separate, already-documented trade-off).
      const attackerKey = mintKeypair();
      for (let i = 0; i < 20; i++) {
        const posted = await relayClient(relay.origin).postJoin(recordId, {
          proof: stolen["proof"], seat: "nik", pubkey: attackerKey.publicKey,
        });
        assert.ok(posted.status === 200 || posted.status === 201, `flood entry ${i} refused: ${JSON.stringify(posted.body)}`);
      }

      // The honest grant still lands (the countersign loop's own default cadence).
      await watcherB.waitUntil(() => {
        const cls = classifyRecord(readDir(joinedDir).txns);
        return cls.kind === "signed" && (cls.authorized.get("nik") ?? []).length > 0;
      }, 30_000, "nik was never granted at all");

      // TASK 11 (spec §5): the join carried nik's OWN box key, and the countersign wrapped the
      // founding epoch to it -- so nik's own host, through its own MCP surface, reads the
      // founder's sealed sentinel at once. Before this task's fix, `grantAtDoor` would have
      // minted a LOCAL box under hostA's keystore instead -- a wrap nik's host could never open --
      // and this read would come back refusing (`noKeyToReadSentence`) or empty.
      const joinedRead = await mcpTool(hostB.origin, "zettel_read", { record: joinReceipt.name });
      assert.ok(joinedRead.includes("hello from the founder"), "nik's own host could not read the founder's sealed text");

      const finalCls = classifyRecord(readDir(joinedDir).txns);
      assert.equal(finalCls.kind, "signed");
      if (finalCls.kind !== "signed") throw new Error("unreachable");
      const nikKeys = finalCls.authorized.get("nik") ?? [];
      const bOwnKey = keyFor("nik", hostB.keysRoot);
      assert.deepEqual(nikKeys, [bOwnKey.publicKey], "nik is bound to B's OWN key");
      assert.ok(!nikKeys.includes(attackerKey.publicKey), "the attacker's replayed proof never bound the seat to their key");
    } finally {
      if (hostB) await hostB.stop();
      if (hostA) await hostA.stop();
      await relay.stop();
    }
  },
);

// I1a (IMPORTANT, final review): `runSync` used to fire from exactly one door -- `POST /txn`'s
// own `wrappedAcceptTxn` -- so an MCP write (`writeAtDoor`, the path every write tool takes) wrote
// straight to disk and returned, with no doorbell of its own. Proven here the direct way: an MCP
// `zettel_append` on an already-shared record, and NOTHING else touches the system -- no raw
// `POST /txn`, no restart -- yet the appended txn reaches the relay.
test(
  "I1a: an MCP zettel_append on a shared record reaches the relay with no raw POST /txn and no restart",
  { timeout: 30_000 },
  async () => {
    const relay = await startRelay("tools-i1a-relay-");
    let hostA: FixWaveHost | null = null;
    try {
      const watcher = makeFixWaveWatcher();
      let dirA = "";
      let lastPushed: readonly string[] = [];
      hostA = await openFixWaveHost("tools-i1a-a-", {
        onSyncDone: (dir, report) => { if (dir === dirA) { lastPushed = report.pushed; watcher.onSyncDone(); } },
      });
      // An MCP write is the point of this scene, and MCP is the agent's door: the founder is an
      // introduced agent seat (the MCP door refuses a bare human seat since 2026-09-14).
      await mcpTool(hostA.origin, "zettel_introduce", { seat: "cc/founder", purpose: "founds the i1a fixture" });
      await mcpTool(hostA.origin, "zettel_create_record", { name: "i1arec", seat: "cc/founder", solo: true });
      dirA = join(hostA.heldRoot, "i1arec.zettel");
      const shareReceipt = JSON.parse(await mcpTool(hostA.origin, "zettel_share", { record: "i1arec", relay: relay.origin })) as
        { recordId: string };
      const recordId = shareReceipt.recordId;

      const before = await relayClient(relay.origin).manifest(recordId);
      const beforeNames = new Set((before.body as { readonly manifest: readonly { name: string }[] }).manifest.map((m) => m.name));

      const appendReceipt = JSON.parse(await mcpTool(hostA.origin, "zettel_append", { record: "i1arec", markdown: "an MCP-only line", seat: "cc/founder" })) as
        { appended: string[] };
      assert.ok(appendReceipt.appended.length > 0);

      // NO raw POST /txn happened anywhere in this test -- only MCP calls. Wait for the doorbell
      // this write must now ring on its own.
      await watcher.waitUntil(() => lastPushed.length > 0, 15_000, "the MCP write never reached the relay -- the doorbell never fired");

      const after = await relayClient(relay.origin).manifest(recordId);
      const afterNames = (after.body as { readonly manifest: readonly { name: string }[] }).manifest.map((m) => m.name);
      const newOnes = afterNames.filter((n) => !beforeNames.has(n));
      assert.ok(newOnes.length > 0, "the relay's manifest never grew -- the MCP write never propagated");
    } finally {
      if (hostA) await hostA.stop();
      await relay.stop();
    }
  },
);

// I1b (IMPORTANT, final review): `runCountersign` was reachable ONLY through `runSync`'s own
// triggers (the doorbell, and the relay's SSE) -- and a join posts nothing to the relay's TXN
// stream, so it emits no SSE event either. An inviter's host that writes NOTHING of its own (an
// MCP-only host that only ever mints an invite and waits) would otherwise never notice a redeemed
// invite sitting in the joins box, deadlocking the invitee forever. Proven here with hostA staying
// up the WHOLE time (no restart, no other write) and a short `countersignPollMs` so the
// INDEPENDENT timer -- not the SSE-reconnect-on-restart path the earlier "invites" mega-test
// exercises -- is what completes the countersign.
test(
  "I1b: an MCP-only inviter's join gets countersigned by the independent timer, with no restart and no other trigger",
  { timeout: 30_000 },
  async () => {
    const relay = await startRelay("tools-i1b-relay-");
    let hostA: FixWaveHost | null = null;
    let hostB: FixWaveHost | null = null;
    try {
      // A SHORT poll -- this is what proves the timer, not the 3s production default, which a
      // test would otherwise just get lucky waiting past.
      hostA = await openFixWaveHost("tools-i1b-a-", { countersignPollMs: 50 });
      // clear: this scene SHARES/JOINS end to end; a sealed one needs the join box's key (task 11) and the sealed tracer (task 15).
      birthAsPerson(hostA.heldRoot, hostA.keysRoot, "i1brec", "julian", { clear: true });
      await mcpTool(hostA.origin, "zettel_share", { record: "i1brec", relay: relay.origin });
      const inviteReceipt = JSON.parse(await mcpTool(hostA.origin, "zettel_invite", { record: "i1brec", seat: "cc/nik" })) as
        { blob: string };
      const blob = inviteReceipt.blob;

      const watcherB = makeFixWaveWatcher();
      let joinedDir = "";
      hostB = await openFixWaveHost("tools-i1b-b-", { onSyncDone: (dir) => { if (dir === joinedDir) watcherB.onSyncDone(); } });
      const joinReceipt = JSON.parse(await mcpTool(hostB.origin, "zettel_join", { blob })) as { name: string; seat: string };
      joinedDir = join(hostB.heldRoot, `${joinReceipt.name}.zettel`);

      // hostA is NEVER stopped or restarted, and does nothing else -- the ONLY thing that can
      // notice B's join and countersign it is I1's independent timer.
      await watcherB.waitUntil(() => {
        const cls = classifyRecord(readDir(joinedDir).txns);
        return cls.kind === "signed" && (cls.authorized.get("cc/nik") ?? []).length > 0;
      }, 20_000, "the join was never countersigned -- the independent timer never fired, or never pushed");

      const appendReceipt = JSON.parse(await mcpTool(hostB.origin, "zettel_append", { record: joinReceipt.name, markdown: "nik writes for real", seat: "cc/nik" })) as
        { appended: string[] };
      assert.ok(appendReceipt.appended.length > 0);
    } finally {
      if (hostB) await hostB.stop();
      if (hostA) await hostA.stop();
      await relay.stop();
    }
  },
);

// I3 (IMPORTANT, final review): `zettel_join` writes its OWN mirror `pendingInvites` entry so its
// own listings/write-door refusals can answer "is my own join pending" locally. That entry is
// indistinguishable from an inviter's, so the JOINER's own `runCountersign` ran on every sync
// round for the life of the record, matched its own claim, and called `keyFor(cls.founder,
// keysRoot)` -- which MINTS on first use -- fabricating a key file under the FOUNDER's seat name
// inside the JOINER's own keystore (an attribution hazard, ADR 012). Proven here across SEVERAL
// real sync rounds after the grant lands (each one driven by a real `zettel_append`, never a
// timer or a sleep) that the joiner's keystore holds ONLY its own seat's key.
test(
  "I3: after a join, the joiner's keystore holds ONLY its own seat's key -- never a key minted under the founder's name -- across several sync rounds",
  { timeout: 30_000 },
  async () => {
    const relay = await startRelay("tools-i3-relay-");
    let hostA: FixWaveHost | null = null;
    let hostB: FixWaveHost | null = null;
    try {
      hostA = await openFixWaveHost("tools-i3-a-");
      // clear: this scene SHARES/JOINS end to end; a sealed one needs the join box's key (task 11) and the sealed tracer (task 15).
      birthAsPerson(hostA.heldRoot, hostA.keysRoot, "i3rec", "julian", { clear: true });
      await mcpTool(hostA.origin, "zettel_share", { record: "i3rec", relay: relay.origin });
      const inviteReceipt = JSON.parse(await mcpTool(hostA.origin, "zettel_invite", { record: "i3rec", seat: "cc/nik" })) as
        { blob: string };
      const blob = inviteReceipt.blob;

      const watcherB = makeFixWaveWatcher();
      let joinedDir = "";
      let syncCount = 0;
      hostB = await openFixWaveHost("tools-i3-b-", {
        onSyncDone: (dir) => { if (dir === joinedDir) { syncCount++; watcherB.onSyncDone(); } },
      });
      const joinReceipt = JSON.parse(await mcpTool(hostB.origin, "zettel_join", { blob })) as { name: string; seat: string };
      joinedDir = join(hostB.heldRoot, `${joinReceipt.name}.zettel`);

      await watcherB.waitUntil(() => {
        const cls = classifyRecord(readDir(joinedDir).txns);
        return cls.kind === "signed" && (cls.authorized.get("cc/nik") ?? []).length > 0;
      }, 20_000, "the grant never landed");

      // SEVERAL MORE real sync rounds, each one exercising B's own `runCountersign` afresh (its
      // mirror `pendingInvites` entry is NEVER cleaned up, spec §6's own "no stored pending flag
      // to clean up" — so B's countersign attempt runs again on every single one of these). Each
      // iteration waits for a FRESH `onSyncDone` (the count strictly increasing), never a bare
      // sleep, and never a check that is trivially already true.
      for (let i = 0; i < 3; i++) {
        const before = syncCount;
        const appendReceipt = JSON.parse(await mcpTool(hostB.origin, "zettel_append", { record: joinReceipt.name, markdown: `nik's line ${i}`, seat: "cc/nik" })) as
          { appended: string[] };
        assert.ok(appendReceipt.appended.length > 0);
        await watcherB.waitUntil(() => syncCount > before, 15_000, `sync round ${i} never completed`);
      }

      // `keyFor` mints a box (X25519) key beside the signing (Ed25519) key (Task 7), so B's own
      // seat now owns TWO files -- still only its own seat's files, never the founder's.
      const keyFiles = (dir: string, prefix = ""): string[] => readdirSync(dir, { withFileTypes: true })
        .flatMap((e) => e.isDirectory() ? keyFiles(join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`]);
      assert.deepEqual(
        keyFiles(hostB.keysRoot).sort(),
        ["cc/nik.box.pem", "cc/nik.pem"],
        "B's keystore holds ONLY its own seat's keys (signing + box)",
      );
      assert.ok(!existsSync(join(hostB.keysRoot, "julian.pem")), "no key was ever minted under the founder's name on B's host");
      assert.ok(!existsSync(join(hostB.keysRoot, "julian.box.pem")), "no box key was ever minted under the founder's name on B's host");
    } finally {
      if (hostB) await hostB.stop();
      if (hostA) await hostA.stop();
      await relay.stop();
    }
  },
);

test("zettel_ask mints a tickable question card that zettel_rule accepts, decides, and routes to the asker", async () => {
  const held = tmp("tools-ask-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "notebook", seat: "cc/asker" }, ctx);

  const asked = JSON.parse(await toolNamed(tools, "zettel_ask").call({
    record: "notebook",
    seat: "cc/asker",
    question: "Ship it now, or wait?",
    options: ["Ship now", "Wait a week"],
    recommended: 1,
  }, ctx)) as { asked: string; options: string[]; recommended?: string };
  assert.ok(asked.asked, "the receipt names the question block");
  assert.equal(asked.options.length, 2, "the receipt names every option block");
  assert.equal(asked.recommended, asked.options[1], "the receipt names the recommended option");

  // The marks landed where the card contract reads them: kind=question on the question's
  // marker, recommended on the chosen option's marker (attributesAt is the reader the rule
  // door and the browser card both resolve through).
  const dir = join(held, "notebook.zettel");
  const { baseJson, txns } = readDir(dir);
  const doc = loadDoc(baseJson, txns);
  const qReading = blockReading(doc, asked.asked);
  assert.ok(qReading, "question block reads back");
  assert.equal(attributesAt(doc, qReading.markerOffset)["kind"], "question");
  assert.equal(qReading.text, "Ship it now, or wait?");
  const recReading = blockReading(doc, asked.options[1]!);
  assert.ok(recReading, "recommended option reads back");
  assert.ok(attributesAt(doc, recReading.markerOffset)["recommended"], "recommended mark is live");
  const plainReading = blockReading(doc, asked.options[0]!);
  assert.ok(plainReading, "first option reads back");
  assert.equal(attributesAt(doc, plainReading.markerOffset)["recommended"], undefined, "only the named option is recommended");

  // The strongest half of the gate: the minted structure satisfies zettel_rule's own two-hop
  // validation (nested list -> question with a LIVE kind=question mark), the ruling decides
  // the question, and the decision routes to the asker's seat — ticking summons the asker.
  const ruled = JSON.parse(await toolNamed(tools, "zettel_rule").call({
    record: "notebook", seat: "julian", handle: asked.options[0]!,
  }, ctx)) as { ruled: string; question: string; decidedFor: string };
  assert.equal(ruled.question, asked.asked);
  assert.equal(ruled.decidedFor, "cc/asker");
});

test("zettel_ask refuses a slate it could not render as a card", async () => {
  const held = tmp("tools-ask-refuse-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "notebook", seat: "cc/asker" }, ctx);
  const ask = toolNamed(tools, "zettel_ask");

  await assert.rejects(
    () => ask.call({ record: "notebook", seat: "cc/asker", question: "One-horse race?", options: ["Only choice"] }, ctx),
    /at least two options/,
    "a single option is not a question",
  );
  await assert.rejects(
    () => ask.call({ record: "notebook", seat: "cc/asker", question: "Which?", options: ["a", "b"], recommended: 2 }, ctx),
    /recommended/,
    "a recommendation must name one of the options",
  );
  const { txns } = readDir(join(held, "notebook.zettel"));
  assert.equal(txns.length, 1, "refusals mint nothing: only the birth transaction exists");
});

// ── Task 4 (margin-questions spec §3): zettel_ask {thread} — the question turn lands as a reply
// turn in the thread's margin, never touching the document body. Fixture mirrors the tracer at
// the top of this file: grow the empty birth block through the kernel directly, then open a
// thread on it via zettel_comment (slice-1 surface) to get a thread= handle to ask into.
const threadFixture = async (
  tools: readonly McpTool[], ctx: McpCtx, dir: string,
): Promise<{ threadHandle: string; openingReply: string }> => {
  const grown = readDir(dir);
  const author = new Client("cc/host-fixture", grown.baseJson, grown.txns);
  writeTxn(dir, author.append("The first line of the notebook.", "test/fixture"));
  const read2 = await toolNamed(tools, "zettel_read").call({ record: "notebook" }, ctx);
  const handle2 = read2.split("\n").find((l) => l.includes("first line"))!.trim().split(/\s+/)[0]!;
  const commented = JSON.parse(await toolNamed(tools, "zettel_comment").call(
    { record: "notebook", handle: handle2, text: "kickoff", seat: "cc/asker" }, ctx)) as { thread: string };
  const { baseJson, txns } = readDir(dir);
  const doc = loadDoc(baseJson, txns);
  const openingReply = readThreads(doc).find((t) => t.handle === commented.thread)!.replies[0]!.handle;
  return { threadHandle: commented.thread, openingReply };
};

test("zettel_ask {thread}: mints ONE reply turn in the margin — question+options readable, un-decided, receipt carries a COUNT not handles", async () => {
  const held = tmp("tools-ask-thread-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "notebook", seat: "cc/asker" }, ctx);
  const dir = join(held, "notebook.zettel");
  const { threadHandle } = await threadFixture(tools, ctx, dir);

  const asked = JSON.parse(await toolNamed(tools, "zettel_ask").call({
    record: "notebook", seat: "cc/asker", thread: threadHandle,
    question: "Ship it now, or wait?", options: ["Ship now", "Wait a week"], recommended: 1,
  }, ctx)) as { asked: string; thread: string; options: number };

  assert.ok(asked.asked, "the receipt names the new turn's reply handle");
  assert.equal(asked.thread, threadHandle);
  assert.equal(asked.options, 2, "spec §3: the receipt carries a COUNT of options, never option handles");

  const { baseJson, txns } = readDir(dir);
  const doc = loadDoc(baseJson, txns);
  const thread = readThreads(doc).find((t) => t.handle === threadHandle)!;
  assert.equal(thread.replies.length, 2, "exactly one new turn landed (the opening comment, plus this one)");
  const turn = thread.replies.find((r) => r.handle === asked.asked)!;
  assert.ok(turn, "the minted turn reads back by the receipt's own handle");
  assert.equal(turn.blocks[0]?.kind, "question");
  assert.equal(turn.blocks[0]?.text, "Ship it now, or wait?");
  assert.equal(turn.blocks[1]?.kind, "option");
  assert.equal(turn.blocks[1]?.text, "Ship now");
  assert.equal(turn.blocks[1]?.recommended, undefined);
  assert.equal(turn.blocks[2]?.kind, "option");
  assert.equal(turn.blocks[2]?.text, "Wait a week");
  assert.equal(turn.blocks[2]?.recommended, true);

  const card = questionCardOf(thread, turn);
  assert.ok(card, "questionCardOf recognizes the minted turn as a card");
  assert.equal(card!.decided, null, "no ruling has landed yet — un-decided");
  assert.equal(card!.question, "Ship it now, or wait?");
  assert.deepEqual(card!.options, [
    { text: "Ship now", recommended: false },
    { text: "Wait a week", recommended: true },
  ]);
});

test("zettel_ask {thread, reply}: the reply arg records the branch (in-reply-to)", async () => {
  const held = tmp("tools-ask-branch-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "notebook", seat: "cc/asker" }, ctx);
  const dir = join(held, "notebook.zettel");
  const { threadHandle, openingReply } = await threadFixture(tools, ctx, dir);

  const asked = JSON.parse(await toolNamed(tools, "zettel_ask").call({
    record: "notebook", seat: "cc/asker", thread: threadHandle, reply: openingReply,
    question: "Which way?", options: ["a", "b"],
  }, ctx)) as { asked: string; thread: string; options: number };

  const { baseJson, txns } = readDir(dir);
  const doc = loadDoc(baseJson, txns);
  const turn = readThreads(doc).find((t) => t.handle === threadHandle)!.replies.find((r) => r.handle === asked.asked)!;
  assert.equal(turn.inReplyTo?.state, "resolved");
  assert.equal(turn.inReplyTo?.value, openingReply, "the branch targets the reply named by the reply= arg");
});

test("zettel_ask {thread}: a handle that is not a thread refuses via requireHandle's own sentence", async () => {
  const held = tmp("tools-ask-badthread-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "notebook", seat: "cc/asker" }, ctx);
  const dir = join(held, "notebook.zettel");
  const grown = readDir(dir);
  const author = new Client("cc/host-fixture", grown.baseJson, grown.txns);
  writeTxn(dir, author.append("The first line of the notebook.", "test/fixture"));
  const read2 = await toolNamed(tools, "zettel_read").call({ record: "notebook" }, ctx);
  const blockHandle = read2.split("\n").find((l) => l.includes("first line"))!.trim().split(/\s+/)[0]!;

  await assert.rejects(
    toolNamed(tools, "zettel_ask").call({
      record: "notebook", seat: "cc/asker", thread: blockHandle,
      question: "Ship it now, or wait?", options: ["Ship now", "Wait a week"],
    }, ctx),
    /ask: .* names a BLOCK, and ask takes a THREAD/,
    "requireHandle's own grain-mismatch sentence, not a bespoke door refusal",
  );
  const { txns } = readDir(dir);
  assert.equal(txns.length, 2, "the refusal mints nothing: birth + the fixture's own append, no ask txn");
});

// Final review wave, Minor #4(b) (house law: absence refuses, never substitutes): `reply` only
// means anything alongside `thread` (it branches the new question turn onto an existing reply in
// that thread's margin) — without `thread`, it used to be silently ignored and the call fell
// through to BODY MODE, minting a body card the caller never asked for.
test("zettel_ask: `reply` without `thread` refuses by name instead of silently ignoring reply", async () => {
  const held = tmp("tools-ask-reply-no-thread-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "notebook", seat: "cc/asker" }, ctx);
  const dir = join(held, "notebook.zettel");
  const { openingReply } = await threadFixture(tools, ctx, dir);

  const txnCountBefore = readDir(dir).txns.length;
  await assert.rejects(
    toolNamed(tools, "zettel_ask").call({
      record: "notebook", seat: "cc/asker", reply: openingReply,
      question: "Ship it now, or wait?", options: ["Ship now", "Wait a week"],
    }, ctx),
    /ask: reply branches a margin question, which needs its thread — pass thread too, or drop reply\./,
  );
  assert.equal(readDir(dir).txns.length, txnCountBefore, "the refusal mints nothing");
});

// ── Task 5 (margin-questions spec §3/§4): zettel_rule's reply-grain arm — a tick by turn
// handle + ordinal, minting a branched ruling turn that summons the asker. `threadFixture`
// (above) mints the thread; `zettel_ask {thread}` mints the question turn to rule on.

// Walks every txn file under `<dir>/txns/**` and folds `mentionedSeats` over each — the same
// structural read `zettel watch`'s doorbell and the e2e suite use (reply-mentions.test.ts's own
// `seatsSummoned`), never the console.
const seatsMentionedIn = (dir: string): string[] => {
  const out = new Set<string>();
  const root = join(dir, "txns");
  const walk = (d: string): void => {
    for (const entry of readdirSync(d)) {
      const p = join(d, entry);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!entry.endsWith(".json")) continue;
      for (const s of mentionedSeats(JSON.parse(readFileSync(p, "utf8")))) out.add(s);
    }
  };
  walk(root);
  return [...out].sort();
};

test("zettel_rule {handle: reply=, option: n}: mints a branched ruling turn that decides the card and summons the asker", async () => {
  const held = tmp("tools-rule-reply-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "notebook", seat: "cc/asker" }, ctx);
  const dir = join(held, "notebook.zettel");
  const { threadHandle } = await threadFixture(tools, ctx, dir);

  const asked = JSON.parse(await toolNamed(tools, "zettel_ask").call({
    record: "notebook", seat: "cc/asker", thread: threadHandle,
    question: "Ship it now, or wait?", options: ["Ship now", "Wait a week"],
  }, ctx)) as { asked: string; thread: string; options: number };

  const ruled = JSON.parse(await toolNamed(tools, "zettel_rule").call({
    record: "notebook", seat: "julian", handle: asked.asked, option: 1,
  }, ctx)) as { ruled: number; question: string; thread: string; decidedFor: string };

  assert.equal(ruled.ruled, 1, "the receipt names the ORDINAL, not an option handle (margin form)");
  assert.equal(ruled.question, asked.asked);
  assert.equal(ruled.thread, threadHandle);
  assert.equal(ruled.decidedFor, "cc/asker", "the asker is the question turn's own author");

  const doc = loadDoc(readDir(dir).baseJson, readDir(dir).txns);
  const thread = readThreads(doc).find((t) => t.handle === threadHandle)!;
  const turn = thread.replies.find((r) => r.handle === asked.asked)!;
  const card = questionCardOf(thread, turn)!;
  assert.ok(card.decided, "the fold shows the card decided");
  assert.equal(card.decided!.ordinal, 1);
  assert.equal(card.decided!.quote, "Wait a week");
  assert.equal(card.decided!.quoteMatchesSlate, true, "the ruling's quote still matches the slate at its ordinal");
  assert.equal(card.decided!.by, "julian", "by names the ruler's seat");

  // THE SUMMON: the mention lands structurally in the written txn file, readable the same way
  // the doorbell reads it — not merely asserted off the in-memory receipt.
  assert.ok(seatsMentionedIn(dir).includes("cc/asker"), "the ruling turn's mention summons the asker");
});

test("zettel_rule reply form: a reply handle without `option` refuses by name", async () => {
  const held = tmp("tools-rule-reply-noopt-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "notebook", seat: "cc/asker" }, ctx);
  const dir = join(held, "notebook.zettel");
  const { threadHandle } = await threadFixture(tools, ctx, dir);
  const asked = JSON.parse(await toolNamed(tools, "zettel_ask").call({
    record: "notebook", seat: "cc/asker", thread: threadHandle,
    question: "Ship it now, or wait?", options: ["Ship now", "Wait a week"],
  }, ctx)) as { asked: string };

  const txnCountBefore = readDir(dir).txns.length;
  await assert.rejects(
    toolNamed(tools, "zettel_rule").call({ record: "notebook", seat: "julian", handle: asked.asked }, ctx),
    /rule: a margin option is named by ordinal: \{"option": <n>\}/,
  );
  assert.equal(readDir(dir).txns.length, txnCountBefore, "the refusal mints nothing");
});

test("zettel_rule reply form: a turn that is not a question refuses by name", async () => {
  const held = tmp("tools-rule-reply-notquestion-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "notebook", seat: "cc/asker" }, ctx);
  const dir = join(held, "notebook.zettel");
  const { threadHandle, openingReply } = await threadFixture(tools, ctx, dir);

  const txnCountBefore = readDir(dir).txns.length;
  await assert.rejects(
    toolNamed(tools, "zettel_rule").call({ record: "notebook", seat: "julian", handle: openingReply, option: 0 }, ctx),
    new RegExp(`rule: ${openingReply.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} is not a question turn`),
  );
  assert.equal(readDir(dir).txns.length, txnCountBefore, "the refusal mints nothing");
});

test("zettel_rule reply form: an ordinal past the slate refuses naming the slate size", async () => {
  const held = tmp("tools-rule-reply-oor-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "notebook", seat: "cc/asker" }, ctx);
  const dir = join(held, "notebook.zettel");
  const { threadHandle } = await threadFixture(tools, ctx, dir);
  const asked = JSON.parse(await toolNamed(tools, "zettel_ask").call({
    record: "notebook", seat: "cc/asker", thread: threadHandle,
    question: "Ship it now, or wait?", options: ["Ship now", "Wait a week"],
  }, ctx)) as { asked: string };

  const txnCountBefore = readDir(dir).txns.length;
  await assert.rejects(
    toolNamed(tools, "zettel_rule").call({ record: "notebook", seat: "julian", handle: asked.asked, option: 5 }, ctx),
    /rule: .*\b2\b.*option/i,
    "the refusal names the slate size (2 options)",
  );
  assert.equal(readDir(dir).txns.length, txnCountBefore, "the refusal mints nothing");
});

test("zettel_rule reply form: an already-decided question refuses naming the earlier ruling", async () => {
  const held = tmp("tools-rule-reply-decided-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "notebook", seat: "cc/asker" }, ctx);
  const dir = join(held, "notebook.zettel");
  const { threadHandle } = await threadFixture(tools, ctx, dir);
  const asked = JSON.parse(await toolNamed(tools, "zettel_ask").call({
    record: "notebook", seat: "cc/asker", thread: threadHandle,
    question: "Ship it now, or wait?", options: ["Ship now", "Wait a week"],
  }, ctx)) as { asked: string };

  const firstRuling = JSON.parse(await toolNamed(tools, "zettel_rule").call({
    record: "notebook", seat: "julian", handle: asked.asked, option: 0,
  }, ctx)) as { ruled: number };
  assert.equal(firstRuling.ruled, 0);

  const doc = loadDoc(readDir(dir).baseJson, readDir(dir).txns);
  const thread = readThreads(doc).find((t) => t.handle === threadHandle)!;
  const turn = thread.replies.find((r) => r.handle === asked.asked)!;
  const rulingHandle = questionCardOf(thread, turn)!.decided!.rulingHandle;
  const txnCountBefore = readDir(dir).txns.length;

  await assert.rejects(
    toolNamed(tools, "zettel_rule").call({ record: "notebook", seat: "cc/dissenter", handle: asked.asked, option: 1 }, ctx),
    new RegExp(`rule: this question was decided by ${rulingHandle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}; later turns are dissent — reply instead`),
  );
  assert.equal(readDir(dir).txns.length, txnCountBefore, "the refusal mints nothing beyond the ask and the first ruling");
});

// Final review wave, Minor #4(a) (house law: absence refuses, never substitutes): passing
// `option` alongside a BODY block handle used to fall straight through to the unchanged body
// form, silently ignoring `option` — a caller who meant the margin form (a reply= handle) but
// pasted a block handle by mistake got body-form behaviour with no signal anything was dropped.
test("zettel_rule: a BLOCK handle plus `option` refuses by name instead of silently ignoring option", async () => {
  const held = tmp("tools-rule-block-plus-option-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "notebook", seat: "cc/asker" }, ctx);

  const asked = JSON.parse(await toolNamed(tools, "zettel_ask").call({
    record: "notebook", seat: "cc/asker", question: "Ship it now, or wait?", options: ["Ship now", "Wait a week"],
  }, ctx)) as { asked: string; options: string[] };

  const dir = join(held, "notebook.zettel");
  const txnCountBefore = readDir(dir).txns.length;
  await assert.rejects(
    toolNamed(tools, "zettel_rule").call({
      record: "notebook", seat: "julian", handle: asked.options[0]!, option: 0,
    }, ctx),
    new RegExp(
      `rule: option names a margin ordinal, and ${asked.options[0]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} ` +
      "is a body block — pass a reply= handle for a margin ruling, or drop option\\.",
    ),
  );
  assert.equal(readDir(dir).txns.length, txnCountBefore, "the refusal mints nothing");
});

// ── Task 6 (margin-questions spec §4, "a ruled question freezes"): the freeze lives in
// `buildEditReply` (packages/marginalia/src/comments.ts), so every door built on it inherits the
// refusal for free — `zettel_edit_reply` calls `Client.editReplyMarkdown` (client-core.ts) which
// converges on `editReplyBlocks` -> `buildEditReply`, exactly like the pane's turn editor
// (tools/newsprint/web/main.ts:1535's `writer.editReplyBlocks` call, wired from turn-editor.ts's
// `onSave`; see writes.ts:278). This test proves the MCP door surfaces the SAME sentence the
// builder throws — one decider, every door.
test("zettel_edit_reply on a RULED question turn refuses with the freeze sentence — same door as the pane's turn editor", async () => {
  const held = tmp("tools-edit-reply-frozen-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "notebook", seat: "cc/asker" }, ctx);
  const dir = join(held, "notebook.zettel");
  const { threadHandle } = await threadFixture(tools, ctx, dir);
  const asked = JSON.parse(await toolNamed(tools, "zettel_ask").call({
    record: "notebook", seat: "cc/asker", thread: threadHandle,
    question: "Ship it now, or wait?", options: ["Ship now", "Wait a week"],
  }, ctx)) as { asked: string };

  await toolNamed(tools, "zettel_rule").call({
    record: "notebook", seat: "julian", handle: asked.asked, option: 1,
  }, ctx);

  const doc = loadDoc(readDir(dir).baseJson, readDir(dir).txns);
  const thread = readThreads(doc).find((t) => t.handle === threadHandle)!;
  const turn = thread.replies.find((r) => r.handle === asked.asked)!;
  const rulingHandle = questionCardOf(thread, turn)!.decided!.rulingHandle;
  const txnCountBefore = readDir(dir).txns.length;

  await assert.rejects(
    toolNamed(tools, "zettel_edit_reply").call({
      record: "notebook", seat: "cc/asker", thread: threadHandle, reply: asked.asked,
      markdown: "Ship it right now, or wait?",
    }, ctx),
    new RegExp(
      `edit-reply: this question was ruled \\(${rulingHandle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\); ` +
      "a ruled slate is frozen — reply with dissent instead\\. Nothing was written\\.",
    ),
  );
  assert.equal(readDir(dir).txns.length, txnCountBefore, "the refusal mints nothing");
});

// ── renudge Task 2: the door appends the owed notice ──────────────────────────────────────────
// Spec: docs/superpowers/specs/2026-08-30-renudge-design.md §2. Built entirely on Task 1's pure
// `owedNotice` (owed-notice.ts) -- these tests prove it actually rides the wire, at the single
// seam every tool's result passes through (mcp-tools.ts's own wrapper, before mcp.ts's handleMcp
// ever sees the string) -- without touching any of the ~20 individual `call` bodies above. The
// seam is generic over whatever shape `text` is; every tool it is actually wired to today
// (SEAT_BEARING_TOOLS) returns a JSON write receipt, so that is the only shape these tests cover
// -- no read tool names an acting seat yet, so no prose-shaped response carries a notice today.

/** Fixture: julian appends a fresh block, then comments on it @-mentioning `seat` -- the
 *  standard way every test below puts `seat` in debt on one open thread. Returns that thread's
 *  handle, entirely through the MCP doors (never the raw kernel Client). */
const mentionSeat = async (
  tools: readonly McpTool[], ctx: McpCtx, record: string, seat: string, label: string,
): Promise<{ readonly thread: string }> => {
  const appended = JSON.parse(await toolNamed(tools, "zettel_append").call(
    { record, markdown: `block for ${label}`, seat: "julian" }, ctx)) as { appended: string[] };
  const commented = JSON.parse(await toolNamed(tools, "zettel_comment").call(
    { record, handle: appended.appended[0]!, text: `please look @${seat}`, seat: "julian" }, ctx)) as { thread: string };
  return { thread: commented.thread };
};

test("renudge (a): a seat-bearing write tool's response carries the owed notice, and the receipt's own JSON is byte-identical to the no-debt case", async () => {
  const held = tmp("renudge-a-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "door-a", seat: "cc/founder" }, ctx);
  const MYSEAT = "cc/renudge-a";

  // The no-debt baseline, captured BEFORE MYSEAT is owed anything at all: a fully predictable
  // receipt, with no notice possible (nothing anywhere names MYSEAT yet).
  const controlThread = (await mentionSeat(tools, ctx, "door-a", "cc/bystander", "control")).thread;
  const noDebt = await toolNamed(tools, "zettel_resolve").call({ record: "door-a", handle: controlThread, seat: MYSEAT }, ctx);
  assert.equal(noDebt, JSON.stringify({ resolved: controlThread }), "no-debt baseline: pure receipt, nothing appended");

  const owedThread = (await mentionSeat(tools, ctx, "door-a", MYSEAT, "owed")).thread;
  // Cleared immediately (not asserted) so the debt below is armed by exactly ONE open thread.
  await toolNamed(tools, "zettel_resolve").call({ record: "door-a", handle: owedThread, seat: MYSEAT }, ctx);

  // Re-arm the debt, then have MYSEAT act on a THIRD thread -- proving the notice fires from ANY
  // write tool, not just one that happens to touch the owed thread itself.
  const reArmed = (await mentionSeat(tools, ctx, "door-a", MYSEAT, "re-armed")).thread;
  const another = (await mentionSeat(tools, ctx, "door-a", "cc/bystander", "another")).thread;
  const owedResponse = await toolNamed(tools, "zettel_resolve").call({ record: "door-a", handle: another, seat: MYSEAT }, ctx);

  const lines = owedResponse.split("\n");
  assert.equal(lines.length, 2, `expected exactly one trailing notice line, got: ${JSON.stringify(owedResponse)}`);
  assert.equal(lines[0], JSON.stringify({ resolved: another }), "the receipt's own JSON is byte-identical to the no-debt case");
  assert.match(lines[1]!, new RegExp(`^⚠ 1 unanswered in door-a — julian, "please look @${MYSEAT.replace("/", "\\/")}" \\(reply=`));
  void owedThread; // exercised above only to prove resolving it clears its own debt; unused past that
  void reArmed; // exercised above only to arm the SECOND debt; unused past that
});

test("renudge (b): nothing owed -> the response is byte-identical, single line, no residue", async () => {
  const held = tmp("renudge-b-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "door-b", seat: "cc/founder" }, ctx);
  const MYSEAT = "cc/renudge-b";

  const text = await toolNamed(tools, "zettel_append").call({ record: "door-b", markdown: "nothing owed here", seat: MYSEAT }, ctx);
  assert.doesNotMatch(text, /\n/, "a nothing-owed response carries no trailing notice line");
  assert.equal(text, JSON.stringify(JSON.parse(text)), "the response is exactly its own JSON, nothing appended");
  assert.doesNotMatch(text, /⚠/);
});

test("renudge (c): the notice never mutates -- the txn filename set is byte-identical before and after the SAME wrapped call that carries one", async () => {
  const held = tmp("renudge-c-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "door-c", seat: "cc/founder" }, ctx);
  const dir = join(held, "door-c.zettel");
  const MYSEAT = "cc/renudge-c";

  const handle = growParagraph(dir, "cc/fixture", "revise text, held constant");
  // Arms a debt for MYSEAT on a DIFFERENT block -- fixture setup, not the call under test.
  await mentionSeat(tools, ctx, "door-c", MYSEAT, "owed");

  // `readDir(dir).txns.map(name).sort()` (not a top-level `readdirSync`): a seat with a slash
  // (every `cc/...` seat in this suite) writes into a nested `txns/cc/` subdirectory, so a flat
  // top-level listing can miss a file landing one level down. `readDir` already walks recursively
  // (doc-io.ts) into the SAME flat `TxnFile[]` every other test in this file counts by.
  const filenamesOf = (): readonly string[] => readDir(dir).txns.map((t) => t.name).sort();
  const before = filenamesOf();

  // `zettel_revise` with markdown IDENTICAL to the block's current text takes its own documented
  // no-op path (mcp-tools.ts: `if (oldText === markdown) return receipt({ ..., unchanged: true
  // }, ...)`) and mints NOTHING -- a write-shaped, seat-bearing call whose UNDERLYING operation is
  // guaranteed to write zero txns of its own. That isolates whatever the notice wrapper itself
  // might write from whatever the tool's own operation writes: this is the SAME call, SAME
  // directory, measured immediately before and immediately after, exactly as brief Task 2's own
  // mutation gate asks (capture the txn file SET before/after and assert equality).
  const response = await toolNamed(tools, "zettel_revise").call(
    { record: "door-c", handle, markdown: "revise text, held constant", seat: MYSEAT }, ctx);
  assert.match(response, /⚠ 1 unanswered/, "fixture sanity: this call really does carry a notice");
  assert.match(response, /"unchanged":true/, "fixture sanity: the tool's OWN operation really is a no-op");

  const after = filenamesOf();
  assert.deepEqual(after, before, "the notice adds not a single txn file, even for a call whose own response carries one");
});

test("renudge (d): a seatless read tool carries no notice, even with a stray 'seat' key an owed seat would match", async () => {
  const held = tmp("renudge-d-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "door-d", seat: "cc/founder" }, ctx);
  const MYSEAT = "cc/renudge-d";
  await mentionSeat(tools, ctx, "door-d", MYSEAT, "owed");

  // zettel_read's own schema declares no `seat` -- it cannot name whom to check. Passing one
  // through the raw arguments object anyway (a caller could always do this; MCP arguments are
  // not schema-enforced at the JS-object boundary this wrapper sees) must not make the door guess.
  const text = await toolNamed(tools, "zettel_read").call({ record: "door-d", seat: MYSEAT }, ctx);
  assert.doesNotMatch(text, /⚠/, "a read tool that names no acting seat must never carry a notice");
});

test("renudge (e): answering the mention makes the very next call clean again -- derived, nothing cleared", async () => {
  const held = tmp("renudge-e-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "door-e", seat: "cc/founder" }, ctx);
  const MYSEAT = "cc/renudge-e";
  const { thread } = await mentionSeat(tools, ctx, "door-e", MYSEAT, "owed");

  const before = await toolNamed(tools, "zettel_append").call({ record: "door-e", markdown: "before answering", seat: MYSEAT }, ctx);
  assert.match(before, /⚠ 1 unanswered/, "fixture sanity: MYSEAT really is owed before answering");

  await toolNamed(tools, "zettel_reply").call({ record: "door-e", handle: thread, markdown: "answering now", seat: MYSEAT }, ctx);

  const after = await toolNamed(tools, "zettel_append").call({ record: "door-e", markdown: "after answering", seat: MYSEAT }, ctx);
  assert.doesNotMatch(after, /⚠/, "the very next call is clean -- derived from the record, nothing to clear");
});

test("renudge (f): a failed notice computation never fails a landed write -- the receipt survives, and the door says the check failed", async () => {
  const held = tmp("renudge-f-");
  const tools = zettelTools(custodyHandlers(held));
  const baseCtx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "door-f", seat: "cc/founder" }, baseCtx);
  const dir = join(held, "door-f.zettel");
  const MYSEAT = "cc/renudge-f";
  const txnCountBefore = readDir(dir).txns.length;

  // A ctx whose `resolveDir` mutates the filesystem out from under the SECOND caller only. The
  // FIRST call is the tool's own `found()`, at the very top of its `call` -- BEFORE it reads or
  // writes anything. The SECOND is `withOwedNotice`'s own lookup, which runs strictly AFTER
  // `tool.call` has already returned (so the write, if any, has already landed). Renaming
  // `base.json` away right there reproduces exactly the narrow window Finding 1 names -- a record
  // made unreadable between a landed write and the notice's later, separate read -- deterministically,
  // with no race and no timing dependency.
  let resolveDirCalls = 0;
  const basePath = join(dir, "base.json");
  const movedPath = join(dir, "base.json.moved");
  const ctx: McpCtx = {
    list: baseCtx.list,
    resolveDir: (name) => {
      resolveDirCalls += 1;
      const entry = baseCtx.resolveDir(name);
      if (resolveDirCalls === 2 && entry !== null) renameSync(basePath, movedPath);
      return entry;
    },
  };

  const body = JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "zettel_append", arguments: { record: "door-f", markdown: "lands anyway", seat: MYSEAT } },
  });
  const reply = await handleMcp(tools, body, ctx);
  assert.equal(reply.status, 200);
  const parsed = JSON.parse(reply.body!) as { result: { content: { text: string }[]; isError: boolean } };

  // (a) the response is NOT an error -- a failed notice must never turn a landed write into a
  // reported failure.
  assert.equal(parsed.result.isError, false, `expected success, got: ${parsed.result.content[0]!.text}`);

  const responseText = parsed.result.content[0]!.text;
  const lines = responseText.split("\n");
  // (b) the tool's own receipt is intact and parseable.
  const receipt = JSON.parse(lines[0]!) as { appended: string[] };
  assert.ok(Array.isArray(receipt.appended) && receipt.appended.length > 0, "receipt parses and names the appended block");
  // (c) the response carries the fixed "notice unavailable" line, not a swallowed silence and not
  // a raw exception message.
  assert.equal(lines.length, 2, `expected exactly one trailing line, got: ${JSON.stringify(responseText)}`);
  assert.equal(lines[1], "⚠ owed-work notice unavailable");

  // restore base.json before reading the directory back for assertion (d).
  renameSync(movedPath, basePath);
  // (d) the tool's txn is still on disk -- the write truly landed, independent of the notice.
  assert.equal(readDir(dir).txns.length, txnCountBefore + 1, "the write landed despite the notice computation failing");
});

test("renudge: SEAT_BEARING_TOOLS is exhaustive -- every real tool declaring a 'seat' schema property is classified", async () => {
  // TOTALITY, NOT VIGILANCE (review finding): nothing else forces a future `zettel_whatever` with
  // a real acting-caller `seat` to be added to SEAT_BEARING_TOOLS -- a human reading the comment
  // above it is the only thing keeping today's list correct. This test closes that gap: it walks
  // the REAL tool array `zettelTools(...)` returns (not a hand-written mirror of it) and demands
  // every tool whose own `inputSchema.properties` declares `seat` be accounted for by name, either
  // as a notice-bearing tool (SEAT_BEARING_TOOLS) or as a documented exclusion
  // (EXCLUDED_SEAT_TOOLS, keyed to a REASON string -- an empty or missing reason fails too, so
  // exclusion stays a decision someone wrote down, not a silent omission).
  const tools = zettelTools(null);
  const unclassified: string[] = [];
  for (const tool of tools) {
    const props = (tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
    if (!("seat" in props)) continue;
    if (SEAT_BEARING_TOOLS.has(tool.name)) continue;
    if (Object.prototype.hasOwnProperty.call(EXCLUDED_SEAT_TOOLS, tool.name)) {
      assert.ok(
        EXCLUDED_SEAT_TOOLS[tool.name]!.trim().length > 0,
        `EXCLUDED_SEAT_TOOLS.${tool.name} must carry a real reason string, not an empty one`,
      );
      continue;
    }
    unclassified.push(tool.name);
  }
  assert.deepEqual(
    unclassified, [],
    `these tools declare a "seat" schema property but are classified in NEITHER SEAT_BEARING_TOOLS ` +
    `nor EXCLUDED_SEAT_TOOLS -- add each to one, with a reason if excluded (spec §2, Task 2 review)`,
  );

  // Sanity: the deliberate exclusions are really the ones present, so a typo'd key in
  // EXCLUDED_SEAT_TOOLS (matching no real tool name) can't silently launder an unclassified tool
  // past the loop above.
  assert.deepEqual(Object.keys(EXCLUDED_SEAT_TOOLS).sort(), ["zettel_create_record", "zettel_introduce", "zettel_invite", "zettel_wait"]);
});

// ── Task 9: the regime is a birth flag, and a plaintext export says what it is (spec §0.5, §8.3) ─

test("zettel_create_record: sealed by default, `clear: true` opts out, and the receipt names the regime", async () => {
  const held = tmp("tools-regime-");
  const keysRoot = tmp("tools-regime-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  const tools = zettelTools(custody, { keysRoot });
  const ctx = ctxOver(held);

  const sealed = JSON.parse(await toolNamed(tools, "zettel_create_record").call(
    { name: "sealed", seat: "julian" }, ctx)) as { regime: string; custody: string };
  assert.equal(sealed.regime, "sealed");
  assert.equal(sealed.custody, "held");
  assert.equal(
    (JSON.parse(readDir(join(held, "sealed.zettel")).txns[0]!.json) as { tv: unknown }).tv, 2,
    "the receipt's word matches the bytes on disk",
  );

  const clear = JSON.parse(await toolNamed(tools, "zettel_create_record").call(
    { name: "readable", seat: "julian", clear: true }, ctx)) as { regime: string };
  assert.equal(clear.regime, "clear");
  assert.equal((JSON.parse(readDir(join(held, "readable.zettel")).txns[0]!.json) as { tv: unknown }).tv, 1);

  // A host with no keystore births unsigned, and says so rather than claiming a regime it has no
  // key to produce.
  const plainHeld = tmp("tools-regime-plain-");
  const plain = JSON.parse(await toolNamed(zettelTools(custodyHandlers(plainHeld)), "zettel_create_record").call(
    { name: "plain", seat: "cc/mcp" }, ctxOver(plainHeld))) as { regime: string };
  assert.equal(plain.regime, "unsigned");

  // A regime is forever, so the flag is never guessed at: a non-boolean refuses by name.
  await assert.rejects(
    toolNamed(tools, "zettel_create_record").call({ name: "guessed", seat: "julian", clear: "yes" }, ctx),
    /clear must be a boolean/,
  );
  assert.ok(!existsSync(join(held, "guessed.zettel")), "the refused flag birthed nothing");
});

test("zettel_export_record: `clear: true` writes the reading and says so; the default writes the record", async () => {
  const held = tmp("tools-export-clear-");
  const keysRoot = tmp("tools-export-clear-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  const tools = zettelTools(custody, { keysRoot });
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "thesis", seat: "julian" }, ctx);

  const plainDest = join(tmp("tools-export-clear-dest-"), "thesis.zettel");
  const reading = JSON.parse(await toolNamed(tools, "zettel_export_record").call(
    { record: "thesis", dest: plainDest, clear: true }, ctx)) as { plaintext?: true; note?: string };
  assert.equal(reading.plaintext, true);
  assert.equal(reading.note, PLAINTEXT_EXPORT_SENTENCE, "the sentence travels the wire, verbatim");
  const exported = readDir(plainDest);
  assert.equal((JSON.parse(exported.txns[0]!.json) as { tv: unknown }).tv, 1);
  assert.notEqual(classifyRecord(exported.txns).kind, "signed", "a reading is not a chain");

  // A regime is never guessed at on the way OUT either: a non-boolean refuses by name, and the
  // destination stays untouched, so a caller who typed `"yes"` does not find a half-artifact whose
  // regime nobody can name.
  const guessedDest = join(tmp("tools-export-guessed-dest-"), "thesis.zettel");
  await assert.rejects(
    toolNamed(tools, "zettel_export_record").call({ record: "thesis", dest: guessedDest, clear: "yes" }, ctx),
    /clear must be a boolean/,
  );
  assert.ok(!existsSync(guessedDest), "the refused flag wrote nothing");

  const sealedDest = join(tmp("tools-export-sealed-dest-"), "thesis.zettel");
  const snapshot = JSON.parse(await toolNamed(tools, "zettel_export_record").call(
    { record: "thesis", dest: sealedDest }, ctx)) as { plaintext?: true; note?: string };
  assert.equal(snapshot.plaintext, undefined);
  assert.equal(snapshot.note, undefined);
  assert.deepEqual(readDir(sealedDest).txns, readDir(join(held, "thesis.zettel")).txns, "sealed bytes, verbatim");
});

test("zettel_suggest → zettel_accept: the agent proposes, julian lands it, authorship is the agent's (spec §6)", async () => {
  const held = tmp("tools-suggest-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "draft", seat: "cc/fixture" }, ctx);
  const dir = join(held, "draft.zettel");
  const handle = growParagraph(dir, "julian", "the quick brown fox");

  const s = JSON.parse(await toolNamed(tools, "zettel_suggest").call(
    { record: "draft", handle, text: "the slow brown pug", note: "tighter", seat: "cc/bot" }, ctx)) as { suggested: string; thread: string; hunks: unknown[] };
  assert.equal(s.suggested, handle);
  assert.deepEqual(s.hunks, [{ deleted: "quick", inserted: "slow" }, { deleted: "fox", inserted: "pug" }]);

  // The plain reading shows the proposal in place (Task 6's string, asserted here end to end).
  const read = await toolNamed(tools, "zettel_read").call({ record: "draft" }, ctx);
  assert.match(read, /the \{--quick--\}\{\+\+slow\+\+\} brown \{--fox--\}\{\+\+pug\+\+\}/);
  assert.match(read, /proposes: .* · open/);

  const a = JSON.parse(await toolNamed(tools, "zettel_accept").call({ record: "draft", handle: s.thread, seat: "julian" }, ctx)) as { accepted: string; text: string };
  assert.equal(a.accepted, s.thread);
  assert.equal(a.text, "the slow brown pug");
  const after = loadDoc(readDir(dir).baseJson, readDir(dir).txns);
  const row = bodyReadings(after).find((r) => r.handle === handle)!;
  assert.equal(row.text, "the slow brown pug");
  const t = readThreads(after).find((x) => x.handle === s.thread)!;
  assert.equal(t.proposal!.status, "accepted");
  assert.equal(t.proposal!.decidedBy, "julian");
  // A second accept refuses by name.
  await assert.rejects(toolNamed(tools, "zettel_accept").call({ record: "draft", handle: s.thread, seat: "julian" }, ctx), /already accepted by julian/);
});

test("zettel_suggest → zettel_reject restores the text; suggest refuses an unchanged text and a non-block handle", async () => {
  const held = tmp("tools-reject-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "draft", seat: "cc/fixture" }, ctx);
  const dir = join(held, "draft.zettel");
  const handle = growParagraph(dir, "julian", "the quick brown fox");
  await assert.rejects(toolNamed(tools, "zettel_suggest").call({ record: "draft", handle, text: "the quick brown fox", seat: "cc/bot" }, ctx), /nothing to propose/);
  await assert.rejects(toolNamed(tools, "zettel_suggest").call({ record: "draft", handle: "advisor/claude.999", text: "x", seat: "cc/bot" }, ctx), /no BLOCK/);
  const s = JSON.parse(await toolNamed(tools, "zettel_suggest").call({ record: "draft", handle, text: "the slow brown pug", seat: "cc/bot" }, ctx)) as { thread: string };
  const r = JSON.parse(await toolNamed(tools, "zettel_reject").call({ record: "draft", handle: s.thread, seat: "julian" }, ctx)) as { rejected: string; text: string };
  assert.equal(r.text, "the quick brown fox");
  const read = await toolNamed(tools, "zettel_read").call({ record: "draft", view: "comments" }, ctx);
  assert.match(read, /proposes: rejected by julian/);
});

test("zettel_accept from a lower seat against STAMPED text is refused whole-write, naming the holder (spec §3.4)", async () => {
  const held = tmp("tools-accept-guard-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "guarded", seat: "cc/fixture" }, ctx);
  const { dir, handle } = watermarkedRecord(held, "guarded");
  const s = JSON.parse(await toolNamed(tools, "zettel_suggest").call({ record: "guarded", handle, text: "entirely new words", seat: "cc/bot" }, ctx)) as { thread: string };
  const before = readDir(dir).txns.length;
  await assert.rejects(
    toolNamed(tools, "zettel_accept").call({ record: "guarded", handle: s.thread, seat: "advisor/claude" }, ctx),
    // A validator function against `err.message` directly, not a bare regex handed to
    // assert.rejects — assert.rejects tests a bare RegExp against `String(error)`, which prepends
    // "Error: " and would defeat the `^` anchor (same gotcha as the zettel_remove guard test above).
    (err: Error) => {
      assert.match(err.message, /^zettel accept: \d+ positions? in this write carry a liveness stamp held by julian, which outranks this seat/);
      return true;
    },
  );
  assert.equal(readDir(dir).txns.length, before, "nothing was written");
});

test("zettel_revise's liveness refusal now names zettel_suggest as the way through", async () => {
  const held = tmp("tools-revise-pointer-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "guarded", seat: "cc/fixture" }, ctx);
  const { handle } = watermarkedRecord(held, "guarded");
  await assert.rejects(
    toolNamed(tools, "zettel_revise").call({ record: "guarded", handle, markdown: "the replacement text", seat: "advisor/claude" }, ctx),
    /Or propose it: zettel_suggest files the change for a human to accept\./,
  );
});

// Finding B (whole-branch review, spec §8): zettel_suggest / zettel_accept / zettel_reject are
// three of the SEAT_BEARING_TOOLS and, per § 6, write through writeAtDoor "so grants and the
// signed-record frontier check apply as to any write" -- but nothing exercised that sentence for
// these three specifically. Mirrors the signed-record + grant pattern the Task 6 section above
// uses (`signedRecord`, `zettel_grant`, `classifyRecord`), with the fixture paragraph grown
// through the door (`zettel_append` as the founder) rather than `growParagraph`, exactly as
// "zettel_comment on a signed record" does above -- growParagraph writes an unsigned tv:0 txn
// directly to disk, which would corrupt a signed record's chain.
test("zettel_suggest / zettel_accept / zettel_reject on a SIGNED record: a granted seat proposes, the founder decides, every txn is tv:1 and chain-valid (spec §6, §8)", async () => {
  const held = tmp("tools-suggest-signed-");
  const keysRoot = tmp("tools-suggest-signed-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust-suggest", "julian");

  await toolNamed(tools, "zettel_grant").call({ record: "trust-suggest", seat: "julian", grantee: "cc/bot" }, ctx);
  await toolNamed(tools, "zettel_append").call(
    { record: "trust-suggest", markdown: "the quick brown fox", seat: "julian" }, ctx);
  const grown = readDir(dir);
  const handle = bodyReadings(loadDoc(grown.baseJson, grown.txns)).find((r) => r.text === "the quick brown fox")!.handle;

  const conversation = JSON.parse(await toolNamed(tools, "zettel_comment").call(
    { record: "trust-suggest", handle, text: "Please propose an edit here.", seat: "julian" }, ctx)) as { thread: string };
  const parentSnapshot = readDir(dir);
  const parent = readThreads(loadDoc(parentSnapshot.baseJson, parentSnapshot.txns)).find((t) => t.handle === conversation.thread)!;
  const replyTo = parent.replies[0]!.handle;
  const countBeforeBadLink = readDir(dir).txns.length;
  await assert.rejects(toolNamed(tools, "zettel_suggest").call(
    { record: "trust-suggest", handle, text: "the slow brown pug", replyTo, seat: "cc/bot" }, ctx), /replyTo requires thread/);
  assert.equal(readDir(dir).txns.length, countBeforeBadLink);

  // Accept half: the signed suggestion and note share the existing conversation.
  const s = JSON.parse(await toolNamed(tools, "zettel_suggest").call(
    { record: "trust-suggest", handle, text: "the slow brown pug", note: "More precise.", thread: `thread=${conversation.thread}`, replyTo: `reply=${replyTo}`, seat: "cc/bot" }, ctx)) as { thread: string; conversation: string; reply: string };
  assert.equal(s.conversation, conversation.thread);
  const linkedSnapshot = readDir(dir);
  const linkedRows = readThreads(loadDoc(linkedSnapshot.baseJson, linkedSnapshot.txns));
  assert.deepEqual(linkedRows.find((t) => t.handle === s.thread)!.proposal!.conversation, { thread: conversation.thread, reply: s.reply });
  assert.equal(linkedRows.find((t) => t.handle === conversation.thread)!.replies.at(-1)!.inReplyTo?.value, replyTo);
  const a = JSON.parse((await toolNamed(tools, "zettel_accept").call(
    { record: "trust-suggest", handle: s.thread, seat: "julian" }, ctx)).split("\n")[0]!) as { accepted: string; text: string };
  assert.equal(a.text, "the slow brown pug");

  const afterAccept = readDir(dir);
  const clsAccept = classifyRecord(afterAccept.txns);
  assert.equal(clsAccept.kind, "signed");
  if (clsAccept.kind !== "signed") throw new Error("unreachable");
  assert.equal(clsAccept.quarantined.length, 0, `nothing should quarantine: ${JSON.stringify(clsAccept.quarantined)}`);
  for (const t of afterAccept.txns) assert.match(t.json, /"tv":1/, `${t.name} must be tv:1 in a signed record`);
  const rowAfterAccept = bodyReadings(loadDoc(afterAccept.baseJson, afterAccept.txns)).find((r) => r.handle === handle)!;
  assert.equal(rowAfterAccept.text, "the slow brown pug");

  // Reject half, on a fresh suggestion against the same (now-decided) block.
  const s2 = JSON.parse(await toolNamed(tools, "zettel_suggest").call(
    { record: "trust-suggest", handle, text: "the slow purple pug", seat: "cc/bot" }, ctx)) as { thread: string };
  const r = JSON.parse((await toolNamed(tools, "zettel_reject").call(
    { record: "trust-suggest", handle: s2.thread, seat: "julian" }, ctx)).split("\n")[0]!) as { rejected: string; text: string };
  assert.equal(r.text, "the slow brown pug");

  const afterReject = readDir(dir);
  const clsReject = classifyRecord(afterReject.txns);
  assert.equal(clsReject.kind, "signed");
  if (clsReject.kind !== "signed") throw new Error("unreachable");
  assert.equal(clsReject.quarantined.length, 0, `nothing should quarantine: ${JSON.stringify(clsReject.quarantined)}`);
  for (const t of afterReject.txns) assert.match(t.json, /"tv":1/, `${t.name} must be tv:1 in a signed record`);
  const rowAfterReject = bodyReadings(loadDoc(afterReject.baseJson, afterReject.txns)).find((r) => r.handle === handle)!;
  assert.equal(rowAfterReject.text, "the slow brown pug");
});

// ── Task 7: zettel_post -- a record-scoped thread over MCP (spec §5.2, §8, G14) ────────────────

test("zettel_post: files a record thread with its first turn; every thread tool reaches it; handle is refused", async () => {
  const held = tmp("tools-post-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "nb", seat: "julian" }, ctx);
  const dir = join(held, "nb.zettel");

  const posted = JSON.parse(await toolNamed(tools, "zettel_post").call(
    { record: "nb", text: "to the record: @cc/x please read", seat: "julian" }, ctx)) as { thread: string };
  const rows = readThreads(loadDoc(readDir(dir).baseJson, readDir(dir).txns));
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.scope, "record");
  assert.equal(rows[0]!.anchor, null);
  assert.equal(rows[0]!.handle, posted.thread);
  assert.match(await toolNamed(tools, "zettel_read").call({ record: "nb", view: "comments" }, ctx), /● \(this record\)  thread=/);

  await toolNamed(tools, "zettel_reply").call({ record: "nb", handle: posted.thread, markdown: "read it", seat: "cc/x" }, ctx);
  await toolNamed(tools, "zettel_resolve").call({ record: "nb", handle: posted.thread, seat: "julian" }, ctx);
  await toolNamed(tools, "zettel_reopen").call({ record: "nb", handle: posted.thread, seat: "julian" }, ctx);
  await toolNamed(tools, "zettel_retract").call({ record: "nb", handle: posted.thread, seat: "julian" }, ctx);
  assert.equal(readThreads(loadDoc(readDir(dir).baseJson, readDir(dir).txns)).length, 0);

  await assert.rejects(
    toolNamed(tools, "zettel_post").call({ record: "nb", handle: "anything", text: "x", seat: "julian" }, ctx),
    /^Error: zettel_post: takes no handle — it posts to the record itself\. To comment on a block, use zettel_comment\.$/,
  );
  const before = readDir(dir).txns.length;
  await assert.rejects(
    toolNamed(tools, "zettel_post").call({ record: "nb", text: "  ", seat: "julian" }, ctx),
    /zettel post: empty markdown/,
  );
  assert.equal(readDir(dir).txns.length, before, "nothing written on the empty refusal");
});

test("zettel_post on a SIGNED record: a granted seat lands tv:1, an ungranted seat is refused by name", async () => {
  const held = tmp("tools-post-signed-");
  const keysRoot = tmp("tools-post-signed-keys-");
  const { tools, ctx, dir } = signedRecord(held, keysRoot, "trust", "julian");
  await toolNamed(tools, "zettel_grant").call({ record: "trust", seat: "julian", grantee: "cc/x" }, ctx);
  await toolNamed(tools, "zettel_post").call({ record: "trust", text: "hello @julian", seat: "cc/x" }, ctx);
  const after = readDir(dir);
  for (const t of after.txns) assert.match(t.json, /"tv":1/);
  const cls = classifyRecord(after.txns);
  assert.equal(cls.kind, "signed");
  if (cls.kind !== "signed") throw new Error("unreachable");
  assert.equal(cls.quarantined.length, 0);
  await assert.rejects(
    toolNamed(tools, "zettel_post").call({ record: "trust", text: "hello", seat: "cc/stranger" }, ctx),
    /zettel_grant/,
  );
});

test("suggest refuses Markdown throughout the proposal instead of filing literal syntax", async () => {
  const held = tmp("tools-suggest-markdown-");
  const custody = custodyHandlers(held);
  custody.birth("board", "julian");
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);
  const dir = join(held, "board.zettel");
  await toolNamed(tools, "zettel_append").call({ record: "board", seat: "julian", markdown: "# Title\n\nSome text." }, ctx);
  const { baseJson, txns } = readDir(dir);
  const title = bodyReadings(loadDoc(baseJson, txns)).find((row) => row.text === "Title")!.handle;
  const thread = JSON.parse(await toolNamed(tools, "zettel_comment").call({
    record: "board", handle: title, seat: "julian", text: "Discuss the opening",
  }, ctx)).thread;
  const before = readDir(dir).txns.length;
  for (const text of ["Title\n\n## Update\n\nNew text.", "Title\n\n- Item", "Title with **bold**", "Title with [link](https://example.com)"]) {
    await assert.rejects(toolNamed(tools, "zettel_suggest").call({
      record: "board", handle: title, text, seat: "julian", thread, note: "An update",
    }, ctx), /plain text.*zettel_append/s);
    assert.equal(readDir(dir).txns.length, before);
  }
  await toolNamed(tools, "zettel_suggest").call({
    record: "board", handle: title, text: "Title: 2 * 3 = 6.\n\nPlain paragraph.",
    seat: "julian", thread, note: "Plain prose is still supported",
  }, ctx);
  await toolNamed(tools, "zettel_append").call({ record: "board", seat: "julian", markdown: "```md\n# Old\n```" }, ctx);
  const stored = readDir(dir);
  const code = bodyReadings(loadDoc(stored.baseJson, stored.txns)).find((row) => row.blockType === "code")!;
  await toolNamed(tools, "zettel_suggest").call({
    record: "board", handle: code.handle, text: "# New", seat: "julian", thread, note: "Code keeps literal syntax",
  }, ctx);
});

for (const [markdown, pasted, kind] of [
  ["- It rises after meals.", "  - Insulin release increases after meals.", "list-item"],
  ["1. It rises after meals.", "  1. Insulin release increases after meals.", "list-item"],
  ["- [ ] It rises after meals.", "  - [ ] Insulin release increases after meals.", "list-item"],
  ["- [x] It rises after meals.", "  - [x] Insulin release increases after meals.", "list-item"],
  ["# It rises after meals.", "  # Insulin release increases after meals.", "heading"],
  ["## It rises after meals.", "  ## Insulin release increases after meals.", "heading-2"],
  ["### It rises after meals.", "  ### Insulin release increases after meals.", "heading-3"],
  ["> It rises after meals.", "  > Insulin release increases after meals.", "blockquote"],
]) {
  test(`suggest refuses a pasted marker on ${markdown} before writing`, async () => {
    const held = tmp("tools-suggest-marker-");
    const tools = zettelTools(custodyHandlers(held));
    const ctx = ctxOver(held);
    await toolNamed(tools, "zettel_create_record").call({ name: "Insulin", seat: "julian" }, ctx);
    const dir = join(held, "Insulin.zettel");
    await toolNamed(tools, "zettel_append").call({ record: "Insulin", markdown, seat: "julian" }, ctx);
    const stored = readDir(dir);
    const row = bodyReadings(loadDoc(stored.baseJson, stored.txns)).find((r) => r.blockType === kind)!;
    assert.ok(row);
    const files = readdirSync(dir, { recursive: true });
    try {
      await assert.rejects(toolNamed(tools, "zettel_suggest").call(
        { record: "Insulin", handle: row.handle, text: pasted, seat: "cc/bot" }, ctx),
        new RegExp(`${kind}.*[Pp]ass.*text only`));
    } finally {
      assert.deepEqual(readdirSync(dir, { recursive: true }), files, "refusal writes no files");
      assert.equal(readDir(dir).txns.length, stored.txns.length, "refusal writes no transactions");
    }
  });
}

test("zettel_revise refuses a pasted list marker as incompatible structure, without writing", async () => {
  const held = tmp("tools-revise-marker-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_create_record").call({ name: "draft", seat: "julian" }, ctx);
  const dir = join(held, "draft.zettel");
  await toolNamed(tools, "zettel_append").call({ record: "draft", markdown: "- It rises after meals.", seat: "julian" }, ctx);
  const stored = readDir(dir);
  const row = bodyReadings(loadDoc(stored.baseJson, stored.txns)).find((r) => r.blockType === "list-item")!;
  await assert.rejects(toolNamed(tools, "zettel_revise").call(
    { record: "draft", handle: row.handle, markdown: "  - Insulin release increases after meals.", seat: "julian" }, ctx),
    /list cannot contain list/);
  assert.equal(readDir(dir).txns.length, stored.txns.length);
});

for (const signed of [false, true]) {
  test(`staff answer and attach contract through MCP (${signed ? "signed" : "unsigned"})`, async () => {
    const held = tmp("staff-attach-");
    const record = "staff";
    const setup = signed ? signedRecord(held, tmp("staff-attach-keys-"), record, "julian") : null;
    const tools = setup?.tools ?? zettelTools(custodyHandlers(held));
    const ctx = setup?.ctx ?? ctxOver(held);
    if (!signed) await toolNamed(tools, "zettel_create_record").call({ name: record, seat: "julian" }, ctx);
    else await toolNamed(tools, "zettel_grant").call({ record, seat: "julian", grantee: "cc/bot" }, ctx);
    const dir = join(held, `${record}.zettel`);
    await toolNamed(tools, "zettel_append").call({ record, seat: "julian", markdown: "the quick brown fox" }, ctx);
    const snapshot = () => readDir(dir);
    const rows = () => { const s = snapshot(); return readThreads(loadDoc(s.baseJson, s.txns), { showDeleted: true }); };
    const before = snapshot();
    const block = bodyReadings(loadDoc(before.baseJson, before.txns)).find((row) => row.text === "the quick brown fox")!.handle;
    const { thread } = JSON.parse(await toolNamed(tools, "zettel_comment").call({ record, seat: "julian", handle: block, text: "Please review" }, ctx)) as { thread: string };
    const root = rows().find((row) => row.handle === thread)!.replies[0]!.handle;
    const answer = JSON.parse(await toolNamed(tools, "zettel_reply").call({ record, seat: "cc/bot", handle: thread, markdown: "One answer" }, ctx)) as { reply: string };
    assert.ok(answer.reply, "reply receipt names the answer for attach");
    assert.equal(rows().find((row) => row.handle === thread)!.replies.at(-1)!.inReplyTo, undefined);
    const args = { record, seat: "cc/bot", handle: block, text: "the slow brown fox", thread: `thread=${thread}`, attach: `reply=${answer.reply}` };
    const first = JSON.parse(await toolNamed(tools, "zettel_suggest").call(args, ctx)) as { thread: string; reply: string };
    const second = JSON.parse(await toolNamed(tools, "zettel_suggest").call({ ...args, text: "the quick brown pug" }, ctx)) as { thread: string; reply: string };
    for (const suggestion of [first, second]) {
      assert.equal(suggestion.reply, answer.reply);
      assert.deepEqual(rows().find((row) => row.handle === suggestion.thread)!.proposal!.conversation, { thread, reply: answer.reply });
    }
    assert.deepEqual(rows().find((row) => row.handle === thread)!.replies.map((r) => r.text), ["Please review", "One answer"]);
    const branch = JSON.parse(await toolNamed(tools, "zettel_reply").call({ record, seat: "cc/bot", handle: thread, replyTo: `reply=${root}`, markdown: "Later **marked** reply" }, ctx)) as { reply: string };
    const later = rows().find((row) => row.handle === thread)!.replies.at(-1)!;
    assert.equal(later.handle, branch.reply);
    assert.equal(later.inReplyTo?.value, root);
    assert.deepEqual(later.blocks[0]!.marks, [{ type: "bold", from: 6, to: 12, value: undefined }]);
    const other = JSON.parse((await toolNamed(tools, "zettel_comment").call({ record, seat: "julian", handle: block, text: "Other thread" }, ctx)).split("\n")[0]!) as { thread: string };
    for (const [extra, error] of [
      [{ attach: "reply=99999.Y2MvYm90" }, /not found|no reply|live reply/i],
      [{ thread: other.thread }, /live reply/],
      [{ seat: "julian" }, /only the reply's author/],
      [{ note: "" }, /cannot be combined/],
      [{ note: "reason" }, /cannot be combined/],
      [{ replyTo: root }, /cannot be combined/],
      [{ thread: undefined }, /attach requires thread/],
    ] as const) {
      const unchanged = snapshot().txns;
      await assert.rejects(toolNamed(tools, "zettel_suggest").call({ ...args, ...extra, text: "different words" }, ctx), error);
      assert.deepEqual(snapshot().txns, unchanged);
    }
    const foreignReply = rows().find((row) => row.handle === other.thread)!.replies[0]!.handle;
    for (const target of [{ handle: thread, replyTo: foreignReply }, { handle: `reply=${root}`, replyTo: answer.reply }]) {
      const unchanged = snapshot().txns;
      await assert.rejects(toolNamed(tools, "zettel_reply").call({ record, seat: "cc/bot", markdown: "Wrong place", ...target }, ctx), /names no reply|different replies/);
      assert.deepEqual(snapshot().txns, unchanged);
    }
    await toolNamed(tools, "zettel_retract").call({ record, seat: "cc/bot", handle: thread, reply: answer.reply }, ctx);
    const unchanged = snapshot().txns;
    await assert.rejects(toolNamed(tools, "zettel_suggest").call({ ...args, text: "different words" }, ctx), /live reply|retracted|not found|no reply/i);
    assert.deepEqual(snapshot().txns, unchanged);
    if (!signed) {
      const { execFileSync } = await import("node:child_process");
      const output = execFileSync(process.execPath, ["--import", import.meta.resolve("tsx"), new URL("../src/index.ts", import.meta.url).pathname,
        "read", dir, "--comments", "--show-deleted", "--json"], { encoding: "utf8", env: { ...process.env, ZETTEL_AGENT: "", XDG_CONFIG_HOME: held, XDG_STATE_HOME: held, XDG_DATA_HOME: held } });
      const jsonRows = output.trim().split("\n").map((line) => JSON.parse(line));
      assert.deepEqual(jsonRows.filter((row) => [first.thread, second.thread].includes(row.handle)).map((row) => row.proposal.conversation),
        [{ thread, reply: answer.reply }, { thread, reply: answer.reply }]);
      assert.deepEqual(jsonRows.find((row) => row.handle === thread).replies.map((r: { handle: string }) => r.handle), [root, answer.reply, branch.reply]);
    }
    await toolNamed(tools, "zettel_reply").call({ record, seat: "cc/bot", handle: `reply=${root}`, markdown: "Addressed by reply handle" }, ctx);
    assert.equal(rows().find((row) => row.handle === thread)!.replies.at(-1)!.inReplyTo?.value, root);
  });
}

// Row 121: the rewrite's reason is a conversation answer, never invented prose.
for (const signed of [false, true]) for (const mode of ["no thread", "no answer", "blank note", "attach", "note", "word fix"] as const) {
  test(`row 121: ${mode} (${signed ? "signed" : "unsigned"})`, async () => {
    const held = tmp("suggest-answer-");
    const record = "draft";
    const setup = signed ? signedRecord(held, tmp("suggest-answer-keys-"), record, "julian") : null;
    const tools = setup?.tools ?? zettelTools(custodyHandlers(held));
    const ctx = setup?.ctx ?? ctxOver(held);
    const call = (name: string, args: Record<string, unknown>) => toolNamed(tools, name).call({ record, seat: "cc/bot", ...args }, ctx);
    if (!signed) await call("zettel_create_record", { name: record, seat: "julian" });
    else await call("zettel_grant", { grantee: "cc/bot", seat: "julian" });
    const original = "one two three four five six seven eight nine ten eleven twelve";
    await call("zettel_append", { markdown: original, seat: "julian" });
    const dir = join(held, `${record}.zettel`);
    const current = () => { const s = readDir(dir); return loadDoc(s.baseJson, s.txns); };
    const handle = bodyReadings(current()).find(r => r.text === original)!.handle;
    const { thread } = JSON.parse(await call("zettel_comment", { handle, text: "Please review", seat: "julian" }));
    const { reply } = JSON.parse(await call("zettel_reply", { handle: thread, markdown: "@julian This puts the important point first." }));
    const text = mode === "word fix" ? original.replace("one", "ONE") : "An entirely different account explains the process clearly for the reader today.";
    const args = { handle, text, ...(mode === "no thread" || mode === "word fix" ? {} : { thread }),
      ...(mode === "attach" ? { attach: reply } : mode === "note" ? { note: "Explain the process directly." } : mode === "blank note" ? { note: "  \n " } : {}) };
    const count = readDir(dir).txns.length;
    if (["no thread", "no answer", "blank note"].includes(mode)) {
      try {
        await assert.rejects(call("zettel_suggest", args), /suggest:.*rewrite.*thread.*attach.*note.*Nothing was written\./i);
      } finally {
        assert.equal(readDir(dir).txns.length, count, "refusal writes no transactions");
      }
      return;
    }
    const result = JSON.parse(await call("zettel_suggest", args));
    assert.equal(readDir(dir).txns.length, count + 1, "suggestion lands as one transaction");
    const proposal = readThreads(current()).find(t => t.handle === result.thread)!.proposal!;
    assert.equal(proposal.status, "open");
    if (mode === "attach") {
      assert.deepEqual(proposal.conversation, { thread, reply });
      assert.equal(unansweredFor(current(), "julian").some(t => t.thread === thread), true);
      await call("zettel_accept", { handle: result.thread, seat: "julian" });
      assert.equal(unansweredFor(current(), "julian").some(t => t.thread === thread), false);
      await call("zettel_reply", { handle: thread, markdown: "@julian Please check again." });
      assert.equal(unansweredFor(current(), "julian").some(t => t.thread === thread), true);
    } else if (mode === "word fix") assert.equal(proposal.conversation, undefined);
    else assert.equal(readThreads(current()).find(t => t.handle === thread)!.replies.at(-1)!.text, "Explain the process directly.");
  });
}

// ---- zettel_create_record admits the host's human seat unless `solo` (2026-09-14) --------------

test("zettel_create_record admits the host's human seat by default and names the members; `solo: true` opts out", async () => {
  const held = tmp("tools-admit-held-");
  const keysRoot = tmp("tools-admit-keys-");
  const custody = custodyHandlers(held, { keysRoot, humanSeat: () => "julian" });
  const tools = zettelTools(custody, { keysRoot });
  const ctx = ctxOver(held);
  const create = toolNamed(tools, "zettel_create_record");
  const props = (create.inputSchema as { properties: Record<string, unknown> }).properties;
  assert.ok("solo" in props, "the schema offers `solo`");

  const shared = JSON.parse(await create.call({ name: "shared", seat: "cc/mcp", clear: true }, ctx)) as { members?: string[] };
  assert.deepEqual(shared.members, ["cc/mcp", "julian"]);
  const sharedCls = classifyRecord(readDir(join(held, "shared.zettel")).txns);
  assert.ok(sharedCls.kind === "signed" && sharedCls.authorized.has("julian"), "julian may write in a record cc/mcp opened");

  const solo = JSON.parse(await create.call({ name: "solo", seat: "cc/mcp", clear: true, solo: true }, ctx)) as { members?: string[] };
  assert.deepEqual(solo.members, ["cc/mcp"]);
  const soloCls = classifyRecord(readDir(join(held, "solo.zettel")).txns);
  assert.ok(soloCls.kind === "signed" && !soloCls.authorized.has("julian"), "solo keeps the creator alone");
});


test("record ID collision: share, invite, join and binding lookup refuse without changing either record", async () => {
  const held = tmp("tools-id-collision-");
  const keysRoot = tmp("tools-id-collision-keys-");
  const syncRoot = tmp("tools-id-collision-sync-");
  const custody = custodyHandlers(held, { keysRoot });
  const tools = zettelTools(custody, { keysRoot }, { syncRoot });
  const ctx = ctxOver(held);
  custody.birth("first", "julian", { clear: true });
  const first = join(held, "first.zettel");
  const second = join(held, "second.zettel");
  const relay = await startRelay("tools-id-collision-relay-");
  try {
    const { recordId } = JSON.parse(await toolNamed(tools, "zettel_share").call(
      { record: "first", relay: relay.origin }, ctx));
    const { blob } = JSON.parse(await toolNamed(tools, "zettel_invite").call(
      { record: "first", seat: "nik" }, ctx));
    const standing = listBindings(syncRoot)[0]!;
    const alias = join(tmp("tools-id-alias-"), "first.zettel");
    symlinkSync(first, alias);
    assert.deepEqual(loadBinding(syncRoot, recordId, [first, alias], alias), standing, "a symlink is one directory");
    // Joining on a host that already holds one copy must not create a second copy or steal its binding.
    await assert.rejects(toolNamed(tools, "zettel_join").call({ blob, name: "third" }, ctx), /refused.*record ID/);
    assert.equal(existsSync(join(held, "third.zettel")), false);
    cpSync(first, second, { recursive: true });
    assert.equal(recordIdOf(readDir(second).txns), recordId, "a copied record still has the same identity");
    const before = { first: readDir(first), second: readDir(second), bindings: listBindings(syncRoot),
      manifest: await relayClient(relay.origin).manifest(recordId) };
    const refusesBoth = (err: unknown): boolean => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes(recordId), err.message);
      assert.ok(err.message.includes(first), err.message);
      assert.ok(err.message.includes(second), err.message);
      assert.match(err.message, /refused.*record ID/);
      return true;
    };
    for (const record of ["first", "second"]) {
      await assert.rejects(toolNamed(tools, "zettel_share").call({ record, relay: relay.origin }, ctx), refusesBoth);
      await assert.rejects(toolNamed(tools, "zettel_invite").call({ record, seat: "alex" }, ctx), refusesBoth);
    }
    await assert.rejects(toolNamed(tools, "zettel_join").call({ blob, name: "third" }, ctx), refusesBoth);
    assert.throws(() => loadBinding(syncRoot, recordId, [first, second]), refusesBoth);
    assert.throws(() => loadBinding(syncRoot, recordId, [second], second), refusesBoth, "standing bindings count even off shelf");
    assert.throws(() => saveBinding(syncRoot, { ...standing, dir: second }), refusesBoth);
    await assert.rejects(syncOnce({ binding: standing, client: relayClient(relay.origin), keysRoot, syncRoot,
      recordDirs: () => ctx.list().map((e) => e.dir) }), refusesBoth);
    const listed = JSON.parse(await toolNamed(tools, "zettel_list_records").call({}, ctx));
    assert.equal(listed.length, 2, "colliding records remain readable on the shelf");
    for (const row of listed) assert.match(row.sync.collisions[0], /refused.*record ID/);
    assert.equal(existsSync(join(held, "third.zettel")), false);
    assert.deepEqual({ first: readDir(first), second: readDir(second), bindings: listBindings(syncRoot),
      manifest: await relayClient(relay.origin).manifest(recordId) }, before);
  } finally { await relay.stop(); }
});

test("record ID collision: an unbound pair refuses before contacting the relay", async () => {
  const held = tmp("tools-id-unbound-");
  const keysRoot = tmp("tools-id-unbound-keys-");
  const syncRoot = tmp("tools-id-unbound-sync-");
  const custody = custodyHandlers(held, { keysRoot });
  const tools = zettelTools(custody, { keysRoot }, { syncRoot });
  const ctx = ctxOver(held);
  custody.birth("first", "julian", { clear: true });
  cpSync(join(held, "first.zettel"), join(held, "second.zettel"), { recursive: true });
  await assert.rejects(toolNamed(tools, "zettel_share").call(
    { record: "second", relay: "http://127.0.0.1:1" }, ctx), /refused.*record ID/);
  assert.deepEqual(listBindings(syncRoot), []);
});


test("record ID collision: concurrent joins land only one copy and preserve its binding", async () => {
  const held = tmp("tools-id-join-source-");
  const keysRoot = tmp("tools-id-join-source-keys-");
  const syncRoot = tmp("tools-id-join-source-sync-");
  const custody = custodyHandlers(held, { keysRoot });
  const tools = zettelTools(custody, { keysRoot }, { syncRoot });
  const ctx = ctxOver(held);
  custody.birth("first", "julian", { clear: true });
  const relay = await startRelay("tools-id-join-relay-");
  try {
    await toolNamed(tools, "zettel_share").call({ record: "first", relay: relay.origin }, ctx);
    const { blob } = JSON.parse(await toolNamed(tools, "zettel_invite").call({ record: "first", seat: "nik" }, ctx));
    for (const names of [["one", "two"], ["same", "same"]]) {
      const joined = tmp("tools-id-join-dest-");
      const joinedKeys = tmp("tools-id-join-keys-");
      const joinedSync = tmp("tools-id-join-sync-");
      const joinTools = zettelTools(custodyHandlers(joined, { keysRoot: joinedKeys }),
        { keysRoot: joinedKeys }, { syncRoot: joinedSync });
      const joinCtx = ctxOver(joined);
      const results = await Promise.allSettled(names.map((name) =>
        toolNamed(joinTools, "zettel_join").call({ blob, name }, joinCtx)));
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      const refused = results.find((r) => r.status === "rejected");
      assert.ok(refused && refused.status === "rejected");
      assert.match(refused.reason.message, /refused.*record ID|already lives at/);
      const records = joinCtx.list();
      assert.equal(records.length, 1);
      const bindings = listBindings(joinedSync);
      assert.equal(bindings.length, 1);
      assert.equal(bindings[0]!.dir, records[0]!.dir);
      assert.equal(recordIdOf(readDir(records[0]!.dir).txns), bindings[0]!.recordId);
    }
  } finally { await relay.stop(); }
});


test("two clear records born by one seat share to independent bindings and mailboxes", async () => {
  const held = tmp("tools-clear-unique-");
  const keysRoot = tmp("tools-clear-unique-keys-");
  const syncRoot = tmp("tools-clear-unique-sync-");
  const custody = custodyHandlers(held, { keysRoot });
  const tools = zettelTools(custody, { keysRoot }, { syncRoot });
  const ctx = ctxOver(held);
  custody.birth("first", "julian", { clear: true });
  custody.birth("second", "julian", { clear: true });
  const relay = await startRelay("tools-clear-unique-relay-");
  try {
    const ids: string[] = [];
    for (const record of ["first", "second"]) {
      const { recordId } = JSON.parse(await toolNamed(tools, "zettel_share").call({ record, relay: relay.origin }, ctx));
      ids.push(recordId);
      const dir = join(held, `${record}.zettel`);
      const expectedId = recordIdOf(readDir(dir).txns);
      assert.ok(expectedId);
      assert.equal(recordId, expectedId);
      assert.equal(loadBinding(syncRoot, recordId)?.dir, dir);
      const manifest = await relayClient(relay.origin).manifest(recordId);
      assert.equal(manifest.status, 200);
      assert.deepEqual((manifest.body as { manifest: unknown }).manifest, manifestOf(readDir(dir).txns));
    }
    assert.notEqual(ids[0], ids[1]);
    assert.equal(listBindings(syncRoot).length, 2);
  } finally { await relay.stop(); }
});

for (const signed of [false, true]) test(`MCP replies to members stay in one flat branch (${signed ? "signed" : "unsigned"})`, async () => {
  const held = tmp("flat-thread-");
  const record = "flat";
  const setup = signed ? signedRecord(held, tmp("flat-thread-keys-"), record, "julian") : null;
  const tools = setup?.tools ?? zettelTools(custodyHandlers(held));
  const ctx = setup?.ctx ?? ctxOver(held);
  if (!signed) await toolNamed(tools, "zettel_create_record").call({ name: record, seat: "julian" }, ctx);
  else await toolNamed(tools, "zettel_grant").call({ record, seat: "julian", grantee: "cc/bot" }, ctx);
  const dir = join(held, `${record}.zettel`);
  await toolNamed(tools, "zettel_append").call({ record, seat: "julian", markdown: "A passage" }, ctx);
  const stored = readDir(dir);
  const block = bodyReadings(loadDoc(stored.baseJson, stored.txns))[0]!.handle;
  const { thread } = JSON.parse(await toolNamed(tools, "zettel_comment").call({ record, seat: "julian", handle: block, text: "Opening question" }, ctx));
  const reading = () => { const s = readDir(dir); return readThreads(loadDoc(s.baseJson, s.txns)).find(t => t.handle === thread)!; };
  const root = reading().replies[0]!.handle;
  const { reply: middle } = JSON.parse(await toolNamed(tools, "zettel_reply").call({ record, seat: "cc/bot", handle: thread, replyTo: root, markdown: "First answer" }, ctx));
  const { reply: last } = JSON.parse(await toolNamed(tools, "zettel_reply").call({ record, seat: "cc/bot", handle: `reply=${middle}`, markdown: "Answer to that answer" }, ctx));
  const branches = foldBranches(reading());
  assert.equal(branches.length, 1);
  assert.equal(branches[0]!.rootHandle, root);
  assert.deepEqual(branches[0]!.turns.map(t => [t.reply.handle, t.pointsAt]), [[middle, null], [last, middle]]);
});

// THE THIRD DOOR (reviewer's pin, 2026-09-23): after row 162 agents act through MCP, and "what
// did nik change" is an agent's question as often as a person's. The door returns the same spans
// the CLI's --json prints, from the same reading -- not a second answer to the same question.
test("zettel_read names writes and returns what they did", async () => {
  const held = tmp("tools-changes-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);

  await toolNamed(tools, "zettel_create_record").call({ name: "diffdoc", seat: "cc/host-test" }, ctx);
  const dir = join(held, "diffdoc.zettel");
  await toolNamed(tools, "zettel_append").call(
    { record: "diffdoc", seat: "cc/host-test", blocks: [{ kind: "paragraph", text: "the quick brown fox" }] }, ctx);

  // A NAMESPACED SEAT writes into a subdirectory (txns/cc/host-test.N.json), so a write's name
  // carries its namespace -- which is exactly why the seat/range split is the LAST dot.
  const names = (): string[] => readdirSync(join(dir, "txns"), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".json"))
    .map((e) => join(e.parentPath, e.name).slice(join(dir, "txns").length + 1));
  const before = names();
  const reading = JSON.parse(await toolNamed(tools, "zettel_read").call({ record: "diffdoc", format: "json" }, ctx));
  const block = reading.blocks.find((b: { text: string }) => b.text.includes("quick"))!;
  await toolNamed(tools, "zettel_edit").call(
    { record: "diffdoc", seat: "cc/host-test", reading: reading.reading, edits: [{ block: block.handle, old: "quick brown fox", new: "slow grey badger" }] }, ctx);

  // The write that just landed, named the way the record names it.
  const written = names().find((n) => !before.includes(n));
  assert.ok(written, `no new txn file; before=${before.join(",")} after=${names().join(",")}`);
  const named = written.replace(/\.json$/, "");

  const diffed = JSON.parse(await toolNamed(tools, "zettel_read").call(
    { record: "diffdoc", format: "json", changes: [named] }, ctx));
  const changed = diffed.blocks.find((b: { text: string }) => b.text.includes("badger"))!;

  // WHOLE WORDS, NEVER THE LETTERS TWO VERSIONS SHARE. Most of this short sentence changed, so it
  // reads as its two versions rather than as word pairs -- past half a passage there is no
  // sentence left to anchor a comparison to. Either way the letters "b" and "r", which "brown" and
  // "badger" happen to have in common, are not a finding.
  assert.deepEqual(changed.changes.map((c: { old: string; now: string }) => [c.old, c.now]),
    [["the quick brown fox", "the slow grey badger"]],
    "shown whole, not shredded into the letters the two versions share");

  // A name the record does not carry REFUSES: in the output, a write that does not exist is
  // indistinguishable from one that changed nothing.
  await assert.rejects(
    () => toolNamed(tools, "zettel_read").call({ record: "diffdoc", format: "json", changes: ["nobody.9-9"] }, ctx),
    /nobody\.9-9/);
});
