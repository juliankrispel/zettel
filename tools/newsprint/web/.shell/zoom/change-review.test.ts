// Slice 2 of the change-awareness spec: walking the passages somebody else changed.
//
// THE MODEL IS PURE AND THE LEDGER IS THE SAME ONE. What to walk, in what order, and what the line
// says are decided here from change acts plus the read-file set that `record-marks.ts` already
// projects the shelf from -- so the shelf's "changed" and the stepper's "1 of N" cannot disagree.
import { describe, expect, it } from "vitest";
import type { ChangeWrite } from "./change-review.ts";
import { blocksWithRemovals, blocksWritten, changeStops, kindOf, stepperLabel, stepperPlace, stepperSentence } from "./change-review.ts";
import type { BlockNode } from "@zettel/projection";
import { pid } from "@zettel/model";

const act = (over: Omit<ChangeWrite, "kind"> & { readonly kind?: ChangeWrite["kind"] }): ChangeWrite =>
  ({ kind: "added", ...over });

describe("change review · which passages to walk", () => {
  it("walks the blocks other seats changed, in document order", () => {
    const stops = changeStops({
      acts: [
        act({ file: "alex.9.json", seat: "alex", blocks: ["m:4"] }),
        act({ file: "alex.4.json", seat: "alex", blocks: ["m:2"] }),
      ],
      read: new Set(),
      reader: "julian",
      order: ["m:2", "m:4"],
    });

    expect(stops.map((stop) => stop.block)).toEqual(["m:2", "m:4"]);
  });

  it("leaves out what this reader wrote, and what they have already read", () => {
    const stops = changeStops({
      acts: [
        act({ file: "julian.1.json", seat: "julian", blocks: ["m:1"] }),
        act({ file: "alex.2.json", seat: "alex", blocks: ["m:2"] }),
        act({ file: "alex.3.json", seat: "alex", blocks: ["m:3"] }),
      ],
      read: new Set(["alex.2.json"]),
      reader: "julian",
      order: ["m:1", "m:2", "m:3"],
    });

    expect(stops.map((stop) => stop.block)).toEqual(["m:3"]);
  });

  it("names every seat that touched one passage, so the line can say who", () => {
    const stops = changeStops({
      acts: [
        act({ file: "alex.2.json", seat: "alex", blocks: ["m:2"] }),
        act({ file: "nik.3.json", seat: "nik", blocks: ["m:2"] }),
      ],
      read: new Set(),
      reader: "julian",
      order: ["m:2"],
    });

    expect(stops).toHaveLength(1);
    expect(stops[0]!.seats).toEqual(["alex", "nik"]);
    // Every file that touched this passage, because reaching it marks them ALL read -- a passage
    // half-read is a passage that would come back tomorrow saying the same thing.
    expect(stops[0]!.files).toEqual(["alex.2.json", "nik.3.json"]);
  });

  // A transaction whose footprint resolves to nothing -- every id it named is gone, or it never
  // touched the body at all -- has nowhere to send a reader, so it yields no stop rather than a
  // guess at where it landed.
  it("skips a write whose footprint names no block the document still holds", () => {
    const stops = changeStops({
      acts: [act({ file: "alex.2.json", seat: "alex", blocks: [] })],
      read: new Set(),
      reader: "julian",
      order: ["m:2"],
    });

    expect(stops).toEqual([]);
  });

  it("drops a block the document no longer holds", () => {
    const stops = changeStops({
      acts: [act({ file: "alex.2.json", seat: "alex", blocks: ["m:gone"] })],
      read: new Set(),
      reader: "julian",
      order: ["m:2"],
    });

    expect(stops).toEqual([]);
  });
});

describe("change review · what the line says", () => {
  const stop = { block: "m:2", seats: ["alex"], files: ["alex.2.json"], kind: "rewrote" as const };

  // WHO AND WHEN. The verb left the printed line when the diff moved into the record: beside a
  // passage whose words are struck, "removed this passage" says what the reader's eye already has
  // (owner, on screen, 2026-09-24). What a page cannot show is who wrote it, and when they say
  // they did -- and the place in the walk moved to the navigation row, which is the question it
  // actually answers.
  const T0 = 1_800_000_000_000;

  it("names the writer and when they claim to have written", () => {
    expect(stepperLabel({ ...stop, when: T0 - 12 * 60_000 }, 0, 2, T0)).toBe("alex · 12m ago");
  });

  // A WRITE THAT CLAIMED NO TIME IS NOT DATED BY THIS LINE. Nothing verifies a writer's clock, and
  // an arrival time presented as theirs would be a fact the record does not hold.
  it("says so when the write claimed no time at all", () => {
    expect(stepperLabel(stop, 0, 2, T0)).toBe("alex · time unclaimed");
  });

  it("names two writers without inventing a third", () => {
    expect(stepperLabel({ ...stop, seats: ["alex", "nik"], when: T0 }, 1, 2, T0)).toBe("alex and nik · just now");
  });

  it("counts the rest rather than listing everyone", () => {
    expect(stepperLabel({ ...stop, seats: ["alex", "nik", "edith"], when: T0 }, 0, 1, T0))
      .toBe("alex and 2 others · just now");
  });

  it("puts the place in the walk with the navigation", () => {
    expect(stepperPlace(1, 9)).toBe("2 of 9");
  });

  // UNPRINTED, NOT LOST. A reader who is not seeing the strikethrough is owed the verb, so the
  // accessible name keeps the whole sentence -- the zoom shell's own rule for the state dot, one
  // level down.
  it("keeps the full sentence for a reader the strikethrough cannot reach", () => {
    const when = T0 - 3 * 60_000;
    expect(stepperSentence({ ...stop, when }, 0, 2, T0)).toBe("alex rewrote this passage 3m ago · 1 of 2");
    expect(stepperSentence({ ...stop, kind: "added", when }, 0, 1, T0)).toBe("alex added this passage 3m ago · 1 of 1");
    expect(stepperSentence({ ...stop, kind: "removed", when }, 0, 1, T0)).toBe("alex removed this passage 3m ago · 1 of 1");
  });
});

