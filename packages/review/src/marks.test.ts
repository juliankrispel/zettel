import { expect, test } from "vitest";
import { schemaOf } from "@zettel/editor";
import { review } from "./index.js";

const reviewSchema = schemaOf({ views: [...review.views], definitions: [...review.definitions] });

test("suggest-insert and suggest-delete are registered non-expanding (spec §3.1)", () => {
  // A proposal names a span; a human typing at its edge must not grow it. Same reason
  // `in-reply-to` is pinned: the expanding default would let a mark over an empty span swallow
  // whatever is typed next.
  expect(reviewSchema.markBias("suggest-insert")).toEqual({ startBias: "before", endBias: "after" });
  expect(reviewSchema.markBias("suggest-delete")).toEqual({ startBias: "before", endBias: "after" });
  expect(reviewSchema.markBias("in-reply-to")).toEqual({ startBias: "before", endBias: "after" });
  expect(reviewSchema.markBias("some-unknown-mark")).toEqual({ startBias: "after", endBias: "before" }); // control
});
