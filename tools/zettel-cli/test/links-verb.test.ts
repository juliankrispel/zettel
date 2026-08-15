import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { doc, marker, text, pid, type Doc } from "@zettel/model";
import { createSweep, backlinksTo, diskIo } from "../src/links-verb.ts";
import { shelve } from "../src/shelf-names.ts";
import { shelfFor } from "../src/shelf.ts";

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

const SOURCE_DIR = join(REPLY_ROOT, "source.zettel");
const TARGET_DIR = join(REPLY_ROOT, "target.zettel");
zettel(["init", SOURCE_DIR]);
zettel(["init", TARGET_DIR]);
// The BODY carries no link — only the reply does, so a body-only sweep finds nothing.
zettel(["append", SOURCE_DIR, "The argument begins here."]);
// `zettel init` leaves one deliberately-empty birth block that --handles prints FIRST, so a bare
// handle regex grabs the empty one. Requiring a space + non-space after the handle selects the
// row that actually has text. (Lifted from find-replies.test.ts, where it is load-bearing.)
const BLOCK = /^(\d+\.[A-Za-z0-9_-]+) \S/m.exec(zettel(["read", SOURCE_DIR, "--handles"]))![1]!;
zettel(["comment", SOURCE_DIR, BLOCK, "Opening remark."]);
const THREAD = /thread=(\S+)/.exec(zettel(["read", SOURCE_DIR, "--comments"]))![1]!;
zettel(["reply", SOURCE_DIR, THREAD, "This bears on [[target]] directly."]);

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
