// @vitest-environment jsdom
import { describe, test, expect } from "vitest";
import { arrayStore, deserialize, serialize, getIslandModel, type Doc, type PositionId } from "@zettel/model";
import { getIslandProjection } from "@zettel/projection";
import { getIslandView } from "@zettel/view-dom/island-registry";
import { glossIsland, registerGlossIsland } from "./index.ts";

registerGlossIsland();
const pid = (agent: string, counter: number): PositionId => ({ agent, counter });
const bodyDoc = (text: string): Doc => ({
  store: arrayStore([
    { kind: "marker", id: pid("cc", 0), markerType: "paragraph", attrs: {} },
    { kind: "text", startId: pid("cc", 1), text, attrs: {} },
  ]),
  markOps: [],
  unplaced: new Map(),
});

describe("gloss island — model facet", () => {
  test("applyChange is identity (no structural op vocabulary)", () => {
    const isl = glossIsland(pid("cc", 10), bodyDoc("slip"), "gloss");
    const facet = getIslandModel("gloss")!;
    expect(facet.applyChange(isl, { kind: "noop" })).toEqual(isl);
  });
  test("variant prop round-trips through serialize/deserialize", () => {
    const isl = glossIsland(pid("cc", 10), bodyDoc("slip"), "xrefgloss");
    const doc: Doc = { store: arrayStore([isl]), markOps: [], unplaced: new Map() };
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

describe("gloss island — view facet", () => {
  const ctx = {
    zid: (id: PositionId) => `${id.agent}:${id.counter}`,
    renderBlock: () => document.createElement("span"),
    newOffsetMap: () => ({}),
  } as any;
  test("render emits one data-z-island and one editable body host", () => {
    const node = {
      kind: "island",
      id: pid("cc", 10),
      islandType: "gloss",
      props: { variant: "gloss" },
      slots: { body: { children: [] } },
    } as any;
    const el = getIslandView("gloss")!.render(node, ctx);
    expect(el.getAttribute("data-z-island")).toBe("cc:10");
    const host = el.querySelector("[data-z-slot]")!;
    expect(host.getAttribute("data-z-slot")).toBe("cc:10|body");
    expect(host.getAttribute("contenteditable")).toBe("true");
  });
  test("enumerateHosts strict-parses its own 2-part key, rejects foreign keys", () => {
    const node = {
      kind: "island",
      id: pid("cc", 10),
      islandType: "gloss",
      props: { variant: "gloss" },
      slots: { body: { children: [] } },
    } as any;
    const el = getIslandView("gloss")!.render(node, ctx);
    const foreign = document.createElement("td");
    foreign.setAttribute("data-z-slot", "t:1|r:2|c:3");
    el.appendChild(foreign);
    const hosts = getIslandView("gloss")!.binding!.enumerateHosts(el, pid("cc", 10));
    expect(hosts).toHaveLength(1);
    expect(hosts[0].slotPath).toEqual([{ islandId: pid("cc", 10), slotId: "body" }]);
  });
});
