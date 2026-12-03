export const VIEW_DOM = "0.0.0";

export { mount, viewsOf, declaredViews, type MountHandle, type CommitOrigin, type Sel, type ActiveMarks, type ActiveSelection } from "./mount.js";
export { planEdit, intentOf, isComposition, TOGGLE_MARKS, type Intent, type ToggleMark } from "./input.js";
export { keymap, toggleMark, setMark, markAt, setAttr, deleteText, insertText, insertBlock, moveBlock, removeBlock, retype, setBlockAttr, markText, islandAt, split, offsetAt, blockBefore, blockAfter, atBlockStart, atBlockEnd, join, selectedBlocks, stay, type EditPoint, type Command, type EditorState, type BlockHandle, type Point, type EditorSelection, type Edit, type Keymap, type Clipboard, type PasteHandler } from "./commands.js";
export { defaultPaste, landPaste, richHtml } from "./default-paste.js";
export { claimed, type PasteMark } from "./clipboard-html.js";
export { defaultKeys, defaultBindings, indentListItem, outdentListItem, outdentFirstListItem, leaveEmptyListItem, joinListItem, joinAfterDetails, pullIntoListItem, splitListItem, leaveContainer, splitInContainer, toggleList, toggleTodoList, wrapInDetails, setBlockType, promptLink, intoList, todoSiblings } from "./default-keys.js";
export { render, renderInert } from "./render.js";
export { toHtml } from "./to-html.js";
export { defaultViews, safeHref } from "./default-views.js";
export { view, type Block, type BlockCtx, type Island, type IslandView, type IslandRenderCtx, type PasteCtx, type Mark, type InlineObject, type View } from "./islands/island-view.js";
// `renderInert` (not `renderChild`/`renderBlock`/`OffsetMap`) is the public surface for a
// read-only consumer that wants render()'s block composition without its editable root --
// a time-machine scrub mode, say. `renderChild`/
// `renderBlock` take a mutable `OffsetMap` by reference and a positional `index`: internal
// composition primitives render.ts and reconcile.ts share INSIDE this package, not a shape
// designed for an outside caller to hand-compose. Exporting `renderInert` instead keeps that
// composition loop free to change shape later without an external consumer depending on its
// internals -- an earlier version of this barrel widened to the three internal names directly;
// task review (round 1) narrowed it to this single function for exactly that reason.
// Core view-dom is island-AGNOSTIC: this barrel re-exports the view TYPES and the default
// vocabulary's mark and inline-object views (`defaultViews`), no island package. The island
// packages live in standalone downstream packages (@zettel/island-table / @zettel/island-figure),
// which depend on view-dom via the "./island-view" subpath -- so view-dom cannot import
// them back (cycle). Consumers import island constructors and `Island` exports from
// those packages directly (or, for tests, via @zettel/test-islands).
