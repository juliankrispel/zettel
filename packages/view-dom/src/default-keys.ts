import { defaultMarks, offsetOf, pidEquals, positionIdAt } from "@zettel/model";
import { atBlockEnd, atBlockStart, blockAfter, blockBefore, join, keymap, offsetAt, toggleMark, type Command, type Keymap } from "./commands.js";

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
// a details, joins it onto that block. An empty block just after an island is left to the editor,
// which selects the island.
export const joinAfterDetails: Command = (state) => {
  const { doc, selection: s } = state;
  if (s.kind !== "cursor" || !atBlockStart(s) || s.block.parent !== undefined || s.block.children.length > 0) return null;
  if (blockBefore(state, s.block)?.parent?.type !== "details") return null;
  const last = doc.store.runsFrom(positionIdAt(doc, offsetAt(doc, s) - 2))[Symbol.iterator]().next().value;
  return s.block.isEmpty && last?.kind === "island" ? null : join(state, s.block);
};

// Delete at the end of a list item pulls the block that follows it into it when that block holds
// its own text: a list item, paragraph or heading. Before anything else (a nested list, a quote,
// a level-2 or level-3 heading) nothing changes.
export const pullIntoListItem: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || !atBlockEnd(s) || s.block.type !== "list-item") return null;
  const next = blockAfter(state, s.block);
  if (next === undefined || offsetOf(state.doc, next.id) !== offsetAt(state.doc, s)) return null;
  return ["list-item", "paragraph", "heading"].includes(next.type) ? join(state, next) ?? {} : {};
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
})];
