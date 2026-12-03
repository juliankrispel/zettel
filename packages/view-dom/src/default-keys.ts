import { addMark, attributesAt, defaultBlocks, defaultMarks, findIsland, indent, marker, offsetOf, pidEquals, positionIdAt, ROOT, setIslandAttr, spliceAt, text, turnInto, type AttrTypes, type AttrValues, type BlockDef, type Op, type PositionId } from "@zettel/model";
import { adjacentCompatibleLists, mergeListIntoOps, type ListFamily } from "@zettel/projection";
import { atBlockEnd, atBlockStart, blockAfter, blockBefore, join, keymap, markAt, offsetAt, selectedBlocks, setMark, split, stay, toggleMark, type BlockHandle, type Command, type Edit, type EditorSelection, type EditorState, type Keymap } from "./commands.js";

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
// a details, joins it onto that block. An empty block after one that ends in an island a view
// draws is left to the editor, which selects the island.
export const joinAfterDetails: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || !atBlockStart(s) || s.block.parent !== undefined || s.block.children.length > 0) return null;
  const before = blockBefore(state, s.block);
  if (before === undefined || before.parent?.type !== "details") return null;
  const last = before.length > 0 ? findIsland(state.doc, positionIdAt(state.doc, offsetAt(state.doc, { block: before, offset: before.length - 1 })))?.island : undefined;
  const drawn = last !== undefined && state.views.some(({ definition: d }) => d.kind === "island" && d.name === last.islandType);
  return s.block.isEmpty && drawn ? null : join(state, s.block);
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

const listItem = defaultBlocks["list-item"];
const details = defaultBlocks.details;
const link = defaultMarks.link;

// `block` becomes a `type` where it stands, inside `under` (the top level when undefined); nothing
// is deleted, and the caret goes to its start.
const leave = (state: EditorState, block: BlockHandle, type = state.schema.textBlock, under?: BlockHandle) => ({
  ops: [turnInto(state.doc, block.id, type, state.id()), indent(state.doc, block.id, under?.id ?? ROOT, state.id())],
  selection: { anchor: { block: block.id, offset: 0 } },
});

// Whether `block` (the top level when undefined) can hold the schema's text block.
const holdsText = (state: EditorState, block: BlockHandle | undefined): boolean => state.schema.canContain(block?.type ?? ROOT, state.schema.textBlock);

// The ops that end `item`'s place in its list: the items after it go to a new list after it, of
// its list's kind, inside `under` (the top level when undefined), and a list left with no item
// before it goes.
const splitListOps = (state: EditorState, item: BlockHandle, list: BlockHandle, under: PositionId | undefined): Op[] => {
  const { doc } = state;
  const items = list.children.filter((child) => child.type === listItem.name);
  const i = items.findIndex((child) => pidEquals(child.id, item.id));
  const after = items.slice(i + 1);
  const ops: Op[] = [];
  if (after.length > 0) {
    const id = state.id(), kind = (list.type === defaultBlocks["ordered-list"].name ? defaultBlocks["ordered-list"] : defaultBlocks.list).name;
    ops.push(spliceAt(doc, offsetAt(doc, { block: after[0]!, offset: 0 }) - 1, 0, [marker(id, kind, {}, under)]));
    for (const next of after) ops.push(indent(doc, next.id, id, state.id()));
  }
  if (i === 0) ops.push(spliceAt(doc, offsetAt(doc, { block: list, offset: 0 }) - 1, 1, [], undefined, undefined, state.id()));
  return ops;
};

// The ops that take `item` out of every list: it becomes a top-level `type` where it stands.
const unlistOps = (state: EditorState, item: BlockHandle, type = state.schema.textBlock): readonly Op[] =>
  [...leave(state, item, type).ops, ...(item.parent === undefined ? [] : splitListOps(state, item, item.parent, undefined))];

