import { test } from "node:test";
import assert from "node:assert/strict";
import {
  arrayStore, marker, text, anchorAt, serialize, type Doc, type MarkOp, type PositionId,
} from "@zettel/model";
import { jsonToBlocks } from "../src/record.ts";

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
const bare = (): Doc => ({ store: arrayStore(runs()), markOps: [] });
const start = anchorAt(bare(), 2, "before"); // marker at 0, "abc" at 1..3 -> "b" = [2,3)
const end = anchorAt(bare(), 3, "after");

const blocksOf = (ops: MarkOp[]) => jsonToBlocks(serialize({ store: arrayStore(runs()), markOps: ops }));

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
  const round = JSON.parse(serialize({ store: arrayStore(runs()), markOps: [original, retire, replacement] })) as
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
