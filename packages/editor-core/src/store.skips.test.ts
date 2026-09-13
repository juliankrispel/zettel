import { expect, test } from "vitest";
import { doc, marker, text, island, pid, tx, type Skip, type IslandChange } from "@zettel/model";
import { createStore } from "./store.js";

// ADR 021: the Store is the BROWSER's replay engine (`Client` in @zettel/collaboration builds one and
// drives it) -- `loadDoc` is never on that path. A sink installed only at the loader (Task 2) would
// leave every browser surface silent, which is the exact shape row 27 was found in. This test pins
// that the Store's replay reports skips too.
// The island needs its own id: the preceding text already occupies counter 2.
const UNREGISTERED = "no-such-island-type/v1";

const base = doc(
  marker(pid("julian", 0), "paragraph"),
  text(pid("julian", 1), "hello"),
  island(pid("julian", 20), UNREGISTERED),
);

const islandOp: IslandChange =
  { op: "island", islandId: pid("julian", 20), change: { kind: "setResolved", value: true } };

test("the browser replay engine reports a skip too, not only loadDoc", () => {
  const skips: Skip[] = [];
  const store = createStore(base, { agent: "obs", onSkip: (s) => skips.push(s) });
  store.applyExternal([{
    txn: tx({ origin: "user", agent: "julian" }, islandOp),
    order: { seq: 1, agent: "julian", counter: 10 },
    consumed: 10,
  }]);
  store.getDoc(); // the replay is memoized and lazy — nothing happens until the doc is asked for
  expect(skips.map((s) => s.code)).toEqual(["unregistered-island-type"]);
});
