// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { probe } from "./testing.js";
import { doc, marker, text, island, pid, materialize, spliceAt, tx, type Doc, type Transaction } from "@zettel/model";
import { tableIsland, cellKey, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";
import { keymap } from "./commands.js";

// The with-a-view island composition gate below needs a REAL island view
// (a table's own rendered shell has an interior DOM textContent, unlike the view-less
// island the crossed gate uses -- see that gate's own comment).

const twoParas = () =>
  doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "one"),
    marker(pid("a", 4), "paragraph"), text(pid("a", 5), "two"),
  );

// Helper aliases for composition tests
const makeDoc = doc;
const mk = marker;
const tx2 = text;
const p = pid;
const mat = materialize;

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

// Places a collapsed caret at `at` within `node`, shared by the cases below.
const putCaret = (node: Node, at: number): void => {
  const r = document.createRange();
  r.setStart(node, at);
  r.collapse(true);
  const s = window.getSelection()!;
  s.removeAllRanges();
  s.addRange(r);
};

// A fresh single-paragraph mount, own host/peer -- distinct from the
// module-level `root`/`handle` (peer "v") so the authorship test below can tell "this
// mount's peer" apart from a composition-specific stand-in.
const mountOneParaWith = (str: string): { host: HTMLElement; handle: MountHandle } => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const d = doc(marker(pid("s", 0), "paragraph"), text(pid("s", 1), str));
  return { host, handle: mount(host, d, { peer: "a" }) };
};

// Sanity: composing() is false by default.
test("mount exposes composition state, initially not composing", () => {
  handle = mount(root, twoParas(), { peer: "v" });
  // compositionState is the probe's, test-only surface.
  expect(probe(handle).compositionState.composing()).toBe(false);
});

// G-A3 wiring half: an applyExternal fired between compositionstart and
// compositionend is BUFFERED (does not immediately mutate the doc), then
// applied on compositionend.
test("applyExternal mid-composition buffers, then applies at compositionend", () => {
  handle = mount(root, twoParas(), { peer: "v" });
  const before = materialize(handle.getDoc());
  root.dispatchEvent(new Event("compositionstart"));
  // Build a remote insert at the end of block-2 ("two" -> "twoX"), peer "r".
  const remote = tx(
    { origin: "remote", peer: "r" },
    spliceAt(handle.getDoc(), 8, 0, [text(pid("r", 0), "X")]),
  );
  handle.applyExternal(remote);
  expect(materialize(handle.getDoc())).toBe(before);         // buffered, not applied
  expect(probe(handle).compositionState.composing()).toBe(true);
  expect(probe(handle).compositionState.drained()).toBe(0);

  root.dispatchEvent(new Event("compositionend"));
  expect(materialize(handle.getDoc())).not.toBe(before);     // drained
  expect(probe(handle).compositionState.drained()).toBe(1);
  expect(probe(handle).compositionState.composing()).toBe(false);
  // block-2 now reads "twoX"
  const paras = Array.from(root.querySelectorAll("p")).map((p) => p.textContent);
  expect(paras).toEqual(["one", "twoX"]);
});

// A applyExternal call OUTSIDE any composition window applies immediately
// (regression: the gate must not swallow non-composed remote txns).
test("applyExternal outside composition applies immediately", () => {
  handle = mount(root, twoParas(), { peer: "v" });
  const remote = tx(
    { origin: "remote", peer: "r" },
    spliceAt(handle.getDoc(), 8, 0, [text(pid("r", 0), "X")]),
  );
  handle.applyExternal(remote);
  const paras = Array.from(root.querySelectorAll("p")).map((p) => p.textContent);
  expect(paras).toEqual(["one", "twoX"]);
});

// G-A1: the composed run itself (the text the browser typed while composing)
// commits as ONE transaction, ONE undo unit, on compositionend -- not just the
// gate's drain of buffered EXTERNAL txns (that's the test above).
test("G-A1: composed text lands in the model as one transaction, one undo unit", () => {
  const d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hi"));
  const root2 = document.createElement("div");
  document.body.appendChild(root2);
  const h = mount(root2, d, { peer: "v" });
  try {
    const para = root2.querySelector("p")!;
    // caret between the two chars
    const range = document.createRange();
    range.setStart(para.firstChild!, 1);
    range.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    root2.dispatchEvent(new Event("compositionstart"));
    // The browser writes 'あ' into the DOM during composition; simulate that
    // (jsdom won't). This mirrors what happens in a real browser.
    para.firstChild!.textContent = "hあi";
    // Range must be collapsed after 'あ' so compositionend knows where the
    // composed run ended. Real browsers do this; we replicate it explicitly.
    const r2 = document.createRange();
    r2.setStart(para.firstChild!, 2);
    r2.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r2);

    root2.dispatchEvent(new CompositionEvent("compositionend", { data: "あ" }));

    expect(materialize(h.getDoc())).toBe(" hあi");
    // One undo restores.
    h.undo();
    expect(materialize(h.getDoc())).toBe(" hi");
  } finally {
    h.destroy();
    root2.remove();
  }
});

test("G-A2: an ordinary keystroke after compositionend lands in the RIGHT block", () => {
  const d = makeDoc(
    mk(p("a", 0), "paragraph"), tx2(p("a", 1), "one"),
    mk(p("a", 4), "paragraph"), tx2(p("a", 5), "two"),
  );
  const root2 = document.createElement("div");
  document.body.appendChild(root2);
  const h = mount(root2, d, { peer: "v" });
  try {
    // Compose in block-1 ("one"), then type in block-1 again, then verify
    // the "!" landed in block-1, not block-2 -- the exact drift the pre-fix
    // probe surfaced.
    const p0 = root2.querySelectorAll("p")[0]!;
    putCaret(p0.firstChild!, 3);
    root2.dispatchEvent(new Event("compositionstart"));
    p0.firstChild!.textContent = "oneあ";
    putCaret(p0.firstChild!, 4);
    root2.dispatchEvent(new CompositionEvent("compositionend", { data: "あ" }));

    // Now put the caret AT THE END of block-1 (the position the model reports,
    // which is what a real browser gives us after the composed run commits and
    // reconciles) and type "!".
    const p0after = root2.querySelectorAll("p")[0]!;
    putCaret(p0after.firstChild!, 4);
    root2.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "!", cancelable: true, bubbles: true }));

    const paras = Array.from(root2.querySelectorAll("p")).map((p) => p.textContent);
    expect(paras).toEqual(["oneあ!", "two"]);
  } finally {
    h.destroy();
    root2.remove();
  }
});

