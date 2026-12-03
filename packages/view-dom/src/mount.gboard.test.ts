// @vitest-environment jsdom
//
// Task 7: the archived m3-scout battery (prototypes/m3-scout/run.ts), ported as NET-EFFECT
// cases. See docs/m3-scout-findings.md and prototypes/m3-scout/README.md for the archive's
// own framing: the spike drove a DOM-diff *inverter* directly (`reconcileBlock`) through a
// 7-step per-mutation splice trace; this codebase inverts once, at `compositionend` --
// per-mutation diagnosis was never the requirement, the FINAL result is. So each battery
// entry below is "given this before-text and this after-DOM-text, the model ends up correct
// after one compositionstart/mutate/compositionend cycle" -- not a replay of the spike's own
// intermediate steps.
//
// ENUMERATION (from prototypes/m3-scout/run.ts, read before any of this was written):
//
//   §1 Clean-intent battery (non-composition beforeinput), one doc threaded through 6 checks:
//     1.1 insertText "hi" appended at the caret                    -> "Say hi"
//     1.2 Backspace (deleteContentBackward) at the end              -> "Say h"
//     1.3 Forward-delete (deleteContentForward) at position 0       -> "ay h"
//     1.4 insertParagraph split @2 -> 2 blocks                      -> "ay" / " h"
//     1.5 (same split) block count assertion                        -> 2 blocks
//     1.6 Backspace at the start of the SECOND block merges back    -> 1 block
//   §2 Android Gboard composition ACID TEST:
//     2a. reconcile path: multi-keystroke IME insert incl. a mid-composition BACKSPACE
//         ("Say " -[composing, backspacing, recomposing]-> "Say help"), asserted at every
//         one of the spike's 7 intermediate steps PLUS the final commit -- collapsed here to
//         the NET effect per this task's instructions.
//     2b. naive intent-trusting path (the documented Android bug): CORRUPTS. KEPT LIVE.
//   §3 Autocorrect whole-word replacement (one DOM mutation): "teh" -> "the"
//   §4 Composition insert in the MIDDLE of existing text (no caret hint): "go there" -> "go over there"
//   §5 Genuinely ambiguous case: duplicate-character delete "aa" -> "a" (text correct;
//      *which* 'a' died is a guess -- a collab-anchor question, not a solo-correctness one)
//
// That is 10 distinct scenario-cases (collapsing §2a's 7-step trace into 1 net-effect case,
// as instructed; §1.4/§1.5 share one action and are ported as one test with two assertions).
// All 10 are ported below -- none dropped.
//
// PLUS ONE REQUIRED ADDITION, not in the archive: a composition whose mutations span TWO
// blocks. The archive predates Task 5's cross-block detection (the spike only ever diffed a
// single block) and has no case for it; this task's brief requires one here because that
// branch was completely uncovered until very recently and its absence hid a silent
// data-loss path (see mount.composition.test.ts's fix-round-3 header for the measured
// pre-detection behavior).
//
// Total ported: 10 archived cases (as 11 tests -- §2b is a PAIR: the corrupting control
// plus its fix, both required live) + 1 required addition = 12 tests. Running count is
// reported in Step 3 of task-7-report.md; see that file if 12 and the vitest count disagree.
//
// Every case asserts the oracle's (Task 6, handle.divergence()) EXPECTED reading, not a
// blanket "always empty" -- divergence() IS the battery's acceptance assertion, not a side
// claim, and what it should honestly report differs by case:
//   - Every case that COMMITS (successfully or as a no-op) asserts divergence() === [] --
//     the DOM was just synced from the model, so the two must agree.
//   - The cross-block case is the ONE place a non-empty reading is CORRECT: detection fires
//     BEFORE any commit, so block 2's DOM (mutated by the browser) and its model (untouched)
//     genuinely disagree at the moment the test observes them. An empty divergence() there
//     would mean the oracle is BLIND to the exact condition it exists to catch -- so that
//     case asserts the real, non-empty reading instead (see its own test for the measured
//     value: both blocks come back `{kind:"diverged", domText, modelText}`, not
//     `{kind:"unchecked"}` -- neither block's node map went stale, only their model went
//     unsynced).
//   - §2b's corruption control has NO handle at all, by construction: it applies the naive
//     intent directly to a bare Doc (no mount(), no DOM), so there is no divergence() to call
//     and nothing to "fix" by adding one -- see that test's own header.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize, spliceAt, apply, tx, type Doc } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";

