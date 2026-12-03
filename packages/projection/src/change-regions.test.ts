// THE DEFECT THIS EXISTS FOR, measured on a real record (2026-09-23): `zettel read --changes`
// rendered a genuine `revise` of "quick brown fox" -> "slow grey badger" as
//
//     The {+slow grey+}[-quick-] b{+adge+}r[-own fox-] jumps over the lazy dog
//
// because `revise` diffs at the character and reuses the letters the two versions share.
import { expect, test } from "vitest";
import { pid, text, marker, doc } from "@zettel/model";
import { project } from "@zettel/test-islands/bound";
import { rootBlocks } from "./tree.js";
import { diffPieces } from "./change-regions.js";
import type { BlockNode } from "./tree.js";

const display = (node: BlockNode["inline"][number]): string => node.kind === "text" ? node.text : "@";

// Build a block whose inline nodes carry the diff attributes directly -- the shape a diff reading
// produces, without having to mint the history that would produce it.
const block = (runs: readonly [string, "same" | "old" | "new"][]): BlockNode => {
  const d = doc(marker(pid("m", 0), "paragraph"), ...runs.map(([t], i) => text(pid("t", i * 100), t)));
  const projected = rootBlocks(project(d))[0]!;
  return {
    ...projected,
    inline: runs.map(([t, kind]) => ({
      kind: "text" as const,
      text: t,
      attrs: kind === "old" ? { deleted: true, deletedBy: "nik" }
        : kind === "new" ? { inserted: true, insertedBy: "nik" } : {},
    })),
  };
};

const render = (b: BlockNode): string => diffPieces(b, display)
  .map((p) => p.kind === "same" ? p.text : `[-${p.old}-]{+${p.now}+}`).join("");

test("a character-level edit reads as the words it changed", () => {
  const b = block([
    ["The ", "same"], ["slow grey", "new"], ["quick", "old"], [" b", "same"],
    ["adge", "new"], ["r", "same"], ["own fox", "old"], [" jumps over the lazy dog", "same"],
  ]);

  expect(render(b)).toBe("The [-quick-]{+slow grey+} [-brown fox-]{+badger+} jumps over the lazy dog");
});

test("unchanged text is left alone", () => {
  expect(render(block([["nothing happened here", "same"]]))).toBe("nothing happened here");
});

// Whitespace INSIDE an addition splits nothing: a phrase someone added is one addition.
test("a multi-word addition is one region", () => {
  const b = block([["keep ", "same"], ["two whole words", "new"], [" tail", "same"]]);
  expect(render(b)).toBe("keep [--]{+two whole words+} tail");
});

test("a pure deletion keeps its own words", () => {
  const b = block([["keep ", "same"], ["gone away", "old"], [" tail", "same"]]);
  expect(render(b)).toBe("keep [-gone away-]{++} tail");
});

// Two edits in one sentence stay two regions -- merging them would report a change to the words
// between them, which nobody touched.
test("separate edits stay separate", () => {
  const b = block([
    ["one ", "same"], ["A", "old"], ["B", "new"], [" middle ", "same"], ["C", "old"], ["D", "new"], [" end", "same"],
  ]);
  expect(render(b)).toBe("one [-A-]{+B+} middle [-C-]{+D+} end");
});

// The pieces are the same data both doors read, so the CLI's string and a caller's spans cannot
// disagree about where a change begins.
test("pieces carry both versions, where they sit, and who wrote them", () => {
  const pieces = diffPieces(block([["was ", "same"], ["old", "old"], ["new", "new"]]), display);
  expect(pieces).toEqual([
    { kind: "same", text: "was " },
    // from 4 (after "was ") to 7 (the three characters of "new" that a reader sees NOW). The
    // removed "old" advances nothing, because it holds no live position.
    { kind: "changed", old: "old", now: "new", from: 4, to: 7, seats: ["nik"] },
  ]);
});

