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
  document.body.innerHTML = `<div id="zoom-frame"></div><div id="editor">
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

    // WHO AND WHEN in the kicker; the place in the walk sits with the navigation. The verb is
    // gone from the printed line -- the passage itself shows what happened -- and survives as the
    // accessible name, for a reader the strikethrough cannot reach.
    expect(line.querySelector(".zoom-change-label")!.textContent).toBe("alex · time unclaimed");
    expect(line.querySelector(".zoom-change-place")!.textContent).toBe("1 of 2");
    expect(line.querySelector(".zoom-change-label")!.getAttribute("aria-label"))
      .toBe("alex added this passage time unclaimed · 1 of 2");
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

    expect(document.querySelector(".zoom-change-label")!.textContent).toContain("alex and nik");
    expect(document.querySelector(".zoom-change-place")!.textContent).toBe("2 of 2");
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
    // The way out stays, and is still NAMED even though it prints a glyph: the words live in the
    // accessible name now, not in the button's text.
    expect(document.querySelector(".zoom-change-close")!.getAttribute("aria-label")).toBe("Close changes");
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

// ---- what it said before, from the reading rather than from a reconstruction -----------------

import { diffPieces } from "@zettel/projection";
import { pid, text, marker, doc, applyOp } from "@zettel/model";
import { readBlockProjection } from "@zettel/projection";

// THE CASE THE OLD QUOTE REFUSED. Two unread writes overlapping in one passage could not be
// unwound from tombstones -- a character inserted by one and deleted by the next belongs to both
// sets, and the result wove the two versions together ("was Notingisfthmexcepaatk", on screen,
// 2026-09-23), so the quote was guarded off to single-write stops and simply went missing.
//
// A diff reading does not reconstruct: it classifies each character by WHICH WRITE touched it, so
// overlap is not a special case and the guard is gone.
const overlapping = () => {
  // "one two three": alex removes "two" (alex.20), then nik removes "three" (nik.30) and adds
  // "four" -- two writes, one passage.
  const d0 = doc(
    marker(pid("m", 0), "paragraph"),
    text(pid("A", 1), "one "),
    text(pid("A", 5), "two "),
    text(pid("A", 9), "three"),
  );
  const d1 = applyOp(d0, { op: "splice", deleteIds: [pid("A", 5), pid("A", 6), pid("A", 7), pid("A", 8)], livenessId: pid("alex", 20) });
  const d2 = applyOp(d1, {
    op: "splice",
    deleteIds: [pid("A", 9), pid("A", 10), pid("A", 11), pid("A", 12), pid("A", 13)],
    livenessId: pid("nik", 30),
  });
  // nik's replacement text, inserted after the run its removal ended in.
  return applyOp(d2, {
    op: "splice",
    deleteIds: [],
    insert: { after: pid("A", 13), content: [text(pid("nik", 40), "four")] },
  });
};

const piecesFor = (writes: readonly { agent: string; from: number; to: number }[]) => {
  const block = readBlockProjection(overlapping(), pid("m", 0), { changes: { writes } })!.block;
  return diffPieces(block, (node) => node.kind === "text" ? node.text : "￼");
};

it("reads two overlapping writes without weaving their versions together", () => {
  const pieces = piecesFor([{ agent: "alex", from: 20, to: 29 }, { agent: "nik", from: 30, to: 49 }]);
  const changed = pieces.filter((p) => p.kind === "changed");

  // ONE REGION: the reader is told what this passage said and what it says now -- not which write
  // is to blame for which letter, which is the question that produced the weaving. (Most of this
  // short passage changed, so it collapses to its two whole versions rather than pairing words;
  // either way the point stands, and neither version is woven from both.)
  expect(changed.map((p) => p.kind === "changed" && [p.old, p.now])).toEqual([["one two three", "one four"]]);
  // Both hands are named on the region they share.
  expect(changed.map((p) => p.kind === "changed" && p.seats)).toEqual([["alex", "nik"]]);
});

it("scopes to the writes it was asked about, not to every deletion the passage ever had", () => {
  const pieces = piecesFor([{ agent: "nik", from: 30, to: 49 }]);
  const changed = pieces.filter((p) => p.kind === "changed");

  // alex's removal is not nik's news: "two " is absent from BOTH versions here, not merely
  // unstyled -- scoping happens in the reading, before any of this grouping.
  expect(changed.map((p) => p.kind === "changed" && [p.old, p.now])).toEqual([["one three", "one four"]]);
});

// THE BUBBLE IS PLACED BEFORE THE PAGE HAS FINISHED MOVING (owner, on screen, 2026-09-23: "I
// think the position gets calculated before the sidebar is closed"). "Show changes" closes the
// shelf and starts the walk in the same breath, and the shelf's close animates
// `#zoom-frame { margin-left: 260px -> 0 }` over `--travel` -- so the passage keeps moving for the
// whole transition while the WINDOW never resizes. `scroll` and `resize` both stay silent, and the
// bubble kept the position the page had before it moved: over the text.
it("follows the passage while the page is still moving", () => {
  const passage = document.querySelector<HTMLElement>("[data-z='m:2']")!;
  let left = 600;
  passage.getBoundingClientRect = () => ({ top: 100, bottom: 130, left, right: left + 400, width: 400, height: 30, x: left, y: 100, toJSON: () => ({}) }) as DOMRect;

  const review = mountChangeReview({ host: document.body, stops, markRead: () => {} });
  const line = document.querySelector<HTMLElement>(".zoom-change-navigation")!;
  const before = line.style.left;

  // The shelf's close has begun: the frame's margin is animating, and the passage moves with it.
  left = 340;
  document.getElementById("zoom-frame")!.dispatchEvent(new Event("transitionend", { bubbles: true }));

  expect(line.style.left).not.toBe(before);
  review.close();
});

