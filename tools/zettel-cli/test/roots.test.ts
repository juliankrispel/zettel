import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addRoot, readRoots, removeRoot, rootIsLive, rootsPath } from "../src/roots.ts";

// Every test injects its own configDir, so no run touches the developer's real ~/.config/zettel.
const sandbox = (): { configDir: string } => ({ configDir: mkdtempSync(join(tmpdir(), "roots-cfg-")) });
const dir = (...parts: string[]): string => {
  const p = join(realpathSync(mkdtempSync(join(tmpdir(), "roots-"))), ...parts);
  mkdirSync(p, { recursive: true });
  return p;
};

test("no config is no roots, not an error", () => {
  assert.deepEqual(readRoots(sandbox()), []);
});

test("a root is stored, and stored realpathed", () => {
  const opts = sandbox();
  const folder = dir("notes");
  const out = addRoot(folder, opts);
  assert.equal(out.kind, "added");
  assert.deepEqual(readRoots(opts), [realpathSync(folder)]);
});

test("roots are kept sorted, so the file does not churn on order alone", () => {
  const opts = sandbox();
  const b = dir("b"); const a = dir("a");
  addRoot(b, opts); addRoot(a, opts);
  assert.deepEqual([...readRoots(opts)], [...readRoots(opts)].sort());
});

test("adding the same folder twice is 'already', not a duplicate", () => {
  const opts = sandbox();
  const folder = dir("notes");
  addRoot(folder, opts);
  assert.equal(addRoot(folder, opts).kind, "already");
  assert.equal(readRoots(opts).length, 1);
});

test("a root INSIDE an existing root is refused, naming the one that covers it", () => {
  // Overlap is refused in both directions because the shelf would walk the same tree twice and
  // every name would be derived from a set that happened to be right. Worse, removing the outer
  // root later would silently RENAME the documents under the inner one.
  const opts = sandbox();
  const outer = dir("work");
  const inner = join(outer, "notes");
  mkdirSync(inner, { recursive: true });
  addRoot(outer, opts);
  const out = addRoot(inner, opts);
  assert.equal(out.kind, "covered");
  assert.equal(out.kind === "covered" ? out.by : "", realpathSync(outer));
  assert.deepEqual(readRoots(opts), [realpathSync(outer)], "and nothing was written");
});

test("a root that CONTAINS existing roots is refused, naming them", () => {
  const opts = sandbox();
  const outer = dir("work");
  const inner = join(outer, "notes");
  mkdirSync(inner, { recursive: true });
  addRoot(inner, opts);
  const out = addRoot(outer, opts);
  assert.equal(out.kind, "covers");
  assert.deepEqual(out.kind === "covers" ? [...out.existing] : [], [realpathSync(inner)]);
  assert.deepEqual(readRoots(opts), [realpathSync(inner)], "and nothing was written");
});

test("a sibling whose path merely shares a prefix is NOT an overlap", () => {
  // `/tmp/x/ab` does not live inside `/tmp/x/a`. Comparing raw prefixes without a separator would
  // refuse a perfectly good folder and the refusal would look authoritative.
  const opts = sandbox();
  const base = dir();
  const a = join(base, "a"); const ab = join(base, "ab");
  mkdirSync(a, { recursive: true }); mkdirSync(ab, { recursive: true });
  addRoot(a, opts);
  assert.equal(addRoot(ab, opts).kind, "added");
  assert.equal(readRoots(opts).length, 2);
});

test("removing a root removes exactly that one", () => {
  const opts = sandbox();
  const a = dir("a"); const b = dir("b");
  addRoot(a, opts); addRoot(b, opts);
  const out = removeRoot(a, opts);
  assert.equal(out.kind, "removed");
  assert.deepEqual(readRoots(opts), [realpathSync(b)]);
});

test("removing a folder that is not a root says so, and changes nothing", () => {
  const opts = sandbox();
  const a = dir("a");
  addRoot(a, opts);
  const out = removeRoot(dir("elsewhere"), opts);
  assert.equal(out.kind, "absent");
  assert.deepEqual(readRoots(opts), [realpathSync(a)]);
});

test("a root whose folder is GONE can still be removed", () => {
  // Removing is how a stale entry gets fixed, so it must not require the entry to still resolve --
  // `realpathSync` throws on a deleted directory, and requiring it would strand the entry forever.
  const opts = sandbox();
  const doomed = dir("doomed");
  addRoot(doomed, opts);
  rmSync(doomed, { recursive: true, force: true });
  assert.equal(rootIsLive(doomed), false, "the folder really is gone");
  const out = removeRoot(doomed, opts);
  assert.equal(out.kind, "removed");
  assert.deepEqual(readRoots(opts), []);
});

test("a corrupt roots file degrades to no roots rather than throwing", () => {
  // One bad byte must not make every verb refuse. An empty shelf is visible and fixable; a crash
  // on startup is neither. Same rule seats.json already follows.
  const opts = sandbox();
  mkdirSync(opts.configDir, { recursive: true });
  writeFileSync(rootsPath(opts), "{ not json at all");
  assert.deepEqual(readRoots(opts), []);
  // ...and it is not a one-way door: adding a root repairs the file.
  const folder = dir("notes");
  assert.equal(addRoot(folder, opts).kind, "added");
  assert.deepEqual(readRoots(opts), [realpathSync(folder)]);
});

test("a roots file holding the wrong shape degrades the same way", () => {
  const opts = sandbox();
  mkdirSync(opts.configDir, { recursive: true });
  writeFileSync(rootsPath(opts), JSON.stringify({ roots: ["/a"] }));
  assert.deepEqual(readRoots(opts), []);
});

test("non-string and blank entries are dropped, not trusted", () => {
  const opts = sandbox();
  mkdirSync(opts.configDir, { recursive: true });
  writeFileSync(rootsPath(opts), JSON.stringify(["/real", 7, null, "   ", ""]));
  assert.deepEqual(readRoots(opts), ["/real"]);
});

test("adding a folder that does not exist refuses instead of storing a dead root", () => {
  const opts = sandbox();
  assert.throws(() => addRoot(join(tmpdir(), "definitely-not-here-9f3a"), opts));
  assert.deepEqual(readRoots(opts), []);
});

test("the file is written as readable JSON, since a person is expected to open it", () => {
  const opts = sandbox();
  addRoot(dir("notes"), opts);
  const raw = readFileSync(rootsPath(opts), "utf8");
  assert.match(raw, /^\[\n/, "an array, one root per line");
  assert.match(raw, /\n$/, "and a trailing newline, so it is not a broken last line in an editor");
});