// The ops that move `item` one level out: an item of a sub-list becomes an item of the list above,
// and its later siblings its children; an item of a list inside a block that can hold the text
// block becomes one there with its children after it (nothing moves when that block cannot hold
// them all), and of a top-level list the text block; its later siblings a list after it, numbered
// when its list was. A list left with no item before it goes. An item drawn in no list becomes
// the text block where it stands.
const outdentOps = (state: EditorState, item: BlockHandle): readonly Op[] => {
  const list = item.parent;
  if (list?.parent === undefined) return unlistOps(state, item);
  const up = list.parent;
  if (!state.schema.canContain(up.parent?.type ?? ROOT, item.type) && holdsText(state, up)) {
    if (item.children.some((child) => !state.schema.canContain(up.type, child.type))) return [];
    return [...leave(state, item, undefined, up).ops, ...item.children.map((child) => indent(state.doc, child.id, up.id, state.id())), ...splitListOps(state, item, list, up.id)];
  }
  return [indent(state.doc, item.id, up.parent?.id ?? ROOT, state.id()), ...splitListOps(state, item, list, item.id)];
};

// The ops that make `block` an item of the list of `family` just before it, else of a new list
// where it stands, inside `as.parent` (the top level when undefined) and with `as.attrs`; and fold
// the lists of that family just after it into the same list.
export const intoList = (state: EditorState, block: BlockHandle, family: ListFamily, as?: {
  readonly parent?: BlockHandle | undefined;
  readonly attrs?: AttrValues<AttrTypes> | undefined;
}): Op[] => {
  const { doc, schema } = state;
  const near = adjacentCompatibleLists(doc, block.id, family, schema);
  const ops: Op[] = [];
  let list = near.previous;
  if (list === null) {
    list = state.id();
    ops.push(spliceAt(doc, offsetAt(doc, { block, offset: 0 }) - 1, 0, [marker(list, (family === "ordered" ? defaultBlocks["ordered-list"] : defaultBlocks.list).name, {}, as?.parent?.id)]));
    for (const [name, value] of Object.entries(as?.attrs ?? {})) if (value !== undefined) ops.push(setIslandAttr(list, name, value, state.id()));
  }
  ops.push(turnInto(doc, block.id, listItem.name, state.id()), indent(doc, block.id, list, state.id()));
  const ids = { alloc: (n: number) => Array.from({ length: n }, () => state.id()) };
  for (const following of near.following) ops.push(...mergeListIntoOps(doc, following, list, ids, schema));
  return ops;
};

// Builds each of `blocks` with `build`, as one list of ops. A block `alone` takes is built against
// `state`, and the blocks after it do not see its ops; any other is built against the document
// the others like it left, and skipped when no longer drawn there.
const chain = (state: EditorState, blocks: readonly BlockHandle[], build: (state: EditorState, block: BlockHandle) => readonly Op[], alone = (_block: BlockHandle): boolean => false): Op[] => {
  const ops: Op[] = [];
  let at = state, pending: Op[] = [];
  for (const block of blocks) {
    if (alone(block)) { ops.push(...build(state, block)); continue; }
    if (pending.length > 0) { at = at.after(pending); pending = []; }
    const now = at.block(block.id);
    const built = now === undefined ? [] : build(at, now);
    pending.push(...built);
    ops.push(...built);
  }
  return ops;
};

// The ops that nest `item` under the list item before it, in that item's sub-list of its own
// list's kind, made when it has none; null for a first item or one drawn in no list.
const indentOps = (state: EditorState, item: BlockHandle): readonly Op[] | null => {
  const list = item.parent;
  if (list === undefined) return null;
  const items = list.children.filter((child) => child.type === listItem.name);
  const prev = items[items.findIndex((child) => pidEquals(child.id, item.id)) - 1];
  if (prev === undefined) return null;
  const kind = (list.type === defaultBlocks["ordered-list"].name ? defaultBlocks["ordered-list"] : defaultBlocks.list).name;
  const sub = prev.children.find((child) => child.type === kind);
  if (sub !== undefined) return [indent(state.doc, item.id, sub.id, state.id())];
  const id = state.id();
  return [spliceAt(state.doc, offsetAt(state.doc, { block: item, offset: 0 }) - 1, 0, [marker(id, kind, {}, prev.id)]), indent(state.doc, item.id, id, state.id())];
};

