import { join, keymap, setBlockType, setMark, split, atBlockStart, type BlockHandle, type Command, type EditorState, type Keymap } from "@zettel/editor";
import { calloutDef, highlightDef } from "./definitions.js";

const isCallout = (block: BlockHandle | undefined): boolean => block?.type === calloutDef.name;

// The schema's text block definition, without naming "paragraph".
// FINDING: `schema.block()` answers `BlockDef | undefined`; the text block always exists, but the
// type cannot say so, hence the `!`.
const textBlock = (state: EditorState) => state.schema.block(state.schema.textBlock)!;

const startBlock = (state: EditorState): BlockHandle =>
  state.selection.kind === "range" ? state.selection.start.block : state.selection.block;

// Mod-Shift-c: the block at the selection becomes a callout, or a callout becomes the text block.
export const toggleCallout: Command = (state) =>
  isCallout(startBlock(state)) ? setBlockType(textBlock(state))(state) : setBlockType(calloutDef)(state);

// Enter in a callout's own text: what follows the caret becomes a paragraph inside the callout.
export const splitCallout: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || !isCallout(s.block)) return null;
  return split(state, { block: textBlock(state), parent: s.block });
};

// Enter in the empty last block of a callout: it leaves the callout as a top-level text block.
// FINDING: no exported op or command moves a block to the top level (view-dom's `leave` and
// model's `indent`/`ROOT` are internal), so this splits a new top-level block off at the caret and
// joins the empty one away.
export const leaveCallout: Command = (state) => {
  const s = state.selection;
  const parent = s.kind === "cursor" ? s.block.parent : undefined;
  if (s.kind !== "cursor" || !s.block.isEmpty || s.block.children.length > 0 || parent === undefined || !isCallout(parent)) return null;
  // FINDING: core compares ids with model's `pidEquals`, which is not exported.
  const last = parent.children[parent.children.length - 1]?.id;
  if (last?.peer !== s.block.id.peer || last.counter !== s.block.id.counter) return null;
  const made = split(state);
  if (made?.ops === undefined) return null;
  const next = state.after(made.ops);
  const empty = next.block(s.block.id);
  const joined = empty && join(next, empty);
  if (joined?.ops === undefined) return null;
  return { ops: [...made.ops, ...joined.ops], ...(made.selection ? { selection: made.selection } : {}) };
};

// Enter in a non-empty block inside a callout: another text block inside the callout.
// FINDING: without this, core's own Enter in a paragraph inside a callout makes a TOP-LEVEL
// paragraph -- every container has to write this (the default keys do it for quote and details).
export const splitInCallout: Command = (state) => {
  const s = state.selection;
  const parent = s.kind === "cursor" ? s.block.parent : undefined;
  if (s.kind !== "cursor" || s.block.isEmpty || parent === undefined || !isCallout(parent)) return null;
  return split(state, { block: textBlock(state), parent });
};

// Backspace at the start of an empty callout with nothing inside: it becomes the text block.
export const unwrapEmptyCallout: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || !atBlockStart(s) || !isCallout(s.block) || !s.block.isEmpty || s.block.children.length > 0) return null;
  return setBlockType(textBlock(state))(state);
};

// Mod-Shift-h: highlights the selected range, or removes the highlight when the selection already
// sits inside one.
// FINDING: no public reader answers "does this range carry mark X" -- `editor.activeMarks()` only
// knows the five built-in toggle marks and `link`, `toggleMark` takes only value-less marks, and
// `setMark` only sets or clears. The least-bad reader an outsider has is the drawn DOM.
// A boundary at a mark's edge sits in the neighbouring text node, so this asks whether every text
// node the range actually covers characters of is inside a `<mark>`.
const highlighted = (range: Range): boolean => {
  const top = range.commonAncestorContainer;
  const walker = document.createTreeWalker(top instanceof Element ? top : top.parentElement ?? top, NodeFilter.SHOW_TEXT);
  let seen = false;
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
    const t = n as Text;
    if (!range.intersectsNode(t)) continue;
    if ((t === range.startContainer && range.startOffset === t.length) || (t === range.endContainer && range.endOffset === 0)) continue;
    if (t.parentElement?.closest("mark") == null) return false;
    seen = true;
  }
  return seen;
};
export const toggleHighlight = (color = "yellow"): Command => (state) => {
  if (state.selection.kind !== "range") return null;
  const sel = window.getSelection();
  const marked = sel !== null && sel.rangeCount > 0 && highlighted(sel.getRangeAt(0));
  return setMark(highlightDef, marked ? null : color)(state);
};

export const calloutKeys: Keymap = keymap({
  "Mod-Shift-c": [toggleCallout],
  "Mod-Shift-h": [toggleHighlight()],
  Enter: [leaveCallout, splitCallout, splitInCallout],
  Backspace: [unwrapEmptyCallout],
});
