import { after, test } from "node:test";
import { tmpDirFactory } from "../../../scripts/test-tmp-dir.ts";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_RESUME_WITHIN_MS, matchRunner, readRunnersChecked, runnersPath, type RunnerEntry,
} from "../src/runners-config.ts";

const tmpCfg = tmpDirFactory(after, "runners-cfg-");
const entry = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  seat: "cc/foo",
  argv: ["/usr/local/bin/claude", "-p", "{prompt}"],
  timeoutMs: 120_000,
  machine: { repos: ["/workspace/zettel"], egress: "none" },
  ...over,
});
const write = (rows: readonly unknown[]): string => {
  const dir = tmpCfg();
  writeFileSync(runnersPath({ configDir: dir }), JSON.stringify(rows));
  return dir;
};

test("readRunnersChecked: exact-seat argv entry parses with the 30-minute resume default", () => {
  const r = readRunnersChecked({ configDir: write([entry()]) });
  assert.equal(r.kind, "ok");
  if (r.kind !== "ok") return;
  assert.deepEqual(r.entries[0], {
    ...entry(), sessionIdField: "session_id", resumeWithinMs: DEFAULT_RESUME_WITHIN_MS,
  });
  assert.equal("resumeArgv" in r.entries[0]!, false, "omitting resumeArgv declares cold-only starts");
  assert.equal(matchRunner("cc/foo", r.entries)?.seat, "cc/foo");
  assert.equal(matchRunner("cc/foo/subseat", r.entries), null, "a runner backs one exact seat, never a prefix");
});

test("readRunnersChecked: declared session field and full resume argv are retained", () => {
  const resumeArgv = ["/usr/local/bin/codex", "exec", "resume", "--json", "{session}", "{prompt}"];
  const r = readRunnersChecked({ configDir: write([entry({ sessionIdField: "thread_id", resumeArgv })]) });
  assert.equal(r.kind, "ok");
  if (r.kind !== "ok") return;
  assert.equal(r.entries[0]!.sessionIdField, "thread_id");
  assert.deepEqual(r.entries[0]!.resumeArgv, resumeArgv);
});

test("readRunnersChecked: explicit resume window is retained", () => {
  const r = readRunnersChecked({ configDir: write([entry({ resumeWithinMs: 60_000 })]) });
  assert.equal(r.kind, "ok");
  if (r.kind === "ok") assert.equal(r.entries[0]!.resumeWithinMs, 60_000);
});

test("readRunnersChecked: duplicate seats refuse the whole file", () => {
  assert.equal(readRunnersChecked({ configDir: write([entry(), entry()]) }).kind, "unreadable");
});

for (const [name, bad] of [
  ["unmintable seat", entry({ seat: "CC/Foo" })],
  ["relative executable", entry({ argv: ["claude", "-p", "{prompt}"] })],
  ["missing prompt", entry({ argv: ["/usr/local/bin/claude", "-p"] })],
  ["two prompts", entry({ argv: ["/usr/local/bin/claude", "{prompt}", "{prompt}"] })],
  ["embedded prompt", entry({ argv: ["/usr/local/bin/claude", "answer {prompt}"] })],
  ["configured resume", entry({ argv: ["/usr/local/bin/claude", "--resume", "old", "{prompt}"] })],
  ["invalid command", entry({ command: { name: "claude;bad", shell: "/bin/zsh" } })],
  ["shell executable", entry({ argv: ["/bin/sh", "-c", "{prompt}"] })],
  ["empty session id field", entry({ sessionIdField: "" })],
  ["non-string session id field", entry({ sessionIdField: 1 })],
  ["empty resume argv", entry({ resumeArgv: [] })],
  ["relative resume executable", entry({ resumeArgv: ["codex", "{session}", "{prompt}"] })],
  ["shell resume executable", entry({ resumeArgv: ["/bin/sh", "{session}", "{prompt}"] })],
  ["missing resume session", entry({ resumeArgv: ["/usr/local/bin/claude", "{prompt}"] })],
  ["two resume sessions", entry({ resumeArgv: ["/usr/local/bin/claude", "{session}", "{session}", "{prompt}"] })],
  ["missing resume prompt", entry({ resumeArgv: ["/usr/local/bin/claude", "{session}"] })],
  ["two resume prompts", entry({ resumeArgv: ["/usr/local/bin/claude", "{session}", "{prompt}", "{prompt}"] })],
  ["embedded resume token", entry({ resumeArgv: ["/usr/local/bin/claude", "id={session}", "{prompt}"] })],
  ["empty resume argument", entry({ resumeArgv: ["/usr/local/bin/claude", "", "{session}", "{prompt}"] })],
  ["NUL resume argument", entry({ resumeArgv: ["/usr/local/bin/claude", "\0", "{session}", "{prompt}"] })],
  ["zero timeout", entry({ timeoutMs: 0 })],
  ["bad resume window", entry({ resumeWithinMs: 1.5 })],
  ["relative repo", entry({ machine: { repos: ["relative/repo"], egress: "none" } })],
  ["unknown egress", entry({ machine: { repos: [], egress: "sometimes" } })],
] as const) {
  test(`readRunnersChecked: ${name} refuses the whole file`, () => {
    assert.equal(readRunnersChecked({ configDir: write([bad]) }).kind, "unreadable");
  });
}