// ---- which blocks a transaction actually WROTE ------------------------------------------------
// `footprintOf` was the first answer and it is the wrong one HERE: it collects every position id an
// op names, INCLUDING the `after` anchor an append is hung from, because it exists for fading --
// where marking the block that contains an edit is exactly right. For a walk it sent the reader to
// a paragraph nobody had touched and counted it as a stop. Seen on screen, 2026-09-22:
// `alex.154-209.json -> "Sections come from shelf.zettel…"  "One more line from alex…"`, for an
// append that wrote only the second.

describe("what a transaction wrote", () => {
  const blockOf = (id: { readonly agent: string; readonly counter: number }): string | null =>
    id.agent === "ghost" ? null : `${id.agent}:${id.counter}`;

  it("counts inserted content, not the anchor it was hung from", () => {
    const append = {
      ops: [{
        op: "splice",
        insert: {
          after: { agent: "alex", counter: 153 },
          content: [
            { kind: "marker", id: { agent: "alex", counter: 154 }, markerType: "paragraph" },
            { kind: "text", startId: { agent: "alex", counter: 155 }, text: "hello" },
          ],
        },
        deleteIds: [],
      }],
    };

    expect(blocksWritten(append, blockOf)).toEqual(["alex:154", "alex:155"]);
  });

  it("counts what a delete removed, so a rewrite still has somewhere to stop", () => {
    const rewrite = {
      ops: [{ op: "splice", deleteIds: [{ agent: "nik", counter: 20 }], insert: null }],
    };

    expect(blocksWritten(rewrite, blockOf)).toEqual(["nik:20"]);
  });

  it("drops an id the document cannot place rather than guessing", () => {
    const stray = {
      ops: [{ op: "splice", deleteIds: [{ agent: "ghost", counter: 1 }], insert: null }],
    };

    expect(blocksWritten(stray, blockOf)).toEqual([]);
  });
});

describe("what kind of change it was", () => {
  it("calls an insert-only write an addition, and one that removed text a rewrite", () => {
    const added = { ops: [{ op: "splice", deleteIds: [], insert: { content: [] } }] };
    const rewrote = { ops: [{ op: "splice", deleteIds: [{ agent: "nik", counter: 3 }], insert: null }] };

    expect(kindOf(added)).toBe("added");
    expect(kindOf(rewrote)).toBe("rewrote");
  });
});

// THE WORD FOLLOWS THE RENDERING (owner, on screen, 2026-09-23: "this one says nik rewrote the
// passage but I can't see a diff, should it say 'added'?"). It should: the text nik removed there
// was added and deleted inside the same unread window, so it was never live for this reader and
// nothing is struck. `kindOf` reads the transaction and is right about the WRITE; this reads the
// tree the surface paints, which is what the reader is being told about.
describe("what the line can claim", () => {
  const blockOf = (inline: BlockNode["inline"]): BlockNode =>
    ({ kind: "block", id: pid("m", 7), blockType: "paragraph", inline, children: [] });

  it("names a passage with something struck in it", () => {
    const tree = { kind: "root" as const, children: [blockOf([
      { kind: "text", text: "gone", attrs: { deleted: true, deletedBy: "nik" } },
    ])] };
    expect([...blocksWithRemovals(tree)]).toEqual(["m:7"]);
  });

  it("does not name a passage that only gained text", () => {
    const tree = { kind: "root" as const, children: [blockOf([
      { kind: "text", text: "new", attrs: { inserted: true, insertedBy: "nik" } },
    ])] };
    expect([...blocksWithRemovals(tree)]).toEqual([]);
  });

  it("looks inside nested blocks, where a list item's removal lives", () => {
    const item = blockOf([{ kind: "text", text: "gone", attrs: { deleted: true, deletedBy: "nik" } }]);
    const tree = { kind: "root" as const, children: [
      { kind: "block" as const, id: pid("m", 1), blockType: "list", inline: [], children: [item] },
    ] };
    expect([...blocksWithRemovals(tree)]).toEqual(["m:7"]);
  });
});

// "REMOVED" IS NOT A STRONGER "REWROTE" (owner, on screen, 2026-09-24: the line said "nik rewrote
// this passage" over a paragraph that was gone entirely). A rewritten passage is still there to
// read; a removed one is not, and the reader is owed that difference in the one word the line has.
it("says a passage was removed when the whole passage is gone", () => {
  expect(stepperSentence({ block: "m:1", seats: ["nik"], files: ["nik.1.json"], kind: "removed" }, 0, 2))
    .toContain("nik removed this passage");
});
