import { defaultBlocks, defaultMarks, indent, marker, offsetOf, pidEquals, spliceAt, turnInto, type Op } from "@zettel/model";
import { atBlockEnd, atBlockStart, blockAfter, blockBefore, join, keymap, offsetAt, selectedBlocks, split, stay, toggleMark, type BlockHandle, type Command, type Edit, type EditorSelection, type EditorState, type Keymap } from "./commands.js";

const bold = toggleMark(defaultMarks.bold);
const italic = toggleMark(defaultMarks.italic);
const underline = toggleMark(defaultMarks.underline);
const strikethrough = toggleMark(defaultMarks.strikethrough);

// Backspace at the start of a list item that is not the first of its list joins it onto the block
// before, children and all; where that block cannot hold the children nothing changes. The first
// item is left to `outdentFirstListItem`. An item is first when the block before it is its own
// list.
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

// The block at the selection's start.
const startBlock = (s: EditorSelection): BlockHandle => (s.kind === "range" ? s.start.block : s.block);

const paragraph = defaultBlocks.paragraph;

// `block` becomes a top-level paragraph where it stands; nothing is deleted, and the caret goes to
// its start.
const leave = (state: EditorState, block: BlockHandle): Edit => ({
  ops: [turnInto(state.doc, block.id, paragraph.name, state.id()), indent(state.doc, block.id, "root", state.id())],
  selection: { anchor: { block: block.id, offset: 0 } },
});

// The ops that move `item` one level out: an item of a sub-list becomes an item of the list above,
// and its later siblings its children; an item of a top-level list becomes a paragraph where it
// stands, and its later siblings a list after it, numbered when its list was. A list left with no
// item before it goes. An item drawn in no list becomes a paragraph where it stands.
const outdentOps = (state: EditorState, item: BlockHandle): readonly Op[] => {
  const { doc } = state;
  const list = item.parent;
  if (list === undefined) return leave(state, item).ops!;
  const ops: Op[] = list.parent === undefined ? [...leave(state, item).ops!] : [indent(doc, item.id, list.parent.parent?.id ?? "root", state.id())];
  const items = list.children.filter((child) => child.type === "list-item");
  const i = items.findIndex((child) => pidEquals(child.id, item.id));
  const after = items.slice(i + 1);
  if (after.length > 0) {
    const id = state.id(), kind = list.type === "ordered-list" ? "ordered-list" : "list";
    ops.push(spliceAt(doc, offsetAt(doc, { block: after[0]!, offset: 0 }) - 1, 0, [list.parent === undefined ? marker(id, kind) : marker(id, kind, {}, item.id)]));
    for (const next of after) ops.push(indent(doc, next.id, id, state.id()));
  }
  if (i === 0) ops.push(spliceAt(doc, offsetAt(doc, { block: list, offset: 0 }) - 1, 1, [], undefined, undefined, state.id()));
  return ops;
};

// The ops that nest `item` under the list item before it, in that item's sub-list of its own
// list's kind, made when it has none; null for a first item or one drawn in no list.
const indentOps = (state: EditorState, item: BlockHandle): readonly Op[] | null => {
  const list = item.parent;
  if (list === undefined) return null;
  const items = list.children.filter((child) => child.type === "list-item");
  const prev = items[items.findIndex((child) => pidEquals(child.id, item.id)) - 1];
  if (prev === undefined) return null;
  const kind = list.type === "ordered-list" ? "ordered-list" : "list";
  const sub = prev.children.find((child) => child.type === kind);
  if (sub !== undefined) return [indent(state.doc, item.id, sub.id, state.id())];
  const id = state.id();
  return [spliceAt(state.doc, offsetAt(state.doc, { block: item, offset: 0 }) - 1, 0, [marker(id, kind, {}, prev.id)]), indent(state.doc, item.id, id, state.id())];
};

// The selected list items, in document order, less those inside another selected one.
const selectedItems = (state: EditorState): readonly BlockHandle[] => {
  const items = selectedBlocks(state).filter((block) => block.type === "list-item");
  const inSelected = (block: BlockHandle): boolean => block.parent !== undefined && (items.some((item) => pidEquals(item.id, block.parent!.id)) || inSelected(block.parent));
  return items.filter((item) => !inSelected(item));
};

// Moves each selected list item with `move`, in `order`, each against the document the last move
// left, as one edit that keeps the selection. Null when no list item is selected; nothing changes
// when none can move.
const moveItems = (state: EditorState, order: (items: readonly BlockHandle[]) => readonly BlockHandle[], move: (state: EditorState, item: BlockHandle) => readonly Op[] | null): Edit | null => {
  const items = selectedItems(state);
  if (items.length === 0) return null;
  const ops: Op[] = [];
  let at = state, last: readonly Op[] = [];
  for (const item of order(items)) {
    if (last.length > 0) at = at.after(last);
    const now = at.block(item.id);
    last = now === undefined ? [] : move(at, now) ?? [];
    ops.push(...last);
  }
  return ops.length === 0 ? {} : { ops, ...kept(state) };
};

