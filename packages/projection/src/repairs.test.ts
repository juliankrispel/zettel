import { expect, test } from "vitest";
import { pid, marker, text, doc, apply } from "@zettel/model";
import { corrections } from "./repairs.js";
import { project } from "./project.js";

test("corrections reports a repair for an orphaned parent", () => {
  const d = doc(marker(pid("a", 0), "list-item", {}, pid("z", 9)), text(pid("a", 1), "x"));
  const reps = corrections(d);
  expect(reps).toHaveLength(1);
  expect(reps[0]!.reason).toBe("orphaned-parent");
  // applying the repair makes the doc project the same, now with no fired correction
  const repaired = apply(d, reps[0]!.tx);
  expect(corrections(repaired)).toHaveLength(0);
  expect(project(repaired).children).toHaveLength(1);
});

test("a well-formed doc reports no repairs", () => {
  const d = doc(marker(pid("a", 0), "list"), marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "x"));
  expect(corrections(d)).toEqual([]);
});

test("corrections reports 'cycle' for two markers each parented to the other", () => {
  const d = doc(
    marker(pid("a", 0), "list-item", {}, pid("a", 1)),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)),
    text(pid("a", 2), "x"),
  );
  const reps = corrections(d);
  expect(reps.length).toBeGreaterThan(0);
  expect(reps[0]!.reason).toBe("cycle");
});

test("corrections reports 'invalid-nesting' for a heading parented under a paragraph", () => {
  const d = doc(
    marker(pid("a", 0), "paragraph"),
    marker(pid("a", 1), "heading", {}, pid("a", 0)),
    text(pid("a", 2), "x"),
  );
  const reps = corrections(d);
  expect(reps).toHaveLength(1);
  expect(reps[0]!.reason).toBe("invalid-nesting");
});