// ============================================================================
// §1 fixtures -- non-composition beforeinput, module-scoped root/handle (mount.input.test.ts's
// own convention: independent fixture per test, fireBeforeInput dispatches a real InputEvent).
// ============================================================================

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const gOneBlockDoc = (str: string): Doc => doc(marker(pid("n", 0), "paragraph"), text(pid("n", 1), str));
const gTwoBlockDoc = (a: string, b: string): Doc =>
  doc(
    marker(pid("n", 0), "paragraph"), text(pid("n", 1), a),
    marker(pid("n", 10), "paragraph"), text(pid("n", 11), b),
  );

// Places a collapsed caret at `at` within `node` (same closure this file's composition
// fixtures below use, and mount.composition.test.ts's putCaret).
const putCaret = (node: Node, at: number): void => {
  const r = document.createRange();
  r.setStart(node, at);
  r.collapse(true);
  const s = window.getSelection()!;
  s.removeAllRanges();
  s.addRange(r);
};

// Dispatches a real, cancelable, bubbling beforeinput InputEvent at `root` after placing the
// caret at `charOffset` within `node` -- mount.input.test.ts's fireBeforeInput, generalized to
// accept an arbitrary target node (needed for §1.6, which composes on the SECOND block).
const fireBeforeInputAt = (node: Node, charOffset: number, inputType: string, data: string | null = null): void => {
  putCaret(node, charOffset);
  root.dispatchEvent(new InputEvent("beforeinput", { inputType, data, cancelable: true, bubbles: true }));
};

test("§1.1 clean-intent: insertText appends at the caret, no composition involved", () => {
  handle = mount(root, gOneBlockDoc("Say "), { peer: "v" });
  const textNode = root.querySelector("p")!.firstChild!;
  fireBeforeInputAt(textNode, 4, "insertText", "hi"); // caret at the end of "Say "
  expect(materialize(handle.getDoc())).toBe(" Say hi");
  expect(handle.divergence()).toEqual([]);
});

test("§1.2 clean-intent: Backspace (deleteContentBackward) at the end removes one character", () => {
  handle = mount(root, gOneBlockDoc("Say hi"), { peer: "v" });
  const textNode = root.querySelector("p")!.firstChild!;
  fireBeforeInputAt(textNode, 6, "deleteContentBackward"); // caret after "Say hi"
  expect(materialize(handle.getDoc())).toBe(" Say h");
  expect(handle.divergence()).toEqual([]);
});

test("§1.3 clean-intent: forward-delete (deleteContentForward) at position 0 removes the first character", () => {
  handle = mount(root, gOneBlockDoc("Say h"), { peer: "v" });
  const textNode = root.querySelector("p")!.firstChild!;
  fireBeforeInputAt(textNode, 0, "deleteContentForward");
  expect(materialize(handle.getDoc())).toBe(" ay h");
  expect(handle.divergence()).toEqual([]);
});

test("§1.4/§1.5 clean-intent: Enter (insertParagraph) splits the block into two", () => {
  handle = mount(root, gOneBlockDoc("ay h"), { peer: "v" });
  const textNode = root.querySelector("p")!.firstChild!;
  fireBeforeInputAt(textNode, 2, "insertParagraph"); // caret between "ay" and " h"
  // Two markers now (the original leading one plus the new split point): "ay" + marker-space
  // + " h" -- matching the archive's own "ay  h" (two spaces), with this fixture's leading
  // marker prepending a third space of its own.
  expect(materialize(handle.getDoc())).toBe(" ay  h");
  expect(root.querySelectorAll("p")).toHaveLength(2);
  expect(handle.divergence()).toEqual([]);
});

test("§1.6 clean-intent: Backspace at the start of the SECOND block merges it back into the first", () => {
  // Independent fixture (not chained off §1.4/§1.5) shaped as that split's own result: two
  // blocks, "ay" and " h". Backspace at the very start of block 2's content deletes the
  // POSITION one back from the caret -- which is exactly the marker's own position, per
  // input.ts's uniform `spliceAt` delete (no marker special-case) -- so this is a genuine
  // merge via the ordinary delete path, not a structural list-only branch (mount.ts's
  // keydown Backspace handler explicitly falls through for a non-list block: "non-list
  // without the void boundary -> unchanged", so this exercises onInput's plain
  // deleteContentBackward, same as §1.2).
  handle = mount(root, gTwoBlockDoc("ay", " h"), { peer: "v" });
  const secondTextNode = root.querySelectorAll("p")[1]!.firstChild!;
  fireBeforeInputAt(secondTextNode, 0, "deleteContentBackward");
  expect(root.querySelectorAll("p")).toHaveLength(1);
  expect(materialize(handle.getDoc())).toBe(" ay h"); // the marker's gone; text concatenates untouched
  expect(handle.divergence()).toEqual([]);
});

