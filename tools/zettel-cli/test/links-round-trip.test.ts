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
  const names = [...new Set(links.map((l) => l.name))].sort();
  assert.deepEqual(names, [
    "finding-fun-framework", "probe-09-embodied-arm", "probe-template", "terradon-game-thesis",
  ], "every hand-written [[name]] in the real record is found");
  assert.equal(links.length, 7, "all seven occurrences, not just the distinct names");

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

  const resolved = sweep.outboundFor(self).filter((l) => outcomeFor(shelf, l.name).kind === "resolved");
  assert.equal(resolved.length, 3, "[[terradon-game-thesis]] resolves, all three occurrences");

  assert.deepEqual([digestOf(thesis), digestOf(game)], before, "a resolving read changed bytes");
});
