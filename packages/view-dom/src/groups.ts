// Grouped top-level blocks: with a mount's `groups` set, the root's blocks are drawn inside group
// elements of about `size` blocks each, so a host can style a group as a whole (the kit's CSS skips
// rendering every group the caret is not near). A group is not a block: it has no `data-z`, no
// offset-map entry and no view, and nothing below the top level is grouped.
//
// A block stays in the group it was drawn in. A placed block goes straight after the block placed
// before it, in that block's group, so a typed key moves nothing and Enter adds to its own group.
// After a pass, a group with no block leaves and a group over twice `size` is cut, moving the blocks
// the pass placed rather than the ones no edit touched wherever it can (see `cut`).

import { elementsOf } from "./render.js";

/** How a mount groups its top-level blocks: about `size` to a group. */
export interface Grouping { readonly size: number }

/** One grouped pass: the size, and the selection's focus, whose part a cut keeps in place. */
export interface GroupPass extends Grouping { readonly focus: Node | null }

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

// A block's element; anything else in a group (a `<br>`, stray text) is the browser's.
export const isBlock = (n: Node | null): n is Element =>
  n?.nodeType === Node.ELEMENT_NODE && ((n as Element).hasAttribute("data-z") || (n as Element).hasAttribute("data-z-shadow"));

// The first block at or after `n` in its group, else the first block of a group at or after `g`.
const blockFrom = (n: ChildNode | null, g: Element | null): ChildNode | null => {
  for (; ; n = g!.firstChild, g = g!.nextElementSibling) {
    for (; n !== null; n = n.nextSibling) if (isBlock(n)) return n;
    for (; g !== null && !isGroup(g); g = g.nextElementSibling);
    if (g === null) return null;
  }
};

// Each element it places is added to `placed`: the blocks this pass drew or took out and put back.
export const groupSeq = (root: HTMLElement, size: number, placed: Set<Node>): Seq => {
  const holds = (n: Node): boolean => isGroup(n.parentNode) && n.parentNode.parentNode === root;
  return {
    first: () => blockFrom(null, root.firstElementChild),
    next: (n) => blockFrom(n.nextSibling, (n.parentNode as Element).nextElementSibling),
    holds,
    place: (el, prev, before) => {
      placed.add(el);
      if (prev !== null && holds(prev)) {
        const g = prev.parentNode as HTMLElement;
        // Appended at the root's end, a block opens a new group once the last one holds `size`.
        if (before === null && prev.nextSibling === null && elementsOf(g).length >= size) {
          const opened = newGroup(root);
          g.after(opened);
          opened.append(el);
        } else prev.after(el);
      } else if (before !== null && holds(before)) before.before(el);
      else {
        let last = root.lastElementChild;
        if (!isGroup(last) || elementsOf(last).length >= size) root.append(last = newGroup(root));
        last.append(el);
      }
    },
  };
};

// The group among `root`'s children that holds `node`, or null when none does.
const groupOf = (root: HTMLElement, node: Node | null): HTMLElement | null => {
  for (let n = node; n !== null && n !== root; n = n.parentNode) if (n.parentNode === root) return isGroup(n) ? n : null;
  return null;
};
const nextGroup = (g: Element, forward: boolean): HTMLElement | null => {
  for (let s = forward ? g.nextElementSibling : g.previousElementSibling; s !== null; s = forward ? s.nextElementSibling : s.previousElementSibling) if (isGroup(s)) return s;
  return null;
};

// Marks the group holding `focus` and the group on each side of it near, unmarks every other group
// (one the browser cloned carries the mark too), and returns the groups now marked. A focus outside
// every group keeps the marks it had; a focus in the same groups as `marked` writes nothing.
export const markNear = (root: HTMLElement, focus: Node | null, marked: readonly HTMLElement[]): readonly HTMLElement[] => {
  const g = groupOf(root, focus);
  if (g === null) return marked;
  const near = [nextGroup(g, false), g, nextGroup(g, true)].filter((n) => n !== null);
  if (near.length === marked.length && near.every((n, i) => n === marked[i])) return marked;
  for (const m of root.querySelectorAll(`:scope > [${NEAR}]`)) if (!near.includes(m as HTMLElement)) m.removeAttribute(NEAR);
  for (const n of near) if (!n.hasAttribute(NEAR)) n.setAttribute(NEAR, "");
  return near;
};