test("G-A3: an applyExternal mid-composition preserves BOTH the composed run and the remote txn", () => {
  const d = makeDoc(
    mk(p("a", 0), "paragraph"), tx2(p("a", 1), "one"),
    mk(p("a", 4), "paragraph"), tx2(p("a", 5), "two"),
  );
  const root2 = document.createElement("div");
  document.body.appendChild(root2);
  const h = mount(root2, d, { peer: "v" });
  try {
    // Compose in block-1
    const p0 = root2.querySelectorAll("p")[0]!;
    putCaret(p0.firstChild!, 3);
    root2.dispatchEvent(new Event("compositionstart"));
    p0.firstChild!.textContent = "oneあ";
    putCaret(p0.firstChild!, 4);

    // Remote arrives mid-composition: append "X" to block-2 ("two" -> "twoX")
    const remote = tx(
      { origin: "remote", peer: "r" },
      spliceAt(h.getDoc(), 8, 0, [text(pid("r", 0), "X")]),
    );
    h.applyExternal(remote);
    // Buffered, so block-2 is still "two"
    expect(Array.from(root2.querySelectorAll("p")).map((p) => p.textContent))
      .toEqual(["oneあ", "two"]); // block-1's DOM already shows the composed text (browser wrote it), block-2 unchanged

    root2.dispatchEvent(new CompositionEvent("compositionend", { data: "あ" }));

    expect(mat(h.getDoc())).toBe(" oneあ twoX");
    expect(Array.from(root2.querySelectorAll("p")).map((p) => p.textContent))
      .toEqual(["oneあ", "twoX"]);
    expect(probe(h).compositionState.drained()).toBe(1);
    // One undo restores the composition; another undo does NOT retract the remote
    // (external txns don't enter local History).
    h.undo();
    expect(mat(h.getDoc())).toBe(" one twoX");
  } finally {
    h.destroy();
    root2.remove();
  }
});

// composedMutations counts the composing window's own DOM traffic
// separately from escapes -- the window is deliberately un-intercepted, so a
// mutation inside it is expected, not an anomaly. If composedMutations were
// never incremented, or if escapes were still incremented for a mutation made
// while gate.composing() is true, this test fails.
test("composition-window mutations are counted separately from escapes", () => {
  handle = mount(root, twoParas(), { peer: "v" });
  const p0 = root.querySelectorAll("p")[0]!;

  p0.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  p0.firstChild!.textContent = "oneあ";
  p0.dispatchEvent(new CompositionEvent("compositionend", { data: "あ", bubbles: true }));

  // The window's mutation is counted, and NOT as an escape: the composing window is
  // deliberately un-intercepted, so a mutation there is expected, not an anomaly.
  expect(probe(handle).composedMutations()).toBeGreaterThan(0);
  expect(probe(handle).escapes()).toBe(0);
});

// ============================================================================
// crossBlockDeclines once did not detect what its name claims. It only
// ever fired when block RESOLUTION THREW (the caret's own node belonged to no block at
// all) -- never when the composing window's mutations genuinely spanned more than one
// block. A real cross-block composition resolved the caret's block fine, committed THAT
// block's diff, and let syncDom silently stomp the OTHER block's DOM edit back to whatever
// the model still said. Uncounted, unlogged, invisible.
//
// MEASUREMENT against the pre-detection code (verbatim, from the throwaway probe this test
// replaces):
//   materialize:          " onea two"   (block1 committed correctly; block2's MODEL never touched)
//   p0.textContent:       "onea"        (correct, matches the model)
//   p1.textContent:       "two"         (block2's DOM "twoX" SILENTLY STOMPED back to "two" by syncDom)
//   composedMutations():  2             (both records counted -- this part already worked)
//   crossBlockDeclines(): 0             (the bug: never detected)
//   staleMapDeclines():   0             (mapIsStaleFor does NOT already catch this under a wrong
//                                        name either -- block1's own node set was unchanged, no
//                                        node added/removed there, so it correctly reports "not
//                                        stale" for the block it WAS asked about; it has no reason
//                                        to know block2 changed too)
//   bailed():              0
// So this was NOT already safely caught under a misleading counter -- it was a genuine,
// fully uncaught silent-corruption path.
// ============================================================================
// WHY THE MICROTASK CHECKPOINT: driving BOTH blocks' mutations synchronously, in one task,
// before compositionend is not enough. That is the shape a JS-driven test
// (or a paste) produces, but NOT the shape a real keyboard produces: separate DOM mutations
// dispatched across separate tasks, with microtask checkpoints (where MutationObserver
// callbacks actually run) in between -- see packages/view-dom/e2e/gboard-composition.e2e.ts's
// own banner. `await Promise.resolve()` between the two blocks' mutations forces exactly
// that checkpoint: the observer callback for block1's mutation fires (and, pre-fix, drains
// itself out of existence) BEFORE block2 is ever touched. Red against a detector that only
// drains at compositionend, with the same byte-identical stomp signature measured above.
test("a composition whose mutations span TWO blocks, ACROSS a microtask checkpoint, is declined -- nothing committed, crossBlockDeclines() counts it, the other block's DOM is left for the next reconcile rather than stomped by this commit", async () => {
  handle = mount(root, twoParas(), { peer: "v" });
  const p0 = root.querySelectorAll("p")[0]!;
  const p1 = root.querySelectorAll("p")[1]!;
  const before = materialize(handle.getDoc());

  p0.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  // The "real" composition: block1's own text node mutated in place.
  p0.firstChild!.textContent = "onea";
  // A microtask checkpoint BETWEEN the two blocks' mutations -- the shape a real keyboard's
  // separate-task event dispatch produces, and the one a detector built on a
  // single observer.takeRecords() drain at compositionend is blind to: the observer
  // callback for block1's mutation has already fired and drained itself by the time
  // execution resumes here.
  await Promise.resolve();
  // A mutation reaching a DIFFERENT block, in a LATER task -- exactly what a genuine
  // cross-block composition (a merge, a spanning autocorrect, or any other engine quirk
  // that touches two blocks before compositionend) looks like at the DOM level across real
  // event dispatch, and what the detector must catch via mutation records accumulated
  // across the WHOLE composing window, not just whatever the final drain still holds.
  p1.firstChild!.textContent = "twoX";
  putCaret(p0.firstChild!, 4);
  p0.dispatchEvent(new CompositionEvent("compositionend", { data: "a", bubbles: true }));

  // Declined: nothing committed at all, not "block1's edit committed, block2 dropped".
  expect(materialize(handle.getDoc())).toBe(before);
  expect(probe(handle).crossBlockDeclines()).toBe(1);
  // composedMutations still counts BOTH records -- inspecting them for cross-block evidence
  // (whether via the running accumulator or the final drain) must not change what gets
  // counted as composing-window traffic.
  expect(probe(handle).composedMutations()).toBe(2);
});

