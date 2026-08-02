// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, blockTypeAt, parentAt, offsetOf, materialize, type Doc, type PositionId } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

// Task 1 of the m3.1c-list-depth slice: Tab indents the current list-item
// under its previous sibling (create/join a sub-list) -- composed from
// existing ops (indent/spliceAt/marker), mirroring mount.list.test.ts's
// mount + real-Selection caret harness + gesture-driven (mark-parented)
// fixture discipline.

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

const fireEnter = (): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

const fireInsertText = (data: string): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

// EFFECTIVE type/parent for a marker id -- mirrors mount.ts's own
// infoForMarker (mark ?? run field), duplicated here ONLY for test
// assertions (never touches mount.ts internals): a Tab-created sub-list
// marker and an Enter-created list-item sibling are both FIELD-parented
// (`marker(id, type, {}, parent)` sets the run's own fields directly, not a
// mark), so `blockTypeAt`/`parentAt` alone -- which read marks only -- would
// wrongly report them as absent/paragraph/root.
const effectiveInfo = (d: Doc, id: PositionId): { type: string; parent: PositionId | "root" } => {
  const off = offsetOf(d, id)!;
  const run = [...d.store.runs()].find((r) => r.kind === "marker" && !r.deleted && r.id.agent === id.agent && r.id.counter === id.counter) as { markerType: string; parent?: PositionId } | undefined;
  const type = blockTypeAt(d, off) ?? run?.markerType ?? "paragraph";
  const pMark = parentAt(d, off);
  const parent: PositionId | "root" = pMark !== undefined ? pMark : (run?.parent ?? "root");
  return { type, parent };
};

// Dispatches a real, cancelable, bubbling keydown Tab event at rootEl. Returns
// the event so callers can inspect `defaultPrevented` (used by the
// Ctrl+Tab-not-captured regression test below).
const fireTab = (shiftKey = false, opts?: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, ctrlKey: opts?.ctrlKey ?? false, metaKey: opts?.metaKey ?? false, altKey: opts?.altKey ?? false, cancelable: true, bubbles: true });
  root.dispatchEvent(event);
  return event;
};

// Builds a 2-item list ("a", "b") via the REAL toggleList()+Enter gesture, so
// both items are MARK-parented (not field-parented) -- the fixture
// discipline the prior slice's Critical demanded. Returns nothing; callers
// re-query root for the current <li> elements.
const buildTwoItemList = (): void => {
  const p = root.querySelector("p")!;
  selectIn(p, p.textContent!.length); // caret at end of "a", BEFORE toggling
  handle!.toggleList(); // "a" -> new list, item1 mark-parented
  const li = root.querySelector("li")!;
  selectIn(li, 1); // caret at end of "a"
  fireEnter(); // adds item2, empty, same list
  fireInsertText("b"); // item2 now "b"
};

test("Tab in the second item of a 2-item list indents it under the first (new sub-list)", () => {
  handle = mount(root, oneBlockDoc("a"));
  buildTwoItemList();

  let items = root.querySelectorAll("li");
  expect(items).toHaveLength(2);
  selectIn(items[1]!, 1); // caret in item2 ("b")

  fireTab();

  // DOM: <ul><li>a<ul><li>b</li></ul></li></ul>
  const outerUl = root.querySelector("ul")!;
  expect(outerUl.children).toHaveLength(1);
  const outerLi = outerUl.children[0]!;
  expect(outerLi.tagName).toBe("LI");
  const innerUl = outerLi.querySelector("ul");
  expect(innerUl).not.toBeNull();
  expect(innerUl!.children).toHaveLength(1);
  const innerLi = innerUl!.children[0]!;
  expect(innerLi.tagName).toBe("LI");
  expect(innerLi.textContent).toBe("b");
  // outerLi's OWN text (not counting the nested list) is "a".
  expect(outerLi.childNodes[0]!.textContent).toBe("a");

  // Model: item2's parent is a `list` whose own parent is item1. item2's
  // real PositionId is read off its rendered data-z key (`${agent}:${counter}`,
  // per segment.ts's key()) rather than assumed -- it was minted by the
  // mount's own allocator via the real toggleList()+Enter gesture, not by
  // the fixture's "a"/"b" agents.
  const item2Key = innerLi.getAttribute("data-z")!;
  const [item2Agent, item2CounterStr] = item2Key.split(":");
  const item2Id = pid(item2Agent!, Number(item2CounterStr));
  const d = handle.getDoc();
  const item2Info = effectiveInfo(d, item2Id);
  expect(item2Info.type).toBe("list-item");
  expect(item2Info.parent).not.toBe("root");
  const subListId = item2Info.parent as PositionId;
  const subListInfo = effectiveInfo(d, subListId);
  expect(subListInfo.type).toBe("list"); // sub-list marker's own type
  expect(subListInfo.parent).toEqual({ agent: "a", counter: 0 }); // item1's own PositionId

  // Caret stays in item2 (still shows "b").
  items = root.querySelectorAll("li");
  const sel = window.getSelection()!;
  expect(items[1]!.contains(sel.anchorNode)).toBe(true);
});

