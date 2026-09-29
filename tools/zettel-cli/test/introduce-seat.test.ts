import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerCommentIsland } from "@zettel/island-comment";
import { custodyHandlers } from "../src/custody.ts";
import { zettelTools, strangerSeatRefusal, humanSeatRefusal, EXCLUDED_SEAT_TOOLS } from "../src/mcp-tools.ts";
import type { McpCtx, McpRecordEntry, McpTool } from "../src/mcp.ts";
import { readDir } from "../src/doc-io.ts";
import { hasKeyFor, introduceSeat, introductionOf, keyFor, listIntroductions } from "../src/keystore.ts";
import { cmdServe } from "../src/serve-verb.ts";
import { addRoot } from "../src/roots.ts";

registerCommentIsland();

// THE GATE (Julian, 2026-09-14): "the agent seems to choose willy nilly ... ask the user to
// confirm the seat name because they do need to know what to call them." A namespaced seat this
// host has never met -- no key in the keystore -- is refused on its first MCP
// write, by name, with the remedy: propose namespace/purpose, confirm it with the person, then
// `zettel_introduce` it. Bare human seats and seats that already hold a key are never gated, so
// every seat already working on a host keeps working unchanged.

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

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

/** A host: held root, keystore, and a config dir whose runners.json hires exactly `runners`.
 *  `null` writes no runners.json at all — the shape a host has once in-app runners are retired. */
const host = (runners: readonly string[] | null = []) => {
  const base = tmp("introduce-");
  const held = join(base, "held");
  const keysRoot = join(base, "keys");
  const configDir = join(base, "config");
  mkdirSync(configDir, { recursive: true });
  if (runners !== null) {
    writeFileSync(join(configDir, "runners.json"), JSON.stringify(runners.map((seat) => ({
      seat, argv: ["/bin/echo", "{prompt}"], timeoutMs: 1000, machine: { repos: [], egress: "none" },
    }))));
  }
  const tools = zettelTools(custodyHandlers(held, { keysRoot }), { keysRoot, meet: { configDir } });
  return { base, held, keysRoot, configDir, tools, ctx: ctxOver(held) };
};

const keyFiles = (keysRoot: string): string[] => {
  if (!existsSync(keysRoot)) return [];
  const out: string[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name), `${prefix}${entry.name}/`);
      else out.push(`${prefix}${entry.name}`);
    }
  };
  walk(keysRoot, "");
  return out.sort();
};

test("a never-met namespaced seat is refused on zettel_create_record, and nothing is born or minted", async () => {
  const h = host();
  await assert.rejects(
    toolNamed(h.tools, "zettel_create_record").call({ name: "notes", seat: "cc/session-7f3a" }, h.ctx),
    (err: Error) => {
      assert.equal(err.message, strangerSeatRefusal("zettel_create_record", "cc/session-7f3a"));
      return true;
    },
  );
  assert.equal(existsSync(join(h.held, "notes.zettel")), false, "a refused birth creates nothing");
  assert.deepEqual(keyFiles(h.keysRoot), [], "a refused stranger mints no key");
  assert.match(strangerSeatRefusal("zettel_append", "cc/x"), /confirm it with them, then zettel_introduce it/);
  assert.match(strangerSeatRefusal("zettel_append", "cc/x"), /Nothing was written\.$/);
});

