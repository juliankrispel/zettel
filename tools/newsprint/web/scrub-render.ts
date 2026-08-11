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
// this file for the SAME class of reason (a second write path is a regression, not an option).
//
// WHAT PINS THAT, PRECISELY (final whole-branch review, C -- this comment used to claim more than
// it could deliver). It said `scrub-render.test.ts`'s contenteditable walk goes RED "the moment
// this function is mutated to call `render()`", and that stopped being true when the move to
// `into` below became `...root.childNodes`: the spread DISCARDS the render root, and `render()`
// puts `contenteditable="true"` on exactly that root, so the walk over the PRODUCED SUBTREE would
// no longer see it. The property is still pinned, in two places that are true today:
//   * `packages/view-dom/src/render.test.ts`'s "renderInert produces no contenteditable node, at
//     any depth" pins `renderInert` AT SOURCE, root included, directly beside the "render root is
//     a contenteditable div" test it deliberately contrasts with -- so the difference between the
//     two functions is asserted where it is written, not assumed here;
//   * `scrub-render.test.ts`'s walk covers the produced subtree, so a `contenteditable="true"`
//     anywhere INSIDE the rendering (a nested editable node, the composition hazard) is caught,
//     and its host-stripping test covers `into` itself.
// The gap is the render ROOT specifically, which this function deliberately never adopts.
import type { Doc } from "@zettel/model";
import { project } from "@zettel/projection";
import type { ProjTree } from "@zettel/projection";
import { renderInert } from "@zettel/view-dom";
import { isBodyBlock } from "@zettel/marginalia";

// Fix round 1, Important-2: the live mount hides the comment-thread region with `showBlock:
// isBodyBlock` (boot.ts's `mountConversation` -> `@zettel/editor`'s `createEditor` ->
// `packages/view-dom/src/mount.ts`'s `visibleTree`) -- but that filter lives INSIDE mount,
// applied to a freshly projected tree, not inside `project()` itself. A bare `project(doc)`
// here therefore rendered BOTH the body and the raw `marginalia` region (plus its thread
// islands) on any record carrying a comment thread, both widening the reading past what the
// live surface ever shows and inflating the fade denominator in `scrub-fade.ts`. This mirrors
// mount.ts's own `visibleTree` exactly (filter the root's children by `blockType`, keep
// everything else structurally untouched) so the two readers of "what counts as body text"
// cannot drift.
const visibleTree = (tree: ProjTree): ProjTree => {
  const kept = tree.children.filter((b) => isBodyBlock(b.blockType));
  return kept.length === tree.children.length ? tree : { kind: "root", children: kept };
};

export const renderScrub = (doc: Doc, into: HTMLElement): void => {
  const tree = visibleTree(project(doc));
  const root = renderInert(doc, tree);
  // Fix round 1, Important-1: `Editor.destroy()` (packages/editor/src/editor.ts) only removes
  // DOM event listeners -- it does NOT clear the `contenteditable` attribute `mount()` set, so
  // without this line the torn-down live host would sit there LOOKING editable (and, with no
  // `beforeinput` handler left to intercept it, actually accepting raw browser-native text
  // mutation) the moment scrub reuses it as its render target. Belongs HERE, not in a main.ts
  // callback: this is the doctrine comment's own file (see the header above), and the
  // property is "by construction" only if the function that MAKES the past unconstructible is
  // the same one that un-makes the live promise, rather than a caller remembering to.
  into.removeAttribute("contenteditable");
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
