import { expect, test } from "vitest";
import { doc, marker, pid, text } from "@zettel/model";
import { lostDeleteLine } from "./lost-delete-line.ts";

test("lost delete: counts words, names who wrote them by display form, and who can remove them", () => {
  // "one two three" written by nik at offsets 1..13 after a paragraph marker at 0.
  const d = doc(marker(pid("julian", 0), "paragraph"), text(pid("nik", 1), "one two three"));
  const all = Array.from({ length: 13 }, (_, i) => ({ id: pid("nik", 1 + i), heldBy: "nik" }));
  expect(lostDeleteLine(all, d)).toBe("3 words nik wrote stay — you can't remove them here; nik can.");
  // Only "two" (offsets 5..7): one word, singular throughout.
  const two = [5, 6, 7].map((i) => ({ id: pid("nik", i), heldBy: "nik" }));
  expect(lostDeleteLine(two, d)).toBe("1 word nik wrote stays — you can't remove it here; nik can.");
  // A namespaced holder prints by display form, as every name on the zoom page does.
  const agent = [5, 6, 7].map((i) => ({ id: pid("nik", i), heldBy: "advisor/claude" }));
  expect(lostDeleteLine(agent, d)).toBe("1 word advisor/claude wrote stays — you can't remove it here; advisor/claude can.");
});
