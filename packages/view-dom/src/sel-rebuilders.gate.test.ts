// @vitest-environment jsdom
// Pin 1's cross-product fixture. `backward?: boolean` is optional on the PRODUCER side, which is
// exactly what lets an intermediary substitute absence for a value with tsc silent -- how `kind`
// died in parseMentions. Every site that REBUILDS a Sel (rather than passing one through) is a
// place direction can revert to forward unnoticed.
//
// The enumeration below IS this gate's input list, and this file is what actually PROVES
// direction survives: it mounts a real editor, sets a real backward `Selection`, drives a real
// gesture, and asserts on `anchorOffset`/`focusOffset` -- a signal no static text scan can fake.
// It does NOT, by itself, make "a rebuilder added without a row fails" true -- a `selBefore: {
// lo: r.lo, hi: r.hi }` added to a brand-new command tomorrow would not make any row here fail,
// since nothing drives it. `sel-rebuilders.scan.gate.test.ts` narrows that gap from the other
// side (a static shape fence over `mount.ts` itself), but review round 3 corrected an earlier
// claim that the two gates TOGETHER closed it completely -- they don't: the scan can be fooled by
// a spread of a directionless source, or a hardcoded `backward: false` (proven by injection; see
// that file's own banner and task-6-report.md). So: this file proves the behavioural property for
// every site someone found and rowed; the scan file catches the common careless miss on sites
// nobody rowed yet; neither one is a substitute for the other, and neither is complete alone.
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
//    nothing would distinguish the two failure modes. Split into an ordinary green row (Tasks
//    4+5's direction fix, driven through `refresh()`) and a `test.fails` row containing ONLY the
//    identity assertion, moved to its own `describe` since it is about write-redundancy (B2b),
//    not about a rebuilder dropping `backward`.
//    FINAL-REVIEW CORRECTION: round 2 justified that green row as locking in a fix "which had no
//    other green assertion anywhere in the suite". Both halves of that were wrong. It locked in
//    nothing (Task 8 then made a clean `refresh()` write nothing at all, so the row could not
//    fail -- see Critical 1 on the row itself, now fixed by driving a DISTURBING refresh), and
//    the fix was never assertion-less: this file's own first row drives the snapshot/restore
//    round trip directly, and `mount.selection-direction.test.ts` gates it across a real edit.
//
// REVIEW ROUND 3:
//  - New Defect A: this banner used to cite a file that does not exist
//    (`sel-rebuilders.selBefore.gate.test.ts`) -- the scan file is `sel-rebuilders.scan.gate.test.ts`.
//  - Promoted from deferred: the multi-root/non-collapsed "else" branch in setBlockType/
//    setSelectedListItems/indentItem/outdentItem (a fresh EXPANDED span, not a translation) had
//    the identical live-broken defect Important 1 found in the translation branches, differing
//    only in shape. New row below drives it via `setBlockType()`, whose guard means any
//    non-collapsed selection -- no multi-block fixture needed -- already takes that branch.
//
// KEYS SLICE 3b: toggleMark, toggleList and setBlockType are commands in commands.ts and
// default-keys.ts now, run through `handle.run`; mount.ts's own versions, and doMark and
// setSelectedListItems, are gone. A command names its selection by block id and offset (`kept`),
// and `applyEdit` writes it back with its direction. The rows below name the commands, and their
// notes are the history of the mount.ts code they replaced.
import { test, expect, beforeEach, afterEach, describe } from "vitest";
import { doc, marker, text, pid, spliceAt, type Doc } from "@zettel/model";
import type { Decoration } from "@zettel/projection";
import { blocks as defaultBlocks, marks as defaultMarks, setBlockType, toggleList } from "@zettel/kit";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";
import { toggleMark } from "./commands.js";

const baseDoc = (): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdefgh"));