// The selection as an edit names it, by block id and offset; a selected island is the one position
// it holds in its block.
const kept = (state: EditorState): Pick<Edit, "selection"> => {
  const s = state.selection;
  if (s.kind === "island") {
    const at = offsetOf(state.doc, s.island.id);
    if (at === null) return {};
    const k = at - offsetAt(state.doc, { block: s.block, offset: 0 });
    return { selection: { anchor: { block: s.block.id, offset: k }, focus: { block: s.block.id, offset: k + 1 } } };
  }
  if (s.kind === "cursor") return { selection: { anchor: { block: s.block.id, offset: s.offset } } };
  return { selection: { anchor: { block: s.anchor.block.id, offset: s.anchor.offset }, focus: { block: s.focus.block.id, offset: s.focus.offset } } };
};

// Tab nests each selected list item under the item before it; a first item stays.
export const indentListItem: Command = (state) => moveItems(state, (items) => items, indentOps);

// Shift-Tab moves each selected list item one level out, the last first.
export const outdentListItem: Command = (state) => moveItems(state, (items) => [...items].reverse(), outdentOps);

// Backspace at the start of a list's first item moves it one level out. An item is first when the
// block before it is its own list.
export const outdentFirstListItem: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || !atBlockStart(s) || s.block.type !== "list-item" || s.block.parent === undefined) return null;
  const before = blockBefore(state, s.block);
  return before !== undefined && pidEquals(before.id, s.block.parent.id) ? { ops: outdentOps(state, s.block), ...kept(state) } : null;
};

// Enter at a cursor in an empty list item moves it one level out.
export const leaveEmptyListItem: Command = (state) => {
  const s = state.selection;
  return s.kind === "cursor" && s.block.type === "list-item" && s.block.isEmpty ? { ops: outdentOps(state, s.block), ...kept(state) } : null;
};

// Enter in a list item makes another item of its list, unchecked in a todo list, and the item's
// children follow the new one. An empty item over a range leaves the list. An item drawn outside
// any list is left to the plain split.
export const splitListItem: Command = (state) => {
  const block = startBlock(state.selection);
  if (block.type !== "list-item" || block.parent === undefined) return null;
  if (block.isEmpty) return state.selection.kind === "cursor" ? null : leave(state, block);
  return split(state, {
    block: defaultBlocks["list-item"], parent: block.parent, takeChildren: true,
    ...(typeof block.attrs["checked"] === "boolean" ? { attrs: { checked: false } } : {}),
  });
};

const QUOTED = [paragraph.name, "heading", "heading-2", "heading-3"];
const quotedLine = (block: BlockHandle): boolean => QUOTED.includes(block.type) && block.parent?.type === "blockquote";

// Enter at the start of an empty line in a quote, or in an empty quote with nothing inside it,
// leaves the quote: the block becomes a top-level paragraph, and nothing is deleted.
export const leaveQuote: Command = (state) => {
  const block = startBlock(state.selection);
  if (!block.isEmpty) return null;
  return quotedLine(block) || (block.type === "blockquote" && block.children.length === 0) ? leave(state, block) : null;
};

// Enter on a line in a quote makes another line in that quote; in a quote that holds lines, a
// line of its own.
export const splitInQuote: Command = (state) => {
  const block = startBlock(state.selection);
  if (block.type === "blockquote") return block.children.length > 0 ? split(state, { block: paragraph, parent: block }) : null;
  return quotedLine(block) && !block.isEmpty ? split(state, { block: paragraph, parent: block.parent }) : null;
};

// Enter in a quote that holds its own text turns it into a quote of two paragraphs: the text
// before the caret, and the text after it, where the caret goes.
export const splitQuote: Command = (state) => {
  const block = startBlock(state.selection);
  if (block.type !== "blockquote" || block.isEmpty || block.children.length > 0) return null;
  const edit = split(state, { block: paragraph, parent: block });
  return edit && { ...edit, ops: [spliceAt(state.doc, offsetAt(state.doc, { block, offset: 0 }), 0, [marker(state.id(), paragraph.name, {}, block.id)]), ...edit.ops!] };
};

// Enter in a block inside a details makes a paragraph in that details.
export const splitInDetails: Command = (state) => {
  const block = startBlock(state.selection);
  return block.parent?.type === "details" && block.type !== "details" ? split(state, { block: paragraph, parent: block.parent }) : null;
};

// The keys a surface has when its host passes none. A host drops one with
// `keymap({ ...defaultBindings, Tab: [], "Shift-Tab": [] })`.
export const defaultBindings = {
  "Mod-b": [bold],
  "Mod-i": [italic],
  "Mod-u": [underline],
  "Mod-Shift-x": [strikethrough],
  "input:formatBold": [bold],
  "input:formatItalic": [italic],
  "input:formatUnderline": [underline],
  "input:formatStrikeThrough": [strikethrough],
  Tab: [indentListItem, stay],
  "Shift-Tab": [outdentListItem, stay],
  Backspace: [joinListItem, outdentFirstListItem, joinAfterDetails],
  "Shift-Backspace": [joinListItem, outdentFirstListItem, joinAfterDetails],
  Delete: [pullIntoListItem],
  "Shift-Delete": [pullIntoListItem],
  Enter: [leaveEmptyListItem, splitListItem, leaveQuote, splitInQuote, splitQuote, splitInDetails],
} as const satisfies Record<string, readonly Command[]>;
export const defaultKeys: readonly Keymap[] = [keymap(defaultBindings)];
