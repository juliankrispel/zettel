// @vitest-environment jsdom
// A mount holds one "selectionchange" listener on `document`, however many cells its tables have:
// a listener per cell binding made every edit that rebinds the cells cost the square of their
// count, since adding and removing a listener scans the ones the target already holds.
import { test, expect, vi, afterEach } from "vitest";
import { doc, marker, pid, type PositionId } from "@zettel/model";
import { tableIsland, addRow, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";

afterEach(() => { vi.restoreAllMocks(); });

test.fails("a mounted table with 60 cells holds one document selectionchange listener, through an edit and until destroy", () => {
  const add = vi.spyOn(document, "addEventListener");
  const remove = vi.spyOn(document, "removeEventListener");
  const held = (): number =>
    add.mock.calls.filter(([type]) => type === "selectionchange").length - remove.mock.calls.filter(([type]) => type === "selectionchange").length;
  const rows: PositionId[] = Array.from({ length: 20 }, (_, i) => pid("r", i));
  const island = pid("t", 0);
  const root = document.createElement("div");
  document.body.appendChild(root);
  const handle = mount(root, doc(marker(pid("p", 0), "paragraph"), tableIsland(island, rows, [pid("c", 0), pid("c", 1), pid("c", 2)])), {
    views: [...kit.views, ...builtinIslandsForTest], schema: testSchema,
  });
  expect(root.querySelectorAll("td").length).toBe(60);
  expect(held()).toBe(1);
  handle.dispatch(addRow(island, pid("a", 10), rows[19]!));
  expect(root.querySelectorAll("td").length).toBe(63);
  expect(held()).toBe(1);
  handle.destroy();
  expect(held()).toBe(0);
  root.remove();
});