// A PURE REMOVAL IS A POINT. There is no live extent to name: the words are not in the reading
// any more, and a range over the text that happens to follow them would name text nobody touched.
test("a removal collapses to a point at the live offset it left behind", () => {
  const pieces = diffPieces(block([["keep ", "same"], ["gone", "old"], [" tail", "same"]]), display);
  const changed = pieces.find((p) => p.kind === "changed")!;
  expect(changed).toEqual({ kind: "changed", old: "gone", now: "", from: 5, to: 5, seats: ["nik"] });
});

// Two seats in one region: a word one person removed and another replaced.
test("a region names every seat that wrote it", () => {
  const b = block([["a ", "same"], ["X", "old"], ["Y", "new"]]);
  const changed = diffPieces(b, display).find((p) => p.kind === "changed")!;
  expect(changed.kind === "changed" && changed.seats).toEqual(["nik"]);
});

// ---- the same grouping, for a surface that paints nodes ---------------------------------------

import { wordAlignedTree } from "./change-regions.js";
import type { ProjTree } from "./tree.js";

const treeOf = (inline: BlockNode["inline"]): ProjTree => ({
  kind: "root",
  children: [{ kind: "block", id: pid("m", 0), blockType: "paragraph", inline, children: [] }],
});
const inlineOf = (t: ProjTree) => (t.children[0] as BlockNode).inline;

// THE DEFECT, MEASURED IN A BROWSER (2026-09-23): the record rendered a real edit as the letters
// its two versions share -- <del>oe</del>, <del>ot</del> -- because each character-granular run
// became its own node.
test("a rendered diff groups into whole words", () => {
  const aligned = wordAlignedTree(treeOf([
    { kind: "text", text: "The relay restarts itself; the ", attrs: {} },
    { kind: "text", text: "the desktop ", attrs: { inserted: true, insertedBy: "alex" } },
    { kind: "text", text: "app", attrs: {} },
    { kind: "text", text: " does not", attrs: { deleted: true, deletedBy: "alex" } },
    { kind: "text", text: " needs a nudge", attrs: { inserted: true, insertedBy: "alex" } },
  ]));

  // "app" is untouched and says so; the words either side of it carry their own two versions.
  expect(inlineOf(aligned).map((n) => [n.kind === "text" ? n.text : "?", n.kind === "text" ? n.attrs : {}]))
    .toEqual([
      ["The relay restarts itself; the ", {}],
      ["the desktop ", { inserted: true, insertedBy: "alex" }],
      ["app", {}],
      [" does not", { deleted: true, deletedBy: "alex" }],
      [" needs a nudge", { inserted: true, insertedBy: "alex" }],
    ]);
});

// AN ISLAND IS NOT A CHARACTER. Folding one into the stream would render a comment anchor, a
// figure or any other island as the placeholder it displays as, and take the conversation hanging
// off it with it.
test("objects survive whole, and the text between them is grouped around them", () => {
  const island = { kind: "island" as const, id: pid("i", 1), islandType: "comment-thread", props: {}, attrs: {}, slots: {} };
  const aligned = wordAlignedTree(treeOf([
    { kind: "text", text: "before", attrs: { deleted: true, deletedBy: "nik" } },
    island,
    { kind: "text", text: "after", attrs: { inserted: true, insertedBy: "nik" } },
  ]));

  const nodes = inlineOf(aligned);
  expect(nodes[1]).toBe(island);
  expect(nodes[0]).toEqual({ kind: "text", text: "before", attrs: { deleted: true, deletedBy: "nik" } });
  expect(nodes[2]).toEqual({ kind: "text", text: "after", attrs: { inserted: true, insertedBy: "nik" } });
});

// UNTOUCHED TEXT KEEPS ITS OWN NODES, marks and all: regrouping is for the parts that changed, and
// flattening a bold run into plain text would edit the record's appearance to report on it.
test("a block with no change is returned with its marks intact", () => {
  const marked = { kind: "text" as const, text: "bold", attrs: { bold: true } };
  const aligned = wordAlignedTree(treeOf([{ kind: "text", text: "plain ", attrs: {} }, marked]));

  expect(inlineOf(aligned)[1]).toBe(marked);
});