// The selected blocks `keep` takes, in document order, less those inside another one it takes.
const selected = (state: EditorState, keep: (block: BlockHandle) => boolean): readonly BlockHandle[] => {
  const blocks = selectedBlocks(state).filter(keep);
  const inSelected = (block: BlockHandle): boolean => block.parent !== undefined && (blocks.some((b) => pidEquals(b.id, block.parent!.id)) || inSelected(block.parent));
  return blocks.filter((block) => !inSelected(block));
};
const selectedItems = (state: EditorState): readonly BlockHandle[] => selected(state, (block) => block.type === listItem.name);
// The selected blocks that hold text: a list's own block is left out.
const selectedText = (state: EditorState): readonly BlockHandle[] => selected(state, (block) => state.schema.block(block.type)?.text !== false);

// Moves each selected list item with `move`, in `order`, each against the document the last move
// left, as one edit that keeps the selection. Null when no list item is selected; nothing changes
// when none can move.
const moveItems = (state: EditorState, order: (items: readonly BlockHandle[]) => readonly BlockHandle[], move: (state: EditorState, item: BlockHandle) => readonly Op[] | null): Edit | null => {
  const items = selectedItems(state);
  if (items.length === 0) return null;
  const ops = chain(state, order(items), (at, item) => move(at, item) ?? []);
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

// ArrowLeft at the start of a list item moves the caret to the end of the block just before it, its
// own list included; elsewhere the browser moves it.
export const leftOutOfListItem: Command = (state) => {
  const s = state.selection;
  const before = s.kind === "cursor" && atBlockStart(s) && s.block.type === listItem.name ? blockBefore(state, s.block) : undefined;
  return before === undefined ? null : { selection: { anchor: { block: before.id, offset: before.length } } };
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

// Enter at a caret in an empty block with nothing inside removes structure, and deletes nothing. A
// block that can hold the schema's text block becomes one where it stands, at the top level when
// its parent cannot hold one. The empty last block of a block that can hold one becomes one after
// it, in the nearest block above that can hold one, else at the top level, when every block it
// climbs out of on the way is the last in its parent; otherwise null.
export const leaveContainer: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || !s.block.isEmpty || s.block.children.length > 0) return null;
  const block = s.block, parent = block.parent;
  if (holdsText(state, block)) return leave(state, block, undefined, holdsText(state, parent) ? parent : undefined);
  if (parent === undefined || !holdsText(state, parent)) return null;
  let b: BlockHandle = block, up: BlockHandle | undefined = parent;
  do {
    const last = up.children.at(-1);
    if (last === undefined || !pidEquals(last.id, b.id)) return null;
    b = up;
    up = up.parent;
  } while (up !== undefined && !holdsText(state, up));
  return leave(state, block, undefined, up);
};

// Enter in a block that can hold the schema's text block makes one first inside it, of what
// follows the caret, after an empty one when the caret is at the start of its own text; in a block
// inside one, one after it there. Elsewhere it is left to the plain split.
export const splitInContainer: Command = (state) => {
  const s = state.selection, block = startBlock(s), t = state.schema.block(state.schema.textBlock);
  const parent = holdsText(state, block) ? block : block.parent;
  if (t === undefined || parent === undefined || !holdsText(state, parent)) return null;
  const edit = split(state, { block: t, parent });
  const atStart = parent === block && !block.isEmpty && (s.kind === "range" ? s.start.offset : s.kind === "cursor" ? s.offset : 1) === 0;
  return atStart && edit?.ops ? { ...edit, ops: [spliceAt(state.doc, offsetAt(state.doc, { block, offset: 0 }), 0, [marker(state.id(), t.name, {}, block.id)]), ...edit.ops] } : edit;
};

// Each selected block that holds text and is not a list item becomes an item of a list of
// `family`; for a task list, each without a checked attribute gets an unchecked one. One edit that
// keeps the selection; null when nothing changes.
const listEach = (state: EditorState, family: "bullet" | "task"): Edit | null => {
  const ops = chain(state, selectedText(state), (at, block) => {
    const off = offsetAt(at.doc, { block, offset: 0 }) - 1;
    const box = family === "task" && typeof attributesAt(at.doc, off)["checked"] !== "boolean";
    return [
      ...(block.type === listItem.name ? [] : intoList(at, block, family)),
      ...(box ? [addMark(at.doc, off, off + 1, "checked", at.id(), false, undefined, at.schema)] : []),
    ];
  });
  return ops.length === 0 ? null : { ops, ...kept(state) };
};

