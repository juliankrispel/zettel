import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, text, pid, serializePositionId } from "@zettel/model";
import { bodyReadings, renderBody } from "../src/reading.ts";

const P0 = pid("writer", 0);
const P1 = pid("writer", 10);
// The code text spends ids 11..22; the next marker must have its own address.
const P2 = pid("writer", 30);
const specimen = doc(
  marker(P0, "paragraph"), text(pid("writer", 1), "alpha"),
  marker(P1, "code"), text(pid("writer", 11), "first\nsecond"),
  marker(P2, "paragraph"), text(pid("writer", 31), "omega"),
);

test("the reading kernel returns one row per logical block, including multiline code", () => {
  const rows = bodyReadings(specimen);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.handle), [P0, P1, P2].map(serializePositionId));
  assert.deepEqual(rows.map((r) => r.text), ["alpha", "first\nsecond", "omega"]);
  assert.deepEqual(rows.map((r) => r.rendered), ["alpha", "    first\n    second", "omega"]);
});

test("ordinary body rendering retains the existing reading shape", () => {
  assert.equal(renderBody(bodyReadings(specimen)), "alpha\n    first\n    second\nomega");
});

test("annotated multiline rendering consumes one handle per block, never one per physical line", () => {
  const out = renderBody(bodyReadings(specimen), { handles: true });
  const printed = out.match(/^\d+\.[A-Za-z0-9_-]+/gm) ?? [];
  assert.deepEqual(printed, [P0, P1, P2].map(serializePositionId));
  assert.match(out, /first\n\s+second\n/);
  assert.match(out, new RegExp(`${serializePositionId(P2)}\\s+omega`));
});

test("reading traverses an identity-less shadow container and retains ordered-list numbering", () => {
  const deadList = pid("writer", 90);
  const repaired = doc(
    marker(pid("writer", 100), "list-item", {}, deadList), text(pid("writer", 101), "first"),
    marker(pid("writer", 110), "list-item", {}, deadList), text(pid("writer", 111), "second"),
    // Projection can recover the shadow's container type through a tombstoned marker.
    { ...marker(deadList, "ordered-list"), deleted: true },
  );

  const rows = bodyReadings(repaired);
  assert.deepEqual(rows.map((row) => row.text), ["first", "second"]);
  assert.deepEqual(rows.map((row) => row.rendered), ["  1. first", "  2. second"]);
  assert.deepEqual(rows.map((row) => row.handle), [
    serializePositionId(pid("writer", 100)),
    serializePositionId(pid("writer", 110)),
  ]);
});
