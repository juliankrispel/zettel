// @vitest-environment jsdom
// Pin 1's cross-product fixture. `backward?: boolean` is optional on the PRODUCER side, which is
// exactly what lets an intermediary substitute absence for a value with tsc silent -- how `kind`
// died in parseMentions. Every site that REBUILDS a Sel (rather than passing one through) is a
// place direction can revert to forward unnoticed.
//
// The enumeration below IS this gate's input list. A rebuilder added without a row here does not
// fail -- so keeping this list current is the actual guarantee, and the spec's section 5 table
// is its twin. Neither is decoration.
//
// This file's own row list is NOT identical to the task-6 brief's sketch. Step 1 of the task
// (re-running the enumeration against the tree as it now stands, rather than trusting the
// brief's line numbers) turned up several more genuinely lossy rebuild sites than the brief
// named -- the native `beforeinput` path (mount.ts's onInput, the single highest-traffic undo
// site in the file) and five list-structure commands (toggleList/setBlockType/
// setSelectedListItems/indentItem/outdentItem) that all rebuilt `selBefore` from `r.lo`/`r.hi`
// after already holding the full `Sel` in `r`. All of those are fixed in mount.ts; this file
// gates a representative row per DISTINCT mechanism rather than one row per call site -- see
// docs/superpowers/specs/2026-08-10-selection-direction-design.md §5 for the full site-by-site
// table, including the sites judged safe (collapsed-only) or intentionally out of scope.
import { test, expect, beforeEach, afterEach, describe } from "vitest";
import { doc, marker, text, pid, spliceAt, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

const baseDoc = (): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdefgh"));

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

const textNode = (): Text => {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const n = w.nextNode();
  if (n === null) throw new Error("no text node");
  return n as Text;
};

const selectBackward = (from: number, to: number): void => {
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, to, t, from); // anchor at the RIGHT end
};

const isBackward = (): boolean => {
  const s = window.getSelection()!;
  return s.anchorOffset > s.focusOffset;
};

// One row per enumerated rebuilder (or, where several sites share the identical fix shape, one
// row per distinct mechanism -- see the file banner comment). `drive` performs the gesture that
// routes through that site.
const REBUILDERS: readonly { site: string; drive: (h: MountHandle) => void }[] = [
  {
    site: "mount.ts snapshot/restore round-trip (restoreCaretFromAnchor, both constructions)",
    // Brief defect: the sketch used `h.doc`, which does not exist on MountHandle (the doc
    // accessor is `getDoc()`) -- would have failed with "h.doc is undefined" before ever
    // reaching restoreCaretFromAnchor, for a reason unrelated to direction.
    drive: (h) => { h.debugRestoreCaretFromAnchor(h.debugSnapshotCaretAsAnchor()!, h.getDoc()); },
  },
  {
    site: "mount.ts insertText() -> commitInsertAt: undo restores selBefore",
    // Brief defect: the sketch called `h.insertText(3, "Z")` -- MountHandle.insertText takes
    // only a string and acts on the LIVE selection, no offset parameter. The fixture's own
    // `selectBackward(2, 6)` already establishes the live selection this edit replaces.
    drive: (h) => { h.insertText("Z"); h.undo(); },
  },
  {
    site: "mount.ts onInput (native beforeinput): undo restores selBefore",
    // The highest-traffic site of the whole class -- every real keystroke in a real browser
    // goes through this path, not through insertText()'s public API. A rebuilder here was
    // missing from the brief's own enumeration entirely (see the file banner comment).
    drive: (h) => {
      void h;
      root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "Z", cancelable: true, bubbles: true }));
      h.undo();
    },
  },
  {
    site: "mount.ts toggleMark() (doMark): undo restores selBefore",
    drive: (h) => { h.toggleMark("bold"); h.undo(); },
  },
  {
    site: "mount.ts toggleList(): undo restores selBefore",
    // Representative of the five list-structure commands (toggleList/setBlockType/
    // setSelectedListItems/indentItem/outdentItem) that all shared the identical
    // `selBefore: { lo: r.lo, hi: r.hi }` reconstruction after already holding `r: Sel` --
    // same fix (`selBefore: r`) applied to all five; see the spec table for the other four.
    drive: (h) => { h.toggleList(); h.undo(); },
  },
  {
    site: "mount.ts dispatch(): opts.select arm preserves backward",
    // Pin 1's headline site (the spec's `parseMentions` analogue): a conditional where only
    // ONE arm was lossy. This row drives the `opts.select` arm specifically; the sibling
    // clamp-fallback arm (`before` reconstructed when a dispatched op shrinks the doc) shares
    // the identical spread fix and is verified by code inspection (see the spec table) rather
    // than a second row, since reproducing it needs an op that shrinks the doc below the
    // selection's own endpoints -- a materially more complex fixture for the same fix shape.
    drive: (h) => {
      const d = h.getDoc();
      h.dispatch(spliceAt(d, 8, 0, [text(pid("ins", 0), "X")]), { select: { lo: 2, hi: 6, backward: true } });
    },
  },
];

