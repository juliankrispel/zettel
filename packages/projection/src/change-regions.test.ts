// THE DEFECT THIS EXISTS FOR, measured on a real record (2026-09-23): `zettel read --changes`
// rendered a genuine `revise` of "quick brown fox" -> "slow grey badger" as
//
//     The {+slow grey+}[-quick-] b{+adge+}r[-own fox-] jumps over the lazy dog
//
// because `revise` diffs at the character and reuses the letters the two versions share.
import { expect, test } from "vitest";
import { pid, text, marker, doc } from "@zettel/model";
import { project } from "./project.js";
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
