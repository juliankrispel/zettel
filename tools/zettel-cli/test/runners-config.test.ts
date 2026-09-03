import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_RESUME_WITHIN_MS, matchRunner, readRunnersChecked, runnersPath, type RunnerEntry,
} from "../src/runners-config.ts";

const tmpCfg = (): string => mkdtempSync(join(tmpdir(), "runners-cfg-"));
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
  assert.deepEqual(r.entries[0], { ...entry(), resumeWithinMs: DEFAULT_RESUME_WITHIN_MS });
  assert.equal(matchRunner("cc/foo", r.entries)?.seat, "cc/foo");
  assert.equal(matchRunner("cc/foo/subseat", r.entries), null, "a runner backs one exact seat, never a prefix");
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
  ["shell executable", entry({ argv: ["/bin/sh", "-c", "{prompt}"] })],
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
