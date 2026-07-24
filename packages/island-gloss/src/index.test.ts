import { describe, test, expect } from "vitest";
import { arrayStore, deserialize, serialize, getIslandModel, type Doc, type PositionId } from "@zettel/model";
import { getIslandProjection } from "@zettel/projection";
import { glossIsland, registerGlossIsland } from "./index.ts";

registerGlossIsland();
const pid = (agent: string, counter: number): PositionId => ({ agent, counter });
const bodyDoc = (text: string): Doc => ({
  store: arrayStore([
    { kind: "marker", id: pid("cc", 0), markerType: "paragraph", attrs: {} },
    { kind: "text", startId: pid("cc", 1), text, attrs: {} },
  ]),
  markOps: [],
});

describe("gloss island — model facet", () => {
  test("applyChange is identity (no structural op vocabulary)", () => {
    const isl = glossIsland(pid("cc", 10), bodyDoc("slip"), "gloss");
    const facet = getIslandModel("gloss")!;
    expect(facet.applyChange(isl, { kind: "noop" })).toEqual(isl);
  });
  test("variant prop round-trips through serialize/deserialize", () => {
    const isl = glossIsland(pid("cc", 10), bodyDoc("slip"), "xrefgloss");
    const doc: Doc = { store: arrayStore([isl]), markOps: [] };
    const back = deserialize(serialize(doc));
    const run = [...back.store.runs()].find((r) => r.kind === "island")!;
    expect((run as any).props.variant).toBe("xrefgloss");
  });
});

describe("gloss island — projection facet", () => {
  test("body is the single live slot; no corrections", () => {
    const isl = glossIsland(pid("cc", 10), bodyDoc("slip"), "gloss");
    const facet = getIslandProjection("gloss")!;
    expect(facet.liveSlots(isl).map((s) => s.slotId)).toEqual(["body"]);
    expect(facet.corrections(isl)).toEqual([]);
  });
});
