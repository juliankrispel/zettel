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

// READ ONE THREAD. Asked for twice in colophon-agent-feedback, and still open on 2026-09-23:
// "there is still no way to read one thread ... took view: comments and got 234 KB saved to a
// file, and grepped for the three handles I needed. Two calls plus a shell to read one reply."
// `since` (0.170.0) cannot serve this: an agent woken by a mention holds no cursor. The common
// case it names is "what did my human just say, and what is directly above it" — so the thread
// comes back WITH its anchor block, which is the "directly above it" half.
const scene = (t: { after(fn: () => void): void }) => {
  const home = mkdtempSync(join(tmpdir(), "thread-read-")); t.after(() => rmSync(home, { recursive: true, force: true }));
  const keysRoot = join(home, "keys"), held = join(home, "held"), dir = join(held, "record.zettel");
  const custody = custodyHandlers(held, { keysRoot }); custody.birth("record", "julian", { clear: true });
  const record = { name: "record", dir, custody: "held" as const };
  const ctx: McpCtx = { list: () => [record], resolveDir: name => name === "record" ? record : null };
  introduceSeat("cc/test", "Tests thread reads", keysRoot);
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

/** A record with several commented paragraphs, so a whole read is dominated by threads. */
const busyRecord = async (call: (n: string, a?: Record<string, unknown>) => Promise<any>) => {
  await call("zettel_append", { blocks: Array.from({ length: 12 }, (_, i) => ({ kind: "paragraph", text: `paragraph ${i} with enough words in it to weigh something` })) });
  const body = await call("zettel_read", { format: "json" });
  const blocks = body.blocks as { handle: string; text: string }[];
  for (const [i, b] of blocks.entries()) {
    await call("zettel_comment", { handle: b.handle, blocks: [{ kind: "paragraph", text: `question ${i} about this paragraph, at some length so the thread is not free` }] });
    await call("zettel_reply", { handle: (await call("zettel_read", { format: "json" })).threads.find((t: any) => t.replies.some((r: any) => r.text.includes(`question ${i} `)))!.handle,
      blocks: [{ kind: "paragraph", text: `a follow-up on ${i}, also of some length` }] });
  }
  const full = await call("zettel_read", { format: "json" });
  const wanted = (full.threads as any[]).find(t => t.replies.some((r: any) => r.text.includes("question 7 ")))!;
  return { wanted, anchorHandle: blocks[7]!.handle, anchorText: blocks[7]!.text };
};

test("thread: reads one conversation, with the block it hangs on, and nothing else", async t => {
  const { call, raw } = scene(t);
  const { wanted, anchorHandle, anchorText } = await busyRecord(call);

  const whole = (await raw("zettel_read", { format: "json" })).length;
  const one = await call("zettel_read", { format: "json", thread: wanted.handle });
  const scoped = (await raw("zettel_read", { format: "json", thread: wanted.handle })).length;
  console.log(`   whole: ${whole} B   one thread: ${scoped} B   (${(whole / scoped).toFixed(0)}x smaller)`);

  assert.equal((one.threads as any[]).length, 1, "exactly the one thread asked for");
  assert.equal((one.threads as any[])[0].handle, wanted.handle);
  assert.ok((one.blocks as any[]).some(b => b.handle === anchorHandle && b.text === anchorText),
    "and the block it is anchored to — the 'directly above it' half of the ask");
  assert.equal((one.blocks as any[]).length, 1, "only that block, not the document");
  assert.ok(scoped * 5 < whole, `a thread read must be far smaller than the record, got ${scoped} vs ${whole}`);
});

test("a REPLY handle reads its owning thread, as the CLI already allows", async t => {
  const { call } = scene(t);
  const { wanted } = await busyRecord(call);
  const replyHandle = wanted.replies[0].handle;
  const one = await call("zettel_read", { format: "json", thread: replyHandle });
  assert.equal((one.threads as any[])[0].handle, wanted.handle, "a reply handle resolves to its thread");
});

test("a BLOCK handle is refused by name, not answered with the record", async t => {
  const { call } = scene(t);
  const { anchorHandle } = await busyRecord(call);
  await assert.rejects(() => call("zettel_read", { format: "json", thread: anchorHandle }), /names a BLOCK/);
});

test("an unknown handle is refused, naming the grain it wanted", async t => {
  const { call } = scene(t);
  await busyRecord(call);
  await assert.rejects(() => call("zettel_read", { format: "json", thread: "999.bm9wZQ" }), /no THREAD or REPLY/);
});

test("thread and since are two scopes; asking both is refused", async t => {
  const { call } = scene(t);
  const { wanted } = await busyRecord(call);
  const now = await call("zettel_read", { format: "json" });
  await assert.rejects(() => call("zettel_read", { format: "json", thread: wanted.handle, since: now.reading }), /one scope|thread|since/);
});

test("the text form reads one thread too, not the record", async t => {
  const { call, raw } = scene(t);
  const { wanted } = await busyRecord(call);
  const text = await raw("zettel_read", { thread: wanted.handle });
  assert.ok(text.includes("question 7 "), `the asked-for thread must be there, got: ${text.slice(0, 200)}`);
  assert.ok(!text.includes("question 3 "), `and no other thread, got: ${text.slice(0, 300)}`);
});
