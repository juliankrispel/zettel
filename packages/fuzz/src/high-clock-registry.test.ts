// `highClock` is independent of the island registry: island props are scanned structurally, so
// neither WHEN a type is registered nor a facet that throws on malformed props can change or break
// what the loop mints next. Lives in fuzz because it needs the loop and a real island type.
import { expect, test } from "vitest";
import { doc, findIsland, island, marker, pid, text, tx, withClock } from "@zettel/model";
import { createTxnLoop } from "@zettel/editor-core";
import { PROBE_TYPE, probeIsland, registerProbeIsland, setFlag, type ProbeProps } from "@zettel/test-islands";

const C = pid("c", 1);

// Must run before anything in this file registers the probe type: the engine is built against
// an empty registry, the way a host that registers its islands after construction would.
test("an island type registered after the engine is built still lifts nextClock above its stamps", () => {
  // A stored document: a probe a higher-named peer flagged at clock 9.
  const probe = probeIsland(C, doc(), { flag: true, flagBy: withClock(pid("zz", 1), 9) });
  const loop = createTxnLoop(doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "hi"), probe), { peer: "aa" });
  registerProbeIsland();
  expect(loop.nextClock()).toBeGreaterThan(9);
  loop.commit(tx({ origin: "user", peer: "aa" }, setFlag(C, loop.alloc.alloc(1)[0]!, false)), "edit");
  expect((findIsland(loop.getDoc(), C)!.island.props as ProbeProps).flag).toBe(false);
});

const malformed = () => island(pid("peer", 1), PROBE_TYPE, { ranges: {} }, {});

test("a seed holding an island with malformed props does not make createTxnLoop throw", () => {
  registerProbeIsland();
  const seed = doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "hi"), malformed());
  expect(() => createTxnLoop(seed, { peer: "u" })).not.toThrow();
  expect(createTxnLoop(seed, { peer: "u" }).nextClock()).toBe(1);
});
