import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { attributesAt, offsetOf, parsePositionId } from "@zettel/model";
import { Client } from "../../collab-proto/src/client-core.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";
import { markHolderLines } from "../src/block-marks.ts";

// ── `mark --set` RETIRES BY NAME (board row 47, ruling of 2026-08-13) ──────────────────────────
//
// The (type, span) register takes the `pidCompare`-max, and `pidCompare` is agent NAME first. So
// a bare `add` from a lower-sorting seat could never displace an incumbent — not "until they act
// again", ever — while the verb printed "set checked = true". The ordering stays (ADR 012 §(c):
// recency is not in the data in comparable form). ADR 019 is the way through: a `remove` that
// NAMES an op id retires it unconditionally, so it does not have to outrank anything.
//
// These gates assert on the READING, never on the receipt alone. A receipt was what lied.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const zettel = (root: string, seat: string, args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "--agent", seat, ...args], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, XDG_CONFIG_HOME: join(root, "config") },
  });

/** The handle of the one appended block. */
const soleItem = (root: string, dir: string): string => {
  for (const line of zettel(root, "seed", ["read", dir, "--handles"]).split("\n")) {
    const m = /^(\d+\.[A-Za-z0-9_-]+)\s+(.+)$/.exec(line);
    if (m && m[2]!.includes("a task")) return m[1]!;
  }
  throw new Error("no handle for the task item");
};

const checkedIn = (dir: string, handle: string): unknown => {
  const { baseJson, txns } = readDir(dir);
  const doc = new Client("reader", baseJson, txns).doc;
  const at = offsetOf(doc, parsePositionId(handle));
  assert.notEqual(at, null, "the block must still be live");
  return attributesAt(doc, at!)["checked"];
};

const seeded = (root: string): { dir: string; handle: string } => {
  const dir = join(root, "rec.zettel");
  zettel(root, "seed", ["init", dir]);
  zettel(root, "seed", ["append", dir, "- a task"]);
  return { dir, handle: soleItem(root, dir) };
};

