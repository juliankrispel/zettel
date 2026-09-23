import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { custodyHandlers } from "../src/custody.ts";
import { zettelTools } from "../src/mcp-tools.ts";
import { handleMcp, type McpCtx } from "../src/mcp.ts";
import { grantAtDoor } from "../src/identity-door.ts";
import { introduceSeat } from "../src/keystore.ts";
import { registerCommentIsland } from "@zettel/island-comment";
registerCommentIsland();

// A RESOLVED CONVERSATION IS FINISHED, and an agent asking "what needs me" pays for it anyway.
// Measured through the live MCP door 2026-09-23: on one board 54 of 90 threads were resolved and
// carried 639 KB of the 947 KB of thread payload -- 67%. `since` cannot help here: this is the
// FIRST read, the one with no cursor to scope by.
const scene = (t: { after(fn: () => void): void }) => {
  const home = mkdtempSync(join(tmpdir(), "open-threads-")); t.after(() => rmSync(home, { recursive: true, force: true }));
  const keysRoot = join(home, "keys"), held = join(home, "held"), dir = join(held, "record.zettel");
  const custody = custodyHandlers(held, { keysRoot }); custody.birth("record", "julian", { clear: true });
  const record = { name: "record", dir, custody: "held" as const };
  const ctx: McpCtx = { list: () => [record], resolveDir: name => name === "record" ? record : null };
  introduceSeat("cc/test", "Tests open-thread reads", keysRoot);
  assert.equal(grantAtDoor(ctx, keysRoot)({ record: "record", seat: "julian", grantee: "cc/test" }).ok, true);
  const tools = zettelTools(custody, { keysRoot, meet: {} });
  const raw = async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
    const response = await handleMcp(tools, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name, arguments: { record: "record", ...(name === "zettel_read" ? {} : { seat: "cc/test" }), ...args } } }), ctx);
    assert.ok(response.body !== null, "the door must answer");
    const result = JSON.parse(response.body).result;
    assert.ok(result, response.body);
    if (result.isError) throw new Error(result.content[0].text);
    return result.content[0].text as string;
  };
  const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse((await raw(name, args)).split("\n")[0]!);
  return { call, raw };
};

/** Two threads on two blocks; the first is resolved, the second left open. */
const twoThreads = async (call: (n: string, a?: Record<string, unknown>) => Promise<any>) => {
  await call("zettel_append", { blocks: [{ kind: "paragraph", text: "first paragraph" }, { kind: "paragraph", text: "second paragraph" }] });
  const body = await call("zettel_read", { format: "json" });
  const [a, b] = body.blocks as { handle: string }[];
  await call("zettel_comment", { handle: a!.handle, blocks: [{ kind: "paragraph", text: "a settled question about the first" }] });
  await call("zettel_comment", { handle: b!.handle, blocks: [{ kind: "paragraph", text: "an open question about the second" }] });
  const withThreads = await call("zettel_read", { format: "json" });
  const settled = (withThreads.threads as { handle: string; replies: { text: string }[] }[])
    .find(t => t.replies.some(r => r.text.includes("settled")))!;
  assert.ok(settled, "fixture must have the thread it is about to resolve");
  await call("zettel_resolve", { handle: settled.handle });
  return { settledHandle: settled.handle };
};

test("a read leaves resolved conversations out by default", async t => {
  const { call } = scene(t);
  await twoThreads(call);
  const read = await call("zettel_read", { format: "json" });
  const texts = (read.threads as { replies: { text: string }[] }[]).flatMap(x => x.replies.map(r => r.text)).join("|");
  assert.ok(texts.includes("an open question"), `the open thread must still be there, got ${texts}`);
  assert.ok(!texts.includes("a settled question"), `a resolved thread must not be carried by default, got ${texts}`);
});

test('threads:"all" brings the finished ones back', async t => {
  const { call } = scene(t);
  await twoThreads(call);
  const read = await call("zettel_read", { format: "json", threads: "all" });
  const texts = (read.threads as { replies: { text: string }[] }[]).flatMap(x => x.replies.map(r => r.text)).join("|");
  assert.ok(texts.includes("a settled question") && texts.includes("an open question"),
    `threads:"all" must carry both, got ${texts}`);
});

test("view:comments obeys the same rule", async t => {
  const { call } = scene(t);
  await twoThreads(call);
  const open = await call("zettel_read", { format: "json", view: "comments" });
  const texts = (open.threads as { replies: { text: string }[] }[]).flatMap(x => x.replies.map(r => r.text)).join("|");
  assert.ok(!texts.includes("a settled question"), `view:comments must drop resolved threads too, got ${texts}`);
});

test("a thread that CLOSED since the cursor is still named -- closing is not silence", async t => {
  const { call } = scene(t);
  await call("zettel_append", { blocks: [{ kind: "paragraph", text: "only paragraph" }] });
  const body = await call("zettel_read", { format: "json" });
  const block = (body.blocks as { handle: string }[])[0]!;
  await call("zettel_comment", { handle: block.handle, blocks: [{ kind: "paragraph", text: "a question that will be closed" }] });

  const before = await call("zettel_read", { format: "json" });
  const thread = (before.threads as { handle: string }[])[0]!;
  await call("zettel_resolve", { handle: thread.handle });

  const moved = await call("zettel_read", { format: "json", since: before.reading });
  const named = (moved.threads as { handle: string; resolved?: boolean }[]).find(x => x.handle === thread.handle);
  assert.ok(named, `a thread that closed since the cursor must still be reported, got ${JSON.stringify(moved.threads)}`);
  assert.equal(named!.resolved, true, "and it must say it is resolved");
});
