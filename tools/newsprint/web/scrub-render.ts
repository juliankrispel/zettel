// THE INERT RENDER PATH -- how the past is drawn.
//
// Scrub mode is not "the editor with writes disabled". It is a different rendering path that
// never constructs an editable node. `index.html` states the doctrine this implements: an
// editable surface is a PROMISE THE JAVASCRIPT MAKES, and it can only make it once it can keep
// it. In scrub mode the promise is not made at all -- a keystroke has nowhere to land because
// there is no editable node, unconstructible rather than merely refused.
//
// It reuses `renderChild` -- the SAME block renderers the live editor uses -- so the past and
// the present are typographically identical, which is what makes a cross-fade between them
// honest. It must never call `render()`: that function hardcodes `contenteditable="true"` on
// its root (packages/view-dom/src/render.ts:335), and calling it here would make the promise by
// accident. `store-is-the-materializer.test.ts`'s ADR 023 gate lives beside this file for the
// SAME class of reason (a second write path is a regression, not an option) -- this file's own
// gate is `scrub-render.test.ts`'s contenteditable walk, proven in Task 5 Step 5 to go RED the
// moment this function is mutated to call `render()`.
import type { Doc } from "@zettel/model";
import { project } from "@zettel/projection";
import { renderChild, type OffsetMap } from "@zettel/view-dom";

export const renderScrub = (doc: Doc, into: HTMLElement): void => {
  const tree = project(doc);
  // A throwaway map: `renderChild` requires one, and nothing reads it here. The scrub surface
  // has no selection to resolve and no reconcile pass -- it is rebuilt wholesale per position,
  // so there is no prior generation's map to carry forward.
  const map: OffsetMap = { blocks: new Map() };
  const next = document.createDocumentFragment();
  tree.children.forEach((child, i) => next.appendChild(renderChild(child, map, i, doc)));
  // `replaceChildren`, not `appendChild`: a scrub position replaces the entire prior rendering
  // rather than accumulating alongside it -- there is no reconcile pass to diff against, so
  // each call must be idempotent per position, not additive across positions.
  into.replaceChildren(next);
};
