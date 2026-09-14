// HIRING, AS THE DISK SEES IT. Every test here writes to a real temp config directory and reads
// the result back through `readRunnersChecked` — the only reader `runners.json` ever has.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRunnersChecked, runnersPath } from "../src/runners-config.ts";
import { performHire, staffListing } from "../src/staff-verb.ts";

const HELD = "/Users/someone/.local/share/zettel/held";
const DOOR = "http://127.0.0.1:9388/.well-known/zettel/mcp";

/** A temp config directory, and a temp directory holding a fake runner executable. */
const scene = () => {
  const configDir = mkdtempSync(join(tmpdir(), "staff-verb-cfg-"));
  const binDir = mkdtempSync(join(tmpdir(), "staff-verb-bin-"));
  writeFileSync(join(binDir, "claude"), "#!/bin/sh\n", { mode: 0o755 });
  return { configDir, binDir, dirs: [binDir], heldRoot: HELD, mcpDoor: DOOR };
};

const hire = (name: string, s: ReturnType<typeof scene>, over: Record<string, unknown> = {}) =>
  performHire(name, "claude", { configDir: s.configDir, heldRoot: s.heldRoot, mcpDoor: s.mcpDoor, dirs: s.dirs, ...over });

test("a hire writes an entry the host can actually read", () => {
  const s = scene();
  const result = hire("Archivist", s);
  assert.equal(result.kind, "hired", result.kind === "refused" ? result.reason : "");
  assert.equal(result.kind === "hired" ? result.seat : "", "archivist/claude");

  const read = readRunnersChecked({ configDir: s.configDir });
  assert.equal(read.kind, "ok", read.kind === "unreadable" ? read.reason : "");
  assert.deepEqual(read.kind === "ok" ? read.entries.map((e) => e.seat) : [], ["archivist/claude"]);
});

test("a second hire keeps the first — the file is appended, never replaced", () => {
  const s = scene();
  hire("Archivist", s);
  const second = hire("Editor", s);
  assert.equal(second.kind, "hired", second.kind === "refused" ? second.reason : "");
  const read = readRunnersChecked({ configDir: s.configDir });
  assert.deepEqual(read.kind === "ok" ? read.entries.map((e) => e.seat) : [],
    ["archivist/claude", "editor/claude"]);
});

test("hiring the same name twice refuses by name rather than making a duplicate", () => {
  const s = scene();
  hire("Archivist", s);
  const again = hire("Archivist", s);
  assert.equal(again.kind, "refused");
  assert.match(again.kind === "refused" ? again.reason : "", /archivist\/claude already works here/);
  // The refusal must leave the file exactly as it was: a duplicate seat makes the WHOLE file
  // unreadable (readRunnersChecked rejects duplicates), which would take the first staff down too.
  const read = readRunnersChecked({ configDir: s.configDir });
  assert.equal(read.kind, "ok", read.kind === "unreadable" ? read.reason : "");
  assert.equal(read.kind === "ok" ? read.entries.length : 0, 1);
});

// A file this door cannot parse holds entries somebody wrote by hand. Appending to a misparse
// would drop them silently, which is the one outcome worse than refusing to hire.
test("an unreadable runners.json is refused, not rewritten", () => {
  const s = scene();
  writeFileSync(runnersPath({ configDir: s.configDir }), "{ not json");
  const result = hire("Archivist", s);
  assert.equal(result.kind, "refused");
  assert.match(result.kind === "refused" ? result.reason : "", /not valid JSON/);
  assert.equal(readFileSync(runnersPath({ configDir: s.configDir }), "utf8"), "{ not json");
});

test("hiring a runner this machine does not have refuses by name", () => {
  const s = scene();
  const result = hire("Archivist", s, { dirs: [] });
  assert.equal(result.kind, "refused");
  assert.match(result.kind === "refused" ? result.reason : "", /Claude Code is not installed/);
});

test("hiring a runner this door cannot configure refuses with what to do instead", () => {
  const s = scene();
  const result = performHire("Archivist", "codex",
    { configDir: s.configDir, heldRoot: s.heldRoot, mcpDoor: s.mcpDoor, dirs: s.dirs });
  assert.equal(result.kind, "refused");
  assert.match(result.kind === "refused" ? result.reason : "", /zettel attend/);
});

test("a name with no mintable seat in it refuses and quotes the grammar", () => {
  const s = scene();
  const result = hire("   ", s);
  assert.equal(result.kind, "refused");
  assert.match(result.kind === "refused" ? result.reason : "", /one or two lowercase segments/);
});

