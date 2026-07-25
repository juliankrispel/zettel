import { test } from "node:test";
import assert from "node:assert/strict";
import { arrayStore, marker, text, addMark, apply, tx, type Doc, type PositionId } from "@zettel/model";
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

test("dateline (Pin 7) and h2 are NOT editable regions", () => {
  const d = full();
  assert.equal(extractRegion(d, pid("import/html", 20)), null); // dateline excluded
  assert.ok(!EDITABLE_ROLES.has("dateline") && !EDITABLE_ROLES.has("h2"));
});

test("regionRange maps a sub-doc range to record offsets", () => {
  const d = full();
  assert.deepEqual(regionRange(d, pid("import/html", 0), 0, 5), { from: 1, to: 6 });
});
