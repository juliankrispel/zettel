import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, loadDoc } from "@zettel/collaboration";
import { readThreads } from "@zettel/marginalia";
import { custodyHandlers } from "../src/custody.ts";
import { zettelTools } from "../src/mcp-tools.ts";
import type { McpCtx, McpRecordEntry, McpTool } from "../src/mcp.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";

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
