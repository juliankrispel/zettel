import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { applyOp, materialize, pid, doc as mkDoc, marker, text } from "@zettel/model";
import { Client } from "../../collab-proto/src/client-core.ts";
import { cmdInit } from "../src/init.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";
import { survivorsOf, survivorLines, deleteBids } from "../src/write-survivors.ts";

// The two layers of the liveness defence, and the seam between them.
//
//   1. The STALE-GUARD refuses at build time, for every stamp already in the doc. That is the
//      layer these CLI tests exercise, because it is now what a user meets.
//   2. The RE-READ RECEIPT reports what survived, for the residual TOCTOU window -- a stamp that
//      lands between this seat's read and its write. That window cannot be reached from a single
//      CLI invocation by construction (one process reads, builds and writes without yielding), so
//      it is covered here as a unit rather than faked end to end. A test that pretended to
//      reproduce it would be testing its own scaffolding.
//
// `pidCompare` is agent-first, so the seat names are load-bearing: "advisor/claude" sorts BELOW
// "julian" and can never outrank it at any counter.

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

const TEXT = "the paragraph under test";

/**
 * A record holding one paragraph, optionally carrying julian's liveness watermark over it.
 * The watermark is a delete immediately undone: it changes no text, and leaves every position's
 * liveness register held by julian for the life of the record.
 */
const recordWith = (watermark: boolean): { root: string; dir: string; handle: string } => {
  const root = mkdtempSync(join(tmpdir(), "zettel-survivors-"));
  const dir = join(root, "record.zettel");
  cmdInit(dir, "julian");
  const { baseJson, txns } = readDir(dir);
  const c = new Client("julian", baseJson, txns);
  writeTxn(dir, c.append(TEXT, "test", 1));
  if (watermark) {
    writeTxn(dir, c.deleteRange(2, TEXT.length, "test", 2));
    const undone = c.undo("test", 3);
    if (undone === null || "barrier" in undone) throw new Error("fixture: the delete must be undoable");
    writeTxn(dir, undone.file);
    assert.match(materialize(c.doc), new RegExp(TEXT), "the watermark must leave the text alone");
  }
  const out = zettel(root, ["read", dir, "--handles"], "julian").stdout;
  const line = out.split("\n").find((l) => l.includes(TEXT));
  if (!line) throw new Error(`no handle printed for the paragraph:\n${out}`);
  return { root, dir, handle: line.split(/\s+/)[0]! };
};

