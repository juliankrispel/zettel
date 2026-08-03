// @vitest-environment jsdom
// M2.5 Task 3 — the vocabulary reaches the view: the `ordered-list` and `code` BLOCK types,
// and the `code` MARK. Companion to render.heading-2.test.ts, which is the precedent this
// file follows for adding a block type (tight blockTag pin + a mounted tag assertion).
import { test, expect } from "vitest";
import { doc, marker, text, pid, applyOp, addMark } from "@zettel/model";
import { project } from "@zettel/projection";
import { mount } from "./mount.js";
import { render, blockTag } from "./render.js";

test("blockTag maps the two new block types: ordered-list -> ol, code -> pre", () => {
  expect(blockTag("ordered-list")).toBe("ol");
  expect(blockTag("code")).toBe("pre");
});

test("an ordered-list block mounts as <ol>, not the <p> fallback", () => {
  const d = doc(
    marker(pid("a", 0), "ordered-list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)),
    text(pid("a", 2), "first"),
  );
  const root = document.createElement("div");
  document.body.appendChild(root);
  const h = mount(root, d, { agent: "v" });
  try {
    expect(root.querySelectorAll("ol").length).toBe(1);
    expect(root.querySelectorAll("ul").length).toBe(0);
    const li = root.querySelector("ol > li");
    expect(li).not.toBeNull();
    expect(li!.textContent).toBe("first");
  } finally {
    h.destroy();
    root.remove();
  }
});

test("a checked list item renders a checkbox before its text", () => {
  let d = doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)),
    text(pid("a", 2), "done"),
  );
  d = applyOp(d, addMark(d, 1, 2, "checked", pid("m", 1), true));
  const { root, map } = render(d, project(d));
  const li = root.querySelector("li")!;
  const box = li.querySelector<HTMLInputElement>('input[type="checkbox"][data-z-task-checkbox="true"]')!;
  expect(box).not.toBeNull();
  expect(li.classList.contains("z-task-list-item")).toBe(true);
  expect(box.checked).toBe(true);
  expect(li.textContent).toBe("done");
  expect(map.blocks.get(li)!.inlines).toHaveLength(1);
  expect(map.blocks.get(li)!.inlines[0]!.len).toBe(4);
});

test("a code block mounts as <pre> and keeps its interior newlines (shape A)", () => {
  // Task 0 answered shape A: a text run may hold "\n", so a fence is ONE block whose
  // body carries its own newlines — not a container of per-line children.
  const d = doc(marker(pid("a", 0), "code", { lang: "ts" }), text(pid("a", 1), "a\nb"));
  const root = document.createElement("div");
  document.body.appendChild(root);
  const h = mount(root, d, { agent: "v" });
  try {
    expect(root.querySelectorAll("pre").length).toBe(1);
    expect(root.querySelectorAll("p").length).toBe(0);
    expect(root.querySelector("pre")!.textContent).toBe("a\nb");
  } finally {
    h.destroy();
    root.remove();
  }
});

test("G-1 (render half): a code-marked run's interior is LITERAL — ** renders verbatim inside <code>", () => {
  // The code span's whole point: nothing formats inside it. The view must show the
  // asterisks as characters and must not manufacture emphasis from them.
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "**bold**"));
  d = applyOp(d, addMark(d, 1, 9, "code", pid("base", 5), true)); // the whole run
  const { root } = render(d, project(d));
  const p = root.children[0]!;
  expect(p.querySelectorAll("strong").length).toBe(0);
  expect(p.querySelectorAll("em").length).toBe(0);
  const code = p.querySelector("code");
  expect(code).not.toBeNull();
  expect(code!.textContent).toBe("**bold**");
});

test("code nests INNERMOST: a run that is bold and code renders <strong><code>", () => {
  // MARK_TAGS order is load-bearing — strong wraps em wraps code.
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "x"));
  d = applyOp(d, addMark(d, 1, 2, "bold", pid("base", 5), true));
  d = applyOp(d, addMark(d, 1, 2, "code", pid("base", 6), true));
  const { root } = render(d, project(d));
  const p = root.children[0]!;
  expect(p.childNodes).toHaveLength(1);
  const strong = p.childNodes[0] as HTMLElement;
  expect(strong.tagName).toBe("STRONG");
  expect(strong.childNodes).toHaveLength(1);
  const code = strong.childNodes[0] as HTMLElement;
  expect(code.tagName).toBe("CODE");
  expect(code.textContent).toBe("x");
});

test("code nests inside em too: italic + code renders <em><code>", () => {
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "y"));
  d = applyOp(d, addMark(d, 1, 2, "italic", pid("base", 5), true));
  d = applyOp(d, addMark(d, 1, 2, "code", pid("base", 6), true));
  const { root } = render(d, project(d));
  const em = root.children[0]!.childNodes[0] as HTMLElement;
  expect(em.tagName).toBe("EM");
  expect((em.childNodes[0] as HTMLElement).tagName).toBe("CODE");
});

test("a leaf block whose text ENDS with a newline gets a trailing <br>, so the last line exists", () => {
  // Found in real Chromium (M2.5 Task 10), not reasoning: pressing Enter at the end of a
  // fence inserted the "\n" correctly and then the next characters landed BEFORE it —
  // "one\n" + "two" came out as "onetwo\n". A trailing newline in a `white-space: pre-wrap`
  // block paints no line box, so there is no position after it for a caret to occupy, and
  // Blink snaps the caret back in front of the newline. The <br> gives that last line a box.
  // Same mechanism as the empty-block filler directly above it in render.ts, one case wider.
  const d = doc(marker(pid("a", 0), "code"), text(pid("a", 1), "one\n"));
  const { root } = render(d, project(d));
  const pre = root.children[0]!;
  expect(pre.tagName).toBe("PRE");
  expect(pre.querySelector("br")).not.toBeNull();
  expect(pre.textContent).toBe("one\n"); // the filler adds no text
});

test("a block NOT ending in a newline gets no filler", () => {
  const d = doc(marker(pid("a", 0), "code"), text(pid("a", 1), "one\ntwo"));
  const { root } = render(d, project(d));
  expect(root.children[0]!.querySelector("br")).toBeNull();
});

test("the trailing-newline filler leaves the offset map alone", () => {
  // The caret maps through TEXT nodes; a filler that got counted would shift every
  // offset after it and move the bug rather than fix it.
  const d = doc(marker(pid("a", 0), "code"), text(pid("a", 1), "x\n"));
  const { root, map } = render(d, project(d));
  const entry = map.blocks.get(root.children[0] as HTMLElement)!;
  expect(entry.inlines).toHaveLength(1);
  expect(entry.inlines[0]!.len).toBe(2);
  expect(entry.inlines[0]!.node.nodeType).toBe(Node.TEXT_NODE);
});
