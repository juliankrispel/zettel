// tools/zettel-cli/test/links-round-trip.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { shelfFor } from "../src/shelf.ts";
import { linksIn, outcomeFor } from "../src/links.ts";
import { createSweep, diskIo } from "../src/links-verb.ts";
import { digestOf } from "./txn-digest.ts"; // created in Task 5 — do not redefine it here

const SPECIMEN = join(homedir(), "projects/games/Terradon/docs/zettel/weird-machines-thesis.zettel");
const SIBLING = join(homedir(), "projects/games/Terradon/docs/zettel/terradon-game-thesis.zettel");

test("GATE 4: the corpus that exists today reads as linked, with zero record bytes changed", { skip: !existsSync(SPECIMEN) && "specimen not present on this machine" }, () => {
  // A COPY. The specimen is a real record in another repo and this test must not be able to
  // touch it, whatever it does wrong.
  const root = mkdtempSync(join(tmpdir(), "zettel-links-roundtrip-"));
  const copy = join(root, "weird-machines-thesis.zettel");
  cpSync(SPECIMEN, copy, { recursive: true });

  const before = digestOf(copy);

  const shelf = shelfFor([root]);
  const self = shelf.docs.find((d) => d.path.endsWith("weird-machines-thesis.zettel"))!;
  const sweep = createSweep(diskIo);
  const links = sweep.outboundFor(self);

  // The links that were written by hand, years before anything could read them, are read.
  //
  // ASSERTED AS PROPERTIES, NOT AS COUNTS — and that is a correction, not laziness. This specimen
  // is a LIVING record in another repository, and someone is still writing in it: it stood at 45
  // transactions and 7 occurrences when this gate was written, and at 46 and 8 a few hours later,
  // when a new `[[probe-09-embodied-arm]]` arrived mid-merge and turned this test red. A magic
  // number pinned against a document nobody here controls fails on the day its author adds a
  // link, which is the one day it should be celebrating. What gate 4 actually exists to prove is
  // the byte-identity below; these assertions guard the reading around it without forbidding the
  // record to grow.
  const names = new Set(links.map((l) => l.name));
  assert.ok(names.has("terradon-game-thesis"), "this is the specimen we think it is");
  assert.ok(links.length >= names.size, "occurrences are counted, not deduplicated to distinct names");
  assert.ok(links.length > names.size, "at least one name is cited more than once, as it is in this record");
  for (const link of links) {
    assert.doesNotMatch(link.name, /[[\]]/u, `${JSON.stringify(link.name)} is a name, not a stitched span`);
    assert.notEqual(link.name.trim(), "", "an empty name is not a link");
  }

  // Alone on a shelf, every one of them dangles — and that is the honest reading, not a failure:
  // the neighbours are .md files, which the shelf has never heard of.
  for (const link of links) {
    assert.equal(outcomeFor(shelf, link.name).kind, "dangling", `${link.name} dangles on a shelf of one`);
  }

  assert.equal(digestOf(copy), before, "reading the record changed its bytes");
});

test("GATE 4: with its sibling on the shelf, the link resolves — still zero bytes changed", { skip: !existsSync(SPECIMEN) && "specimen not present on this machine" }, () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-links-roundtrip-pair-"));
  const thesis = join(root, "weird-machines-thesis.zettel");
  const game = join(root, "terradon-game-thesis.zettel");
  // The brief's single cpSync-with-filter form excludes files (only the directory-itself and
  // directories pass the filter, so base.json inside the sibling is dropped) — two plain calls,
  // exactly as the implementer note allows.
  cpSync(SPECIMEN, thesis, { recursive: true });
  cpSync(SIBLING, game, { recursive: true });

  const before = [digestOf(thesis), digestOf(game)];
  const shelf = shelfFor([root]);
  // `.endsWith`, not `===`: shelf.docs stores REALPATHED paths (macOS's tmpdir is a symlink,
  // /var -> /private/var), so a lexical `thesis` built from `root` never matches by equality.
  // Same fix links-resolve.test.ts documents at its top. Unambiguous here — only one doc on
  // this shelf ends with "weird-machines-thesis.zettel".
  const self = shelf.docs.find((d) => d.path.endsWith("weird-machines-thesis.zettel"))!;
  const sweep = createSweep(diskIo);

  // Same reasoning as the gate above: no pinned count against a record still being written in.
  // What matters is that the sibling's presence turns dangling into resolved, and that every
  // resolving occurrence points at the sibling rather than at anything else on the shelf.
  const outbound = sweep.outboundFor(self);
  const resolved = outbound.filter((l) => outcomeFor(shelf, l.name).kind === "resolved");
  assert.ok(resolved.length > 0, "the sibling's presence resolves what dangled without it");
  for (const link of resolved) {
    assert.equal(link.name, "terradon-game-thesis", "the only resolvable name here is the sibling");
    const outcome = outcomeFor(shelf, link.name);
    // `.endsWith`, not `=== game`: the shelf realpaths, and `game` is lexical. Same trap this
    // file already documents above; it has caught three sites on this branch.
    assert.ok(
      outcome.kind === "resolved" && outcome.doc.path.endsWith("terradon-game-thesis.zettel"),
      "it resolves to the sibling record",
    );
  }
  assert.ok(outbound.length > resolved.length, "the .md neighbours still dangle — they are not records");

  assert.deepEqual([digestOf(thesis), digestOf(game)], before, "a resolving read changed bytes");
});
