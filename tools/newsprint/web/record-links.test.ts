// @vitest-environment jsdom
// tools/newsprint/web/record-links.test.ts
import { expect, test } from "vitest";
import { doc, island, marker, text, pid } from "@zettel/model";
import { project } from "@zettel/projection";
import { render } from "@zettel/view-dom";
import { shelve } from "../../zettel-cli/src/shelf-names.ts";
import { recordLinkDecorations } from "./record-links.ts";
import { mountConversation } from "./boot.ts";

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

// THE WIRING GATE (Task 8, closing Task 7's carried gap -- distinct from Task 9's own "GATE 4",
// which proves this against the real record; this one proves the seam in isolation). Everything
// above proves `recordLinkDecorations` composed with `project`/`render` directly. Neither proves
// the seam `main.ts` actually uses -- `boot.ts`'s `mountConversation`, which folds
// `recordLinkDecorations` into `createEditor`'s own `decorations` option (boot.ts:160-164) and
// mounts through `@zettel/editor` + view-dom, not through a bare `render()` call. Before this
// task nothing supplied `mountConversation` a shelf at all, so this is the first assertion that
// a shelf REACHING the real mount produces decorated links in the resulting DOM.
test("the wiring: a shelf reaching mountConversation produces decorated links in the mounted DOM", () => {
  const seed = doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "see [[margin]]"));
  const editorHost = document.createElement("div");
  document.body.append(editorHost);
  const editor = mountConversation({ agent: "julian", doc: seed, editorHost, shelf });
  try {
    const span = editorHost.querySelector(".record-link");
    expect(span).not.toBeNull();
    expect(span!.textContent).toBe("[[margin]]");
  } finally {
    editor.destroy();
    editorHost.remove();
  }
});

// The negative arm that makes the positive one mean something: omitting `shelf` (main.ts's
// state before this task, and its state today whenever `GET /` has failed) must mount PLAIN
// `[[margin]]` text -- no decoration guessed, no dangling treatment assumed.
test("the wiring negative: mountConversation with no shelf mounts plain [[name]] text, undecorated", () => {
  const seed = doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "see [[margin]]"));
  const editorHost = document.createElement("div");
  document.body.append(editorHost);
  const editor = mountConversation({ agent: "julian", doc: seed, editorHost });
  try {
    expect(editorHost.querySelector(".record-link")).toBeNull();
    expect(editorHost.textContent).toContain("[[margin]]");
  } finally {
    editor.destroy();
    editorHost.remove();
  }
});
