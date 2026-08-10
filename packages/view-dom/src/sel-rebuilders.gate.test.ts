// @vitest-environment jsdom
// Pin 1's cross-product fixture. `backward?: boolean` is optional on the PRODUCER side, which is
// exactly what lets an intermediary substitute absence for a value with tsc silent -- how `kind`
// died in parseMentions. Every site that REBUILDS a Sel (rather than passing one through) is a
// place direction can revert to forward unnoticed.
//
// The enumeration below IS this gate's input list. A rebuilder added without a row here does not
// fail -- so keeping this list current is the actual guarantee, and the spec's section 5 table
// is its twin. Neither is decoration. AS OF REVIEW ROUND 2, that sentence about the enumeration
// is aspirational for hand-written rows like these, not yet true of them: a `selBefore: { lo:
// r.lo, hi: r.hi }` added to a brand-new command tomorrow would NOT make any row here fail. The
// property "adding a rebuilder without a row fails" is instead delivered by the source-scan gate
// in `sel-rebuilders.selBefore.gate.test.ts` (Important 3), which greps `mount.ts` itself for the
// lossy shape. This file's rows exist for the BEHAVIOURAL half (does the fix actually preserve
// direction end to end through a real gesture), which a source scan cannot see.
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
//
// REVIEW ROUND 2 findings fixed here (see task-6-report.md's "Fix report" appendix for the full
// account):
//  - Important 1: toggleList (and, less visibly, indentItem/outdentItem) flipped a backward
//    selection forward in the LIVE write, not just in the undo unit -- the old "toggleList():
//    undo restores selBefore" row only ever checked the POST-UNDO state, so it stayed green while
//    the user-visible gesture was broken. Renamed for honesty, and a new row below checks the
//    live post-gesture state directly.
//  - Important 2: the old single `test.fails` row for `refresh()` bundled a passing assertion
//    (direction survives) with a failing one (Range identity) -- `test.fails` passes when the
//    body throws for ANY reason, so if a future regression broke direction, the identity
//    assertion below it would still throw, the row would still report "expected fail", and
//    nothing would distinguish the two failure modes. Split into an ordinary green row (locking
//    in Tasks 4+5's direction fix, which had no other green assertion anywhere in the suite) and
//    a `test.fails` row containing ONLY the identity assertion, moved to its own `describe` since
//    it is about write-redundancy (B2b), not about a rebuilder dropping `backward`.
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
    // Renamed (review round 2, Important 1): the old name ("toggleList(): undo restores
    // selBefore") read as a general direction guarantee for toggleList, but this row only ever
    // exercised the POST-UNDO state -- it stayed green even while the LIVE post-gesture write
    // flipped direction forward (see the next row, which checks exactly that and was red before
    // the fix). Undo and the live write are two different code paths inside toggleList
    // (`pushUndo`'s selBefore vs. the immediate `writeSelection(selAfter)`), and this row can
    // only speak for the former.
    site: "mount.ts toggleList(): POST-UNDO state only -- undo restores selBefore",
    drive: (h) => { h.toggleList(); h.undo(); },
  },
  {
    // NEW (review round 2, Important 1). Representative of the five list-structure commands
    // (toggleList/setBlockType/setSelectedListItems/indentItem/outdentItem), all of which had a
    // `selAfter` translation (`{ lo: r.lo + caretShift, hi: r.hi + caretShift }`) that dropped
    // `backward` in the LIVE write -- toggleList's was unconditionally exposed (no collapsed
    // guard at all); indentItem's and outdentItem's were exposed for any real non-collapsed
    // single-item selection. Proven red before the fix: mount, `setBaseAndExtent(t,6,t,2)`,
    // `toggleList()` -> live selection came back forward.
    site: "mount.ts toggleList(): the LIVE post-gesture write preserves backward",
    drive: (h) => { h.toggleList(); },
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
  {
    // NEW (review round 2, Important 2). `refresh()`'s direction preservation is the deliverable
    // of Tasks 4 (the `setBaseAndExtent` write seam) and 5 (the anchor round-trip carrying
    // `backward`) -- and had no green assertion anywhere in the suite: `mount.selection-
    // direction.test.ts` covers snapshot/restore-across-an-edit but never calls `refresh()`
    // itself, and `mount.refresh-caret.test.ts:94` asserts anchor/focus offsets only for a
    // FORWARD selection. This row is the ordinary, ungated half of what used to be a single
    // bundled `test.fails` row (see the file banner) -- it is expected to be, and is, green.
    site: "mount.ts refresh(): a backward selection survives refresh(), live",
    drive: (h) => { h.refresh(); },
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
});

// Separate `describe` (review round 2, Important 2c): this is NOT a rebuilder dropping
// `backward` -- Tasks 4+5 already made `refresh()`'s restore direction-safe, proven by the green
// row above. What is still broken, and is what Task 8 (B2b) fixes, is that `refresh()`'s restore
// is UNCONDITIONAL: it replaces the live Range object on every call, whether or not the reconcile
// disturbed anything. Housing this under "every Sel rebuilder preserves direction" would have
// been the same mis-filing Important 2 flagged in the old bundled row, just moved one level up.
describe("refresh() write redundancy (B2b, Task 8) -- NOT a direction defect", () => {
  // COUNTED RED, not silenced. `test.fails` rather than `test.skip`, and the difference is the
  // whole point: a skipped test runs nothing and guards nothing, so when Task 8's fix lands
  // NOTHING alarms -- someone must REMEMBER to unskip it, and remembered obligations are where
  // defects hide. `test.fails` runs the row and expects it red, so the moment the fix works
  // vitest reports "expected to fail but passed" at exactly the right commit, naming exactly the
  // right task. The flip enforces itself. Precedent: packages/fuzz/src/projection-differential.
  // test.ts:301, and the Playwright test.fail() at tools/newsprint/e2e/empty-document.e2e.ts:47
  // which alarmed the day it landed.
  //
  // This row contains ONLY the write-redundancy assertion (review round 2, Important 2) -- the
  // direction assertion that used to sit above it in the same `test.fails` body is gone from
  // here entirely, because it already passes today (see the green row in the describe above) and
  // bundling a passing assertion into a `test.fails` body is actively harmful: `test.fails`
  // passes when the body throws for ANY reason, so a future regression that broke direction would
  // make THIS assertion throw first, the row would still report "expected fail", and nothing
  // would distinguish "direction broke" from "the write is still redundant, as expected". Two
  // properties, two rows -- one green, one red, each throwing for exactly the reason it claims to.
  //
  // Written HERE because Task 6 is where the rebuilder class is enumerated; turned green THERE
  // because Task 8 owns the fix. A gate written by the task it judges is not a gate.
  test.fails("mount.ts refresh() restore path -- unconditional write, RED until Task 8", () => {
    handle = mount(root, baseDoc(), { agent: "a" });
    selectBackward(2, 6);
    const s = window.getSelection()!;
    const rangeBefore = s.getRangeAt(0);
    handle.refresh();
    expect(s.getRangeAt(0), "refresh() replaced the Range even though nothing needed restoring").toBe(rangeBefore);
  });
});
