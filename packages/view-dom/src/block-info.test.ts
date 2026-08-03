import { expect, test } from "vitest";
import { doc, marker, pid } from "@zettel/model";
import { blockInfoForMarker } from "./mount.js";

test("blockInfoForMarker reads mark attributes once for type and parent", () => {
  const markerId = pid("block", 0);
  const d = doc(marker(markerId, "paragraph"));
  let reads = 0;

  expect(blockInfoForMarker(d, markerId, () => {
    reads++;
    return { blockType: "heading", parent: "root" };
  })).toEqual({ markerId, off: 0, type: "heading", parent: "root" });
  expect(reads).toBe(1);
});
