import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  arrayStore, marker, text, anchorAt, serialize, retiredSet, type Doc, type MarkOp, type PositionId,
} from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { registerGlossIsland } from "@zettel/island-gloss";
import { loadDoc, type TxnFile } from "../../collab-proto/src/doc-dir.ts";
import { jsonToBlocks } from "../src/record.ts";

registerCommentIsland();
registerGlossIsland();

const HERE = dirname(fileURLToPath(import.meta.url));
const RECORD_DIR = join(HERE, "..", "..", "..", "site", "homepage.zettel");

const readAllTxns = (d: string): TxnFile[] => {
  const txnsDir = join(d, "txns");
  const out: TxnFile[] = [];
  const walk = (dd: string, prefix: string): void => {
    if (!existsSync(dd)) return;
    for (const e of readdirSync(dd, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(dd, e.name), rel);
      else if (e.name.endsWith(".json")) out.push({ name: rel, json: readFileSync(join(dd, e.name), "utf8") });
    }
  };
  walk(txnsDir, "");
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
};

// ADR 019 — the homepage's publish reading. record.ts resolves overlapping inline marks by
// SEQ-LWW (last op in doc.markOps array order wins a given type|s|e key), which is NOT the
// model's pidCompare rule. That difference is precisely why the migration was being reverted:
// serialize() canonicalizes markOps into pidCompare order before every render, so "array order"
// at render time is agent-name order, and import/html sorts last. Retirement by name has to
// survive that reordering — these pins go through serialize() for exactly that reason.

const pid = (agent: string, counter: number): PositionId => ({ agent, counter });
const IMPORT = "import/html";
const MIGRATE = "cc/gloss-migrate"; // sorts BELOW import/html

const runs = () => [marker(pid(IMPORT, 0), "para", { holeKey: 0 }), text(pid(IMPORT, 1), "abc")];
const bare = (): Doc => ({ store: arrayStore(runs()), markOps: [], unplaced: new Map() });
const start = anchorAt(bare(), 2, "before"); // marker at 0, "abc" at 1..3 -> "b" = [2,3)
const end = anchorAt(bare(), 3, "after");

const blocksOf = (ops: MarkOp[]) => jsonToBlocks(serialize({ store: arrayStore(runs()), markOps: ops, unplaced: new Map() }));

const original: MarkOp = { id: pid(IMPORT, 50), type: "gloss", action: "add", start, end, value: "a slip" };
const retire: MarkOp = { id: pid(MIGRATE, 0), type: "gloss", action: "remove", start, end, target: original.id };
const replacement: MarkOp = { id: pid(MIGRATE, 1), type: "gloss", action: "add", start, end, value: "handle:1" };

test("fixture: an un-retired gloss mark really does reach the block reading", () => {
  const marks = blocksOf([original])[0]!.inline.marks;
  assert.equal(marks.length, 1);
  assert.equal(marks[0]!.value, "a slip");
});

test("fixture: serialize really does put import/html LAST, which is the failure path", () => {
  // Prove the mechanism the pin below defends against, so a future change to serialize's
  // canonical order cannot quietly make that pin vacuous.
  const round = JSON.parse(serialize({ store: arrayStore(runs()), markOps: [original, retire, replacement], unplaced: new Map() })) as
    { markOps: { id: PositionId }[] };
  assert.equal(round.markOps[round.markOps.length - 1]!.id.agent, IMPORT);
});

test("a retired gloss add loses to its replacement even after serialize's pidCompare sort", () => {
  const marks = blocksOf([original, retire, replacement])[0]!.inline.marks;
  assert.equal(marks.length, 1, "exactly one gloss mark survives");
  assert.equal(marks[0]!.value, "handle:1");
});

test("a legacy key-form remove still blanks the span", () => {
  const keyRemove: MarkOp = { id: pid("zzz", 1), type: "gloss", action: "remove", start, end };
  assert.equal(blocksOf([original, keyRemove])[0]!.inline.marks.length, 0);
});

test("a retirement does not blank the span — an older live add of the same type still renders", () => {
  // The behavioural separation between the two forms, at the publish reading rather than the
  // model reading: key-form removal blanks, retirement only unseats the op it names.
  const older: MarkOp = { id: pid("aaa/other", 1), type: "gloss", action: "add", start, end, value: "older" };
  const marks = blocksOf([older, original, retire])[0]!.inline.marks;
  assert.equal(marks.length, 1);
  assert.equal(marks[0]!.value, "older");
});

