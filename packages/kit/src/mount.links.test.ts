// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize, attributesAt } from "@zettel/model";
import type { MountHandle } from "@zettel/view-dom";
import { probe } from "@zettel/view-dom/testing";
import { mount } from "@zettel/test-islands/bound";
import { keymap } from "@zettel/editor";
import { bindings, promptLink } from "./index.js";

// Task 2: Ctrl/Cmd+K prompt to add/edit/remove a link over a selected range,
// with value-exact undo. Mirrors mount.marks.test.ts's mount + real-event
// harness, injecting the prompt through a keymap with `promptLink` instead of stubbing
// window.prompt.
const asking = (ask: (current: string | undefined) => string | null): Parameters<typeof mount>[2] => ({ keys: [keymap({ "Mod-k": [promptLink(ask)] }), keymap(bindings)] });
const oneBlockDoc = (str: string) => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), str));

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

// Selects the text node inside the mounted <p> from charOffset `from` to
// `to` (a real, non-collapsed DOM Selection when from !== to).
const selectRange = (from: number, to: number): void => {
  const p = root.querySelector("p");
  if (!p) throw new Error("expected a rendered <p>");
  const textNode = p.firstChild;
  if (!textNode) throw new Error("expected the <p> to have a text child");
  const range = document.createRange();
  range.setStart(textNode, from);
  range.setEnd(textNode, to);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

const fireLinkKeydown = (opts?: { metaKey?: boolean; ctrlKey?: boolean }): void => {
  const event = new KeyboardEvent("keydown", {
    key: "k",
    metaKey: opts?.metaKey ?? true,
    ctrlKey: opts?.ctrlKey ?? false,
    cancelable: true,
    bubbles: true,
  });
  root.dispatchEvent(event);
};

test("Ctrl+K over a range adds a link: attributesAt value + <a href> + selection stays a range", () => {
  handle = mount(root, oneBlockDoc("hello"), asking(() => "https://x"));
  // " hello" (leading marker char at model offset 0) -- select "hello" -> model [1,6)
  selectRange(0, 5);
  fireLinkKeydown();

  const d = handle.getDoc();
  expect(attributesAt(d, 1)["link"]).toBe("https://x");
  expect(attributesAt(d, 5)["link"]).toBe("https://x");

  const a = root.querySelector("a");
  expect(a).not.toBeNull();
  expect(a?.getAttribute("href")).toBe("https://x");
  expect(a?.textContent).toBe("hello");

  const sel = window.getSelection()!;
  expect(sel.rangeCount).toBe(1);
  const r = sel.getRangeAt(0);
  expect(r.collapsed).toBe(false); // must stay a RANGE, not collapse to a caret
});

test("Ctrl+K over an already-linked range prefills current URL and edits it", async () => {
  let seen: (string | undefined)[] = [];
  const promptFor = (current: string | undefined): string | null => {
    seen.push(current);
    return current === "https://x" ? "https://y" : "https://x";
  };
  handle = mount(root, oneBlockDoc("hello"), asking(promptFor));
  selectRange(0, 5);
  fireLinkKeydown();
  expect(attributesAt(handle.getDoc(), 1)["link"]).toBe("https://x");

  await Promise.resolve(); // separate gesture -- let the exactly-once guard clear

  // Re-select the (now linked) text.
  const a = root.querySelector("a")!;
  const textNode = a.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, 0);
  range.setEnd(textNode, 5);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);

  fireLinkKeydown();

  expect(seen).toEqual([undefined, "https://x"]);
  expect(attributesAt(handle.getDoc(), 1)["link"]).toBe("https://y");
  expect(root.querySelector("a")?.getAttribute("href")).toBe("https://y");
});

test("Ctrl+K with promptFor returning empty string removes the link", async () => {
  const promptFor = (current: string | undefined): string | null => (current === undefined ? "https://x" : "");
  handle = mount(root, oneBlockDoc("hello"), asking(promptFor));
  selectRange(0, 5);
  fireLinkKeydown();
  expect(root.querySelector("a")).not.toBeNull();

  await Promise.resolve();

  const a = root.querySelector("a")!;
  const textNode = a.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, 0);
  range.setEnd(textNode, 5);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);

  fireLinkKeydown();

  const d = handle.getDoc();
  expect(attributesAt(d, 1)["link"]).toBeUndefined();
  expect(root.querySelector("a")).toBeNull();
});

test("Ctrl+K with promptFor returning null (cancel) is a no-op", () => {
  handle = mount(root, oneBlockDoc("hello"), asking(() => null));
  selectRange(0, 5);
  const before = materialize(handle.getDoc());
  fireLinkKeydown();

  expect(materialize(handle.getDoc())).toBe(before);
  expect(root.querySelector("a")).toBeNull();
});

