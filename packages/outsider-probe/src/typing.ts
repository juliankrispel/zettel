import { deleteText, keymap, type Command, type Keymap } from "@zettel/editor";
import { setBlockType } from "@zettel/kit";
import { calloutDef } from "./definitions.js";

const TRIGGER = "!!!";

// "!!!" then a space at the start of a top-level text block: the block becomes a callout and the
// "!!!" goes.
export const calloutTyping: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || s.block.parent !== undefined || s.block.type !== state.schema.textBlock) return null;
  if (s.block.text.slice(0, s.offset) !== TRIGGER) return null;
  const turned = setBlockType(calloutDef)(state);
  const cut = deleteText(state, s.block, 0, TRIGGER.length);
  if (turned?.ops === undefined || cut?.ops === undefined) return null;
  return { ops: [...turned.ops, ...cut.ops], selection: { anchor: { block: s.block.id, offset: 0 } } };
};

export const calloutTypingKeys: Keymap = keymap({ "text: ": [calloutTyping] });
