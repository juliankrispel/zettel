// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize, attributesAt } from "@zettel/model";
import { marks as defaultMarks } from "@zettel/kit";
import type { MountHandle } from "./mount.js";
import { carriedMarks, mount } from "@zettel/test-islands/bound";
import { setMark, toggleMark } from "./commands.js";

// Task 1: the programmatic mark API (toggleMark/link/markAt/subscribe)
// -- the headless command/query/subscribe surface a toolbar needs. Mirrors
// mount.marks.test.ts's mount + real-Selection harness throughout; these
// tests drive the SAME selection-resolution path the keyboard gestures use,
// just via the new methods instead of dispatched events.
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

// Links the selection to `url`; an empty or null one removes the link.
const link = (url: string | null): boolean => handle!.run(setMark(defaultMarks.link, url || null));

// Resolves a character offset (within the <p>'s full text content, counting
// across whatever mark-wrapper elements -- <strong>/<em>/<a> -- currently
// split it up) to a {node, offset} DOM point.
const domPointAt = (p: Element, charOffset: number): { node: Node; offset: number } => {
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  let remaining = charOffset;
  let node = walker.nextNode();
  let last: Text | null = null;
  while (node) {
    const text = node as unknown as Text;
    const len = text.data.length;
    if (remaining <= len) return { node: text, offset: remaining };
    remaining -= len;
    last = text;
    node = walker.nextNode();
  }
  if (last) return { node: last, offset: last.data.length };
  throw new Error("expected the <p> to have a text child");
};

// Selects the range spanning charOffset `from` to `to` inside the mounted
// <p> (a real, non-collapsed DOM Selection when from !== to) -- walks text
// nodes so it works whether or not the span is currently wrapped in a mark
// element (<strong>/<em>/<a>).
const selectRange = (from: number, to: number): void => {
  const p = root.querySelector("p");
  if (!p) throw new Error("expected a rendered <p>");
  const start = domPointAt(p, from);
  const end = domPointAt(p, to);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

const clearSelection = (): void => {
  const sel = window.getSelection();
  sel?.removeAllRanges();
};

const fireFormatKeydown = (key: "b" | "i", opts?: { metaKey?: boolean; ctrlKey?: boolean }): void => {
  const event = new KeyboardEvent("keydown", {
    key,
    metaKey: opts?.metaKey ?? true,
    ctrlKey: opts?.ctrlKey ?? false,
    cancelable: true,
    bubbles: true,
  });
  root.dispatchEvent(event);
};

// --- toggleMark ---

test("toggleMark(bold) over a selection adds bold: attributesAt + <strong>", () => {
  handle = mount(root, oneBlockDoc("hello"));
  // " hello" (leading marker char at model offset 0) -- select "hello" -> model [1,6)
  selectRange(0, 5);
  handle.run(toggleMark(defaultMarks.bold));

  const d = handle.getDoc();
  expect(attributesAt(d, 1)["bold"]).toBe(true);
  expect(attributesAt(d, 5)["bold"]).toBe(true);
  expect(root.querySelector("strong")).not.toBeNull();
});

test("toggleMark(bold) again over the now-fully-bold range removes bold", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);
  handle.run(toggleMark(defaultMarks.bold));
  expect(root.querySelector("strong")).not.toBeNull();

  // Re-select the (now bold-wrapped) text -- entire range is bold, so this
  // second toggle must REMOVE the mark.
  selectRange(0, 5);

  handle.run(toggleMark(defaultMarks.bold));

  const d = handle.getDoc();
  expect(attributesAt(d, 1)["bold"]).toBeUndefined();
  expect(root.querySelector("strong")).toBeNull();
});

test("toggleMark(bold) with a collapsed selection is a no-op", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(2, 2); // collapsed
  const before = materialize(handle.getDoc());
  handle.run(toggleMark(defaultMarks.bold));

  expect(materialize(handle.getDoc())).toBe(before);
});

test("equivalence: toggleMark(bold) produces the same doc as a Ctrl+B keydown gesture", async () => {
  const viaApi = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);
  viaApi.run(toggleMark(defaultMarks.bold));
  const apiDoc = materialize(viaApi.getDoc());
  const apiAttrs = [1, 2, 3, 4, 5].map((o) => attributesAt(viaApi.getDoc(), o)["bold"]);
  viaApi.destroy();
  root.remove();

  // Fresh root + mount for the keyboard gesture, same starting doc.
  root = document.createElement("div");
  document.body.appendChild(root);
  await Promise.resolve(); // separate gesture from any prior -- let the exactly-once guard clear
  const viaKeyboard = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);
  fireFormatKeydown("b", { ctrlKey: true, metaKey: false });
  const kbdDoc = materialize(viaKeyboard.getDoc());
  const kbdAttrs = [1, 2, 3, 4, 5].map((o) => attributesAt(viaKeyboard.getDoc(), o)["bold"]);
  viaKeyboard.destroy();

  expect(apiDoc).toBe(kbdDoc);
  expect(apiAttrs).toEqual(kbdAttrs);

  handle = undefined; // both handles already destroyed above
});

// --- link ---

