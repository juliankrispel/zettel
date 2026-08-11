import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDoc } from "../../collab-proto/src/doc-dir.ts";
import { readDir } from "../src/doc-io.ts";
import { resolveHandle, requireHandle } from "../src/handles.ts";

// THE RESOLVER'S OWN GATE. What is on trial here is the ANSWER TO "what is this string",
// separately from any verb — because the defect this slice fixes was three verbs each
// answering that question differently, and a resolver that is only tested through verbs
// can drift back into three answers without any test noticing.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-handles-"));
const ENV = { ...process.env, ZETTEL_AGENT: "julian", XDG_CONFIG_HOME: join(ROOT, "config"), ZETTEL_NO_BROWSER: "1" };

const zettel = (args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

const DIR = join(ROOT, "r.zettel");
zettel(["init", DIR]);
zettel(["append", DIR, "The argument begins here."]);
// `zettel init` leaves one deliberately-empty "birth block" (see test/read-handles.test.ts) that
// --handles prints ahead of the appended block, so a bare `/^(\d+\.[A-Za-z0-9_-]+)/m` grabs the
// empty one — `comment` then refuses it, correctly, for a reason unrelated to this file. Requiring
// a space + non-space after the handle selects the row that actually has text.
const BLOCK = /^(\d+\.[A-Za-z0-9_-]+) \S/m.exec(zettel(["read", DIR, "--handles"]))![1]!;
zettel(["comment", DIR, BLOCK, "Is this the strongest form?"]);
const THREAD = /thread=(\S+)/.exec(zettel(["read", DIR, "--comments"]))![1]!;
zettel(["reply", DIR, THREAD, "Beat one: zebras.\n---\nBeat two: narwhals."]);
const REPLIES = [...zettel(["read", DIR, "--thread", THREAD]).matchAll(/reply=(\S+)/g)].map((m) => m[1]!);
const REPLY = REPLIES.at(-1)!;

const doc = () => { const { baseJson, txns } = readDir(DIR); return loadDoc(baseJson, txns); };

test("resolveHandle names the grain of a block handle", () => {
  const found = resolveHandle(doc(), BLOCK);
  assert.equal(found?.kind, "block");
  assert.equal(found?.handle, BLOCK);
});

test("resolveHandle names the grain of a thread handle, labelled or bare", () => {
  assert.equal(resolveHandle(doc(), THREAD)?.kind, "thread");
  assert.equal(resolveHandle(doc(), `thread=${THREAD}`)?.kind, "thread");
  assert.equal(resolveHandle(doc(), `thread=${THREAD}`)?.handle, THREAD, "the label is stripped, never load-bearing");
});

test("resolveHandle names the grain of a reply handle, and carries its owning thread", () => {
  const found = resolveHandle(doc(), `reply=${REPLY}`);
  assert.equal(found?.kind, "reply");
  assert.equal(found?.handle, REPLY);
  assert.equal(found?.kind === "reply" ? found.thread.handle : null, THREAD);
});

test("resolveHandle returns null for a string that names nothing", () => {
  assert.equal(resolveHandle(doc(), "999.bm9ib2R5"), null);
});

test("requireHandle refuses a grain the door does not take, naming both grains and the door that works", () => {
  // node:assert's throws() does not return the caught error (it returns undefined), so capturing
  // it for message assertions below needs a try/catch rather than `const err = assert.throws(...)`.
  let err: Error | undefined;
  try {
    requireHandle(doc(), DIR, `reply=${REPLY}`, { accept: ["block"], door: "comment" });
  } catch (e) {
    err = e as Error;
  }
  assert.ok(err, "requireHandle should have thrown");
  assert.match(err.message, /reply/i, "says what it got");
  assert.match(err.message, /block/i, "says what the slot takes");
  assert.match(err.message, /read .*--handles/, "names where the grain it takes is printed");
  assert.doesNotMatch(err.message, /parsePositionId/, "the position parser's vocabulary must never reach a user");
});

test("requireHandle refuses a handle that names nothing, naming the door and where to get a real one", () => {
  // A distinctive door string ("splice-frobnicate") so the assertion fails loudly if the wrong
  // variable is interpolated in place of it (e.g. the raw handle swapped in for the door).
  let err: Error | undefined;
  try {
    requireHandle(doc(), DIR, "999.bm9ib2R5", { accept: ["block"], door: "splice-frobnicate" });
  } catch (e) {
    err = e as Error;
  }
  assert.ok(err, "requireHandle should have thrown for a handle that names nothing");
  assert.match(err.message, /splice-frobnicate/, "names the door it was given");
  assert.match(err.message, /read .*--handles/, "names where the accepted grain is printed, not a dead end");
  assert.doesNotMatch(err.message, /parsePositionId/, "the position parser's vocabulary must never reach a user");
});

test("requireHandle returns the resolution unchanged when the grain is accepted", () => {
  const found = requireHandle(doc(), DIR, `reply=${REPLY}`, { accept: ["thread", "reply"], door: "retract" });
  assert.equal(found.kind, "reply");
  assert.equal(found.handle, REPLY);
});

test("no verb reaches parsePositionId with user input — the leak is closed by construction", () => {
  const src = readFileSync(join(CLI_DIR, "src", "index.ts"), "utf8");
  assert.doesNotMatch(src, /parsePositionId/, "index.ts must route every argument through requireHandle");
});

test("reading.ts no longer exports a second resolver", async () => {
  const reading = await import("../src/reading.ts");
  assert.equal("resolveThread" in reading, false, "absorbed by handles.ts");
  assert.equal("threadHandleExists" in reading, false, "absorbed by handles.ts");
});

test("comment refuses a thread handle by naming the block door", () => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "comment", DIR, `thread=${THREAD}`, "x"],
    { cwd: ROOT, env: ENV, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--handles/);
  assert.doesNotMatch(r.stderr, /parsePositionId/);
});

