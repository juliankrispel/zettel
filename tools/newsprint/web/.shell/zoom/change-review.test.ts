// Slice 2 of the change-awareness spec: walking the passages somebody else changed.
//
// THE MODEL IS PURE AND THE LEDGER IS THE SAME ONE. What to walk, in what order, and what the line
// says are decided here from change acts plus the read-file set that `record-marks.ts` already
// projects the shelf from -- so the shelf's "changed" and the stepper's "1 of N" cannot disagree.
import { describe, expect, it } from "vitest";
import type { ChangeWrite } from "./change-review.ts";
import { beforeTextOf, blocksWritten, changeStops, kindOf, stepperLabel } from "./change-review.ts";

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

  it("names the writer, what they did, and the place in the walk", () => {
    expect(stepperLabel(stop, 0, 2)).toBe("alex rewrote this passage · 1 of 2");
  });

  // THE VERB IS THE ANSWER TO "what changed?" a line can give: added means nothing you had read
  // has moved, rewrote means read it again.
  it("says added when nothing was taken away", () => {
    expect(stepperLabel({ ...stop, kind: "added" }, 0, 1)).toBe("alex added this passage · 1 of 1");
  });

  it("names two writers without inventing a third", () => {
    expect(stepperLabel({ ...stop, seats: ["alex", "nik"] }, 1, 2)).toBe("alex and nik rewrote this passage · 2 of 2");
  });

  it("counts the rest rather than listing everyone", () => {
    expect(stepperLabel({ ...stop, seats: ["alex", "nik", "edith"] }, 0, 1))
      .toBe("alex and 2 others rewrote this passage · 1 of 1");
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

// ---- what the passage said before ------------------------------------------------------------
// NO REPLAY, NO BASE DOCUMENT. The words a transaction removed are still in the store as
// tombstones, so the previous wording of ONE passage can be read straight off its runs: keep what
// the unread writes deleted, drop what they inserted. Everything else is the text both versions
// share.

describe("the passage as it was", () => {
  const run = (text: string, ids: string[], deleted = false) => ({ text, ids, deleted });

  it("puts back what was deleted and takes out what was added", () => {
    const before = beforeTextOf(
      [
        run("The update ", ["alex:1"]),
        run("failed", ["alex:2"], true),
        run("installed", ["nik:9"]),
        run(" cleanly.", ["alex:3"]),
      ],
      { inserted: new Set(["nik:9"]), deleted: new Set(["alex:2"]) },
    );

    expect(before).toBe("The update failed cleanly.");
  });

  it("leaves tombstones somebody else made buried", () => {
    const before = beforeTextOf(
      [run("Live text", ["a:1"]), run(" and an older cut", ["a:2"], true)],
      { inserted: new Set(), deleted: new Set() },
    );

    expect(before).toBe("Live text");
  });

  it("returns the passage unchanged when the writes only added", () => {
    const before = beforeTextOf(
      [run("First. ", ["a:1"]), run("Second.", ["b:2"])],
      { inserted: new Set(["b:2"]), deleted: new Set() },
    );

    expect(before).toBe("First. ");
  });
});
