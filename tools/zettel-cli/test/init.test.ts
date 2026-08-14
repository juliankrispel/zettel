import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cmdInit } from "../src/init.ts";

// tools/zettel-cli runs its tests via `node --test` (see package.json), not vitest — vitest is
// wired only into `packages/*` (root vitest.config.ts's `include`). Written against
// node:test/node:assert to match every other file in this directory (write-txn.test.ts, etc.).

const tmp = () => `/tmp/zettel-init-test-${Math.random().toString(36).slice(2)}.zettel`;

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
  const dir = tmp(); // already `*.zettel`, so correction is a no-op and the refusal is the subject
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sentinel.txt"), "already here");
  assert.throws(() => cmdInit(dir, "cc/test"), /not empty/);
  assert.equal(existsSync(join(dir, "base.json")), false);
  assert.deepEqual(readdirSync(dir), ["sentinel.txt"]);
  rmSync(dir, { recursive: true, force: true });
});

test("G-B2b: a populated NON-record directory does not block the corrected name", () => {
  const dir = `/tmp/zettel-init-test-${Math.random().toString(36).slice(2)}`; // deliberately bare
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sentinel.txt"), "already here");
  const lines: string[] = [];
  const log = console.log;
  console.log = (line: string) => { lines.push(line); };
  try {
    const created = cmdInit(dir, "cc/test");
    assert.equal(created, `${dir}.zettel`);
    assert.equal(existsSync(join(`${dir}.zettel`, "base.json")), true);
    // the typed directory is left exactly as it was
    assert.deepEqual(readdirSync(dir), ["sentinel.txt"]);
    // and the receipt says the name changed
    assert.ok(lines.some((l) => /^ {2}named {7}: /.test(l)), `no 'named' line in receipt:\n${lines.join("\n")}`);
  } finally {
    console.log = log;
    rmSync(dir, { recursive: true, force: true });
    rmSync(`${dir}.zettel`, { recursive: true, force: true });
  }
});

test("G-B2c: a record born with the suffix typed gets NO 'named' line", () => {
  const dir = tmp();
  const lines: string[] = [];
  const log = console.log;
  console.log = (line: string) => { lines.push(line); };
  try {
    cmdInit(dir, "cc/test");
    assert.ok(!lines.some((l) => /^ {2}named {7}: /.test(l)), `unexpected 'named' line:\n${lines.join("\n")}`);
  } finally {
    console.log = log;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("G-B4: every refusal leaves the filesystem byte-identical", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-init-refuse-"));
  try {
    mkdirSync(join(root, "outer.zettel"), { recursive: true });
    const before = readdirSync(root, { recursive: true }).sort();
    for (const [typed, why] of [
      ["/", /names no record/],
      // NOT `join(root, ".")` -- `path.join` collapses a trailing "." away, so that expression
      // is indistinguishable from `root` itself (an existing, non-dot-named directory) and would
      // not refuse at all. A bare "." is the case that is actually dot-named.
      [".", /dot-named/],
      [join(root, ".notes"), /dot-named/],
      [join(root, "Foo.ZETTEL"), /ends in '\.zettel' exactly/],
      [join(root, "Foo.zettel.zettel"), /ends in '\.zettel' once/],
      [join(root, "outer.zettel", "notes"), /cannot live inside another record/],
    ] as Array<[string, RegExp]>) {
      assert.throws(() => cmdInit(typed, "cc/test"), why, `wrong or missing refusal for ${typed}`);
    }
    assert.deepEqual(readdirSync(root, { recursive: true }).sort(), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("G-B3: no seat -> refuse (caller responsible; cmdInit throws on empty seat)", () => {
  const dir = tmp();
  assert.throws(() => cmdInit(dir, ""), /agent|seat/i);
  assert.equal(existsSync(dir), false);
});
