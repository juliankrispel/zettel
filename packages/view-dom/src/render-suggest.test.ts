// @vitest-environment jsdom
import { expect, test } from "vitest";
import { doc, marker, pid, text, applyOp, addMark } from "@zettel/model";
import { project } from "@zettel/projection";
import { captureInline } from "./render.js";

test("a suggest-insert run paints as <ins class=zsuggest>, a suggest-delete run as <del class=zsuggest> (spec §5)", () => {
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "the quick brown fox"));
  d = applyOp(d, addMark(d, 5, 10, "suggest-delete", pid("bot", 50), "bot.99"));
  d = applyOp(d, addMark(d, 11, 16, "suggest-insert", pid("bot", 51), "bot.99"));
  const block = project(d).children[0]!;
  if (block.kind !== "block") throw new Error("fixture");
  const el = document.createElement("p");
  captureInline(el, block);
  expect(el.querySelector("del.zsuggest")?.textContent).toBe("quick");
  expect(el.querySelector("ins.zsuggest")?.textContent).toBe("brown");
  expect(el.querySelectorAll("del").length).toBe(1); // the tombstone <del> (showDeleted) is a different, classless-of-zsuggest element
  expect(el.textContent).toBe("the quick brown fox");
});
