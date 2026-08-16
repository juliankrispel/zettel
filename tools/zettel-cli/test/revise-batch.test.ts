import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// `revise --batch`: N surgical edits landing as ONE attributed act. See
// .superpowers/sdd/2026-08-15-structured-writes-v2-slice-one/task-8-brief.md.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const envFor = (seat: string): NodeJS.ProcessEnv => ({ ...process.env, ZETTEL_AGENT: seat });

const runAs = (seat: string, args: readonly string[], opts: { input?: string } = {}) =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    env: envFor(seat), stdio: "pipe", ...(opts.input === undefined ? {} : { input: opts.input }),
  });

// `cli`/`cliAs` both take `dir` first for readability at call sites, even though the record
// directory always also appears in `args` -- matching the shape used throughout this task's
// brief verbatim.
const cli = (_dir: string, args: readonly string[], opts: { input?: string } = {}) => runAs("julian", args, opts);
const cliAs = (seat: string, _dir: string, args: readonly string[], opts: { input?: string } = {}) =>
  runAs(seat, args, opts);

const seeded = (text: string): string => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-revise-batch-")), "record.zettel");
  runAs("julian", ["init", dir]);
  runAs("julian", ["append", dir, text]);
  return dir;
};

const rows = (dir: string): Array<Record<string, string>> =>
  cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

// The seeded fixture's ONE non-empty body block -- `init` leaves a single empty paragraph, and
// `seeded` appends exactly one more block, so the first row carrying text is always it.
const blockHandle = (dir: string): string => {
  const row = rows(dir).find((r) => r["text"] !== "");
  assert.ok(row, `seeded fixture has no non-empty block reading in ${dir}`);
  return row!["handle"]!;
};

// Every row on one `read --handles --json` snapshot carries the SAME frozen reading token
// (structured-writes.test.ts's "JSON block readings carry one frozen reading token"), so any row
// answers this.
const readingToken = (dir: string): string => {
  const row = rows(dir)[0];
  assert.ok(row, `no block reading in ${dir}`);
  return row!["reading"]!;
};

const txnCount = (dir: string): number =>
  (readdirSync(join(dir, "txns"), { recursive: true }) as string[]).filter((n) => n.endsWith(".json")).length;

