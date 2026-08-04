// ADR 023, gate 1. The same op set delivered in N different causal orders must materialize
// byte-identically. This is the property whose absence let the editor's arrival-order fold
// diverge from the record for as long as nobody looked.
import { expect, test } from "vitest";
import { materialize } from "@zettel/model";
import { createStore } from "@zettel/editor-core";
import { twoSeatInterleaving, shuffleArrivals } from "./concurrency-fixture.js";

const materializeUnder = (base: Parameters<typeof createStore>[0], arrivals: ReturnType<typeof shuffleArrivals>) => {
  const store = createStore(base, { agent: "reader" });
  // One entry at a time, exactly as the wire delivers them.
  for (const a of arrivals) store.applyExternal([a]);
  return materialize(store.getDoc());
};

for (const coincident of [true, false]) {
  test(`Store materialization is order-free across causal deliveries (coincident=${coincident})`, () => {
    for (let seed = 0; seed < 8; seed++) {
      const { base, arrivals } = twoSeatInterleaving({ steps: 24, coincident, seed });
      const readings = new Set<string>();
      for (let d = 0; d < 12; d++) readings.add(materializeUnder(base, shuffleArrivals(arrivals, d)));
      expect(
        [...readings],
        `seed ${seed} coincident=${coincident}: ${readings.size} distinct readings across 12 causal deliveries`,
      ).toHaveLength(1);
    }
  });
}