// The companion silent outcome the SAME code path can still produce.
// EXACTLY ONE block was dirtied (the >1 check above never fires), but it is NOT the block the
// CARET resolved to -- the composing window mutated block2 while the caret sits in block1
// (unmutated). Without the guard: onCompositionEnd resolves the caret's block (block1),
// diffs it against itself (no change), invertBlockText returns null, NOTHING commits, and NO
// counter moves at all -- not even crossBlockDeclines -- while block2's real edit ("twoX")
// gets silently stomped back to "two" by the next reconcile, exactly like the >1 case, just
// with a size of 1 instead of 2 and therefore invisible to anyone checking only for the
// multi-block symptom.
test("a composition that dirtied exactly ONE block, but NOT the caret's resolved block, is also declined -- not silently no-op'd with every counter reading 0", () => {
  handle = mount(root, twoParas(), { peer: "v" });
  const p0 = root.querySelectorAll("p")[0]!;
  const p1 = root.querySelectorAll("p")[1]!;
  const before = materialize(handle.getDoc());

  p0.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  // The caret stays in (and compositionend fires from) block1, but block1's OWN text is
  // never touched -- only block2's is. A composing window whose only mutation lands
  // somewhere other than where the caret ends up.
  p1.firstChild!.textContent = "twoX";
  putCaret(p0.firstChild!, 3); // caret at the end of block1's UNCHANGED "one"
  p0.dispatchEvent(new CompositionEvent("compositionend", { data: "X", bubbles: true }));

  // Declined: nothing committed, block2's edit not silently absorbed into a no-op.
  expect(materialize(handle.getDoc())).toBe(before);
  expect(probe(handle).crossBlockDeclines()).toBe(1);
  expect(probe(handle).composedMutations()).toBe(1);
});

// An Enter with commands bound commits the composed text before asking them. When that commit
// declines (here the companion guard: the dirtied block is not the caret's), the model is still
// behind the DOM, so no command is asked, and the composition stays open with its evidence for
// compositionend: a second Enter asks nothing either.
test("an Enter whose composition flush declines asks no command and leaves the composition open, for a second Enter too", () => {
  let calls = 0;
  handle = mount(root, twoParas(), { peer: "v", keys: [keymap({ Enter: [() => { calls++; return {}; }] })] });
  const p0 = root.querySelectorAll("p")[0]!;
  const p1 = root.querySelectorAll("p")[1]!;
  p0.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  p1.firstChild!.textContent = "twoX";
  putCaret(p0.firstChild!, 3);
  const enter = (): void => { p0.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true })); };
  enter();
  const first = [calls, probe(handle).compositionState.composing()];
  enter();
  expect([first, [calls, probe(handle).compositionState.composing()]]).toEqual([[0, true], [0, true]]);
});

// The same declined flush, in core with no keys: the model is behind the DOM, so the Enter is
// refused (prevented, nothing planned) rather than split on the stale model, and the composition
// stays open for compositionend. (Before, core split "one" at the DOM's offset.)
test("an Enter whose composition flush declines is refused: prevented, the document unchanged, the composition open", () => {
  handle = mount(root, twoParas(), { peer: "v", keys: [] });
  const before = materialize(handle.getDoc());
  const p0 = root.querySelectorAll("p")[0]!;
  const p1 = root.querySelectorAll("p")[1]!;
  p0.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  p1.firstChild!.textContent = "twoX";
  putCaret(p0.firstChild!, 3);
  const e = new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true });
  p0.dispatchEvent(e);
  expect([e.defaultPrevented, materialize(handle.getDoc()), probe(handle).compositionState.composing()]).toEqual([true, before, true]);
});

// One count per declined Enter, and compositionend does not count the same decline again for the
// same composition. (It counted N Enters plus one.)
test("a declined flush counts once per Enter; compositionend does not count it again", () => {
  handle = mount(root, twoParas(), { peer: "v", keys: [] });
  const p0 = root.querySelectorAll("p")[0]!;
  const p1 = root.querySelectorAll("p")[1]!;
  p0.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  p1.firstChild!.textContent = "twoX";
  putCaret(p0.firstChild!, 3);
  const enter = (): void => { p0.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true })); };
  enter();
  enter();
  const atEnters = [probe(handle).crossBlockDeclines(), probe(handle).bailed()];
  p0.dispatchEvent(new CompositionEvent("compositionend", { data: "X", bubbles: true }));
  expect([atEnters, [probe(handle).crossBlockDeclines(), probe(handle).bailed()]]).toEqual([[2, 0], [2, 0]]);
});

// An Enter whose composition was flushed reads the live selection the flush wrote, not the
// browser's target ranges: that is not the valve's fallback, so `fallbacks` stays put, and it is
// counted on its own.
test("a flushed Enter is counted as flushedEnters, not as a fallback, though the browser gave target ranges", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hi")), { peer: "v", keys: [] });
  const para = root.querySelector("p")!;
  putCaret(para.firstChild!, 2);
  para.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  para.firstChild!.textContent = "hiあ";
  putCaret(para.firstChild!, 3);
  const e = new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true });
  const t = para.firstChild!;
  Object.defineProperty(e, "getTargetRanges", { value: () => [{ startContainer: t, startOffset: 3, endContainer: t, endOffset: 3, collapsed: true }] });
  para.dispatchEvent(e);
  expect([materialize(handle.getDoc()), probe(handle).fallbacks(), probe(handle).flushedEnters()]).toEqual([" hiあ ", 0, 1]);
});