// ============================================================================
// §2-§5 fixtures -- composition-wrapped cases. mount.composition.test.ts's own
// `mountOneParaWith`/putCaret convention, reused verbatim (own host per test, try/finally
// cleanup) rather than adding a third copy of the same closure.
// ============================================================================

const mountOneParaWith = (str: string): { host: HTMLElement; handle: MountHandle } => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const d = doc(marker(pid("s", 0), "paragraph"), text(pid("s", 1), str));
  return { host, handle: mount(host, d, { peer: "a" }) };
};

const mountTwoParaWith = (a: string, b: string): { host: HTMLElement; handle: MountHandle } => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const d = doc(
    marker(pid("t", 0), "paragraph"), text(pid("t", 1), a),
    marker(pid("t", 10), "paragraph"), text(pid("t", 11), b),
  );
  return { host, handle: mount(host, d, { peer: "a" }) };
};

// §2a: the Android Gboard composition ACID TEST, ported as a NET-EFFECT case. The archive
// drove this as a 7-step per-mutation DOM trace: "Say " -> "Say h" -> "Say he" -> "Say hel"
// -> "Say hell" -> "Say hello" -> "Say hell" (mid-composition BACKSPACE, deletes 'o') ->
// "Say help" (recompose 'l'->'p') -> compositionend commits. This slice inverts ONCE, at
// compositionend (see this file's header) -- the composing window's own intermediate DOM
// mutations are deliberately un-intercepted (mount.composition.test.ts's
// "composition-window mutations are counted separately from escapes" already pins that), so
// there is nothing here for a per-step assertion to check that the single before/after diff
// doesn't already cover. What matters is: starting text "Say ", one composition covering the
// backspace-then-recompose, ending DOM text "Say help", data "help" (the FINAL composed
// word, not the 7-step trace) -> the model lands on the intended result.
test("§2a Android Gboard composition acid test: net effect of a mid-composition backspace/recompose", () => {
  const { host, handle: h } = mountOneParaWith("Say ");
  try {
    const p = host.querySelectorAll("p")[0]!;
    p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    p.firstChild!.textContent = "Say help";
    putCaret(p.firstChild!, 8);
    p.dispatchEvent(new CompositionEvent("compositionend", { data: "help", bubbles: true }));

    expect(materialize(h.getDoc())).toBe(" Say help");
    expect(h.divergence()).toEqual([]);
  } finally {
    h.destroy();
    host.remove();
  }
});

// ============================================================================
// §2b THE NEGATIVE CONTROL. prototypes/m3-scout/run.ts §2b modelled the naive
// intent-trusting path double-applying a composing word and asserted the model ends
// CORRUPTED -- aimed squarely at the approach this editor shipped before Task 5.
//
// KEPT LIVE, not deleted: a defect's memory is strongest when the defect is still
// reproducible beside its fix. `naiveCompositionCommit`/`applyIntent` below reconstruct the
// OLD onCompositionEnd body (mount.ts, commit 79dc990's parent -- recovered via
// `git show 79dc990^:packages/view-dom/src/mount.ts | sed -n '3268,3300p'`, never from plan
// prose):
//
//   const composed = (e as CompositionEvent).data ?? "";
//   if (composed.length > 0) {
//     const r = resolveRange();                 // r.lo: the caret's ABSOLUTE model offset,
//                                                // read off the ALREADY-mutated post-
//                                                // composition DOM (resolveRange runs the
//                                                // SAME DOM-selection -> model-offset seam
//                                                // onInput/insertText use)
//     const lo = r === null ? -1 : r.lo - composed.length;
//     if (r !== null && lo >= 0) {
//       loop.runExclusive(() => { commitInsertAt({ lo, hi: lo }, composed); });
//     } else {
//       bailed++;
//     }
//   }
//
// `commitInsertAt({lo, hi: lo}, composed)` builds Intent {kind:"replace", lo, hi: lo, text:
// composed} (mount.ts:1565-1571) -- lo===hi means a PURE insertion, delete count 0, so the
// whole composed word is spliced in NEXT TO whatever text the model already holds at `lo`,
// never removing it. That is the duplication.
//
// If someone reverts the inverter, this test's partner ("the inverter does not corrupt")
// goes red while this one stays green, and the pair says exactly what happened.
//
// DO NOT "fix" this test to make the corruption stop. Its assertion IS that the naive path
// corrupts.
// ============================================================================