test("revise: an unwinnable delete is REFUSED whole-write, not minted and then reported", () => {
  const { root, dir, handle } = recordWith(true);
  try {
    const r = zettel(root, ["revise", dir, handle, "the replacement text"], "advisor/claude");
    assert.notEqual(r.status, 0, "an unwinnable write must fail, not succeed quietly");
    assert.match(r.stderr, /liveness stamp held by julian, which outranks this seat/);
    assert.match(r.stderr, /cannot succeed at any counter/);
    assert.match(r.stderr, /Ask julian to clear the stamp, or re-run from a seat that outranks it/);
    assert.match(r.stderr, /Nothing was written\./);

    // The point of refusing before the write: the weave is never created. Prior to the guard this
    // same command left the block reading "the replacemeragraph untder texst" and exited 0.
    const reading = zettel(root, ["read", dir], "julian").stdout;
    assert.match(reading, new RegExp(TEXT), "the block is untouched");
    assert.doesNotMatch(reading, /replacement/, "and no part of the replacement was minted");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("remove: the same refusal, so a verb cannot announce a removal it did not achieve", () => {
  const { root, dir, handle } = recordWith(true);
  try {
    const r = zettel(root, ["remove", dir, handle], "advisor/claude");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /liveness stamp held by julian, which outranks this seat/);
    assert.doesNotMatch(r.stdout, /^removed /m, "nothing may claim to have been removed");

    const reading = zettel(root, ["read", dir], "julian").stdout;
    assert.match(reading, new RegExp(TEXT));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("no watermark: the identical revise from the identical seat still goes through", () => {
  // The single-variable control. Without it, a guard that refused every cross-seat delete would
  // pass both tests above while making the tool useless.
  const { root, dir, handle } = recordWith(false);
  try {
    const r = zettel(root, ["revise", dir, handle, "the replacement text"], "advisor/claude");
    assert.equal(r.status, 0, `a winnable revise must succeed:\n${r.stderr}`);
    assert.doesNotMatch(r.stderr, /liveness stamp/, `a clean revise must stay quiet, got:\n${r.stderr}`);

    const reading = zettel(root, ["read", dir], "julian").stdout;
    assert.doesNotMatch(reading, new RegExp(TEXT), "the old text is really gone");
    assert.match(reading, /the replacement text/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("julian can clear his own stamp, so the guard is survivable rather than a dead end", () => {
  // The remedy the refusal names, exercised end to end. If this failed, the guard would convert a
  // silent corruption into a permanently stuck record, which is a worse trade.
  const { root, dir, handle } = recordWith(true);
  try {
    const r = zettel(root, ["remove", dir, handle], "julian");
    assert.equal(r.status, 0, `the stamp holder must not be blocked by its own stamp:\n${r.stderr}`);
    const reading = zettel(root, ["read", dir], "julian").stdout;
    assert.doesNotMatch(reading, new RegExp(TEXT), "julian's remove really landed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── Layer 2: the re-read receipt, for the window the guard cannot see ─────────────────────────
//
// Built by applying ops directly rather than through `Client`, which is the honest way to model
// the residual case: the doc the writer BUILT against did not carry the stamp, so the guard had
// nothing to refuse; the doc it must REPORT against does.

const HANDLE_A = pid("advisor/claude", 1);

test("survivorsOf names every bid position still live, and who holds it", () => {
  const base = mkDoc(marker(pid("advisor/claude", 0), "paragraph"), text(HANDLE_A, "keep"));
  // julian stamps the span (delete then revive: no net text change, permanent watermark).
  const ids = [0, 1, 2, 3].map((i) => pid("advisor/claude", 1 + i));
  const stamped = applyOp(
    applyOp(base, { op: "splice", deleteIds: ids, livenessId: pid("julian", 1) }),
    { op: "splice", deleteIds: [], reviveIds: ids, livenessId: pid("julian", 2) },
  );
  assert.equal(materialize(stamped), " keep", "the watermark leaves the text alone");

  // advisor/claude's delete, as it would look after losing every register write.
  const file = {
    name: "advisor/claude.900.json",
    json: JSON.stringify({
      tv: 0, agent: "advisor/claude", range: "900", seq: 9,
      meta: { agent: "advisor/claude", door: "revise/legacy", origin: "revise" },
      ops: [{ op: "splice", deleteIds: ids, livenessId: { agent: "advisor/claude", counter: 900 } }],
    }),
  };
  const lost = applyOp(stamped, { op: "splice", deleteIds: ids, livenessId: pid("advisor/claude", 900) });

  assert.equal(deleteBids(file).length, 4);
  const survivors = survivorsOf(lost, file);
  assert.equal(survivors.length, 4, "all four deletes lost, so all four are survivors");
  assert.deepEqual([...new Set(survivors.map((s) => s.heldBy))], ["julian"]);
});

test("survivorLines stays silent when the write took, and names the holder when it did not", () => {
  assert.deepEqual(survivorLines([], 4, "revise"), [], "a clean write produces no receipt at all");

  const lines = survivorLines(
    [{ id: pid("advisor/claude", 1), heldBy: "julian" }, { id: pid("advisor/claude", 2), heldBy: "julian" }],
    4, "revise",
  );
  assert.match(lines[0]!, /NOT REMOVED: 2 of 4 positions this revise tried to delete are still live/);
  assert.match(lines.join("\n"), /held by: julian/);
  assert.match(lines.join("\n"), /agent NAME, not/);
});