// Core with no keys, an Enter while a composition is open: the composed text is committed first,
// then the block splits after it -- mid-block and at the block's end. The later compositionend
// changes nothing.
for (const [where, at, composed, after] of [
  ["mid-block", 1, "hあi", " hあ i"],
  ["at the block's end", 2, "hiあ", " hiあ "],
] as const) {
  test(`core with no keys: Enter mid-composition ${where} keeps the composed text and splits after it`, () => {
    handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hi")), { peer: "v", keys: [] });
    const para = root.querySelector("p")!;
    putCaret(para.firstChild!, at);
    para.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    para.firstChild!.textContent = composed;
    putCaret(para.firstChild!, at + 1);
    const e = new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true });
    para.dispatchEvent(e);
    const during = [e.defaultPrevented, materialize(handle.getDoc()), probe(handle).compositionState.composing()];
    para.dispatchEvent(new CompositionEvent("compositionend", { data: "あ", bubbles: true }));
    expect([during, materialize(handle.getDoc())]).toEqual([[true, after, false], after]);
  });
}

// Shift+Enter mid-composition in a block declared multiline takes a line: the composed text is
// committed first, and the newline lands after it.
test("core with no keys: Shift+Enter mid-composition in a code block keeps the composed text and adds a line after it", () => {
  handle = mount(root, doc(marker(pid("a", 0), "code"), text(pid("a", 1), "hi")), { peer: "v", keys: [] });
  const block = root.querySelector("[data-z]")!;
  const t = document.createTreeWalker(block, NodeFilter.SHOW_TEXT).nextNode() as Text;
  putCaret(t, 1);
  block.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  t.textContent = "hあi";
  putCaret(t, 2);
  const e = new InputEvent("beforeinput", { inputType: "insertLineBreak", cancelable: true, bubbles: true });
  block.dispatchEvent(e);
  const during = [e.defaultPrevented, materialize(handle.getDoc()), probe(handle).compositionState.composing()];
  block.dispatchEvent(new CompositionEvent("compositionend", { data: "あ", bubbles: true }));
  expect([during, materialize(handle.getDoc())]).toEqual([[true, " hあ\ni", false], " hあ\ni"]);
});

// A Shift+Enter in a paragraph, its composition at the paragraph's end, with a code block after it:
// the DOM's offset is past the paragraph's text in the model, and must not land a line in the code.
test("Shift+Enter at the end of a composing paragraph, before a code block, changes nothing and leaves the composition open", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hi"), marker(pid("c", 0), "code"), text(pid("c", 1), "xy")), { peer: "v", keys: [] });
  const before = materialize(handle.getDoc());
  const para = root.querySelector("p")!;
  putCaret(para.firstChild!, 2);
  para.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  para.firstChild!.textContent = "hiあ";
  putCaret(para.firstChild!, 3);
  const e = new InputEvent("beforeinput", { inputType: "insertLineBreak", cancelable: true, bubbles: true });
  para.dispatchEvent(e);
  expect([e.defaultPrevented, materialize(handle.getDoc()), probe(handle).compositionState.composing()]).toEqual([true, before, true]);
});

// A Shift+Enter the surface refuses (a paragraph holds no line break) commits nothing and leaves
// the composition open, even with a command bound to Shift-Enter; compositionend then commits.
test("Shift+Enter in a paragraph mid-composition neither commits nor ends the composition, nor asks Shift-Enter", () => {
  let calls = 0;
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hi")), { peer: "v", keys: [keymap({ "Shift-Enter": [() => { calls++; return {}; }] })] });
  const para = root.querySelector("p")!;
  putCaret(para.firstChild!, 1);
  para.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  para.firstChild!.textContent = "hあi";
  putCaret(para.firstChild!, 2);
  const e = new InputEvent("beforeinput", { inputType: "insertLineBreak", cancelable: true, bubbles: true });
  para.dispatchEvent(e);
  const during = [e.defaultPrevented, calls, materialize(handle.getDoc()), probe(handle).compositionState.composing()];
  para.dispatchEvent(new CompositionEvent("compositionend", { data: "あ", bubbles: true }));
  expect([during, materialize(handle.getDoc())]).toEqual([[true, 0, " hi", true], " hあi"]);
});

// A DUPLICATE compositionstart mid-composition must not wipe the cross-block accumulator. Some IMEs fire compositionstart TWICE inside one composition
// (composition.test.ts's own "nested start() is idempotent" gate already documents and
// tests this for the gate itself). `onCompositionStart` used to clear
// `dirtiedDuringComposition` unconditionally on EVERY compositionstart -- including a
// second one arriving mid-composition, after the first block's mutation had already been
// accumulated -- throwing away exactly the evidence the running accumulator exists to
// preserve, reached through a narrower door than the microtask-checkpoint bug.
test("a DUPLICATE compositionstart mid-composition does not wipe the cross-block accumulator", async () => {
  handle = mount(root, twoParas(), { peer: "v" });
  const p0 = root.querySelectorAll("p")[0]!;
  const p1 = root.querySelectorAll("p")[1]!;
  const before = materialize(handle.getDoc());

  p0.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  p1.firstChild!.textContent = "twoX"; // block2 mutated FIRST
  await Promise.resolve(); // microtask checkpoint -- block2's observer callback fires here
  // A SECOND compositionstart, mid-composition -- some IMEs do this. Must NOT wipe what
  // was already accumulated for block2.
  p0.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  p0.firstChild!.textContent = "onea"; // THEN the caret's own block (block1) is mutated
  putCaret(p0.firstChild!, 4);
  p0.dispatchEvent(new CompositionEvent("compositionend", { data: "a", bubbles: true }));

  // Declined: nothing committed at all -- not "block1's edit committed, block2 dropped",
  // the exact stomp signature the accumulator prevents, reproduced through the duplicate-start door.
  expect(materialize(handle.getDoc())).toBe(before);
  expect(probe(handle).crossBlockDeclines()).toBe(1);
});