// A list item at the selection's start leaves every list for the top level, as the text block; any
// other block becomes a bullet item.
export const toggleList: Command = (state) => {
  const block = startBlock(state.selection);
  return { ops: block.type === listItem.name ? unlistOps(state, block) : intoList(state, block, "bullet"), ...kept(state) };
};

// The selected blocks become todo items, unchecked.
export const toggleTodoList: Command = (state) => listEach(state, "task");

// Each selected block that holds text becomes `block`; a list item leaves every list for the top
// level. `list-item` makes bullet items. Null on a schema without `block`. A plain type change
// names its block by id, so only list items leaving a list are built on the ones before.
export const setBlockType = <A extends AttrTypes>(block: BlockDef<A>): Command => (state) => {
  if (state.schema.block(block.name) === undefined) return null;
  if (block.name === listItem.name) return listEach(state, "bullet");
  const ops = chain(state, selectedText(state), (at, b) =>
    b.type === block.name ? [] : b.type === listItem.name ? unlistOps(at, b, block.name) : [turnInto(at.doc, b.id, block.name, at.id())],
  (b) => b.type !== listItem.name);
  return ops.length === 0 ? null : { ops, ...kept(state) };
};

// The selected blocks, under their common parent, go inside a new details whose summary reads
// "Details", selected. Nothing changes at a cursor, or where the schema does not allow it.
export const wrapInDetails: Command = (state) => {
  const { doc, schema, selection } = state;
  const blocks = selectedText(state);
  if (selection.kind === "cursor" || blocks.length === 0) return {};
  // `block`, or its ancestor drawn directly inside `parent` (undefined: the top level).
  const under = (block: BlockHandle, parent: BlockHandle | undefined): BlockHandle | undefined => {
    for (let b: BlockHandle | undefined = block; b !== undefined; b = b.parent) {
      if (parent === undefined ? b.parent === undefined : b.parent !== undefined && pidEquals(b.parent.id, parent.id)) return b;
    }
    return undefined;
  };
  let parent = blocks[0]!.parent, roots = blocks.map((block) => under(block, parent));
  while (parent !== undefined && roots.includes(undefined)) {
    parent = parent.parent;
    roots = blocks.map((block) => under(block, parent));
  }
  const at = (block: BlockHandle): number => offsetAt(doc, { block, offset: 0 }) - 1;
  const wrapped = (roots as BlockHandle[]).filter((root, i) => roots.findIndex((r) => pidEquals(r!.id, root.id)) === i).sort((a, b) => at(a) - at(b));
  if (!schema.canContain(parent?.type ?? ROOT, details.name) || wrapped.some((root) => !schema.canContain(details.name, root.type))) return {};
  const summary = "Details";
  const id = state.id();
  return {
    ops: [
      spliceAt(doc, at(wrapped[0]!), 0, [marker(id, details.name, {}, parent?.id), text(state.id(summary.length), summary)]),
      ...wrapped.map((root) => indent(doc, root.id, id, state.id())),
    ],
    selection: { anchor: { block: id, offset: 0 }, focus: { block: id, offset: summary.length } },
  };
};

// Over a range, asks for a URL, showing the range's current one, and links the range to it; an
// empty answer removes the link. Nothing changes when the person cancels, at a cursor or island,
// or on a schema without the link mark.
export const promptLink = (ask: (current: string | undefined) => string | null = (current) => window.prompt("Link URL:", current ?? "")): Command => (state) => {
  if (state.selection.kind !== "range" || state.schema.mark(link.name)?.value !== "string") return {};
  const url = ask(markAt(state, link));
  return url === null ? {} : setMark(link, url || null)(state);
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
  Enter: [leaveEmptyListItem, splitListItem, leaveContainer, splitInContainer],
  ArrowLeft: [leftOutOfListItem],
  "Mod-k": [promptLink()],
} as const satisfies Record<string, readonly Command[]>;
export const defaultKeys: readonly Keymap[] = [keymap(defaultBindings)];