test("readRunnersChecked: absent file is ok with no entries", () => {
  assert.deepEqual(readRunnersChecked({ configDir: tmpCfg() }), { kind: "ok", entries: [] });
});

test("readRunnersChecked: malformed JSON is unreadable", () => {
  const dir = tmpCfg();
  writeFileSync(runnersPath({ configDir: dir }), "{not json");
  assert.equal(readRunnersChecked({ configDir: dir }).kind, "unreadable");
});

test("readRunnersChecked: a non-ENOENT read error is unreadable", () => {
  const dir = tmpCfg();
  mkdirSync(runnersPath({ configDir: dir }));
  assert.equal(readRunnersChecked({ configDir: dir }).kind, "unreadable");
});

test("matchRunner: no exact match returns null", () => {
  const runner = entry() as unknown as RunnerEntry;
  assert.equal(matchRunner("nik/bot", [runner]), null);
});

// ---- env: the account a runner answers from (2026-09-14) -----------------------------------

test("readRunnersChecked: an env block of strings is retained, verbatim", () => {
  const r = readRunnersChecked({ configDir: write([entry({ env: { CLAUDE_CONFIG_DIR: "/Users/someone/.claude-work" } })]) });
  assert.equal(r.kind, "ok", r.kind === "unreadable" ? r.reason : "");
  if (r.kind !== "ok") return;
  assert.deepEqual(r.entries[0]!.env, { CLAUDE_CONFIG_DIR: "/Users/someone/.claude-work" });
});

test("readRunnersChecked: an entry without env carries no env key, byte-identical to before", () => {
  const r = readRunnersChecked({ configDir: write([entry()]) });
  assert.equal(r.kind, "ok");
  if (r.kind !== "ok") return;
  assert.equal("env" in r.entries[0]!, false);
});

test("readRunnersChecked: an env whose values are not all strings refuses the whole file, naming the path", () => {
  const dir = write([entry({ env: { CLAUDE_CONFIG_DIR: 42 } })]);
  const r = readRunnersChecked({ configDir: dir });
  assert.equal(r.kind, "unreadable");
  assert.match(r.kind === "unreadable" ? r.reason : "", /invalid runner entry/);
  assert.match(r.kind === "unreadable" ? r.reason : "", new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  const arr = readRunnersChecked({ configDir: write([entry({ env: ["CLAUDE_CONFIG_DIR=/x"] })]) });
  assert.equal(arr.kind, "unreadable", "an array is not a map");
  const empty = readRunnersChecked({ configDir: write([entry({ env: { "": "/x" } })]) });
  assert.equal(empty.kind, "unreadable", "an empty variable name is not a variable");
});
