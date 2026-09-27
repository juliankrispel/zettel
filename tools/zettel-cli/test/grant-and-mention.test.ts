import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerCommentIsland } from "@zettel/island-comment";
import { classifyRecord } from "@zettel/collaboration";
import { custodyHandlers } from "../src/custody.ts";
import { zettelTools } from "../src/mcp-tools.ts";
import type { McpCtx, McpRecordEntry, McpTool } from "../src/mcp.ts";
import { readDir } from "../src/doc-io.ts";
import { grantAtDoor, unmetGranteeRefusal } from "../src/identity-door.ts";
import { hasKeyFor, introduceSeat } from "../src/keystore.ts";
import { cmdServe } from "../src/serve-verb.ts";
import { addRoot } from "../src/roots.ts";
import { GRANT_ROUTE, birthAsPerson, grantAsPerson, grantAsPersonRefused } from "./person-doors.ts";

registerCommentIsland();

// ROW 139 (board): a person grants a seat that is not staff, from the app -- the `@` menu's last
// row "grant and mention", and Send grants under the sender's seat before it writes the reply.
// This file gates the DOOR half: the grant route (the page's door) and `zettel_grant` (the MCP
// door) share `grantAtDoor`, and both now refuse to grant a NAMESPACED seat this host has never
// met. Without that, granting a stranger would mint its key (`keyFor` mints lazily) and thereby
// let it past the stranger gate of 0.140.0 without ever introducing itself -- the menu would have
// become a back door into the very rule it was built beside. Bare human grantees are untouched:
// a person's key is minted on their first act, exactly as before.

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

const host = (runners: readonly string[] = []) => {
  const base = tmp("grant-mention-");
  const held = join(base, "held");
  const keysRoot = join(base, "keys");
  const configDir = join(base, "config");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "runners.json"), JSON.stringify(runners.map((seat) => ({
    seat, argv: ["/usr/bin/true", "{prompt}"], sessionIdField: "session_id", timeoutMs: 1000, resumeWithinMs: 1000,
    machine: { repos: [], egress: "none" },
  }))));
  return { base, held, keysRoot, configDir, ctx: ctxOver(held) };
};

test("grantAtDoor: a never-met namespaced grantee is refused by name before its key is minted, a hired one included; introduced and human grantees still grant", () => {
  const h = host(["archivist/claude"]);
  birthAsPerson(h.held, h.keysRoot, "notes", "julian", { clear: true });
  const dir = join(h.held, "notes.zettel");
  const before = readDir(dir).txns.length;
  const grant = grantAtDoor(h.ctx, h.keysRoot, { meet: { configDir: h.configDir } });

  const refused = grant({ record: "notes", seat: "julian", grantee: "cc/stranger" });
  assert.equal(refused.ok, false);
  if (refused.ok) throw new Error("unreachable");
  assert.equal(refused.refusal, unmetGranteeRefusal("cc/stranger"));
  assert.match(refused.refusal, /zettel_introduce/);
  assert.equal(hasKeyFor("cc/stranger", h.keysRoot), false, "a refused grant mints no key for the stranger");
  assert.equal(readDir(dir).txns.length, before, "a refused grant lands nothing");

  // A hire is no longer a path to met (row 180): a hired seat holding no key is refused like any
  // other stranger, with the same sentence, and the grant mints it nothing.
  const hired = grant({ record: "notes", seat: "julian", grantee: "archivist/claude" });
  assert.equal(hired.ok, false, JSON.stringify(hired));
  if (hired.ok) throw new Error("unreachable");
  assert.equal(hired.refusal, unmetGranteeRefusal("archivist/claude"));
  assert.equal(hasKeyFor("archivist/claude", h.keysRoot), false, "a refused grant mints no key for a hired seat either");
  // An introduced seat has met the host.
  introduceSeat("cc/met", "answers here", h.keysRoot);
  const met = grant({ record: "notes", seat: "julian", grantee: "cc/met" });
  assert.equal(met.ok, true, JSON.stringify(met));
  // A person is never introduced; their first act mints their key, as it always has.
  const person = grant({ record: "notes", seat: "julian", grantee: "nik" });
  assert.equal(person.ok, true, JSON.stringify(person));
  const cls = classifyRecord(readDir(dir).txns);
  if (cls.kind !== "signed") throw new Error("expected a signed record");
  assert.deepEqual([...cls.authorized.keys()].sort(), ["cc/met", "julian", "nik"]);
});

