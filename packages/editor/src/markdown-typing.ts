import { addMark, defaultBlocks, defaultMarks, ROOT, setIslandAttr, spliceAt, text, turnInto, type Op } from "@zettel/model";
import type { ListFamily } from "@zettel/projection";
import { intoList, keymap, offsetAt, type BlockHandle, type Command, type Edit, type EditorState, type Keymap } from "@zettel/view-dom";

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

// Whether `block` may become `type` where it stands: not a list item, no children, and a parent
// that may hold `type`.
const convertible = (state: EditorState, block: BlockHandle, type: string): boolean =>
  block.type !== listItem.name && block.children.length === 0 && state.schema.canContain(block.parent?.type ?? ROOT, type);

// Deletes the first `n` positions of `block`.
const consume = (state: EditorState, block: BlockHandle, n: number): Op =>
  spliceAt(state.doc, offsetAt(state.doc, { block, offset: 0 }), n, undefined, undefined, undefined, state.id());

// `ops`, with the caret at the start of `block`, where typing continues.
const converted = (block: BlockHandle, ops: readonly Op[]): Edit => ({ ops, selection: { anchor: { block: block.id, offset: 0 } } });

// "```" and a language, then a space or Enter: the block becomes code with that `lang`.
const fence: Command = (state) => {
  const at = typing(state);
  if (at === null || !at.before.startsWith(FENCE) || !convertible(state, at.block, code.name)) return null;
  const lang = at.before.slice(FENCE.length).trim();
  return converted(at.block, [
    consume(state, at.block, at.before.length),
    turnInto(state.doc, at.block.id, code.name, state.id()),
    ...(lang === "" ? [] : [setIslandAttr(at.block.id, "lang", lang, state.id())]),
  ]);
};

// "`x`" then a space: the backticks go, the text between them is code, and a plain space follows.
const inlineCode: Command = (state) => {
  const at = typing(state);
  // A fence is never inline code, even where the fence itself is refused.
  if (at === null || at.before.startsWith(FENCE) || state.schema.mark(defaultMarks.code.name) === undefined) return null;
  const t = at.before, close = t.length - 1, open = t.lastIndexOf("`", close - 1);
  if (close < 2 || t[close] !== "`" || t[close - 1] === "`" || open < 0 || t[open + 1] === "`") return null;
  if (t[open - 1] === "\\" || t[close - 1] === "\\" || t.slice(open + 1, close).includes("\n")) return null;
  const { doc, schema } = state, base = offsetAt(doc, { block: at.block, offset: 0 });
  return {
    ops: [
      spliceAt(doc, base + close, 1, undefined, undefined, undefined, state.id()),
      spliceAt(doc, base + open, 1, undefined, undefined, undefined, state.id()),
      spliceAt(doc, base + close + 1, 0, [text(state.id(), " ")]),
      addMark(doc, base + open + 1, base + close, defaultMarks.code.name, state.id(), true, undefined, schema),
    ],
    selection: { anchor: { block: at.block.id, offset: close } },
  };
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
    return checked === undefined ? null : converted(block, [consume(state, block, before.length), setIslandAttr(block.id, "checked", checked, state.id())]);
  }
  const type = TYPES.get(before);
  if (type !== undefined) {
    return convertible(state, block, type.name) ? converted(block, [consume(state, block, before.length), turnInto(state.doc, block.id, type.name, state.id())]) : null;
  }
  const number = /^(\d+)\.$/.exec(before)?.[1];
  const start = number === undefined ? undefined : Number(number);
  const family: ListFamily | undefined = start !== undefined ? "ordered" : checked !== undefined ? "task" : BULLETS.includes(before) ? "bullet" : undefined;
  // A number too large to hold exactly stays as typed rather than start the list elsewhere.
  if (family === undefined || (start !== undefined && !Number.isSafeInteger(start))) return null;
  if (!convertible(state, block, family === "ordered" ? orderedList.name : list.name)) return null;
  return converted(block, [
    consume(state, block, before.length),
    ...intoList(state, block, family, { parent: block.parent, attrs: start === undefined ? undefined : { start } })?.ops ?? [],
    ...(checked === undefined ? [] : [setIslandAttr(block.id, "checked", checked, state.id())]),
  ]);
};

// Markdown typed at the start of a block, or a fence and Enter, converts it; one undo gives the
// typed characters back, without the space. Inside code nothing converts. `createEditor` lists
// it before `defaultKeys` when no `keys` are passed.
export const markdownTyping: Keymap = keymap({ "text: ": [fence, inlineCode, blockTrigger], Enter: [fence] });
