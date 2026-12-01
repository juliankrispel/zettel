import { defaultBlocks, defaultMarks, indent, pidEquals, turnInto } from "@zettel/model";
import { atBlockEnd, atBlockStart, blockAfter, blockBefore, join, keymap, split, toggleMark, type BlockHandle, type Command, type Edit, type EditorSelection, type EditorState, type Keymap } from "./commands.js";

const bold = toggleMark(defaultMarks.bold);
const italic = toggleMark(defaultMarks.italic);
const underline = toggleMark(defaultMarks.underline);
const strikethrough = toggleMark(defaultMarks.strikethrough);

// Backspace at the start of a list item that is not the first of its list joins it onto the block
// before, children and all; where that block cannot hold the children nothing changes. The first
// item is left to the editor, which outdents it. An item is first when the block before it is
// its own list.
export const joinListItem: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || !atBlockStart(s) || s.block.type !== "list-item") return null;
  const before = blockBefore(state, s.block);
  if (before !== undefined && s.block.parent !== undefined && pidEquals(before.id, s.block.parent.id)) return null;
  return join(state, s.block) ?? {};
};

// Backspace at the start of a top-level block with no children, just after the last block inside
// a details, joins it onto that block.
export const joinAfterDetails: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || !atBlockStart(s) || s.block.parent !== undefined || s.block.children.length > 0) return null;
  return blockBefore(state, s.block)?.parent?.type === "details" ? join(state, s.block) : null;
};

// Delete at the end of a list item pulls the block that follows it into it when that block holds
// its own text: a list item, paragraph or heading. Before anything else (a nested list, a quote,
// a level-2 or level-3 heading) nothing changes.
export const pullIntoListItem: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || !atBlockEnd(s) || s.block.type !== "list-item") return null;
  const next = blockAfter(state, s.block);
  if (next === undefined) return null;
  return ["list-item", "paragraph", "heading"].includes(next.type) ? join(state, next) ?? {} : {};
};

// The block at the selection's start; undefined for an island.
const startBlock = (s: EditorSelection): BlockHandle | undefined => (s.kind === "cursor" ? s.block : s.kind === "range" ? s.start.block : undefined);

// `block` becomes a top-level paragraph where it stands; nothing is deleted, and the caret goes to
// its start.
const leave = (state: EditorState, block: BlockHandle): Edit => ({
  ops: [turnInto(state.doc, block.id, "paragraph", state.id()), indent(state.doc, block.id, "root", state.id())],
  selection: { anchor: { block: block.id, offset: 0 } },
});

// Enter in a list item makes another item of its list, unchecked in a todo list, and the item's
// children follow the new one. An empty item: over a range it leaves the list; at a cursor it is
// left to the editor, which outdents it. An item drawn outside any list is left to the plain split.
export const splitListItem: Command = (state) => {
  const block = startBlock(state.selection);
  if (block?.type !== "list-item" || block.parent === undefined) return null;
  if (block.isEmpty) return state.selection.kind === "cursor" ? null : leave(state, block);
  return split(state, {
    block: defaultBlocks["list-item"], parent: block.parent, takeChildren: true,
    ...(typeof block.attrs["checked"] === "boolean" ? { attrs: { checked: false } } : {}),
  });
};

// The keys a surface has when its host passes none.
export const defaultKeys: readonly Keymap[] = [keymap({
  "Mod-b": [bold],
  "Mod-i": [italic],
  "Mod-u": [underline],
  "Mod-Shift-x": [strikethrough],
  "input:formatBold": [bold],
  "input:formatItalic": [italic],
  "input:formatUnderline": [underline],
  "input:formatStrikeThrough": [strikethrough],
  Backspace: [joinListItem, joinAfterDetails],
  "Shift-Backspace": [joinListItem, joinAfterDetails],
  Delete: [pullIntoListItem],
  "Shift-Delete": [pullIntoListItem],
  Enter: [splitListItem],
})];
