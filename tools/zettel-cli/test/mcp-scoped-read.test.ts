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

// ROW 170. An agent working a record over time reads what MOVED, not the document.
// Measured 2026-09-23 through the live MCP door: one board's `view:"body"` is 385 KB, of which
// 373 KB is comment threads -- so a `since` that scoped only blocks would leave the cost in
// place. The cursor is the READING TOKEN this tool already returns, not `zettel_wait`'s cursor:
// that one is a base64url set of delivered mention keys scoped to record+seat, which cannot
// express "what changed in the document" (mcp-tools.ts's own note calls them two cursors).
const scene = (t: { after(fn: () => void): void }) => {
  const home = mkdtempSync(join(tmpdir(), "scoped-read-")); t.after(() => rmSync(home, { recursive: true, force: true }));
  const keysRoot = join(home, "keys"), held = join(home, "held"), dir = join(held, "record.zettel");
  const custody = custodyHandlers(held, { keysRoot }); custody.birth("record", "julian", { clear: true });
  const record = { name: "record", dir, custody: "held" as const };
  const ctx: McpCtx = { list: () => [record], resolveDir: name => name === "record" ? record : null };
  introduceSeat("cc/test", "Tests scoped reads", keysRoot);
  assert.equal(grantAtDoor(ctx, keysRoot)({ record: "record", seat: "julian", grantee: "cc/test" }).ok, true);
  const tools = zettelTools(custody, { keysRoot, meet: {} });
  const raw = async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
    const response = await handleMcp(tools, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name, arguments: { record: "record", ...(name === "zettel_read" ? {} : { seat: "cc/test" }), ...args } } }), ctx);
    assert.ok(response.body !== null, "the MCP door must answer with a body");
    const result = JSON.parse(response.body).result;
    assert.ok(result, response.body);
    if (result.isError) throw new Error(result.content[0].text);
    return result.content[0].text as string;
  };
  const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse((await raw(name, args)).split("\n")[0]!);
  return { call, raw, dir };
};

test("a read reports a cursor, and a read since that cursor returns only what moved", async t => {
  const { call } = scene(t);
  await call("zettel_append", { blocks: [{ kind: "paragraph", text: "first paragraph" }, { kind: "paragraph", text: "second paragraph" }] });

  const before = await call("zettel_read", { format: "json" });
  assert.ok(typeof before.reading === "string" && before.reading.length > 0, "every read hands back its reading token -- that IS the cursor");

  await call("zettel_append", { blocks: [{ kind: "paragraph", text: "third paragraph arrived later" }] });

  const moved = await call("zettel_read", { format: "json", since: before.reading });
  const texts = (moved.blocks ?? []).map((b: { text?: string }) => b.text ?? "");
  assert.ok(texts.some((x: string) => x.includes("third paragraph")), `the new block must be returned, got ${JSON.stringify(texts)}`);
  assert.ok(!texts.some((x: string) => x.includes("first paragraph")), `an unchanged block must NOT be returned, got ${JSON.stringify(texts)}`);
  assert.ok(typeof moved.reading === "string" && moved.reading !== before.reading, "the scoped read must advance the cursor");
});

test("without `since` the read is the whole record, exactly as before", async t => {
  const { call } = scene(t);
  await call("zettel_append", { blocks: [{ kind: "paragraph", text: "alpha" }, { kind: "paragraph", text: "beta" }] });
  const whole = await call("zettel_read", { format: "json" });
  const texts = (whole.blocks ?? []).map((b: { text?: string }) => b.text ?? "").join("|");
  assert.ok(texts.includes("alpha") && texts.includes("beta"), `the unscoped read must still carry every block, got ${texts}`);
});

test("a block removed after the cursor is NAMED, not silently absent", async t => {
  const { call } = scene(t);
  await call("zettel_append", { blocks: [{ kind: "paragraph", text: "keep me" }, { kind: "paragraph", text: "delete me" }] });
  const before = await call("zettel_read", { format: "json" });
  const doomed = (before.blocks as { handle: string; text?: string }[]).find(b => (b.text ?? "").includes("delete me"))!;
  assert.ok(doomed, "fixture must have the block it is about to remove");

  await call("zettel_remove", { handle: doomed.handle });

  const moved = await call("zettel_read", { format: "json", since: before.reading });
  assert.ok(Array.isArray(moved.removed), "a scoped read must carry a `removed` list, even when empty");
  assert.ok(moved.removed.includes(doomed.handle),
    `a removal after the cursor must be named, got ${JSON.stringify(moved.removed)}`);
});

test("GATE (row 170): 400 blocks, one changed since the cursor -- the read is under 2 KB", async t => {
  const { call, raw } = scene(t);
  for (let i = 0; i < 20; i += 1) {
    await call("zettel_append", { blocks: Array.from({ length: 20 }, (_, j) => ({ kind: "paragraph", text: `seeded block ${i * 20 + j} with a sentence of real length in it` })) });
  }
  const before = await call("zettel_read", { format: "json" });
  assert.ok((before.blocks as unknown[]).length >= 400, `fixture must hold 400+ blocks, has ${(before.blocks as unknown[]).length}`);
  const whole = (await raw("zettel_read", { format: "json" })).length;

  await call("zettel_append", { blocks: [{ kind: "paragraph", text: "the one paragraph that changed" }] });

  const scoped = (await raw("zettel_read", { format: "json", since: before.reading })).length;
  console.log(`   whole record: ${whole} B   scoped since cursor: ${scoped} B   (${(whole / scoped).toFixed(0)}x smaller)`);
  assert.ok(scoped < 2048, `row 170's gate: a scoped read must be under 2 KB, got ${scoped} B`);
});