type NaiveIntent = { lo: number; hi: number; text: string };

const naiveCompositionCommit = (_d: Doc, caret: number, data: string): NaiveIntent => {
  const lo = caret - data.length;
  return { lo, hi: lo, text: data };
};

const applyIntent = (d: Doc, intent: NaiveIntent): Doc =>
  apply(
    d,
    tx(
      { origin: "user", peer: "naive" },
      spliceAt(d, intent.lo, intent.hi - intent.lo, [text(pid("naive", 100), intent.text)]),
    ),
  );

test("§2b negative control: the naive intent-trusting path CORRUPTS a recomposed word", () => {
  // NO MountHandle here, BY CONSTRUCTION -- not an omission, so do not "fix" it later by
  // adding a divergence() assertion this test structurally cannot make. This test applies the
  // naive intent directly to a bare Doc (naiveCompositionCommit + applyIntent below), with no
  // mount() and no DOM at all: there is no host, no OffsetMap, nothing for divergence() to
  // walk. Every other case in this file mounts a real editor and can call handle.divergence();
  // this one is the one exception, and it is exempt because of what it's testing (the naive
  // path predates the whole DOM-diff mechanism divergence() reads), not because the assertion
  // was forgotten.
  //
  // Model holds " Say helo" (marker@0 renders as a leading space, text@1.."Say helo" occupies
  // absolute positions 1..8 -- 8 characters). Gboard's compositionend fires with data = the
  // WHOLE composed word "hello" (not the delta), and by the time it fires the DOM already
  // shows "Say hello" (9 characters) -- so resolveRange() on the POST-mutation DOM reads the
  // caret's absolute model offset as 10 (1 for the marker + 9 for "Say hello").
  const before = gOneBlockDoc("Say helo");
  const intent = naiveCompositionCommit(before, 10, "hello");
  expect(intent.lo).toBe(5); // caret(10) - data.length(5)
  const corrupted = applyIntent(before, intent);
  expect(materialize(corrupted)).not.toBe(" Say hello");
  // The measured corruption from Task 5's own commit message: composing "helo" -> "hello"
  // produces " Say hellohelo" -- "hello" spliced in at position 5 (right before the model's
  // still-resident "helo"), never replacing it.
  expect(materialize(corrupted)).toBe(" Say hellohelo");
  expect(materialize(corrupted)).toContain("hello"); // the duplication
});

test("§2b fix, same input: the inverter does NOT corrupt", () => {
  const { host, handle: h } = mountOneParaWith("Say helo");
  try {
    const p = host.querySelectorAll("p")[0]!;
    p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    p.firstChild!.textContent = "Say hello";
    putCaret(p.firstChild!, 9);
    p.dispatchEvent(new CompositionEvent("compositionend", { data: "hello", bubbles: true }));

    expect(materialize(h.getDoc())).toBe(" Say hello");
    expect(h.divergence()).toEqual([]);
  } finally {
    h.destroy();
    host.remove();
  }
});

// §3: autocorrect whole-word replacement, one DOM mutation.
test("§3 autocorrect whole-word replacement in one mutation: \"teh\" -> \"the\"", () => {
  const { host, handle: h } = mountOneParaWith("teh");
  try {
    const p = host.querySelectorAll("p")[0]!;
    p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    p.firstChild!.textContent = "the";
    putCaret(p.firstChild!, 3);
    p.dispatchEvent(new CompositionEvent("compositionend", { data: "the", bubbles: true }));

    expect(materialize(h.getDoc())).toBe(" the");
    expect(h.divergence()).toEqual([]);
  } finally {
    h.destroy();
    host.remove();
  }
});

// §4: composition insert in the MIDDLE of existing text -- no caret hint needed to anchor it,
// the block-id + prefix/suffix diff locates the change on its own.
test("§4 composition insert BETWEEN existing words", () => {
  const { host, handle: h } = mountOneParaWith("go there");
  try {
    const p = host.querySelectorAll("p")[0]!;
    p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    p.firstChild!.textContent = "go over there";
    putCaret(p.firstChild!, 13);
    p.dispatchEvent(new CompositionEvent("compositionend", { data: "over", bubbles: true }));

    expect(materialize(h.getDoc())).toBe(" go over there");
    expect(h.divergence()).toEqual([]);
  } finally {
    h.destroy();
    host.remove();
  }
});

