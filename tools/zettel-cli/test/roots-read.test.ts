import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRoots, readRootsChecked, rootsPath } from "../src/roots.ts";

// ABSENT, EMPTY AND CORRUPT ARE THREE STATES, NOT ONE.
//
// `readRoots` folds all three to `[]`, which is right for a CLI verb ("one bad byte must not make
// every verb refuse") and wrong for a server that would build an empty shelf out of a half-saved
// file and answer 404 to every document while reporting success.

const sandbox = (): { configDir: string } => ({
  configDir: mkdtempSync(join(tmpdir(), "roots-read-")),
});

test("no file at all is no roots configured -- ok, not unreadable", () => {
  const opts = sandbox();
  const read = readRootsChecked(opts);
  assert.equal(read.kind, "ok");
  assert.deepEqual(read.kind === "ok" ? [...read.roots] : null, []);
});

test("an empty array is a REAL answer -- ok with no roots, never unreadable", () => {
  const opts = sandbox();
  writeFileSync(rootsPath(opts), "[]\n");
  const read = readRootsChecked(opts);
  assert.equal(read.kind, "ok", "'no roots configured' is an ordinary first-run state");
  assert.deepEqual(read.kind === "ok" ? [...read.roots] : null, []);
});

test("a stored list reads back", () => {
  const opts = sandbox();
  writeFileSync(rootsPath(opts), JSON.stringify(["/a", "/b"]));
  const read = readRootsChecked(opts);
  assert.equal(read.kind, "ok");
  assert.deepEqual(read.kind === "ok" ? [...read.roots] : null, ["/a", "/b"]);
});

test("a half-saved file is UNREADABLE, and the reason names the file", () => {
  const opts = sandbox();
  writeFileSync(rootsPath(opts), '["/a", "/b"');
  const read = readRootsChecked(opts);
  assert.equal(read.kind, "unreadable", "a truncated write must not read as 'no roots'");
  assert.match(read.kind === "unreadable" ? read.reason : "", /roots\.json/u);
});

test("valid JSON of the wrong shape is unreadable, not empty", () => {
  const opts = sandbox();
  writeFileSync(rootsPath(opts), JSON.stringify({ roots: ["/a"] }));
  const read = readRootsChecked(opts);
  assert.equal(read.kind, "unreadable");
});

test("readRoots still degrades to [] for every unreadable case -- the CLI contract is unchanged", () => {
  const opts = sandbox();
  writeFileSync(rootsPath(opts), "{ not json at all");
  assert.deepEqual([...readRoots(opts)], []);
});
