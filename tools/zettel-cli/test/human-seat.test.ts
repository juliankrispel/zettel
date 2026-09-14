import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerCommentIsland } from "@zettel/island-comment";
import { custodyHandlers } from "../src/custody.ts";
import { zettelTools, humanSeatRefusal, STRANGER_GATED_TOOLS } from "../src/mcp-tools.ts";
import type { McpCtx, McpRecordEntry, McpTool } from "../src/mcp.ts";
import { readDir } from "../src/doc-io.ts";
import { hasKeyFor, introduceSeat } from "../src/keystore.ts";
import { cmdServe } from "../src/serve-verb.ts";
import { addRoot } from "../src/roots.ts";

registerCommentIsland();

// THE RULE (Julian, 2026-09-14): people write through the browser; an agent writes through MCP
// as itself. Guru Board was written by `cc/perf` through `zettel_append` with `seat: julian`, so
// all 88 of its transactions are signed as the person and the agent is unmentionable, unowed, and
// stamped nowhere. Nothing at the door stopped it: any MCP call naming any seat the keystore
// holds was signed and landed. Now every MCP write tool refuses a BARE human seat (no slash),
// before any key use or disk write. The browser keeps writing as the person through its own
// doors (POST /txn, the records routes), which are not MCP tools and are outside the rule.

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

const ctxOver = (heldRoot: string): McpCtx => {
  const list = (): McpRecordEntry[] => (existsSync(heldRoot) ? readdirSync(heldRoot) : [])
    .filter((n) => n.endsWith(".zettel"))
    .map((n) => ({ name: n.slice(0, -".zettel".length), dir: join(heldRoot, n), custody: "held" as const }));
  return { list, resolveDir: (name) => list().find((e) => e.name === name) ?? null };
};

const toolNamed = (tools: readonly McpTool[], name: string): McpTool => {
  const tool = tools.find((t) => t.name === name);
  assert.ok(tool, `no tool named ${name}`);
  return tool;
};

const host = () => {
  const base = tmp("human-seat-");
  const held = join(base, "held");
  const keysRoot = join(base, "keys");
  const configDir = join(base, "config");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "runners.json"), "[]");
  const custody = custodyHandlers(held, { keysRoot });
  const tools = zettelTools(custody, { keysRoot, meet: { configDir } });
  return { base, held, keysRoot, configDir, custody, tools, ctx: ctxOver(held) };
};

test("a bare human seat is refused on every gated write tool, and nothing is written or minted", async () => {
  const h = host();
  introduceSeat("cc/founder", "founds the fixture record", h.keysRoot);
  await toolNamed(h.tools, "zettel_create_record").call({ name: "notes", seat: "cc/founder", clear: true }, h.ctx);
  const dir = join(h.held, "notes.zettel");
  const before = readDir(dir).txns.length;

  const refused = async (name: string, args: Record<string, unknown>): Promise<void> => {
    await assert.rejects(
      toolNamed(h.tools, name).call(args, h.ctx),
      (err: Error) => { assert.equal(err.message, humanSeatRefusal(name, "julian")); return true; },
    );
  };
  await refused("zettel_append", { record: "notes", markdown: "hello", seat: "julian" });
  await refused("zettel_post", { record: "notes", text: "a thread", seat: "julian" });
  await refused("zettel_grant", { record: "notes", seat: "julian", grantee: "cc/founder" });
  await refused("zettel_create_record", { name: "mine", seat: "julian", clear: true });

  assert.equal(readDir(dir).txns.length, before, "a refused write lands nothing");
  assert.equal(existsSync(join(h.held, "mine.zettel")), false, "a refused birth creates nothing");
  assert.equal(hasKeyFor("julian", h.keysRoot), false, "a refused human seat mints no key");
  assert.match(humanSeatRefusal("zettel_append", "julian"), /People write through the browser/);
  assert.match(humanSeatRefusal("zettel_append", "julian"), /Nothing was written\.$/);
});

