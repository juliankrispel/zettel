/// <reference lib="dom" />
// COMPILE-ONLY. Proves the defineIsland seam is not table-shaped (a non-grid projection +
// a slot-generic binding both typecheck). NEVER imported by runtime code; never run.
//
// This is the ADR 004 paper design for a HYPOTHETICAL `figure` island: a `media` slot + an
// editable `caption` slot. NO structural ops, NO grid. It exists purely so `tsc -b`
// exercises the two table-shape risks against the frozen facet contracts:
//   1. PROJECTION: `project(island, projectSlot)` returns a NON-grid IslandNode — a
//      slots-only `{ kind:"island", …, slots: { media, caption } }` with NO `grid` field.
//      If IslandNode / the facet's return type were a closed grid-only union this would not
//      compile — so a green `tsc -b` proves the projection seam admits a slots-only island.
//   2. VIEW: `binding.enumerateHosts` returns a generic `{ host, slotPath }` for the
//      CAPTION slot — slot-host-generic, proving the binding contract is not cell/grid-
//      flavoured. `render` returns a placeholder element (it is never invoked).
//
// It is named `.papertest.ts` (not `.test.ts`) and excluded from vitest so it is
// typechecked but never collected as a test or rendered.
import { arrayStore, defineIslandModel } from "@zettel/model";
import type { Doc, IslandRun, PositionId } from "@zettel/model";
import { defineIslandProjection } from "@zettel/projection";
import type { IslandNode, ProjTree, Repair } from "@zettel/projection";
import { defineIslandView } from "./island-registry.js";
import type { IslandRenderCtx } from "./island-registry.js";

// A figure has exactly two named slots — neither is a grid cell.
const MEDIA = "media";
const CAPTION = "caption";

// Fallback empty Doc for the compile-only projection (never run, so contents are irrelevant;
// this just satisfies `projectSlot`'s `Doc` param for a possibly-absent slot).
const emptyDoc = (): Doc => ({ store: arrayStore([]), markOps: [] });
const slotDoc = (island: IslandRun, slotId: string): Doc => island.slots[slotId] ?? emptyDoc();

// MODEL facet: a figure has NO structural ops, so `applyChange` is a trivial identity
// (typechecks; would be a no-op if ever run) and `fieldTouches` is empty.
defineIslandModel("figure", {
  applyChange: (island: IslandRun): IslandRun => island,
  fieldTouches: {},
});

// PROJECTION facet: RISK 1 — return a slots-only (NON-grid) IslandNode. No `grid` field.
defineIslandProjection("figure", {
  project: (island: IslandRun, projectSlot: (d: Doc) => ProjTree): IslandNode => ({
    kind: "island",
    id: island.id,
    islandType: island.islandType,
    props: island.props,
    slots: {
      [MEDIA]: projectSlot(slotDoc(island, MEDIA)),
      [CAPTION]: projectSlot(slotDoc(island, CAPTION)),
    },
    // NB: deliberately NO `grid` — a figure is not a table.
  }),
  liveSlots: (island: IslandRun): { slotId: string; slotDoc: Doc }[] => [
    { slotId: MEDIA, slotDoc: slotDoc(island, MEDIA) },
    { slotId: CAPTION, slotDoc: slotDoc(island, CAPTION) },
  ],
  corrections: (): Repair[] => [], // a figure has no invalid-nesting shape of its own
});

// VIEW facet: `render` returns a placeholder (never invoked). RISK 2 —
// `binding.enumerateHosts` returns a slot-host-generic `{ host, slotPath }` for the CAPTION
// slot, proving the binding contract is not cell/grid-flavoured.
defineIslandView("figure", {
  render: (_node: IslandNode, _ctx: IslandRenderCtx): HTMLElement => document.createElement("figure"),
  binding: {
    enumerateHosts: (islandEl: HTMLElement, islandId: PositionId) => {
      const caption = islandEl.querySelector<HTMLElement>("figcaption") ?? islandEl;
      return [{ host: caption, slotPath: [{ islandId, slotId: CAPTION }] }];
    },
  },
});
