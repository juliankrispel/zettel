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

// PER-CHARACTER, not per-run: `apply()` coalesces adjacent runs, so one run's characters can come
// from two different batches. Testing per-run would pass on a fixture built op-by-op and fail on
// the same record after a serialize/load round trip.
test("live text minted by a named write is flagged, character-exactly", () => {
  const d = doc(
    marker(pid("m", 0), "paragraph"),
    text(pid("alex", 12), "new"),   // counters 12,13,14 -- inside
    text(pid("alex", 40), "old"),   // counters 40,41,42 -- outside
  );
  const nodes = inline(diffReading(d, { writes: [{ agent: "alex", from: 12, to: 19 }] }));

  expect(nodes.map((n) => n.text)).toEqual(["new", "old"]);
  expect(nodes[0]!.attrs).toEqual({ inserted: true, insertedBy: "alex" });
  expect(nodes[1]!.attrs).toEqual({});
});

test("a run straddling the boundary splits at the character the write stopped at", () => {
  const d = doc(marker(pid("m", 0), "paragraph"), text(pid("alex", 18), "abcd")); // 18,19 in; 20,21 out
  const nodes = inline(diffReading(d, { writes: [{ agent: "alex", from: 12, to: 19 }] }));

  expect(nodes.map((n) => n.text)).toEqual(["ab", "cd"]);
  expect(nodes[0]!.attrs).toEqual({ inserted: true, insertedBy: "alex" });
  expect(nodes[1]!.attrs).toEqual({});
});

test("an empty change set flags nothing, byte-identically to the live projection", () => {
  const d = doc(marker(pid("m", 0), "paragraph"), text(pid("alex", 12), "new"));
  expect(JSON.stringify(diffReading(d, { writes: [] }))).toBe(JSON.stringify(project(d)));
});

// THE RULE A READER COULD NOT GUESS: text that arrived and left inside the window the reader is
// asking about was never live for them. Showing it struck through reports a keystroke, not a
// change.
test("text inserted and deleted within the same change set is emitted by neither arm", () => {
  const d0 = doc(marker(pid("m", 0), "paragraph"), text(pid("alex", 12), "gone"), text(pid("C", 40), "kept"));
  const d1 = applyOp(d0, {
    op: "splice",
    deleteIds: [pid("alex", 12), pid("alex", 13), pid("alex", 14), pid("alex", 15)],
    livenessId: pid("alex", 16),
  });
  const nodes = inline(diffReading(d1, { writes: [{ agent: "alex", from: 12, to: 19 }] }));

  expect(nodes.map((n) => n.text)).toEqual(["kept"]);
  expect(nodes[0]!.attrs).toEqual({});
});

// The companion case, and a KNOWN GAP rather than a rule: inserted inside the set, removed by a
// write OUTSIDE it. It is not live, and its deleter is not named, so it is invisible. Pinned so
// that the day someone changes it, they change it deliberately.
test("text a later, unnamed write removed is invisible (known gap, v1)", () => {
  const d0 = doc(marker(pid("m", 0), "paragraph"), text(pid("alex", 12), "gone"), text(pid("C", 40), "kept"));
  const d1 = applyOp(d0, {
    op: "splice",
    deleteIds: [pid("alex", 12), pid("alex", 13), pid("alex", 14), pid("alex", 15)],
    livenessId: pid("nik", 200),
  });
  const nodes = inline(diffReading(d1, { writes: [{ agent: "alex", from: 12, to: 19 }] }));

  expect(nodes.map((n) => n.text)).toEqual(["kept"]);
});

// The rule is about the DELETED run's own birth, not about the set containing the author's name:
// text this agent wrote in an EARLIER write and removed in a named one is a real removal.
test("text written earlier and removed by a named write is still shown", () => {
  const d0 = doc(marker(pid("m", 0), "paragraph"), text(pid("alex", 5), "old"), text(pid("C", 40), "kept"));
  const d1 = applyOp(d0, {
    op: "splice",
    deleteIds: [pid("alex", 5), pid("alex", 6), pid("alex", 7)],
    livenessId: pid("alex", 16),
  });
  const nodes = inline(diffReading(d1, { writes: [{ agent: "alex", from: 12, to: 19 }] }));

  expect(nodes.map((n) => n.text)).toEqual(["old", "kept"]);
  expect(nodes[0]!.attrs).toEqual({ deleted: true, deletedBy: "alex" });
});

