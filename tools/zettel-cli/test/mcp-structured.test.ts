import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { custodyHandlers } from "../src/custody.ts";
import { zettelTools } from "../src/mcp-tools.ts";
import { handleMcp, type McpCtx } from "../src/mcp.ts";
import { readDir } from "../src/doc-io.ts";
import { grantAtDoor } from "../src/identity-door.ts";
import { introduceSeat } from "../src/keystore.ts";
import { registerCommentIsland } from "@zettel/island-comment";
registerCommentIsland();

const scene = (t: { after(fn: () => void): void }, clear = true) => {
  const home = mkdtempSync(join(tmpdir(), "structured-mcp-")); t.after(() => rmSync(home, { recursive: true, force: true }));
  const keysRoot = join(home, "keys"), held = join(home, "held"), dir = join(held, "record.zettel");
  const custody = custodyHandlers(held, { keysRoot }); custody.birth("record", "julian", { clear });
  const record = { name: "record", dir, custody: "held" as const };
  const ctx: McpCtx = { list: () => [record], resolveDir: name => name === "record" ? record : null };
  introduceSeat("cc/test", "Tests structured editing", keysRoot);
  assert.equal(grantAtDoor(ctx, keysRoot)({ record: "record", seat: "julian", grantee: "cc/test" }).ok, true);
  const tools = zettelTools(custody, { keysRoot, meet: {} });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await handleMcp(tools, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { record: "record", ...(name === "zettel_read" ? {} : { seat: "cc/test" }), ...args } } }), ctx);
    const envelope = JSON.parse(response.body!);
    const result = envelope.result;
    assert.ok(result, JSON.stringify(envelope));
    if (result.isError) throw new Error(result.content[0].text);
    return JSON.parse(result.content[0].text.split("\n")[0]);
  };
  const read = () => call("zettel_read", { format: "json" });
  const count = () => readDir(dir).txns.length;
  const grant = (seat: string) => {
    introduceSeat(seat, "Peer editing test", keysRoot);
    assert.equal(grantAtDoor(ctx, keysRoot)({ record: "record", seat: "julian", grantee: seat }).ok, true);
  };
  return { call, read, count, dir, grant };
};

for (const clear of [true, false]) test(`structured MCP writes, reads and edits ${clear ? "signed" : "sealed"} blocks without Markdown`, async t => {
  const { call, read, count } = scene(t, clear);
  await call("zettel_append", { blocks: [
    { kind: "heading", text: "Report" },
    { id: "fold", kind: "details", text: "At a glance" },
    { parent: "fold", kind: "paragraph", text: "First review, then ship.", spans: [{ type: "bold", from: 0, to: 5 }] },
    { kind: "paragraph", text: "Literal **characters**, [not](markdown)." },
  ] });
  const before = await read();
  assert.deepEqual(before.blocks.map((b: any) => b.kind), ["heading", "details", "paragraph", "paragraph"]);
  const para = before.blocks[2]; assert.equal(para.parent, before.blocks[1].handle);
  assert.deepEqual(para.spans, [{ type: "bold", from: 0, to: 5 }]);
  assert.equal(before.blocks[3].text, "Literal **characters**, [not](markdown).");
  const edits = [{ block: para.handle, old: "review", new: "check" }];
  await call("zettel_edit", { reading: before.reading, edits });
  let after = await read();
  assert.equal(after.blocks[2].handle, para.handle); assert.equal(after.blocks[2].text, "First check, then ship.");
  assert.deepEqual(after.blocks[2].spans, para.spans);
  const written = count(); await call("zettel_edit", { reading: before.reading, edits }); assert.equal(count(), written, "retry writes nothing");
  await call("zettel_edit", { reading: after.reading, edits: [{ block: para.handle, old: "check", mark: { type: "link", value: "https://example.com" } }] });
  after = await read(); assert.ok(after.blocks[2].spans.some((s: any) => s.type === "link" && s.from === 6 && s.to === 11));
  await call("zettel_edit", { reading: after.reading, edits: [{ block: para.handle, old: "First", mark: { type: "bold", remove: true } }] });
  after = await read(); assert.ok(!after.blocks[2].spans.some((s: any) => s.type === "bold"));
  await call("zettel_edit", { reading: after.reading, edits: [{ block: para.handle, from: 0, to: 0, new: "Please: " }] });
  after = await read(); assert.equal(after.blocks[2].text, "Please: First check, then ship.");
  const n = count();
  await assert.rejects(call("zettel_edit", { reading: before.reading, requireFresh: true, edits: [{ block: para.handle, old: "review", new: "changed" }] }), /changed|no longer/);
  assert.equal(count(), n);
});