// §5: the genuinely ambiguous case. "aa" -> "a": the prefix/suffix diff cannot tell WHICH 'a'
// the user removed. The archive's own finding: the resulting TEXT is always correct; only the
// tombstone/anchor attribution is a guess, which matters for collab anchor convergence, not
// for solo correctness -- exactly what this test checks (text + divergence), and no more.
test("§5 duplicate-character delete: \"aa\" -> \"a\" -- text is correct", () => {
  const { host, handle: h } = mountOneParaWith("aa");
  try {
    const p = host.querySelectorAll("p")[0]!;
    p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    p.firstChild!.textContent = "a";
    putCaret(p.firstChild!, 1);
    p.dispatchEvent(new CompositionEvent("compositionend", { data: "a", bubbles: true }));

    expect(materialize(h.getDoc())).toBe(" a");
    expect(h.divergence()).toEqual([]);
  } finally {
    h.destroy();
    host.remove();
  }
});

// REQUIRED ADDITION (brief item 5, not in the archive): a composition whose mutations span
// TWO blocks is declined outright -- nothing committed, crossBlockDeclines() counts it. The
// archive predates Task 5's cross-block detection (the spike only ever diffed a single
// block); this case belongs in the battery anyway because that branch was, until very
// recently, a genuinely uncaught silent-corruption path (see mount.composition.test.ts's
// fix-round-3 header for the measured pre-detection symptom: block 1 committed correctly,
// block 2's DOM edit silently stomped back to the model's stale text by syncDom, all four
// counters reading 0).
//
// THIS IS THE ONE CASE IN THE BATTERY WHERE divergence() BEING NON-EMPTY IS CORRECT. Detection
// fires and declines BEFORE any commit, so the DOM (which the browser already mutated for both
// blocks) and the model (untouched) genuinely disagree at the moment this test observes them --
// an empty reading here would mean the oracle cannot see the exact condition it exists to
// catch. Measured directly (a debug run against this fixture, thrown and read off the failure
// output before writing the assertion below -- not assumed): both blocks come back
// `{kind:"diverged", domText, modelText}`, NOT `{kind:"unchecked"}` -- neither block's node map
// went stale (no node was added or removed, only textContent mutated in place), so
// mapIsStaleFor is false for both and blockTextOf reads each block's real live text; it's the
// MODEL side that's stale, because nothing committed.
// FIX ROUND 4 re-pointing: driving both blocks' mutations synchronously (as this test
// originally did) is the shape a JS-driven test produces, not the shape a real keyboard
// produces -- see mount.composition.test.ts's own "ACROSS a microtask checkpoint" gate for
// the full explanation and the measured pre-fix-round-4 stomp this reproduces identically.
// `await Promise.resolve()` between the two blocks' mutations forces the same microtask
// checkpoint a real keyboard's separate-task dispatch does. Confirmed RED against the
// pre-fix-round-4 code before implementing the fix.
test("REQUIRED (not in the archive): a composition spanning TWO blocks, ACROSS a microtask checkpoint, is declined, and divergence() correctly reports BOTH blocks as diverged", async () => {
  const { host, handle: h } = mountTwoParaWith("one", "two");
  try {
    const p0 = host.querySelectorAll("p")[0]!;
    const p1 = host.querySelectorAll("p")[1]!;
    const before = materialize(h.getDoc());

    p0.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    p0.firstChild!.textContent = "onea";
    await Promise.resolve(); // microtask checkpoint -- block1's observer callback fires here
    p1.firstChild!.textContent = "twoX"; // a mutation reaching the OTHER block, a LATER task
    putCaret(p0.firstChild!, 4);
    p0.dispatchEvent(new CompositionEvent("compositionend", { data: "a", bubbles: true }));

    expect(materialize(h.getDoc())).toBe(before); // declined -- nothing committed at all
    expect(h.crossBlockDeclines()).toBe(1);

    // The oracle sees exactly what was declined: both blocks' DOM (mutated by the browser)
    // disagreeing with their untouched model text. This is NEW coverage -- the first
    // assertion anywhere in the suite about what divergence() says when the editor
    // deliberately declines, rather than after a successful commit.
    const d = h.divergence();
    expect(d).toHaveLength(2);
    expect(d).toContainEqual({ kind: "diverged", blockId: expect.any(String), domText: "onea", modelText: "one" });
    expect(d).toContainEqual({ kind: "diverged", blockId: expect.any(String), domText: "twoX", modelText: "two" });
  } finally {
    h.destroy();
    host.remove();
  }
});
