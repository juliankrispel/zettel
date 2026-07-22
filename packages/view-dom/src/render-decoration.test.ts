// @vitest-environment jsdom
import { expect, test } from "vitest";
import { doc, marker, text, pid, applyOp, addMark } from "@zettel/model";
import { project } from "@zettel/projection";
import type { Decoration } from "@zettel/projection";
import { render } from "./render.js";

// offsets: marker@0, text spans 1..3 ("hi")
const decoDoc = () => doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
const kwDeco: Decoration[] = [{ from: 1, to: 3, className: "kw" }];

test("a TextNode with a class decoration renders wrapped in an innermost <span class>", () => {
  const d = decoDoc();
  const { root } = render(d, project(d, kwDeco));
  const p = root.children[0]!;
  expect(p.innerHTML).toBe('<span class="kw">hi</span>');
});

test("a bold+decorated run renders <strong><span class>...</span></strong> -- span is innermost, marks stay outside", () => {
  let d = decoDoc();
  d = applyOp(d, addMark(d, 1, 3, "bold", pid("base", 5), true)); // bold over "hi"
  const { root } = render(d, project(d, kwDeco));
  const p = root.children[0]!;
  expect(p.innerHTML).toBe('<strong><span class="kw">hi</span></strong>');
});

test("OffsetMap invariance: the recorded node is still the TEXT node (the span's child), same shape as the undecorated case", () => {
  const dPlain = decoDoc();
  const { root: rootPlain, map: mapPlain } = render(dPlain, project(dPlain));
  const pPlain = rootPlain.children[0]!;
  const entryPlain = mapPlain.blocks.get(pPlain as HTMLElement)!;

  const dDecorated = decoDoc();
  const { root, map } = render(dDecorated, project(dDecorated, kwDeco));
  const p = root.children[0]!;
  const entry = map.blocks.get(p as HTMLElement)!;

  // Same structure/length as the undecorated case.
  expect(entry.inlines).toHaveLength(entryPlain.inlines.length);
  expect(entry.inlines[0]!.len).toBe(entryPlain.inlines[0]!.len);

  // The recorded reference is a Text node...
  const recorded = entry.inlines[0]!.node;
  expect(recorded.nodeType).toBe(Node.TEXT_NODE);
  expect(recorded.textContent).toBe("hi");

  // ...and it is exactly the span's text child, NOT the span itself.
  const span = p.firstChild as HTMLElement;
  expect(span.tagName).toBe("SPAN");
  expect(span.firstChild).toBe(recorded);
  expect(recorded).not.toBe(span);
});

test("no <span> when there is no decoration covering the run", () => {
  const d = decoDoc();
  const { root } = render(d, project(d));
  expect(root.children[0]!.innerHTML).toBe("hi");
});

test("no <span> when the decoration's class is empty", () => {
  const d = decoDoc();
  const emptyDeco: Decoration[] = [{ from: 1, to: 3, className: "" }];
  const { root } = render(d, project(d, emptyDeco));
  expect(root.children[0]!.innerHTML).toBe("hi");
});

test("a link+decoration renders the anchor OUTERMOST, with the span innermost inside it", () => {
  let d = decoDoc();
  d = applyOp(d, addMark(d, 1, 3, "link", pid("base", 5), "https://example.com")); // link over "hi"
  const { root } = render(d, project(d, kwDeco));
  const p = root.children[0]!;
  const a = p.firstChild as HTMLAnchorElement;
  expect(a.tagName).toBe("A");
  expect(a.getAttribute("href")).toBe("https://example.com");
  expect(a.innerHTML).toBe('<span class="kw">hi</span>');
});