// A stray compositionend must not read STALE leftover
// accumulator state from an EARLIER, already-finished session and declare a false
// cross-block decline "with nothing at stake" (no fresh mutation, nothing to lose).
//
// Constructed to isolate exactly that, not a genuine second cross-block event: the first
// composition dirties ONLY block2 while the caret sits in (untouched) block1 -- the
// "companion" shape, which correctly declines once. The DOM is then left with block1
// UNCHANGED (still matching its model text) and block2 uncommitted. A second,
// compositionstart-less "stray" compositionend fires afterward with NO new mutations and
// the caret still in block1: its own `observer.takeRecords()` drain is empty, so
// `dirtiedDuringComposition` gets nothing new from THIS call -- any decline it produces can
// only come from LEFTOVER state. Deliberately keeps the caret in block1 (never touched, so
// its DOM already matches its model either way) so that a real diff/commit is never the
// alternative outcome being tested against -- only "stale false decline" vs. "correct no-op"
// are in play.
test("a stray compositionend does not re-decline on an earlier session's stale leftover accumulator state", () => {
  handle = mount(root, twoParas(), { peer: "v" });
  const p0 = root.querySelectorAll("p")[0]!;
  const p1 = root.querySelectorAll("p")[1]!;
  const before = materialize(handle.getDoc());

  // First, genuine composition: the "companion" shape (block2 dirtied, caret stays in
  // untouched block1) -- correctly declines once.
  p0.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  p1.firstChild!.textContent = "twoX";
  putCaret(p0.firstChild!, 3);
  p0.dispatchEvent(new CompositionEvent("compositionend", { data: "", bubbles: true }));
  expect(probe(handle).crossBlockDeclines()).toBe(1);

  // A STRAY compositionend, no compositionstart, no new mutations, caret still in the
  // SAME untouched block1. Nothing new for this call's own drain to find.
  putCaret(p0.firstChild!, 3);
  p0.dispatchEvent(new CompositionEvent("compositionend", { data: "", bubbles: true }));

  expect(materialize(handle.getDoc())).toBe(before); // block1 was never touched either way
  expect(probe(handle).crossBlockDeclines()).toBe(1); // NOT 2 -- no false re-decline on stale state
});

// A gate for the ACCUMULATOR specifically. Both other
// cross-block gates ("...ACROSS a microtask checkpoint..." and the companion test) mutate
// the CARET's block LAST or ONLY the other block -- in both shapes, the FINAL
// `observer.takeRecords()` drain alone already contains enough evidence (either the >1
// case's own records, or the companion guard's `size===1 && !has(caret)` mismatch) for the
// COMPANION guard or the size>1 check built from the final drain to decline correctly, even
// with the accumulator deleted entirely. That means removing the accumulator and leaving
// ONLY the companion guard would leave those gates green
// -- a gate passing for a reason other than the one it names.
//
// This gate closes that: mutate the OTHER block FIRST, then the CARET's block LAST, across
// a microtask checkpoint. The observer callback drains-and-accumulates block2's mutation at
// the checkpoint (gone from the OBSERVER's own internal queue by the time compositionend's
// drain runs); the FINAL `takeRecords()` drain at compositionend therefore sees ONLY
// block1's (the caret's) mutation. Without the accumulator, `dirtiedBlocks` built from that
// final drain alone would be `{block1}`, size 1, MATCHING the caret's own block -- the
// companion guard's `!has(el)` is FALSE, so it stays inert too. Only a RUNNING accumulator
// that remembered block2 from the earlier microtask can supply the second block and trigger
// the decline; nothing else in this function can.
test("the RUNNING ACCUMULATOR specifically (not the companion guard, not the final drain alone) is what catches a composition that dirties the OTHER block first, then the caret's own block last, across a microtask checkpoint", async () => {
  handle = mount(root, twoParas(), { peer: "v" });
  const p0 = root.querySelectorAll("p")[0]!;
  const p1 = root.querySelectorAll("p")[1]!;
  const before = materialize(handle.getDoc());

  p0.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  p1.firstChild!.textContent = "twoX"; // the OTHER block, FIRST
  await Promise.resolve(); // microtask checkpoint -- block2's observer callback drains here
  p0.firstChild!.textContent = "onea"; // the CARET's own block, LAST -- the ONLY thing the
  // final takeRecords() drain at compositionend will still see.
  putCaret(p0.firstChild!, 4);
  p0.dispatchEvent(new CompositionEvent("compositionend", { data: "a", bubbles: true }));

  // Declined: nothing committed at all. If this reads " onea two" instead, the accumulator
  // is not supplying block2's evidence and only block1's own (committable) diff was seen.
  expect(materialize(handle.getDoc())).toBe(before);
  expect(probe(handle).crossBlockDeclines()).toBe(1);
});

// ============================================================================
// onCompositionEnd inverts the composition's NET effect instead of
// trusting e.data. Assuming a composition is a pure insertion at the caret
// (lo = caret - data.length) is correct for desktop IME, and corrupts on Gboard
// whenever the composition SPANS text the model already holds. That
// corruption class, reproduced here.
// ============================================================================

test("a composition that REPLACES existing text does not duplicate it", () => {
  // Model holds "helo"; Gboard recomposes the whole word and autocorrects to "hello",
  // so compositionend's data is the WHOLE word, not the delta. Inserting
  // it at caret-minus-data.length duplicates ("Say helohello").
  const { host, handle: h } = mountOneParaWith("Say helo");
  try {
    const p = host.querySelectorAll("p")[0]!;

    p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    p.firstChild!.textContent = "Say hello";
    putCaret(p.firstChild!, 9);
    p.dispatchEvent(new CompositionEvent("compositionend", { data: "hello", bubbles: true }));

    expect(materialize(h.getDoc())).toBe(" Say hello");
  } finally {
    h.destroy();
    host.remove();
  }
});

