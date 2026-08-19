import { describe, test, expect } from "vitest";
import { emptyDoc, apply, serializePositionId, pid, type Skip } from "./index.js";
import type { IslandRun } from "./runs.js";

const island = (agent: string, counter: number): IslandRun => ({
  kind: "island", id: pid(agent, counter), islandType: "comment-thread", props: {},
  slots: { body: emptyDoc() },
});
const meta = { origin: "test", agent: "t" };

describe("island-file (spec §1.2)", () => {
  test("applying island-file puts the island in doc.unplaced under its serialized id", () => {
    const isl = island("a", 0);
    const d = apply(emptyDoc(), { meta, ops: [{ op: "island-file", island: isl }] });
    expect(d.unplaced.get(serializePositionId(isl.id))).toEqual(isl);
    expect(d.store.liveLength()).toBe(0); // no position taken
  });
  test("a duplicate add skips with a named receipt and leaves the first value (G13)", () => {
    const skips: Skip[] = [];
    const first = island("a", 0);
    const dupe = { ...island("a", 0), props: { hostile: true } };
    let d = apply(emptyDoc(), { meta, ops: [{ op: "island-file", island: first }] });
    d = apply(d, { meta, ops: [{ op: "island-file", island: dupe }] }, (s) => skips.push(s));
    expect(skips).toEqual([expect.objectContaining({ code: "island-file-duplicate" })]);
    expect(d.unplaced.get(serializePositionId(first.id))!.props).toEqual({});
  });
  test("two adds of different islands commute", () => {
    const a = { op: "island-file", island: island("a", 0) } as const;
    const b = { op: "island-file", island: island("b", 0) } as const;
    const ab = apply(apply(emptyDoc(), { meta, ops: [a] }), { meta, ops: [b] });
    const ba = apply(apply(emptyDoc(), { meta, ops: [b] }), { meta, ops: [a] });
    expect([...ab.unplaced.keys()].sort()).toEqual([...ba.unplaced.keys()].sort());
  });
});
