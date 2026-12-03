import { defaultBlocks, defaultMarks, ROOT, type BlockDef } from "@zettel/model";
import type { ListFamily } from "@zettel/projection";
import { deleteText, insertText, intoList, keymap, markText, retype, setBlockAttr, type BlockHandle, type Command, type Edit, type EditorState, type Keymap } from "@zettel/view-dom";

const { code, "list-item": listItem, list, "ordered-list": orderedList } = defaultBlocks;
const FENCE = "```";
// A trigger that is the whole of the text before the caret, and the block it makes in place.
const TYPES = new Map([["#", defaultBlocks.heading], ["##", defaultBlocks["heading-2"]], ["###", defaultBlocks["heading-3"]], [">", defaultBlocks.blockquote]]);
const BULLETS = ["-", "*", "+"];
const CHECKED = new Map([["[ ]", false], ["[x]", true], ["[X]", true]]);

// The caret's block and its text before the caret; null over a range or an island, and in code.
const typing = (state: EditorState): { readonly block: BlockHandle; readonly before: string } | null => {
  const s = state.selection;
  return s.kind === "cursor" && s.block.type !== code.name ? { block: s.block, before: s.block.text.slice(0, s.offset) } : null;
};

// Whether `block` may become a `type` where it stands: not a list item, no children, and a parent
// that may hold `type`.
const convertible = (state: EditorState, block: BlockHandle, type: BlockDef): boolean =>
  block.type !== listItem.name && block.children.length === 0 && state.schema.canContain(block.parent?.type ?? ROOT, type.name);

// The ops of `edits`, each built against the same state, in order, with the caret at `offset` of
// `block`, where typing continues; null when any is null.
const converted = (block: BlockHandle, offset: number, ...edits: readonly (Edit | null)[]): Edit | null =>
  edits.includes(null) ? null : { ops: edits.flatMap((e) => e?.ops ?? []), selection: { anchor: { block: block.id, offset } } };

// "```" and a language, then a space or Enter: the block becomes code with that `lang`.
const fence: Command = (state) => {
  const at = typing(state);
  if (at === null || !at.before.startsWith(FENCE) || !convertible(state, at.block, code)) return null;
  const lang = at.before.slice(FENCE.length).trim();
  return converted(at.block, 0,
    deleteText(state, at.block, 0, at.before.length),
    retype(state, at.block, code),
    lang === "" ? {} : setBlockAttr(state, at.block, code, "lang", lang));
};

// "`x`" then a space: the backticks go, the text between them is code, and a plain space follows.
const inlineCode: Command = (state) => {
  const at = typing(state);
  // A fence is never inline code, even where the fence itself is refused.
  if (at === null || at.before.startsWith(FENCE) || state.schema.mark(defaultMarks.code.name) === undefined) return null;
  const t = at.before, close = t.length - 1, open = t.lastIndexOf("`", close - 1);
  if (close < 2 || t[close] !== "`" || t[close - 1] === "`" || open < 0 || t[open + 1] === "`") return null;
  if (t[open - 1] === "\\" || t[close - 1] === "\\" || t.slice(open + 1, close).includes("\n")) return null;
  return converted(at.block, close,
    deleteText(state, at.block, close, close + 1),
    deleteText(state, at.block, open, open + 1),
    insertText(state, at.block, close + 1, " "),
    markText(state, at.block, open + 1, close, defaultMarks.code));
};

// A whole-block trigger then a space: "#", "##", "###" and ">" turn the block; "-", "*", "+",
// "N." and "[ ]", "[x]" make it a list item, joining the list of its kind before it and folding in
// those after it. "[ ]" and "[x]" on a list item only set whether it is checked.
const blockTrigger: Command = (state) => {
  const at = typing(state);
  if (at === null) return null;
  const { block, before } = at;
  const checked = CHECKED.get(before);
  if (block.type === listItem.name) {
    return checked === undefined ? null : converted(block, 0, deleteText(state, block, 0, before.length), setBlockAttr(state, block, listItem, "checked", checked));
  }
  const type = TYPES.get(before);
  if (type !== undefined) return convertible(state, block, type) ? converted(block, 0, deleteText(state, block, 0, before.length), retype(state, block, type)) : null;
  const number = /^(\d+)\.$/.exec(before)?.[1];
  const start = number === undefined ? undefined : Number(number);
  const family: ListFamily | undefined = start !== undefined ? "ordered" : checked !== undefined ? "task" : BULLETS.includes(before) ? "bullet" : undefined;
  // A number too large to hold exactly stays as typed rather than start the list elsewhere.
  if (family === undefined || (start !== undefined && !Number.isSafeInteger(start))) return null;
  if (!convertible(state, block, family === "ordered" ? orderedList : list)) return null;
  return converted(block, 0,
    deleteText(state, block, 0, before.length),
    intoList(state, block, family, { parent: block.parent, attrs: start === undefined ? undefined : { start } }),
    checked === undefined ? {} : setBlockAttr(state, block, listItem, "checked", checked));
};

// Markdown typed at the start of a block, or a fence and Enter, converts it; one undo gives the
// typed characters back, without the space. Inside code nothing converts. `createEditor` lists
// it before `defaultKeys` when no `keys` are passed.
export const markdownTyping: Keymap = keymap({ "text: ": [fence, inlineCode, blockTrigger], Enter: [fence] });
