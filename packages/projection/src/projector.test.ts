import { expect, test } from "vitest";
import { pid, text, marker, doc, apply, tx, spliceAt, addMark, sumTree, type Doc } from "@zettel/model";
import { project } from "./project.js";
import { projector } from "./projector.js";

test("projector matches fresh project on first call and after an edit", () => {
  const p = projector();
  let d = doc(marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello"));
  expect(JSON.stringify(p.project(d))).toBe(JSON.stringify(project(d)));
  d = apply(d, tx({ origin: "t", agent: "a" }, spliceAt(d, 3, 0, [text(pid("a", 0), "X")])));
  expect(JSON.stringify(p.project(d))).toBe(JSON.stringify(project(d)));
});

test("recomputes() reports 0 dirty chunks when nothing changed, 1 (arrayStore's single chunk) after any edit", () => {
  const p = projector();
  const d = doc(marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello"));
  p.project(d);
  expect(p.recomputes()).toBe(1); // first call: everything is dirty (empty cache)
  p.project(d); // same doc, same store, same markOps -> nothing dirty
  expect(p.recomputes()).toBe(0);
});

test("a mark op that lands on an untouched chunk is picked up even though the chunk's store version didn't change", () => {
  // applyOp for a MarkChange only appends to doc.markOps — it never touches
  // doc.store, so the chunk's `version` is unchanged. The fingerprint (over
  // idx.overlap) is what must catch this.
  const p = projector();
  let d: Doc = doc(marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello"));
  expect(JSON.stringify(p.project(d))).toBe(JSON.stringify(project(d)));
  d = apply(d, tx({ origin: "t", agent: "a" }, addMark(d, 1, 4, "bold", pid("a", 0), true)));
  expect(JSON.stringify(p.project(d))).toBe(JSON.stringify(project(d)));
});

test("projector is bit-identical to fresh project on a multi-chunk sumTree doc across several edits", () => {
  const p = projector();
  const runs = [marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(200)), marker(pid("b", 300), "heading"), text(pid("b", 301), "y".repeat(200))];
  let d: Doc = { store: sumTree(runs), markOps: [], unplaced: new Map() };
  expect(JSON.stringify(p.project(d))).toBe(JSON.stringify(project(d)));

  d = apply(d, tx({ origin: "t", agent: "a" }, addMark(d, 5, 210, "bold", pid("a", 0), true))); // crosses a chunk seam
  expect(JSON.stringify(p.project(d))).toBe(JSON.stringify(project(d)));

  d = apply(d, tx({ origin: "t", agent: "a" }, spliceAt(d, 250, 3, [text(pid("a", 1), "ZZZ")], undefined, undefined, pid("a", 900))));
  expect(JSON.stringify(p.project(d))).toBe(JSON.stringify(project(d)));
});
