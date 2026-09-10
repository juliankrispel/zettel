/// <reference lib="dom" />
// The figure island — the SECOND reference module for the defineIsland* seam, and the
// proof it is not table-shaped. Read top-to-bottom it is the whole extension: a fixed
// TWO-slot shape (a read-only `media` slot + an editable `caption` slot), NO grid, and
// NO structural op vocabulary — the structural opposite of table.ts. The registration
// call at the bottom wires all three facets (model/projection/view) into the SAME
// registries table uses, so caption editing "just works" through the UNCHANGED
// mount/createBinding host-discovery: mount only ever asks the view facet's
// `binding.enumerateHosts` — it never names `figure` or `caption`.
//
// Pin 1 (mirrors table.ts): imports ONLY the public `@zettel/model` / `@zettel/projection`
// package seams + the `@zettel/view-dom/island-registry` cross-package subpath view seam —
// never a core-internal path, never a `../` escape. Carries the `dom` lib reference so the
// DOM-typed view facet still type-checks when this module is pulled into a DOM-less
// upstream program (model/projection/fuzz) via `@zettel/test-islands`.
import { arrayStore, defineIslandModel } from "@zettel/model";
import type { PositionId, SlotId, Doc, IslandRun, Path } from "@zettel/model";
import { defineIslandProjection } from "@zettel/projection";
import type { IslandNode, ProjTree, Repair } from "@zettel/projection";
import { defineIslandView } from "@zettel/view-dom/island-registry";
import type { IslandRenderCtx } from "@zettel/view-dom/island-registry";

// A figure has exactly two named slots — neither is a grid cell. `media` is read-only
// (rendered but never bound as an editing host); `caption` is the single editable host.
const MEDIA: SlotId = "media";
const CAPTION: SlotId = "caption";

// A figure island: a read-only `media` doc + an editable `caption` doc. `props` is empty —
// a figure carries NO structural state (contrast table's rowIds/colIds), so there is
// nothing for a structural op to write.
export const figureIsland = (id: PositionId, media: Doc, caption: Doc): IslandRun => ({
  kind: "island",
  id,
  islandType: "figure",
  props: {},
  slots: { [MEDIA]: media, [CAPTION]: caption },
});

// Fallback empty Doc for a possibly-absent slot (a well-formed figure always has both).
const emptyDoc = (): Doc => ({ store: arrayStore([]), markOps: [], unplaced: new Map() });
const slotDoc = (island: IslandRun, slotId: SlotId): Doc => island.slots[slotId] ?? emptyDoc();

// PROJECTION facet: build a slots-only (NON-grid) IslandNode — each slot's doc projected
// via the layer's own `project`/`projectPure` (handed in as `projectSlot`, so this module
// never imports a projection internal). Deliberately NO `grid` field — a figure is not a
// table.
const projectFigure = (island: IslandRun, projectSlot: (d: Doc) => ProjTree): IslandNode => ({
  kind: "island",
  id: island.id,
  islandType: island.islandType,
  props: island.props,
  slots: {
    [MEDIA]: projectSlot(slotDoc(island, MEDIA)),
    [CAPTION]: projectSlot(slotDoc(island, CAPTION)),
  },
});

// PROJECTION facet: both slots are always live (a figure has no tombstone/liveness shape),
// so the corrections recursion visits both media and caption.
const liveFigureSlots = (island: IslandRun): { slotId: string; slotDoc: Doc }[] => [
  { slotId: MEDIA, slotDoc: slotDoc(island, MEDIA) },
  { slotId: CAPTION, slotDoc: slotDoc(island, CAPTION) },
];

// VIEW facet — render: build a fresh `<figure>` shell for a "figure" IslandNode:
//   (a) a `<div class="fig-media" ce=false>` holding the media slot tree, rendered
//       read-only — it carries NO `data-z-slot`, so `enumerateHosts` never binds it as an
//       editing host (rich media is a VIEW upgrade; the model still accepts media edits).
//   (b) a `<figcaption ce=true data-z-slot="<islandZid>|caption">` holding the caption
//       slot tree — the single editable host mount discovers.
// Each slot's interior is rendered via `ctx.renderBlock` into its OWN throwaway OffsetMap
// (`ctx.newOffsetMap()`) that render.ts never merges into the root's map — the root records
// the whole figure as ONE opaque inline position (same discipline as table's cells).
// `data-z-slot` is the GENERIC cross-island-type host marker (table's cells carry the same
// attribute name with a different value format); it is EMITTED here and read below by
// `binding.enumerateHosts`.
const renderSlot = (parent: HTMLElement, tree: ProjTree | undefined, ctx: IslandRenderCtx): void => {
  const map = ctx.newOffsetMap(); // throwaway -- root map never merges this
  if (tree) for (const child of tree.children) parent.appendChild(ctx.renderBlock(child, map));
};

