import { expect, test } from "vitest";
import { doc, marker, text, island, materialize, pid, tx, type Skip, type IslandChange } from "@zettel/model";
import { createTxnLoop } from "./txn-loop.js";

// ADR 021, Task 5b: the THIRD apply() call site. loadDoc (Task 2) and the Store's replay
// (Task 3) both pass a sink; txn-loop's applyExternal -- the path newsprint folds every
// SSE-delivered peer transaction through (main.ts) -- did not. This test pins that the live
// editor's own replay reports a peer's model-level skips too, not only Task 5's hook-threw.
//
// A type name registered nowhere else in the repo: the island registry is module-global, so
// reusing another suite's name would make this test's result depend on file execution order.
// The island needs its own id: the preceding text already occupies counter 2.
const UNREGISTERED = "no-such-island-type/v1";

const base = doc(
  marker(pid("julian", 0), "paragraph"),
  text(pid("julian", 1), "hello"),
  island(pid("julian", 20), UNREGISTERED),
);

const islandOp: IslandChange =
  { op: "island", islandId: pid("julian", 20), change: { kind: "setResolved", value: true } };

test("the live editor's replay (applyExternal) reports a peer's model-level skip too", () => {
  // Prove the fixture before the property: the base doc really carries an island of the
  // unregistered type, and the transaction really targets it with an island op. Without this,
  // the test would pass for free against a transaction with nothing to report.
  const islandRun = [...base.store.runs()].find((r) => r.kind === "island");
  expect(islandRun).toBeDefined();
  expect(islandRun!.kind === "island" && islandRun!.islandType).toBe(UNREGISTERED);
  expect(islandOp.islandId).toEqual(pid("julian", 20));

  const skips: Skip[] = [];
  const loop = createTxnLoop(base, { agent: "obs", onSkip: (s) => skips.push(s) });

  const ok = loop.applyExternal(tx({ origin: "user", agent: "julian" }, islandOp), {});

  expect(ok).toBe(true);
  expect(materialize(loop.getDoc())).toBe(materialize(base)); // the unregistered op is a no-op
  expect(skips.map((s) => s.code)).toEqual(["unregistered-island-type"]);
});
