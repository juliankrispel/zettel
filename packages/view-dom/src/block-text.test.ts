// @vitest-environment jsdom
import { describe, test, expect } from "vitest";
import { blockTextOf, blockCaretOffset, blockModelTextOf } from "./block-text.js";
import { pid, doc, marker, text, island, materialize } from "@zettel/model";
import type { Doc, PositionId } from "@zettel/model";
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

describe("blockModelTextOf", () => {
  // AGED, ISLAND-BEARING FIXTURE: several blocks, an island, and tombstoned runs (including a
  // deleted MARKER), so the differential gate below exercises every liveness/boundary branch
  // this function shares with reading.ts's `spanFrom`, not just a synthetic single-block
  // happy path. Counters are spaced generously per run (not packed tight) so text-run ranges
  // (agent+counter) can never accidentally overlap a neighbour's id.
  const A0 = pid("a", 0); // block A's own marker
  const A1 = pid("a", 10); // text "ab" (len 2)
  const A3 = pid("a", 20); // island (len 1)
  const A4 = pid("a", 30); // text "c" (len 1)
  const A5 = pid("a", 40); // deleted text -- must not appear in either reading
  const A6 = pid("a", 50); // deleted marker -- must NOT end block A (mirrors spanFrom's skip)
  const A7 = pid("a", 60); // deleted text following the deleted marker -- ditto
  const B0 = pid("a", 100); // block B's own marker
  const B1 = pid("a", 110); // deleted text at the START of block B
  const B2 = pid("a", 120); // text "second"
  const C0 = pid("a", 200); // block C: island-only content
  const C1 = pid("a", 210); // island
  const D0 = pid("a", 300); // block D: empty, and the doc's last run

  const agedDoc: Doc = doc(
    marker(A0, "paragraph"),
    text(A1, "ab"),
    island(A3, "table"),
    text(A4, "c"),
    { ...text(A5, "XX"), deleted: true },
    { ...marker(A6, "paragraph"), deleted: true },
    { ...text(A7, "ghost"), deleted: true },
    marker(B0, "paragraph"),
    { ...text(B1, "DEAD"), deleted: true },
    text(B2, "second"),
    marker(C0, "paragraph"),
    island(C1, "table"),
    marker(D0, "paragraph"),
  );

  const LIVE_BLOCKS = [A0, B0, C0, D0];

  // Independently derives contentEnd from the model -- NOT by reusing blockModelTextOf's own
  // output length, which would make the differential check below circular. Finds the LIVE
  // offset of the next marker after `markerId` (mirroring spanFrom's own boundary walk,
  // reading.ts:533-543, but computing an OFFSET via `doc.store.offsetOf`, never accumulating
  // text), or the doc's live length when there is none.
  const contentEndOf = (d: Doc, markerId: PositionId): number => {
    let seenOwn = false;
    for (const r of d.store.runsFrom(markerId)) {
      if (r.deleted) continue;
      if (r.kind === "marker") {
        if (seenOwn) {
          const off = d.store.offsetOf(r.id);
          if (off !== null) return off;
        }
        seenOwn = true;
      }
    }
    return d.store.liveLength();
  };

  // THE DIFFERENTIAL GATE. `blockModelTextOf` and `materialize` are two independent
  // implementations that must agree on every live block's content slice; a comment claiming
  // they agree is not evidence, this loop is.
  test("DIFFERENTIAL: for every live block, equals materialize(doc) sliced to that block's content range", () => {
    for (const markerId of LIVE_BLOCKS) {
      const off = agedDoc.store.offsetOf(markerId)!;
      const contentStart = off + 1;
      const contentEnd = contentEndOf(agedDoc, markerId);
      const expected = materialize(agedDoc).slice(contentStart, contentEnd);
      expect(blockModelTextOf(agedDoc, markerId)).toBe(expected);
    }
  });

  test("returns text and a placeholder for an island, concatenated in order", () => {
    expect(blockModelTextOf(agedDoc, A0)).toBe("ab￼c");
  });

  test("an island-only block is one placeholder character", () => {
    expect(blockModelTextOf(agedDoc, C0)).toBe("￼");
  });

  test("an empty block (nothing before the next marker / doc end) is the empty string", () => {
    expect(blockModelTextOf(agedDoc, D0)).toBe("");
  });

  test("deleted runs never contribute, and a deleted marker does not end the block", () => {
    // A5 (deleted text "XX"), A6 (deleted marker), A7 (deleted text "ghost") all sit between
    // A4 and B0; none of them appear in block A's content, and the deleted marker in
    // particular does not terminate the walk early the way a live one would.
    const t = blockModelTextOf(agedDoc, A0);
    expect(t).toBe("ab￼c");
    expect(t).not.toContain("XX");
    expect(t).not.toContain("ghost");
  });

  test("refuses a marker id that was never seen", () => {
    expect(blockModelTextOf(agedDoc, pid("z", 999))).toBeNull();
  });

  test("refuses a deleted marker", () => {
    expect(blockModelTextOf(agedDoc, A6)).toBeNull();
  });
});

// THE CROSS-READER PARITY GATE. `blockTextOf` reads the DOM (`OffsetMapEntry.inlines`) and
// spells an opaque island as one placeholder character; `blockModelTextOf` reads the Doc
// directly and does the same. The diff a composition-end caller runs (DOM text vs model text)
// only means anything if those two spellings agree -- this is the island x block-text
// cross-product no single-reader fixture above covers, because each of those constructs only
// a DOM entry or only a Doc, never both for the SAME block.
describe("cross-reader parity: DOM and model agree on island placeholders", () => {
  test("blockTextOf(DOM entry) and blockModelTextOf(doc, markerId) agree for a block containing an island", () => {
    const markerId = pid("x", 0);
    const modelDoc = doc(
      marker(markerId, "paragraph"),
      text(pid("x", 10), "ab"),
      island(pid("x", 20), "table"),
      text(pid("x", 30), "c"),
    );
    // A DOM entry built the way render.ts's captureInline would: a real island shell element
    // (with unrelated, longer real textContent -- the same island hazard blockTextOf's own
    // test above pins) standing in for the island run, at the same position, flanked by real
    // text nodes for "ab" and "c".
    const islandShell = document.createElement("table");
    islandShell.textContent = "cell one cell two cell three";
    const entry: OffsetMapEntry = {
      markerId,
      inlines: [
        { node: document.createTextNode("ab"), len: 2 },
        { node: islandShell, len: 1 },
        { node: document.createTextNode("c"), len: 1 },
      ],
    };
    expect(blockTextOf(entry)).toBe(blockModelTextOf(modelDoc, markerId));
  });
});
