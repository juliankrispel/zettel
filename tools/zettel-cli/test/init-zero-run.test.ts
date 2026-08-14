import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { deserialize } from "@zettel/model";
import { cmdInit } from "../src/init.ts";
import { readDir } from "../src/doc-io.ts";
import { loadDoc } from "../../collab-proto/src/doc-dir.ts";

// tools/zettel-cli runs its tests via `node --test` (see package.json), not vitest — vitest is
// wired only into `packages/*` (root vitest.config.ts's `include`). Written against
// node:test/node:assert to match every other file in this directory (write-txn.test.ts, etc.).
//
// NOTE: Mount half (Half 3 of the gate) is ELIDED. The brief's test includes
// `mount(root, doc, { agent: "test" })`, but node:test has no DOM environment
// (no @vitest-environment jsdom directive). That third assertion is transitively
// covered by Task 3's tests and every other view-dom test that mounts a
// one-marker doc (the mount machinery does not change for a post-init doc).
// The meaningful pins here are: deserialize accepts the empty base, and loadDoc
// replays the birth txn cleanly to yield one live paragraph marker.

const tmp = () => `/tmp/zettel-init-zero-${Math.random().toString(36).slice(2)}.zettel`;

test("G-B4: empty base + birth txn loads via loadDoc and materializes to one empty paragraph", () => {
  const dir = tmp();
  try {
    cmdInit(dir, "cc/zero-run-test");
    const { baseJson, txns } = readDir(dir);

    // Half 1: the empty base itself is deserializable (runs:[]).
    const base = deserialize(baseJson);
    assert.equal([...base.store.runs()].length, 0);

    // Half 2: loadDoc replays the birth txn onto the empty base and yields
    // a one-marker doc.
    const doc = loadDoc(baseJson, txns);
    const runs = [...doc.store.runs()].filter((r) => !r.deleted);
    assert.equal(runs.length, 1);
    assert.match(JSON.stringify(runs[0]), /paragraph/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
