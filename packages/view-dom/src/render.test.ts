// @vitest-environment jsdom
import { expect, test } from "vitest";
import { doc, marker, text, pid } from "@zettel/model";
import { project } from "@zettel/projection";
import { render, blockTag } from "./render.js";

test("renders a paragraph block with text content", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  const { root } = render(d, project(d));
  expect(root.children).toHaveLength(1);
  const p = root.children[0]!;
  expect(p.tagName).toBe("P");
  expect(p.getAttribute("data-z")).toBe("base:0");
  expect(p.textContent).toBe("hi");
});

test("renders a heading marker as h1", () => {
  const d = doc(marker(pid("base", 0), "heading"), text(pid("base", 1), "Title"));
  const { root } = render(d, project(d));
  const h = root.children[0]!;
  expect(h.tagName).toBe("H1");
  expect(h.textContent).toBe("Title");
});

test("renders an empty block with a <br> filler", () => {
  const d = doc(marker(pid("base", 0), "paragraph"));
  const { root } = render(d, project(d));
  const p = root.children[0]!;
  expect(p.tagName).toBe("P");
  expect(p.getAttribute("data-z")).toBe("base:0");
  expect(p.innerHTML).toBe("<br>");
});

test("renders a two-block doc as sibling block elements in order", () => {
  const d = doc(
    marker(pid("base", 0), "paragraph"), text(pid("base", 1), "one"),
    marker(pid("base", 3), "heading"), text(pid("base", 4), "two"),
  );
  const { root } = render(d, project(d));
  expect(root.children).toHaveLength(2);
  expect(root.children[0]!.tagName).toBe("P");
  expect(root.children[0]!.textContent).toBe("one");
  expect(root.children[1]!.tagName).toBe("H1");
  expect(root.children[1]!.textContent).toBe("two");
});

test("blockTag maps known block types and falls back to p", () => {
  expect(blockTag("paragraph")).toBe("p");
  expect(blockTag("heading")).toBe("h1");
  expect(blockTag("list-item")).toBe("li");
  expect(blockTag("blockquote")).toBe("blockquote");
  expect(blockTag("list")).toBe("ul");
  expect(blockTag("unknown-type")).toBe("p");
});

test("render root is a contenteditable div", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  const { root } = render(d, project(d));
  expect(root.tagName).toBe("DIV");
  expect(root.getAttribute("contenteditable")).toBe("true");
});

test("OffsetMap records marker id and ordered inline (node,len) per block", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  const { root, map } = render(d, project(d));
  const p = root.children[0]!;
  const entry = map.blocks.get(p as HTMLElement);
  expect(entry).toBeDefined();
  expect(entry!.markerId).toEqual(pid("base", 0));
  expect(entry!.inlines).toHaveLength(1);
  expect(entry!.inlines[0]!.len).toBe(2);
  expect(entry!.inlines[0]!.node.textContent).toBe("hi");
  // Load-bearing: the mapped node must be the SAME node instance as the actual
  // DOM text node in the tree, not merely one with equal textContent.
  expect(entry!.inlines[0]!.node).toBe(p.childNodes[0]);
});

test("a container block (empty own-text, non-empty children) gets no <br> filler, and children come first", () => {
  // list(L) > item(I1)"a", item(I2)"b" -- the list marker itself has no own inline
  // text but does have children, so it must NOT get a caret-filler <br>.
  const d = doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "a"),
    marker(pid("a", 3), "list-item", {}, pid("a", 0)), text(pid("a", 4), "b"),
  );
  const { root, map } = render(d, project(d));
  expect(root.children).toHaveLength(1);
  const list = root.children[0]!;
  expect(list.tagName).toBe("UL");
  expect(list.getAttribute("data-z")).toBe("a:0");

  // No stray <br> anywhere inside the container.
  expect(list.querySelector("br")).toBeNull();

  // First child element must be the first list-item, not a <br>.
  expect(list.children).toHaveLength(2);
  expect(list.children[0]!.tagName).toBe("LI");
  expect(list.children[0]!.textContent).toBe("a");
  expect(list.children[1]!.tagName).toBe("LI");
  expect(list.children[1]!.textContent).toBe("b");

  // Child blocks are present and mapped in the OffsetMap.
  expect(map.blocks.get(list.children[0] as HTMLElement)).toBeDefined();
  expect(map.blocks.get(list.children[1] as HTMLElement)).toBeDefined();
  expect(map.blocks.get(list.children[0] as HTMLElement)!.markerId).toEqual(pid("a", 1));
  expect(map.blocks.get(list.children[1] as HTMLElement)!.markerId).toEqual(pid("a", 3));
});