test("read --thread accepts a reply handle and prints its owning thread", () => {
  const out = zettel(["read", DIR, "--thread", `reply=${REPLY}`]);
  assert.match(out, new RegExp(`thread=${THREAD.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}`));
});

// ---- THE NAMED EXCEPTION, GATED (Julian, 2026-08-11) ----------------------------------------
// `answer` takes a thread handle, a reply handle, OR the wake file printed by
// `watch --next --json`. A wake file is NOT a handle — it is a txn FILENAME under <dir>/txns/ —
// so routing this slot through requireHandle would refuse it and break watch → answer.
//
// A sentence in a plan is a warning; this is the door. A named, tested exception is how a
// uniformity sweep avoids becoming a flattening. No butler is needed: the wake file is already
// on disk the moment the thread's txn is written.
test("answer still accepts a wake FILE, which is not a handle at all", () => {
  const fresh = join(ROOT, "wake.zettel");
  zettel(["init", fresh]);
  zettel(["append", fresh, "Anchor one."]);
  zettel(["append", fresh, "Anchor two."]);
  // `renderBody` pads every handle to the widest one in the listing (annotatedRow's
  // `handleWidth`), so once a second, longer handle exists the shorter one is followed by MORE
  // than one space. A single required space (this file's usual fixture regex) then fails to
  // match it at all, and a bare `\s+` overshoots across the newline into the next row (the same
  // "birth block" trap this file's header comment already warns about, one line different) — so
  // this needs literal spaces, one or more, never a newline.
  const handles = [...zettel(["read", fresh, "--handles"]).matchAll(/^(\d+\.[A-Za-z0-9_-]+) +\S/gm)].map((m) => m[1]!);
  const [b1, b2] = handles.slice(-2);

  // TWO threads, deliberately (M-2, review round 1): a fixture holding only one thread cannot
  // distinguish "the answer landed in the thread the wake file names" from "the answer landed
  // in the only thread there is" — the assertion below would pass even if the wake file's
  // thread lookup were broken.
  //
  // Both threads are opened BARE (empty comment text, so `comment` writes only the
  // thread-creation txn, no reply), and the reply that becomes the wake file comes from its own
  // `reply` call afterward. `wakeContextFromFile` only recognizes a REPLY's ops (they nest
  // inside the island via `path[0].islandId`) — the thread-creation op itself is invisible to
  // it. A single `comment <text>` call writes BOTH files in one shot, and which one
  // `readdirSync` lists first is a filesystem order, not a guarantee, so picking "whichever new
  // file turns up first" was a race that happened to resolve on this machine. Isolating the
  // reply into its own call makes it the only new file, deterministically.
  const t1 = /thread (\S+)/.exec(zettel(["comment", fresh, b1!, ""]))![1]!;
  const t2 = /thread (\S+)/.exec(zettel(["comment", fresh, b2!, ""]))![1]!;
  const before = new Set(readdirSync(join(fresh, "txns")));
  zettel(["reply", fresh, t2, "Opening thread two."]);
  const wakeFile = readdirSync(join(fresh, "txns")).find((f) => !before.has(f) && f.endsWith(".json"))!;
  assert.ok(wakeFile, "the reply must have written a txn to answer against");

  const out = zettel(["answer", fresh, wakeFile, "answered via the wake file"]);
  assert.match(out, /answered/);

  assert.match(zettel(["read", fresh, "--thread", t2]), /answered via the wake file/,
    "the answer must land in the thread the wake file names");
  assert.doesNotMatch(zettel(["read", fresh, "--thread", t1]), /answered via the wake file/,
    "and not spill into the sibling thread the fixture also holds");
});

test("answer refuses a string that is neither a handle nor a wake file, legibly", () => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "answer", DIR, "not-a-thing.json", "x"],
    { cwd: ROOT, env: ENV, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /wake file|thread=|reply=/, "the refusal names all three things this slot takes");
  assert.doesNotMatch(r.stderr, /parsePositionId/);
});

// I-2 (review round 1): the wake-file exemption above was wider than its justification — it was
// granted for FILES, but silently also let wrong-grain HANDLES (e.g. a block handle) fall
// through to the generic "cannot find a comment thread" refusal instead of being diagnosed.
// `answer` × BLOCK must refuse the same way `reply` × BLOCK does: naming the grain and the door.
test("answer refuses a block handle, diagnosing the grain rather than reporting a generic miss", () => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "answer", DIR, BLOCK, "x"],
    { cwd: ROOT, env: ENV, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, new RegExp(`${BLOCK} names a BLOCK`), "names the grain the caller actually passed");
  assert.match(r.stderr, /answer takes a THREAD or REPLY/, "names what this door takes");
  assert.doesNotMatch(r.stderr, /cannot find a comment thread/, "must not fall back to the generic miss for a real handle");
  assert.doesNotMatch(r.stderr, /parsePositionId/);
});
