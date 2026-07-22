// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import { project } from "@zettel/projection";
import { mount, type MountHandle } from "./mount.js";

// Id-agnostic structural dump of the projected forest: blockType + own text,
// nested -- exactly the "equal projected forest" the spec's Shift+Tab-parity
// gate demands (materialize alone is a flat string that can't distinguish
// nesting). Two docs with the same shape (ignoring PositionIds) compare equal.
const forestShape = (d: ReturnType<MountHandle["getDoc"]>): string => {
  const walk = (n: any, depth: number): string => {
    const own = (n.inline ?? []).map((c: any) => c.text).join("");
    const head = "  ".repeat(depth) + (n.blockType ?? n.kind) + (own ? ` "${own}"` : "");
    return [head, ...(n.children ?? []).map((c: any) => walk(c, depth + 1))].join("\n");
  };
  return walk(project(d) as any, 0);
};

// Slice: Backspace at a list-item's content start. FIRST item -> outdent
// (identical to Shift+Tab). LATER flat item -> merge into the block above
// (delete its own marker). LATER item that OWNS a child sub-list -> controlled
// no-op (deferred: the merge would de-nest the grandchild via orphan->root).
// Fixtures are built via the REAL toggleList()/Enter/Tab gestures, so items
// are MARK-parented -- the discipline the prior list Criticals demanded.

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

const domPointAt = (el: Element, charOffset: number): { node: Node; offset: number } => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let remaining = charOffset;
  let node = walker.nextNode();
  let last: Text | null = null;
  while (node) {
    const t = node as unknown as Text;
    const len = t.data.length;
    if (remaining <= len) return { node: t, offset: remaining };
    remaining -= len;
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
// Caret directly on an element at a child-offset (for an EMPTY <li>, which has
// no text node to walk into).
const placeCaretIn = (el: Element, domOffset: number): void => {
  const range = document.createRange();
  range.setStart(el, domOffset);
  range.collapse(true);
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
const fireTab = (shiftKey = false): void => {
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey, cancelable: true, bubbles: true }));
};
const fireBackspace = (mods: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean } = {}): KeyboardEvent => {
  const e = new KeyboardEvent("keydown", { key: "Backspace", cancelable: true, bubbles: true, ...mods });
  root.dispatchEvent(e);
  return e;
};

// A 2-item flat list ["one","two"] (both mark-parented via toggleList+Enter).
const buildTwoItemList = (): void => {
  const p = root.querySelector("p")!;
  selectIn(p, p.textContent!.length);
  handle!.toggleList(); // "one" -> list, item1 mark-parented
  const li = root.querySelector("li")!;
  selectIn(li, li.textContent!.length);
  fireEnter(); // item2 empty
  fireInsertText("two");
};

test("Backspace at start of a LATER flat item merges it into the item above (delete own marker)", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildTwoItemList(); // <ul><li>one</li><li>two</li></ul>
  expect(root.querySelectorAll("li")).toHaveLength(2);

  const items = root.querySelectorAll("li");
  selectIn(items[1]!, 0); // caret at START of "two"

  const e = fireBackspace();
  expect(e.defaultPrevented).toBe(true); // structural: preventDefault'd

  const uls = root.querySelectorAll("ul");
  expect(uls).toHaveLength(1);
  expect(uls[0]!.children).toHaveLength(1);
  expect(uls[0]!.children[0]!.textContent).toBe("onetwo"); // merged

  // Caret at the join, between "one" and "two" (offset 3 within "onetwo").
  const sel = window.getSelection()!;
  expect(uls[0]!.children[0]!.contains(sel.anchorNode)).toBe(true);
  expect(sel.anchorOffset).toBe(3);
});

test("Backspace-merge is one undo unit; undo restores the two-item list bit-identical", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildTwoItemList();
  const before = materialize(handle.getDoc());

  const items = root.querySelectorAll("li");
  selectIn(items[1]!, 0);
  fireBackspace();
  expect(materialize(handle.getDoc())).not.toBe(before); // changed

  handle.undo();
  expect(materialize(handle.getDoc())).toBe(before); // restored exactly

  const items2 = root.querySelectorAll("li");
  expect(items2).toHaveLength(2);
  expect(items2[0]!.textContent).toBe("one");
  expect(items2[1]!.textContent).toBe("two");
});

