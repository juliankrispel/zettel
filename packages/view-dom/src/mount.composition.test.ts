// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize, spliceAt, tx } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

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

// Sanity: composing() is false by default.
test("mount exposes composition state, initially not composing", () => {
  handle = mount(root, twoParas(), { agent: "v" });
  // MountHandle.compositionState is test-only surface added in Task 2.
  expect(handle.compositionState?.composing()).toBe(false);
});

// G-A3 wiring half: an applyExternal fired between compositionstart and
// compositionend is BUFFERED (does not immediately mutate the doc), then
// applied on compositionend.
test("applyExternal mid-composition buffers, then applies at compositionend", () => {
  handle = mount(root, twoParas(), { agent: "v" });
  const before = materialize(handle.getDoc());
  root.dispatchEvent(new Event("compositionstart"));
  // Build a remote insert at the end of block-2 ("two" -> "twoX"), agent "r".
  const remote = tx(
    { origin: "remote", agent: "r" },
    spliceAt(handle.getDoc(), 8, 0, [text(pid("r", 0), "X")]),
  );
  handle.applyExternal(remote);
  expect(materialize(handle.getDoc())).toBe(before);         // buffered, not applied
  expect(handle.compositionState?.composing()).toBe(true);
  expect(handle.compositionState?.drained()).toBe(0);

  root.dispatchEvent(new Event("compositionend"));
  expect(materialize(handle.getDoc())).not.toBe(before);     // drained
  expect(handle.compositionState?.drained()).toBe(1);
  expect(handle.compositionState?.composing()).toBe(false);
  // block-2 now reads "twoX"
  const paras = Array.from(root.querySelectorAll("p")).map((p) => p.textContent);
  expect(paras).toEqual(["one", "twoX"]);
});

// A applyExternal call OUTSIDE any composition window applies immediately
// (regression: the gate must not swallow non-composed remote txns).
test("applyExternal outside composition applies immediately", () => {
  handle = mount(root, twoParas(), { agent: "v" });
  const remote = tx(
    { origin: "remote", agent: "r" },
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
  const h = mount(root2, d, { agent: "v" });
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
  const h = mount(root2, d, { agent: "v" });
  try {
    // Compose in block-1 ("one"), then type in block-1 again, then verify
    // the "!" landed in block-1, not block-2 -- the exact drift the pre-fix
    // probe surfaced.
    const p0 = root2.querySelectorAll("p")[0]!;
    const putCaret = (node: Node, at: number) => {
      const r = document.createRange();
      r.setStart(node, at);
      r.collapse(true);
      const s = window.getSelection()!;
      s.removeAllRanges();
      s.addRange(r);
    };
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
  const h = mount(root2, d, { agent: "v" });
  try {
    // Compose in block-1
    const p0 = root2.querySelectorAll("p")[0]!;
    const putCaret = (node: Node, at: number) => {
      const r = document.createRange();
      r.setStart(node, at);
      r.collapse(true);
      const s = window.getSelection()!;
      s.removeAllRanges();
      s.addRange(r);
    };
    putCaret(p0.firstChild!, 3);
    root2.dispatchEvent(new Event("compositionstart"));
    p0.firstChild!.textContent = "oneあ";
    putCaret(p0.firstChild!, 4);

    // Remote arrives mid-composition: append "X" to block-2 ("two" -> "twoX")
    const remote = tx(
      { origin: "remote", agent: "r" },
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
    expect(h.compositionState?.drained()).toBe(1);
    // One undo restores the composition; another undo does NOT retract the remote
    // (external txns don't enter local History).
    h.undo();
    expect(mat(h.getDoc())).toBe(" one twoX");
  } finally {
    h.destroy();
    root2.remove();
  }
});

// Task 4: composedMutations counts the composing window's own DOM traffic
// separately from escapes -- the window is deliberately un-intercepted, so a
// mutation inside it is expected, not an anomaly. If composedMutations were
// never incremented, or if escapes were still incremented for a mutation made
// while gate.composing() is true, this test fails.
test("composition-window mutations are counted separately from escapes", () => {
  handle = mount(root, twoParas(), { agent: "v" });
  const p0 = root.querySelectorAll("p")[0]!;

  p0.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  p0.firstChild!.textContent = "oneあ";
  p0.dispatchEvent(new CompositionEvent("compositionend", { data: "あ", bubbles: true }));

  // The window's mutation is counted, and NOT as an escape: the composing window is
  // deliberately un-intercepted, so a mutation there is expected, not an anomaly.
  expect(handle.composedMutations()).toBeGreaterThan(0);
  expect(handle.escapes()).toBe(0);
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
