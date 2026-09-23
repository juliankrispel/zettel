// THE CLI's DIFF READING: `rendered` carries what the named writes did; every other field on the
// row stays exactly what the live reading says, because those fields are what named writes are
// addressed against.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addMark, pid, text, marker, doc, applyOp, type Doc } from "@zettel/model";
import { bodyReadings, recordRangeIn } from "../src/reading.ts";
import { changeSetFromNames } from "../src/change-set-args.ts";

// "keep old new": alex.12-19 removed "old" (livenessId alex.18) and added " new" (alex.12-15).
const record = (): Doc => {
  const d0 = doc(
    marker(pid("m", 0), "paragraph"),
    text(pid("C", 40), "keep "),
    text(pid("X", 20), "old"),
    text(pid("alex", 12), " new"),
  );
  return applyOp(d0, {
    op: "splice",
    deleteIds: [pid("X", 20), pid("X", 21), pid("X", 22)],
    livenessId: pid("alex", 18),
  });
};
const changes = { writes: [{ agent: "alex", from: 12, to: 19 }] };

test("rendered carries wdiff: removals struck in place, additions flagged", () => {
  const [row] = bodyReadings(record(), changes);
  assert.equal(row!.rendered, "keep [-old-]{+ new+}");
});

// `text` is what `revise --old` quotes against (reading.ts's own note on the task box). Markup
// there would move every named write by the width of the markup, silently.
test("text stays the live sequence, with no markup in it", () => {
  const [row] = bodyReadings(record(), changes);
  assert.equal(row!.text, "keep  new");
});

test("without a change set the reading is exactly what it is today", () => {
  const [row] = bodyReadings(record());
  assert.equal(row!.rendered, "keep  new");
  assert.equal(row!.text, "keep  new");
});

// THE COORDINATE GATE. `inlineSegments` carries both the display offsets and the RECORD offsets a
// write is addressed against; a shown tombstone occupies neither. If a deleted node reached these
// segments, every `revise --old` against a diffed reading would land at the wrong offset -- a
// silent corruption under a clean receipt, which is the failure mode this repo has met before.
// Asserted as ADDRESSING, not as segment identity: the two segment LISTS differ by construction
// and harmlessly -- a shown tombstone between two live runs stops `mergeInline` coalescing them,
// so the diffed reading has two segments where the live one has one. What must never differ is
// the answer either list gives, at every boundary.
test("a diffed reading addresses exactly where the live reading addresses", () => {
  const live = bodyReadings(record())[0]!;
  const diffed = bodyReadings(record(), changes)[0]!;

  assert.equal(diffed.text, live.text);
  assert.equal(diffed.from, live.from);
  assert.equal(diffed.to, live.to);
  assert.equal(diffed.textOnly, live.textOnly);
  for (let from = 0; from <= live.text.length; from++) {
    for (let to = from; to <= live.text.length; to++) {
      assert.deepEqual(recordRangeIn(diffed, from, to), recordRangeIn(live, from, to), `${from}..${to}`);
    }
  }
});

test("naming no write of this record changes nothing about the reading", () => {
  const [row] = bodyReadings(record(), { writes: [{ agent: "nik", from: 900, to: 999 }] });
  assert.equal(row!.rendered, "keep  new");
});

// --- naming a write on the command line -------------------------------------------------------

const txns = [{ name: "alex.12-19.json" }, { name: "nik.4.json" }];

test("a write is named the way the record names it: seat and range", () => {
  assert.deepEqual(changeSetFromNames(["alex.12-19"], txns), { writes: [{ agent: "alex", from: 12, to: 19 }] });
});

test("a single-counter write needs no range token", () => {
  assert.deepEqual(changeSetFromNames(["nik.4"], txns), { writes: [{ agent: "nik", from: 4, to: 4 }] });
});

test("the .json suffix is accepted, because that is what a shell tab-completes", () => {
  assert.deepEqual(changeSetFromNames(["alex.12-19.json"], txns), { writes: [{ agent: "alex", from: 12, to: 19 }] });
});

// A TYPO MUST NOT READ AS "NOTHING CHANGED". An unknown write is indistinguishable, in the output,
// from a write that did nothing -- so it refuses, naming what it could not find.
test("a name no txn file carries is refused, not silently empty", () => {
  assert.throws(() => changeSetFromNames(["alex.99-100"], txns), /alex\.99-100/);
});

// A SEAT IS NAMESPACED (cc/perf, advisor/claude), so the seat/range split cannot be the FIRST dot.
test("a namespaced seat keeps its namespace", () => {
  assert.deepEqual(changeSetFromNames(["cc/perf.7-9"], [{ name: "cc/perf.7-9.json" }]),
    { writes: [{ agent: "cc/perf", from: 7, to: 9 }] });
});

// --- the two syntaxes, in one reading --------------------------------------------------------

// THE GATE THE REVIEWER ASKED FOR. CriticMarkup is PROPOSED, wdiff is HAPPENED. Asserted as one
// exact string, not two `toContain`s: a pair of contains would also pass on a reading that printed
// the landed removal in CriticMarkup and the proposal in wdiff -- the exact confusion this exists
// to catch.
test("a pending suggestion and a landed change print in their own syntaxes, in one reading", () => {
  // "keep old new" as above, plus a pending proposal to delete "keep".
  const d = record();
  const withProposal = applyOp(d, addMark(d, 1, 5, "suggest-delete", pid("nik", 700), "thread-1"));

  const [row] = bodyReadings(withProposal, changes);

  assert.equal(row!.rendered, "{--keep--} [-old-]{+ new+}");
});

// --- the shape both doors read ---------------------------------------------------------------

test("a changed block carries its regions: where, what, and who", () => {
  const [row] = bodyReadings(record(), changes);
  assert.deepEqual(row!.changes, [
    // "keep " is untouched; the region begins at live offset 5 and covers the four characters of
    // " new" that a reader sees now. The removed "old" holds no live position, so it adds none.
    { old: "old", now: " new", from: 5, to: 9, seats: ["alex"] },
  ]);
});

test("a block those writes never touched carries no regions at all", () => {
  const [row] = bodyReadings(record(), { writes: [{ agent: "nik", from: 900, to: 999 }] });
  assert.equal(row!.changes, undefined);
});
