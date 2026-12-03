import { test, expect } from "vitest";
import { doc, marker, text, pid, applyOp } from "@zettel/model";
import type { Decoration } from "./index.js";
import { addMark, project } from "@zettel/test-islands/bound";
import { rootBlocks } from "./tree.js";

// helper: flatten a block's inline TextNodes to [{text, class}]
const inlineOf = (tree: any): { text: string; cls: unknown }[] =>
  (tree.children[0].inline as any[]).map((n) => ({ text: n.text, cls: n.attrs["class"] }));

const abcDoc = () => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcde"));

test("no decorations => output is byte-identical to project(doc)", () => {
  const d = abcDoc();
  expect(JSON.stringify(project(d))).toBe(JSON.stringify(project(d, [])));
  expect(JSON.stringify(project(d))).toBe(JSON.stringify(project(d, undefined)));
});

test("a decoration overlays class on exactly the covered offsets", () => {
  const d = abcDoc();
  // text "abcde" sits at offsets 1..5 (marker at 0). Decorate [2,4) -> chars 'b','c' (offsets 2,3).
  const decos: Decoration[] = [{ from: 2, to: 4, className: "kw" }];
  const inl = inlineOf(project(d, decos));
  // seam-merged: "a" (no class) | "bc" (class kw) | "de" (no class)
  expect(inl).toEqual([
    { text: "a", cls: undefined },
    { text: "bc", cls: "kw" },
    { text: "de", cls: undefined },
  ]);
});

test("overlapping decorations merge into a canonical (sorted, deduped) class string", () => {
  const d = abcDoc();
  const decos: Decoration[] = [
    { from: 1, to: 4, className: "z-outer kw" },
    { from: 2, to: 6, className: "kw a-inner" },
  ];
  const inl = inlineOf(project(d, decos));
  // offset1 'a': "kw z-outer"(sorted); 2-3 'bc': "a-inner kw z-outer"; 4-5 'de': "a-inner kw"
  expect(inl).toEqual([
    { text: "a", cls: "kw z-outer" },
    { text: "bc", cls: "a-inner kw z-outer" },
    { text: "de", cls: "a-inner kw" },
  ]);
});

test("a decoration never overrides a real mark attr (class is additive)", () => {
  // build a bold run over "abcde" (offsets 1..6), decorate the same range, and
  // assert every covered TextNode has attrs.bold === true AND attrs.class === "kw".
  let d = abcDoc();
  d = applyOp(d, addMark(d, 1, 6, "bold", pid("a", 9), true));
  const decos: Decoration[] = [{ from: 1, to: 6, className: "kw" }];
  const inl = (rootBlocks(project(d, decos))[0]!.inline as any[]).map((n) => ({ text: n.text, attrs: n.attrs }));
  expect(inl).toEqual([{ text: "abcde", attrs: { bold: true, class: "kw" } }]);
});