// THE DEFECT ON SCREEN (owner, 2026-09-23): a heading that GAINED " — relay" rendered as
// "Ops [-notes-]{+notes — relay+}" -- saying nik removed a word he never touched, on a stop the
// line correctly called "added". The transaction was `del=0, ins=" — relay"`: a pure insertion.
//
// Merging the live word into both versions is what makes a REPLACEMENT legible ("brown fox" ->
// "badger"); doing it to a pure addition invents a removal. So the merge is for replacements only.
test("a pure addition leaves the word it grew from alone", () => {
  const pieces = diffPieces(block([["Ops notes", "same"], [" — relay", "new"]]), display);

  expect(pieces).toEqual([
    { kind: "same", text: "Ops notes" },
    { kind: "changed", old: "", now: " — relay", from: 9, to: 17, seats: ["nik"] },
  ]);
});

// A removal that eats the END of a word takes the whole word with it: the reader is shown
// "keeping" becoming "keep", not the word "keep" with three letters struck after it.
test("a removal inside a word shows the whole word, both ways", () => {
  const pieces = diffPieces(block([["keep", "same"], ["ing", "old"]]), display);

  expect(pieces).toEqual([{ kind: "changed", old: "keeping", now: "keep", from: 0, to: 4, seats: ["nik"] }]);
});

// But a removal of a WHOLE word leaves its neighbours alone -- they are words nobody edited.
test("a removal of a whole word leaves its neighbours alone", () => {
  const pieces = diffPieces(block([["keep ", "same"], ["gone", "old"], [" tail", "same"]]), display);

  expect(pieces.filter((p) => p.kind === "changed")).toEqual([
    { kind: "changed", old: "gone", now: "", from: 5, to: 5, seats: ["nik"] },
  ]);
});

// And a replacement still merges, which is the whole reason the merge exists.
test("a replacement still reads as its two whole versions", () => {
  const b = block([["b", "same"], ["adge", "new"], ["r", "same"], ["own fox", "old"]]);
  const changed = diffPieces(b, display).filter((p) => p.kind === "changed");

  expect(changed.map((p) => p.kind === "changed" && [p.old, p.now])).toEqual([["brown fox", "badger"]]);
});

// A PASSAGE SOMEBODY REWROTE OUTRIGHT (measured on a real record, 2026-09-24). Two unrelated
// sentences share letters by coincidence, and pairing them reports the coincidences:
//   [-Pos-]{+Every incident gets+}[-tmortems-]{+ a written+} [-belong-]{+record+} …
// Past half the passage there is no sentence left to anchor a comparison to, so it is shown whole
// both ways instead.
test("a wholesale rewrite reads as its two versions, not as twenty fragments", () => {
  const b = block([
    ["Pos", "old"], ["Every incident gets", "new"], ["tmortems", "old"], [" a written", "new"],
    [" ", "same"], ["belong", "old"], ["record", "new"],
  ]);

  const changed = diffPieces(b, display).filter((p) => p.kind === "changed");
  expect(changed).toHaveLength(1);
  expect(changed[0]!.kind === "changed" && changed[0]!.old).toBe("Postmortems belong");
  expect(changed[0]!.kind === "changed" && changed[0]!.now).toBe("Every incident gets a written record");
});

// AN EDIT IS NOT A REWRITE. Below the line, pairing is exactly what makes a change legible, and
// this is the shape that decided where the line sits: three words replaced in a sentence whose
// other half is untouched.
test("an edit that leaves most of the sentence standing still pairs its words", () => {
  const b = block([
    ["Runbook: check the ", "same"], ["tunnel", "old"], ["process", "new"],
    [" first, then the ", "same"], ["tunnel,", "old"], ["relay log,", "new"],
  ]);

  expect(diffPieces(b, display).filter((p) => p.kind === "changed")).toHaveLength(2);
});
