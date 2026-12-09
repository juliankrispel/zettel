import { attrsOf, keymap, markAt, setAttr, setMark, toggleMark, atBlockStart, type BlockHandle, type Command, type EditorState, type Keymap } from "@zettel/editor";
import { setBlockType } from "@zettel/kit";
import { calloutDef, highlightDef } from "./definitions.js";

const isCallout = (block: BlockHandle | undefined): boolean => block?.type === calloutDef.name;

// The schema's text block definition, without naming "paragraph". `schema.block()` answers
// `BlockDef | undefined`; the text block always exists, but the type cannot say so, hence the `!`.
const textBlock = (state: EditorState) => state.schema.block(state.schema.textBlock)!;

const startBlock = (state: EditorState): BlockHandle =>
  state.selection.kind === "range" ? state.selection.start.block : state.selection.block;

// Mod-Shift-c: the block at the selection becomes a callout, or a callout becomes the text block.
export const toggleCallout: Command = (state) =>
  isCallout(startBlock(state)) ? setBlockType(textBlock(state))(state) : setBlockType(calloutDef)(state);

// Backspace at the start of an empty callout with nothing inside: it becomes the text block.
export const unwrapEmptyCallout: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || !atBlockStart(s) || !isCallout(s.block) || !s.block.isEmpty || s.block.children.length > 0) return null;
  return setBlockType(textBlock(state))(state);
};

// Mod-Shift-h: highlights the selected range, or removes the highlight when all of it has one.
export const toggleHighlight = (color = "yellow"): Command => (state) =>
  markAt(state, highlightDef) === undefined ? toggleMark(highlightDef, color)(state) : setMark(highlightDef, null)(state);

// Mod-Shift-w: flips the tone of the callout the selection is in.
export const flipTone: Command = (state) => {
  const start = startBlock(state);
  const callout = isCallout(start) ? start : start.parent;
  const tone = callout === undefined ? undefined : attrsOf(callout, calloutDef)?.tone;
  return setAttr(calloutDef, "tone", tone === "warn" ? "info" : "warn")(state);
};

export const calloutKeys: Keymap = keymap({
  "Mod-Shift-c": [toggleCallout],
  "Mod-Shift-h": [toggleHighlight()],
  "Mod-Shift-w": [flipTone],
  Backspace: [unwrapEmptyCallout],
});