test("Backspace at start of the FIRST item outdents it (equal to Shift+Tab): equal materialize", () => {
  // Shift+Tab reference run.
  const ref = mount(document.body.appendChild(document.createElement("div")), oneBlockDoc("one"));
  // Build the same 2-item list on a throwaway root, then Shift+Tab the first item.
  // (Do it inline against `root` for the Backspace run; compare materialize.)
  ref.destroy();

  handle = mount(root, oneBlockDoc("one"));
  buildTwoItemList();
  let items = root.querySelectorAll("li");
  selectIn(items[0]!, 0); // caret at START of "one" (first item)
  fireTab(true); // Shift+Tab
  const viaShiftTab = materialize(handle.getDoc());
  const shiftTabShape = forestShape(handle.getDoc());
  handle.destroy();

  // Backspace run: identical build, Backspace instead of Shift+Tab.
  root.remove();
  root = document.createElement("div");
  document.body.appendChild(root);
  handle = mount(root, oneBlockDoc("one"));
  buildTwoItemList();
  items = root.querySelectorAll("li");
  selectIn(items[0]!, 0);
  const e = fireBackspace();
  expect(e.defaultPrevented).toBe(true);
  const viaBackspace = materialize(handle.getDoc());
  const backspaceShape = forestShape(handle.getDoc());

  expect(viaBackspace).toBe(viaShiftTab); // outdent parity (flat string)
  expect(backspaceShape).toBe(shiftTabShape); // AND equal projected forest (nesting)
});

test("Backspace at start of a first item that OWNS a child sub-list outdents (parity with Shift+Tab, child-owning)", () => {
  // Build ["one","two"], then Tab "two" under "one" (sub-list), then move caret
  // back to "one" (now a first item that owns a sub-list) and Shift+Tab / Backspace.
  const buildParentWithChild = (h: MountHandle, r: HTMLElement): void => {
    const p = r.querySelector("p")!;
    selectIn(p, p.textContent!.length);
    h.toggleList();
    const li = r.querySelector("li")!;
    selectIn(li, li.textContent!.length);
    fireEnterOn(r); fireInsertTextOn(r, "two");
    const items = r.querySelectorAll("li");
    selectIn(items[1]!, 1);
    fireTabOn(r); // Tab "two" under "one"
  };
  // per-root event helpers (root may be swapped mid-test)
  function fireEnterOn(r: HTMLElement) { r.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true })); }
  function fireInsertTextOn(r: HTMLElement, data: string) { r.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true })); }
  function fireTabOn(r: HTMLElement, shiftKey = false) { r.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey, cancelable: true, bubbles: true })); }
  function fireBackspaceOn(r: HTMLElement) { const e = new KeyboardEvent("keydown", { key: "Backspace", cancelable: true, bubbles: true }); r.dispatchEvent(e); return e; }

  // Shift+Tab reference.
  handle = mount(root, oneBlockDoc("one"));
  buildParentWithChild(handle, root);
  let outerItems = root.querySelectorAll("li");
  selectIn(outerItems[0]!, 0); // caret at start of "one" (owns the sub-list)
  fireTabOn(root, true); // Shift+Tab
  const viaShiftTab = materialize(handle.getDoc());
  const shiftTabShape = forestShape(handle.getDoc());
  handle.destroy();

  root.remove();
  root = document.createElement("div");
  document.body.appendChild(root);
  handle = mount(root, oneBlockDoc("one"));
  buildParentWithChild(handle, root);
  outerItems = root.querySelectorAll("li");
  selectIn(outerItems[0]!, 0);
  const e = fireBackspaceOn(root);
  expect(e.defaultPrevented).toBe(true);
  const viaBackspace = materialize(handle.getDoc());
  const backspaceShape = forestShape(handle.getDoc());

  expect(viaBackspace).toBe(viaShiftTab); // outdent accepts child-owning items
  expect(backspaceShape).toBe(shiftTabShape); // AND equal projected forest (nesting preserved)
});

