/// <reference lib="dom" />
import { arrayStore, defineIslandModel } from "@zettel/model";
import type { PositionId, SlotId, Doc, IslandRun, Path } from "@zettel/model";
import { defineIslandProjection } from "@zettel/projection";
import type { IslandNode, ProjTree, Repair } from "@zettel/projection";
import { defineIslandView } from "@zettel/view-dom/island-registry";
import type { IslandRenderCtx } from "@zettel/view-dom/island-registry";

const BODY: SlotId = "body";

export interface GlossProps { readonly variant: "gloss" | "xrefgloss" }

export const glossIsland = (id: PositionId, body: Doc, variant: "gloss" | "xrefgloss"): IslandRun => ({
  kind: "island", id, islandType: "gloss", props: { variant }, slots: { [BODY]: body },
});

const emptyDoc = (): Doc => ({ store: arrayStore([]), markOps: [], unplaced: new Map() });
const bodyDoc = (island: IslandRun): Doc => island.slots[BODY] ?? emptyDoc();

const projectGloss = (island: IslandRun, projectSlot: (d: Doc) => ProjTree): IslandNode => ({
  kind: "island", id: island.id, islandType: island.islandType, props: island.props,
  slots: { [BODY]: projectSlot(bodyDoc(island)) },
});

const liveGlossSlots = (island: IslandRun): { slotId: string; slotDoc: Doc }[] => [
  { slotId: BODY, slotDoc: bodyDoc(island) },
];

// VIEW facet — render: build a fresh `<span>` shell for a "gloss" IslandNode:
//   a `<span class="gloss" ce=true data-z-slot="<islandZid>|body">` holding the body slot tree,
//   the single editable host mount discovers. The class name depends on the variant prop:
//   "gloss" for default, "xref gloss" for "xrefgloss" variant.
// The slot's interior is rendered via `ctx.renderBlock` into its OWN throwaway OffsetMap
// (`ctx.newOffsetMap()`) that render.ts never merges into the root's map.
// `data-z-slot` is the GENERIC cross-island-type host marker; it is EMITTED here and read
// below by `binding.enumerateHosts`.
const renderSlot = (parent: HTMLElement, tree: ProjTree | undefined, ctx: IslandRenderCtx): void => {
  const map = ctx.newOffsetMap(); // throwaway -- root map never merges this
  if (tree) for (const child of tree.children) parent.appendChild(ctx.renderBlock(child, map));
};

const renderGloss = (node: IslandNode, ctx: IslandRenderCtx): HTMLElement => {
  const el = document.createElement("span");
  const islandZid = ctx.zid(node.id);
  el.className = (node.props as unknown as GlossProps).variant === "xrefgloss" ? "xref gloss" : "gloss";
  el.setAttribute("data-z-island", islandZid);
  el.setAttribute("contenteditable", "false");
  const bodyHost = document.createElement("span");
  bodyHost.setAttribute("contenteditable", "true");
  bodyHost.setAttribute("data-z-slot", `${islandZid}|${BODY}`);
  renderSlot(bodyHost, node.slots[BODY], ctx);
  el.appendChild(bodyHost);
  return el;
};

// VIEW facet — host discovery: the one host a gloss exposes is its body slot. The facet OWNS
// the `data-z-slot` selector + the `<islandZid>|body` parse: it reads each `data-z-slot`,
// strips the leading islandZid, and returns the body slot `Path` [{islandId, slotId:"body"}].
// Core mount consumes {host, slotPath} generically and never names `data-z-slot`.
//
// `data-z-slot` is GENERIC across island types, so a plain `querySelectorAll("[data-z-slot]")`
// would cross-capture a nested foreign island's host. The filter below rejects any host whose
// value doesn't STRICT-PARSE to gloss's own 2-part `<islandZid>|body` shape with a leading
// zid equal to THIS island's — a table's 3-part value never matches, and another gloss's body
// is rejected by the leading-zid check.
const enumerateGlossHosts = (
  islandEl: HTMLElement,
  islandId: PositionId,
): { host: HTMLElement; slotPath: Path }[] => {
  const islandZid = `${islandId.agent}:${islandId.counter}`;
  const out: { host: HTMLElement; slotPath: Path }[] = [];
  for (const el of islandEl.querySelectorAll<HTMLElement>("[data-z-slot]")) {
    const key = el.getAttribute("data-z-slot");
    if (key === null) continue;
    const parts = key.split("|");
    if (parts.length !== 2 || parts[0] !== islandZid || parts[1] !== BODY) continue;
    out.push({ host: el, slotPath: [{ islandId, slotId: BODY }] });
  }
  return out;
};

export const registerGlossIsland = (): void => {
  defineIslandModel("gloss", { applyChange: (island) => island, fieldTouches: {} });
  defineIslandProjection("gloss", {
    project: (island, projectSlot) => projectGloss(island, projectSlot),
    liveSlots: (island) => liveGlossSlots(island),
    corrections: (): Repair[] => [],
  });
  defineIslandView("gloss", {
    render: (node, ctx) => renderGloss(node, ctx),
    binding: { enumerateHosts: (islandEl, islandId) => enumerateGlossHosts(islandEl, islandId) },
  });
};
