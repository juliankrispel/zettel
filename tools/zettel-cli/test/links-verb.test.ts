import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { doc, marker, text, pid, type Doc } from "@zettel/model";
import { createSweep, backlinksTo, diskIo } from "../src/links-verb.ts";
import { shelve } from "../src/shelf-names.ts";
import { shelfFor } from "../src/shelf.ts";
import { digestOf } from "./txn-digest.ts";

const docWithLink = (name: string): Doc =>
  doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), `points at [[${name}]] here`));

test("GATE 6: a record that gains a txn is re-swept; one that has not is not", () => {
  const shelf = shelve(["/r/source.zettel", "/r/target.zettel"]);
  const source = shelf.docs.find((d) => d.name === "source")!;

  let txns = 1;
  const io = { countTxns: () => txns, loadDoc: () => docWithLink("target") };
  const sweep = createSweep(io);

  sweep.outboundFor(source);
  assert.equal(sweep.sweeps(), 1, "first read sweeps");

  sweep.outboundFor(source);
  assert.equal(sweep.sweeps(), 1, "an unchanged record is NOT re-swept");

  txns = 2; // the record gained a transaction
  sweep.outboundFor(source);
  assert.equal(sweep.sweeps(), 2, "a changed record IS re-swept");
});

test("GATE 6: the cache does not load a doc it is not going to scan", () => {
  const shelf = shelve(["/r/source.zettel"]);
  const source = shelf.docs[0]!;
  let loads = 0;
  const sweep = createSweep({ countTxns: () => 1, loadDoc: () => { loads++; return docWithLink("x"); } });

  sweep.outboundFor(source);
  sweep.outboundFor(source);
  assert.equal(loads, 1, "the expensive load is what the cache is for — a hit must not pay it");
});

test("GATE 6: countTxns refuses a real error instead of reading it as zero", () => {
  // A REAL EACCES, not a mock: an unreadable `txns` directory (mode 0o000) is a genuine failure
  // distinct from "no txns directory yet" (ENOENT/ENOTDIR, which legitimately reads as zero for a
  // freshly-born record). If this had been swallowed the way the bare `catch { return 0 }` used
  // to, the cache would key on a false zero, cache {txns: 0, links: []}, and hit forever — a
  // record with real content permanently and silently reporting no links.
  const root = mkdtempSync(join(tmpdir(), "zettel-links-eacces-"));
  const dir = join(root, "locked.zettel");
  mkdirSync(join(dir, "txns"), { recursive: true });
  chmodSync(join(dir, "txns"), 0o000);
  try {
    assert.throws(
      () => diskIo.countTxns(dir),
      (err: unknown) => err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "EACCES",
      "an unreadable txns directory must throw, not read as zero",
    );
  } finally {
    chmodSync(join(dir, "txns"), 0o755); // restore so temp-dir cleanup can remove it
  }
});