let root: HTMLElement;
let handle: MountHandle | undefined;
// Presence decorations, mounted for EVERY row (empty by default -- `() => []` and `undefined`
// project identically) so a row whose gesture is a pure PRESENTATION repaint can make that
// repaint genuinely disturb the DOM. Only the `refresh()` row below sets it; see that row.
let remote: readonly Decoration[] = [];

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
  remote = [];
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
  // Raw DOM offsets are only comparable when both endpoints share a node. A row whose gesture
  // repaints decorations splits the paragraph's inline nodes, so its two endpoints land in
  // DIFFERENT text nodes and `anchorOffset > focusOffset` would compare two unrelated numbers.
  // Resolve to model offsets in that case, through the same seam production reads.
  if (s.anchorNode !== s.focusNode) {
    const h = handle;
    if (h === undefined) throw new Error("isBackward: no handle mounted");
    return h.debugResolveDomPoint(s.anchorNode!, s.anchorOffset) > h.debugResolveDomPoint(s.focusNode!, s.focusOffset);
  }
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
    site: "the toggleMark command: undo restores selBefore",
    drive: (h) => { h.run(toggleMark(defaultMarks.bold)); h.undo(); },
  },
  {
    // Renamed (review round 2, Important 1): the old name ("toggleList(): undo restores
    // selBefore") read as a general direction guarantee for toggleList, but this row only ever
    // exercised the POST-UNDO state -- it stayed green even while the LIVE post-gesture write
    // flipped direction forward (see the next row, which checks exactly that and was red before
    // the fix). Undo and the live write are two different code paths inside toggleList
    // (`pushUndo`'s selBefore vs. the immediate `writeSelection(selAfter)`), and this row can
    // only speak for the former.
    site: "the toggleList command: POST-UNDO state only -- undo restores selBefore",
    drive: (h) => { h.run(toggleList); h.undo(); },
  },
  {
    // NEW (review round 2, Important 1). Representative of the five list-structure commands
    // (toggleList/setBlockType/setSelectedListItems/indentItem/outdentItem), all of which had a
    // `selAfter` translation (`{ lo: r.lo + caretShift, hi: r.hi + caretShift }`) that dropped
    // `backward` in the LIVE write -- toggleList's was unconditionally exposed (no collapsed
    // guard at all); indentItem's and outdentItem's were exposed for any real non-collapsed
    // single-item selection. Proven red before the fix: mount, `setBaseAndExtent(t,6,t,2)`,
    // `toggleList()` -> live selection came back forward.
    site: "the toggleList command: the LIVE post-gesture write preserves backward",
    drive: (h) => { h.run(toggleList); },
  },
  {
    // NEW (review round 3, PROMOTED FROM DEFERRED). The multi-root/non-collapsed "else" branch
    // in setBlockType/setSelectedListItems/indentItem/outdentItem builds a FRESH expanded span
    // (`{ lo: firstOff + 1, hi: contentEndOf(...) }`, content-start of the first root to
    // content-end of the last) rather than translating `r` -- but it is still the same user
    // gesture, and dropped `backward` just as live as the translation branch Important 1 found.
    // Round-2's review filed this out-of-scope as a shape difference from Important 1; the
    // controller overruled that as the identical user-visible defect. `setBlockType`'s guard
    // (`roots.length === 1 && r.lo === r.hi`) means ANY non-collapsed selection -- even a
    // single-root one, no multi-block fixture needed -- already reaches this branch, which is
    // what this row drives. Proven red before the fix: this exact drive left the live selection
    // forward.
    site: "the setBlockType command: the LIVE write over a range preserves backward",
    drive: (h) => { h.run(setBlockType(defaultBlocks.heading)); },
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
      h.dispatch(spliceAt(d, 8, 0, [text(pid("ins", 10), "X")]), { select: { lo: 2, hi: 6, backward: true } });
    },
  },
  {
    // NEW (review round 2, Important 2). `refresh()`'s direction preservation is the deliverable
    // of Tasks 4 (the `setBaseAndExtent` write seam) and 5 (the anchor round-trip carrying
    // `backward`) composed -- i.e. Pin 2 -- observed through the public presentation entry.
    //
    // FINAL-REVIEW CRITICAL 1: this row drove a BARE `h.refresh()` until now, and that made it
    // toothless the moment Task 8 landed. Task 8 made `refresh()`'s restore CONDITIONAL, so a
    // refresh over a doc nothing has disturbed writes NO SELECTION AT ALL -- the row passed
    // because the selection was never touched, not because direction survived a write. The
    // review proved it by reintroducing defect A in full (`writeSelection` -> an unconditional
    // FORWARD `setBaseAndExtent`): 11 rows went red, this one stayed green. Round 2's note that
    // it was locking in "Tasks 4+5's direction fix, which had no other green assertion anywhere
    // in the suite" was therefore wrong twice over -- it locked in nothing, and it was never the
    // only candidate (`mount.selection-direction.test.ts` gates the snapshot/restore round trip
    // directly, as does this file's own first row).
    //
    // Fixed by making the refresh DISTURBING, in the shape `refresh()` actually exists for: a
    // peer's presence decoration changes, so the block's inline shape changes, reconcileBlockInto
    // re-appends the inline nodes, the live Range collapses, and the restore branch runs for
    // real. `refresh-selection-safe.test.ts`'s "Pin 2" row is the fuller statement of the same
    // claim (it additionally spies the write, so it cannot rot back into a no-op silently); this
    // row keeps the class gate's coverage of the site honest.
    site: "mount.ts refresh(): a backward selection survives a DISTURBING refresh(), live",
    drive: (h) => {
      remote = [{ from: 2, to: 4, className: "remote-selection" }];
      h.refresh();
    },
  },
];

const checkRow = (drive: (h: MountHandle) => void, site: string): void => {
  handle = mount(root, baseDoc(), { peer: "a", decorations: () => remote });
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
  // This row is why `refresh()` restores conditionally (Task 8, B2b): the restore is skipped
  // when the reconcile did not disturb the live selection, so the Range object survives a
  // no-op refresh() untouched.
  //
  // NOTE ON PLACEMENT: this stays in its own `describe`, NOT folded into the `REBUILDERS` array
  // above. `REBUILDERS`' shared `checkRow` only asserts `isBackward()` after `drive()` -- that's
  // the right check for a rebuilder dropping `backward`, but it is silent on Range *identity*,
  // which is the only thing this row is about. Routing this assertion through `checkRow` would
  // both lose it and re-create the exact mis-filing review round 2's Important 2 already fixed
  // once (see the file banner) -- a write-redundancy claim is not a direction claim.
  test("mount.ts refresh() restore path -- conditional write leaves an untouched Range alone", () => {
    handle = mount(root, baseDoc(), { peer: "a" });
    selectBackward(2, 6);
    const s = window.getSelection()!;
    const rangeBefore = s.getRangeAt(0);
    handle.refresh();
    expect(s.getRangeAt(0), "refresh() replaced the Range even though nothing needed restoring").toBe(rangeBefore);
  });
});