test("the MCP config is written once and never overwritten afterwards", () => {
  const s = scene();
  const first = hire("Archivist", s);
  assert.equal(first.kind === "hired" ? first.mcpConfigWritten : false, true);
  const path = first.kind === "hired" ? first.mcpConfigPath : "";
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
    mcpServers: { zettel: { type: "http", url: DOOR } },
  });

  // A person may have edited this file. Hiring a colleague is no reason to discard that.
  writeFileSync(path, JSON.stringify({ mcpServers: { zettel: { type: "http", url: "http://elsewhere/mcp" } } }));
  const second = hire("Editor", s);
  assert.equal(second.kind === "hired" ? second.mcpConfigWritten : true, false);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).mcpServers.zettel.url, "http://elsewhere/mcp");
});

test("the runner is pointed at the MCP config this verb wrote", () => {
  const s = scene();
  const result = hire("Archivist", s);
  const entry = result.kind === "hired" ? result.entry : null!;
  assert.equal(entry.argv[entry.argv.indexOf("--mcp-config") + 1],
    result.kind === "hired" ? result.mcpConfigPath : "");
});

// Row 113 gives notebook creation two homes — at hire, and create-if-absent at the supervisor's
// cold start. Because the second exists, a notebook this verb cannot mint is reported, not fatal.
test("the notebook is minted for the new seat when custody can", () => {
  const s = scene();
  const asked: string[] = [];
  const result = hire("Archivist", s, {
    notebook: (seat: string) => { asked.push(seat); return { kind: "ready", name: `${seat} notebook`, created: true }; },
  });
  assert.deepEqual(asked, ["archivist/claude"]);
  assert.deepEqual(result.kind === "hired" ? result.notebook : null,
    { kind: "ready", name: "archivist/claude notebook", created: true });
});

test("a notebook that could not be minted is reported, and the hire still stands", () => {
  const s = scene();
  const result = hire("Archivist", s, {
    notebook: () => ({ kind: "refused", reason: "this host holds no custody" }),
  });
  assert.equal(result.kind, "hired", "a staff with no notebook still answers; the supervisor mints one later");
  assert.deepEqual(result.kind === "hired" ? result.notebook : null,
    { kind: "refused", reason: "this host holds no custody" });
  assert.equal(readRunnersChecked({ configDir: s.configDir }).kind, "ok");
});

test("nothing is written when the hire is refused before it starts", () => {
  const s = scene();
  const result = hire("Archivist", s, { dirs: [] });
  assert.equal(result.kind, "refused");
  assert.equal(readRunnersChecked({ configDir: s.configDir }).kind === "ok"
    ? readRunnersChecked({ configDir: s.configDir }).kind === "ok" : false, true);
  const read = readRunnersChecked({ configDir: s.configDir });
  assert.deepEqual(read.kind === "ok" ? read.entries : null, [], "the refused hire left a file behind");
});

// ---- the listing --------------------------------------------------------------------------

test("staff lists who works here and which runners the machine has", () => {
  const s = scene();
  hire("Archivist", s);
  const listing = staffListing({ configDir: s.configDir, dirs: s.dirs });
  assert.ok(!("kind" in listing));
  if ("kind" in listing) return;
  assert.deepEqual(listing.seats, ["archivist/claude"]);
  assert.deepEqual(listing.runners.map((r) => [r.kind, r.found.kind]),
    [["claude", "found"], ["codex", "not-installed"]]);
});

test("the listing refuses when the file cannot be read, rather than reporting nobody", () => {
  const s = scene();
  writeFileSync(runnersPath({ configDir: s.configDir }), "[");
  const listing = staffListing({ configDir: s.configDir, dirs: s.dirs });
  assert.ok("kind" in listing && listing.kind === "refused");
});

test("a config directory that does not exist yet reports nobody, and hiring creates it", () => {
  const binDir = mkdtempSync(join(tmpdir(), "staff-verb-bin-"));
  writeFileSync(join(binDir, "claude"), "#!/bin/sh\n", { mode: 0o755 });
  const configDir = join(mkdtempSync(join(tmpdir(), "staff-verb-fresh-")), "zettel");
  const listing = staffListing({ configDir, dirs: [binDir] });
  assert.deepEqual("kind" in listing ? null : listing.seats, []);
  const result = performHire("Archivist", "claude", { configDir, heldRoot: HELD, mcpDoor: DOOR, dirs: [binDir] });
  assert.equal(result.kind, "hired", result.kind === "refused" ? result.reason : "");
  assert.equal(readRunnersChecked({ configDir }).kind, "ok");
});

test("an unwritable config directory surfaces the failure rather than reporting a hire", () => {
  const s = scene();
  chmodSync(s.configDir, 0o500);
  try {
    assert.throws(() => hire("Archivist", s), /EACCES|EPERM/);
  } finally {
    chmodSync(s.configDir, 0o700);
  }
});
