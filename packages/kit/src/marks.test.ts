import { expect, test } from "vitest";
import { schemaOf } from "@zettel/editor";
import { kit } from "./index.js";

const defaultSchema = schemaOf(kit);

test("suggest-insert and suggest-delete are registered non-expanding (spec §3.1)", () => {
  // A proposal names a span; a human typing at its edge must not grow it. Same reason
  // `in-reply-to` is pinned: the expanding default would let a mark over an empty span swallow
  // whatever is typed next.
  expect(defaultSchema.markBias("suggest-insert")).toEqual({ startBias: "before", endBias: "after" });
  expect(defaultSchema.markBias("suggest-delete")).toEqual({ startBias: "before", endBias: "after" });
  expect(defaultSchema.markBias("some-unknown-mark")).toEqual({ startBias: "after", endBias: "before" }); // control
});
