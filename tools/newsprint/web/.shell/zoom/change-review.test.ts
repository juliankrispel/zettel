// Slice 2 of the change-awareness spec: walking the passages somebody else changed.
//
// THE MODEL IS PURE AND THE LEDGER IS THE SAME ONE. What to walk, in what order, and what the line
// says are decided here from change acts plus the read-file set that `record-marks.ts` already
// projects the shelf from -- so the shelf's "changed" and the stepper's "1 of N" cannot disagree.
import { describe, expect, it } from "vitest";
import type { ActBlock, ChangeAct } from "../../changes.ts";
import { changeStops, stepperLabel } from "./change-review.ts";

// Blocks are given as plain keys here and widened to `ActBlock` below: a fixture that spelled out
// every field would be asserting the shape of `changes.ts`, which is that module's own gate.
const act = (over: {
  readonly file: string;
  readonly seat: string;
  readonly blocks: readonly string[];
  readonly logIndex?: number | null;
}): ChangeAct => ({
  file: over.file,
  seat: over.seat,
  agentShaped: false,
  kind: "revision",
  logIndex: over.logIndex === undefined ? 0 : over.logIndex,
  blocks: over.blocks.map((key): ActBlock => ({ key, handle: key, text: "" })),
});

describe("change review · which passages to walk", () => {
  it("walks the blocks other seats changed, in document order", () => {
    const stops = changeStops({
      acts: [
        act({ file: "alex.9.json", seat: "alex", blocks: ["m:4"], logIndex: 1 }),
        act({ file: "alex.4.json", seat: "alex", blocks: ["m:2"], logIndex: 0 }),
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

  it("skips an act with no canonical position rather than guessing where it landed", () => {
    const stops = changeStops({
      acts: [act({ file: "alex.2.json", seat: "alex", blocks: [], logIndex: null })],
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
  const stop = { block: "m:2", seats: ["alex"], files: ["alex.2.json"] };

  it("names the writer and the place in the walk", () => {
    expect(stepperLabel(stop, 0, 2)).toBe("alex changed this passage · 1 of 2");
  });

  it("names two writers without inventing a third", () => {
    expect(stepperLabel({ ...stop, seats: ["alex", "nik"] }, 1, 2)).toBe("alex and nik changed this passage · 2 of 2");
  });

  it("counts the rest rather than listing everyone", () => {
    expect(stepperLabel({ ...stop, seats: ["alex", "nik", "edith"] }, 0, 1))
      .toBe("alex and 2 others changed this passage · 1 of 1");
  });
});
