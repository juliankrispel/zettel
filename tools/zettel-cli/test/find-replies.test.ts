import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// THE FIELD REPORT'S SECOND HALF. `find` matches inside a reply, has the reply's own handle in
// hand, and prints the THREAD's handle instead — then a `.find()` collapses every match in a
// thread to ONE row, showing the OLDEST. A guest searching for a phrase from the beat they just
// wrote got somebody else's earlier reply, under a handle that named neither.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-find-replies-"));
const ENV = { ...process.env, ZETTEL_AGENT: "julian", XDG_CONFIG_HOME: join(ROOT, "config"), ZETTEL_NO_BROWSER: "1" };

const zettel = (args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

const DIR = join(ROOT, "r.zettel");
zettel(["init", DIR]);
zettel(["append", DIR, "The argument begins here."]);
// `zettel init` leaves one deliberately-empty "birth block" that --handles prints ahead of the
// appended block, so a bare `/^(\d+\.[A-Za-z0-9_-]+)/m` grabs the empty one — requiring a space +
// non-space after the handle selects the row that actually has text.
const BLOCK = /^(\d+\.[A-Za-z0-9_-]+) \S/m.exec(zettel(["read", DIR, "--handles"]))![1]!;
zettel(["comment", DIR, BLOCK, "Opening remark."]);
const THREAD = /thread=(\S+)/.exec(zettel(["read", DIR, "--comments"]))![1]!;

zettel(["reply", DIR, THREAD, "Beat one: zebras.\n---\nBeat two: narwhals.\n---\nBeat three: narwhals again."]);
const BEATS = [...zettel(["read", DIR, "--thread", THREAD]).matchAll(/reply=(\S+)/g)].map((m) => m[1]!);

test("every matching beat is its own row, carrying its own handle", () => {
  const rows = zettel(["find", DIR, "narwhals"]).split("\n").filter((l) => l.length > 0);
  assert.equal(rows.length, 2, "one row per matching beat — .find() collapsed these to one");
  for (const row of rows) assert.match(row, /^reply=/, "the handle names the beat displayed, not its thread");
  const handles = rows.map((r) => r.split("\t")[0]!.replace("reply=", ""));
  assert.deepEqual([...handles].sort(), BEATS.slice(-2).sort(), "the two beats that contain the needle");
});

test("the handle find prints is accepted by retract, and retracts only that beat", () => {
  // "narwhals again" uniquely matches beat three; "narwhals" alone also matches beat two — the
  // sibling that a wrong-beat retraction (e.g. always retracting the thread's FIRST live reply)
  // would leave untouched by exit code and success message alike, but would never actually take.
  // So this test reads the RECORD back rather than trusting `retract`'s own claim (spec's Global
  // Constraints: "A retract test that only asserts exit 0 passes on the silent widening the law
  // forbids. Read the record back.") — the handle is taken verbatim from find's stdout either way.
  const handle = zettel(["find", DIR, "narwhals again"]).split("\t")[0]!;
  const target = handle.replace("reply=", "");
  const sibling = BEATS[BEATS.length - 2]!; // "Beat two: narwhals." — the other beat matching "narwhals"
  assert.notEqual(target, sibling, "sanity: find named the searched-for beat, not its neighbour");

  const out = zettel(["retract", DIR, handle]);
  assert.match(out, /retracted reply/);

  const after = zettel(["read", DIR, "--comments", "--show-deleted"]);
  const targetLine = after.split("\n").find((l) => l.includes(`reply=${target}`));
  const siblingLine = after.split("\n").find((l) => l.includes(`reply=${sibling}`));
  assert.ok(targetLine, "the retracted beat must still be visible under --show-deleted");
  assert.match(targetLine!, /\[retracted by julian\]/, "the beat the handle named is the one retracted");
  assert.ok(siblingLine, "the sibling matching beat must still be present");
  assert.doesNotMatch(
    siblingLine!,
    /\[retracted/,
    "the sibling matching beat must survive — a wrong-beat retraction would silently take it instead",
  );

  // The cheapest, sharpest check: this task's own instrument, re-applied. Only the retracted
  // beat should have dropped out of the live search.
  const remaining = zettel(["find", DIR, "narwhals"]).split("\n").filter((l) => l.length > 0);
  assert.equal(remaining.length, 1, "one matching beat remains live");
  assert.equal(remaining[0]!.split("\t")[0], `reply=${sibling}`, "the survivor is the sibling beat, not the retracted one");
});

test("--json carries kind: reply", () => {
  const rows = zettel(["find", DIR, "zebras", "--json"]).split("\n").filter((l) => l.length > 0).map((l) => JSON.parse(l));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, "reply");
  assert.match(rows[0].handle, /^reply=/);
});

test("block rows are unchanged", () => {
  const rows = zettel(["find", DIR, "argument begins", "--json"]).split("\n").filter((l) => l.length > 0).map((l) => JSON.parse(l));
  assert.equal(rows[0].kind, "block");
  assert.equal(rows[0].handle, BLOCK, "a block row's handle is still bare, as read --handles prints it");
});
