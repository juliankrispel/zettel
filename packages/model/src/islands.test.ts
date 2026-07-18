import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, island, doc } from "./fixtures.js";
import { materialize } from "./doc.js";
import { applyOp, spliceAt } from "./ops.js";
import type { Path } from "./islands.js";

test("splice inserts around an island without disturbing it", () => {
  const d = doc(text(pid("a", 0), "x"), island(pid("a", 1), "figure"), text(pid("a", 2), "y"));
  const d2 = applyOp(d, spliceAt(d, 1, 0, [text(pid("b", 0), "Z")])); // insert before island
  expect(materialize(d2)).toBe("xZ￼y");
  expect(d2.runs.some((r) => r.kind === "island")).toBe(true);
});

const withSlot = () => {
  const inner = doc(text(pid("s", 0), "abc"));
  return doc(text(pid("a", 0), "x"), island(pid("a", 1), "figure", {}, { body: inner }));
};

test("a path-scoped splice edits inside a slot, not the parent", () => {
  const d = withSlot();
  const path: Path = [{ islandId: pid("a", 1), slotId: "body" }];
  const op = { ...spliceAt((d.runs[1] as any).slots.body, 1, 0, [text(pid("b", 0), "Z")]), path };
  const d2 = applyOp(d, op);
  const body = (d2.runs[1] as any).slots.body;
  expect(materialize(body)).toBe("aZbc");
  expect(materialize(d2)).toBe("x￼"); // parent unchanged
});

test("an op whose island was deleted is a no-op", () => {
  const d = withSlot();
  const path: Path = [{ islandId: pid("z", 9), slotId: "body" }]; // no such island
  const op = { ...spliceAt(doc(text(pid("s", 0), "abc")), 0, 0, [text(pid("b", 0), "Z")]), path };
  expect(applyOp(d, op)).toEqual(d); // dropped
});