// DATA-LOSS REGRESSION: blockTextOf(entry) reads the
// node REFERENCES render.ts recorded at the LAST render/reconcile. Gboard routinely SPLITS a
// text node mid-composition -- the original recorded node shrinks in place ("Say helo" ->
// "Say ") and a NEW sibling text node ("hello") is inserted next to it, a mutation our
// MutationObserver sees (composedMutations) but that never goes through render.ts's
// reconcile, so entry.inlines still names only the ORIGINAL (now-shrunk) node.
// blockTextOf(entry) therefore reads back SHORT ("Say ", 4 chars) against a model that still
// holds "Say helo" (8 chars) -- the inverter reads the gap as a DELETION, and commits it.
// syncDom() then reconciles the DOM against the now-truncated model, which wipes the new
// "hello" node too: the composed word is destroyed, not merely mis-placed, and -- unlike
// every other case this file guards -- there is no counter, no throw, no trace of it having
// happened. Worse than trusting e.data: an e.data-trusting path BAILS harmlessly
// on this exact input (no resolvable single-node offset), so getting this wrong turns a silent
// DECLINE into a silent DELETION for node-splitting compositions specifically.
test("a composition that SPLITS the block's recorded text node does not destroy the composed text (data-loss regression, fix round 1)", () => {
  const { host, handle: h } = mountOneParaWith("Say helo");
  try {
    const p = host.querySelectorAll("p")[0]!;
    const recorded = p.firstChild as Text; // the node render.ts's OffsetMap actually recorded

    p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    // Simulate Gboard's node split: shrink the RECORDED node in place, then insert a NEW
    // sibling text node the map never saw -- not a textContent mutation of the recorded node,
    // which every earlier fixture in this file used and which cannot see this failure mode.
    recorded.textContent = "Say ";
    const newNode = document.createTextNode("hello");
    p.insertBefore(newNode, recorded.nextSibling);
    putCaret(newNode, 5);
    p.dispatchEvent(new CompositionEvent("compositionend", { data: "hello", bubbles: true }));

    // The composed text must SURVIVE -- either in the model (if some future slice teaches the
    // inverter to re-resolve a split) or, at minimum, left alone in the DOM by a decline. It
    // must NOT be destroyed from both places at once, which is what "diff a short domText
    // against the full modelText, then syncDom" produces with no guard.
    expect(materialize(h.getDoc())).toBe(" Say helo"); // model UNCHANGED -- declined, not corrupted
    expect(p.textContent).toContain("hello"); // DOM still shows the composed word
    expect(probe(h).staleMapDeclines()).toBe(1);
  } finally {
    h.destroy();
    host.remove();
  }
});

// The stale-map interaction. A stale OffsetMap
// makes `blockTextOf` read back the OLD (short) recorded node, not the block's true live
// text -- so diffing it straight against the model would report a SPURIOUS, WRONG "Say " vs.
// "Say helo" divergence for the exact scenario below, which is really a bookkeeping
// staleness, not (necessarily) a genuine model/DOM disagreement.
//
// Skipping such a block from the result would make `divergence() === []` ambiguous between
// "checked, agrees" and "never checked", and the stale-map window is NOT instantaneous (the
// composed text sits uncommitted in the DOM until the next reconcile -- see onCompositionEnd's
// STALE-MAP GUARD comment), so a reader taking `[]` at face value during that window would
// wrongly conclude nothing was wrong. So the block is reported as `{ kind: "unchecked", blockId, modelText }` -- present in the
// array, distinguishable from a `"diverged"` entry, carrying only the side (`modelText`)
// this function can honestly compute.
test("divergence() reports a stale-map block as UNCHECKED, not diverged and not silently dropped (fix round 1)", () => {
  const { host, handle: h } = mountOneParaWith("Say helo");
  try {
    const p = host.querySelectorAll("p")[0]!;
    const recorded = p.firstChild as Text;

    p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    recorded.textContent = "Say ";
    const newNode = document.createTextNode("hello");
    p.insertBefore(newNode, recorded.nextSibling);
    putCaret(newNode, 5);
    p.dispatchEvent(new CompositionEvent("compositionend", { data: "hello", bubbles: true }));

    expect(probe(h).staleMapDeclines()).toBe(1); // sanity: this IS the stale-map path.

    const d = h.divergence();
    expect(d.length).toBe(1);
    expect(d[0]).toEqual({ kind: "unchecked", blockId: expect.any(String), modelText: "Say helo" });
    expect("domText" in d[0]!).toBe(false); // no fabricated DOM string for a block we couldn't honestly read.
  } finally {
    h.destroy();
    host.remove();
  }
});

// Prove this WITHOUT also polling staleMapDeclines(), which is cumulative history ("has this
// happened N times since mount"), not a live gauge of "is this block stale right now" --
// polling it alongside divergence() cannot rescue an ambiguous [], and a test that checks both
// together doesn't actually prove the array itself is self-explanatory. A device test reads
// divergence() alone, off a phone, with no debugger -- so this test does too.
test("divergence() ALONE, with no staleMapDeclines() poll, still reports the unchecked entry -- [] never stands in for 'not checked' (fix round 1)", () => {
  const { host, handle: h } = mountOneParaWith("Say helo");
  try {
    const p = host.querySelectorAll("p")[0]!;
    const recorded = p.firstChild as Text;

    p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    recorded.textContent = "Say ";
    const newNode = document.createTextNode("hello");
    p.insertBefore(newNode, recorded.nextSibling);
    putCaret(newNode, 5);
    p.dispatchEvent(new CompositionEvent("compositionend", { data: "hello", bubbles: true }));

    // Deliberately NOT calling probe(h).staleMapDeclines() anywhere in this test.
    const d = h.divergence();
    expect(d).not.toEqual([]);
    expect(d).toEqual([{ kind: "unchecked", blockId: expect.any(String), modelText: "Say helo" }]);
  } finally {
    h.destroy();
    host.remove();
  }
});

