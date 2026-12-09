// @vitest-environment jsdom
// An edit that names no selection keeps the caret in its block. When the caret's block dies in a
// join, the caret goes where that block's text went: into the block it joined, after the text that
// block had, at the same place in the text. Before this, it fell back to raw document offsets and
// landed one character late, since the joined block's marker had been counted. Each fixture has a
// block after the one that dies, so a late caret has somewhere to land rather than clamping at the
// document's end.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, pid, spliceAt, text, tx, type Doc, type PositionId } from "@zettel/model";
import { mount } from "@zettel/test-islands/bound";
import type { MountHandle } from "./mount.js";
import { join, type Command } from "./commands.js";

const A = pid("a", 0), B = pid("b", 0), C = pid("c", 0), L = pid("l", 0);
let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

// Paragraphs "abc", "defg", "hi": A at 0, its text 1-3; B at 4, its text 5-8; C at 9, its text 10-11.
const three = (): Doc => doc(
  marker(A, "paragraph"), text(pid("a", 1), "abc"),
  marker(B, "paragraph"), text(pid("b", 1), "defg"),
  marker(C, "paragraph"), text(pid("c", 1), "hi"),
);
// A list of items "abc" (A) and "defg" (B), then a paragraph "hi" (C).
const list = (): Doc => doc(
  marker(L, "list"),
  marker(A, "list-item", undefined, L), text(pid("a", 1), "abc"),
  marker(B, "list-item", undefined, L), text(pid("b", 1), "defg"),
  marker(C, "paragraph"), text(pid("c", 1), "hi"),
);
const name = (id: PositionId): string => `${id.peer}:${id.counter}`;
const caret = (): string | null => {
  const s = handle!.state()?.selection;
  return s?.kind === "cursor" ? `${name(s.block.id)}@${s.offset}` : null;
};
const at = (block: PositionId, offset: number): void => handle!.select({ anchor: { block, offset } });
// `join`'s ops alone, so the edit names no selection and the caret is carried.
const joinOf = (id: PositionId): Command => (state) => {
  const e = join(state, state.block(id)!);
  return e?.ops === undefined ? null : { ops: e.ops };
};

for (const offset of [0, 2, 4]) {
  test(`a join backward of the caret's block, caret at ${offset} of it: the caret lands at 3 + ${offset} of the block it joined`, () => {
    handle = mount(root, three());
    at(B, offset);
    expect(handle.run(joinOf(B))).toBe(true);
    expect(caret()).toBe(`a:0@${3 + offset}`);
  });
}

test("a join forward, the caret at the end of the block that stays: the caret does not move", () => {
  handle = mount(root, three());
  at(A, 3);
  expect(handle.run(joinOf(B))).toBe(true);
  expect(caret()).toBe("a:0@3");
});

test("a list item joined into the item before it: the caret lands where its text went", () => {
  handle = mount(root, list());
  at(B, 1);
  expect(handle.run(joinOf(B))).toBe(true);
  expect(caret()).toBe("a:0@4");
});

test("a list item outside any list joined into the paragraph before it: the caret lands where its text went", () => {
  handle = mount(root, doc(
    marker(A, "paragraph"), text(pid("a", 1), "abc"),
    marker(B, "list-item"), text(pid("b", 1), "defg"),
    marker(C, "paragraph"), text(pid("c", 1), "hi"),
  ));
  at(B, 1);
  expect(handle.run(joinOf(B))).toBe(true);
  expect(caret()).toBe("a:0@4");
});

test("when an empty first block holding the caret is removed, the caret lands in the new first block", () => {
  handle = mount(root, doc(marker(L, "paragraph"), marker(A, "paragraph"), text(pid("a", 1), "abc")));
  at(L, 0);
  const removeFirst: Command = (state) => ({ ops: [spliceAt(state.doc, 0, 1, [], undefined, undefined, state.id())] });
  expect(handle.run(removeFirst)).toBe(true);
  expect(caret()).toBe("a:0@0");
});

test("when a remote edit removes an empty first block holding the caret, the caret lands in the new first block", () => {
  handle = mount(root, doc(marker(L, "paragraph"), marker(A, "paragraph"), text(pid("a", 1), "abc")));
  at(L, 0);
  handle.applyExternal(tx({ origin: "remote", peer: "r" }, spliceAt(handle.getDoc(), 0, 1, [], undefined, undefined, pid("r", 1))));
  expect(caret()).toBe("a:0@0");
});

test("a paragraph joined into the list item before it: the caret lands where its text went", () => {
  handle = mount(root, list());
  at(C, 1);
  expect(handle.run(joinOf(C))).toBe(true);
  expect(caret()).toBe("b:0@5");
});

test("a remote join of the block holding the local caret: the caret lands where its text went", () => {
  handle = mount(root, three());
  at(B, 2);
  const d = handle.getDoc();
  handle.applyExternal(tx({ origin: "remote", peer: "r" }, spliceAt(d, 4, 1, [], undefined, undefined, pid("r", 1))));
  expect(caret()).toBe("a:0@5");
});

test("when the caret's block is removed with its text, the caret lands where that text was", () => {
  handle = mount(root, three());
  at(B, 2);
  const removeB: Command = (state) => ({ ops: [spliceAt(state.doc, 4, 5, [], undefined, undefined, state.id())] });
  expect(handle.run(removeB)).toBe(true);
  expect(caret()).toBe("a:0@3");
});
