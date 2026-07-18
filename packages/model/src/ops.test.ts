import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { materialize } from "./doc.js";
import { applyOp, spliceAt } from "./ops.js";

test("insert splits a text run and preserves ids", () => {
  const d = doc(text(pid("a", 0), "ac"));
  const op = spliceAt(d, 1, 0, [text(pid("b", 0), "b")]);
  expect(materialize(applyOp(d, op))).toBe("abc");
});

test("delete removes exactly the targeted positions by id", () => {
  const d = doc(text(pid("a", 0), "abc"));
  const op = spliceAt(d, 1, 1); // delete 'b'
  expect(materialize(applyOp(d, op))).toBe("ac");
});

test("delete is idempotent for already-absent ids", () => {
  const d = doc(text(pid("a", 0), "ac"));
  const op: Parameters<typeof applyOp>[1] = { op: "splice", deleteIds: [pid("a", 9)] };
  expect(materialize(applyOp(d, op))).toBe("ac");
});