// selBefore must be DERIVED (caretAfter walked back by the commit's
// own net position delta), not merely CLAMPED into range -- a mid-block composition is where
// the two diverge. Every other undo fixture in this file composes at the END of a block, where
// the delta happens to vanish (there is no text after the edit for the caret to be "off" past),
// so none of them could have caught this: this one composes in the MIDDLE of a longer block.
test("undo after a MID-BLOCK composition restores the caret to where the user actually was, not off by the composition's net length delta", () => {
  const { host, handle: h } = mountOneParaWith("Say helo world");
  try {
    const p = host.querySelectorAll("p")[0]!;
    p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    p.firstChild!.textContent = "Say hello world";
    putCaret(p.firstChild!, 9); // caret right after the composed "hello"
    p.dispatchEvent(new CompositionEvent("compositionend", { data: "hello", bubbles: true }));
    expect(materialize(h.getDoc())).toBe(" Say hello world");

    h.undo();
    expect(materialize(h.getDoc())).toBe(" Say helo world");
    // Before autocorrect inserted the extra "l", the user's caret sat right after "helo" --
    // in-block offset 8, absolute offset 9 (block content starts at 1, right after the
    // marker). NOT 10: a clamp-only selBefore leaves the caret at the POST-composition
    // in-block offset 9 / absolute 10, off by exactly the composition's +1 net length delta.
    expect(h.selectionOffsets()).toEqual({ from: 9, to: 9 });
  } finally {
    h.destroy();
    host.remove();
  }
});

test("the composed edit is ONE transaction, ONE undo unit, authored by this mount", () => {
  const { host, handle: h } = mountOneParaWith("Say helo");
  try {
    const p = host.querySelectorAll("p")[0]!;
    p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    p.firstChild!.textContent = "Say hello";
    putCaret(p.firstChild!, 9);
    p.dispatchEvent(new CompositionEvent("compositionend", { data: "hello", bubbles: true }));

    // ONE undo returns to the pre-composition text -- not one undo per hunk.
    h.undo();
    expect(materialize(h.getDoc())).toBe(" Say helo");
  } finally {
    h.destroy();
    host.remove();
  }
});

// All THREE properties are asserted, not just undo depth.
// Authorship is the one that silently rots: a composed edit stamped with the wrong
// peer still reads correctly and still undoes in one step.
//
// `MountHandle.onCommit` (mount.oncommit.test.ts) is the route into committed-transaction
// history -- reused here rather than adding a second one.
test("the composed edit is stamped with this mount's peer, not a composition-specific one", () => {
  const { host, handle: h } = mountOneParaWith("Say helo"); // fixture mounts with peer "a"
  try {
    const p = host.querySelectorAll("p")[0]!;
    const committed: Transaction[] = [];
    h.onCommit((txn) => { committed.push(txn); });

    p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    p.firstChild!.textContent = "Say hello";
    putCaret(p.firstChild!, 9);
    p.dispatchEvent(new CompositionEvent("compositionend", { data: "hello", bubbles: true }));

    // ONE transaction for the whole net effect, however many hunks it took.
    expect(committed).toHaveLength(1);
    const last = committed[0]!;
    expect(last.meta.peer).toBe("a");
    expect(last.meta.origin).toBe("user");
  } finally {
    h.destroy();
    host.remove();
  }
});

// The crossed gate: islands and composition are two features flowing through
// one data shape (blockModelTextOf/blockTextOf's shared per-position spelling), and no
// isolated fixture covers the cross-product. `island(...)` here uses an UNREGISTERED type
// (no view). "unregistered-widget"
// stays outside every name `builtinIslandsForTest` knows, and this mount lists no view for it, so render.ts's generic
// placeholder path renders it as a single "￼" text node inline within the SAME paragraph
// as the surrounding text runs -- exactly the shape block-text.ts's own agedDoc fixture
// (block-text.test.ts) models at the Doc level. See islands-integration.test.ts for how a
// island-with-a-view (table/figure) mount is set up; this gate deliberately does not need one.
// Deliberately a REPLACING composition, not a trailing append: appending after the
// island is a pure insertion at the caret, which a naive caret-minus-
// length reading gets right by accident -- exactly like G-A1/G-A2/G-A3 above, which
// pass against that reading too. A test built that
// way would not discriminate the naive reading from the real one (verified: it stayed green against the
// unmodified onCompositionEnd). Composing "c" -> "sea" in place is the same corruption
// class the primary REPLACE test above pins, now crossed with an island earlier in the
// block: the old path computes caret-minus-length, lands mid-block past the island
// without deleting the old "c", and duplicates ("ab￼seac" instead of "ab￼sea").
test("composition after an inline island in the same block: a REPLACING composition lands at the right model positions, island untouched", () => {
  const markerId = pid("isl", 0);
  const islandId = pid("isl", 20);
  const d: Doc = doc(
    marker(markerId, "paragraph"),
    text(pid("isl", 10), "ab"),
    island(islandId, "unregistered-widget"),
    text(pid("isl", 30), "c"),
  );
  const host = document.createElement("div");
  document.body.appendChild(host);
  const h = mount(host, d, { peer: "a" });
  try {
    const p0 = host.querySelector("p")!;
    // DOM: text "ab", island placeholder "￼", text "c" -- three sibling inline nodes.
    expect(p0.childNodes).toHaveLength(3);
    const cNode = p0.childNodes[2]!;
    expect(cNode.textContent).toBe("c");

    putCaret(cNode, 1); // caret at the end of "c", before composing
    p0.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    cNode.textContent = "sea"; // Gboard recomposes "c" -> "sea" IN PLACE, not appended
    putCaret(cNode, 3);
    p0.dispatchEvent(new CompositionEvent("compositionend", { data: "sea", bubbles: true }));

    // (a) the splice lands at the right model positions: "c" is REPLACED by "sea",
    // not duplicated alongside it, and the island sitting earlier in the block does
    // not shift the hunk's offset.
    expect(materialize(h.getDoc())).toBe(" ab￼sea");

    // (b) the island is untouched: still present, same id, still live, same offset --
    // not re-inked (deleted + re-created under a different id at a nearby offset).
    const afterDoc = h.getDoc();
    expect(afterDoc.store.offsetOf(islandId)).toBe(3); // marker@0, 'a'@1, 'b'@2, island@3
    expect(afterDoc.store.isDeleted(islandId)).toBe(false);
  } finally {
    h.destroy();
    host.remove();
  }
});

