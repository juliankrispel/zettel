// @vitest-environment jsdom
// A mount holds one "selectionchange" listener on `document`, however many cells its tables have:
// a listener per cell binding made every edit that rebinds the cells cost the square of their
// count, since adding and removing a listener scans the ones the target already holds.
import { test, expect, vi, afterEach } from "vitest";
import { doc, marker, pid, type PositionId } from "@zettel/model";
import { tableIsland, addRow, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";
import { probe } from "./testing.js";

afterEach(() => { vi.restoreAllMocks(); });

test("a mounted table with 60 cells holds one document selectionchange listener, through an edit and until destroy", () => {
  // The listeners document holds: removing one it does not hold changes nothing.
  const live = new Set<EventListenerOrEventListenerObject>();
  const realAdd = document.addEventListener.bind(document), realRemove = document.removeEventListener.bind(document);
  vi.spyOn(document, "addEventListener").mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    if (type === "selectionchange") live.add(listener);
    realAdd(type, listener, options);
  });
  vi.spyOn(document, "removeEventListener").mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
    if (type === "selectionchange") live.delete(listener);
    realRemove(type, listener, options);
  });
  const held = (): number => live.size;
  const rows: PositionId[] = Array.from({ length: 20 }, (_, i) => pid("r", i));
  const island = pid("t", 0);
  const root = document.createElement("div");
  document.body.appendChild(root);
  const handle = mount(root, doc(marker(pid("p", 0), "paragraph"), tableIsland(island, rows, [pid("c", 0), pid("c", 1), pid("c", 2)])), {
    views: [...kit.views, ...builtinIslandsForTest], schema: testSchema,
  });
  // One handler per live binding, the root's and a cell's each: a destroyed cell's goes with it.
  const handlers = (): number => probe(handle).selectionHandlers();
  expect(root.querySelectorAll("td").length).toBe(60);
  expect(held()).toBe(1);
  expect(handlers()).toBe(61);
  handle.dispatch(addRow(island, pid("a", 10), rows[19]!));
  expect(root.querySelectorAll("td").length).toBe(63);
  expect(held()).toBe(1);
  expect(handlers()).toBe(64);
  handle.destroy();
  expect(held()).toBe(0);
  expect(handlers()).toBe(0);
  root.remove();
});
