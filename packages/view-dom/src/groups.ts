// Grouped top-level blocks: with a mount's `groups` set, the root's blocks are drawn inside group
// elements of about `size` blocks each, so a host can style a group as a whole (the kit's CSS skips
// rendering every group the caret is not near). A group is not a block: it has no `data-z`, no
// offset-map entry and no view, and nothing below the top level is grouped.
//
// A block stays in the group it was drawn in. A placed block goes straight after the block placed
// before it, in that block's group, so a typed key moves nothing and Enter adds to its own group.
// After a pass, an empty group leaves and a group over twice `size` is cut into groups of `size`.

/** How a mount groups its top-level blocks: about `size` to a group. */
export interface Grouping { readonly size: number }

/** One grouped pass: the size, and the selection's ends, which a split must not move. */
export interface GroupPass extends Grouping {
  readonly focus: Node | null;
  readonly anchor: Node | null;
}

export const GROUP = "data-z-group";
export const NEAR = "data-z-near";

export const isGroup = (n: Node | null): n is HTMLElement => n instanceof HTMLElement && n.hasAttribute(GROUP);

// Where a pass places blocks: a parent's own children, or a grouped root's groups' children read
// as one run. `place` puts `el` straight after `prev` (the block placed before it, or null at the
// run's start), which is before `before`, the next block already in place (null at the end).
export interface Seq {
  first(): ChildNode | null;
  next(n: ChildNode): ChildNode | null;
  holds(n: Node): boolean;
  place(el: HTMLElement, prev: ChildNode | null, before: ChildNode | null): void;
}

export const childSeq = (parent: HTMLElement): Seq => ({
  first: () => parent.firstChild,
  next: (n) => n.nextSibling,
  holds: (n) => n.parentNode === parent,
  place: (el, _prev, before) => { parent.insertBefore(el, before); },
});

const newGroup = (root: HTMLElement): HTMLElement => {
  const g = root.ownerDocument.createElement("div");
  g.setAttribute(GROUP, "");
  return g;
};

// The first child of the first group at or after `g` that has one.
const firstIn = (g: Element | null): ChildNode | null => {
  for (; g !== null; g = g.nextElementSibling) if (isGroup(g) && g.firstChild !== null) return g.firstChild;
  return null;
};

export const groupSeq = (root: HTMLElement, size: number): Seq => {
  const holds = (n: Node): boolean => isGroup(n.parentNode) && n.parentNode.parentNode === root;
  return {
    first: () => firstIn(root.firstElementChild),
    next: (n) => n.nextSibling ?? firstIn((n.parentNode as Element).nextElementSibling),
    holds,
    place: (el, prev, before) => {
      if (prev !== null && holds(prev)) {
        const g = prev.parentNode as HTMLElement;
        // Appended at the root's end, a block opens a new group once the last one holds `size`.
        if (before === null && prev.nextSibling === null && g.childElementCount >= size) {
          const opened = newGroup(root);
          g.after(opened);
          opened.append(el);
        } else prev.after(el);
      } else if (before !== null && holds(before)) before.before(el);
      else {
        let last = root.lastElementChild;
        if (!isGroup(last) || last.childElementCount >= size) root.append(last = newGroup(root));
        last.append(el);
      }
    },
  };
};

// After a grouped pass, over the groups from `from` to `to` (null: from the first, or to the last):
// an empty group leaves, and a group over twice the size is cut into groups of the size. The part
// holding the selection's focus stays in its group; a cut that would move the anchor waits for a
// later pass, since moving it would collapse that end of the range onto the group.
export const tidy = (root: HTMLElement, from: Node | null, to: Node | null, pass: GroupPass): void => {
  for (let g = isGroup(from) ? from : root.firstElementChild; g !== null;) {
    const next = g === to ? null : g.nextElementSibling;
    if (isGroup(g)) {
      if (g.firstChild === null) g.remove();
      else if (g.childElementCount > 2 * pass.size) cut(root, g, pass);
    }
    g = next;
  }
};

const cut = (root: HTMLElement, g: HTMLElement, pass: GroupPass): void => {
  const kids = [...g.children];
  const parts: Element[][] = [];
  for (let i = 0; i < kids.length; i += pass.size) parts.push(kids.slice(i, i + pass.size));
  const has = (part: Element[], n: Node | null): boolean => n !== null && part.some((el) => el.contains(n));
  const keep = Math.max(0, parts.findIndex((part) => has(part, pass.focus)));
  if (parts.some((part, i) => i !== keep && has(part, pass.anchor))) return;
  let at: Element = g;
  parts.forEach((part, i) => {
    if (i === keep) return;
    const opened = newGroup(root);
    opened.append(...part);
    if (i < keep) g.before(opened);
    else { at.after(opened); at = opened; }
  });
};
