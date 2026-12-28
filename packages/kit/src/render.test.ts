// @vitest-environment jsdom
// How the kit's views draw: heading, details, underline and strikethrough, and links (through
// `safeHref`). Core's render mechanism is in packages/view-dom/src/render.test.ts.
import { expect, test } from "vitest";
import { doc, marker, text, pid, applyOp } from "@zettel/model";
import { addMark, project, render } from "@zettel/test-islands/bound";
import { safeHref } from "./index.js";

test("renders a heading marker as h1", () => {
  const d = doc(marker(pid("base", 0), "heading"), text(pid("base", 1), "Title"));
  const { root } = render(project(d));
  const h = root.children[0]!;
  expect(h.tagName).toBe("H1");
  expect(h.textContent).toBe("Title");
});

test("renders an editable details block as a non-native disclosure with its own text in its summary host", () => {
  const details = pid("base", 0);
  const d = doc(
    marker(details, "details"), text(pid("base", 1), "Why it matters"),
    marker(pid("base", 20), "paragraph", {}, details), text(pid("base", 21), "Hidden body"),
  );
  const { root, map } = render(project(d));
  const disclosure = root.querySelector<HTMLElement>("[data-z-details]")!;
  const summary = disclosure.querySelector(":scope > [data-z-details-summary]")!;
  const toggle = disclosure.querySelector(":scope > [data-z-details-toggle]")!;

  expect(disclosure.tagName).toBe("DIV");
  expect(disclosure.hasAttribute("data-open")).toBe(false);
  expect(summary.textContent).toBe("Why it matters");
  expect(summary.getAttribute("data-z-text")).toBe("true");
  expect(toggle.getAttribute("aria-label")).toBe("Expand details");
  expect(disclosure.querySelector(":scope > p")?.textContent).toBe("Hidden body");
  expect([map.blocks.get(disclosure)!.inlines[0]!.node === summary.firstChild, summary.nextElementSibling === toggle]).toEqual([true, true]);
});

test("renders underline and strikethrough as live semantic <u>/<s> wrappers", () => {
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "us"));
  d = applyOp(d, addMark(d, 1, 2, "underline", pid("base", 5), true));
  d = applyOp(d, addMark(d, 2, 3, "strikethrough", pid("base", 6), true));
  const { root } = render(project(d));
  const p = root.children[0]!;

  expect(p.innerHTML).toBe("<u>u</u><s>s</s>");
  expect(p.querySelector("del"), "strikethrough is presentation, not a record deletion").toBeNull();
});

test("safeHref allows http/https/mailto/relative, blocks script/data schemes", () => {
  expect(safeHref("https://example.com")).toBe("https://example.com");
  expect(safeHref("http://x")).toBe("http://x");
  expect(safeHref("mailto:a@b.c")).toBe("mailto:a@b.c");
  expect(safeHref("/rel/path")).toBe("/rel/path");
  expect(safeHref("#frag")).toBe("#frag");
  expect(safeHref("javascript:alert(1)")).toBeUndefined();
  expect(safeHref("JavaScript:alert(1)")).toBeUndefined(); // case
  expect(safeHref("java\tscript:alert(1)")).toBeUndefined(); // control-char obfuscation
  expect(safeHref("  javascript:alert(1)")).toBeUndefined(); // leading whitespace
  expect(safeHref("data:text/html,<script>")).toBeUndefined();
  expect(safeHref("vbscript:msgbox")).toBeUndefined();
  expect(safeHref("")).toBeUndefined();
  expect(safeHref(42)).toBeUndefined(); // non-string
});

test("renders a link mark as a sanitized <a href> wrapping the linked text", () => {
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "abc"));
  // offsets: marker@0, a@1, b@2, c@3 (text spans 1..4); link "bc" (offsets 2..4)
  d = applyOp(d, addMark(d, 2, 4, "link", pid("base", 5), "https://x"));
  const { root } = render(project(d));
  const p = root.children[0]!;
  expect(p.textContent).toBe("abc");
  expect(p.childNodes).toHaveLength(2);
  const [n0, n1] = Array.from(p.childNodes) as [Node, HTMLElement];
  expect(n0.nodeType).toBe(Node.TEXT_NODE);
  expect(n0.textContent).toBe("a");
  expect(n1.tagName).toBe("A");
  expect(n1.getAttribute("href")).toBe("https://x");
  expect(n1.textContent).toBe("bc");
});

test("a javascript: link renders <a> with NO href attribute but the text is still present", () => {
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  d = applyOp(d, addMark(d, 1, 3, "link", pid("base", 5), "javascript:alert(1)"));
  const { root } = render(project(d));
  const p = root.children[0]!;
  const a = p.childNodes[0] as HTMLElement;
  expect(a.tagName).toBe("A");
  expect(a.hasAttribute("href")).toBe(false);
  expect(a.textContent).toBe("hi");
});
