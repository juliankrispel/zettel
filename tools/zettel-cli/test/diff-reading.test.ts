// THE CLI's DIFF READING: `rendered` carries what the named writes did; every other field on the
// row stays exactly what the live reading says, because those fields are what named writes are
// addressed against.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pid, text, marker, doc, applyOp, type Doc } from "@zettel/model";
import { bodyReadings, recordRangeIn } from "../src/reading.ts";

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