// After a grouped pass, over the groups from `from` to `to` (null: from the first, or to the last):
// a group holding no block leaves, with whatever the browser left in it, and a group over twice the
// size is cut. `placed` holds the blocks the pass placed (groupSeq). The focus's block never moves.
// A cut may move the anchor's block, which collapses that end of the range onto the group: every
// path that redraws writes the selection afterwards (mount.ts), so the range comes back whole.
export const tidy = (root: HTMLElement, from: Node | null, to: Node | null, pass: GroupPass, placed: ReadonlySet<Node>): void => {
  for (let g = isGroup(from) ? from : root.firstElementChild; g !== null;) {
    const next = g === to ? null : g.nextElementSibling;
    if (isGroup(g)) {
      const kids = elementsOf(g);
      if (!kids.some(isBlock)) g.remove();
      else if (kids.length > 2 * pass.size) cut(root, g, kids, pass, placed);
    }
    g = next;
  }
};

// A cut keeps one run of g's blocks, [a, b), holding the focus's block, and moves the rest out
// before and after g. A moved block is detached: an iframe in it reloads, and a Range a host keeps
// over it collapses. The blocks the pass placed were detached already, so where they lie on one
// side of the focus the run ends at their edge, and they leave with the untouched blocks beyond
// them, when those are at least a quarter of the size. Otherwise the run is the focus's part of
// the size, counted from g's start.
const cut = (root: HTMLElement, g: HTMLElement, kids: readonly Element[], pass: GroupPass, placed: ReadonlySet<Node>): void => {
  const n = pass.size, k = kids.length, q = Math.ceil(n / 4);
  const f = pass.focus === null ? -1 : kids.findIndex((el) => el.contains(pass.focus));
  // The placed run, the focus's block aside: [lo, hi), or lo = -1 when the pass placed none here.
  let lo = -1, hi = -1;
  kids.forEach((el, i) => { if (i !== f && placed.has(el)) { if (lo < 0) lo = i; hi = i + 1; } });
  // With no focus here, the run goes to whichever side leaves fewer untouched blocks behind it.
  const runAfterFocus = lo >= 0 && (f >= 0 ? f < lo : k - hi <= lo);
  const runBeforeFocus = lo >= 0 && !runAfterFocus && (f < 0 || f >= hi);
  let a = 0, b = 0;
  // Run after the focus: keep from g's start through the run, or up to it when that is too many.
  if (runAfterFocus) b = hi <= 2 * n ? hi : lo;
  // Run before the focus: keep from the run, or from after it, to g's end.
  else if (runBeforeFocus) { a = k - lo <= 2 * n ? lo : hi; b = k; }
  // No run, or the focus inside it, leaves [0, 0): the focus's part below.
  const untouched = kids.filter((el, i) => (i < a || i >= b) && !placed.has(el)).length;
  if (b - a < 1 || b - a > 2 * n || (untouched > 0 && untouched < q)) {
    a = Math.max(0, f) - (Math.max(0, f) % n);
    b = Math.min(k, a + n);
  }
  leave(root, g, kids.slice(0, a), false, n, q);
  leave(root, g, kids.slice(b), true, n, q);
};

// A part leaving g joins the group on its side when that holds under a quarter of the size and has
// room, so cuts repeated at one place fill one small group rather than opening one each; otherwise
// it opens groups of the size there, in order.
const leave = (root: HTMLElement, g: HTMLElement, part: readonly Element[], after: boolean, n: number, q: number): void => {
  if (part.length === 0) return;
  const by = after ? g.nextElementSibling : g.previousElementSibling;
  const has = isGroup(by) ? elementsOf(by).length : 2 * n;
  if (has < q && has + part.length <= 2 * n) {
    if (after) by!.prepend(...part);
    else by!.append(...part);
    return;
  }
  let at: Element = g;
  for (let i = 0; i < part.length; i += n) {
    const opened = newGroup(root);
    opened.append(...part.slice(i, i + n));
    if (after) { at.after(opened); at = opened; } else g.before(opened);
  }
};
