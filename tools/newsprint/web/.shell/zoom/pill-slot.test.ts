// Slice 4: WHO HOLDS THE ONE FLOATING LINE, and in what order.
//
// The shell permits a single floating element over the page (zoom-shell §3), so everything that
// wants to speak there queues rather than stacks. This is that queue as arithmetic: no DOM, no
// timing, so the rule can be read and argued with in one place instead of being spread across the
// three modules that mount into the slot.
import { describe, expect, it } from "vitest";
import { pillFor } from "./pill-slot.ts";

describe("the pill's slot", () => {
  it("gives a save failure the slot over everything else", () => {
    expect(pillFor({ failure: true, review: "replies", arrivals: 2 })).toBe("failure");
  });

  it("keeps a review in the slot while it is being walked", () => {
    expect(pillFor({ failure: false, review: "replies", arrivals: 3 })).toBe("review");
    expect(pillFor({ failure: false, review: "changes", arrivals: 3 })).toBe("review");
  });

  it("announces new replies to THIS record when no review is running", () => {
    expect(pillFor({ failure: false, review: null, arrivals: 1 })).toBe("arrivals");
  });

  it("says nothing when there is nothing to say", () => {
    expect(pillFor({ failure: false, review: null, arrivals: 0 })).toBe(null);
  });

  // A PAUSED REVIEW IS NOT A CLOSED ONE. The failure takes the slot; the review keeps its place
  // and comes back to it when the failure clears -- which is the whole reason this is a priority
  // rather than a sequence of mounts.
  it("returns the slot to the review when the failure clears", () => {
    const during = pillFor({ failure: true, review: "replies", arrivals: 0 });
    const after = pillFor({ failure: false, review: "replies", arrivals: 0 });
    expect([during, after]).toEqual(["failure", "review"]);
  });

  // NOTHING ABOUT ANOTHER RECORD EVER TAKES THIS SLOT (spec decision 10). The pill speaks for the
  // page you are on; other records are the shelf's to show, per row, where they can be ignored.
  it("has no level for other records at all", () => {
    const every = new Set([
      pillFor({ failure: false, review: null, arrivals: 0 }),
      pillFor({ failure: false, review: null, arrivals: 1 }),
      pillFor({ failure: false, review: "changes", arrivals: 0 }),
      pillFor({ failure: true, review: null, arrivals: 0 }),
    ]);
    expect([...every]).toEqual([null, "arrivals", "review", "failure"]);
  });
});
