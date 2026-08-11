import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync, type SpawnSyncReturns } from "node:child_process";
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

// A SECOND THREAD, on its own block. With one thread in the record, "a target inside this thread"
// and "a target that exists at all" are the same predicate, and the four-argument form's
// containment promise cannot be tested at all.
zettel(["append", DIR, "A separate argument begins here."]);
const BLOCK2 = /^(\d+\.[A-Za-z0-9_-]+) +A separate/m.exec(zettel(["read", DIR, "--handles"]))![1]!;
zettel(["comment", DIR, BLOCK2, "Does this one hold?"]);
const THREAD2 = [...zettel(["read", DIR, "--comments"]).matchAll(/thread=(\S+)/g)].map((m) => m[1]!).at(-1)!;
zettel(["reply", DIR, THREAD2, "A beat in the other thread."]);
const REPLY2 = [...zettel(["read", DIR, "--thread", THREAD2]).matchAll(/reply=(\S+)/g)].map((m) => m[1]!).at(-1)!;

// Both spellings, everywhere below. The bare form is what `react` and `retract` print; the
// labelled form is the spelling this whole slice is about, and it is the one the field report
// pasted. A guard that only sees one of them is half a guard.
const spellings = (label: string, handle: string): readonly string[] => [handle, `${label}=${handle}`];

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Every chip on every line of the whole record, so a stray reaction anywhere is visible. */
const reactionState = (): string => zettel(["read", DIR, "--comments", "--show-deleted"]) +
  zettel(["read", DIR, "--thread", THREAD]) + zettel(["read", DIR, "--thread", THREAD2]);

const refuses = (argv: readonly string[]): SpawnSyncReturns<string> => {
  const before = reactionState();
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...argv], { cwd: ROOT, env: ENV, encoding: "utf8" });
  assert.notEqual(r.status, 0, `accepted an argv it must refuse: ${argv.join(" ")}\n${r.stdout}`);
  // RECORD STATE, not the exit code. A refusal that throws AFTER writing is worse than the bug:
  // the record is an append-only one, so a reaction written by a "failed" command is permanent
  // and the caller has been told it did not happen.
  assert.equal(reactionState(), before, `${argv.join(" ")}: a refusal must write NOTHING`);
  return r;
};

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

// ---- THE TWO SILENT-SUCCESS PATHS THE ARITY CHANGE OPENED --------------------------------------
//
// Making the emoji the LAST argument bought the three-argument form, and cost the arity check that
// used to stand behind it. Both of these live where the 47-cell grammar gate structurally cannot
// look: that matrix varies the SPELLING of a handle across every slot, but it never OMITS an
// argument and never varies `react`'s FIRST positional — so neither shape is a spelling, and
// neither belongs in the matrix. They belong here, with `react`'s other arity rules, which is also
// where the reader who has just been refused will come looking.

test("react refuses a handle in the emoji slot rather than writing it into the record as a chip", () => {
  // On main this argv was one positional short and hit usage(); with the emoji last, the TARGET
  // slides into the emoji slot, and an emoji is validated nowhere — the literal handle string
  // would become a permanent reaction chip on an append-only record, reported as a success.
  for (const spelling of spellings("reply", REPLY)) {
    const r = refuses(["react", DIR, THREAD, spelling]);
    assert.match(r.stderr, new RegExp(`${esc(spelling)} names a REPLY`), "names the argument it got, as given");
    assert.match(r.stderr, /last argument is the EMOJI/, "and says which slot it landed in");
    assert.match(r.stderr, /Three arguments react to the handle itself: 'zettel react/, "shows the 3-arg form");
    assert.match(r.stderr, /Four name a thread and a separate target within it: 'zettel react/, "shows the 4-arg form");
    assert.doesNotMatch(r.stderr, /parsePositionId/);
  }
  // The chip that would have been written is not in the record under ANY rendering.
  assert.doesNotMatch(zettel(["read", DIR, "--comments"]), new RegExp(`${esc(REPLY)}\\d`), "no handle-as-chip survived");
});

test("react refuses a handle in the emoji slot when the first positional is a REPLY too", () => {
  // The other half of the omission: `react <dir> <reply> <thread>` reads as a plausible
  // three-argument call, and the first positional's own grain is fine, so only the emoji slot's
  // guard can catch it.
  for (const spelling of spellings("thread", THREAD2)) {
    const r = refuses(["react", DIR, `reply=${REPLY}`, spelling]);
    assert.match(r.stderr, new RegExp(`${esc(spelling)} names a THREAD`));
    assert.match(r.stderr, /last argument is the EMOJI/);
  }
});

test("react's four-argument form refuses a target that lives in another thread, and writes nothing", () => {
  // `react` promises "a separate target WITHIN it" (src/help.ts) and `retract`'s two-positional
  // form enforces exactly this. Unchecked, the reaction is written against a thread that does not
  // contain the target: it renders NOWHERE, and the caller is told it worked — which is why the
  // assertion below is on the record, not on the exit code.
  for (const spelling of spellings("reply", REPLY2)) {
    const r = refuses(["react", DIR, `thread=${THREAD}`, spelling, "🌊"]);
    assert.match(r.stderr, new RegExp(`${esc(REPLY2)} is a REPLY in thread ${esc(THREAD2)}`), "names where it actually lives");
    assert.match(r.stderr, new RegExp(`not a target in ${esc(THREAD)}`), "and the thread it was offered to");
    assert.match(
      r.stderr,
      new RegExp(`'zettel react ${esc(DIR)} ${esc(REPLY2)} 🌊'`),
      "and the command that does work — the same shape retract's cross-thread refusal offers",
    );
  }
  assert.doesNotMatch(zettel(["read", DIR, "--thread", THREAD]), /🌊/, "no chip landed in the thread that was named");
  assert.doesNotMatch(zettel(["read", DIR, "--thread", THREAD2]), /🌊/, "and none in the one the target lives in");
});

test("react's four-argument form refuses a DIFFERENT thread as its target", () => {
  // target == thread is legal (it reacts to the opening comment), so the check cannot be "the
  // target is not a reply of this thread" — a second thread's handle is just as much a target
  // that this thread does not contain.
  for (const spelling of spellings("thread", THREAD2)) {
    const r = refuses(["react", DIR, THREAD, spelling, "🌊"]);
    assert.match(r.stderr, new RegExp(`${esc(THREAD2)} is a different THREAD`));
    assert.match(r.stderr, new RegExp(`not a target in ${esc(THREAD)}`));
  }
});

test("the four-argument form still accepts the thread's own handle as its target", () => {
  // The containment check must not eat the documented `target == thread` case. Without this the
  // two refusals above are satisfiable by refusing everything.
  zettel(["react", DIR, `thread=${THREAD2}`, `thread=${THREAD2}`, "🛎"]);
  assert.match(zettel(["read", DIR, "--thread", THREAD2]).split("\n")[0]!, /🛎1/);
});

test("resolve refuses a block handle without the parser's vocabulary", () => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "resolve", DIR, BLOCK],
    { cwd: ROOT, env: ENV, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /BLOCK/);
  assert.doesNotMatch(r.stderr, /parsePositionId/);
});
