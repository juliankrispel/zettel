// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import { mount, project } from "@zettel/test-islands/bound";
import type { MountHandle } from "@zettel/view-dom";
import { probe } from "@zettel/view-dom/testing";
import { toggleList } from "./index.js";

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
  handle!.run(toggleList); // "one" -> list, item1 mark-parented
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
    h.run(toggleList);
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

test("Backspace-merge of an item that OWNS a child sub-list reparents the child onto the merge host (superseded: no longer bails -- see reparent-children-first Case A below)", () => {
  // ["one","two"], Tab a THIRD item under "two", so "two" is a LATER item that
  // owns a sub-list. Backspace at start of "two" now merges "two" into "one"
  // and reparents "kid"'s sub-list onto "one" -- the exact hole this slice
  // closes (previously bailed; see git history for the prior assertions).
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
  const bailedBefore = probe(handle).bailed();

  items = root.querySelectorAll("li");
  const twoLi = [...items].find((li) => li.firstChild && li.firstChild.textContent === "two")!;
  selectIn(twoLi, 0); // caret at START of "two"
  const e = fireBackspace();

  expect(e.defaultPrevented).toBe(true); // controlled (structural)
  expect(materialize(handle.getDoc())).not.toBe(before); // doc CHANGED (merge, not a no-op)
  expect(probe(handle).bailed()).toBe(bailedBefore); // no bail -- the reparent path handled it
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "onetwo"\n      list\n        list-item "kid"'
  );
  // Caret at the join (offset 3 in "onetwo").
  const sel = window.getSelection()!;
  const merged = [...root.querySelectorAll("li")].find((el) => el.firstChild && el.firstChild.textContent === "onetwo")!;
  expect(merged.contains(sel.anchorNode)).toBe(true);
  expect(sel.anchorOffset).toBe(3);
});

test("Backspace one char INTO an item is an ordinary delete, not the structural branch (not preventDefault'd here)", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildTwoItemList();
  const items = root.querySelectorAll("li");
  selectIn(items[1]!, 1); // caret AFTER "t" in "two" (not at start)
  const e = fireBackspace();
  expect(e.defaultPrevented).toBe(false); // structural branch did NOT fire; onInput/native handles it
});

// At a line's start the word delete joins as Backspace does (Julian 2026-12-24, 'Join only,
// everywhere'); inside the line it is the browser's.
test("Ctrl+Backspace (word delete) at an item's start joins it as Backspace does; inside the item it falls through", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildTwoItemList();
  selectIn(root.querySelectorAll("li")[1]!, 1);
  expect(fireBackspace({ ctrlKey: true }).defaultPrevented).toBe(false);
  selectIn(root.querySelectorAll("li")[1]!, 0);
  expect(fireBackspace({ ctrlKey: true }).defaultPrevented).toBe(true);
  expect([...root.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["onetwo"]);
});

