import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "../../collab-proto/src/client-core.ts";
import { txnFromJson, rangeStart } from "../../collab-proto/src/txn-io.ts";
import { nextCounterFor } from "../../collab-proto/src/doc-dir.ts";
import { cmdInit } from "../src/init.ts";
import { readDir } from "../src/doc-io.ts";

// tools/zettel-cli runs its tests via `node --test` (see package.json), not vitest — vitest is
// wired only into `packages/*` (root vitest.config.ts's `include`). Written against
// node:test/node:assert to match every other file in this directory (write-txn.test.ts, etc.).

const tmp = () => `/tmp/zettel-init-reload-${Math.random().toString(36).slice(2)}.zettel`;

test("G-B5: reload-and-continue under the birthing seat mints ids above the range-token high-water", () => {
  const dir = tmp();
  const seat = "cc/reload-test";
  try {
    cmdInit(dir, seat);
    // Pre-reload state: one txn under the seat.
    const preFiles = readdirSync(join(dir, "txns"), { recursive: true }) as unknown as string[];
    const preSeatFiles = preFiles.filter((f) => f.endsWith(".json") && f.startsWith(seat + "."));
    assert.equal(preSeatFiles.length, 1);
    const preHigh = nextCounterFor(preSeatFiles, seat);
    assert.ok(preHigh > 0, "preHigh should be > 0 after init");

    // Reload: new Client from the record on disk, same seat.
    const { baseJson, txns } = readDir(dir);
    const client = new Client(seat, baseJson, txns);
    // Type one character at the end of the doc (offset = 1, since marker is offset 0).
    const file = client.replaceBlockText(1, "", "H", "test"); // marker is offset 0, content-start is 1
    const env = txnFromJson(file.json);

    // The new txn's own range must sit STRICTLY ABOVE preHigh - 1 (i.e. >= preHigh).
    const from = rangeStart(env.range);
    assert.ok(from >= preHigh, `new txn range start ${from} should be >= preHigh ${preHigh}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
