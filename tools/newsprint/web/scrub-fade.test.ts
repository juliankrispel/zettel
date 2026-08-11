// @vitest-environment jsdom
import { test, expect } from "vitest";
import { doc, marker, text, pid, tx, spliceAt, type Doc } from "@zettel/model";
import { footprintOf } from "@zettel/marginalia";
import { applyFootprintFade } from "./scrub-fade.ts";
import { renderScrub } from "./scrub-render.ts";

// Same fixture idiom footprint.test.ts uses: real multi-character words, so there is a safe
// interior offset (not a marker boundary) to splice into for each block. Offsets below are
// derived by hand from each run's length -- `marker` occupies one position, `text` occupies one
// position per character -- NOT from the PositionId counters (those are just id-space spacing,
// unrelated to the linear doc-offset space a mismatch here throws `RangeError` against).
const twoBlocks = (): Doc => doc(
  marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "first"),   // offsets 0 (marker), 1-5 ("first")
  marker(pid("seed", 10), "paragraph"), text(pid("seed", 11), "second"), // offsets 6 (marker), 7-12 ("second")
);

// Five real blocks, so a two-block change (2/5 = 0.4) and a four-block change (4/5 = 0.8) land on
// opposite sides of FADE_THRESHOLD (0.6) -- twoBlocks alone cannot distinguish "both blocks
// individually" from "the whole surface", because 2-of-2 is always >= threshold.
const fiveBlocks = (): Doc => doc(
  marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "first"),    // marker@0, text@1-5
  marker(pid("seed", 10), "paragraph"), text(pid("seed", 11), "second"), // marker@6, text@7-12
  marker(pid("seed", 20), "paragraph"), text(pid("seed", 21), "third"),  // marker@13, text@14-18
  marker(pid("seed", 30), "paragraph"), text(pid("seed", 31), "fourth"), // marker@19, text@20-25
  marker(pid("seed", 40), "paragraph"), text(pid("seed", 41), "fifth"),  // marker@26, text@27-31
);
// Safe interior (mid-word) splice offsets for fiveBlocks, one per block: 2, 9, 16, 22, 29.

// ⚠️ THE REQUIRED COUPLING GATE (task 9, non-negotiable per footprint.ts's own header): footprintOf
// mints keys with marginalia's local `agent:counter` one-liner; the rendered DOM is addressed by
// view-dom's `zid`, a SEPARATE one-liner in a package marginalia cannot depend on. Nothing pins
// the two are byte-identical -- if either ever drifts, `applyFootprintFade`'s node lookups
// silently select nothing and every test in BOTH packages stays green. This test renders a real
// document inertly, computes a real footprint over a transaction touching a known block, and
// asserts the footprint key actually SELECTS the rendered node -- not that the two format
// functions merely look alike on paper.
test("a footprintOf key selects the DOM node renderScrub actually stamped with data-z", () => {
  const d = twoBlocks();
  const t = tx({ origin: "insert", agent: "peer" }, spliceAt(d, 2, 0, [text(pid("peer", 1), "X")]));
  const keys = footprintOf(d, [t]);
  expect(keys).toEqual(["seed:0"]); // sanity: the known, single-block footprint

  const into = document.createElement("div");
  renderScrub(d, into);
  for (const key of keys) {
    expect(into.querySelector(`[data-z="${key}"]`)).not.toBeNull();
  }
});

test("a single-block transaction fades exactly that block, and no sibling", () => {
  const d = twoBlocks();
  const t = tx({ origin: "insert", agent: "peer" }, spliceAt(d, 2, 0, [text(pid("peer", 1), "X")]));
  const into = document.createElement("div");
  renderScrub(d, into);
  applyFootprintFade(into, d, [t]);
  const changed = [...into.querySelectorAll("[data-changed]")];
  expect(changed).toHaveLength(1);
  expect(changed[0]!.getAttribute("data-z")).toBe("seed:0");
  expect(into.hasAttribute("data-changed-all")).toBe(false);
});

test("a two-block transaction (under threshold) fades both blocks, individually", () => {
  const d = fiveBlocks();
  const t = tx({ origin: "insert", agent: "peer" },
    spliceAt(d, 2, 0, [text(pid("peer", 1), "X")]),
    spliceAt(d, 9, 0, [text(pid("peer", 2), "Y")]));
  const into = document.createElement("div");
  renderScrub(d, into);
  applyFootprintFade(into, d, [t]);
  const changedKeys = [...into.querySelectorAll("[data-changed]")].map((el) => el.getAttribute("data-z"));
  expect(changedKeys.sort()).toEqual(["seed:0", "seed:10"]);
  expect(into.hasAttribute("data-changed-all")).toBe(false);
});

// Red-first requirement (spec gate 5): the single-block case above must be able to fail when the
// implementation fades everything -- this test is what makes that failure mode observable at all,
// by proving the threshold degradation is a REAL branch, not the only path through the function.
test("a footprint past FADE_THRESHOLD fades the whole surface, not individual blocks", () => {
  const d = fiveBlocks();
  // Touch 4 of 5 blocks (0.8 >= FADE_THRESHOLD's 0.6) -- deliberately past the threshold.
  const t = tx({ origin: "insert", agent: "peer" },
    spliceAt(d, 2, 0, [text(pid("peer", 1), "w")]),
    spliceAt(d, 9, 0, [text(pid("peer", 2), "x")]),
    spliceAt(d, 16, 0, [text(pid("peer", 3), "y")]),
    spliceAt(d, 22, 0, [text(pid("peer", 4), "z")]));
  const into = document.createElement("div");
  renderScrub(d, into);
  applyFootprintFade(into, d, [t]);
  expect(into.hasAttribute("data-changed-all")).toBe(true);
  expect(into.querySelectorAll("[data-changed]")).toHaveLength(0);
});

test("an empty crossed range (the first frame of a scrub session) fades nothing", () => {
  const d = twoBlocks();
  const into = document.createElement("div");
  renderScrub(d, into);
  applyFootprintFade(into, d, []);
  expect(into.querySelectorAll("[data-changed]")).toHaveLength(0);
  expect(into.hasAttribute("data-changed-all")).toBe(false);
});

test("a later call clears the previous call's data-changed-all rather than accumulating", () => {
  const five = fiveBlocks();
  const bigJump = tx({ origin: "insert", agent: "peer" },
    spliceAt(five, 2, 0, [text(pid("peer", 1), "w")]),
    spliceAt(five, 9, 0, [text(pid("peer", 2), "x")]),
    spliceAt(five, 16, 0, [text(pid("peer", 3), "y")]),
    spliceAt(five, 22, 0, [text(pid("peer", 4), "z")]));
  const into = document.createElement("div");
  renderScrub(five, into);
  applyFootprintFade(into, five, [bigJump]); // sets data-changed-all
  expect(into.hasAttribute("data-changed-all")).toBe(true);

  const two = twoBlocks();
  const smallStep = tx({ origin: "insert", agent: "peer" }, spliceAt(two, 2, 0, [text(pid("peer", 5), "X")]));
  renderScrub(two, into); // a fresh subtree, as a real scrub move would render
  applyFootprintFade(into, two, [smallStep]);
  expect(into.hasAttribute("data-changed-all")).toBe(false);
  const changed = [...into.querySelectorAll("[data-changed]")];
  expect(changed).toHaveLength(1);
  expect(changed[0]!.getAttribute("data-z")).toBe("seed:0");
});