test("two corrections land as ONE transaction, one attributed act", () => {
  const dir = seeded("teh cat sat on teh mat");
  try {
    const before = txnCount(dir);
    const reading = readingToken(dir);
    cli(dir, ["revise", "--reading", reading, "--batch", "-", dir], {
      input: JSON.stringify([
        { block: blockHandle(dir), old: "teh cat", new: "the cat" },
        { block: blockHandle(dir), old: "teh mat", new: "the mat" },
      ]),
    });
    assert.equal(txnCount(dir), before + 1, "one act, one transaction");
    assert.match(cli(dir, ["read", dir]).toString(), /the cat sat on the mat/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a refusing entry refuses the WHOLE act, and names the entry", () => {
  const dir = seeded("alpha beta");
  try {
    const before = readdirSync(join(dir, "txns")).sort();
    assert.throws(
      () => cli(dir, ["revise", "--reading", readingToken(dir), "--batch", "-", dir], {
        input: JSON.stringify([
          { block: blockHandle(dir), old: "alpha", new: "ALPHA" },
          { block: blockHandle(dir), old: "nowhere", new: "x" },
        ]),
      }),
      /entry 2 .*"nowhere" does not occur/s,
    );
    // Directory LISTING equality, not merely the count: a refused act that wrote one file and
    // removed another would satisfy a count and still be a catastrophe.
    assert.deepEqual(readdirSync(join(dir, "txns")).sort(), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a duplicate match inside a batch prints v1's span tokens, prefixed by the entry", () => {
  const dir = seeded("one one");
  try {
    assert.throws(
      () => cli(dir, ["revise", "--reading", readingToken(dir), "--batch", "-", dir], {
        input: JSON.stringify([{ block: blockHandle(dir), old: "one", new: "1" }]),
      }),
      /entry 1 .*occurs 2 times.*span=/s,
    );
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// FIX ROUND 1: the owner ruled that dropping requires TRANSACTION-LOG evidence
// (`alreadyApplied`'s txn-history scan), never substring presence of `new` elsewhere in the
// block. So this test now retries against the SAME reading the real write used (exactly like
// v1's own "repeating the identical named request" idempotency test) -- entry 2's `old` is
// still findable in that frozen snapshot, `quotedTarget` resolves it, and `alreadyApplied` finds
// the matching diff already landed as a later transaction. That is real evidence, not a guess.
test("already-applied entries are DROPPED via transaction-log evidence, and named", () => {
  const dir = seeded("aaa bbb ccc");
  try {
    const stale = readingToken(dir);
    cli(dir, ["revise", "--reading", stale, "--old", "bbb", "--new", "BBB", dir, blockHandle(dir)]);
    const out = cli(dir, ["revise", "--reading", stale, "--batch", "-", dir], {
      input: JSON.stringify([
        { block: blockHandle(dir), old: "aaa", new: "AAA" },
        { block: blockHandle(dir), old: "bbb", new: "BBB" },
      ]),
    }).toString();
    assert.match(out, /entry 2 already applied/, "names WHICH entry, never a bare count");
    assert.doesNotMatch(out, /1 already applied\b/, "a count alone is a blind receipt");
    assert.match(cli(dir, ["read", dir]).toString(), /AAA BBB ccc/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an all-already-applied batch inherits v1 verbatim: no file, no empty transaction", () => {
  const dir = seeded("zzz");
  try {
    const stale = readingToken(dir);
    cli(dir, ["revise", "--reading", stale, "--old", "zzz", "--new", "ZZZ", dir, blockHandle(dir)]);
    const before = readdirSync(join(dir, "txns")).sort();
    const out = cli(dir, ["revise", "--reading", stale, "--batch", "-", dir], {
      input: JSON.stringify([{ block: blockHandle(dir), old: "zzz", new: "ZZZ" }]),
    }).toString();
    assert.match(out, /already applied/);
    assert.deepEqual(readdirSync(join(dir, "txns")).sort(), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// THE REPRODUCED FALSE POSITIVE (fix round 1, Critical): `old` never occurred in the block at
// all -- not "moved on since a stale reading", genuinely never there. Before this fix, `new`
// happening to occur elsewhere in the block ("hello" is a substring of "hello world") made this
// silently DROP as "already applied" and write nothing, reporting success for work that never
// happened. It must now refuse, by name, exactly like a single `revise --old/--new` would.
test("an old text that never existed refuses, even though new text occurs elsewhere in the block", () => {
  const dir = seeded("hello world");
  try {
    const before = readdirSync(join(dir, "txns")).sort();
    assert.throws(
      () => cli(dir, ["revise", "--reading", readingToken(dir), "--batch", "-", dir], {
        input: JSON.stringify([{ block: blockHandle(dir), old: "goodbye world", new: "hello" }]),
      }),
      /entry 1 .*"goodbye world" does not occur/s,
    );
    assert.deepEqual(readdirSync(join(dir, "txns")).sort(), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("merge is the default in a batch, exactly as it is for one revise", () => {
  const dir = seeded("head middle tail");
  try {
    const stale = readingToken(dir);
    cli(dir, ["append", dir, "an unrelated peer write"]);   // moves the record on
    cli(dir, ["revise", "--reading", stale, "--batch", "-", dir], {
      input: JSON.stringify([{ block: blockHandle(dir), old: "middle", new: "MIDDLE" }]),
    });
    assert.match(cli(dir, ["read", dir]).toString(), /head MIDDLE tail/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--require-fresh applies to the whole act and names the touching seat", () => {
  const dir = seeded("head middle tail");
  try {
    const stale = readingToken(dir);
    cliAs("peer", dir, ["revise", "--reading", stale, "--old", "middle", "--new", "MIDDLE", dir, blockHandle(dir)]);
    assert.throws(
      () => cli(dir, ["revise", "--reading", stale, "--require-fresh", "--batch", "-", dir], {
        input: JSON.stringify([{ block: blockHandle(dir), old: "middle", new: "CENTRE" }]),
      }),
      /entry 1 .*peer/s,
    );
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// REPRODUCED (final whole-branch review, Important 2): entries resolve independently against one
// frozen reading, so nothing stopped two of them from naming overlapping live text. Before the
// fix, `abc`->X, `bcd`->Y on "abcdef" wrote "XYef" and reported "2 written" -- a result neither
// entry asked for, reported as success.
test("overlapping entries refuse the whole batch and write nothing", () => {
  const dir = seeded("abcdef");
  try {
    const before = readdirSync(join(dir, "txns")).sort();
    assert.throws(
      () => cli(dir, ["revise", "--reading", readingToken(dir), "--batch", "-", dir], {
        input: JSON.stringify([
          { block: blockHandle(dir), old: "abc", new: "X" },
          { block: blockHandle(dir), old: "bcd", new: "Y" },
        ]),
      }),
      /entries 1 and 2 target overlapping text/,
    );
    // Directory LISTING equality, not merely the count -- same standard as every other
    // "refuse the whole act" test in this file.
    assert.deepEqual(readdirSync(join(dir, "txns")).sort(), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// REPRODUCED: `abc`->X, `abc`->Y on the same block resolved both against the SAME span (a total
// overlap, not a partial one) and wrote "YXdef", again reporting "2 written" for a result neither
// entry asked for. A duplicate target is the degenerate case of the same overlap scan.
test("duplicate-target entries refuse the whole batch and write nothing", () => {
  const dir = seeded("abcdef");
  try {
    const before = readdirSync(join(dir, "txns")).sort();
    assert.throws(
      () => cli(dir, ["revise", "--reading", readingToken(dir), "--batch", "-", dir], {
        input: JSON.stringify([
          { block: blockHandle(dir), old: "abc", new: "X" },
          { block: blockHandle(dir), old: "abc", new: "Y" },
        ]),
      }),
      /entries 1 and 2 target overlapping text/,
    );
    assert.deepEqual(readdirSync(join(dir, "txns")).sort(), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a non-overlapping multi-entry batch still succeeds", () => {
  const dir = seeded("abcdef ghijkl mnopqr");
  try {
    const before = txnCount(dir);
    cli(dir, ["revise", "--reading", readingToken(dir), "--batch", "-", dir], {
      input: JSON.stringify([
        { block: blockHandle(dir), old: "abcdef", new: "AAA" },
        { block: blockHandle(dir), old: "ghijkl", new: "BBB" },
        { block: blockHandle(dir), old: "mnopqr", new: "CCC" },
      ]),
    });
    assert.equal(txnCount(dir), before + 1, "one act, one transaction");
    assert.match(cli(dir, ["read", dir]).toString(), /AAA BBB CCC/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an entry with neither addressing form, or with both, refuses", () => {
  const dir = seeded("x");
  try {
    for (const entry of [{ new: "y" }, { block: blockHandle(dir), old: "x", at: "span:z", new: "y" }]) {
      assert.throws(
        () => cli(dir, ["revise", "--reading", readingToken(dir), "--batch", "-", dir], { input: JSON.stringify([entry]) }),
        /entry 1 .*exactly one of/s,
      );
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
