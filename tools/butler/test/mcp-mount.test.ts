import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots } from "../src/serve.ts";
import { handleMcp, type McpTool } from "../../zettel-cli/src/mcp.ts";

const record = (dir: string): string => {
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  return dir;
};
const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));
const serving = async (
  rootsNow: () => { kind: "ok"; roots: readonly string[] },
  opts: Parameters<typeof serveRoots>[1] = {},
): Promise<{ base: string; stop: () => Promise<void> }> => {
  const server: Server = serveRoots(rootsNow, opts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
};

const shelfNames: McpTool = {
  name: "shelf_names",
  description: "names on the shelf, as the router sees them",
  inputSchema: { type: "object", properties: {} },
  call: (_args, ctx) => Promise.resolve(ctx.list().map((e) => `${e.name}:${e.custody}`).sort().join(",")),
};

test("the MCP endpoint answers under /.well-known/zettel/mcp with the router's own shelf as its ctx", async () => {
  const root = tmp("mcp-mount-"); record(join(root, "margin.zettel"));
  const held = tmp("mcp-mount-held-"); record(join(held, "notebook.zettel"));
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {
    heldRoot: held,
    mcp: (body, ctx) => handleMcp([shelfNames], body, ctx),
  });
  try {
    const res = await fetch(`${base}/.well-known/zettel/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "shelf_names", arguments: {} } }),
    });
    assert.equal(res.status, 200);
    const r = (await res.json()) as { result: { content: { text: string }[] } };
    assert.equal(r.result.content[0]!.text, "margin:file,notebook:held");

    assert.equal((await fetch(`${base}/.well-known/zettel/mcp`)).status, 405, "MCP here is POST-only");
  } finally { await stop(); }
});

test("a server started without an mcp handler refuses with a sentence", async () => {
  const root = tmp("mcp-none-"); record(join(root, "margin.zettel"));
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {});
  try {
    const res = await fetch(`${base}/.well-known/zettel/mcp`, { method: "POST", body: "{}" });
    assert.equal(res.status, 503);
  } finally { await stop(); }
});

test("the method rule outranks configuration: a GET without an mcp handler is still 405, not 503", async () => {
  const root = tmp("mcp-405-first-"); record(join(root, "margin.zettel"));
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {});
  try {
    const res = await fetch(`${base}/.well-known/zettel/mcp`);
    assert.equal(res.status, 405, "the method is wrong on every server, mcp handler or not");
  } finally { await stop(); }
});
