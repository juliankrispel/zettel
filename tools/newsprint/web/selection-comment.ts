// tools/newsprint/web/selection-comment.ts
//
// Task 9: opening a thread from a selection. `writer.comment(from, to)` (Task 8, writes.ts) has
// had no caller anywhere in this surface until now -- this module is that caller's DECISION
// layer: when does the "Comment" affordance appear, and what does clicking it hand back?
//
// One `mouseup` listener on `opts.host` (the editor's own mount element -- mouseup is the right
// event because it fires AFTER the browser has settled the new Selection, unlike mousedown or
// a mid-drag selectionchange). Every mouseup rebuilds the decision from scratch:
//   - `opts.getSelection()` returns null  -> no affordance. This is the nested-host limitation
//     `editor.selectionOffsets()` itself documents (ADR 017) -- a selection inside e.g. a table
//     cell can't be resolved to a model offset, so there is nothing to anchor a comment to.
//   - `from === to` (a collapsed caret)   -> no affordance. "Comment on nothing" is not a thing
//     this surface offers.
//   - a real `[from, to)`                 -> exactly ONE affordance, REPLACING whatever a
//     previous mouseup built rather than accumulating a second.
//
// `opts.getSelection()` is injected, not re-derived from the DOM here -- in production it IS
// `editor.selectionOffsets()`, the one production DOM->model-offset seam (ADR 017), so this
// module never re-implements that resolution and stays testable against a plain stub. The one
// thing this module DOES read from the live browser is the selection's own measured rect, to
// POSITION the button -- pure view geometry, never re-deriving offsets from it.
export interface SelectionAffordanceOpts {
  readonly host: HTMLElement;
  getSelection(): { from: number; to: number } | null;
  onComment(from: number, to: number): void;
}

export const AFFORDANCE_CLASS = "selection-comment-affordance";

export const attachSelectionAffordance = (opts: SelectionAffordanceOpts): (() => void) => {
  const { host, getSelection, onComment } = opts;

  // Appended as a SIBLING of `host`, never a CHILD: `host` is the editor's own mount element,
  // whose entire subtree view-dom's reconciler treats as its own (packages/view-dom/src/
  // mount.ts's project()/syncDom) and which is normally `contenteditable` -- a button living
  // INSIDE it would both be fought over by the next repaint and, worse, become typable/
  // deletable as if it were document content. `position: fixed` (below) means WHERE in the DOM
  // tree this lives has no visual effect, so there is no cost to keeping it out of the model's
  // own subtree. Falls back to `document.body` only if `host` is somehow unparented.
  const container = host.parentElement ?? document.body;

  let button: HTMLButtonElement | null = null;

  const remove = (): void => {
    button?.remove();
    button = null;
  };

  const onMouseUp = (e: MouseEvent): void => {
    // A mouseup ON THE AFFORDANCE ITSELF is the user mid-click on "Comment" -- mousedown ->
    // mouseup -> click is one browser gesture, and rebuilding (removing, maybe re-creating) the
    // button between ITS OWN mouseup and its own click would either detach the very element the
    // pending click is about to fire on, or silently eat the click.
    if (button && e.target instanceof Node && button.contains(e.target)) return;

    remove(); // replace, never accumulate -- a stale affordance is worse than none

    const range = getSelection();
    if (range === null || range.from === range.to) return;
    const { from, to } = range;

    const b = document.createElement("button");
    b.type = "button";
    b.className = AFFORDANCE_CLASS;
    b.textContent = "Comment"; // Comment ONLY -- glosses are CUT (task brief).

    // Positioned from the selection's OWN measured rect, not guessed from `from`/`to` (that
    // would be the DOM<->offset plumbing `selectionOffsets()` exists to replace, run in
    // reverse). A window Selection with no live range (a headless corner, or a caller whose
    // `getSelection()` resolves from something other than the real browser Selection), OR a
    // Range whose `getBoundingClientRect` is simply absent (jsdom's own Range has no layout and
    // carries no such method at all -- a real browser's always does), leaves the button at the
    // host's own top-left rather than throwing.
    const domSel = window.getSelection();
    const domRange = domSel && domSel.rangeCount > 0 ? domSel.getRangeAt(0) : null;
    const rect = domRange && typeof domRange.getBoundingClientRect === "function"
      ? domRange.getBoundingClientRect() : null;
    const anchor = rect ?? host.getBoundingClientRect();
    b.style.position = "fixed";
    b.style.left = `${anchor.left}px`;
    b.style.top = `${anchor.bottom + 4}px`;

    b.addEventListener("click", () => {
      onComment(from, to);
      remove();
    });

    container.append(b);
    button = b;
  };

  host.addEventListener("mouseup", onMouseUp);

  return () => {
    host.removeEventListener("mouseup", onMouseUp);
    remove();
  };
};
