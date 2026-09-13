import { expect, test } from "vitest";
import { doc, marker, pid, serialize, text } from "./index.js";
import { deserialize } from "./serialize.js";
import { blockContent } from "./block-reading.js";

// THE SHAPE THAT BROKE THE SHELF. `runsFrom(id)` starts at the run CONTAINING `id`, which after a
// serialize/load round trip is not always the run that begins at `id`: coalescing differs from an
// incrementally built document, so a block's own marker can arrive behind the tail of the block
// before it. Reading that as "no marker here" dropped the block — `bodyReadings` returned one row
// for a two-block document, taking out the arrangement's groups with no error anywhere.
//
// Built through `serialize`/`deserialize` deliberately: an in-memory `doc(...)` has the runs the
// old code assumed, so the bug is invisible to a fixture that never round-trips. This repo has
// been bitten by that divergence before (docs: apply() run-coalescing provenance gap).
const roundTripped = () => deserialize(serialize(doc(
  marker(pid("julian", 0), "heading"), text(pid("julian", 1), "A heading"),
  marker(pid("julian", 2), "paragraph"), text(pid("julian", 3), "A paragraph."),
  marker(pid("julian", 4), "paragraph"), text(pid("julian", 5), "And another."),
)));

test("every block reads its own content, not only the first", () => {
  const d = roundTripped();
  expect(blockContent(d, pid("julian", 0))).toMatchObject({ type: "heading", text: "A heading" });
  // The two that came back null before the fix, which is why a document looked one block long.
  expect(blockContent(d, pid("julian", 2))).toMatchObject({ type: "paragraph", text: "A paragraph." });
  expect(blockContent(d, pid("julian", 4))).toMatchObject({ type: "paragraph", text: "And another." });
});

test("a block's content stops at the next block, and skips what came before it", () => {
  // The two halves of "its own content": nothing leaks in from the block before (which is what
  // the skip must not swallow), and nothing leaks in from the block after.
  const d = roundTripped();
  const middle = blockContent(d, pid("julian", 2));
  expect(middle?.text).toBe("A paragraph.");
  expect(middle?.text).not.toContain("A heading");
  expect(middle?.text).not.toContain("And another.");
});

test("an id that is not a live marker still reads as nothing", () => {
  // The guard the skip must not weaken: skipping ahead looking for a marker must not turn an
  // absent or deleted block into a reading of whatever follows it.
  const d = roundTripped();
  expect(blockContent(d, pid("nobody", 99))).toBeNull();
  // A TEXT position is not a block, and asking for one is not a way to read the block it sits in.
  expect(blockContent(d, pid("julian", 3))).toBeNull();
});