test("the same writes as an introduced agent seat still land; read-only tools take no seat and are untouched", async () => {
  const h = host();
  introduceSeat("cc/founder", "founds the fixture record", h.keysRoot);
  await toolNamed(h.tools, "zettel_create_record").call({ name: "notes", seat: "cc/founder", clear: true }, h.ctx);
  const dir = join(h.held, "notes.zettel");
  const before = readDir(dir).txns.length;
  await toolNamed(h.tools, "zettel_append").call({ record: "notes", markdown: "hello", seat: "cc/founder" }, h.ctx);
  assert.equal(readDir(dir).txns.length, before + 1);
  const reading = await toolNamed(h.tools, "zettel_read").call({ record: "notes" }, h.ctx);
  assert.match(reading, /hello/);
  // Every gated tool carries the rule -- the set is the stranger gate's, so the two cannot drift.
  for (const name of STRANGER_GATED_TOOLS) assert.ok(h.tools.some((t) => t.name === name), `${name} is a real tool`);
  assert.ok(STRANGER_GATED_TOOLS.has("zettel_append") && STRANGER_GATED_TOOLS.has("zettel_grant") && STRANGER_GATED_TOOLS.has("zettel_create_record"));
});

test("a host that opts out of meeting (every pre-existing fixture) still accepts a human seat over its ungated tools", async () => {
  const bare = tmp("human-seat-bare-");
  const keysRoot = join(bare, "keys");
  const ungated = zettelTools(custodyHandlers(join(bare, "held"), { keysRoot }), { keysRoot });
  await toolNamed(ungated, "zettel_create_record").call({ name: "y", seat: "julian", clear: true }, ctxOver(join(bare, "held")));
  assert.ok(existsSync(join(bare, "held", "y.zettel")));
});

// THE LIVE WIRING: `zettel serve` passes `meet`, so the refusal is real over the wire -- and the
// browser's own door (the records route) keeps birthing for the person, which is the whole
// point: the rule is about WHICH DOOR, never about the seat's key.
test("zettel serve: a human seat's MCP write is refused by name, while the records route births for the person", { timeout: 30_000 }, async () => {
  const base = tmp("human-seat-serve-");
  const root = join(base, "root");
  mkdirSync(root, { recursive: true });
  const configDir = join(base, "config");
  assert.equal(addRoot(root, { configDir }).kind, "added");
  const staticDir = join(base, "static");
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>newsprint</title>");
  const heldRoot = join(base, "held");
  const { origin, stop } = await cmdServe({
    configDir, stateDir: join(base, "state"), staticDir,
    heldRoot, keysRoot: join(base, "keys"), syncRoot: join(base, "sync"),
    noBrowser: true, log: () => {}, port: 0,
  });
  try {
    let id = 0;
    const call = async (name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> => {
      const res = await fetch(`${origin}/.well-known/zettel/mcp`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }),
      });
      const parsed = (await res.json()) as { result: { isError: boolean; content: { text: string }[] } };
      return { isError: parsed.result.isError, text: parsed.result.content[0]!.text };
    };
    const refused = await call("zettel_create_record", { name: "served", seat: "julian", clear: true });
    assert.equal(refused.isError, true);
    assert.equal(refused.text, humanSeatRefusal("zettel_create_record", "julian"));
    assert.equal(existsSync(join(heldRoot, "served.zettel")), false);

    const born = await fetch(`${origin}/.well-known/zettel/records`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "served", seat: "julian" }),
    });
    assert.equal(born.status, 201, await born.text());
    assert.ok(existsSync(join(heldRoot, "served.zettel")), "the person's own door still births");

    const appended = await call("zettel_append", { record: "served", markdown: "as the person", seat: "julian" });
    assert.equal(appended.isError, true);
    assert.equal(appended.text, humanSeatRefusal("zettel_append", "julian"));
  } finally {
    await stop();
  }
});