const checkRow = (drive: (h: MountHandle) => void, site: string): void => {
  handle = mount(root, baseDoc(), { agent: "a" });
  selectBackward(2, 6);
  expect(isBackward(), "fixture did not start backward").toBe(true);
  drive(handle);
  expect(isBackward(), `${site} flipped a backward selection forward`).toBe(true);
};

describe("Pin 1: every Sel rebuilder preserves direction", () => {
  for (const { site, drive } of REBUILDERS) {
    test(site, () => checkRow(drive, site));
  }

  // COUNTED RED, not silenced. `refresh()`'s restore is UNCONDITIONAL -- it writes a fresh
  // selection every call, whether or not the reconcile disturbed anything; Task 8 (B2b) makes
  // it conditional (skip the write when the live selection already matches the snapshot), which
  // is what turns this row green.
  //
  // What this row asserts is narrower than the brief's original sketch, and that narrowing is
  // itself a Task-6 finding, not a shortcut. `checkRow((h) => h.refresh(), ...)` -- a bare
  // isBackward() check -- was tried first (it's the literal brief text) and came back GREEN, not
  // red: Pin 1 (Task 5, the anchor round-trip) and Pin 2's write seam (Task 4, `setBaseAndExtent`)
  // together already make `restoreCaretFromAnchor` direction-safe, and `refresh()` calls that
  // same, already-fixed pair (`debugSnapshotCaretAsAnchor`/`debugRestoreCaretFromAnchor`) with
  // nothing in between to undo their fix. Direction alone was therefore no longer red -- exactly
  // the "row is not measuring what it claims" case Task 6 was told to investigate rather than
  // paper over (verified with a throwaway probe: a bare `refresh()` over an unchanged doc left
  // `anchorOffset > focusOffset` true, but replaced the live `Range` object outright).
  //
  // The property that IS still true today, and is what Task 8 actually fixes, is the
  // UNCONDITIONAL write itself: refresh() replaces the Range even when the reconcile touched
  // nothing and the snapshot already matches the live selection exactly. That is directly
  // spec-testing-item-9's language ("A refresh() over an unchanged doc leaves a non-collapsed
  // selection byte-identical, including its direction") -- byte-identical, not merely
  // direction-identical, which is the assertion below.
  //
  // `test.fails` rather than `test.skip`, and the difference is the whole point: a skipped test
  // runs nothing and guards nothing, so when Task 8's fix lands NOTHING alarms -- someone must
  // REMEMBER to unskip it, and remembered obligations are where defects hide. `test.fails` runs
  // the row and expects it red, so the moment the fix works vitest reports "expected to fail but
  // passed" at exactly the right commit, naming exactly the right task. The flip enforces itself.
  // Precedent: packages/fuzz/src/projection-differential.test.ts:301, and the Playwright
  // test.fail() at tools/newsprint/e2e/empty-document.e2e.ts:47 which alarmed the day it landed.
  //
  // Written HERE because Task 6 is where the rebuilder class is enumerated; turned green THERE
  // because Task 8 owns the fix. A gate written by the task it judges is not a gate.
  test.fails("mount.ts refresh() restore path -- unconditional write, RED until Task 8", () => {
    handle = mount(root, baseDoc(), { agent: "a" });
    selectBackward(2, 6);
    const s = window.getSelection()!;
    const rangeBefore = s.getRangeAt(0);
    handle.refresh();
    expect(isBackward(), "refresh() flipped a backward selection forward").toBe(true);
    expect(s.getRangeAt(0), "refresh() replaced the Range even though nothing needed restoring").toBe(rangeBefore);
  });
});
