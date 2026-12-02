import { join, keymap, setBlockType, split, type Command, type EditorState, type Keymap } from "@zettel/editor";
import { calloutDef } from "./definitions.js";

const TRIGGER = "!!!";

// "!!!" then a space at the start of a top-level text block: the block becomes a callout and the
// "!!!" goes. The hook exists (`text: ` bindings, as `markdownTyping` uses), but nothing exported
// deletes text: markdownTyping deletes with model's `spliceAt`, which is internal.
// WORKAROUND: turn the block into a callout, then split it over a HAND-BUILT range selection
// (deleting "!!!" and starting a new block) and join that new block straight back.
export const calloutTyping: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || s.block.parent !== undefined || s.block.type !== state.schema.textBlock) return null;
  if (s.block.text.slice(0, s.offset) !== TRIGGER) return null;
  const turned = setBlockType(calloutDef)(state);
  if (turned?.ops === undefined) return null;
  const s2 = state.after(turned.ops);
  const block = s2.block(s.block.id);
  if (block === undefined) return null;
  const over: EditorState = {
    ...s2,
    block: (id) => s2.block(id),
    id: (n) => s2.id(n),
    after: (ops) => s2.after(ops),
    selection: {
      kind: "range",
      anchor: { block, offset: 0 }, focus: { block, offset: TRIGGER.length },
      start: { block, offset: 0 }, end: { block, offset: TRIGGER.length },
    },
  };
  const cut = split(over);
  const made = cut?.selection?.anchor.block;
  if (cut?.ops === undefined || made === undefined) return null;
  const s3 = s2.after(cut.ops);
  const extra = s3.block(made);
  const joined = extra && join(s3, extra);
  if (joined?.ops === undefined) return null;
  return { ops: [...turned.ops, ...cut.ops, ...joined.ops], selection: { anchor: { block: s.block.id, offset: 0 } } };
};

export const calloutTypingKeys: Keymap = keymap({ "text: ": [calloutTyping] });