test("grantAtDoor without `meet` (every pre-existing fixture) is byte-identical to before: a keyless namespaced grantee still grants", () => {
  const h = host();
  birthAsPerson(h.held, h.keysRoot, "notes", "julian", { clear: true });
  const result = grantAtDoor(h.ctx, h.keysRoot)({ record: "notes", seat: "julian", grantee: "cc/fixture" });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(hasKeyFor("cc/fixture", h.keysRoot), true);
});

test("the MCP door: zettel_grant refuses a never-met grantee with the same sentence, and nothing is minted", async () => {
  const h = host();
  const custody = custodyHandlers(h.held, { keysRoot: h.keysRoot });
  const tools = zettelTools(custody, { keysRoot: h.keysRoot, meet: { configDir: h.configDir } });
  introduceSeat("cc/founder", "founds the fixture record", h.keysRoot);
  await toolNamed(tools, "zettel_create_record").call({ name: "notes", seat: "cc/founder", clear: true, solo: true }, h.ctx);
  const dir = join(h.held, "notes.zettel");
  const before = readDir(dir).txns.length;
  await assert.rejects(
    toolNamed(tools, "zettel_grant").call({ record: "notes", seat: "cc/founder", grantee: "cc/stranger" }, h.ctx),
    (err: Error) => { assert.equal(err.message, unmetGranteeRefusal("cc/stranger")); return true; },
  );
  assert.equal(readDir(dir).txns.length, before);
  assert.equal(hasKeyFor("cc/stranger", h.keysRoot), false);
  introduceSeat("cc/met", "answers here", h.keysRoot);
  const receipt = await toolNamed(tools, "zettel_grant").call({ record: "notes", seat: "cc/founder", grantee: "cc/met" }, h.ctx);
  assert.match(receipt, /cc\/met/);
});

// THE PAGE'S DOOR, over the wire: the grant route refuses the stranger, grants the introduced seat,
// and the staff snapshot the page reads now names the introduced seats with their purpose -- which
// is what the `@` menu's last row is built from.
test("zettel serve: the grant route refuses a never-met grantee, grants an introduced one, and /staff lists introduced seats", { timeout: 30_000 }, async () => {
  const base = tmp("grant-mention-serve-");
  const root = join(base, "root");
  mkdirSync(root, { recursive: true });
  const configDir = join(base, "config");
  assert.equal(addRoot(root, { configDir }).kind, "added");
  const staticDir = join(base, "static");
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>newsprint</title>");
  const heldRoot = join(base, "held");
  const keysRoot = join(base, "keys");
  const { origin, stop } = await cmdServe({
    configDir, stateDir: join(base, "state"), staticDir,
    heldRoot, keysRoot, syncRoot: join(base, "sync"),
    noBrowser: true, log: () => {}, port: 0,
  });
  try {
    const born = await fetch(`${origin}/.well-known/zettel/records`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "served", seat: "julian" }),
    });
    assert.equal(born.status, 201, await born.text());

    const refusal = await grantAsPersonRefused(origin, "served", "julian", "cc/stranger");
    assert.equal(refusal, unmetGranteeRefusal("cc/stranger"));
    assert.equal(hasKeyFor("cc/stranger", keysRoot), false, `${GRANT_ROUTE} minted a key for a stranger`);

    let id = 0;
    const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const res = await fetch(`${origin}/.well-known/zettel/mcp`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }),
      });
      const parsed = (await res.json()) as { result: { isError: boolean; content: { text: string }[] } };
      assert.equal(parsed.result.isError, false, parsed.result.content[0]!.text);
      return parsed.result.content[0]!.text;
    };
    await call("zettel_introduce", { seat: "cc/probe", purpose: "probes the grant-and-mention row" });
    const granted = await grantAsPerson(origin, "served", "julian", "cc/probe");
    assert.equal(granted.granted, "cc/probe");

    const staff = (await (await fetch(`${origin}/.well-known/zettel/staff`)).json()) as { introduced?: { seat: string; purpose: string }[] };
    assert.deepEqual(staff.introduced, [{ seat: "cc/probe", purpose: "probes the grant-and-mention row" }]);
  } finally {
    await stop();
  }
});