test("MCP JSON rejects invalid structure and ambiguous or overlapping edits before any durable write", async t => {
  const { call, read, count } = scene(t);
  await call("zettel_append", { blocks: [{ text: "echo echo 🐈" }] });
  const snap = await read(), block = snap.blocks[0].handle;
  const n = count();
  for (const blocks of [[{ text: "x", children: [] }], [{ kind: "paragraph", text: "x", spans: [null] }], [{ kind: "paragraph", id: "leaf", text: "x" }, { parent: "leaf", text: "y" }]]) {
    await assert.rejects(call("zettel_append", { blocks }), /unsupported|invalid|cannot contain/i); assert.equal(count(), n);
  }
  await assert.rejects(call("zettel_append", { blocks: [{ text: "x" }], markdown: "x" }), /never both/);
  let ambiguity = "";
  try { await call("zettel_edit", { reading: snap.reading, edits: [{ block, old: "echo", new: "one" }] }); } catch (e) { ambiguity = String(e); }
  assert.match(ambiguity, /occurs 2 times/);
  const at = /span=(s1\.[A-Za-z0-9_-]+)/.exec(ambiguity)![1];
  await assert.rejects(call("zettel_edit", { reading: snap.reading, edits: [{ block, from: 0, to: 4, new: "one" }, { block, from: 2, to: 6, new: "two" }] }), /overlap/);
  await assert.rejects(call("zettel_edit", { reading: snap.reading, edits: [{ block, from: 11, to: 11, new: "split" }] }), /UTF-16/);
  assert.equal(count(), n);
  await call("zettel_edit", { reading: snap.reading, edits: [{ at, expect: "echo", new: "" }] });
  assert.equal((await read()).blocks[0].text, " echo 🐈");
});

test("wrapping existing blocks preserves their handles, formatted content and comment anchors", async t => {
  const { call, read, count } = scene(t);
  await call("zettel_append", { blocks: [{ kind: "heading", text: "Title" }, { text: "Alpha" }, { text: "Beta" }, { text: "Gamma" }] });
  let snap = await read(); const handles = snap.blocks.slice(1).map((b: any) => b.handle);
  const comment = await call("zettel_comment", { handle: handles[0], blocks: [{ text: "About Alpha" }] });
  snap = await read(); const n = count();
  await assert.rejects(call("zettel_wrap", { reading: snap.reading, blocks: [handles[0], handles[2]], title: "Fold" }), /consecutive/); assert.equal(count(), n);
  const result = await call("zettel_wrap", { reading: snap.reading, blocks: handles.slice(0, 2), title: "Summary" });
  const after = await read();
  assert.equal(after.blocks[1].kind, "details"); assert.equal(after.blocks[1].handle, result.created[0]);
  assert.deepEqual(after.blocks.slice(2, 4).map((b: any) => [b.handle, b.parent]), handles.slice(0, 2).map((h: string) => [h, result.created[0]]));
  assert.equal(after.threads.find((r: any) => r.handle === comment.thread).anchorText, "Alpha");
  const end = count(); await assert.rejects(call("zettel_wrap", { reading: snap.reading, blocks: [handles[2]], title: "Stale" }), /changed/); assert.equal(count(), end);
});

test("structured posts, replies and reply edits retain formatting, literal punctuation and mentions", async t => {
  const { call, read, count } = scene(t);
  const post = await call("zettel_post", { blocks: [{ text: "Literal **stars**" }, { kind: "list-item", text: "Item" }] });
  const reply = await call("zettel_reply", { handle: post.thread, blocks: [{ text: "Read this", spans: [{ type: "italic", from: 0, to: 4 }], objects: [{ offset: 0, seat: "julian" }] }] });
  let snap = await read(), replies = snap.threads[0].replies;
  assert.equal(replies[0].blocks[0].text, "Literal **stars**"); assert.equal(replies[0].blocks[1].kind, "list-item");
  assert.equal(replies[1].blocks[0].objects[0].seat, "julian");
  await call("zettel_edit_reply", { thread: post.thread, reply: reply.reply, blocks: [{ text: "Changed", spans: [{ type: "bold", from: 0, to: 7 }] }] });
  snap = await read(); assert.equal(snap.threads[0].replies[1].blocks[0].text, "Changed");
  assert.equal(snap.threads[0].replies[1].blocks[0].spans[0].type, "bold");
  const n = count();
  for (const blocks of [[{ kind: "details", text: "No silent flattening" }], [{ text: "x", parent: "wrong" }], [{ text: "x", objects: [{ offset: -1, seat: "julian" }] }]]) {
    await assert.rejects(call("zettel_post", { blocks }), /unsupported|invalid/); assert.equal(count(), n);
  }
});

