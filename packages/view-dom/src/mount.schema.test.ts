// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { createSchema, defineBlock, doc, marker, pid, text, type Doc } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";

// The mount renders the nesting its schema allows. Under the default schema a blockquote holds a
// paragraph; under `headingsOnly` it holds only headings, so the same paragraph reads at root.

const headingsOnly = createSchema({
  name: "headings-only", version: 1, textBlock: "paragraph",
  use: [defineBlock("paragraph"), defineBlock("heading"), defineBlock("blockquote", { contains: ["heading"] })],
});

const A = pid("a", 0), P = pid("p", 0), H = pid("h", 0);
// blockquote > [paragraph "para", heading "head"]
const fixture = (): Doc => doc(
  marker(A, "blockquote"), marker(P, "paragraph", {}, A), text(pid("p", 1), "para"),
  marker(H, "heading", {}, A), text(pid("h", 1), "head"),
);

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

// The tags of the blocks that sit inside no other block.
const topLevelTags = (): string[] => Array.from(root.querySelectorAll("[data-z]"))
  .filter((el) => el.parentElement!.closest("[data-z]") === null)
  .map((el) => el.tagName.toLowerCase());

test("under the default schema the paragraph renders inside the blockquote", () => {
  handle = mount(root, fixture());
  expect(root.querySelector("blockquote p")?.textContent).toBe("para");
  expect(topLevelTags()).toEqual(["blockquote"]);
});

test("under a custom schema the paragraph the blockquote cannot hold renders at root", () => {
  handle = mount(root, fixture(), { schema: headingsOnly });
  expect(root.querySelector("blockquote p")).toBeNull();
  expect(root.querySelector("blockquote h1")?.textContent).toBe("head");
  expect(topLevelTags()).toEqual(["blockquote", "p"]);
});
