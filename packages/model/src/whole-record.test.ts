import { test, expect } from "vitest";
import { arrayStore } from "./array-store.js";
import { allRuns, allMarkOps } from "./whole-record.js";
import { text, marker } from "./fixtures.js";
import { pid } from "./ids.js";
import type { Doc } from "./doc.js";
import type { MarkOp } from "./marks.js";

// Populated on purpose -- an empty-store fixture makes `allRuns`/`allMarkOps` and the raw
// expressions they're compared against BOTH evaluate to `[]` no matter what the wrapper does,
// so a hardcoded `[]` body would still pass. At least one tombstone and one mark op make the
// no-filtering claim observable.
const populated = (): Doc => {
  const live = text(pid("a", 0), "hi");
  const dead = { ...text(pid("a", 2), "bye"), deleted: true } as const;
  const para = marker(pid("a", 5), "paragraph");
  const markOps: MarkOp[] = [
    { id: pid("a", 6), type: "bold", action: "add", start: { ref: "doc-start", bias: "after" }, end: { ref: "doc-end", bias: "before" } },
  ];
  return { store: arrayStore([live, dead, para]), markOps, unplaced: new Map() };
};

test("allRuns returns exactly what the raw door returns -- the wrapper renames, it does not filter", () => {
  const doc = populated();
  expect(allRuns(doc)).toEqual([...doc.store.runs()]);
  // The specific claim the test's name makes: tombstones survive the door. A filtered
  // implementation (e.g. dropping `deleted` runs, or returning `[]` outright) would fail this.
  expect(allRuns(doc).some((r) => r.kind === "text" && r.deleted === true)).toBe(true);
});

test("allMarkOps returns the record's mark log", () => {
  const doc = populated();
  expect(allMarkOps(doc)).toEqual(doc.markOps);
  // Non-empty on purpose: a hardcoded `[]` body must fail this.
  expect(allMarkOps(doc).length).toBeGreaterThan(0);
});