// A WHOLE BLOCK SOMEBODY REMOVED (owner's ruling, 2026-09-24: "lets render a removed block yes").
//
// Deleting a paragraph deletes its MARKER too, and a marker is what separates one block from the
// next. Skipped -- which is what every other reading rightly does with a dead marker -- its words
// flow into the paragraph above and read as though they had always been part of it: on a real
// record, a removed "Escalation ladder…" sentence turned up inside the previous paragraph's struck
// version (2026-09-24).
//
// So a diff reading emits a NAMED deletion's marker as the boundary it was. The block it opens
// holds only tombstones, which is exactly how it should read: a passage that is gone.
test("a block a named write removed keeps its own boundary", () => {
  const d0 = doc(
    marker(pid("m", 0), "paragraph"), text(pid("A", 1), "kept"),
    marker(pid("m", 1), "paragraph"), text(pid("A", 10), "gone"),
  );
  const d1 = applyOp(d0, {
    op: "splice",
    deleteIds: [pid("m", 1), pid("A", 10), pid("A", 11), pid("A", 12), pid("A", 13)],
    livenessId: pid("nik", 50),
  });

  const blocks = rootBlocks(diffReading(d1, { writes: [{ agent: "nik", from: 50, to: 59 }] }));

  expect(blocks).toHaveLength(2);
  expect(blocks[0]!.inline.map((n) => n.kind === "text" ? n.text : "?")).toEqual(["kept"]);
  expect(blocks[1]!.inline.map((n) => n.kind === "text" ? n.text : "?")).toEqual(["gone"]);
  expect(blocks[1]!.inline[0]!.kind === "text" && blocks[1]!.inline[0]!.attrs).toEqual({ deleted: true, deletedBy: "nik" });
});

// UNNAMED, UNCHANGED. A block removed by a write this reader has already seen is not news: it stays
// skipped, exactly as every other reading has it, and the live projection is untouched.
test("a block removed by a write outside the set is not resurrected", () => {
  const d0 = doc(
    marker(pid("m", 0), "paragraph"), text(pid("A", 1), "kept"),
    marker(pid("m", 1), "paragraph"), text(pid("A", 10), "gone"),
  );
  const d1 = applyOp(d0, {
    op: "splice",
    deleteIds: [pid("m", 1), pid("A", 10), pid("A", 11), pid("A", 12), pid("A", 13)],
    livenessId: pid("alex", 90),
  });

  const blocks = rootBlocks(diffReading(d1, { writes: [{ agent: "nik", from: 50, to: 59 }] }));

  expect(blocks).toHaveLength(1);
  expect(JSON.stringify(diffReading(d1, { writes: [] }))).toBe(JSON.stringify(project(d1)));
});

// A REMOVED BLOCK SAYS SO ON THE NODE, so a surface can show it as gone rather than inferring it
// from "every word in here happens to be struck" -- which is also true of a paragraph somebody
// rewrote from scratch.
test("a removed block is marked as removed; an edited one is not", () => {
  const d0 = doc(
    marker(pid("m", 0), "paragraph"), text(pid("A", 1), "edited"),
    marker(pid("m", 1), "paragraph"), text(pid("A", 10), "gone"),
  );
  const d1 = applyOp(d0, {
    op: "splice",
    deleteIds: [pid("m", 1), pid("A", 10), pid("A", 11), pid("A", 12), pid("A", 13)],
    livenessId: pid("nik", 50),
  });
  const d2 = applyOp(d1, {
    op: "splice",
    deleteIds: [pid("A", 1), pid("A", 2), pid("A", 3), pid("A", 4), pid("A", 5), pid("A", 6)],
    livenessId: pid("nik", 60),
  });

  const blocks = rootBlocks(diffReading(d2, { writes: [{ agent: "nik", from: 50, to: 69 }] }));

  expect(blocks[0]!.removed).toBeUndefined();  // every word struck, but the passage is still there
  expect(blocks[1]!.removed).toBe(true);
});

// BORN AND BURIED IS A RULE ABOUT PASSAGES TOO (owner, on screen, 2026-09-24: a lone bullet with
// no words in it, at full ink, being walked to).
//
// A block somebody added and somebody else removed, both inside the window this reader was away,
// was emitted as a removed block -- and its words were rightly absent, because the reader never
// saw them live. What is left is an empty passage: a bullet with nothing beside it, counted as a
// change and walked to. The marker takes the same rule its text already takes.
test("a block added and removed inside the same change set is not there at all", () => {
  const d0 = doc(marker(pid("m", 0), "paragraph"), text(pid("A", 1), "kept"));
  const d1 = applyOp(d0, {
    op: "splice",
    deleteIds: [],
    insert: { after: pid("A", 4), content: [marker(pid("sam", 10), "list-item"), text(pid("sam", 11), "gone")] },
  });
  const d2 = applyOp(d1, {
    op: "splice",
    deleteIds: [pid("sam", 10), pid("sam", 11), pid("sam", 12), pid("sam", 13), pid("sam", 14)],
    livenessId: pid("alex", 60),
  });

  const blocks = rootBlocks(diffReading(d2, {
    writes: [{ agent: "sam", from: 10, to: 19 }, { agent: "alex", from: 60, to: 69 }],
  }));

  expect(blocks).toHaveLength(1);
  expect(blocks[0]!.inline.map((n) => n.kind === "text" ? n.text : "?")).toEqual(["kept"]);
});
