// Grouped top-level blocks: with a mount's `groups` set, the root's blocks are drawn inside group
// elements of about `size` blocks each, so a host can style a group as a whole (the kit's CSS skips
// rendering every group the caret is not near). A group is not a block: it has no `data-z`, no
// offset-map entry and no view, and nothing below the top level is grouped.

/** How a mount groups its top-level blocks: about `size` to a group. */
export interface Grouping { readonly size: number }

/** One grouped pass: the size, and the selection's ends, which a split must not move. */
export interface GroupPass extends Grouping {
  readonly focus: Node | null;
  readonly anchor: Node | null;
}
