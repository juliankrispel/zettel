import { describe, test, expect } from "vitest";
import { retireIsland, retirerOf, retiredSet, isLiveClaim, pid, serializePositionId } from "./index.js";

describe("island retirement rides markOps (spec §1.3)", () => {
  const islandId = pid("julian", 100);
  const key = serializePositionId(islandId);
  test("retireIsland mints an id-form remove the existing retiredSet ingests unchanged", () => {
    const r = retireIsland(islandId, pid("cc/x", 3));
    expect(r.markOp.action).toBe("remove");
    expect(retiredSet([r.markOp]).has(key)).toBe(true);
  });
  test("an island id in the retired set cannot corrupt mark liveness (the §1.3 non-collision claim)", () => {
    const markAdd = { id: pid("cc/x", 9), type: "bold", action: "add" as const,
      start: { ref: "doc-start" as const, bias: "after" as const }, end: { ref: "doc-start" as const, bias: "after" as const } };
    expect(isLiveClaim(markAdd, retiredSet([retireIsland(islandId, pid("cc/x", 3)).markOp]))).toBe(true);
  });
  test("G5 (fold half): retirement is order-free and idempotent; retirerOf is pidCompare-max, display only", () => {
    const a = retireIsland(islandId, pid("advisor/claude", 1)).markOp;
    const b = retireIsland(islandId, pid("julian", 1)).markOp;
    expect(retiredSet([a, b])).toEqual(retiredSet([b, a, a]));
    expect(retirerOf([a, b], key)!.id.agent).toBe("julian"); // name prints; BOTH retirements effective
    // a fold over a grow-only log has nothing to gate reachability with — the set is identical either way
  });
});
