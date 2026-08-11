// THE INERT RENDER PATH -- how the past is drawn.
//
// Scrub mode is not "the editor with writes disabled". It is a different rendering path that
// never constructs an editable node. `index.html` states the doctrine this implements: an
// editable surface is a PROMISE THE JAVASCRIPT MAKES, and it can only make it once it can keep
// it. In scrub mode the promise is not made at all -- a keystroke has nowhere to land because
// there is no editable node, unconstructible rather than merely refused.
//
// It renders through `@zettel/view-dom`'s `renderInert` -- the SAME block composition
// `render()` uses, minus `render()`'s one `contenteditable="true"` line -- so the past and the
// present are typographically identical, which is what makes a cross-fade between them honest.
// It must never call `render()` itself, nor hand-compose `renderChild`/`renderBlock` (those are
// package-internal composition primitives, not designed for an outside caller -- see
// `packages/view-dom/src/index.ts`'s barrel comment): calling `render()` here would make the
// editable promise by accident. `store-is-the-materializer.test.ts`'s ADR 023 gate lives beside
// this file for the SAME class of reason (a second write path is a regression, not an option)
// -- this file's own gate is `scrub-render.test.ts`'s contenteditable walk, proven in Task 5
// Step 5 (and re-proven after the `renderInert` refactor) to go RED the moment this function is
// mutated to call `render()`.
import type { Doc } from "@zettel/model";
import { project } from "@zettel/projection";
import { renderInert } from "@zettel/view-dom";

export const renderScrub = (doc: Doc, into: HTMLElement): void => {
  const tree = project(doc);
  const root = renderInert(doc, tree);
  // `renderInert` returns its own throwaway root div (it needs one to build against); this
  // surface's contract is to populate the CALLER's `into` element directly, so only the built
  // children move over -- `into` itself stays the container, exactly as if this file had built
  // the fragment by hand. `[...root.childNodes]` snapshots the live NodeList into a plain array
  // BEFORE any node is moved, so the move (each node is reparented, not cloned) can't skip
  // entries out from under an in-progress iteration.
  // `replaceChildren`, not `appendChild`: a scrub position replaces the entire prior rendering
  // rather than accumulating alongside it -- there is no reconcile pass to diff against, so
  // each call must be idempotent per position, not additive across positions.
  into.replaceChildren(...root.childNodes);
};
