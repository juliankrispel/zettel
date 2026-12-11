// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { attributesAt, spliceAt, positionCount, pid, text, tx, type Transaction } from "@zettel/model";
import { kit, marks as defaultMarks } from "@zettel/kit";
import { createEditor, serialize, deserialize, toggleMark } from "./index.js";

let el: HTMLElement;
let el2: HTMLElement;
beforeEach(() => { el = document.createElement("div"); el2 = document.createElement("div"); document.body.append(el, el2); });
afterEach(() => { el.remove(); el2.remove(); });

test("Probe 1 — the thirty lines: type, bold, undo, bold, serialize, reload, content + marks intact", () => {
  const e = createEditor(kit);
  e.mount(el);
  e.type("hello");
  e.selectAll(); e.run(toggleMark(defaultMarks.bold));
  e.undo();                 // undo the bold -> plain
  e.selectAll(); e.run(toggleMark(defaultMarks.bold));  // bold again
  const saved = serialize(e.doc);

  const e2 = createEditor({ ...kit, doc: deserialize(saved) });
  e2.mount(el2);

  // content intact
  expect(el2.textContent).toBe("hello");
  // marks survived the round-trip: a <strong> wraps "hello" (load-bearing DOM check),
  // and attributesAt corroborates at an offset genuinely inside "hello".
  expect(el2.querySelector("strong")?.textContent).toBe("hello");
  expect(attributesAt(e2.doc, 2)["bold"]).toBe(true); // paragraph marker at 0, "hello" at 1..5 -> 2 is inside; adjust if offset semantics differ
});

test("createEditor defaults: empty paragraph, and two instances get DIFFERENT peers", () => {
  const a = createEditor(kit); a.mount(el);
  expect(el.querySelector("p")).not.toBeNull();
  expect(el.textContent).toBe("");
  const b = createEditor();
  // peers differ -> no id collision on merge; expose via a stable accessor or the seed doc's first run
  expect(a.peer).not.toBe(b.peer);
});

test("opts.peer overrides deterministically", () => {
  const e = createEditor({ peer: "fixed-peer" });
  expect(e.peer).toBe("fixed-peer");
});

test("opts.groups draws the top-level blocks in groups, and typing lands in them", () => {
  const e = createEditor({ ...kit, groups: { size: 2 } });
  e.mount(el);
  expect(el.querySelectorAll(":scope > [data-z-group] > p").length).toBe(1);
  e.type("hello");
  expect(el.querySelector("[data-z-group] > p")!.textContent).toBe("hello");
});

test("editing before mount throws a clear error", () => {
  const e = createEditor();
  expect(() => e.type("x")).toThrow(/mount/i);
});

test("reload continues cleanly: further edits after reload work and don't collide ids", () => {
  const e = createEditor(); e.mount(el);
  e.type("hello");
  const e2 = createEditor({ doc: deserialize(serialize(e.doc)) });
  e2.mount(el2);
  e2.type(" world");
  expect(el2.textContent).toBe("hello world");
  e2.undo();
  expect(el2.textContent).toBe("hello");
});

// Commands IN (the mount transaction seam): Editor.dispatch re-exposes
// MountHandle.dispatch verbatim -- a caller-built op commits through the real
// commit/history/render/selection loop as one undo unit, same as `type`/`bold`/`toggleList`.
test("Editor.dispatch commits an op through the real commit/render/selection loop and is one undo unit", () => {
  const e = createEditor();
  e.mount(el);
  e.type("hello");
  expect(el.textContent).toBe("hello");

  e.dispatch(spliceAt(e.doc, positionCount(e.doc), 0, [text(pid("ins", 0), " world")]));
  expect(el.textContent).toBe("hello world");

  e.undo();
  expect(el.textContent).toBe("hello");
});

// Transactions IN (the mount transaction seam): Editor.applyExternal
// re-exposes MountHandle.applyExternal verbatim -- integrates a peer's transaction,
// re-renders, but adds NO History entry and does NOT fire onCommit (no echo).
test("Editor.applyExternal integrates a peer's transaction, re-renders, but adds no History entry and does not fire onCommit", () => {
  const e = createEditor();
  e.mount(el);
  e.type("hello");
  expect(el.textContent).toBe("hello");

  let commitFired = false;
  e.onCommit(() => { commitFired = true; });
  const remoteTxn: Transaction = tx(
    { origin: "remote", peer: "peer" },
    spliceAt(e.doc, positionCount(e.doc), 0, [text(pid("peer", 0), " world")]),
  );
  e.applyExternal(remoteTxn);

  expect(el.textContent).toBe("hello world");
  expect(commitFired).toBe(false);

  // No local History entry for the external txn: undo() targets the most recent LOCAL
  // edit unit (the "hello" insertText), NOT the remote " world" -- if applyExternal had
  // pushed a History entry, this undo would instead remove " world" (LIFO) and leave
  // "hello". Getting " world" back proves the external txn added no History entry.
  e.undo();
  expect(el.textContent).toBe(" world");
});
