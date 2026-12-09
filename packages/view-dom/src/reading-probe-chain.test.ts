// @vitest-environment jsdom
//
// THE PROBE CHAIN, AT THE REAL CALL SITE (Task 9,
// .superpowers/sdd/2026-08-04-reading-api-v1). Tab over a multi-item selection runs mount.ts's
// batch loop: one probe transaction PER MOVED ROOT, `probe = advanceProbe(probe, ops)`, so each
// root's own lookups see the previous roots' moves. Every probe is a NEW store, and `readingOf`
// memoizes on the store object -- so before this task, a batch over N roots paid N-1 full
// `recomputeIndex` walks of the record, one per probe generation, for a gesture whose per-item
// change is a single mark op.
//
// COUNTED, NEVER TIMED. The container observed is the reading layer's own fallback sink -- the ONLY
// door a recompute can leave through (`indexFor` reports before every `recomputeIndex` call, and a
// verified fold reports nothing, which is the entire point of it). That is what makes a reason LIST
// the right assertion here rather than a run counter: this gate is about which PATH was taken, and
// the paths are named.
//
// THE SIZE-INDEPENDENCE TEST IS THE LOAD-BEARING ONE. A fixed expected count on one fixture can be
// satisfied by luck; "the same number of recomputes whether the batch moves two roots or four" can
// only be satisfied by the chain actually being folded, because an unhinted batch's misses grow
// one-for-one with the roots it moves.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize, readingOf } from "@zettel/model";
import { debugSetReadingFallbackSinkForTest, fallbackCollector } from "@zettel/model/testing";
import { mount, project } from "@zettel/test-islands/bound";
import type { MountHandle } from "./mount.js";
import { toggleList } from "@zettel/kit";

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const collect = (fn: () => void): readonly string[] => {
  const c = fallbackCollector();
  const restore = debugSetReadingFallbackSinkForTest(c.sink);
  try { fn(); } finally { restore(); }
  return c.all().map((f) => f.reason);
};

// DOM point helpers, the same shape mount.list-multiselect.test.ts uses (none of the sibling list
// test files export theirs).
const domPointAt = (el: Element, charOffset: number): { node: Node; offset: number } => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let remaining = charOffset;
  let node = walker.nextNode();
  let last: Text | null = null;
  while (node) {
    const t = node as unknown as Text;
    if (remaining <= t.data.length) return { node: t, offset: remaining };
    remaining -= t.data.length;
    last = t;
    node = walker.nextNode();
  }
  if (last) return { node: last, offset: last.data.length };
  throw new Error("expected an element with a text child");
};
const selectIn = (el: Element, charOffset: number): void => {
  const { node, offset } = domPointAt(el, charOffset);
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};
const selectRange = (startEl: Element, startCharOffset: number, endEl: Element, endCharOffset: number): void => {
  const a = domPointAt(startEl, startCharOffset);
  const b = domPointAt(endEl, endCharOffset);
  const range = document.createRange();
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};
const fireEnter = (): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true }));
};
const fireInsertText = (data: string): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true }));
};
const fireTab = (): void => {
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", cancelable: true, bubbles: true }));
};

// A flat list of `n` single-character items, built through the real gestures.
const buildFlatList = (n: number): void => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "a")));
  const p = root.querySelector("p")!;
  selectIn(p, p.textContent!.length);
  handle.run(toggleList);
  for (let i = 1; i < n; i++) {
    const items = root.querySelectorAll("li");
    selectIn(items[i - 1]!, items[i - 1]!.textContent!.length);
    fireEnter();
    fireInsertText(String.fromCharCode(97 + i));
  }
};

// Select items 2..n and Tab: n-1 roots move, so the batch advances the probe n-1 times. `after`
// runs inside the SAME collect episode, so a caller can plant a positive control there.
const tabOverTail = (n: number, after?: () => void): readonly string[] => {
  buildFlatList(n);
  const items = root.querySelectorAll("li");
  expect(items, `fixture check: expected ${n} items`).toHaveLength(n);
  selectRange(items[1]!, 0, items[n - 1]!, items[n - 1]!.textContent!.length);
  return collect(() => { fireTab(); after?.(); });
};

test("a multi-item indent pays NO reading recompute at all -- not one per probe generation", () => {
  // The trailing read of an unrelated doc is a POSITIVE CONTROL, not incidental: this gate cannot
  // tell "no recompute happened" from "the sink stopped being called", and an empty list is what
  // both look like. Its presence proves the sink was live for the whole episode.
  //
  // AND ITS REASON IS THE SECOND HALF OF THE PROOF. `debugSetReadingFallbackSinkForTest` resets
  // `everComputed` to false on entry, so a control read landing in a fresh episode where NOTHING
  // succeeded would report `cold-start`. It reports `foreign-lineage`, which means `everComputed`
  // was already true when it ran -- and the only thing that ran in between was the Tab, which
  // reported nothing. A gesture that set `everComputed` without reporting a fallback is a gesture
  // that FOLDED. So this one list says all three things at once: the sink was alive, the batch
  // recomputed nothing, and the batch did real index work.
  const reasons = tabOverTail(3, () => {
    readingOf(doc(marker(pid("ctl", 0), "paragraph"), text(pid("ctl", 1), "control"))).blockAt(1);
  });
  expect(reasons, "a probe generation recomputed instead of folding its own transaction").toEqual(["foreign-lineage"]);
  // And the batch really happened -- so the count above is not the count of a no-op.
  expect(
    project(handle!.getDoc()).children[0]!.children!.map((c) => c.children?.length ?? 0),
    "the Tab did not nest both items",
  ).toEqual([1]);
  expect(materialize(handle!.getDoc())).toMatch(/^\s*a\s+b\s+c\s*$/);
});

