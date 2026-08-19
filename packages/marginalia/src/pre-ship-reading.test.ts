import { test, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { deserialize, serialize } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { readThreads } from "./comments.js";

// G2, byte-level — the PRE-CHANGE baseline. `pre-ship.doc.json` / `pre-ship.rows.json` were
// frozen (task-6-brief.md Step 1) using TODAY's placed-only builders, before readThreads grew a
// second fold over `doc.unplaced`. This test must be green BEFORE that fold exists (proving the
// fixture and the untouched reader agree) and stay green AFTER (proving the fold is additive —
// v1 emission stability, the G7 half that lives here). It is never expected to go red by design;
// if it does, the placed-reading path itself changed, which this task must not do.
beforeAll(() => registerCommentIsland());

test("a pre-ship record reads byte-identically", () => {
  const frozen = readFileSync(
    new URL("../test-fixtures/pre-ship.doc.json", import.meta.url),
    "utf8",
  );
  const expectedRows = readFileSync(
    new URL("../test-fixtures/pre-ship.rows.json", import.meta.url),
    "utf8",
  );
  const doc = deserialize(frozen);
  expect(JSON.stringify(readThreads(doc), null, 2)).toBe(expectedRows);
  expect(serialize(doc)).toBe(frozen); // v1 emission stability — the G7 half that lives here
});