// GATE A — the headline. `zzz` sorts above `aaa`, so under a bare add `aaa` could never win.
// Asserted on what `attributesAt` returns, which is what every reader folds.
test("a lower-sorting seat that marks LAST is the seat the reading shows", () => {
  const root = mkdtempSync(join(tmpdir(), "mark-retire-"));
  try {
    const { dir, handle } = seeded(root);
    zettel(root, "zzz", ["mark", dir, handle, "--set", "checked=true"]);
    assert.equal(checkedIn(dir, handle), true, "precondition: the high-sorting seat holds it");

    const out = zettel(root, "aaa", ["mark", dir, handle, "--set", "checked=false"]);
    assert.equal(checkedIn(dir, handle), false,
      "the seat that acted LAST must be the seat the reading shows, whatever its name sorts as");
    assert.match(out, /retired 1 prior claim by name: /);
    assert.match(out, /now holds: checked = false .* \(yours\)/);
    assert.match(zettel(root, "seed", ["read", dir]), /- \[ \] a task/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// GATE A2 — and it is not a one-way ratchet: the high seat can take it back afterwards.
test("marks keep changing hands in both directions", () => {
  const root = mkdtempSync(join(tmpdir(), "mark-retire-swap-"));
  try {
    const { dir, handle } = seeded(root);
    const seats = ["zzz", "aaa", "zzz", "aaa", "mmm"];
    for (const [turn, seat] of seats.entries()) {
      const want = turn % 2 === 0;
      zettel(root, seat, ["mark", dir, handle, "--set", `checked=${want}`]);
      assert.equal(checkedIn(dir, handle), want, `turn ${turn} (${seat}) must hold the name`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// GATE B1 — a GENUINE race still ties on pidCompare, and both replicas must agree about it.
// Retire-then-add is not compare-and-swap and this gate is what keeps the claim honest.
test("two concurrent retire-then-adds converge, in either arrival order", () => {
  const root = mkdtempSync(join(tmpdir(), "mark-race-"));
  try {
    const { dir, handle } = seeded(root);
    zettel(root, "seed", ["mark", dir, handle, "--set", "checked=true"]);

    // Fork the record so neither writer can see the other: a real concurrent pair, not a sequence.
    const forked = join(root, "forked.zettel");
    cpSync(dir, forked, { recursive: true });
    zettel(root, "aaa", ["mark", dir, handle, "--set", "checked=false"]);
    zettel(root, "zzz", ["mark", forked, handle, "--set", "checked=true"]);

    const names = (d: string) => readdirSync(join(d, "txns")).filter((f) => f.endsWith(".json"));
    const fresh = names(forked).filter((f) => !names(dir).includes(f));
    assert.equal(fresh.length, 1, "the fork must have produced exactly one competing txn");

    const merged = join(root, "merged.zettel");
    cpSync(dir, merged, { recursive: true });
    cpSync(join(forked, "txns", fresh[0]!), join(merged, "txns", fresh[0]!));

    const a = checkedIn(merged, handle);
    // The other arrival order, built by copying the same files into a fresh directory.
    const other = join(root, "other.zettel");
    cpSync(forked, other, { recursive: true });
    for (const f of names(dir)) cpSync(join(dir, "txns", f), join(other, "txns", f));
    assert.equal(checkedIn(other, handle), a, "both replicas must fold the same value");
    assert.equal(a, true, "zzz outranks aaa on a genuine tie — the ordering is unchanged");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// GATE B2 — and the loser is TOLD. This is the whole point of row 47: losing must be counted,
// not silently absorbed into a receipt that reports only your own append.
test("the loser's receipt names the winner instead of claiming success", () => {
  const root = mkdtempSync(join(tmpdir(), "mark-loser-"));
  try {
    const { dir, handle } = seeded(root);
    zettel(root, "seed", ["mark", dir, handle, "--set", "checked=true"]);
    const forked = join(root, "forked.zettel");
    cpSync(dir, forked, { recursive: true });
    zettel(root, "aaa", ["mark", dir, handle, "--set", "checked=false"]);
    zettel(root, "zzz", ["mark", forked, handle, "--set", "checked=true"]);
    const seen = new Set(readdirSync(join(dir, "txns")));
    for (const f of readdirSync(join(forked, "txns"))) {
      if (!seen.has(f)) cpSync(join(forked, "txns", f), join(dir, "txns", f));
    }

    const { baseJson, txns } = readDir(dir);
    const doc = new Client("reader", baseJson, txns).doc;
    const loser = markHolderLines(doc, "aaa", parsePositionId(handle), "checked", false).join("\n");
    assert.match(loser, /NOT yours/);
    assert.match(loser, /by zzz/, "the receipt must name the seat that actually holds it");
    assert.match(loser, /checked = true/, "and the value a reader will see, not the one written");

    const winner = markHolderLines(doc, "zzz", parsePositionId(handle), "checked", true).join("\n");
    assert.match(winner, /\(yours\)/);
    assert.doesNotMatch(winner, /NOT yours/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A block that vanished under you is a third outcome, and it must not read as either of the above.
test("a receipt for a block a peer removed says so", () => {
  const root = mkdtempSync(join(tmpdir(), "mark-gone-"));
  try {
    const { dir, handle } = seeded(root);
    zettel(root, "aaa", ["mark", dir, handle, "--set", "checked=true"]);
    zettel(root, "seed", ["remove", dir, handle]);
    const { baseJson, txns } = readDir(dir);
    const doc = new Client("reader", baseJson, txns).doc;
    const lines = markHolderLines(doc, "aaa", parsePositionId(handle), "checked", true).join("\n");
    assert.match(lines, /no longer a live block/);
    assert.doesNotMatch(lines, /\(yours\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
