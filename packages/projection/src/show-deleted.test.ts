import { expect, test } from "vitest";
import { pid, text, marker, doc, applyOp } from "@zettel/model";
import { segment } from "./segment.js";
import { project } from "./project.js";
import type { TextNode } from "./tree.js";

// Fixture: one paragraph, three text runs by distinct authors; the MIDDLE run
// ("two") is deleted by agent "B" (its livenessId). Ids are spaced generously so
// no run's claimed counter range can alias another's.
//   text(pid("A",10),"one")   -> A:10,11,12
//   text(pid("X",20),"two")   -> X:20,21,22   (deleted by B)
//   text(pid("C",30),"three") -> C:30..34
const twoDeleted = () => {
  const d0 = doc(
    marker(pid("m", 0), "paragraph"),
    text(pid("A", 10), "one"),
    text(pid("X", 20), "two"),
    text(pid("C", 30), "three"),
  );
  return applyOp(d0, {
    op: "splice",
    deleteIds: [pid("X", 20), pid("X", 21), pid("X", 22)],
    livenessId: pid("B", 100),
  });
};

const inlineText = (t: ReturnType<typeof project>) =>
  t.children.flatMap((b) => b.inline).filter((n): n is TextNode => n.kind === "text");

test("live projection is byte-identical with opts absent, {}, or {showDeleted:false}", () => {
  const d = twoDeleted();
  const base = JSON.stringify(project(d));
  expect(JSON.stringify(project(d, undefined, {}))).toBe(base);
  expect(JSON.stringify(project(d, undefined, { showDeleted: false }))).toBe(base);
  // and the live text is exactly the two surviving runs, tombstone invisible
  expect(inlineText(project(d)).map((n) => n.text).join("")).toBe("onethree");
});

test("showDeleted emits the tombstone at its document position, coloured by its deleter", () => {
  const d = twoDeleted();
  const nodes = inlineText(project(d, undefined, { showDeleted: true }));
  expect(nodes.map((n) => n.text)).toEqual(["one", "two", "three"]); // deleted text interleaved in doc order
  // the deleted node carries ONLY {deleted, deletedBy}; deletedBy is the DELETER (B), not the author (X)
  expect(nodes[1]!.attrs).toEqual({ deleted: true, deletedBy: "B" });
  // the live nodes are untouched (no deleted flag)
  expect(nodes[0]!.attrs).toEqual({});
  expect(nodes[2]!.attrs).toEqual({});
  // live text under showDeleted still concatenates to the SAME live content as project(doc)
  expect(nodes.filter((n) => n.attrs["deleted"] !== true).map((n) => n.text).join("")).toBe("onethree");
});

test("showDeleted does NOT advance the live offset (a deleted run adds no live position)", () => {
  // A mark on the single live char AFTER the tombstone must still resolve to that
  // live char, proving the tombstone consumed no live offset in showDeleted mode.
  const d0 = doc(marker(pid("m", 0), "paragraph"), text(pid("A", 10), "ab"), text(pid("X", 20), "Z"));
  const d1 = applyOp(d0, { op: "splice", deleteIds: [pid("A", 11)], livenessId: pid("B", 100) }); // delete 'b'
  const live = inlineText(project(d1)).map((n) => n.text).join("");
  const shown = inlineText(project(d1, undefined, { showDeleted: true }));
  expect(live).toBe("aZ"); // 'b' invisible live
  expect(shown.map((n) => n.text)).toEqual(["a", "b", "Z"]); // 'b' reappears between 'a' and 'Z'
  expect(shown[1]!.attrs).toEqual({ deleted: true, deletedBy: "B" });
});