test("Backspace-merge of an item that OWNS a child sub-list is a controlled no-op (doc unchanged, bailed, caret unmoved)", () => {
  // ["one","two"], Tab a THIRD item under "two", so "two" is a LATER item that
  // owns a sub-list. Backspace at start of "two" must bail.
  handle = mount(root, oneBlockDoc("one"));
  buildTwoItemList(); // one, two
  let items = root.querySelectorAll("li");
  selectIn(items[1]!, items[1]!.textContent!.length);
  fireEnter(); // item3 empty, sibling of "two"
  fireInsertText("kid");
  items = root.querySelectorAll("li");
  selectIn(items[2]!, 1);
  fireTab(); // Tab "kid" under "two" -> "two" owns a sub-list

  const before = materialize(handle.getDoc());
  const bailedBefore = handle.bailed();

  items = root.querySelectorAll("li");
  const twoLi = [...items].find((li) => li.firstChild && li.firstChild.textContent === "two")!;
  selectIn(twoLi, 0); // caret at START of "two"
  const selBefore = window.getSelection()!;
  const anchorNodeBefore = selBefore.anchorNode;
  const anchorOffsetBefore = selBefore.anchorOffset;
  const e = fireBackspace();

  expect(e.defaultPrevented).toBe(true); // controlled (no native delete)
  expect(materialize(handle.getDoc())).toBe(before); // doc UNCHANGED
  expect(handle.bailed()).toBe(bailedBefore + 1); // bail counted
  // Caret UNMOVED: the bail path never calls writeSelection (all three of the
  // spec's no-op assertions -- doc unchanged, bailed +1, caret unmoved).
  const selAfter = window.getSelection()!;
  expect(selAfter.anchorNode).toBe(anchorNodeBefore);
  expect(selAfter.anchorOffset).toBe(anchorOffsetBefore);
});

test("Backspace one char INTO an item is an ordinary delete, not the structural branch (not preventDefault'd here)", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildTwoItemList();
  const items = root.querySelectorAll("li");
  selectIn(items[1]!, 1); // caret AFTER "t" in "two" (not at start)
  const e = fireBackspace();
  expect(e.defaultPrevented).toBe(false); // structural branch did NOT fire; onInput/native handles it
});

test("Ctrl+Backspace (word delete) falls through un-preventDefaulted", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildTwoItemList();
  const items = root.querySelectorAll("li");
  selectIn(items[1]!, 0);
  const e = fireBackspace({ ctrlKey: true });
  expect(e.defaultPrevented).toBe(false); // modified Backspace not captured
});

test("Backspace at start of an EMPTY later item dissolves the bullet, caret to previous item's text end", () => {
  handle = mount(root, oneBlockDoc("one"));
  const p = root.querySelector("p")!;
  selectIn(p, p.textContent!.length);
  handle.toggleList(); // list with "one"
  const li = root.querySelector("li")!;
  selectIn(li, li.textContent!.length);
  fireEnter(); // item2 EMPTY, left as ""

  const items = root.querySelectorAll("li");
  expect(items).toHaveLength(2);
  placeCaretIn(items[1]!, 0); // caret in the empty 2nd item

  const e = fireBackspace();
  expect(e.defaultPrevented).toBe(true);

  const uls = root.querySelectorAll("ul");
  expect(uls).toHaveLength(1);
  expect(uls[0]!.children).toHaveLength(1);
  expect(uls[0]!.children[0]!.textContent).toBe("one"); // empty bullet dissolved

  // Caret lands on the previous item's real text end (offset 3 in "one"), NOT a
  // stranded/dead-marker offset.
  const sel = window.getSelection()!;
  expect(uls[0]!.children[0]!.contains(sel.anchorNode)).toBe(true);
  expect(sel.anchorOffset).toBe(3);
});

test("Backspace-merge targets the visually-preceding block, not the previous SIBLING (cousin merge)", () => {
  // ["one" > (sub-a "sub-a"), "two"] built via REAL gestures (mark-parented):
  // "one", Enter -> "sub-a" (sibling of "one"), Enter -> "two" (sibling of "one"),
  // then Tab "sub-a" (no shift) to nest it under "one" -- leaving "sub-a" as a
  // CHILD of "one" and "two" as "one"'s next SIBLING, with "sub-a" sitting
  // immediately BEFORE "two" in document/render order.
  handle = mount(root, oneBlockDoc("one"));
  const p = root.querySelector("p")!;
  selectIn(p, p.textContent!.length);
  handle.toggleList(); // "one" -> list item1
  let li = root.querySelector("li")!;
  selectIn(li, li.textContent!.length);
  fireEnter();
  fireInsertText("sub-a"); // item2 "sub-a", sibling of "one"
  let items = root.querySelectorAll("li");
  selectIn(items[1]!, items[1]!.textContent!.length);
  fireEnter();
  fireInsertText("two"); // item3 "two", sibling of "one"/"sub-a"

  items = root.querySelectorAll("li");
  expect(items).toHaveLength(3);
  selectIn(items[1]!, 1); // caret in "sub-a"
  fireTab(); // Tab (no shift) nests "sub-a" under "one" (previous sibling)

  // DOM shape check: "one" now has a nested <ul><li>sub-a</li></ul>, then a
  // sibling <li>two</li>.
  const outerUl = root.querySelector("ul")!;
  const outerItems = outerUl.children;
  expect(outerItems).toHaveLength(2); // "one", "two" at the top level
  const oneLi = outerItems[0]!;
  expect(oneLi.firstChild!.textContent).toBe("one");
  const nestedUl = oneLi.querySelector("ul")!;
  expect(nestedUl).toBeTruthy();
  expect(nestedUl.children).toHaveLength(1);
  expect(nestedUl.children[0]!.textContent).toBe("sub-a");
  expect(outerItems[1]!.textContent).toBe("two");

  // Caret at START of "two", Backspace.
  const twoLi = outerItems[1]!;
  selectIn(twoLi, 0);
  const e = fireBackspace();
  expect(e.defaultPrevented).toBe(true);

  // "two" merged into the VISUALLY-PRECEDING "sub-a" (NOT "one"): a <li> reads
  // "sub-atwo".
  const allLis = root.querySelectorAll("li");
  const merged = [...allLis].find((el) => el.textContent === "sub-atwo");
  expect(merged).toBeTruthy();
  expect(root.querySelectorAll("li")).toHaveLength(2); // "one", "sub-atwo"

  // Caret at the join: offset 5, right after "sub-a".
  const sel = window.getSelection()!;
  expect(merged!.contains(sel.anchorNode)).toBe(true);
  expect(sel.anchorOffset).toBe(5);
});

