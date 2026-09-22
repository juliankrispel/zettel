// Slice 2 of the change-awareness spec: walking the passages somebody else changed.
//
// THE MODEL IS PURE AND THE LEDGER IS THE SAME ONE. What to walk, in what order, and what the line
// says are decided here from change acts plus the read-file set that `record-marks.ts` already
// projects the shelf from -- so the shelf's "changed" and the stepper's "1 of N" cannot disagree.
import { describe, expect, it } from "vitest";
import type { ChangeWrite } from "./change-review.ts";
import { changeStops, stepperLabel } from "./change-review.ts";

const act = (over: ChangeWrite): ChangeWrite => over;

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
