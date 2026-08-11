import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// `resolve` can only ever act on a THREAD, so a reply handle in its slot is a COURTESY — it
// resolves the reply's owning thread rather than refusing. An unannounced courtesy is exactly
// the silent grain change the slice forbids, so `resolve`'s success line must say which thread
// it actually resolved, and how it got there. `react`'s three-argument form is additive: the
// handle's grain governs which thread/target pair gets reacted to, and the four-argument form
// stays byte-for-byte what it was.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-resolve-react-"));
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

test("resolve accepts a reply handle as an ANNOUNCED courtesy — silence is the defect", () => {
  const out = zettel(["resolve", DIR, `reply=${REPLY}`]);
  assert.match(out, /resolved/);
  assert.match(out, new RegExp(THREAD.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")), "names the thread it actually resolved");
  assert.match(out, /via/, "says the grain changed, per the spec's announcement rule");
  assert.match(zettel(["read", DIR, "--comments"]), /\[resolved\]/);
});

test("react's three-argument form reacts to the reply the handle names", () => {
  zettel(["react", DIR, `reply=${REPLY}`, "👍"]);
  const line = zettel(["read", DIR, "--thread", THREAD]).split("\n").find((l) => l.includes(REPLY))!;
  assert.match(line, /👍1/, "the chip lands on the beat the handle named");
});

test("react's three-argument form on a thread handle reacts to the opening comment", () => {
  zettel(["react", DIR, `thread=${THREAD}`, "🎯"]);
  const head = zettel(["read", DIR, "--thread", THREAD]).split("\n")[0]!;
  assert.match(head, /🎯1/);
});

test("react's four-argument form is unchanged, and no longer leaks the parser", () => {
  const out = zettel(["react", DIR, `thread=${THREAD}`, `reply=${REPLY}`, "🔥"]);
  assert.match(out, /reacted/);
  const line = zettel(["read", DIR, "--thread", THREAD]).split("\n").find((l) => l.includes(REPLY))!;
  assert.match(line, /🔥1/);
});

test("react's four-argument form refuses a reply handle in the first slot, naming the three-argument alternative, and writes nothing", () => {
  const before = zettel(["read", DIR, "--thread", THREAD]);
  const r = spawnSync(
    "node", ["--import", TSX_LOADER, CLI_ENTRY, "react", DIR, `reply=${REPLY}`, `thread=${THREAD}`, "⭐"],
    { cwd: ROOT, env: ENV, encoding: "utf8" },
  );
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /names a REPLY/, "names the grain it actually got");
  assert.match(r.stderr, /four-argument form takes a THREAD first/, "says why that grain doesn't fit here");
  assert.match(
    r.stderr,
    new RegExp(`zettel react ${DIR.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")} ${REPLY.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")} ⭐`),
    "names the working three-argument alternative — the reader's next command",
  );
  assert.doesNotMatch(r.stderr, /parsePositionId/);
  const after = zettel(["read", DIR, "--thread", THREAD]);
  assert.equal(after, before, "a refusal must write NO reaction — a txn after a throw is worse than the defect this branch prevents");
});

test("resolve refuses a block handle without the parser's vocabulary", () => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "resolve", DIR, BLOCK],
    { cwd: ROOT, env: ENV, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /BLOCK/);
  assert.doesNotMatch(r.stderr, /parsePositionId/);
});
