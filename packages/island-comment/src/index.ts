/// <reference lib="dom" />
// The comment-thread island — the THIRD type through the frozen defineIsland* seam
// (docs/sneakernet-collab.md §5) and the first with a *product* purpose: a thread of
// replies anchored to a commented range. Read top-to-bottom it is the whole extension:
// a single `body` slot (the replies, each a block), a `resolved` LWW prop, and the three
// facet registrations. It mirrors packages/island-figure/src/index.ts's structure exactly;
// the difference is deliberate — NO editable in-flow host (the margin rail owns reply
// editing), so the VIEW facet is a minimal fallback shell with no `binding`.
//
// Pin 1 (mirrors table/figure): imports ONLY the public `@zettel/model` /
// `@zettel/projection` seams + the `@zettel/view-dom/island-registry` subpath view seam —
// never a core-internal path, never a `../` escape. Carries the `dom` lib reference so the
// DOM-typed view facet still type-checks when this module is pulled into a DOM-less upstream
// program (model/projection/fuzz).
import { arrayStore, defineIslandModel, pidCompare } from "@zettel/model";
import type { PositionId, SlotId, Doc, IslandRun, Path, IslandChange } from "@zettel/model";
import { defineIslandProjection } from "@zettel/projection";
import type { IslandNode, ProjTree, Repair } from "@zettel/projection";
import { defineIslandView } from "@zettel/view-dom/island-registry";
import type { IslandRenderCtx } from "@zettel/view-dom/island-registry";

// A comment thread has exactly one slot: `body`, holding the replies — each reply a block,
// so replies get attribution, editing, undo, serialization, and convergence for free.
const BODY: SlotId = "body";

// `resolved` is an LWW register (like table's fields): `resolvedBy` records the id of the
// highest-ranked setResolved op that last wrote it, so concurrent resolves converge.
export interface CommentProps {
  readonly resolved?: boolean;
  readonly resolvedBy?: PositionId;
}

export type CommentChange = { readonly kind: "setResolved"; readonly id: PositionId; readonly value: boolean };

// A comment-thread island: a `body` doc of reply blocks; `props` starts empty (a fresh
// thread is unresolved — `resolved` absent).
export const commentThreadIsland = (id: PositionId, body: Doc): IslandRun => ({
  kind: "island",
  id,
  islandType: "comment-thread",
  props: {},
  slots: { [BODY]: body },
});

const emptyDoc = (): Doc => ({ store: arrayStore([]), markOps: [] });
const bodyDoc = (island: IslandRun): Doc => island.slots[BODY] ?? emptyDoc();

// MODEL facet — the convergent apply reducer. `setResolved` is an LWW register keyed on the
// op id (ADR 012 lineage, like table's merge overlap): the highest op id wins, so applying
// two concurrent resolves in either order yields byte-identical props. An unknown change is
// identity (faithful — no throw, no schema rejection), matching the model's discipline.
const applyComment = (island: IslandRun, change: unknown): IslandRun => {
  const c = change as CommentChange;
  if (c.kind !== "setResolved") return island;
  const p = island.props as CommentProps;
  if (p.resolvedBy !== undefined && pidCompare(c.id, p.resolvedBy) <= 0) return island; // stale writer loses
  return { ...island, props: { ...p, resolved: c.value, resolvedBy: c.id } };
};

// Structural op builder — `setResolved` names the `props` fields it writes (LWW → they
// converge by the reducer above). Mirrors table's `change` helper (conditional `path`).
const change = (islandId: PositionId, c: CommentChange, path?: Path): IslandChange =>
  path && path.length ? { op: "island", islandId, change: c, path } : { op: "island", islandId, change: c };

export const setResolved = (islandId: PositionId, id: PositionId, value: boolean, path?: Path): IslandChange =>
  change(islandId, { kind: "setResolved", id, value }, path); // touches resolved, resolvedBy

// PROJECTION facet — a slots-only (non-grid) IslandNode projecting the single `body` slot
// via the layer's own `project`/`projectPure` callback (never a projection internal).
const projectComment = (island: IslandRun, projectSlot: (d: Doc) => ProjTree): IslandNode => ({
  kind: "island",
  id: island.id,
  islandType: island.islandType,
  props: island.props,
  slots: { [BODY]: projectSlot(bodyDoc(island)) },
});

// The `body` slot is always live (a thread has no tombstone/liveness shape), so the
// corrections recursion visits it.
const liveCommentSlots = (island: IslandRun): { slotId: string; slotDoc: Doc }[] => [
  { slotId: BODY, slotDoc: bodyDoc(island) },
];

// VIEW facet — a MINIMAL in-flow fallback: a read-only `<div class="comment-thread">` shell.
// The real thread UI is the margin rail (tools/collab-proto), an overlay beside the text
// flow — so this island exposes NO editable host (no `binding`), keeping the ownership treaty
// (prose stream vs. overlay chrome) untouched.
const renderComment = (node: IslandNode, ctx: IslandRenderCtx): HTMLElement => {
  const el = document.createElement("div");
  el.className = "comment-thread";
  el.setAttribute("data-z-island", ctx.zid(node.id));
  el.setAttribute("contenteditable", "false");
  return el;
};

// The single explicit call (Pin 2) wiring comment-thread's facets into the SAME registries
// table/figure use. Idempotent — `defineIsland*` is a map set.
export const registerCommentIsland = (): void => {
  defineIslandModel("comment-thread", {
    applyChange: applyComment,
    fieldTouches: { setResolved: ["resolved", "resolvedBy"] },
  });
  defineIslandProjection("comment-thread", {
    project: (island, projectSlot) => projectComment(island, projectSlot),
    liveSlots: (island) => liveCommentSlots(island),
    corrections: (): Repair[] => [], // a thread has no invalid-structure shape of its own to repair
  });
  defineIslandView("comment-thread", {
    render: (node, ctx) => renderComment(node, ctx),
    // no `binding`: no in-flow editing host — the margin rail owns reply editing
  });
};
