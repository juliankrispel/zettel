import { combine, deleteText, keymap, type Command, type Keymap } from "@zettel/editor";
import { setBlockType } from "@zettel/kit";
import { calloutDef } from "./definitions.js";

const TRIGGER = "!!!";

// "!!!" then a space at the start of a top-level text block: the block becomes a callout and the
// "!!!" goes, in one undo step, with the caret where the "!!!" was.
export const calloutTyping: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || s.block.parent !== undefined || s.block.type !== state.schema.textBlock) return null;
  if (s.block.text.slice(0, s.offset) !== TRIGGER) return null;
  return combine(setBlockType(calloutDef)(state), deleteText(state, s.block, 0, TRIGGER.length));
};

export const calloutTypingKeys: Keymap = keymap({ "text: ": [calloutTyping] });
