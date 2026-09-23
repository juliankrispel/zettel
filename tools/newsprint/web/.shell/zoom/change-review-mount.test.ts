// @vitest-environment jsdom
// The stepper as a LINE in the pill's slot (row 164), and what walking it writes.
//
// READING IS THE ONLY THING THAT CLEARS A MARK. Reaching a passage marks that passage's files read
// in the attention ledger -- the same set the shelf projects from -- and nothing else writes. No
// transaction, no receipt, no second ledger.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mountChangeReview } from "./change-review-mount.ts";
import type { ChangeStop } from "./change-review.ts";

const stops: ChangeStop[] = [
  { block: "m:2", seats: ["alex"], files: ["alex.2.json"], kind: "added" },
  { block: "m:7", seats: ["alex", "nik"], files: ["alex.7.json", "nik.7.json"], kind: "rewrote" },
];

const withPassages = () => {
  document.body.innerHTML = `<div id="editor">
    <p data-z="m:2">first</p><p data-z="m:5">quiet</p><p data-z="m:7">second</p>
  </div>`;
  for (const node of document.querySelectorAll<HTMLElement>("[data-z]")) {
    node.scrollIntoView = vi.fn();
  }
};

describe("change review · the line", () => {
  beforeEach(withPassages);

  it("says who changed the passage and where you are in the walk", () => {
    const review = mountChangeReview({ host: document.body, stops, markRead: () => {} });
    const line = document.querySelector(".zoom-change-navigation")!;

    expect(line.textContent).toContain("alex added this passage · 1 of 2");
    review.close();
  });

  it("marks the first passage read on arrival, without being asked to move", () => {
    const read: string[][] = [];
    const review = mountChangeReview({ host: document.body, stops, markRead: (files) => read.push([...files]) });

    expect(read).toEqual([["alex.2.json"]]);
    review.close();
  });

  it("Next change walks in document order and marks each passage as it arrives", () => {
    const read: string[][] = [];
    const review = mountChangeReview({ host: document.body, stops, markRead: (files) => read.push([...files]) });

    document.querySelector<HTMLButtonElement>(".zoom-change-next")!.click();

    expect(document.querySelector(".zoom-change-navigation")!.textContent)
      .toContain("alex and nik rewrote this passage · 2 of 2");
    expect(read).toEqual([["alex.2.json"], ["alex.7.json", "nik.7.json"]]);
    review.close();
  });

  it("marks the passage it is on, and the rule in the gutter follows it", () => {
    const review = mountChangeReview({ host: document.body, stops, markRead: () => {} });

    expect(document.querySelector("[data-z='m:2']")!.classList.contains("zoom-change-here")).toBe(true);
    document.querySelector<HTMLButtonElement>(".zoom-change-next")!.click();
    expect(document.querySelector("[data-z='m:2']")!.classList.contains("zoom-change-here")).toBe(false);
    expect(document.querySelector("[data-z='m:7']")!.classList.contains("zoom-change-here")).toBe(true);
    review.close();
  });

  it("ends itself at the last passage rather than offering a Next that goes nowhere", () => {
    const review = mountChangeReview({ host: document.body, stops, markRead: () => {} });

    document.querySelector<HTMLButtonElement>(".zoom-change-next")!.click();

    expect(document.querySelector(".zoom-change-next")).toBeNull();
    expect(document.querySelector(".zoom-change-navigation")!.textContent).toContain("Close changes");
    review.close();
  });

  it("Close changes takes the line and the marks away, and writes nothing more", () => {
    const read: string[][] = [];
    const review = mountChangeReview({ host: document.body, stops, markRead: (files) => read.push([...files]) });
    const before = read.length;

    document.querySelector<HTMLButtonElement>(".zoom-change-close")!.click();

    expect(document.querySelector(".zoom-change-navigation")).toBeNull();
    expect(document.querySelector(".zoom-change-here")).toBeNull();
    expect(read).toHaveLength(before);
    review.close();
  });

  it("a walk with nothing to show never mounts a line at all", () => {
    const review = mountChangeReview({ host: document.body, stops: [], markRead: () => {} });

    expect(document.querySelector(".zoom-change-navigation")).toBeNull();
    review.close();
  });

  // ONE REVIEW OWNS NEXT. Starting a reply review ends this one -- two steppers in one slot would
  // leave the reader pressing a Next that belongs to something they cannot see.
  it("closes when the reply review claims the slot", () => {
    const review = mountChangeReview({ host: document.body, stops, markRead: () => {} });

    review.yieldSlot();

    expect(document.querySelector(".zoom-change-navigation")).toBeNull();
    expect(document.querySelector(".zoom-change-here")).toBeNull();
  });
});