test("Backspace at start of an EMPTY later item dissolves the bullet, caret to previous item's text end", () => {
  handle = mount(root, oneBlockDoc("one"));
  const p = root.querySelector("p")!;
  selectIn(p, p.textContent!.length);
  handle.run(toggleList); // list with "one"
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
  handle.run(toggleList); // "one" -> list item1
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

test("Backspace-merge of an item that OWNS a child PARAGRAPH reparents the paragraph onto the merge host (superseded: no longer bails -- see reparent-children-first Case C below)", () => {
  // No gesture in this slice nests a paragraph under a list-item (Tab always
  // produces a sub-LIST), so this fixture is built DIRECTLY with field-parented
  // markers: a 2-item list ["one","two"], where item2 ("two") owns a child
  // PARAGRAPH ("kid") -- the schema's nesting rule lets a list-item hold a paragraph, so it allows this
  // shape even though the UI can't produce it via gestures. Counters are
  // spaced 10 apart (not the literal 0..6 run) so each text run's IMPLICIT
  // per-character position ids (startId.counter + 0..len-1 -- text("one") at
  // counter 2 silently claims 2,3,4) never collide with a later marker's own
  // id; a naive contiguous 0..6 numbering here collides "one"'s claimed
  // counter 3/4 with item2's marker id and "two"'s startId, corrupting
  // offsetOf for every id from item2 onward (caught via failing assertions
  // below during verification -- see task report). Backspace at start of
  // "two" now merges "two" into "one" and reparents the "kid" paragraph onto
  // "one" -- the exact hole this slice closes (previously bailed; see git
  // history for the prior assertions).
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
  const bailedBefore = probe(handle).bailed();

  const items = root.querySelectorAll("li");
  expect(items).toHaveLength(2);
  const twoLi = [...items].find((li) => li.firstChild && li.firstChild.textContent === "two")!;
  selectIn(twoLi, 0); // caret at content-start of item2 ("two")

  const e = fireBackspace();

  expect(e.defaultPrevented).toBe(true); // controlled (structural)
  expect(materialize(handle.getDoc())).not.toBe(before); // doc CHANGED (merge, not a no-op)
  expect(probe(handle).bailed()).toBe(bailedBefore); // no bail -- the reparent path handled it
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "onetwo"\n      paragraph "kid"'
  );
});

test("Backspace at start of an EMPTY first (only) item outdents to a paragraph", () => {
  handle = mount(root, oneBlockDoc(""));
  const p = root.querySelector("p")!;
  placeCaretIn(p, 0);
  handle.run(toggleList); // a single empty list-item
  const li = root.querySelector("li")!;
  placeCaretIn(li, 0); // caret in the empty first item

  const e = fireBackspace();
  expect(e.defaultPrevented).toBe(true);

  expect(root.querySelectorAll("ul")).toHaveLength(0); // list gone
  const ps = root.querySelectorAll("p");
  expect(ps).toHaveLength(1);
  expect(ps[0]!.textContent).toBe(""); // empty paragraph
});

// ---- reparent-children-first slice: merge-with-children now WORKS (no bail) ----

// [one, two > (bee)] via gestures: build [one, two, bee] flat, then Tab "bee" under "two".
const buildItemWithChildSublist = (): void => {
  const p = root.querySelector("p")!;
  selectIn(p, p.textContent!.length);
  handle!.run(toggleList); // "one"
  let li = root.querySelector("li")!;
  selectIn(li, li.textContent!.length);
  fireEnter(); fireInsertText("two");
  let items = root.querySelectorAll("li");
  selectIn(items[1]!, items[1]!.textContent!.length);
  fireEnter(); fireInsertText("bee");
  items = root.querySelectorAll("li");
  selectIn(items[2]!, 1); // caret in "bee"
  fireTab(); // nest "bee" under "two"
};

test("Case A: Backspace merges a later item whose child sub-list FOLLOWS it under the host (no de-nest)", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildItemWithChildSublist(); // [one, two > (bee)]
  // sanity: top list has [one, two], "two" owns a nested <ul><li>bee</li></ul>
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "one"\n    list-item "two"\n      list\n        list-item "bee"'
  );

  // caret at START of "two" (the item that owns the sub-list)
  const items = root.querySelectorAll("li");
  const twoLi = [...items].find((li) => li.firstChild && li.firstChild.textContent === "two")!;
  selectIn(twoLi, 0);
  const e = fireBackspace();
  expect(e.defaultPrevented).toBe(true);

  // "two" merged into "one" -> "onetwo"; "bee"'s sub-list re-homed UNDER item1; NO top-level de-nested bullet.
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "onetwo"\n      list\n        list-item "bee"'
  );

  // caret at the join (offset 3 in "onetwo")
  const sel = window.getSelection()!;
  const merged = [...root.querySelectorAll("li")].find((el) => el.firstChild && el.firstChild.textContent === "onetwo")!;
  expect(merged.contains(sel.anchorNode)).toBe(true);
  expect(sel.anchorOffset).toBe(3);
});

test("Case A undo seam: merge-with-children is one undo unit; undo restores the subtree bit-identical; redo re-applies", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildItemWithChildSublist();
  const before = materialize(handle.getDoc());
  const beforeShape = forestShape(handle.getDoc());

  const items = root.querySelectorAll("li");
  const twoLi = [...items].find((li) => li.firstChild && li.firstChild.textContent === "two")!;
  selectIn(twoLi, 0);
  fireBackspace();
  const afterMerge = materialize(handle.getDoc());
  expect(afterMerge).not.toBe(before);

  handle.undo();
  expect(materialize(handle.getDoc())).toBe(before);
  expect(forestShape(handle.getDoc())).toBe(beforeShape); // reparents + delete reverted together

  handle.redo();
  expect(materialize(handle.getDoc())).toBe(afterMerge); // re-applied
});

test("Case B: both items have children -> text merges into the visually-preceding line, children follow one level deeper", () => {
  handle = mount(root, oneBlockDoc("one"));
  // build [one, aaa, two, bee] flat, then Tab "aaa" under "one" and "bee" under "two".
  const p = root.querySelector("p")!;
  selectIn(p, p.textContent!.length);
  handle.run(toggleList);
  let li = root.querySelector("li")!;
  selectIn(li, li.textContent!.length);
  fireEnter(); fireInsertText("aaa");
  let items = root.querySelectorAll("li");
  selectIn(items[1]!, items[1]!.textContent!.length);
  fireEnter(); fireInsertText("two");
  items = root.querySelectorAll("li");
  selectIn(items[2]!, items[2]!.textContent!.length);
  fireEnter(); fireInsertText("bee");
  items = root.querySelectorAll("li");
  selectIn([...items].find((el) => el.textContent === "aaa")!, 1);
  fireTab(); // "aaa" under "one"
  items = root.querySelectorAll("li");
  selectIn([...items].find((el) => el.firstChild && el.firstChild.textContent === "bee")!, 1);
  fireTab(); // "bee" under "two"
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "one"\n      list\n        list-item "aaa"\n    list-item "two"\n      list\n        list-item "bee"'
  );

  // caret at START of "two"
  const twoLi = [...root.querySelectorAll("li")].find((el) => el.firstChild && el.firstChild.textContent === "two")!;
  selectIn(twoLi, 0);
  const e = fireBackspace();
  expect(e.defaultPrevented).toBe(true);

  // text merges into "aaa" -> "aaatwo"; "bee" follows one level deeper.
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "one"\n      list\n        list-item "aaatwo"\n          list\n            list-item "bee"'
  );
});