test("collapsed selection + Ctrl+K is a no-op and bailed() increments", () => {
  let called = false;
  handle = mount(root, oneBlockDoc("hello"), asking(() => {
      called = true;
      return "https://x";
    }));
  selectRange(2, 2); // collapsed
  const before = materialize(handle.getDoc());
  fireLinkKeydown();

  expect(probe(handle).bailed()).toBe(1);
  expect(materialize(handle.getDoc())).toBe(before);
  expect(called).toBe(false);
});

test("Ctrl+K followed synchronously by a residual native deleteHardLineForward beforeinput (macOS kill-line) links without deleting", () => {
  // On macOS, Ctrl+K is ALSO the native Emacs "kill to end of line" binding.
  // The browser can deliver a `deleteHardLineForward` beforeinput for the
  // very same physical keypress that our onKeyDown already routed to the
  // link gesture. That beforeinput must be suppressed, not replayed as a
  // model edit -- otherwise the link gesture silently deletes text instead
  // of (or in addition to) linking it.
  handle = mount(root, oneBlockDoc("hello world"), asking(() => "https://x"));
  // " hello world" (leading marker char at model offset 0) -- select "hello" -> model [1,6)
  selectRange(0, 5);
  fireLinkKeydown();

  // Synchronously (same tick, before any await) simulate the residual native
  // beforeinput the OS/browser fires for the Ctrl+K kill-line binding.
  const p = root.querySelector("p")!;
  const deleteEvent = new InputEvent("beforeinput", {
    inputType: "deleteHardLineForward",
    cancelable: true,
    bubbles: true,
  });
  p.dispatchEvent(deleteEvent);

  const d = handle.getDoc();
  expect(materialize(d)).toBe(" hello world"); // nothing deleted (leading char is the block marker)
  expect(attributesAt(d, 1)["link"]).toBe("https://x"); // link WAS applied
  expect(probe(handle).escapes()).toBe(0);
});

test("COLLAPSED Ctrl+K + residual native deleteHardLineForward (macOS kill-line) does NOT delete a char", () => {
  // A collapsed Ctrl+K bails the link (a link needs a range), but must STILL suppress the
  // residual native kill-line beforeinput -- otherwise a Ctrl+K with the caret in text would
  // silently delete a character forward on macOS. onKeyDown markHandled()s even on the bail so
  // onInput's guard catches the residual.
  handle = mount(root, oneBlockDoc("hello world"), asking(() => "https://x"));
  selectRange(2, 2); // collapsed caret (model offset ~3, inside "hello")
  fireLinkKeydown();

  const p = root.querySelector("p")!;
  p.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteHardLineForward", cancelable: true, bubbles: true }));

  const d = handle.getDoc();
  expect(materialize(d)).toBe(" hello world"); // nothing deleted
  expect(attributesAt(d, 1)["link"]).toBeUndefined(); // no link (collapsed bailed)
  expect(probe(handle).bailed()).toBe(1); // the collapsed Ctrl+K counted as a bail
  expect(probe(handle).escapes()).toBe(0);
});

test("add link then undo -- link gone (value-exact)", () => {
  handle = mount(root, oneBlockDoc("hello"), asking(() => "https://x"));
  selectRange(0, 5);
  fireLinkKeydown();
  expect(attributesAt(handle.getDoc(), 1)["link"]).toBe("https://x");

  handle.undo();

  expect(attributesAt(handle.getDoc(), 1)["link"]).toBeUndefined();
  expect(root.querySelector("a")).toBeNull();
});

test("edit link x -> y then undo -- back to x, not gone (value-exact)", async () => {
  const promptFor = (current: string | undefined): string | null =>
    current === "https://x" ? "https://y" : "https://x";
  handle = mount(root, oneBlockDoc("hello"), asking(promptFor));
  selectRange(0, 5);
  fireLinkKeydown();
  expect(attributesAt(handle.getDoc(), 1)["link"]).toBe("https://x");

  await Promise.resolve();

  const a = root.querySelector("a")!;
  const textNode = a.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, 0);
  range.setEnd(textNode, 5);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  fireLinkKeydown();
  expect(attributesAt(handle.getDoc(), 1)["link"]).toBe("https://y");

  handle.undo();

  expect(attributesAt(handle.getDoc(), 1)["link"]).toBe("https://x");
  expect(root.querySelector("a")?.getAttribute("href")).toBe("https://x");
});
