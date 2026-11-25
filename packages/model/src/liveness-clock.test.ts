import { describe, expect, test } from "vitest";
import { pid, type PositionId } from "./ids.js";
import { island, marker, text } from "./fixtures.js";
import { isDeleted, type Doc } from "./doc.js";
import { arrayStore } from "./array-store.js";
import { sumTree } from "./sumtree.js";
import { apply, type Transaction } from "./transaction.js";
import { serialize } from "./serialize.js";
import { foldTxn, recomputeIndex } from "./reading-index.js";
import type { Path } from "./islands.js";
import type { IslandRun, Run } from "./runs.js";

// Text liveness is a last-writer-wins register decided by the transaction's Lamport clock
// first and the writer's name only on a tie. A transaction's `meta.clock` is stamped onto the
// splice's `livenessId`; a clockless transaction reads as clock 0, so it behaves as before.

const P = pid("x", 0); // the contested position
const ISL = pid("x", 100);
const SLOT = "s";

const backends = [
  ["arrayStore", arrayStore],
  ["sumTree", sumTree],
] as const;

const meta = (agent: string, clock: number | undefined): Transaction["meta"] =>
  clock === undefined ? { origin: "t", agent } : { origin: "t", agent, clock };

const splice = (
  kind: "del" | "rev", id: PositionId, agent: string, counter: number, clock: number | undefined, path?: Path,
): Transaction => ({
  meta: meta(agent, clock),
  ops: [{
    op: "splice",
    deleteIds: kind === "del" ? [id] : [],
    ...(kind === "rev" ? { reviveIds: [id] } : {}),
    livenessId: pid(agent, counter),
    ...(path !== undefined ? { path } : {}),
  }],
});

describe.each(backends)("text liveness by stamp (%s)", (_name, store) => {
  const mk = (runs: readonly Run[]): Doc => ({ store: store(runs), markOps: [], unplaced: new Map() });
  const base = mk([text(P, "a")]);
  const del = (agent: string, counter: number, clock: number | undefined): Transaction =>
    splice("del", P, agent, counter, clock);
  const rev = (agent: string, counter: number, clock: number | undefined): Transaction =>
    splice("rev", P, agent, counter, clock);

  test("a lower-named peer with a later clock deletes over a higher-named stamp", () => {
    const d = apply(apply(base, rev("z", 1, 1)), del("a", 1, 2));
    expect(isDeleted(d, P)).toBe(true);
  });

  test("the result does not depend on arrival order", () => {
    const ab = apply(apply(base, rev("z", 1, 1)), del("a", 1, 2));
    const ba = apply(apply(base, del("a", 1, 2)), rev("z", 1, 1));
    expect(isDeleted(ab, P)).toBe(true);
    expect(isDeleted(ba, P)).toBe(true);
    expect(serialize(ab)).toBe(serialize(ba));
  });

  test("equal clocks are settled by name, as before", () => {
    const d = apply(apply(base, del("a", 1, 6)), rev("z", 1, 6));
    expect(isDeleted(d, P)).toBe(false);
  });

  test("a clockless stamp loses to any clocked write, whatever the names", () => {
    const d = apply(apply(base, rev("z", 1, undefined)), del("a", 1, 1));
    expect(isDeleted(d, P)).toBe(true);
  });

  test("clockless transactions behave exactly as before", () => {
    const d = apply(apply(base, del("a", 1, undefined)), rev("z", 1, undefined));
    expect(isDeleted(d, P)).toBe(false);
    expect(serialize(d)).not.toContain('"clock"');
  });

  test("a position inside an island slot follows the same rule", () => {
    const slotDoc = mk([text(P, "a")]);
    const outer = mk([island(ISL, "test", {}, { [SLOT]: slotDoc })]);
    const path: Path = [{ islandId: ISL, slotId: SLOT }];
    const d = apply(apply(outer, splice("rev", P, "z", 1, 1, path)), splice("del", P, "a", 1, 2, path));
    const isl = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island")!;
    expect(isDeleted(isl.slots[SLOT]!, P)).toBe(true);
  });

  test("the incremental reading index agrees with a fresh recompute", () => {
    const M = pid("x", 50);
    const start = mk([marker(M, "paragraph"), text(pid("x", 51), "a")]);
    const t1 = splice("rev", M, "z", 1, 1);
    const t2 = splice("del", M, "a", 1, 2);
    const d = apply(apply(start, t1), t2);
    expect(isDeleted(d, M)).toBe(true);
    const folded = foldTxn(foldTxn(recomputeIndex(start), t1), t2);
    expect(folded).toEqual(recomputeIndex(d));
    expect(folded.byMarker.get([...folded.byMarker.keys()][0]!)!.run!.deleted).toBe(true);
  });
});
