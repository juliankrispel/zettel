import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matchRunner, readRunnersChecked, runnersPath, type RunnerEntry } from "../src/runners-config.ts";

const E = (prefix: string, url: string): RunnerEntry => ({ prefix, url });

test("matchRunner: whole-segment match only — cc/ does not match ccleaner/bot", () => {
  const rs = [E("cc/", "http://a"), E("agent/x", "http://b")];
  assert.equal(matchRunner("cc/foo", rs)?.url, "http://a");
  assert.equal(matchRunner("ccleaner/bot", rs), null);   // NOT a prefix at a segment boundary
  assert.equal(matchRunner("agent/xyz", rs), null);      // agent/x must not match agent/xyz
  assert.equal(matchRunner("agent/x", rs)?.url, "http://b");
});

test("matchRunner: bare 'cc' and 'cc/' mean the same namespace; longest wins", () => {
  assert.equal(matchRunner("cc/foo", [E("cc", "http://bare")])?.url, "http://bare");
  const rs = [E("cc/", "http://short"), E("cc/team/", "http://long")];
  assert.equal(matchRunner("cc/team/bot", rs)?.url, "http://long");   // longest matching prefix
  assert.equal(matchRunner("cc/solo", rs)?.url, "http://short");
});

test("matchRunner: no match returns null", () => {
  assert.equal(matchRunner("nik/agent", [E("cc/", "http://a")]), null);
});

const tmpCfg = (): string => mkdtempSync(join(tmpdir(), "runners-cfg-"));

test("readRunnersChecked: absent file is ok with no entries", () => {
  const r = readRunnersChecked({ configDir: tmpCfg() });
  assert.deepEqual(r, { kind: "ok", entries: [] });
});

test("readRunnersChecked: malformed JSON is unreadable (names the path)", () => {
  const dir = tmpCfg();
  writeFileSync(runnersPath({ configDir: dir }), "{not json");
  const r = readRunnersChecked({ configDir: dir });
  assert.equal(r.kind, "unreadable");
});

test("readRunnersChecked: a bad entry is unreadable", () => {
  const dir = tmpCfg();
  writeFileSync(runnersPath({ configDir: dir }), JSON.stringify([{ prefix: "cc/" }]));
  assert.equal(readRunnersChecked({ configDir: dir }).kind, "unreadable");
});

test("readRunnersChecked: a non-ENOENT read error (runners.json is a directory) fails loudly, not silently ok", () => {
  const dir = tmpCfg();
  // EISDIR is a portable way to trigger a non-ENOENT readFileSync error without chmod.
  mkdirSync(runnersPath({ configDir: dir }));
  const r = readRunnersChecked({ configDir: dir });
  assert.equal(r.kind, "unreadable");
});