test("the recompute count does NOT grow with the number of roots the batch moves", () => {
  const two = tabOverTail(3);   // 2 roots move
  handle?.destroy(); handle = undefined; root.remove();
  root = document.createElement("div"); document.body.appendChild(root);
  const four = tabOverTail(5);  // 4 roots move
  expect(
    four.length,
    `reading recomputes grew with the batch: 2 roots -> ${two.length}, 4 roots -> ${four.length}`,
  ).toBe(two.length);
  // Stated rather than left to inference: with the keystroke seam wired too, BOTH are zero. The
  // claim this test makes is about GROWTH, and it is the one that cannot be satisfied by luck --
  // an unhinted batch's misses grow one-for-one with the roots it moves, so 2-roots and 4-roots
  // agreeing is only possible if the chain is genuinely folded. Its positive control is the
  // `cold-start` in the test above, which shares this file's sink.
  expect(two.length, "the fixture stopped exercising the batch loop").toBe(0);
});

// ── THE KEYSTROKE SEAM (`txn-loop.ts`), which is a DIFFERENT seam from the probe loop ──────────
//
// The mount commits through `txn-loop.ts`, so until that loop recorded its own endpoints every keystroke's first read landed on a store the Reading memo had
// never seen and paid a full `recomputeIndex` walk -- EVERY keystroke, not just the first.
//
// Measured on `quoteLedRecord(512)` with a harness that wraps successor stores recursively (the
// blind spot `reading-migration.test.ts`'s own counters declare), one Enter:
//
//   before this task   keystroke 1: 2 runs() calls / 2,052 runs · keystrokes 2-4: 2 calls / ~2,057
//   after              keystroke 1: 2 runs() calls / 2,052 runs · keystrokes 2-4: 1 call / ~1,029
//
// The FIRST keystroke is unchanged and always will be: nothing is memoized yet, so there is no
// entry for any chain to be folded onto -- `cold-start` is the honest reason and a hint cannot
// repair it. What went to zero is the STEADY STATE. The ~1,029 that remain are
// `enumerateHostBindings`' own unconditional walk (audit row 5), which is not a memo miss and
// which no hint chain touches -- see `reading-migration.test.ts`'s header.
//
// This gate counts the reading sink rather than store iterators, because the sink is the door a
// recompute must leave through and it names WHICH path was taken; the run counts above are quoted
// for scale, not asserted, and are not a wall-clock claim.
test("after the first keystroke, no keystroke pays a reading recompute", () => {
  handle = mount(root, doc(
    marker(pid("q", 0), "blockquote"), text(pid("q", 1), "alpha"),
    marker(pid("q", 100), "paragraph"), text(pid("q", 101), "beta"),
  ));
  const quote = root.querySelector("blockquote")!;
  selectIn(quote, quote.textContent!.length);
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true }));

  // Three more Enters, each landing on the store the previous commit produced.
  const reasons = collect(() => {
    for (let i = 0; i < 3; i++) {
      const items = root.querySelectorAll("blockquote, p");
      selectIn(items[0]!, items[0]!.textContent!.length);
      root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true }));
    }
  });
  expect(reasons, "a keystroke's own commit did not hand its transaction to the next read").toEqual([]);
});

// THE LEFTOVER-LINK CASE, which is why `readingFor` checks that a chain ENDS at the doc in hand.
//
// A batch advances the probe once per moved root, INCLUDING after the last root's own lookups --
// so the final link is recorded and nobody ever reads that probe. It is still sitting in
// `pendingHints` when the gesture commits and the NEXT gesture reads the committed doc, which no
// probe link names. Offering it there would report `hint-rejected` -- the reason whose triage note
// says "chase the seam" -- for a read that is simply not the one the chain describes. Dropping it
// is what keeps the reason honest, and this is the gesture pair that reaches the case.
test("a gesture after a batch is not poisoned by the batch's leftover probe link", () => {
  buildFlatList(3);
  const items = root.querySelectorAll("li");
  selectRange(items[1]!, 0, items[2]!, items[2]!.textContent!.length);
  fireTab();
  const after = root.querySelectorAll("li");
  selectIn(after[after.length - 1]!, after[after.length - 1]!.textContent!.length);
  const reasons = collect(() => { fireEnter(); });
  expect(reasons, "the next gesture was handed the batch's leftover probe link").toEqual([]);
});
