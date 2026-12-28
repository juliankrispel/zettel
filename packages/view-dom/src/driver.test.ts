// @vitest-environment jsdom
// Contract tests for the swappable InputDriver seam (ADR-0003): proves mount() works with a
// second, non-contenteditable adapter (syntheticDriver) without leaking contenteditable assumptions.
import { afterEach, beforeEach, expect, test } from "vitest";
import { attributesAt, doc, marker, materialize, pid, spliceAt, text, tx } from "@zettel/model";
import { kit, marks as defaultMarks } from "@zettel/kit";
import { mount } from "@zettel/test-islands/bound";
import { createSyntheticDriver } from "./driver.js";
import { keymap, toggleMark } from "./commands.js";
import type { MountHandle } from "./mount.js";

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.body.appendChild(document.createElement("div"));
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
  window.getSelection()?.removeAllRanges();
});

test("syntheticDriver drives typing, keymaps, paste, and undo/redo without contenteditable listeners", () => {
  const syn = createSyntheticDriver();
  const boldMap = keymap({ "Mod-b": [toggleMark(defaultMarks.bold)] });
  handle = mount(root, doc(marker(pid("a", 0), "paragraph")), {
    driver: syn.driver,
    keys: [boldMap],
  });

  expect(syn.attachedCount()).toBe(1);

  // Browser beforeinput is NOT attached by syntheticDriver — dispatching one does not mutate doc.
  const ignored = new InputEvent("beforeinput", { inputType: "insertText", data: "nope", cancelable: true, bubbles: true });
  root.dispatchEvent(ignored);
  expect(ignored.defaultPrevented).toBe(false);
  expect(materialize(handle.getDoc())).toBe(" ");

  // Programmatic intent through the DriverHost seam updates model and DOM.
  expect(syn.dispatchIntent({ kind: "replace", lo: 1, hi: 1, text: "hello" })).toBe(true);
  expect(root.querySelector("p")!.textContent).toBe("hello");

  // Keymap invocation through the DriverHost seam.
  expect(syn.pressKey("Mod-b", { lo: 1, hi: 6 })).toBe(true);
  expect(root.querySelector("strong")!.textContent).toBe("hello");
  expect(attributesAt(handle.getDoc(), 2)["bold"]).toBe(true);

  // Undo & redo through the DriverHost seam.
  syn.undo();
  expect(root.querySelector("strong")).toBeNull();
  expect(handle.selectionOffsets()).toEqual({ from: 1, to: 6 });

  syn.redo();
  expect(root.querySelector("strong")!.textContent).toBe("hello");
  expect(handle.selectionOffsets()).toEqual({ from: 1, to: 6 });

  // Rich HTML paste through the DriverHost seam.
  expect(syn.paste({ text: " world", html: " <em>world</em>" }, { lo: 6, hi: 6 })).toBe(true);
  expect(root.querySelector("em")!.textContent).toBe("world");
  expect(root.querySelector("p")!.textContent).toBe("hello world");

  handle.destroy();
  handle = undefined;
  expect(syn.attachedCount()).toBe(0);
});

test("mounted anchor-backed undo restores selection cleanly after concurrent remote insert", () => {
  const syn = createSyntheticDriver();
  const base = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "ab world"));
  handle = mount(root, base, { driver: syn.driver });

  // Replace "wor" [4, 7) with "X"
  expect(syn.dispatchIntent({ kind: "replace", lo: 4, hi: 7, text: "X" }, { selBefore: { lo: 4, hi: 7, backward: true } })).toBe(true);
  expect(materialize(handle.getDoc())).toBe(" ab Xld");

  // Remote peer inserts "PRE " (+4) at offset 1 before local edit
  const remote = tx({ origin: "user", peer: "b", clock: 1 }, spliceAt(base, 1, 0, [text(pid("b", 10), "PRE ")]));
  handle.applyExternal(remote);
  expect(materialize(handle.getDoc())).toBe(" PRE ab Xld");

  // Undo restores the exact backward selection around "wor" shifted by +4 to [8, 11)!
  syn.undo();
  expect(materialize(handle.getDoc())).toBe(" PRE ab world");
  expect(handle.selectionOffsets()).toEqual({ from: 8, to: 11, backward: true });

  // Redo restores caret after "X" at offset 9 (shifted +4 from 5)
  syn.redo();
  expect(materialize(handle.getDoc())).toBe(" PRE ab Xld");
  expect(handle.selectionOffsets()).toEqual({ from: 9, to: 9 });
});
