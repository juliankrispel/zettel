import { test } from "node:test";
import assert from "node:assert/strict";
import { addMark, apply, doc, marker, pid, text, tx } from "@zettel/model";
import { blockMarks } from "../src/block-marks.ts";
import { bodyReadings } from "../src/reading.ts";

// EFFECTIVE IS A FACT ABOUT IDENTITY, NOT ABOUT VALUE.
//
// LWW leaves every competing claim LIVE in the record; only the highest-pid one is folded by
// readers. The first cut of this reading decided `effective` by comparing the claim's value to
// the folded value, so two claims carrying the SAME value both reported as effective. That is a
// wrong answer with teeth: `--unset` names the op it retires, and retiring the loser changes
// nothing at all while returning success.
//
// Found by READING THE OUTPUT against the live margin record -- which carries two
// `blockType = "list-item"` claims over one marker -- not by a failing test. The fixture here is
// the smallest thing that reproduces it.

const blockOf = (d: Parameters<typeof blockMarks>[0]) => {
  const rows = bodyReadings(d);
  const row = rows.find((r) => r.text.length > 0);
  assert.ok(row !== undefined, "the fixture must have a readable block");
  return row!;
};

const twoClaims = () => {
  let d = doc(
    marker(pid("seed", 0), "paragraph"),
    text(pid("seed", 10), "prose"),
  );
  // Two live claims of one type, SAME value, different ids. Only the higher id is folded.
  d = apply(d, tx({ agent: "seed", origin: "test" }, addMark(d, 0, 1, "checked", pid("seed", 100), true)));
  d = apply(d, tx({ agent: "seed", origin: "test" }, addMark(d, 0, 1, "checked", pid("seed", 200), true)));
  return d;
};

test("only one of two same-valued claims is effective", () => {
  const d = twoClaims();
  const reading = blockMarks(d, blockOf(d));
  const checked = reading.state.filter((m) => m.type === "checked");
  assert.equal(checked.length, 2, "both claims stay visible — the record keeps them");
  assert.equal(checked.filter((m) => m.effective).length, 1,
    "exactly one may be effective, or --unset cannot know which op to retire");
});

test("the effective claim is the highest-id one, matching what readers fold", () => {
  const d = twoClaims();
  const reading = blockMarks(d, blockOf(d));
  const winner = reading.state.find((m) => m.type === "checked" && m.effective);
  assert.ok(winner !== undefined);
  assert.match(winner!.mark, /^200\./, "the higher pid wins, as attributesAt folds it");
});