// GATE 7's fixture, built with the CLI on disk — not hand-assembled. A comment thread is an
// island plus reply blocks plus marks, and hand-building one merely resembles what readThreads
// actually reads. Mirrors find-replies.test.ts. No server runs in this file, so execFileSync
// is safe here.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const REPLY_ROOT = mkdtempSync(join(tmpdir(), "zettel-links-reply-"));
const REPLY_ENV = {
  ...process.env, ZETTEL_AGENT: "julian",
  XDG_CONFIG_HOME: join(REPLY_ROOT, "config"), ZETTEL_NO_BROWSER: "1",
};
const zettel = (args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args],
    { cwd: REPLY_ROOT, env: REPLY_ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
// Alias for the `zettel links` verb tests below — `run` is what a reader of the CLI's own
// output would call it, and it is exactly the same harness `find.test.ts` already uses.
const run = zettel;

const SOURCE = join(REPLY_ROOT, "source.zettel");
const TARGET = join(REPLY_ROOT, "target.zettel");
zettel(["init", SOURCE]);
zettel(["init", TARGET]);
// `zettel links` reads through the configured roots, not the `shelfFor([REPLY_ROOT])` GATE 7
// builds by hand below — so the CLI itself needs REPLY_ROOT on its shelf.
zettel(["roots", "add", REPLY_ROOT]);
// The BODY carries no link — only the reply does, so a body-only sweep finds nothing.
zettel(["append", SOURCE, "The argument begins here."]);
// `zettel init` leaves one deliberately-empty birth block that --handles prints FIRST, so a bare
// handle regex grabs the empty one. Requiring a space + non-space after the handle selects the
// row that actually has text. (Lifted from find-replies.test.ts, where it is load-bearing.)
const BLOCK = /^(\d+\.[A-Za-z0-9_-]+) \S/m.exec(zettel(["read", SOURCE, "--handles"]))![1]!;
zettel(["comment", SOURCE, BLOCK, "Opening remark."]);
const THREAD = /thread=(\S+)/.exec(zettel(["read", SOURCE, "--comments"]))![1]!;
zettel(["reply", SOURCE, THREAD, "This bears on [[target]] directly."]);
// A dangling name alongside the resolving one: task 5's exclusion test needs SOURCE to carry
// both, or "only a RESOLVED link is a backlink" would pass without proving anything.
zettel(["append", SOURCE, "It also gestures at [[no-such-record]], which nothing answers to."]);

test("GATE 7: a [[name]] in a margin reply appears in the target's backlinks with its thread handle", () => {
  const shelf = shelfFor([REPLY_ROOT]);
  const target = shelf.docs.find((d) => d.name === "target")!;
  const found = backlinksTo(shelf, target, createSweep(diskIo));

  assert.equal(found.length, 1, "the reply is a link source");
  assert.equal(found[0]!.from.name, "source");
  assert.equal(found[0]!.site.kind, "reply");
  assert.ok(found[0]!.site.kind === "reply" && found[0]!.site.thread.length > 0, "carries its thread handle");
  assert.match(found[0]!.snippet, /\[\[target\]\]/, "the sentence around the citation");
});

// ---- Task 5: `zettel links <dir> [--json]`, the verb itself -----------------

test("links prints outbound occurrences, each labelled with its outcome", () => {
  const out = run(["links", SOURCE]);
  assert.match(out, /resolved\s+target/);
  assert.match(out, /dangling\s+no-such-record/);
});

test("links --json emits one object per line, both directions", () => {
  const rows = run(["links", SOURCE, "--json"]).trim().split("\n").map((l) => JSON.parse(l));
  const outbound = rows.filter((r) => r.direction === "outbound");
  assert.ok(outbound.some((r) => r.name === "target" && r.outcome === "resolved"));
  assert.ok(outbound.some((r) => r.outcome === "dangling"));
});

test("links on the target shows the source as inbound", () => {
  const rows = run(["links", TARGET, "--json"]).trim().split("\n").map((l) => JSON.parse(l));
  const inbound = rows.filter((r) => r.direction === "inbound");
  assert.equal(inbound.length, 1);
  assert.equal(inbound[0].record, "source");
  assert.ok(inbound[0].snippet.includes("[[target]]"));
});

test("GATE 5: reading never writes — a full links reading leaves every txn directory byte-identical", () => {
  const digest = (): string => digestOf(SOURCE) + digestOf(TARGET);
  const before = digest();
  run(["links", SOURCE]);
  run(["links", TARGET, "--json"]);
  assert.equal(digest(), before, "a links reading wrote to a record");
});

// Carried from Task 4's review: backlinksTo excludes non-resolved names by construction, and
// nothing exercised that. A dangling name points at nothing and an ambiguous one points at
// several; neither is a citation of this record.
test("only a RESOLVED link is a backlink — dangling and ambiguous names cite nothing", () => {
  const rows = run(["links", TARGET, "--json"]).trim().split("\n").map((l) => JSON.parse(l));
  const inbound = rows.filter((r) => r.direction === "inbound");
  // SOURCE contains a dangling [[no-such-record]] alongside its resolving [[target]]. If
  // exclusion were broken, the dangling name would surface as an inbound row here too.
  assert.equal(inbound.length, 1, "exactly the one resolving citation, not the dangling one");
  assert.equal(inbound[0].record, "source");
});

// ---- Fix round 1 — Finding 1: the off-shelf branch must be distinguishable in --json ----------

// A record that exists and is readable, but lives OUTSIDE every configured root. `REPLY_ROOT` is
// the one root the fixture's config knows about (added above), so a record minted elsewhere is
// off-shelf by construction — no root ever names its folder.
const OFF_SHELF_ROOT = mkdtempSync(join(tmpdir(), "zettel-links-offshelf-"));
const OFF_SHELF = join(OFF_SHELF_ROOT, "orphan.zettel");
zettel(["init", OFF_SHELF]);

test("links --json on an off-shelf record marks inbound unknown, and stdout is never empty", () => {
  const out = run(["links", OFF_SHELF, "--json"]);
  assert.notEqual(out.trim(), "", "an off-shelf record's --json reading must not be empty stdout");
  const rows = out.trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(
    rows.some((r) => r.direction === "inbound" && r.unknown === true),
    `a script must be able to detect the off-shelf case, got: ${out}`,
  );
});

test("links on an off-shelf record prints the explanatory sentence in text mode", () => {
  const out = run(["links", OFF_SHELF]);
  assert.match(out, /not under your configured roots/);
});

// ---- Fix round 1 — Finding 2: a nonexistent directory gets the CLI's normal refusal -----------

test("links on a nonexistent directory gives the CLI's standard refusal, not a raw ENOENT", () => {
  const missing = join(REPLY_ROOT, "does-not-exist.zettel");
  let caught: unknown;
  try {
    run(["links", missing]);
    assert.fail("expected 'zettel links' on a nonexistent directory to throw");
  } catch (err) {
    caught = err;
  }
  const text = String((caught as { stderr?: Buffer | string }).stderr ?? caught);
  assert.match(text, /no base\.json in/, `must produce the CLI's normal refusal, got: ${text}`);
  assert.doesNotMatch(text, /ENOENT|lstat/, `must not leak a raw filesystem error, got: ${text}`);
});