test("Backspace-merge: redo re-applies the merge", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildTwoItemList();
  const beforeMerge = materialize(handle.getDoc());

  const items = root.querySelectorAll("li");
  selectIn(items[1]!, 0);
  fireBackspace();
  const afterMerge = materialize(handle.getDoc());
  expect(afterMerge).not.toBe(beforeMerge);

  handle.undo();
  expect(materialize(handle.getDoc())).toBe(beforeMerge);

  handle.redo();
  expect(materialize(handle.getDoc())).toBe(afterMerge); // redo re-applies the merge
});

test("Backspace-merge of an item that OWNS a child PARAGRAPH is a controlled no-op (pins the generalized child-block bail)", () => {
  // No gesture in this slice nests a paragraph under a list-item (Tab always
  // produces a sub-LIST), so this fixture is built DIRECTLY with field-parented
  // markers: a 2-item list ["one","two"], where item2 ("two") owns a child
  // PARAGRAPH ("kid") -- CONTAINMENT list-item->[paragraph,list] allows this
  // shape even though the UI can't produce it via gestures. Counters are
  // spaced 10 apart (not the literal 0..6 run) so each text run's IMPLICIT
  // per-character position ids (startId.counter + 0..len-1 -- text("one") at
  // counter 2 silently claims 2,3,4) never collide with a later marker's own
  // id; a naive contiguous 0..6 numbering here collides "one"'s claimed
  // counter 3/4 with item2's marker id and "two"'s startId, corrupting
  // offsetOf for every id from item2 onward (caught via failing assertions
  // below during verification -- see task report).
  handle = mount(
    root,
    doc(
      marker(pid("a", 0), "list"),
      marker(pid("a", 1), "list-item", {}, pid("a", 0)),
      text(pid("a", 2), "one"),
      marker(pid("a", 10), "list-item", {}, pid("a", 0)),
      text(pid("a", 11), "two"),
      marker(pid("a", 20), "paragraph", {}, pid("a", 10)),
      text(pid("a", 21), "kid"),
    ),
  );

  const before = materialize(handle.getDoc());
  const bailedBefore = handle.bailed();

  const items = root.querySelectorAll("li");
  expect(items).toHaveLength(2);
  const twoLi = [...items].find((li) => li.firstChild && li.firstChild.textContent === "two")!;
  selectIn(twoLi, 0); // caret at content-start of item2 ("two")

  const e = fireBackspace();

  expect(e.defaultPrevented).toBe(true); // controlled no-op
  expect(materialize(handle.getDoc())).toBe(before); // doc UNCHANGED
  expect(handle.bailed()).toBe(bailedBefore + 1); // bail counted
});

test("Backspace at start of an EMPTY first (only) item outdents to a paragraph", () => {
  handle = mount(root, oneBlockDoc(""));
  const p = root.querySelector("p")!;
  placeCaretIn(p, 0);
  handle.toggleList(); // a single empty list-item
  const li = root.querySelector("li")!;
  placeCaretIn(li, 0); // caret in the empty first item

  const e = fireBackspace();
  expect(e.defaultPrevented).toBe(true);

  expect(root.querySelectorAll("ul")).toHaveLength(0); // list gone
  const ps = root.querySelectorAll("p");
  expect(ps).toHaveLength(1);
  expect(ps[0]!.textContent).toBe(""); // empty paragraph
});
