import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, island, doc } from "./fixtures.js";
import { materialize } from "./doc.js";
import { applyOp, spliceAt } from "./ops.js";

test("splice inserts around an island without disturbing it", () => {
  const d = doc(text(pid("a", 0), "x"), island(pid("a", 1), "figure"), text(pid("a", 2), "y"));
  const d2 = applyOp(d, spliceAt(d, 1, 0, [text(pid("b", 0), "Z")])); // insert before island
  expect(materialize(d2)).toBe("xZ￼y");
  expect(d2.runs.some((r) => r.kind === "island")).toBe(true);
});