test("a never-met seat's append and grant are refused with the record untouched; once introduced, the same write lands", async () => {
  const h = host();
  introduceSeat("cc/founder", "founds the fixture record", h.keysRoot);
  await toolNamed(h.tools, "zettel_create_record").call({ name: "notes", seat: "cc/founder", clear: true }, h.ctx);
  const dir = join(h.held, "notes.zettel");
  const before = readDir(dir).txns.length;

  await assert.rejects(
    toolNamed(h.tools, "zettel_append").call({ record: "notes", markdown: "hello", seat: "cc/stranger" }, h.ctx),
    new RegExp(strangerSeatRefusal("zettel_append", "cc/stranger").replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")),
  );
  await assert.rejects(
    toolNamed(h.tools, "zettel_grant").call({ record: "notes", seat: "cc/stranger", grantee: "cc/founder" }, h.ctx),
    /zettel_grant: cc\/stranger is a seat this host has not met/,
  );
  assert.equal(readDir(dir).txns.length, before, "a refused write lands nothing");
  assert.equal(hasKeyFor("cc/stranger", h.keysRoot), false, "a refused write mints no key");

  const receipt = JSON.parse(await toolNamed(h.tools, "zettel_introduce").call(
    { seat: "cc/stranger", purpose: "reviews the fixture" }, h.ctx,
  )) as { seat: string; purpose: string; introduced: string };
  assert.deepEqual(receipt, { seat: "cc/stranger", purpose: "reviews the fixture", introduced: "new" });
  assert.equal(hasKeyFor("cc/stranger", h.keysRoot), true, "introducing mints the key");

  // Introduced but not yet GRANTED: the write now passes the gate and reaches the record's own
  // door, which refuses on the grant -- the sentence changes from "not met" to "no granted key".
  await assert.rejects(
    toolNamed(h.tools, "zettel_append").call({ record: "notes", markdown: "hello", seat: "cc/stranger" }, h.ctx),
    /holds no granted key/,
  );
  await toolNamed(h.tools, "zettel_grant").call({ record: "notes", seat: "cc/founder", grantee: "cc/stranger" }, h.ctx);
  await toolNamed(h.tools, "zettel_append").call({ record: "notes", markdown: "hello", seat: "cc/stranger" }, h.ctx);
  assert.equal(readDir(dir).txns.length, before + 2, "grant + append landed");
});

// ROW 180: INTRODUCTION IS THE WHOLE PATH TO MET. In-app runners are retired, so being listed in
// a runners.json meets nobody. The pair below is the gate on that: the first proves introduction
// alone is a complete path (it has to be, or a brought agent could never write), the second proves
// a hire is no longer a path at all. `zettel_introduce` is excluded from this gate
// (`EXCLUDED_SEAT_TOOLS`) precisely so a stranger can always introduce itself, which is why
// narrowing the predicate locks nobody out.
test("an introduced seat is met with no runners.json at all", async () => {
  const h = host(null);
  assert.equal(existsSync(join(h.configDir, "runners.json")), false, "the fixture must hire nobody, by having no file");
  introduceSeat("cc/brought", "what I am for", h.keysRoot);
  await toolNamed(h.tools, "zettel_create_record").call({ name: "brought", seat: "cc/brought", clear: true }, h.ctx);
  const dir = join(h.held, "brought.zettel");
  assert.ok(existsSync(join(dir, "base.json")), "an introduced seat must be able to write without being hired");
  const before = readDir(dir).txns.length;
  await toolNamed(h.tools, "zettel_append").call({ record: "brought", markdown: "hello", seat: "cc/brought" }, h.ctx);
  assert.equal(readDir(dir).txns.length, before + 1, "and its later writes pass the gate too");
});

test("runners.json no longer meets a seat that never introduced itself", async () => {
  const h = host(["cc/hired"]);
  // Not vacuous: the fixture really wrote a runners.json that hires this exact seat, in the shape
  // the reader parses (a top-level array of entries) — before row 180 this seat wrote freely.
  const hired = JSON.parse(readFileSync(join(h.configDir, "runners.json"), "utf8")) as { seat: string }[];
  assert.deepEqual(hired.map((entry) => entry.seat), ["cc/hired"], "the fixture must really hire cc/hired");

  await assert.rejects(
    toolNamed(h.tools, "zettel_create_record").call({ name: "hired", seat: "cc/hired", clear: true }, h.ctx),
    (err: Error) => {
      assert.equal(err.message, strangerSeatRefusal("zettel_create_record", "cc/hired"),
        "being listed in runners.json must no longer substitute for introducing yourself");
      return true;
    },
  );
  assert.equal(existsSync(join(h.held, "hired.zettel")), false, "a refused birth creates nothing");
  assert.equal(hasKeyFor("cc/hired", h.keysRoot), false, "and mints no key");
});

test("a seat that already holds a key is never a stranger, a hired one is; a bare human seat is refused as the person's, not as a stranger", async () => {
  const h = host(["archivist/claude"]);
  keyFor("cc/veteran", h.keysRoot); // met before this slice existed: no introduction sidecar, just a key
  await toolNamed(h.tools, "zettel_create_record").call({ name: "a", seat: "cc/veteran", clear: true }, h.ctx);
  // The hire is no longer a path to met (row 180): only the key is, and archivist/claude holds none.
  await assert.rejects(
    toolNamed(h.tools, "zettel_create_record").call({ name: "c", seat: "archivist/claude", clear: true }, h.ctx),
    (err: Error) => { assert.equal(err.message, strangerSeatRefusal("zettel_create_record", "archivist/claude")); return true; },
  );
  assert.ok(existsSync(join(h.held, "a.zettel")));
  assert.equal(existsSync(join(h.held, "c.zettel")), false, "a hired seat's birth creates nothing");
  assert.equal(introductionOf("cc/veteran", h.keysRoot), null, "a key alone is enough; no sidecar is invented");
  // The person's seat has a door of its own (the browser's routes); through MCP it is refused by
  // the human rule -- never mistaken for a stranger, and nothing is born or minted.
  await assert.rejects(
    toolNamed(h.tools, "zettel_create_record").call({ name: "b", seat: "julian", clear: true }, h.ctx),
    (err: Error) => { assert.equal(err.message, humanSeatRefusal("zettel_create_record", "julian")); return true; },
  );
  assert.equal(existsSync(join(h.held, "b.zettel")), false);
  assert.equal(hasKeyFor("julian", h.keysRoot), false);
});

test("a host with no keystore, or one that opts out of meeting, gates nothing (every pre-existing fixture stands)", async () => {
  const bare = tmp("introduce-bare-");
  const tools = zettelTools(custodyHandlers(join(bare, "held")));
  await toolNamed(tools, "zettel_create_record").call({ name: "x", seat: "cc/anyone" }, ctxOver(join(bare, "held")));
  const keysRoot = join(bare, "keys");
  const ungated = zettelTools(custodyHandlers(join(bare, "held2"), { keysRoot }), { keysRoot });
  await toolNamed(ungated, "zettel_create_record").call({ name: "y", seat: "cc/anyone", clear: true }, ctxOver(join(bare, "held2")));
  assert.ok(existsSync(join(bare, "held2", "y.zettel")));
});

test("zettel_introduce refuses an empty or multi-line purpose and a bare human seat; re-introducing updates", async () => {
  const h = host();
  const introduce = toolNamed(h.tools, "zettel_introduce");
  await assert.rejects(introduce.call({ seat: "cc/x", purpose: "" }, h.ctx), /purpose is required/);
  await assert.rejects(introduce.call({ seat: "cc/x", purpose: "   " }, h.ctx), /purpose is one line/);
  await assert.rejects(introduce.call({ seat: "cc/x", purpose: "two\nlines" }, h.ctx), /purpose is one line/);
  await assert.rejects(introduce.call({ seat: "julian", purpose: "a person" }, h.ctx), /julian is a human seat/);
  assert.deepEqual(keyFiles(h.keysRoot), [], "every refusal above touched no disk");

  const first = JSON.parse(await introduce.call({ seat: "cc/x", purpose: "first purpose" }, h.ctx)) as { introduced: string };
  assert.equal(first.introduced, "new");
  const again = JSON.parse(await introduce.call({ seat: "cc/x", purpose: "  second purpose  " }, h.ctx)) as { introduced: string; purpose: string };
  assert.equal(again.introduced, "updated");
  assert.equal(again.purpose, "second purpose");
  assert.equal(introductionOf("cc/x", h.keysRoot)?.purpose, "second purpose");
  assert.deepEqual(listIntroductions(h.keysRoot).map((i) => `${i.seat}: ${i.purpose}`), ["cc/x: second purpose"]);
});

test("the introduction sidecar lives beside the key inside the keystore; a climbing seat is refused before any disk write", () => {
  const keysRoot = join(tmp("introduce-store-"), "keys");
  const done = introduceSeat("cc/perf", "webapp performance", keysRoot, 1_700_000_000_000);
  assert.equal(done.path, join(keysRoot, "cc", "perf.introduction.json"));
  assert.deepEqual(JSON.parse(readFileSync(done.path, "utf8")), { seat: "cc/perf", purpose: "webapp performance", introducedAt: 1_700_000_000_000 });
  assert.deepEqual(keyFiles(keysRoot), ["cc/perf.box.pem", "cc/perf.introduction.json", "cc/perf.pem"]);

  assert.throws(() => introduceSeat("cc/..", "climbs", keysRoot), /resolves outside it/);
  assert.deepEqual(keyFiles(keysRoot), ["cc/perf.box.pem", "cc/perf.introduction.json", "cc/perf.pem"], "the refusal wrote nothing");
});

test("zettel_introduce is a documented seat-tool exclusion: its seat is the caller's own, but it takes no record", () => {
  assert.match(EXCLUDED_SEAT_TOOLS["zettel_introduce"] ?? "", /no record/);
  const description = toolNamed(zettelTools(null), "zettel_introduce").description;
  assert.match(description, /confirm/i);
  assert.match(description, /namespace\/purpose/);
});

// THE SEATS THIS HOST HAS MET are the introductions, and nothing else. This used to be read
// through `zettel staff`'s listing, which composed the introductions with the runners.json
// entries and subtracted the hired from the met. The verb is retired (board row 180) and the
// listing goes with it, so the assertion is made where the fact now lives: the introduction
// store. `archivist/claude` is hired in this fixture and appears nowhere — being listed in a
// runners.json has met nobody since the stranger gate lost that branch.
test("the seats this host has met are its introductions, with their purpose — a runners.json entry is not one", () => {
  const h = host(["archivist/claude"]);
  introduceSeat("cc/perf", "webapp performance", h.keysRoot);
  assert.deepEqual(listIntroductions(h.keysRoot).map((i) => `${i.seat} — ${i.purpose}`), ["cc/perf — webapp performance"]);
});

// THE LIVE WIRING. `zettelTools` gates only when the host hands it `meet`; a gate the serve verb
// forgot to wire would be decorative. So the refusal is proven over the wire, against `cmdServe`.
test("zettel serve wires the gate: a stranger's first write over MCP is refused by name", { timeout: 30_000 }, async () => {
  const base = tmp("introduce-serve-");
  const root = join(base, "root");
  mkdirSync(root, { recursive: true });
  const configDir = join(base, "config");
  assert.equal(addRoot(root, { configDir }).kind, "added");
  const staticDir = join(base, "static");
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>newsprint</title>");
  const { origin, stop } = await cmdServe({
    configDir, stateDir: join(base, "state"), staticDir,
    heldRoot: join(base, "held"), keysRoot: join(base, "keys"), syncRoot: join(base, "sync"),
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
    const refused = await call("zettel_create_record", { name: "served", seat: "cc/session-7f3a", clear: true });
    assert.equal(refused.isError, true);
    assert.equal(refused.text, strangerSeatRefusal("zettel_create_record", "cc/session-7f3a"));
    const introduced = await call("zettel_introduce", { seat: "cc/session-7f3a", purpose: "the served fixture" });
    assert.equal(introduced.isError, false, introduced.text);
    const born = await call("zettel_create_record", { name: "served", seat: "cc/session-7f3a", clear: true });
    assert.equal(born.isError, false, born.text);
  } finally {
    await stop();
  }
});
