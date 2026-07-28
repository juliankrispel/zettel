import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cmdInit } from "../src/init.ts";

// tools/zettel-cli runs its tests via `node --test` (see package.json), not vitest — vitest is
// wired only into `packages/*` (root vitest.config.ts's `include`). Written against
// node:test/node:assert to match every other file in this directory (write-txn.test.ts, etc.).

const tmp = () => `/tmp/zettel-init-test-${Math.random().toString(36).slice(2)}`;

test("G-B1: empty target succeeds; writes base.json (empty ledger) + one birth txn", () => {
  const dir = tmp();
  cmdInit(dir, "cc/test");
  assert.equal(existsSync(join(dir, "base.json")), true);
  const base = JSON.parse(readFileSync(join(dir, "base.json"), "utf8"));
  assert.deepEqual(base.runs, []);
  assert.deepEqual(base.markOps, []);
  const txns = readdirSync(join(dir, "txns"));
  assert.equal(txns.length, 1);
  // filename shape: cc/test.0.json OR cc%2Ftest.0.json depending on writeTxn's
  // path handling. Check via readDir instead.
  rmSync(dir, { recursive: true, force: true });
});

test("G-B2: a non-empty target refuses and writes nothing", () => {
  const dir = tmp();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sentinel.txt"), "already here");
  assert.throws(() => cmdInit(dir, "cc/test"), /not empty/);
  assert.equal(existsSync(join(dir, "base.json")), false);
  assert.deepEqual(readdirSync(dir), ["sentinel.txt"]);
  rmSync(dir, { recursive: true, force: true });
});

test("G-B3: no seat -> refuse (caller responsible; cmdInit throws on empty seat)", () => {
  const dir = tmp();
  assert.throws(() => cmdInit(dir, ""), /agent|seat/i);
  assert.equal(existsSync(dir), false);
});
