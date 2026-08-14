import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cmdInit } from "../src/init.ts";
import { scan } from "../src/shelf.ts";

// THE PROPERTY: a record `zettel init` creates is a record the shelf can find, and a directory
// born any other way is not. Two arms, because either alone is satisfiable by a broken rule.
//
// `scan()` realpaths its roots, so a mkdtemp root under /var comes back as /private/var on macOS.
// Compare realpath'd paths or the positive arm false-reds on every Mac.

const root = (): string => realpathSync(mkdtempSync(join(tmpdir(), "zettel-names-record-")));

test("positive: a record born from a bare name is on the shelf", () => {
  const dir = root();
  const silence = console.log;
  console.log = () => {};
  try {
    cmdInit(join(dir, "plainbox"), "cc/test");
    assert.deepEqual(scan([dir]).docs, [join(dir, "plainbox.zettel")]);
  } finally {
    console.log = silence;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("negative: a base.json in a bare directory is NOT on the shelf, and is not 'malformed' either", () => {
  const dir = root();
  try {
    mkdirSync(join(dir, "plainbox2", "txns"), { recursive: true });
    writeFileSync(join(dir, "plainbox2", "base.json"), '{"v":1,"runs":[],"markOps":[]}');
    const found = scan([dir]);
    assert.deepEqual(found.docs, [], "a suffixless directory must not be discoverable");
    assert.deepEqual(found.malformed, [], "'found but broken' must not pass for 'not found'");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