// ---- ADR 019 legacy fidelity, over the REAL record ---------------------------------------
//
// "Legacy compatibility: docs containing key-form removes resolve exactly as before the change
// (byte-identical readings over the live record pre-migration)."
//
// The baseline fixture was captured by running scripts/capture-reading-baseline.ts against the
// PRE-ADR-019 implementation (the five reader files checked out at 2e80883, verified to contain
// zero occurrences of isLiveClaim before the capture ran). Recomputing it from the current code
// would be a tautology, which is why it is a checked-in artifact rather than a computed value.
//
// SCOPE, learned the hard way: a byte-identity baseline pins ONE REPLICA, and the homepage record
// is ALIVE — Julian edits it in the browser, so a working copy routinely carries txns the
// committed tree does not. The first version of this gate asserted the replica match as a hard
// precondition and went red on the primary checkout the moment it was merged (baseline 156 txns,
// working copy 177 — his uncommitted edits, nothing to do with ADR 019). A gate that reddens
// whenever the author works is a gate people learn to ignore.
//
// So it splits in two, and neither half is weaker for it:
//   - the REPLICA-INDEPENDENT invariant runs against whatever replica is present, always;
//   - the BYTE-IDENTITY check runs only on the replica it was measured against, and SKIPS with a
//     loud diagnostic otherwise, naming the recapture command.
// Skipping is the honest failure mode here: on a mismatched replica this comparison has nothing
// true to say, and saying it anyway is noise, not rigour.

const loadRecord = () => {
  const txns = readAllTxns(RECORD_DIR);
  const doc = loadDoc(readFileSync(join(RECORD_DIR, "base.json"), "utf8"), txns);
  return { txns, doc, json: serialize(doc) };
};

test("the live record carries no id-form removes — retirement is inert until the migration runs", () => {
  // Replica-INDEPENDENT: true of the record at any size, so it guards on every checkout. If this
  // ever trips, the gloss migration was run against the live record — and per the finding doc's
  // freeze clause 1 (dissolved by RETIREMENT, 2026-07-28) it is never to be run there at all.
  const { doc } = loadRecord();
  assert.equal(retiredSet(doc.markOps).size, 0, "no id-form removes in site/homepage.zettel");
});

test("legacy fidelity: the live record's reading is byte-identical to the pre-ADR-019 baseline", (t) => {
  const baseline = JSON.parse(readFileSync(join(HERE, "fixtures", "reading-baseline-pre-adr019.json"), "utf8")) as {
    replica: { txnFiles: number; markOps: number; digest: string };
    serializeDigest: string;
    blocks: unknown[];
  };

  const { txns, doc, json } = loadRecord();

  // Prove the fixture before the property: this must be the same replica the baseline was
  // measured on, or "byte-identical" is a comparison between two different documents.
  if (txns.length !== baseline.replica.txnFiles || doc.markOps.length !== baseline.replica.markOps) {
    t.skip(
      `record has moved past the baseline replica ` +
      `(baseline txns=${baseline.replica.txnFiles} markOps=${baseline.replica.markOps}; ` +
      `working copy txns=${txns.length} markOps=${doc.markOps.length}). ` +
      `This gate pins ONE replica and cannot speak about another. If the move is intended, recapture: ` +
      `node --import tsx tools/homepage/scripts/capture-reading-baseline.ts ` +
      `tools/homepage/test/fixtures/reading-baseline-pre-adr019.json — but ONLY from a pre-ADR-019 ` +
      `checkout of the five reader files, or the baseline becomes a tautology.`,
    );
    return;
  }

  const sha = `sha256:${createHash("sha256").update(json).digest("hex").slice(0, 16)}`;
  assert.equal(sha, baseline.serializeDigest, "serialize output is byte-identical — not the JCS tripwire");
  const blocks = jsonToBlocks(json).map((b) => ({ role: b.role, text: b.inline.text, marks: b.inline.marks, deleted: b.deleted }));
  assert.deepEqual(blocks, baseline.blocks, "every block's reading is unchanged");
});
