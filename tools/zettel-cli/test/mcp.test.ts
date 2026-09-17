import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { handleMcp, MCP_PROTOCOL, type McpCtx, type McpTool } from "../src/mcp.ts";

const ctx: McpCtx = { list: () => [], resolveDir: () => null };
const echo: McpTool = {
  name: "echo",
  description: "answers what it was asked",
  inputSchema: { type: "object", properties: { say: { type: "string" } }, required: ["say"] },
  call: (args) => Promise.resolve(String(args["say"])),
};
const grumpy: McpTool = { ...echo, name: "grumpy", call: () => { throw new Error("no, and here is why"); } };

const rpc = (method: string, params: unknown = {}, id: number | null = 1): string =>
  JSON.stringify(id === null ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params });
const result = async (reply: { status: number; body: string | null }): Promise<Record<string, unknown>> =>
  (JSON.parse(reply.body ?? "{}") as { result: Record<string, unknown> }).result;

test("initialize names the protocol and the tools capability", async () => {
  const reply = await handleMcp([echo], rpc("initialize", { protocolVersion: MCP_PROTOCOL }), ctx);
  assert.equal(reply.status, 200);
  const r = await result(reply);
  assert.equal(r["protocolVersion"], MCP_PROTOCOL);
  assert.deepEqual(r["capabilities"], { tools: {} });
  assert.equal((r["serverInfo"] as { name: string }).name, "colophon");
});

test("initialize reports the real CLI version, not a placeholder", async () => {
  const manifest = JSON.parse(
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8"),
  ) as { version: string };
  const reply = await handleMcp([echo], rpc("initialize", { protocolVersion: MCP_PROTOCOL }), ctx);
  const r = await result(reply);
  assert.equal((r["serverInfo"] as { version: string }).version, manifest.version);
});

test("a notification is accepted with an empty 202", async () => {
  const reply = await handleMcp([echo], rpc("notifications/initialized", {}, null), ctx);
  assert.equal(reply.status, 202);
  assert.equal(reply.body, null);
});

test("an id present but neither string nor number is a -32600 error, not a swallowed notification", async () => {
  const bad = JSON.stringify({ jsonrpc: "2.0", id: { not: "a string or number" }, method: "ping", params: {} });
  const reply = await handleMcp([echo], bad, ctx);
  assert.equal(reply.status, 200, "answered, not the 202-empty shape a notification gets");
  const parsed = JSON.parse(reply.body!) as { id: unknown; error: { code: number } };
  assert.equal(parsed.id, null);
  assert.equal(parsed.error.code, -32600);
});

test("tools/list carries each tool's schema; tools/call runs one; a tool's refusal is isError, not a crash", async () => {
  const listed = await result(await handleMcp([echo, grumpy], rpc("tools/list"), ctx));
  assert.deepEqual((listed["tools"] as { name: string }[]).map((t) => t.name), ["echo", "grumpy"]);
  assert.equal((listed["tools"] as { inputSchema: { additionalProperties: boolean } }[])[0]!.inputSchema.additionalProperties, false);

  const ran = await result(await handleMcp([echo], rpc("tools/call", { name: "echo", arguments: { say: "hi" } }), ctx));
  assert.deepEqual(ran["content"], [{ type: "text", text: "hi" }]);
  assert.equal(ran["isError"], false);

  const refused = await result(await handleMcp([grumpy], rpc("tools/call", { name: "grumpy", arguments: {} }), ctx));
  assert.equal(refused["isError"], true);
  assert.match((refused["content"] as { text: string }[])[0]!.text, /no, and here is why/);
});

test("unsupported arguments refuse before the tool can write", async () => {
  let calls = 0;
  const tool = { ...echo, call: async () => { calls++; return "landed"; } };
  for (const args of [{ say: "hi", before: "a-block" }, ["hi"], "hi"]) {
    const refused = await result(await handleMcp([tool], rpc("tools/call", { name: "echo", arguments: args }), ctx));
    assert.equal(refused["isError"], true);
    assert.match(JSON.stringify(refused), /argument/i);
  }
  assert.equal(calls, 0);
});

test("parse errors, unknown methods and unknown tools answer as JSON-RPC errors", async () => {
  const bad = await handleMcp([echo], "{not json", ctx);
  assert.equal((JSON.parse(bad.body!) as { error: { code: number } }).error.code, -32700);
  const missing = await handleMcp([echo], rpc("resources/list"), ctx);
  assert.equal((JSON.parse(missing.body!) as { error: { code: number } }).error.code, -32601);
  const noTool = await handleMcp([echo], rpc("tools/call", { name: "nope", arguments: {} }), ctx);
  assert.equal((JSON.parse(noTool.body!) as { error: { code: number } }).error.code, -32602);
});
