import { test } from "node:test";
import assert from "node:assert/strict";
import { arrayStore, marker, text, addMark, removeMark, attributesAt, apply, tx, offsetOf, type Doc, type PositionId } from "@zettel/model";
import { extractRegion, regionRange, EDITABLE_ROLES } from "./region-doc.ts";

const pid = (a: string, c: number): PositionId => ({ agent: a, counter: c });

const full = (): Doc => {
  let d: Doc = {
    store: arrayStore([
      marker(pid("import/html", 0), "para"),
      text(pid("import/html", 1), "hello world"),
      marker(pid("import/html", 20), "dateline"),
      text(pid("import/html", 21), "Rev 4"),
    ]),
    markOps: [],
    unplaced: new Map(),
  };
  d = apply(d, tx({ origin: "test", agent: "import/html" }, addMark(d, 1, 6, "gloss", pid("import/html", 100), "slip")));
  return d;
};

test("extractRegion reuses record ids and carries the block's marks", () => {
  const d = full();
  const r = extractRegion(d, pid("import/html", 0))!;
  const runs = [...r.subDoc.store.runs()];
  assert.equal(runs[0]!.kind === "marker" && runs[0]!.id.counter, 0); // reused id
  assert.equal(r.recordStart, 1); // content starts after marker
  assert.equal(r.subDoc.markOps.length, 1); // gloss carried
});

// Measured on the live record 2026-07-26 (5 gloss islands, 4 of them retracted): dropping
// `remove` ops here means a RETRACTED gloss's anchor still folds live in the region sub-doc, so
// the editor paints a gloss that no longer exists — and where a retracted island competes with a
// real legacy gloss over the same range, `attributesAt`'s pidCompare fold can hand the offset to
// the dead one and hide the live words entirely.
test("extractRegion carries the block's `remove` mark ops too, so a retired mark folds out", () => {
  let d = full();
  d = apply(d, tx({ origin: "test", agent: "import/html" }, removeMark(d, 1, 6, "gloss", pid("import/html", 200))));
  const r = extractRegion(d, pid("import/html", 0))!;
  assert.equal(r.subDoc.markOps.length, 2, "both the add and the remove reach the sub-doc");
  assert.equal((attributesAt(r.subDoc, 1) as Record<string, unknown>)["gloss"], undefined, "folded out");
});

test("dateline (Pin 7) and h2 are NOT editable regions", () => {
  const d = full();
  assert.equal(extractRegion(d, pid("import/html", 20)), null); // dateline excluded
  assert.ok(!EDITABLE_ROLES.has("dateline") && !EDITABLE_ROLES.has("h2"));
});

test("regionRange maps a sub-doc range to record offsets", () => {
  const d = full();
  assert.deepEqual(regionRange(d, pid("import/html", 0), 0, 5), { from: 1, to: 6 });
});

// Regression: a tombstoned run BEFORE the target block used to inflate `recordStart` (the old
// code accumulated offsets in FULL space — counting the dead run at its full length — while the
// mark filter resolves anchors via resolveAnchor, which is LIVE space). That mismatch made the
// `>= recordStart` check reject every legitimate block mark.
const tombstoneBeforeBlock = (): Doc => {
  let d: Doc = {
    store: arrayStore([
      marker(pid("import/html", 0), "h1"),
      { ...text(pid("import/html", 1), "Dead Heading"), deleted: true }, // full length 12, live length 0
      marker(pid("import/html", 20), "para"),
      text(pid("import/html", 21), "New content"),
    ]),
    markOps: [],
    unplaced: new Map(),
  };
  // gloss mark over "New" — LIVE offsets 2..5 (h1 at live 0, para at live 1, content starts at 2)
  d = apply(d, tx({ origin: "test", agent: "import/html" }, addMark(d, 2, 5, "gloss", pid("import/html", 100), "slip")));
  return d;
};

test("extractRegion.recordStart is LIVE-offset (a preceding tombstoned run doesn't inflate it), and the block's marks survive", () => {
  const d = tombstoneBeforeBlock();
  const paraId = pid("import/html", 20);
  const r = extractRegion(d, paraId)!;
  assert.equal(r.recordStart, offsetOf(d, paraId)! + 1); // cross-check against the model's own LIVE offset
  assert.equal(r.recordStart, 2); // NOT 14 (what FULL-space accumulation, counting the dead run, would give)
  assert.equal(r.subDoc.markOps.length, 1); // gloss over "New" is carried, not dropped
});

// Regression: gathering a block's text runs used to stop at the next non-text run
// unconditionally — including a TOMBSTONED marker left behind by e.g. a paragraph merge —
// truncating the block instead of skipping past the dead run to the live text beyond it.
test("a tombstoned marker WITHIN the block's run sequence doesn't truncate the gathered live text", () => {
  const d: Doc = {
    store: arrayStore([
      marker(pid("import/html", 30), "para"),
      text(pid("import/html", 31), "Hello "),
      { ...marker(pid("import/html", 40), "para"), deleted: true }, // dead marker mid-block (e.g. paragraph merge)
      text(pid("import/html", 41), "World"),
    ]),
    markOps: [],
    unplaced: new Map(),
  };
  const r = extractRegion(d, pid("import/html", 30))!;
  const runs = [...r.subDoc.store.runs()];
  const gathered = runs.filter((x) => x.kind === "text").map((x) => (x as { text: string }).text).join("");
  assert.equal(gathered, "Hello World");
});
