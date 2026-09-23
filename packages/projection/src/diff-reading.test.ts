import { expect, test } from "vitest";
import { pid, text, marker, doc, applyOp, type Doc } from "@zettel/model";
import { project } from "./project.js";
import { diffReading } from "./diff-reading.js";
import { rootBlocks } from "./tree.js";
import type { TextNode, ProjTree } from "./tree.js";

// "one two three"; alex (counters 100-109) deletes "two", nik (counters 200-209) deletes "three".
const twoDeleters = (): Doc => {
  const d0 = doc(
    marker(pid("m", 0), "paragraph"),
    text(pid("A", 10), "one"),
    text(pid("X", 20), "two"),
    text(pid("C", 30), "three"),
  );
  const d1 = applyOp(d0, {
    op: "splice",
    deleteIds: [pid("X", 20), pid("X", 21), pid("X", 22)],
    livenessId: pid("alex", 100),
  });
  return applyOp(d1, {
    op: "splice",
    deleteIds: [pid("C", 30), pid("C", 31), pid("C", 32), pid("C", 33), pid("C", 34)],
    livenessId: pid("nik", 200),
  });
};

const inline = (t: ProjTree): TextNode[] =>
  rootBlocks(t).flatMap((b) => b.inline).filter((n): n is TextNode => n.kind === "text");

test("an empty change set reads byte-identically to the live projection", () => {
  const d = twoDeleters();
  expect(JSON.stringify(diffReading(d, { writes: [] }))).toBe(JSON.stringify(project(d)));
});

test("only the deletion made by a named write is shown; the other stays invisible", () => {
  const d = twoDeleters();
  const nodes = inline(diffReading(d, { writes: [{ agent: "alex", from: 100, to: 109 }] }));

  expect(nodes.map((n) => n.text)).toEqual(["one", "two"]); // "three" absent: nik is not in the set
  expect(nodes[1]!.attrs).toEqual({ deleted: true, deletedBy: "alex" });
  expect(nodes[0]!.attrs).toEqual({});
});

test("naming both writes shows both removals, in document order", () => {
  const d = twoDeleters();
  const nodes = inline(diffReading(d, {
    writes: [{ agent: "alex", from: 100, to: 109 }, { agent: "nik", from: 200, to: 209 }],
  }));

  expect(nodes.map((n) => n.text)).toEqual(["one", "two", "three"]);
  expect(nodes[2]!.attrs).toEqual({ deleted: true, deletedBy: "nik" });
});

test("showDeleted stays unscoped and unchanged", () => {
  const d = twoDeleters();
  expect(inline(project(d, undefined, { showDeleted: true })).map((n) => n.text))
    .toEqual(["one", "two", "three"]);
});

// A tombstone advances NO live offset, and scoping must not change that: the live text a diff
// reading returns is the same live text, at the same offsets, as the live reading.
test("shown removals consume no live offset", () => {
  const d = twoDeleters();
  const nodes = inline(diffReading(d, { writes: [{ agent: "alex", from: 100, to: 109 }] }));
  expect(nodes.filter((n) => n.attrs["deleted"] !== true).map((n) => n.text).join("")).toBe("one");
  expect(inline(project(d)).map((n) => n.text).join("")).toBe("one");
});
