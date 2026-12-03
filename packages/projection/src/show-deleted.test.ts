import { expect, test } from "vitest";
import { pid, text, marker, doc, applyOp } from "@zettel/model";
import { segment } from "./segment.js";
import { project } from "@zettel/test-islands/bound";
import type { TextNode } from "./tree.js";
import { rootBlocks } from "./tree.js";

// Fixture: one paragraph, three text runs by distinct authors; the MIDDLE run
// ("two") is deleted by peer "B" (its livenessId). Ids are spaced generously so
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
  rootBlocks(t).flatMap((b) => b.inline).filter((n): n is TextNode => n.kind === "text");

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

test("showDeleted interleaves deletions per-block across a block boundary, each scoped to its own deleter", () => {
  // Two paragraphs, each = one live run + one deleted run (different deleters).
  const d0 = doc(
    marker(pid("m", 0), "paragraph"),
    text(pid("A", 10), "keep"), // A:10..13 live
    text(pid("X", 20), "gone"), // X:20..23 deleted by B
    marker(pid("m", 1), "paragraph"),
    text(pid("C", 30), "stay"), // C:30..33 live
    text(pid("Y", 40), "dead"), // Y:40..43 deleted by D
  );
  const d1 = applyOp(
    applyOp(d0, { op: "splice", deleteIds: [pid("X", 20), pid("X", 21), pid("X", 22), pid("X", 23)], livenessId: pid("B", 100) }),
    { op: "splice", deleteIds: [pid("Y", 40), pid("Y", 41), pid("Y", 42), pid("Y", 43)], livenessId: pid("D", 100) },
  );
  const tree = project(d1, undefined, { showDeleted: true });
  expect(tree.children).toHaveLength(2);
  const textOf = (blockIdx: number) => rootBlocks(tree)[blockIdx]!.inline.filter((n): n is TextNode => n.kind === "text");
  // block 0: live "keep" then its OWN deleted "gone" (by B) — deletion does not bleed into block 1
  const b0 = textOf(0);
  expect(b0.map((n) => n.text)).toEqual(["keep", "gone"]);
  expect(b0[1]!.attrs).toEqual({ deleted: true, deletedBy: "B" });
  // block 1: live "stay" then its OWN deleted "dead" (by a DIFFERENT deleter D)
  const b1 = textOf(1);
  expect(b1.map((n) => n.text)).toEqual(["stay", "dead"]);
  expect(b1[1]!.attrs).toEqual({ deleted: true, deletedBy: "D" });
  // the LIVE projection is unaffected: two blocks, "keep" / "stay", no deletions
  const live = rootBlocks(project(d1)).map((b) => b.inline.filter((n): n is TextNode => n.kind === "text").map((n) => n.text).join(""));
  expect(live).toEqual(["keep", "stay"]);
});

test("showDeleted composes with decorations: the class overlays LIVE offsets only; deleted nodes get no class", () => {
  const d = twoDeleted();
  // Live offsets: the paragraph MARKER consumes offset 0, so "one" = 1,2,3 and (the
  // deleted "two" advancing none) "three" = 4..8. Decorate exactly "one".
  const deco = [{ from: 1, to: 4, className: "kw" }];
  const nodes = inlineText(project(d, deco, { showDeleted: true }));
  expect(nodes.map((n) => n.text)).toEqual(["one", "two", "three"]);
  expect(nodes[0]!.attrs).toEqual({ class: "kw" }); // live "one" decorated
  expect(nodes[1]!.attrs).toEqual({ deleted: true, deletedBy: "B" }); // deleted "two": NO class overlay
  expect(nodes[2]!.attrs).toEqual({}); // live "three" outside the decoration
  // the decoration path itself is untouched by showDeleted: same deco with the flag OFF is
  // byte-identical to passing no opts at all.
  expect(JSON.stringify(project(d, deco, { showDeleted: false }))).toBe(JSON.stringify(project(d, deco)));
});