test("Tab inside an ordered list creates an ordered sub-list, not a bullet sub-list", () => {
  handle = mount(root, doc(
    marker(pid("a", 0), "ordered-list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "a"),
    marker(pid("a", 3), "list-item", {}, pid("a", 0)), text(pid("a", 4), "b"),
  ));

  const items = root.querySelectorAll("li");
  selectIn(items[1]!, 1);

  fireTab();

  const outerOl = root.querySelector("ol")!;
  expect(outerOl.children).toHaveLength(1);
  const innerOl = outerOl.children[0]!.querySelector("ol");
  expect(innerOl).not.toBeNull();
  expect(innerOl!.children).toHaveLength(1);
  expect(innerOl!.children[0]!.textContent).toBe("b");
  expect(outerOl.querySelector("ul")).toBeNull();

  const item2Info = effectiveInfo(handle.getDoc(), pid("a", 3));
  expect(item2Info.parent).not.toBe("root");
  expect(effectiveInfo(handle.getDoc(), item2Info.parent as PositionId).type).toBe("ordered-list");
});

test("Tab joins an EXISTING sub-list instead of creating a second nested <ul>", () => {
  handle = mount(root, oneBlockDoc("a"));
  buildTwoItemList(); // item1 "a", item2 "b"

  // First, indent item2 under item1 -- item1 now has a sub-list containing item2.
  let items = root.querySelectorAll("li");
  selectIn(items[1]!, 1);
  fireTab();

  // Add a THIRD item, sibling of item1 and item2 at the top level: caret at end
  // of item2 (now nested), Enter creates item3 as item2's sibling (i.e. inside
  // the sub-list, per the context-aware split). To get a top-level sibling of
  // item1 instead, place caret at end of item1's OWN text ("a") and Enter.
  const outerLi = root.querySelector("ul")!.children[0]!;
  // outerLi's own text node is its first child.
  const outerLiTextNode = outerLi.childNodes[0]! as Text;
  const r = document.createRange();
  r.setStart(outerLiTextNode, outerLiTextNode.data.length);
  r.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(r);
  fireEnter(); // new item3, sibling of item1 (same top-level list)
  fireInsertText("c");

  // Sanity: item1's sub-list still has just item2 ("b"); item3 is a new
  // top-level sibling of item1, NOT yet indented.
  let outerUl = root.querySelector("ul")!;
  expect(outerUl.children).toHaveLength(2); // item1, item3
  const item1Li = outerUl.children[0]!;
  const item3Li = outerUl.children[1]!;
  expect(item3Li.textContent).toBe("c");
  const innerUlBefore = item1Li.querySelector("ul");
  expect(innerUlBefore).not.toBeNull();
  expect(innerUlBefore!.children).toHaveLength(1);

  // Now Tab item3 -- it should JOIN item1's existing sub-list (still ONE
  // nested <ul>, now with two items), not create a second nested <ul>.
  selectIn(item3Li, 1);
  fireTab();

  outerUl = root.querySelector("ul")!;
  expect(outerUl.children).toHaveLength(1); // only item1 remains at top level
  const finalOuterLi = outerUl.children[0]!;
  const nestedUls = finalOuterLi.querySelectorAll("ul");
  expect(nestedUls).toHaveLength(1); // ONE nested <ul>, not two
  expect(nestedUls[0]!.children).toHaveLength(2);
  // Join is a pure MARK change (indent) -- it does NOT physically relocate
  // item3's run in the position stream, so sibling order within the joined
  // sub-list follows PHYSICAL/document order, not join order. item3 was
  // spliced in physically right after item1's own text ("a"), i.e. BEFORE
  // the sub-list marker and item2 ("b") -- so item3 ("c") sorts first, item2
  // ("b") second. (This physical adjacency -- item3 immediately following
  // item1 with nothing else between -- is also exactly what makes
  // `doc.store.blockAt(bi.off - 1)` resolve to item1, not item2, letting the
  // join succeed at all: a top-level item physically positioned AFTER
  // item2's own content instead would find item2 -- a different effective
  // parent -- as its "previous block" and bail.)
  expect(nestedUls[0]!.children[0]!.textContent).toBe("c");
  expect(nestedUls[0]!.children[1]!.textContent).toBe("b");
});

test("Tab on the FIRST item of a list bails (no previous sibling to indent under)", () => {
  handle = mount(root, oneBlockDoc("a"));
  buildTwoItemList(); // item1 "a", item2 "b"

  const items = root.querySelectorAll("li");
  selectIn(items[0]!, 1); // caret in item1, the first item

  const docBefore = handle.getDoc();
  const bailedBefore = handle.bailed();

  fireTab();

  expect(handle.getDoc()).toBe(docBefore); // unchanged
  expect(handle.bailed()).toBe(bailedBefore + 1);
  // DOM unchanged: still one <ul> with two flat items.
  expect(root.querySelectorAll("ul")).toHaveLength(1);
  expect(root.querySelectorAll("li")).toHaveLength(2);
});

test("Tab in a non-list paragraph bails", () => {
  handle = mount(root, oneBlockDoc("abc"));
  const p = root.querySelector("p")!;
  selectIn(p, 1);

  const docBefore = handle.getDoc();
  const bailedBefore = handle.bailed();

  fireTab();

  expect(handle.getDoc()).toBe(docBefore);
  expect(handle.bailed()).toBe(bailedBefore + 1);
  // Focus/caret preserved -- still resolvable inside the paragraph.
  const sel = window.getSelection()!;
  expect(p.contains(sel.anchorNode)).toBe(true);
});

// Task 2: Shift+Tab now OUTDENTS a top-level list-item (updates the Task-1
// placeholder test, which only asserted the temporary bail). item2 here is
// TOP-LEVEL (flat 2-item list, not nested) and shares its list with item1 --
// so item2 -> root paragraph, and the list marker survives (item1 still
// lives there, so the list is not childless -- unlistSplitOps' !hasPre keeps it).
test("Shift+Tab on a top-level list-item outdents it to a root paragraph (list survives -- sibling still present)", () => {
  handle = mount(root, oneBlockDoc("a"));
  buildTwoItemList(); // item1 "a", item2 "b" -- both top-level, same list

  const items = root.querySelectorAll("li");
  selectIn(items[1]!, 1); // caret in item2 ("b")

  fireTab(true); // Shift+Tab

  // DOM: <ul><li>a</li></ul><p>b</p> -- list keeps item1, item2 becomes a root <p>.
  const uls = root.querySelectorAll("ul");
  expect(uls).toHaveLength(1);
  expect(uls[0]!.children).toHaveLength(1);
  expect(uls[0]!.children[0]!.textContent).toBe("a");
  const ps = root.querySelectorAll("p");
  expect(ps).toHaveLength(1);
  expect(ps[0]!.textContent).toBe("b");

  // Caret stays on "b".
  const sel = window.getSelection()!;
  expect(ps[0]!.contains(sel.anchorNode)).toBe(true);
});

test("Shift+Tab outdents a nested item to its grandparent list, removing the now-childless sub-list", () => {
  handle = mount(root, oneBlockDoc("a"));
  buildTwoItemList(); // item1 "a", item2 "b" -- both top-level, same list

  // Nest item2 under item1 via Tab (Task 1's real gesture): item1 gets a
  // sub-list containing item2.
  let items = root.querySelectorAll("li");
  selectIn(items[1]!, 1);
  fireTab();

  let outerUl = root.querySelector("ul")!;
  let outerLi = outerUl.children[0]!;
  expect(outerLi.querySelector("ul")).not.toBeNull(); // sanity: nested before outdent

  // Re-select item2 (now inside the sub-list) and Shift+Tab it back out.
  const innerLi = outerLi.querySelector("ul")!.children[0]!;
  selectIn(innerLi, 1);
  fireTab(true); // Shift+Tab

  // DOM: back to a flat <ul><li>a</li><li>b</li></ul> -- item2 is now a
  // SIBLING of item1, and the now-childless sub-list is gone entirely (no
  // empty nested <ul> left behind).
  outerUl = root.querySelector("ul")!;
  expect(outerUl.children).toHaveLength(2);
  expect(outerUl.querySelectorAll("ul")).toHaveLength(0); // no nested <ul> survives
  expect(outerUl.children[0]!.textContent).toBe("a");
  expect(outerUl.children[1]!.textContent).toBe("b");
  expect(root.querySelectorAll("p")).toHaveLength(0); // still a list-item, not a paragraph

  // Model: item2's effective parent is now the TOP list (item1's own former
  // list marker), not a sub-list under item1.
  const item2Key = outerUl.children[1]!.getAttribute("data-z")!;
  const [item2Agent, item2CounterStr] = item2Key.split(":");
  const item2Id = pid(item2Agent!, Number(item2CounterStr));
  const d = handle.getDoc();
  const item2Info = effectiveInfo(d, item2Id);
  expect(item2Info.type).toBe("list-item");
  expect(item2Info.parent).not.toBe("root");

  const item1Key = outerUl.children[0]!.getAttribute("data-z")!;
  const [item1Agent, item1CounterStr] = item1Key.split(":");
  const item1Id = pid(item1Agent!, Number(item1CounterStr));
  const item1Info = effectiveInfo(d, item1Id);
  // item2 and item1 share the SAME effective parent list now (siblings).
  expect(item2Info.parent).toEqual(item1Info.parent);

  // Caret stays in item2 (still shows "b").
  const sel = window.getSelection()!;
  expect(outerUl.children[1]!.contains(sel.anchorNode)).toBe(true);
});

test("Shift+Tab on a lone top-level list-item outdents to a paragraph and removes the now-childless list", () => {
  handle = mount(root, oneBlockDoc("a"));
  const p = root.querySelector("p")!;
  selectIn(p, 1);
  handle.toggleList(); // "a" -> a ONE-item list

  expect(root.querySelectorAll("ul")).toHaveLength(1);
  expect(root.querySelectorAll("li")).toHaveLength(1);

  const li = root.querySelector("li")!;
  selectIn(li, 1);
  fireTab(true); // Shift+Tab

  // The list had exactly this one child -> the list marker is spliced out
  // entirely, leaving a single root <p>, same as toggleList's OFF path.
  expect(root.querySelectorAll("ul")).toHaveLength(0);
  expect(root.querySelectorAll("li")).toHaveLength(0);
  const ps = root.querySelectorAll("p");
  expect(ps).toHaveLength(1);
  expect(ps[0]!.textContent).toBe("a");

  const sel = window.getSelection()!;
  expect(ps[0]!.contains(sel.anchorNode)).toBe(true);
});

test("Round-trip: Tab then Shift+Tab on the same item restores the original flat list", () => {
  handle = mount(root, oneBlockDoc("a"));
  buildTwoItemList(); // item1 "a", item2 "b"

  const beforeMaterialize = materialize(handle.getDoc());

  let items = root.querySelectorAll("li");
  selectIn(items[1]!, 1);
  fireTab(); // nest item2 under item1

  items = root.querySelectorAll("li"); // re-query: item2 now lives inside the sub-list
  selectIn(items[1]!, 1);
  fireTab(true); // Shift+Tab -- outdent item2 back out

  // Structure identical to the original flat list.
  const outerUl = root.querySelector("ul")!;
  expect(root.querySelectorAll("ul")).toHaveLength(1); // exactly one <ul>, no nesting survives
  expect(outerUl.children).toHaveLength(2);
  expect(outerUl.children[0]!.tagName).toBe("LI");
  expect(outerUl.children[1]!.tagName).toBe("LI");
  expect(outerUl.children[0]!.textContent).toBe("a");
  expect(outerUl.children[1]!.textContent).toBe("b");
  expect(root.querySelectorAll("p")).toHaveLength(0);

  // Textual content round-trips exactly.
  expect(materialize(handle.getDoc())).toBe(beforeMaterialize);
});

test("Shift+Tab in a non-list paragraph bails", () => {
  handle = mount(root, oneBlockDoc("abc"));
  const p = root.querySelector("p")!;
  selectIn(p, 1);

  const docBefore = handle.getDoc();
  const bailedBefore = handle.bailed();

  fireTab(true); // Shift+Tab

  expect(handle.getDoc()).toBe(docBefore);
  expect(handle.bailed()).toBe(bailedBefore + 1);
  const sel = window.getSelection()!;
  expect(p.contains(sel.anchorNode)).toBe(true);
});

// Minor fix (folded in from the Task-1 review): the Tab branch used to fire
// on ANY Tab keydown regardless of modifiers (it only checked `key ===
// "tab"`), so a Ctrl+Tab (browser tab-switching) or Cmd+Tab (app-switching)
// would get preventDefault()'d and misrouted into indent/outdent. Only a
// PLAIN Tab/Shift+Tab (no Ctrl/Cmd/Alt) may be captured here.
test("Ctrl+Tab is NOT captured by the Tab branch -- not preventDefaulted, doc unchanged", () => {
  handle = mount(root, oneBlockDoc("a"));
  buildTwoItemList(); // item1 "a", item2 "b"

  const items = root.querySelectorAll("li");
  selectIn(items[1]!, 1); // caret in item2

  const docBefore = handle.getDoc();
  const bailedBefore = handle.bailed();

  const event = fireTab(false, { ctrlKey: true });

  expect(event.defaultPrevented).toBe(false);
  expect(handle.getDoc()).toBe(docBefore);
  expect(handle.bailed()).toBe(bailedBefore); // not even routed to the bail counter -- an ordinary un-handled key
  expect(root.querySelectorAll("ul")).toHaveLength(1);
  expect(root.querySelectorAll("li")).toHaveLength(2);
});