// ---- the surface the walk speaks over ---------------------------------------------------------

// Passages are found in the WALK'S OWN SURFACE, not in the page. While a walk is up the parked
// editor still holds a block for every `data-z` the walk names, earlier in document order, so a
// page-wide query would find those instead: scrolling a hidden element, and lighting a passage
// nobody can see.
it("looks passages up in its own surface, not in the parked editor", () => {
  document.body.innerHTML = `
    <div id="editor-parked" hidden><p data-z="m:2">stale</p><p data-z="m:7">stale</p></div>
    <div id="editor"><p data-z="m:2">fresh</p><p data-z="m:7">fresh</p></div>`;
  for (const node of document.querySelectorAll<HTMLElement>("[data-z]")) node.scrollIntoView = vi.fn();
  const surface = document.getElementById("editor")!;

  const review = mountChangeReview({ host: document.body, root: surface, stops, markRead: () => {} });

  const lit = document.querySelectorAll(".zoom-change-here");
  expect(lit).toHaveLength(1);
  expect(lit[0]!.textContent).toBe("fresh");
  review.close();
});

// THE EDITOR COMES BACK, however the walk ends. It is handed to the walk parked -- hidden, renamed
// -- and a walk that forgot to give it back would leave the record unreadable and uneditable with
// no way out but a reload.
it("tells its caller to put the editor back, on Close and on yielding the slot", () => {
  withPassages();
  const ends: string[] = [];

  const first = mountChangeReview({ host: document.body, stops, markRead: () => {}, onEnd: () => ends.push("closed") });
  document.querySelector<HTMLButtonElement>(".zoom-change-close")!.click();
  expect(ends).toEqual(["closed"]);
  first.close();

  const second = mountChangeReview({ host: document.body, stops, markRead: () => {}, onEnd: () => ends.push("yielded") });
  second.yieldSlot();
  expect(ends).toEqual(["closed", "yielded"]);
});