// The crossed gate above uses an UNREGISTERED island (no listed
// view), which render.ts renders as a plain single-char "￼" Text node -- so the
// island-opacity branch inside `liveInlineLeaves` (mount.ts: the `data-z-island` early
// return that stops the walk from descending into an island's rendered interior) is never
// actually exercised by that gate: a bare Text node was never going to be descended into
// either way. A REGISTERED island's shell (here, a real 1x1 `tableIsland`) has a genuine
// rendered INTERIOR -- its own nested `<p>` host, itself containing real DOM nodes -- so
// this is the gate that proves the opacity branch is load-bearing, not just written.
test("composition after a REGISTERED island in the same block does not misfire the stale-map guard: model correct, island untouched, staleMapDeclines() stays 0 (fix round 2)", () => {
  const markerId = pid("gp", 0);
  const tableId = pid("gtbl", 0);
  const rowId = pid("grow", 0);
  const colId = pid("gcol", 0);
  const cellSlot = cellKey(rowId, colId);
  const cellDoc = doc(marker(pid("gcm", 0), "paragraph"), text(pid("gcx", 0), "X"));
  const t = tableIsland(tableId, [rowId], [colId], { [cellSlot]: cellDoc });
  const d: Doc = doc(
    marker(markerId, "paragraph"),
    text(pid("gp", 10), "ab"),
    t,
    text(pid("gp", 30), "c"),
  );
  const host = document.createElement("div");
  document.body.appendChild(host);
  const h = mount(host, d, { peer: "a", views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  try {
    // The OUTER paragraph is the first <p> in document order (the table's own cell <p> is
    // nested inside it, encountered later in a pre-order query) -- confirmed by structure,
    // not assumed: three own-inline children (text "ab", the <table> island shell, text "c").
    const p0 = host.querySelector("p")!;
    expect(p0.childNodes).toHaveLength(3);
    const islandShell = p0.childNodes[1] as HTMLElement;
    expect(islandShell.tagName).toBe("TABLE");
    expect(islandShell.hasAttribute("data-z-island")).toBe(true);
    const cNode = p0.childNodes[2]!;
    expect(cNode.textContent).toBe("c");

    putCaret(cNode, 1); // caret at the end of "c", before composing
    p0.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    cNode.textContent = "sea"; // Gboard recomposes "c" -> "sea" IN PLACE, not appended
    putCaret(cNode, 3);
    p0.dispatchEvent(new CompositionEvent("compositionend", { data: "sea", bubbles: true }));

    // (a) the composed text lands correctly, past a REGISTERED island's opaque interior.
    expect(materialize(h.getDoc())).toBe(" ab￼sea");
    // (b) the island survives untouched: same id, still live, same offset.
    const afterDoc = h.getDoc();
    expect(afterDoc.store.offsetOf(tableId)).toBe(3); // marker@0, 'a'@1, 'b'@2, island@3
    expect(afterDoc.store.isDeleted(tableId)).toBe(false);
    // (c) the guard did NOT misfire. This is an ordinary in-place composition (no node
    // added or removed anywhere in the block), so the map is not stale -- if the
    // island-opacity branch were missing, liveInlineLeaves would descend into the table's
    // rendered interior and find far more leaves than entry.inlines recorded, which would
    // flip this to a (wrong) decline instead.
    expect(probe(h).staleMapDeclines()).toBe(0);
  } finally {
    h.destroy();
    host.remove();
  }
});

// The divergence oracle. The four counters answer "did something happen"; this
// answers "did we end up right" -- a direct correctness check, per block, rather than a
// proxy inferred from counter values.
test("after a composition commit the model and DOM agree -- divergence is empty", () => {
  const { host, handle: h } = mountOneParaWith("Say helo");
  try {
    const p = host.querySelectorAll("p")[0]!;
    p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    p.firstChild!.textContent = "Say hello";
    putCaret(p.firstChild!, 9);
    p.dispatchEvent(new CompositionEvent("compositionend", { data: "hello", bubbles: true }));

    expect(h.divergence()).toEqual([]);
  } finally {
    h.destroy();
    host.remove();
  }
});

test("divergence NAMES the block and both strings when they disagree", () => {
  const { host, handle: h } = mountOneParaWith("Say helo");
  try {
    const p = host.querySelectorAll("p")[0]!;
    // A mutation with no composition and no commit: the DOM now disagrees with the model.
    p.firstChild!.textContent = "Say hello";

    const d = h.divergence();
    expect(d.length).toBe(1);
    // toEqual on the whole entry (rather than property access before narrowing on `kind`) --
    // this is a "diverged" entry, not "unchecked": the map here is NOT stale (a plain
    // textContent mutation of the recorded node, no node added/removed), so this is a genuine
    // DOM/model disagreement, checked and reported with both strings.
    expect(d[0]).toEqual({ kind: "diverged", blockId: expect.any(String), domText: "Say hello", modelText: "Say helo" });
  } finally {
    h.destroy();
    host.remove();
  }
});

// G-A4 is the "delete the guarded line, prove the pin fails" discipline.
// It runs by hand during a mutation pass; this file exists to make that
// hand-mutation reproducible. The checklist:
//
//   1. In mount.ts, delete the `if (composed.length > 0) { … commitIntent }`
//      block inside the compositionend listener. G-A1 must fail: doc still
//      reads " hi", not " hあi".
//
//   2. In mount.ts, delete the applyExternal wrapper's `gate.enqueue(t)`
//      call and revert to calling applyExternalNow directly. G-A3 must
//      fail: the remote txn lands mid-composition, corrupting or
//      re-rendering during the composed run.
//
//   3. In mount.ts, delete the `hostEl.addEventListener("compositionend", …)`
//      line entirely. G-A1 AND G-A3 must fail (composition never ends;
//      queue never drains; doc stays pre-composition).
//
// Automate none of the above -- a spec that pins its own guard via
// grep-for-source is brittle; a manual pass at review time is cheap and
// leaves the wiring alone.
test("G-A4 (docstring only): see mount.composition.test.ts comments above", () => {
  // The three real gates are G-A1/G-A2/G-A3; this pin exists so the section
  // is discoverable in test output.
  expect(true).toBe(true);
});
