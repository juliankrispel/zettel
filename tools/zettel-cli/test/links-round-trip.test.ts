// tools/zettel-cli/test/links-round-trip.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { shelfFor } from "../src/shelf.ts";
import { outcomeFor } from "../src/links.ts";
import { createSweep, diskIo } from "../src/links-verb.ts";
import { digestOf } from "./txn-digest.ts"; // created in Task 5 — do not redefine it here

// GATE 4 reads a REAL, hand-authored record whose `[[links]]` were written years before anything
// here could read them. That is the whole point of it: links-resolve and links-verb prove the
// reader against fixtures built to be read, and this proves it against prose that was never
// written for a test.
//
// FROZEN IN-REPO, and that is a correction bought twice (board row 69). This gate used to read
// the record live out of ~/projects/games/Terradon, and a record nobody here controls broke it
// both times someone worked in it:
//
//   1. Its author added a `[[probe-09-embodied-arm]]` mid-merge, which reddened a pinned count of
//      7. The response then was to drop the counts and assert properties instead.
//   2. Its author then revised the document DOWN across ~190 later transactions and deleted every
//      `[[link]]` in it. The specimen reads as zero links today — so the properties went red too,
//      and dropping them as well would have left a test named "reads as linked" whose loops never
//      execute.
//
// The lesson the second failure teaches that the first did not: the problem was never the counts,
// it was reading bytes we do not own. So the specimen now lives here, at the state that carries
// its links — base.json plus the two transactions that build it (seq 1 anchors position 0, seq 2
// is the import). The sibling rides along as a MINIMAL record — its base.json and its birth
// transaction — because what gate 4's second half needs from it is that it EXISTS under that
// name, not what it says. Five files, 44K.
//
// Frozen bytes are also why the counts are back and exact. A magic number pinned against a living
// document fails on the day its author adds a link; pinned against bytes in this repository it can
// only fail if the READER changed, which is precisely what this gate is for.
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const SPECIMEN = join(FIXTURES, "weird-machines-thesis.zettel");
const SIBLING = join(FIXTURES, "terradon-game-thesis.zettel");

// The record as it stands in `test/fixtures`: six occurrences of three distinct names, one of
// which is the sibling record and two of which are `.md` neighbours the shelf has never heard of.
const OCCURRENCES = 6;
const DISTINCT = 3;
const SIBLING_CITATIONS = 3;

// A fixture record needs at least one TRANSACTION, not just a base.json — and this is a gate
// rather than a comment because the first cut of this fixture shipped the sibling as a bare
// base.json beside an EMPTY `txns/` directory. It passed in the worktree that wrote it and failed
// the moment it was read anywhere else: git does not track empty directories, so the commit
// carried four files and no `txns/`, and `digestOf` died on `scandir ... ENOENT` two callers deep.
// Green on state the repository could not carry is not green. Checked here so the next fixture
// added to this directory fails by NAME instead.
for (const record of [SPECIMEN, SIBLING]) {
  test(`fixture: ${basename(record)} is a whole record, transactions included`, () => {
    assert.ok(existsSync(join(record, "base.json")), `${record} has no base.json`);
    const txns = join(record, "txns");
    assert.ok(existsSync(txns), `${record} has no txns/ — an empty one does not survive a commit`);
    const files = (readdirSync(txns, { recursive: true }) as string[])
      .filter((n) => n.endsWith(".json"));
    assert.ok(files.length > 0, `${record}/txns holds no transaction files`);
  });
}

test("GATE 4: the corpus that exists today reads as linked, with zero record bytes changed", () => {
  // A COPY. Even a fixture this test owns is read through a copy, so a reading that writes is
  // caught here rather than by a dirty `git status` three sessions later.
  const root = mkdtempSync(join(tmpdir(), "zettel-links-roundtrip-"));
  const copy = join(root, "weird-machines-thesis.zettel");
  cpSync(SPECIMEN, copy, { recursive: true });

  const before = digestOf(copy);
  const fixtureBefore = digestOf(SPECIMEN);

  const shelf = shelfFor([root]);
  const self = shelf.docs.find((d) => d.path.endsWith("weird-machines-thesis.zettel"))!;
  const sweep = createSweep(diskIo);
  const links = sweep.outboundFor(self);

  const names = new Set(links.map((l) => l.name));
  assert.equal(links.length, OCCURRENCES, "every occurrence of a link in the specimen is read");
  assert.equal(names.size, DISTINCT, "and they are these distinct names");
  assert.ok(names.has("terradon-game-thesis"), "this is the specimen we think it is");
  assert.equal(
    links.filter((l) => l.name === "terradon-game-thesis").length, SIBLING_CITATIONS,
    "occurrences are counted, not deduplicated to distinct names",
  );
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
  assert.equal(digestOf(SPECIMEN), fixtureBefore, "reading the record wrote to the fixture itself");
});

test("GATE 4: with its sibling on the shelf, the link resolves — still zero bytes changed", () => {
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

  // What matters is that the sibling's presence turns dangling into resolved, and that every
  // resolving occurrence points at the sibling rather than at anything else on the shelf.
  const outbound = sweep.outboundFor(self);
  const resolved = outbound.filter((l) => outcomeFor(shelf, l.name).kind === "resolved");
  assert.equal(resolved.length, SIBLING_CITATIONS, "the sibling's presence resolves what dangled without it");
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
  assert.equal(
    outbound.length - resolved.length, OCCURRENCES - SIBLING_CITATIONS,
    "the .md neighbours still dangle — they are not records",
  );

  assert.deepEqual([digestOf(thesis), digestOf(game)], before, "a resolving read changed bytes");
});
