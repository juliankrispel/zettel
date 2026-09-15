// HIRING, AS THE DISK SEES IT. Every test here writes to a real temp config directory and reads
// the result back through `readRunnersChecked` — the only reader `runners.json` ever has.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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

// ---- the account a staff answers from (2026-09-14) --------------------------------------------

/** A temp home with a default account and a `work` one, as `discoverAccounts` sees them. */
const homeWithAccounts = () => {
  const home = mkdtempSync(join(tmpdir(), "staff-verb-home-"));
  for (const dir of [".claude", ".claude-work"]) {
    mkdirSync(join(home, dir));
    writeFileSync(join(home, dir, ".claude.json"), "{}");
  }
  return home;
};

test("a hire with --account writes the env block; the argv is the same as a default hire", () => {
  const s = scene();
  const home = homeWithAccounts();
  const plain = hire("Archivist", s, { home, env: {} });
  const work = hire("Editor", s, { home, env: {}, account: "work" });
  assert.equal(work.kind, "hired", work.kind === "refused" ? work.reason : "");
  const read = readRunnersChecked({ configDir: s.configDir });
  assert.equal(read.kind, "ok", read.kind === "unreadable" ? read.reason : "");
  if (read.kind !== "ok" || plain.kind !== "hired" || work.kind !== "hired") return;
  const [a, e] = read.entries;
  assert.equal("env" in a!, false);
  assert.deepEqual(e!.env, { CLAUDE_CONFIG_DIR: join(home, ".claude-work") });
  assert.deepEqual(e!.argv.slice(1), a!.argv.slice(1), "the account never edits argv");
  assert.equal(work.account?.label, "work");
});

test("a hire naming an account this machine does not have refuses by name, and writes nothing", () => {
  const s = scene();
  const result = hire("Archivist", s, { home: homeWithAccounts(), env: {}, account: "play" });
  assert.equal(result.kind, "refused");
  assert.match(result.kind === "refused" ? result.reason : "", /no account named "play"/);
  assert.match(result.kind === "refused" ? result.reason : "", /default, work/);
  assert.deepEqual(readRunnersChecked({ configDir: s.configDir }), { kind: "ok", entries: [] });
});

test("the listing names the accounts this machine has, and which one each staff answers from", () => {
  const s = scene();
  const home = homeWithAccounts();
  hire("Archivist", s, { home, env: {} });
  hire("Editor", s, { home, env: {}, account: "work" });
  const listing = staffListing({ configDir: s.configDir, dirs: s.dirs, home, env: {} });
  assert.ok(!("kind" in listing));
  if ("kind" in listing) return;
  assert.deepEqual(listing.accounts.map((a) => a.label), ["default", "work"]);
  assert.deepEqual(listing.hired, [
    { seat: "archivist/claude", account: "default" },
    { seat: "editor/claude", account: "work" },
  ]);
});


test("a shell function can be hired, survives config reading, and missing commands write nothing", { skip: !existsSync("/bin/zsh") }, () => {
  const s = scene();
  const home = mkdtempSync(join(tmpdir(), "staff-command-shell-"));
  writeFileSync(join(home, ".zshrc"), 'claude-work() { printf "Test (Claude Code)\\n"; }\n');
  writeFileSync(join(home, ".zshrc"), readFileSync(join(home, ".zshrc"), "utf8") + 'restricted-claude() { echo "Wrong working folder" >&2; return 1; }\n');
  const env = { ...process.env, SHELL: "/bin/zsh", ZDOTDIR: home };
  const result = hire("Editor", s, { command: "claude-work", env, heldRoot: home, seat: "cc/perf" });
  assert.equal(result.kind, "hired", result.kind === "refused" ? result.reason : "");
  const read = readRunnersChecked({ configDir: s.configDir });
  assert.equal(read.kind, "ok");
  if (read.kind === "ok") {
    assert.equal(read.entries[0]!.seat, "cc/perf");
    assert.deepEqual(read.entries[0]!.command, { name: "claude-work", shell: "/bin/zsh" });
    assert.equal(read.entries[0]!.argv[0], "claude-work");
    assert.equal(read.entries[0]!.resumeArgv![0], "claude-work");
  }
  for (const command of ["colophon-command-does-not-exist", "claude; echo bad", "restricted-claude"]) {
    const fresh = scene();
    assert.equal(hire("Editor", fresh, { command, env, heldRoot: home }).kind, "refused");
    assert.equal(existsSync(runnersPath({ configDir: fresh.configDir })), false);
  }
});

test("staffing an exact seat preserves attribution and refuses malformed or human seats before writing", () => {
  const s = scene();
  const result = hire("Advisor", s, { seat: "cc/perf" });
  assert.equal(result.kind, "hired");
  assert.equal(result.kind === "hired" && result.seat, "cc/perf");
  const saved = readFileSync(runnersPath(s), "utf8");
  assert.deepEqual(JSON.parse(saved).map((entry: { seat: string }) => entry.seat), ["cc/perf"]);
  for (const seat of ["julian", "CC/Perf", "cc/perf ", "cc/../../evil", "cc/perf"]) {
    assert.equal(hire("Advisor", s, { seat }).kind, "refused", seat);
    assert.equal(readFileSync(runnersPath(s), "utf8"), saved);
  }
});
