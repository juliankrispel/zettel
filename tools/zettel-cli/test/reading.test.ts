import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, text, pid, serializePositionId } from "@zettel/model";
import { bodyReadings, renderBody } from "../src/reading.ts";

const P0 = pid("writer", 0);
const P1 = pid("writer", 10);
const P2 = pid("writer", 20);
const specimen = doc(
  marker(P0, "paragraph"), text(pid("writer", 1), "alpha"),
  marker(P1, "code"), text(pid("writer", 11), "first\nsecond"),
  marker(P2, "paragraph"), text(pid("writer", 21), "omega"),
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