test("link(url) over a selection adds a link: attributesAt + <a href>", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);
  link("https://x");

  const d = handle.getDoc();
  expect(attributesAt(d, 1)["link"]).toBe("https://x");
  const a = root.querySelector("a");
  expect(a).not.toBeNull();
  expect(a?.getAttribute("href")).toBe("https://x");
});

test("link('') removes an existing link", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);
  link("https://x");
  expect(root.querySelector("a")).not.toBeNull();

  selectRange(0, 5);

  link("");

  expect(attributesAt(handle.getDoc(), 1)["link"]).toBeUndefined();
  expect(root.querySelector("a")).toBeNull();
});

test("link(null) removes an existing link", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);
  link("https://x");
  expect(root.querySelector("a")).not.toBeNull();

  selectRange(0, 5);

  link(null);

  expect(attributesAt(handle.getDoc(), 1)["link"]).toBeUndefined();
  expect(root.querySelector("a")).toBeNull();
});

test("link(url) with a collapsed selection is a no-op", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(2, 2); // collapsed
  const before = materialize(handle.getDoc());
  link("https://x");

  expect(materialize(handle.getDoc())).toBe(before);
  expect(root.querySelector("a")).toBeNull();
});

// --- markAt, at the mounted selection ---

test("markAt: an all-bold range reports {bold:true}", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);
  handle.run(toggleMark(defaultMarks.bold));
  selectRange(0, 5);

  expect(carriedMarks(handle.state())).toEqual({ bold: true });
});

test("markAt: a partially-bold range omits bold", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 3); // bold only "hel"
  handle.run(toggleMark(defaultMarks.bold));
  selectRange(0, 5); // full range, only partially bold

  expect(carriedMarks(handle.state()).bold).toBeUndefined();
});

test("markAt: a uniformly-linked range reports {link:url}", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);
  link("https://x");
  selectRange(0, 5);

  expect(carriedMarks(handle.state())).toEqual({ link: "https://x" });
});

test("markAt: a mixed-link range omits link", () => {
  handle = mount(root, oneBlockDoc("hello world"));
  selectRange(0, 5); // "hello"
  link("https://x");
  selectRange(0, 11); // "hello world" -- only part linked

  expect(carriedMarks(handle.state()).link).toBeUndefined();
});

test("markAt: a collapsed caret inside a bold run reports {bold:true}", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);
  handle.run(toggleMark(defaultMarks.bold));
  selectRange(2, 2); // collapsed, inside the bold run

  expect(carriedMarks(handle.state())).toEqual({ bold: true });
});

test("markAt: with no selection there is no state to read", () => {
  handle = mount(root, oneBlockDoc("hello"));
  clearSelection();

  expect(handle.state()).toBeNull();
});

// --- subscribe ---

test("subscribe: listener fires once after a toggleMark", () => {
  handle = mount(root, oneBlockDoc("hello"));
  let calls = 0;
  handle.subscribe(() => {
    calls++;
  });

  selectRange(0, 5);
  handle.run(toggleMark(defaultMarks.bold));

  expect(calls).toBe(1);
});

test("subscribe: the returned unsubscribe stops further calls", () => {
  handle = mount(root, oneBlockDoc("hello"));
  let calls = 0;
  const unsubscribe = handle.subscribe(() => {
    calls++;
  });

  selectRange(0, 5);
  handle.run(toggleMark(defaultMarks.bold));
  expect(calls).toBe(1);

  unsubscribe();

  selectRange(0, 5);
  handle.run(toggleMark(defaultMarks.bold)); // removes bold -- should NOT notify the unsubscribed listener

  expect(calls).toBe(1);
});

test("subscribe: no further calls after destroy()", () => {
  handle = mount(root, oneBlockDoc("hello"));
  let calls = 0;
  handle.subscribe(() => {
    calls++;
  });

  selectRange(0, 5);
  handle.run(toggleMark(defaultMarks.bold));
  expect(calls).toBe(1);

  const h = handle;
  handle = undefined;
  h.destroy();
  // destroy() itself must not notify, and nothing can be dispatched into a
  // destroyed handle to trigger further notification either.
  expect(calls).toBe(1);
});

test("subscribe: listener sees the post-edit DOC (getDoc() is authoritative inside a listener)", () => {
  handle = mount(root, oneBlockDoc("hello"));
  let seenAttrBold: unknown;
  handle.subscribe(() => {
    // getDoc() is the post-edit doc -- `doc` is reassigned BEFORE syncDom/notify.
    seenAttrBold = attributesAt(handle!.getDoc(), 1)["bold"];
  });

  selectRange(0, 5);
  handle.run(toggleMark(defaultMarks.bold));
  expect(seenAttrBold).toBe(true);
  // NB (ordering): notify() fires at the end of syncDom, BEFORE the mutating path's
  // trailing writeSelection restores the range. So `subscribe` is a DOC-change signal;
  // markAt(state()) (which is SELECTION-derived) is not reliably fresh inside a listener in
  // a real browser (reconcile may have collapsed the selection by then) -- selection-derived
  // UI pairs subscribe with the DOM `selectionchange` event, as the playground toolbar does.
  // This test therefore asserts only the doc-derived read, not markAt, inside the listener.
});