for (const clear of [true, false]) test(`concurrent edits retain peer text and refuse losing formatting (${clear ? "clear" : "sealed"})`, async t => {
  const { call, read, count, grant } = scene(t, clear); grant("cc/zpeer");
  await call("zettel_append", { blocks: [{ text: "one two three" }, { text: "untouched" }] });
  const base = await read(), block = base.blocks[0].handle;
  await call("zettel_edit", { reading: base.reading, seat: "cc/zpeer", edits: [{ block, from: 5, to: 5, new: "PEER" }] });
  const n = count();
  await assert.rejects(call("zettel_edit", { reading: base.reading, requireFresh: true, edits: [{ block, old: "two", new: "TWO" }] }), /changed/);
  assert.equal(count(), n);
  await call("zettel_edit", { reading: base.reading, edits: [{ block, old: "two", new: "TWO" }] });
  let now = await read(); assert.ok(now.blocks[0].text.includes("PEER")); assert.equal(now.blocks[1].text, "untouched");
  await call("zettel_edit", { reading: now.reading, seat: "cc/zpeer", edits: [{ block, old: "three", mark: { type: "bold" } }] });
  now = await read(); const end = count();
  await assert.rejects(call("zettel_edit", { reading: now.reading, edits: [{ block, old: "three", mark: { type: "bold", remove: true } }] }), /held by another seat/);
  assert.equal(count(), end);
  assert.ok((await read()).blocks[0].spans.some((span: any) => span.type === "bold"));
  await assert.rejects(call("zettel_append", { seat: "julian", blocks: [{ text: "Agent using person" }] }), /person.s seat/);
  await assert.rejects(call("zettel_edit", { seat: "cc/stranger", reading: now.reading, edits: [{ block, old: "three", new: "no" }] }), /not met/);
});

test("structured reply attachment blocks round trip without Markdown", async t => {
  const { call, read, dir, count } = scene(t);
  mkdirSync(join(dir, "assets"));
  const asset = `assets/${"a".repeat(64)}.png`, file = `assets/${"b".repeat(64)}.bin`;
  writeFileSync(join(dir, asset), "test image"); writeFileSync(join(dir, file), "test file");
  const { thread } = await call("zettel_post", { blocks: [{ kind: "image", asset, alt: "Preview", caption: [] }, { kind: "file", asset: file, name: "notes.pdf", bytes: 9 }] });
  const snap = await read(), reply = snap.threads[0].replies[0];
  await call("zettel_edit_reply", { thread, reply: reply.handle, blocks: reply.blocks });
  assert.deepEqual((await read()).threads[0].replies[0].blocks, reply.blocks);
  const n = count();
  await assert.rejects(call("zettel_post", { blocks: [{ kind: "image", asset: `assets/${"c".repeat(64)}.png` }] }), /Asset not found/);
  assert.equal(count(), n);
});

test("retrying a multi-edit insertion is idempotent and a bad later entry writes nothing", async t => {
  const { call, read, count } = scene(t);
  await call("zettel_append", { blocks: [{ text: "alpha beta" }] });
  const snap = await read(), block = snap.blocks[0].handle;
  const edits = [{ block, old: "alpha", new: "alpha one" }, { block, old: "beta", new: "beta two" }];
  const start = count();
  await assert.rejects(call("zettel_edit", { reading: snap.reading, edits: [edits[0], { block, old: "absent", new: "oops" }] }), /does not occur/);
  assert.equal(count(), start);
  await call("zettel_edit", { reading: snap.reading, edits });
  assert.equal(count(), start + 1);
  const after = await read();
  await call("zettel_edit", { reading: snap.reading, edits });
  assert.equal(count(), start + 1);
  assert.deepEqual((await read()).blocks, after.blocks);
});

test("an empty block can be filled and a deleted target is refused", async t => {
  const { call, read, count } = scene(t);
  const empty = await read(), block = empty.blocks[0].handle;
  await call("zettel_edit", { reading: empty.reading, edits: [{ block, from: 0, to: 0, new: "Title" }] });
  const snap = await read(); assert.equal(snap.blocks[0].text, "Title");
  await call("zettel_edit", { reading: snap.reading, edits: [{ block, old: "Title", new: "" }] });
  const n = count();
  await assert.rejects(call("zettel_edit", { reading: snap.reading, edits: [{ block, old: "Title", new: "different" }] }), /no longer live/);
  assert.equal(count(), n);
});
