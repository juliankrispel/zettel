import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// THE RESOLVER'S OWN GATE. What is on trial here is the ANSWER TO "what is this string",
// separately from any verb — because the defect this slice fixes was three verbs each
// answering that question differently, and a resolver that is only tested through verbs
// can drift back into three answers without any test noticing.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-retract-grain-"));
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

// THE LAW'S GATE (spec § Law: the handle's grain governs). The obvious fix for the finding —
// falling requireThreadHandle back to resolveThread — makes `resolve` work AND hands a
// THREAD-WIDE retraction, with a success message as the receipt, to the person hunting a reply
// handle in order to retract that reply. So every assertion below reads the RECORD back.
// An exit-code assertion would pass on exactly the defect this test exists to catch.

const readThreadOut = (): string => zettel(["read", DIR, "--thread", THREAD]);

test("a reply handle in retract's only slot retracts THAT REPLY, and not the thread", () => {
  const before = readThreadOut();
  assert.match(before, new RegExp(`reply=${REPLY.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}`));

  const out = zettel(["retract", DIR, `reply=${REPLY}`]);
  assert.match(out, /retracted reply/, "the success line names the grain it acted on");

  const after = zettel(["read", DIR, "--comments", "--show-deleted"]);
  assert.doesNotMatch(after, /\[retracted by [^\]]*\] “/, "the THREAD must still be live");
  assert.match(after, /\[retracted by julian\]/, "the reply is retracted");

  // The sibling beat is untouched — the widening this law forbids would take it too.
  const survivor = REPLIES.find((h) => h !== REPLY)!;
  assert.match(after, new RegExp(`reply=${survivor.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}`));
  assert.doesNotMatch(
    after.split("\n").find((l) => l.includes(survivor)) ?? "",
    /\[retracted/,
    "a sibling beat must not be retracted by a retraction aimed at its neighbour",
  );
});

test("a bare reply handle works identically — the label is never load-bearing", () => {
  const fresh = join(ROOT, "bare.zettel");
  zettel(["init", fresh]);
  zettel(["append", fresh, "Anchor."]);
  const b = /^(\d+\.[A-Za-z0-9_-]+) \S/m.exec(zettel(["read", fresh, "--handles"]))![1]!;
  zettel(["comment", fresh, b, "Opening."]);
  const t = /thread=(\S+)/.exec(zettel(["read", fresh, "--comments"]))![1]!;
  zettel(["reply", fresh, t, "A beat."]);
  const r = [...zettel(["read", fresh, "--thread", t]).matchAll(/reply=(\S+)/g)].map((m) => m[1]!).at(-1)!;

  const out = zettel(["retract", fresh, r]);
  assert.match(out, /retracted reply/);
});

test("a thread handle still retracts the thread", () => {
  const fresh = join(ROOT, "thread.zettel");
  zettel(["init", fresh]);
  zettel(["append", fresh, "Anchor."]);
  const b = /^(\d+\.[A-Za-z0-9_-]+) \S/m.exec(zettel(["read", fresh, "--handles"]))![1]!;
  zettel(["comment", fresh, b, "Opening."]);
  const t = /thread=(\S+)/.exec(zettel(["read", fresh, "--comments"]))![1]!;

  const out = zettel(["retract", fresh, `thread=${t}`]);
  assert.match(out, /retracted thread/);
});

test("the two-positional form is unchanged, and accepts labelled handles", () => {
  const fresh = join(ROOT, "two.zettel");
  zettel(["init", fresh]);
  zettel(["append", fresh, "Anchor."]);
  const b = /^(\d+\.[A-Za-z0-9_-]+) \S/m.exec(zettel(["read", fresh, "--handles"]))![1]!;
  zettel(["comment", fresh, b, "Opening."]);
  const t = /thread=(\S+)/.exec(zettel(["read", fresh, "--comments"]))![1]!;
  zettel(["reply", fresh, t, "A beat."]);
  const r = [...zettel(["read", fresh, "--thread", t]).matchAll(/reply=(\S+)/g)].map((m) => m[1]!).at(-1)!;

  // The exact invocation from the finding's transcript, which today dies in parsePositionId.
  const out = zettel(["retract", fresh, `thread=${t}`, `reply=${r}`]);
  assert.match(out, /retracted reply/);
});

test("a block handle in retract's slot refuses, naming the verb that takes a block", () => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "retract", DIR, BLOCK],
    { cwd: ROOT, env: ENV, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /BLOCK/);
  assert.doesNotMatch(r.stderr, /parsePositionId/);
});

test("a reply from another thread refuses in the two-positional form", () => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "retract", DIR, THREAD, "999.bm9ib2R5"],
    { cwd: ROOT, env: ENV, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stderr, /parsePositionId/);
});
