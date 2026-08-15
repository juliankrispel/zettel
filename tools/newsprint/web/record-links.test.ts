// @vitest-environment jsdom
// tools/newsprint/web/record-links.test.ts
import { expect, test } from "vitest";
import { doc, island, marker, text, pid } from "@zettel/model";
import { project } from "@zettel/projection";
import { render } from "@zettel/view-dom";
import { shelve } from "../../zettel-cli/src/shelf-names.ts";
import { recordLinkDecorations } from "./record-links.ts";

const shelf = shelve(["/r/margin.zettel", "/r/left/dup.zettel", "/r/right/dup.zettel"]);
const bodyOf = (d: ReturnType<typeof doc>) => {
  const { root } = render(d, project(d, [...recordLinkDecorations(d, shelf)]));
  return (root.children[0] as HTMLElement).innerHTML;
};

test("GATE 2: a resolving link renders as a link, and NOT with the dangling treatment", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "see [[margin]]"));
  const html = bodyOf(d);
  expect(html).toContain('class="record-link"');
  expect(html).not.toContain("record-link-dangling");
});

test("GATE 2: a dangling link renders visibly as dangling, never as plain text", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "see [[nowhere]]"));
  const html = bodyOf(d);
  expect(html).toContain('class="record-link-dangling"');
  // The negative arm that matters: it must not fall through to undecorated prose.
  expect(html).not.toBe("see [[nowhere]]");
});

test("GATE 3: an ambiguous link renders as ambiguous and picks nothing", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "see [[dup]]"));
  const html = bodyOf(d);
  expect(html).toContain('class="record-link-ambiguous"');
  expect(html).not.toContain('class="record-link"');
});

test("the decoration wraps exactly the brackets, name included", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "see [[margin]] x"));
  expect(bodyOf(d)).toBe('see <span class="record-link">[[margin]]</span> x');
});

// Real record, no shelf available (e.g. before boot fetches roots): a null shelf must yield no
// decorations at all — never a guessed "dangling".
test("a null shelf yields no decorations", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "see [[margin]]"));
  expect(recordLinkDecorations(d, null)).toEqual([]);
});

// Build the fixture with the SAME island helper the view-dom mount tests use — an island first,
// then text, so display and record offsets diverge (the island shows as one glyph but occupies
// only one record position, vs. two display code units).
const docWithIslandThenText = (s: string) =>
  doc(
    marker(pid("base", 0), "paragraph"),
    island(pid("isl", 0), "mystery", {}, {}),
    text(pid("base", 1), s),
  );

// THE OBJECT AXIS, at the rendering level. With an island before the link, display and record
// offsets diverge; a provider that emits display offsets highlights the wrong characters here
// and the right ones in every test above.
test("GATE 2 (object axis): a link after an inline object is decorated on the brackets, not beside them", () => {
  const d = docWithIslandThenText("see [[margin]] x"); // island first, then this text
  const { root } = render(d, project(d, [...recordLinkDecorations(d, shelf)]));
  const span = (root.children[0] as HTMLElement).querySelector(".record-link");
  expect(span).not.toBeNull();
  expect(span!.textContent).toBe("[[margin]]");
});
