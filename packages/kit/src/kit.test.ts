// @vitest-environment jsdom
// The kit is one value every host shares: it cannot be changed. And what it draws without the
// island views: a Markdown image is its alt text unless the host lists the figure.
import { expect, test } from "vitest";
import { defineMark, type IslandRun } from "@zettel/model";
import { walkBlocks, type Doc } from "@zettel/editor";
import { figure } from "@zettel/test-islands";
import { fromMarkdown, kit } from "./index.js";

test("the kit and its lists cannot be changed", () => {
  const glow = defineMark("glow", { expands: false });
  // @ts-expect-error -- the kit is readonly
  expect(() => { kit.views = []; }).toThrow(TypeError);
  // @ts-expect-error -- its definitions are a readonly list
  expect(() => kit.definitions.push(glow)).toThrow(TypeError);
  // @ts-expect-error -- its views are a readonly list
  expect(() => kit.views.push(kit.views[0]!)).toThrow(TypeError);
  // @ts-expect-error -- its keys are a readonly list
  expect(() => kit.keys.pop()).toThrow(TypeError);
  // @ts-expect-error -- its paste handlers are a readonly list
  expect(() => kit.paste.pop()).toThrow(TypeError);
});

const IMAGE = `![diagram](assets/${"a".repeat(64)}.png)`;
const islands = (d: Doc): IslandRun[] => [...d.store.runs()].filter((r): r is IslandRun => r.kind === "island" && !r.deleted);

test("a Markdown image reads as its alt text when the figure is not listed", () => {
  const d = fromMarkdown(IMAGE);
  expect(islands(d)).toEqual([]);
  expect(walkBlocks(d).map((b) => [b.type, b.text])).toEqual([["paragraph", "diagram"]]);
});

test("a Markdown image reads as a figure when the host lists the figure's view", () => {
  const d = fromMarkdown(IMAGE, { ...kit, views: [...kit.views, figure] });
  expect(islands(d).map((r) => [r.islandType, r.props])).toEqual([["figure", { asset: `assets/${"a".repeat(64)}.png`, alt: "diagram" }]]);
});
