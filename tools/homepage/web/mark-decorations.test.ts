import { test } from "node:test";
import assert from "node:assert/strict";
import { arrayStore, marker, text, addMark, removeMark, apply, tx, type Doc, type PositionId } from "@zettel/model";
import { markDecorations } from "./mark-decorations.ts";
const pid = (a: string, c: number): PositionId => ({ agent: a, counter: c });
const para = (t: string): Doc => ({ store: arrayStore([marker(pid("r",0),"para"), text(pid("r",1), t)]), markOps: [], unplaced: new Map() });

test("a live gloss mark yields one gloss Decoration over its range", () => {
  let d = para("hello world");
  d = apply(d, tx({ origin: "test", agent: "r" }, addMark(d, 1, 6, "gloss", pid("r",100), "slip")));
  const decs = markDecorations(d);
  assert.deepEqual(decs.find((x) => x.className === "gloss"), { from: 1, to: 6, className: "gloss" });
});

test("xref gloss maps to the two-class name; comment marks are ignored", () => {
  let d = para("abcdef");
  d = apply(d, tx({ origin: "test", agent: "r" }, addMark(d, 0, 3, "xrefgloss", pid("r",101), "s")));
  d = apply(d, tx({ origin: "test", agent: "r" }, addMark(d, 0, 3, "comment", pid("r",102), "h")));
  const classes = markDecorations(d).map((x) => x.className);
  assert.ok(classes.includes("xref gloss"));
  assert.ok(!classes.some((c) => c.includes("comment")));
});

test("em, emkind and fnref marks map to the .em/.kind/.fnref decoration classes", () => {
  let d = para("hello world footnote");
  d = apply(d, tx({ origin: "test", agent: "r" }, addMark(d, 0, 5, "em", pid("r", 103), "")));
  d = apply(d, tx({ origin: "test", agent: "r" }, addMark(d, 6, 11, "emkind", pid("r", 104), "")));
  d = apply(d, tx({ origin: "test", agent: "r" }, addMark(d, 12, 20, "fnref", pid("r", 105), "1")));
  const decs = markDecorations(d);
  assert.deepEqual(decs.find((x) => x.className === "em"), { from: 0, to: 5, className: "em" });
  assert.deepEqual(decs.find((x) => x.className === "kind"), { from: 6, to: 11, className: "kind" });
  assert.deepEqual(decs.find((x) => x.className === "fnref"), { from: 12, to: 20, className: "fnref" });
});

test("a mark added then removed is NOT painted (folded state, Finding 4)", () => {
  let d = para("hello world");
  d = apply(d, tx({ origin: "test", agent: "r" }, addMark(d, 1, 6, "gloss", pid("r",100), "slip")));
  // remove via a higher-seq remove op over the same range (attributesAt folds it out)
  d = apply(d, tx({ origin: "test", agent: "r" }, removeMark(d, 1, 6, "gloss", pid("r",200))));
  assert.equal(markDecorations(d).filter((x) => x.className === "gloss").length, 0);
});
