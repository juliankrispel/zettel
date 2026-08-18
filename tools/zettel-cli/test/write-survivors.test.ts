import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { materialize } from "@zettel/model";
import { Client } from "../../collab-proto/src/client-core.ts";
import { cmdInit } from "../src/init.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";

// A deleting door's receipt must describe the world AFTER the write, not the intent behind it.
// The field case these tests are cut from: `advisor/claude` revised a block whose positions
// `julian` had last stamped, every delete lost the pidCompare race, every insert landed, and the
// receipt said `replaced:` over a block that now held both texts woven together.
//
// `pidCompare` is agent-first, so the seat names below are load-bearing: "advisor/claude" sorts
// BELOW "julian" and can never outrank it, at any counter. Swapping them makes these tests pass
// for the wrong reason -- there would be no lost race to report.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

interface Run { readonly stdout: string; readonly stderr: string; readonly status: number | null }

const zettel = (root: string, args: string[], seat: string): Run => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: root,
    env: { ...process.env, XDG_CONFIG_HOME: join(root, "config"), ZETTEL_NO_BROWSER: "1", ZETTEL_AGENT: seat },
    encoding: "utf8",
  });
  return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", status: r.status };
};

/**
 * A record holding one paragraph, optionally carrying `julian`'s liveness watermark on it.
 *
 * The watermark is laid the way the field one was: a delete that is immediately undone. It changes
 * no text -- the paragraph is byte-identical either way, which the caller asserts -- but it leaves
 * every position's liveness register held by `julian` for the life of the record.
 */
const recordWith = (watermark: boolean): { root: string; dir: string; handle: string } => {
  const root = mkdtempSync(join(tmpdir(), "zettel-survivors-"));
  const dir = join(root, "record.zettel");
  cmdInit(dir, "julian");
  const { baseJson, txns } = readDir(dir);
  const c = new Client("julian", baseJson, txns);
  writeTxn(dir, c.append("the paragraph under test", "test", 1));
  if (watermark) {
    const from = 2; // birth marker, paragraph marker, then the text
    writeTxn(dir, c.deleteRange(from, "the paragraph under test".length, "test", 2));
    const undone = c.undo("test", 3);
    if (undone === null || "barrier" in undone) throw new Error("fixture: the delete must be undoable");
    writeTxn(dir, undone.file);
    assert.match(materialize(c.doc), /the paragraph under test/, "the watermark must leave the text alone");
  }
  const out = zettel(root, ["read", dir, "--handles"], "julian").stdout;
  const line = out.split("\n").find((l) => l.includes("the paragraph under test"));
  if (!line) throw new Error(`no handle printed for the paragraph:\n${out}`);
  return { root, dir, handle: line.split(/\s+/)[0]! };
};

test("revise: a lost liveness race is reported on stderr instead of passing as a clean replace", () => {
  const { root, dir, handle } = recordWith(true);
  try {
    // `advisor/claude` sorts below `julian`, so every delete this revise emits loses its register
    // write while every insert lands.
    const r = zettel(root, ["revise", dir, handle, "the replacement text"], "advisor/claude");
    assert.equal(r.status, 0, `revise should still exit 0:\n${r.stderr}`);
    assert.match(r.stdout, /revised /, "the existing stdout receipt is unchanged");

    assert.match(r.stderr, /NOT REMOVED: \d+ of \d+ positions this revise tried to delete are still live/);
    assert.match(r.stderr, /held by: julian/, "the receipt must name the seat holding the liveness");
    assert.match(r.stderr, /agent NAME, not/, "and must say why re-running will not help");

    // The receipt is not merely alarming, it is TRUE -- and the shape of the truth is the finding.
    // The surviving old text is not sitting in a block beside the new one where a reader could see
    // what happened. Each diff run anchored its insert inside the old text, so the two are WOVEN
    // character by character: this fixture reads back "the replacemeragraph untder texst". Hence
    // the assertions below are about presence and length rather than substrings -- neither text
    // appears contiguously, which is exactly why nothing downstream noticed.
    const reading = zettel(root, ["read", dir], "julian").stdout;
    const OLD = "the paragraph under test", NEW = "the replacement text";
    const body = reading.split("\n").find((l) => l.includes("racti") || l.length > NEW.length) ?? "";
    assert.doesNotMatch(reading, /the paragraph under test/, "the old text is not contiguous -- it is woven");
    assert.doesNotMatch(reading, /the replacement text/, "and neither is the new text");
    assert.ok(
      body.trim().length > Math.max(OLD.length, NEW.length),
      `both texts are present at once, so the block outgrew either alone; got ${JSON.stringify(body)}`,
    );
    // Every character of both texts is still there, which is what "nothing was lost, nothing was
    // replaced" means in practice: the union survived and the reading is unusable.
    for (const ch of new Set([...OLD.replace(/ /g, ""), ...NEW.replace(/ /g, "")])) {
      assert.ok(body.includes(ch), `character ${JSON.stringify(ch)} from one of the two texts is missing`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("revise: no watermark, no warning -- the same command stays silent when its deletes land", () => {
  // The control. Without it, a receipt that printed on EVERY revise would pass the test above.
  const { root, dir, handle } = recordWith(false);
  try {
    const r = zettel(root, ["revise", dir, handle, "the replacement text"], "advisor/claude");
    assert.equal(r.status, 0, `revise should exit 0:\n${r.stderr}`);
    assert.doesNotMatch(r.stderr, /NOT REMOVED/, `a clean revise must stay quiet, got:\n${r.stderr}`);

    const reading = zettel(root, ["read", dir], "julian").stdout;
    assert.doesNotMatch(reading, /the paragraph under test/, "the old text is really gone");
    assert.match(reading, /the replacement text/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("remove: the same lie, the same receipt -- a block the verb calls removed is still readable", () => {
  // `remove` announced the field block as removed while 632 of its 838 positions survived, which is
  // why that block is still in the record's reading today. Same mechanism, so same report.
  const { root, dir, handle } = recordWith(true);
  try {
    const r = zettel(root, ["remove", dir, handle], "advisor/claude");
    assert.equal(r.status, 0, `remove should exit 0:\n${r.stderr}`);
    assert.match(r.stderr, /NOT REMOVED: \d+ of \d+ positions this remove tried to delete are still live/);
    assert.match(r.stderr, /held by: julian/);

    // stdout still owns EOF byte-for-byte: the warning went to stderr precisely so this holds.
    assert.match(r.stdout, /^removed /, "the existing stdout receipt is unchanged");
    assert.ok(!r.stdout.endsWith("\n"), "remove's payload still owns EOF");

    const reading = zettel(root, ["read", dir], "julian").stdout;
    assert.match(reading, /the paragraph under test/, "the 'removed' block is still in the reading");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
