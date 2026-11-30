// @vitest-environment jsdom
// `blockInsertionOps` trial-applies two ops before it hands them back: the table branch turns a
// non-paragraph host into a paragraph and checks the turn took, and the details branch deletes the
// empty host and checks the delete took. The engine stamps the real commit at its next clock, so
// the trials must resolve at that clock too. Here the host's registers were written THROUGH the
// engine (each commit stamped at one above the document), so a trial at clock 0 loses to them and
// the insertion is refused even though the commit itself would win.
import { expect, test } from "vitest";
import { createAllocator, doc, highClock, isDeleted, marker, pid, readingOf, spliceAt, text, turnInto } from "@zettel/model";
import { blockInsertionOps, insertionSiteAt } from "./block-insertion.js";
import { createEditor } from "./index.js";

const H = pid("seed", 2);
const seed = () => doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "x"), marker(H, "paragraph"));
const at = (from: number) => ({ from, to: from, path: [] });

const mounted = () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const editor = createEditor({ peer: "user", doc: seed() });
  editor.mount(el);
  return { editor, el };
};

test("a table inserts into an empty block that was turned into a heading through the engine", () => {
  const { editor, el } = mounted();
  editor.dispatchRoot(turnInto(editor.doc, H, "heading", pid("user", 900)));
  expect(readingOf(editor.doc).blockInfo(H)?.type).toBe("heading");
  expect(highClock(editor.doc)).toBeGreaterThan(0);
  const site = insertionSiteAt(editor.doc, at(3));
  expect(site?.kinds).toContain("table");
  if (site === null) throw new Error("no site");
  const built = blockInsertionOps(editor.doc, createAllocator("b", 1), "table", site, highClock(editor.doc) + 1);
  expect(built).not.toBeNull();
  editor.dispatchRoot(built!.ops);
  expect(readingOf(editor.doc).blockInfo(H)?.type).toBe("paragraph");
  expect([...editor.doc.store.runs()].filter((r) => !r.deleted && r.kind === "island")
    .map((r) => r.kind === "island" ? r.islandType : null)).toEqual(["table"]);
  el.remove();
});

test("inserting a table and focusing its first cell is one undo unit", () => {
  const { editor, el } = mounted();
  const site = insertionSiteAt(editor.doc, at(3));
  if (site === null) throw new Error("no site");
  const built = blockInsertionOps(editor.doc, createAllocator("b", 1), "table", site, highClock(editor.doc) + 1)!;
  editor.dispatchRoot(built.ops);
  el.querySelector(`[data-z-slot="${built.focus!.slot}"]`)!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  expect(el.querySelectorAll("table")).toHaveLength(1);
  editor.undo();
  expect(el.querySelector("table")).toBeNull();
  expect([...editor.doc.store.runs()].filter((r) => !r.deleted && r.kind === "island")).toEqual([]);
  el.remove();
});

test("insert table, focus the second cell, one undo removes the table", () => {
  const { editor, el } = mounted();
  const site = insertionSiteAt(editor.doc, at(3));
  if (site === null) throw new Error("no site");
  editor.dispatchRoot(blockInsertionOps(editor.doc, createAllocator("b", 1), "table", site, highClock(editor.doc) + 1)!.ops);
  el.querySelectorAll("[data-z-slot]")[1]!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  editor.undo();
  expect(el.querySelector("table")).toBeNull();
  expect([...editor.doc.store.runs()].filter((r) => !r.deleted && r.kind === "island")).toEqual([]);
  el.remove();
});

test("details inserts in place of an empty block that was deleted and undone through the engine", () => {
  const { editor, el } = mounted();
  editor.dispatchRoot(spliceAt(editor.doc, 2, 1, undefined, undefined, undefined, pid("user", 900)));
  expect(isDeleted(editor.doc, H)).toBe(true);
  editor.undo();
  expect(isDeleted(editor.doc, H)).toBe(false);
  expect(highClock(editor.doc)).toBeGreaterThan(1);
  const site = insertionSiteAt(editor.doc, at(3));
  expect(site?.kinds).toContain("details");
  if (site === null) throw new Error("no site");
  const built = blockInsertionOps(editor.doc, createAllocator("b", 1000), "details", site, highClock(editor.doc) + 1);
  expect(built).not.toBeNull();
  editor.dispatchRoot(built!.ops);
  expect(isDeleted(editor.doc, H)).toBe(true);
  expect(readingOf(editor.doc).blockInfo(readingOf(editor.doc).blockAt(built!.select.lo)!)?.type).toBe("details");
  el.remove();
});
