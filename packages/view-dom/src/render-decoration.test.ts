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

test("a bold+decorated run renders <span class><strong>...</strong></span> -- the span is OUTSIDE the marks", () => {
  let d = decoDoc();
  d = applyOp(d, addMark(d, 1, 3, "bold", pid("base", 5), true)); // bold over "hi"
  const { root } = render(d, project(d, kwDeco));
  const p = root.children[0]!;
  expect(p.innerHTML).toBe('<span class="kw"><strong>hi</strong></span>');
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

// A decoration is ONE continuous span of paint (a gloss's dotted underline, a comment
// highlight), so a mark covering only PART of it must not chop it into pieces: the projection
// splits the decorated range into several runs at every mark-attr boundary (mergeInline only
// coalesces equal attrs), and re-wrapping each run in its own <span class> turned one gloss
// into three adjacent ones -- three underline segments, three hover targets. Exactly the bug
// the link mark's openAnchor coalescing already exists to prevent (see captureInline).
const wideDoc = () => doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "abcdefghij"));
const glossDeco: Decoration[] = [{ from: 1, to: 11, className: "gloss" }];

test("a mark over the MIDDLE of a decoration keeps ONE span, with the mark nested inside", () => {
  let d = wideDoc();
  d = applyOp(d, addMark(d, 4, 7, "bold", pid("base", 50), true)); // bold "def"
  const { root } = render(d, project(d, glossDeco));
  expect(root.children[0]!.innerHTML).toBe('<span class="gloss">abc<strong>def</strong>ghij</span>');
});

test("a mark over a PREFIX of a decoration keeps ONE span", () => {
  let d = wideDoc();
  d = applyOp(d, addMark(d, 1, 5, "bold", pid("base", 50), true)); // bold "abcd"
  const { root } = render(d, project(d, glossDeco));
  expect(root.children[0]!.innerHTML).toBe('<span class="gloss"><strong>abcd</strong>efghij</span>');
});

test("ADJACENT DIFFERENT classes stay separate spans -- coalescing is by class VALUE, never blind", () => {
  const d = wideDoc();
  const twoDecos: Decoration[] = [
    { from: 1, to: 6, className: "gloss" },
    { from: 6, to: 11, className: "xref" },
  ];
  const { root } = render(d, project(d, twoDecos));
  expect(root.children[0]!.innerHTML).toBe('<span class="gloss">abcde</span><span class="xref">fghij</span>');
});

test("a partially-marked decoration inside a link: one <a>, one span, the mark innermost", () => {
  let d = wideDoc();
  d = applyOp(d, addMark(d, 1, 11, "link", pid("base", 50), "https://example.com"));
  d = applyOp(d, addMark(d, 4, 7, "bold", pid("base", 60), true));
  const { root } = render(d, project(d, glossDeco));
  expect(root.children[0]!.innerHTML).toBe(
    '<a href="https://example.com"><span class="gloss">abc<strong>def</strong>ghij</span></a>',
  );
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
