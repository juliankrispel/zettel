// @vitest-environment jsdom
// Mod-k at a caret inside a link acts on the whole link around the caret: a new URL relinks it, an
// empty answer removes it, and the caret stays where it was.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, applyOp, attributesAt, type Doc } from "@zettel/model";
import type { MountHandle } from "@zettel/view-dom";
import { addMark, mount } from "@zettel/test-islands/bound";
import { promptLink } from "./index.js";

const BLOCK = pid("a", 0);
let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

// "go here now": "here" (block offsets 3..7) links to https://a.
const linked = (): Doc => {
  const d = doc(marker(BLOCK, "paragraph"), text(pid("a", 1), "go here now"));
  return applyOp(d, addMark(d, 4, 8, "link", pid("m", 1), "https://a"));
};
// The link value at each block offset of the one block.
const links = (): (string | undefined)[] => Array.from({ length: 11 }, (_, i) => attributesAt(handle!.getDoc(), 1 + i)["link"] as string | undefined);
const caretAt = (d: Doc, offset: number): void => {
  handle = mount(root, d, { keys: [] });
  handle.select({ anchor: { block: BLOCK, offset } });
};
const caret = (): { block: string; offset: number } | null => {
  const s = handle!.state()?.selection;
  return s?.kind === "cursor" ? { block: `${s.block.id.peer}:${s.block.id.counter}`, offset: s.offset } : null;
};
const u = undefined;

for (const [where, offset] of [["just inside its start", 4], ["in its middle", 5], ["just inside its end", 6]] as const) {
  test(`a caret ${where}: Mod-k shows the URL, and a new one relinks the whole link`, () => {
    caretAt(linked(), offset);
    const seen: (string | undefined)[] = [];
    expect(handle!.run(promptLink((current) => (seen.push(current), "https://b")))).toBe(true);
    expect(seen).toEqual(["https://a"]);
    expect(links()).toEqual([u, u, u, "https://b", "https://b", "https://b", "https://b", u, u, u, u]);
    expect(caret()).toEqual({ block: "a:0", offset });
  });

  test(`a caret ${where}: an empty answer removes the whole link`, () => {
    caretAt(linked(), offset);
    handle!.run(promptLink(() => ""));
    expect(links()).toEqual(Array.from({ length: 11 }, () => u));
    expect(caret()).toEqual({ block: "a:0", offset });
  });
}

// The kit's link does not expand: text typed at either edge of a link is not linked, so a caret
// there is not in the link, and Mod-k does nothing, as at any caret outside a link.
for (const [where, offset] of [["at its start", 3], ["just after its end", 7]] as const) {
  test(`a caret ${where} is not in the link: Mod-k asks nothing and changes nothing`, () => {
    caretAt(linked(), offset);
    let asked = false;
    handle!.run(promptLink(() => { asked = true; return "https://b"; }));
    expect(asked).toBe(false);
    expect(links()).toEqual([u, u, u, "https://a", "https://a", "https://a", "https://a", u, u, u, u]);
  });
}

test("bold inside a link stays when the link is relinked or removed", () => {
  const d = linked();
  caretAt(applyOp(d, addMark(d, 5, 7, "bold", pid("m", 2), true)), 5);
  handle!.run(promptLink(() => "https://b"));
  const bold = (): unknown[] => [4, 5, 6, 7].map((i) => attributesAt(handle!.getDoc(), i)["bold"]);
  expect(bold()).toEqual([u, true, true, u]);
  expect(links()[3]).toBe("https://b");
  handle!.run(promptLink(() => ""));
  expect(bold()).toEqual([u, true, true, u]);
  expect(links()[4]).toBe(u);
});

test("of two adjacent links, only the one under the caret changes", () => {
  // "aaabbb": aaa links to x, bbb to y.
  let d = doc(marker(BLOCK, "paragraph"), text(pid("a", 1), "aaabbb"));
  d = applyOp(d, addMark(d, 1, 4, "link", pid("m", 1), "https://x"));
  d = applyOp(d, addMark(d, 4, 7, "link", pid("m", 2), "https://y"));
  const six = (): unknown[] => Array.from({ length: 6 }, (_, i) => attributesAt(handle!.getDoc(), 1 + i)["link"]);
  caretAt(d, 1);
  handle!.run(promptLink(() => "https://z"));
  expect(six()).toEqual(["https://z", "https://z", "https://z", "https://y", "https://y", "https://y"]);
  handle!.destroy();
  caretAt(d, 4);
  handle!.run(promptLink(() => ""));
  expect(six()).toEqual(["https://x", "https://x", "https://x", u, u, u]);
});
