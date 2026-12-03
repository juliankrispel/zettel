// @vitest-environment jsdom
import { expect, test } from "vitest";
import { doc, marker, pid, text, applyOp } from "@zettel/model";
import { addMark, project } from "@zettel/test-islands/bound";
import { captureInline, viewsByType } from "./render.js";

test("a suggest-insert run paints as <ins class=zsuggest>, a suggest-delete run as <del class=zsuggest> (spec §5)", () => {
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "the quick brown fox"));
  d = applyOp(d, addMark(d, 5, 10, "suggest-delete", pid("bot", 50), "bot.99"));
  d = applyOp(d, addMark(d, 11, 16, "suggest-insert", pid("bot", 51), "bot.99"));
  const block = project(d).children[0]!;
  if (block.kind !== "block") throw new Error("fixture");
  const el = document.createElement("p");
  captureInline(el, block, viewsByType());
  expect(el.querySelector("del.zsuggest")?.textContent).toBe("quick");
  expect(el.querySelector("del.zsuggest")?.getAttribute("data-z-suggestion")).toBe("bot.99");
  expect(el.querySelector("ins.zsuggest")?.textContent).toBe("brown");
  expect(el.querySelector("ins.zsuggest")?.getAttribute("data-z-suggestion")).toBe("bot.99");
  expect(el.querySelectorAll("del").length).toBe(1); // the tombstone <del> (showDeleted) is a different, classless-of-zsuggest element
  expect(el.textContent).toBe("the quick brown fox");
});

test("overlapping suggestion marks retain their own handles instead of aliasing", () => {
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "overlap"));
  d = applyOp(d, addMark(d, 1, 8, "suggest-insert", pid("bot", 50), "bot.insert"));
  d = applyOp(d, addMark(d, 1, 8, "suggest-delete", pid("bot", 51), "bot.delete"));
  const block = project(d).children[0]!;
  if (block.kind !== "block") throw new Error("fixture");
  const el = document.createElement("p");
  captureInline(el, block, viewsByType());
  expect(el.querySelector("ins.zsuggest")?.getAttribute("data-z-suggestion")).toBe("bot.insert");
  expect(el.querySelector("del.zsuggest")?.getAttribute("data-z-suggestion")).toBe("bot.delete");
});
