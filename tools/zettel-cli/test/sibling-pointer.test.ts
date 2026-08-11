import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// R9 (review round 3, BINDING ruling): grain-generic base + a door-specific SIBLING pointer, for
// exactly the four natural-counterpart cells named in the spec's refusal/courtesy table
// (docs/superpowers/specs/2026-08-11-one-handle-grammar-design.md) that round 2's table walk
// found mismatched. Each test below proves the FULL message: the pre-existing grain-generic base
// line survives UNCHANGED (binding condition 1), and the new sibling clause is present as an
// ADDITION (binding condition 2) — never a replacement, never on a cell outside the four.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-sibling-"));
const ENV = { ...process.env, ZETTEL_AGENT: "julian", XDG_CONFIG_HOME: join(ROOT, "config"), ZETTEL_NO_BROWSER: "1" };

const zettel = (args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

const DIR = join(ROOT, "r.zettel");
zettel(["init", DIR]);
zettel(["append", DIR, "The argument begins here."]);
// `renderBody` pads every handle in a listing to the widest one present, so the separator after
// the handle must be one-or-more literal spaces (never a newline, or this overshoots into the
// next row — the same birth-block trap this suite's other fixtures already guard against).
const BLOCK = /^(\d+\.[A-Za-z0-9_-]+) +\S/m.exec(zettel(["read", DIR, "--handles"]))![1]!;
zettel(["comment", DIR, BLOCK, "Is this the strongest form?"]);
const THREAD = /thread=(\S+)/.exec(zettel(["read", DIR, "--comments"]))![1]!;
zettel(["reply", DIR, THREAD, "A reply."]);
const REPLY = [...zettel(["read", DIR, "--thread", THREAD]).matchAll(/reply=(\S+)/g)].map((m) => m[1]!).at(-1)!;

const refusalOf = (args: string[]): string => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], { cwd: ROOT, env: ENV, encoding: "utf8" });
  assert.notEqual(r.status, 0, `expected a refusal, got success:\n${r.stdout}`);
  return r.stderr;
};

test("read --block x THREAD: base line survives, sibling points at read --thread", () => {
  const stderr = refusalOf(["read", DIR, "--block", THREAD]);
  assert.match(stderr, new RegExp(`${THREAD} names a THREAD`), "base grain line survives");
  assert.match(stderr, /read --block takes a BLOCK/, "base grain line survives");
  assert.match(stderr, new RegExp(`Try 'zettel read ${DIR} --thread ${THREAD}' instead\\.`), "sibling clause added");
});

test("read --block x REPLY: base line survives, sibling points at read --thread", () => {
  const stderr = refusalOf(["read", DIR, "--block", REPLY]);
  assert.match(stderr, new RegExp(`${REPLY} names a REPLY`), "base grain line survives");
  assert.match(stderr, /read --block takes a BLOCK/, "base grain line survives");
  assert.match(stderr, new RegExp(`Try 'zettel read ${DIR} --thread ${REPLY}' instead\\.`), "sibling clause added");
});

test("read --thread x BLOCK: base line survives, sibling points at read --block", () => {
  const stderr = refusalOf(["read", DIR, "--thread", BLOCK]);
  assert.match(stderr, new RegExp(`${BLOCK} names a BLOCK`), "base grain line survives");
  assert.match(stderr, /read --thread takes a THREAD or REPLY/, "base grain line survives");
  assert.match(stderr, new RegExp(`Try 'zettel read ${DIR} --block ${BLOCK}' instead\\.`), "sibling clause added");
});

test("retract (1st slot) x BLOCK: base line survives, sibling points at remove", () => {
  const stderr = refusalOf(["retract", DIR, BLOCK]);
  assert.match(stderr, new RegExp(`${BLOCK} names a BLOCK`), "base grain line survives");
  assert.match(stderr, /retract takes a THREAD or REPLY/, "base grain line survives");
  // The base line legitimately still names 'zettel comment' (the grain-generic verb for BLOCK,
  // R7) — what must be checked is that the SIBLING clause specifically names `remove`, which is
  // the substring the assertion below anchors on (`Try 'zettel remove ...' instead.`), not that
  // 'zettel comment' is absent from the message as a whole.
  assert.match(stderr, new RegExp(`Try 'zettel remove ${DIR} ${BLOCK}' instead\\.`), "sibling clause added, naming remove specifically");
});

// SPECIFICITY: the sibling clause must not leak onto a cell the table doesn't name. `comment`
// taking a THREAD handle has no natural-counterpart cell — the reader already has a
// grain-generic path ('zettel reply' / 'zettel resolve') and no door-specific one.
test("comment x THREAD gets no sibling clause — not one of the four named cells", () => {
  const stderr = refusalOf(["comment", DIR, THREAD, "x"]);
  assert.match(stderr, new RegExp(`${THREAD} names a THREAD`), "base grain line still present");
  assert.doesNotMatch(stderr, /Try 'zettel/, "no sibling clause outside the four named cells");
});
