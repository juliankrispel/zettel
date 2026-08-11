import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-scoped-read-"));
const RECORD = join(ROOT, "record.zettel");
const ENV = { ...process.env, ZETTEL_AGENT: "agent/scoped-test", XDG_CONFIG_HOME: join(ROOT, "config") };

const run = (args: string[]): string => execFileSync(
  "node", ["--import", TSX_LOADER, CLI_ENTRY, ...args],
  { cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
);
const capture = (args: string[]) => {
  const result = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], { cwd: ROOT, env: ENV, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
};
const handleBeside = (text: string): string => {
  const line = run(["read", RECORD, "--handles"]).split("\n").find((candidate) => candidate.includes(text));
  assert.ok(line, `missing handle beside ${text}`);
  return line!.trim().split(/\s+/)[0]!;
};

run(["init", RECORD]);
run(["append", RECORD, "alpha paragraph\n\n```txt\nfirst line\nsecond line\n```\n\nomega paragraph"]);
const alpha = handleBeside("alpha paragraph");
const code = handleBeside("first line");
const omega = handleBeside("omega paragraph");
const thread = run(["comment", RECORD, alpha, "A scoped conversation."]).match(/thread (\S+)/)![1]!;
run(["reply", RECORD, thread, "The second turn."]);
const reply = run(["read", RECORD, "--comments"]).match(/The second turn\..*reply=(\S+)/)![1]!;
const deadThread = run(["comment", RECORD, omega, "A temporary thread."]).match(/thread (\S+)/)![1]!;
run(["retract", RECORD, deadThread]);

test("read --block --context counts logical blocks around multiline code", () => {
  const out = run(["read", RECORD, "--block", code, "--context", "1"]);
  const handles = out.match(/^\d+\.[A-Za-z0-9_-]+/gm) ?? [];
  assert.deepEqual(handles, [alpha, code, omega]);
  assert.match(out, /first line\n\s+second line/);
  assert.match(out, new RegExp(`${omega}\\s+omega paragraph`));
});

test("read --block defaults to the named block only and prints its handle", () => {
  const out = run(["read", RECORD, "--block", alpha]);
  assert.match(out, new RegExp(`^${alpha}\\s+alpha paragraph\\n?$`));
  assert.doesNotMatch(out, /omega paragraph/);
});

test("read --thread accepts labeled and bare thread/reply handles", () => {
  const targets = [`thread=${thread}`, thread, `reply=${reply}`, reply];
  for (const target of targets) {
    const out = run(["read", RECORD, "--thread", target]);
    assert.match(out, new RegExp(`thread=${thread}`));
    assert.match(out, /A scoped conversation/);
    assert.match(out, /The second turn/);
    assert.doesNotMatch(out, /alpha paragraph\n/);
  }
});

test("scoped reads diagnose wrong namespaces and refuse dead threads", () => {
  const wrong = capture(["read", RECORD, "--thread", alpha]);
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /names a BLOCK/);

  const dead = capture(["read", RECORD, "--thread", `thread=${deadThread}`]);
  assert.notEqual(dead.status, 0);
  // `read --thread` now diagnoses through the shared resolver (src/handles.ts), whose
  // not-found wording is "no THREAD or REPLY <handle> in this record" rather than the bespoke
  // "thread handle not found" this test used to pin.
  assert.match(dead.stderr, /no THREAD or REPLY .* in this record/);
});

test("read --handles --json emits one independent object per logical block", () => {
  const rows = run(["read", RECORD, "--handles", "--json"]).trim().split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const codeRow = rows.find((row) => row["handle"] === code);
  assert.deepEqual(codeRow, {
    handle: code,
    kind: "block",
    blockType: "code",
    text: "first line\nsecond line",
    author: "agent/scoped-test",
    reading: codeRow?.["reading"],
  });
  assert.match(String(codeRow?.["reading"]), /^r1:\d+:[a-f0-9]{64}$/);
  assert.equal(rows.filter((row) => row["handle"] === code).length, 1);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row), ["handle", "kind", "blockType", "text", "author", "reading"]);
  }
});

test("invalid context and incompatible scoped/JSON mixtures refuse", () => {
  const cases = [
    ["read", RECORD, "--context", "1"],
    ["read", RECORD, "--block", code, "--context", "-1"],
    ["read", RECORD, "--block", code, "--context", "many"],
    ["read", RECORD, "--block", code, "--thread", thread],
    ["read", RECORD, "--json"],
    ["read", RECORD, "--handles", "--json", "--comments"],
    ["read", RECORD, "--handles", "--json", "--markdown"],
    ["read", RECORD, "--handles", "--json", "--block", code],
  ];
  for (const args of cases) {
    const result = capture(args);
    assert.notEqual(result.status, 0, `${args.join(" ")} must refuse`);
  }
});
