// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { createSchema, defineBlock, doc, marker, materialize, docAtPath, pid, text, type Doc } from "@zettel/model";
import { cellKey, table, tableIsland, testSchema } from "@zettel/test-islands";
import { mount, type MountHandle } from "./mount.js";
import { defaultViews } from "./default-views.js";
import { view, type View } from "./islands/island-view.js";

// A table cell's content is read with the mount's schema, before and after an edit inside the
// cell. The cell holds a list inside a quote: the default schema allows that, `strict` does
// not, so under `strict` the list renders beside the quote.

const strict = createSchema({ name: "strict", version: 1, textBlock: "paragraph", use: [
  defineBlock("paragraph"), defineBlock("list", { text: false, contains: ["list-item"] }),
  defineBlock("list-item", { contains: ["paragraph"], defaultContainer: "list" }),
  defineBlock("blockquote", { contains: ["paragraph"] }), table.definition,
] });

const ISLAND = pid("t", 0), ROW0 = pid("r", 0), COL0 = pid("c", 0);
const CELL = cellKey(ROW0, COL0);

// One paragraph holding a 1x1 table; the cell holds blockquote > list > list-item "x".
const tableDoc = (): Doc => {
  const cell = doc(
    marker(pid("s", 0), "blockquote"),
    marker(pid("s", 1), "list", {}, pid("s", 0)),
    marker(pid("s", 2), "list-item", {}, pid("s", 1)),
    text(pid("s", 3), "x"),
  );
  return doc(marker(pid("p", 0), "paragraph"), tableIsland(ISLAND, [ROW0], [COL0], { [CELL]: cell }));
};

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const cellHost = (): HTMLElement => {
  const td = root.querySelector<HTMLElement>(`[data-z-slot="${ISLAND.peer}:${ISLAND.counter}|${CELL}"]`);
  if (!td) throw new Error("expected the cell host");
  return td;
};

// The tags of the blocks directly inside the cell, and whether the list sits in the quote.
const cellShape = (): { top: string[]; listInQuote: boolean } => {
  const td = cellHost();
  // A block directly inside the cell has no block ancestor within the cell.
  const top = Array.from(td.querySelectorAll("[data-z]"))
    .filter((el) => !td.contains(el.parentElement!.closest("[data-z]")))
    .map((el) => el.tagName.toLowerCase());
  return { top, listInQuote: td.querySelector("blockquote ul") !== null };
};

const typeInItem = (data: string): void => {
  const td = cellHost();
  const li = td.querySelector("li");
  const t = li?.firstChild;
  if (!t || t.nodeType !== Node.TEXT_NODE) throw new Error("expected a text node inside the cell's <li>");
  const range = document.createRange();
  range.setStart(t, (t as Text).data.length);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  td.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true }));
};

const slotText = (): string => materialize(docAtPath(handle!.getDoc(), [{ islandId: ISLAND, slotId: CELL }]));

test("under the test schema the cell's list renders inside its quote, before and after an edit", () => {
  handle = mount(root, tableDoc(), { views: [...defaultViews, table], schema: testSchema });
  expect(cellShape().listInQuote).toBe(true);
  typeInItem("y");
  expect(slotText()).toContain("xy");
  expect(cellShape().listInQuote).toBe(true);
});

test("under a custom schema the cell's list renders beside its quote, before and after an edit", () => {
  const tag = (name: string, tagName: string): View => view(strict.block(name)!, () => document.createElement(tagName));
  handle = mount(root, tableDoc(), { schema: strict, views: [table, tag("paragraph", "p"), tag("list", "ul"), tag("list-item", "li"), tag("blockquote", "blockquote")] });
  expect(cellShape()).toEqual({ top: ["blockquote", "ul"], listInQuote: false });
  typeInItem("y");
  expect(slotText()).toContain("xy");
  expect(cellShape()).toEqual({ top: ["blockquote", "ul"], listInQuote: false });
});
