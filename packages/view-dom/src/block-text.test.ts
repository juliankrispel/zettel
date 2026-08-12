// @vitest-environment jsdom
import { describe, test, expect } from "vitest";
import { blockTextOf, blockCaretOffset } from "./block-text.js";
import { pid } from "@zettel/model";
import type { OffsetMapEntry } from "./render.js";

// Minimal stand-ins for the entry shape render.ts produces. Text nodes are real
// (vitest's jsdom env provides document); the entry is hand-built so these tests
// pin the READER, not the renderer.
const entryOf = (...texts: string[]): OffsetMapEntry => ({
  markerId: pid("a", 0),
  inlines: texts.map((t) => ({ node: document.createTextNode(t), len: t.length })),
});

describe("blockTextOf", () => {
  test("concatenates the entry's own inlines in order", () => {
    expect(blockTextOf(entryOf("Say ", "help"))).toBe("Say help");
  });

  test("an empty block is the empty string, not a throw", () => {
    expect(blockTextOf(entryOf())).toBe("");
  });

  // THE NESTED-CHILD HAZARD. An <li> with a nested <ul> under it has DOM
  // descendants whose text is NOT this block's content. The entry lists only the
  // block's own inlines, so the reader must never reach past them -- which is
  // exactly what el.textContent would do.
  test("does not read text belonging to a nested child block", () => {
    const li = document.createElement("li");
    const own = document.createTextNode("parent");
    const nestedUl = document.createElement("ul");
    nestedUl.appendChild(document.createElement("li")).appendChild(document.createTextNode("child"));
    li.appendChild(own);
    li.appendChild(nestedUl);

    const entry: OffsetMapEntry = { markerId: pid("a", 0), inlines: [{ node: own, len: 6 }] };
    expect(blockTextOf(entry)).toBe("parent");
    expect(li.textContent).toBe("parentchild"); // the trap, for contrast
  });

  // THE ISLAND HAZARD. render.ts pushes an opaque island's OWN SHELL ELEMENT into
  // `inlines` with `len: 1` (render.ts:238) -- "ONE opaque inline position, same as
  // a live island offset" -- but that shell's DOM textContent is whatever text lives
  // inside its rendered interior (e.g. every cell of a table), which has nothing to
  // do with the ONE model position it occupies. If blockTextOf summed
  // `node.textContent` unconditionally, a block containing an island would produce
  // block text whose length disagrees with blockCaretOffset's `len`-based
  // accumulation for every inline AFTER the island -- the exact half-safe failure
  // this reader exists to prevent, just moved inside this one module instead of
  // between two. A non-text node must contribute exactly `len` placeholder
  // characters, never its real textContent.
  test("an opaque island node contributes exactly len placeholder characters, not its DOM textContent", () => {
    const island = document.createElement("table");
    island.textContent = "way more text than one model position";
    const after = document.createTextNode("!");
    const entry: OffsetMapEntry = {
      markerId: pid("a", 0),
      inlines: [{ node: island, len: 1 }, { node: after, len: 1 }],
    };
    const text = blockTextOf(entry);
    expect(text).toHaveLength(2);
    expect(text.endsWith("!")).toBe(true);
    // The offset blockCaretOffset reports for a caret in `after` must be a valid index
    // into blockTextOf's own output -- the whole point of routing both reads through
    // the same `inlines`/`len` accounting.
    expect(blockCaretOffset(entry, after, 0)).toBe(text.length - 1);
  });
});

describe("blockCaretOffset", () => {
  test("maps a caret in the first inline to its own offset", () => {
    const e = entryOf("Say ", "help");
    expect(blockCaretOffset(e, e.inlines[0]!.node, 2)).toBe(2);
  });

  test("maps a caret in a later inline past the preceding inlines' lengths", () => {
    const e = entryOf("Say ", "help");
    expect(blockCaretOffset(e, e.inlines[1]!.node, 2)).toBe(6);
  });

  test("a caret at the very end maps to the block text's length", () => {
    const e = entryOf("Say ", "help");
    expect(blockCaretOffset(e, e.inlines[1]!.node, 4)).toBe(8);
  });

  // The refusal that keeps the two reads in agreement: a node this block does not
  // own has NO offset in this block, and saying so beats guessing one.
  test("refuses a node that is not one of this block's inlines", () => {
    const e = entryOf("parent");
    const foreign = document.createTextNode("child");
    expect(blockCaretOffset(e, foreign, 2)).toBeNull();
  });
});