test("Case C: a later item owning a child PARAGRAPH -> the paragraph re-homes under the host (field-parented; not gesture-reachable)", () => {
  // No gesture nests a paragraph under a list-item, so build directly. Ids spaced
  // by 10 so text runs (claiming startId.counter..+len-1) never collide.
  handle = mount(root, doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "one"),
    marker(pid("a", 10), "list-item", {}, pid("a", 0)), text(pid("a", 11), "two"),
    marker(pid("a", 20), "paragraph", {}, pid("a", 10)), text(pid("a", 21), "kid"),
  ));
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "one"\n    list-item "two"\n      paragraph "kid"'
  );

  const twoLi = [...root.querySelectorAll("li")].find((el) => el.firstChild && el.firstChild.textContent === "two")!;
  selectIn(twoLi, 0);
  const e = fireBackspace();
  expect(e.defaultPrevented).toBe(true);

  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "onetwo"\n      paragraph "kid"'
  );
});

test("Case D: a later item owning a paragraph AND a sub-list -> both re-home under the host in order (field-parented)", () => {
  handle = mount(root, doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "one"),
    marker(pid("a", 10), "list-item", {}, pid("a", 0)), text(pid("a", 11), "two"),
    marker(pid("a", 20), "paragraph", {}, pid("a", 10)), text(pid("a", 21), "kid"),
    marker(pid("a", 30), "list", {}, pid("a", 10)),
    marker(pid("a", 31), "list-item", {}, pid("a", 30)), text(pid("a", 32), "bee"),
  ));
  const twoLi = [...root.querySelectorAll("li")].find((el) => el.firstChild && el.firstChild.textContent === "two")!;
  selectIn(twoLi, 0);
  fireBackspace();
  expect(forestShape(handle.getDoc())).toBe(
    'root\n  list\n    list-item "onetwo"\n      paragraph "kid"\n      list\n        list-item "bee"'
  );
});

test("Flat merge is unchanged (regression): no reparent path taken", () => {
  handle = mount(root, oneBlockDoc("one"));
  buildTwoItemList(); // [one, two]
  const items = root.querySelectorAll("li");
  selectIn(items[1]!, 0);
  fireBackspace();
  expect(forestShape(handle.getDoc())).toBe('root\n  list\n    list-item "onetwo"');
});

test("Pathological host bail (retained no-op): merge host is a paragraph, can't contain a list kid", () => {
  // A top-level paragraph directly precedes a single-item list whose item owns a
  // sub-list. The item is FIRST in its list, though -> it would outdent, not merge.
  // To force the merge path with a paragraph host we need a LATER item whose merge
  // host is a paragraph: build a list-item that owns BOTH a child paragraph (as the
  // block immediately before a following child) ... not gesture-reachable and not
  // constructible as a genuine "later item" with a paragraph host inside one list.
  // Instead assert the guard directly: a later item owning a sub-list, but whose
  // immediately-preceding marker is a PARAGRAPH sibling (field-parented).
  handle = mount(root, doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "one"),
    marker(pid("a", 10), "paragraph", {}, pid("a", 0)), text(pid("a", 11), "p"),
    marker(pid("a", 20), "list-item", {}, pid("a", 0)), text(pid("a", 21), "two"),
    marker(pid("a", 30), "list", {}, pid("a", 20)),
    marker(pid("a", 31), "list-item", {}, pid("a", 30)), text(pid("a", 32), "bee"),
  ));
  const before = materialize(handle.getDoc());
  const bailedBefore = probe(handle).bailed();
  const twoLi = [...root.querySelectorAll("li")].find((el) => el.firstChild && el.firstChild.textContent === "two")!;
  selectIn(twoLi, 0);
  const e = fireBackspace();
  expect(e.defaultPrevented).toBe(true); // controlled
  expect(materialize(handle.getDoc())).toBe(before); // no-op: host (paragraph "p") can't contain the "bee" sub-list
  expect(probe(handle).bailed()).toBe(bailedBefore + 1);
});
