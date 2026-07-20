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
});