const renderFigure = (node: IslandNode, ctx: IslandRenderCtx): HTMLElement => {
  const figure = document.createElement("figure");
  const islandZid = ctx.zid(node.id);
  figure.setAttribute("data-z-island", islandZid);
  figure.setAttribute("contenteditable", "false");
  figure.tabIndex = 0;

  const media = document.createElement("div");
  media.className = "fig-media";
  media.setAttribute("contenteditable", "false");
  const asset = typeof node.props["asset"] === "string" ? node.props["asset"] : null;
  if (asset !== null && /^assets\/[a-f0-9]{64}\.(png|jpg|gif|webp)$/.test(asset)) {
    const image = document.createElement("img");
    image.src = asset;
    image.alt = typeof node.props["alt"] === "string" ? node.props["alt"] : "";
    image.loading = "lazy";
    const failure = document.createElement("span");
    failure.hidden = true;
    failure.textContent = `Image unavailable: ${asset}`;
    image.addEventListener("error", () => {
      image.hidden = true;
      image.remove();
      failure.hidden = false;
      failure.setAttribute("role", "alert");
    });
    media.append(image, failure);
  } else {
    renderSlot(media, node.slots[MEDIA], ctx);
  }
  figure.appendChild(media);

  // The media is the figure's atomic selection target. Native contenteditable does not
  // select a ce=false descendant when it is clicked, so Delete/Backspace otherwise has no
  // model range to act on. Selecting the shell gives mount the figure's one-position range;
  // the editable caption deliberately sits outside this handler.
  const selectFigure = (): void => {
    figure.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (selection === null) return;
    const range = document.createRange();
    range.selectNode(figure);
    selection.removeAllRanges();
    selection.addRange(range);
  };
  media.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    // Own selection before the browser's contenteditable hit-testing can restore the old
    // text caret on mouseup/click. The click listener remains as the keyboard/synthetic path.
    event.preventDefault();
    selectFigure();
  });
  media.addEventListener("click", selectFigure);

  const caption = document.createElement("figcaption");
  caption.setAttribute("contenteditable", "true");
  caption.tabIndex = 0;
  caption.setAttribute("data-z-slot", `${islandZid}|${CAPTION}`);
  caption.setAttribute("data-placeholder", "Add caption");
  caption.setAttribute("aria-label", "Figure caption");
  caption.setAttribute("aria-placeholder", "Add caption");
  renderSlot(caption, node.slots[CAPTION], ctx);
  figure.appendChild(caption);

  return figure;
};

// VIEW facet — host discovery: the one host a figure exposes is its `<figcaption>`. The
// facet OWNS the `data-z-slot` selector + the `<islandZid>|caption` parse: it reads each
// `data-z-slot`, strips the leading islandZid, and returns the caption slot `Path`
// [{islandId, slotId:"caption"}]. Core mount consumes {host, slotPath} generically and
// never names `data-z-slot`.
//
// `data-z-slot` is GENERIC across island types (islands are recursive — a table nested
// inside a figure's caption would put a `<td data-z-slot="tableZid|rowZid|colZid">` INSIDE
// this figure's element), so a plain `querySelectorAll("[data-z-slot]")` would cross-capture
// a nested foreign island's host. The filter below rejects any host whose value doesn't
// STRICT-PARSE to figure's own 2-part `<islandZid>|caption` shape with a leading zid equal
// to THIS island's — a table's 3-part `<tableZid>|<rowZid>|<colZid>` value never matches,
// and another figure's caption is rejected by the leading-zid check.
const enumerateFigureHosts = (islandEl: HTMLElement, islandId: PositionId): { host: HTMLElement; slotPath: Path }[] => {
  const islandZid = `${islandId.agent}:${islandId.counter}`;
  const out: { host: HTMLElement; slotPath: Path }[] = [];
  for (const el of islandEl.querySelectorAll<HTMLElement>("[data-z-slot]")) {
    const key = el.getAttribute("data-z-slot");
    if (key === null) continue;
    const parts = key.split("|");
    if (parts.length !== 2 || parts[0] !== islandZid || parts[1] !== CAPTION) continue;
    out.push({ host: el, slotPath: [{ islandId, slotId: CAPTION }] });
  }
  return out;
};

// The single explicit call (Pin 2) that wires figure's facets into the registries.
// Idempotent — `defineIsland*` is a map set. `mount` calls it alongside registerTableIsland;
// test setup calls it via `@zettel/test-islands`'s registerBuiltinIslandsForTest.
export const registerFigureIsland = (): void => {
  defineIslandModel("figure", {
    // fixed 2-slot shape, no structural op vocabulary -- applyChange is identity.
    applyChange: (island) => island,
    fieldTouches: {},
  });
  defineIslandProjection("figure", {
    project: (island, projectSlot) => projectFigure(island, projectSlot),
    liveSlots: (island) => liveFigureSlots(island),
    // A figure has no invalid-nesting shape of its own to repair.
    corrections: (): Repair[] => [],
  });
  defineIslandView("figure", {
    render: (node, ctx) => renderFigure(node, ctx),
    binding: { enumerateHosts: (islandEl, islandId) => enumerateFigureHosts(islandEl, islandId) },
  });
};
